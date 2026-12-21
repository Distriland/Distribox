// Distribox Enviar: le a pasta do catalogo no PC, otimiza as imagens
// e mantem a nuvem (Supabase) espelhada com a pasta.
package main

import (
	"bytes"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/gen2brain/webp"
	"golang.org/x/image/draw"
)

// Valores padrao. Podem ser trocados no arquivo distribox.json ao lado do programa.
var defaultToken = "" // preenchido na compilacao (-ldflags "-X main.defaultToken=...")

type Config struct {
	Pasta         string `json:"pasta"`
	URL           string `json:"url"`
	Token         string `json:"token"`
	IntervaloMin  int    `json:"intervalo_minutos"`
	LarguraImagem int    `json:"largura_imagem"`
	QualidadeImg  int    `json:"qualidade_imagem"`
	LarguraMiniat int    `json:"largura_miniatura"`
	IniciarComPC  bool   `json:"iniciar_com_windows"`
	TituloVitrine string `json:"titulo_vitrine"`
}

type CacheEntry struct {
	Size  int64  `json:"size"`
	Mtime int64  `json:"mtime"`
	Hash  string `json:"hash"`
	W     int    `json:"w"`
	H     int    `json:"h"`
}

type Item struct {
	Nome      string `json:"n"`  // nome do arquivo sem extensao
	Categoria string `json:"c"`  // categoria (marca)
	Hash      string `json:"id"` // identificador do conteudo
	W         int    `json:"w"`  // largura da imagem otimizada
	H         int    `json:"h"`  // altura da imagem otimizada
	Bytes     int64  `json:"b"`  // tamanho aproximado da imagem otimizada
}

type Manifest struct {
	Versao     string `json:"versao"`
	Titulo     string `json:"titulo"`
	Total      int    `json:"total"`
	TotalBytes int64  `json:"total_bytes"`
	Itens      []Item `json:"itens"`
}

var (
	exeDir   string
	cfg      Config
	cache    = map[string]CacheEntry{}
	sizes    = map[string]int64{} // hash -> bytes da imagem otimizada
	cacheMu  sync.Mutex
	client   = &http.Client{Timeout: 120 * time.Second}
	lastSent string
)

func main() {
	exe, _ := os.Executable()
	exeDir = filepath.Dir(exe)
	setupLog()
	loadConfig()
	loadCache()

	// So uma copia rodando por vez.
	// Roda escondido, sem janela. So na primeira vez mostra um aviso de que esta funcionando.
	ln, err := net.Listen("tcp", "127.0.0.1:47831")
	if err != nil {
		return // ja esta rodando
	}
	defer ln.Close()

	logf("Distribox iniciado. Pasta: %s. Verifica a cada %d minuto(s).", cfg.Pasta, cfg.IntervaloMin)
	installStartup(cfg.IniciarComPC)
	if primeiraVez {
		avisoUmaVez("Distribox", fmt.Sprintf("O Distribox está funcionando escondido, sem janela.\n\n"+
			"Ele confere a pasta do catálogo a cada %d minutos e envia o que mudou.\n"+
			"Abre sozinho quando o computador liga. Você não precisa fazer mais nada.\n\n"+
			"Este aviso aparece só desta vez.", cfg.IntervaloMin))
	}

	once := len(os.Args) > 1 && os.Args[1] == "--uma-vez"
	for {
		if err := syncOnce(); err != nil {
			logf("ERRO: %v (vai tentar de novo em %d min)", err, cfg.IntervaloMin)
		}
		if once {
			return
		}
		time.Sleep(time.Duration(cfg.IntervaloMin) * time.Minute)
	}
}

func setupLog() {
	f, err := os.OpenFile(filepath.Join(exeDir, "distribox-log.txt"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644)
	if err == nil {
		if st, _ := f.Stat(); st != nil && st.Size() > 5<<20 {
			f.Truncate(0)
		}
		log.SetOutput(f)
	}
	log.SetFlags(0)
}

func logf(format string, a ...any) {
	log.Printf("[%s] %s", time.Now().Format("02/01 15:04:05"), fmt.Sprintf(format, a...))
}

func loadConfig() {
	cfg = Config{
		Pasta:         `H:\01 - CATÁLOGO DROPBOX jpg`,
		URL:           "https://xfqfvjmegdbeflnswpek.supabase.co/functions/v1/catalogo-sync",
		Token:         defaultToken,
		IntervaloMin:  60,
		LarguraImagem: 1600,
		QualidadeImg:  72,
		LarguraMiniat: 360,
		IniciarComPC:  true,
		TituloVitrine: "Catálogo Distriland",
	}
	p := filepath.Join(exeDir, "distribox.json")
	if b, err := os.ReadFile(p); err == nil {
		if err := json.Unmarshal(b, &cfg); err != nil {
			logf("Aviso: distribox.json com erro, usando padrao: %v", err)
		}
	} else {
		primeiraVez = true
		b, _ := json.MarshalIndent(cfg, "", "  ")
		os.WriteFile(p, b, 0644)
	}
	if cfg.IntervaloMin < 1 {
		cfg.IntervaloMin = 1
	}
}

func cachePath() string { return filepath.Join(exeDir, "distribox-cache.json") }

func loadCache() {
	b, err := os.ReadFile(cachePath())
	if err != nil {
		return
	}
	var c struct {
		Files map[string]CacheEntry `json:"files"`
		Sizes map[string]int64      `json:"sizes"`
		Last  string                `json:"last"`
	}
	if json.Unmarshal(b, &c) == nil {
		if c.Files != nil {
			cache = c.Files
		}
		if c.Sizes != nil {
			sizes = c.Sizes
		}
		lastSent = c.Last
	}
}

func saveCache() {
	cacheMu.Lock()
	defer cacheMu.Unlock()
	b, _ := json.Marshal(map[string]any{"files": cache, "sizes": sizes, "last": lastSent})
	os.WriteFile(cachePath(), b, 0644)
}

// ---------- varredura da pasta ----------

type localFile struct {
	rel, abs, cat, name string
	size, mtime         int64
}

var reCat = regexp.MustCompile(`^[\d.\s_-]*([A-Za-zÀ-ÿ]+)`)

func categoryFromName(name string) string {
	m := reCat.FindStringSubmatch(name)
	if m == nil {
		return "OUTROS"
	}
	return strings.ToUpper(m[1])
}

func scan() ([]localFile, error) {
	var out []localFile
	root := cfg.Pasta
	if _, err := os.Stat(root); err != nil {
		return nil, fmt.Errorf("nao encontrei a pasta %q", root)
	}
	err := filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			return nil
		}
		ext := strings.ToLower(filepath.Ext(p))
		if ext != ".jpg" && ext != ".jpeg" && ext != ".png" {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(root, p)
		name := strings.TrimSuffix(filepath.Base(p), filepath.Ext(p))
		cat := categoryFromName(name)
		if dir := filepath.Dir(rel); dir != "." {
			// arquivos em subpastas: a subpasta vira a categoria
			cat = strings.Split(filepath.ToSlash(dir), "/")[0]
		}
		out = append(out, localFile{rel: rel, abs: p, cat: cat, name: name, size: info.Size(), mtime: info.ModTime().Unix()})
		return nil
	})
	sort.Slice(out, func(i, j int) bool { return naturalLess(filepath.ToSlash(out[i].rel), filepath.ToSlash(out[j].rel)) })
	return out, err
}

// ordem "natural" (igual ao Windows Explorer): 2 vem antes de 10
func naturalLess(a, b string) bool {
	a, b = strings.ToLower(a), strings.ToLower(b)
	i, j := 0, 0
	for i < len(a) && j < len(b) {
		ca, cb := rune(a[i]), rune(b[j])
		if unicode.IsDigit(ca) && unicode.IsDigit(cb) {
			si := i
			for i < len(a) && unicode.IsDigit(rune(a[i])) {
				i++
			}
			sj := j
			for j < len(b) && unicode.IsDigit(rune(b[j])) {
				j++
			}
			na, _ := strconv.ParseInt(a[si:i], 10, 64)
			nb, _ := strconv.ParseInt(b[sj:j], 10, 64)
			if na != nb {
				return na < nb
			}
			continue
		}
		if ca != cb {
			return ca < cb
		}
		i++
		j++
	}
	return len(a)-i < len(b)-j
}

// ---------- sincronizacao ----------

func syncOnce() error {
	files, err := scan()
	if err != nil {
		return err
	}

	// 1. identifica cada imagem pelo conteudo
	for i := range files {
		f := &files[i]
		cacheMu.Lock()
		ce, ok := cache[f.rel]
		cacheMu.Unlock()
		if ok && ce.Size == f.size && ce.Mtime == f.mtime && ce.Hash != "" {
			continue
		}
		b, err := os.ReadFile(f.abs)
		if err != nil {
			logf("nao consegui ler %s: %v", f.rel, err)
			continue
		}
		h := sha1.Sum(b)
		cacheMu.Lock()
		cache[f.rel] = CacheEntry{Size: f.size, Mtime: f.mtime, Hash: hex.EncodeToString(h[:])[:20]}
		cacheMu.Unlock()
	}

	// 2. o que ja esta na nuvem
	remote, err := listRemote()
	if err != nil {
		return fmt.Errorf("sem conexao com a nuvem: %w", err)
	}

	// 3. envia o que falta
	var todo []localFile
	seen := map[string]bool{}
	for _, f := range files {
		h := cache[f.rel].Hash
		if h == "" || seen[h] {
			continue
		}
		seen[h] = true
		if !remote["img/"+h+".webp"] || !remote["th/"+h+".webp"] {
			todo = append(todo, f)
		} else if cache[f.rel].W == 0 {
			// ja esta na nuvem (ex.: enviado por outro computador): so calcula o tamanho
			fillDims(f)
		}
	}
	if len(todo) > 0 {
		logf("Enviando %d imagem(ns) nova(s) ou alterada(s)...", len(todo))
	}
	var wg sync.WaitGroup
	ch := make(chan localFile)
	var done, failed int
	var mu sync.Mutex
	for w := 0; w < 3; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for f := range ch {
				err := processAndUpload(f, remote)
				mu.Lock()
				if err != nil {
					failed++
					logf("  falhou %s: %v", f.rel, err)
				} else {
					done++
					if done%10 == 0 || done == len(todo) {
						logf("  %d de %d enviadas", done, len(todo))
					}
				}
				mu.Unlock()
			}
		}()
	}
	for _, f := range todo {
		ch <- f
	}
	close(ch)
	wg.Wait()
	saveCache()

	// 4. monta a lista do catalogo
	m := Manifest{Titulo: cfg.TituloVitrine}
	used := map[string]bool{}
	for _, f := range files {
		ce := cache[f.rel]
		if ce.Hash == "" || ce.W == 0 {
			continue
		}
		if !remote["img/"+ce.Hash+".webp"] || !remote["th/"+ce.Hash+".webp"] {
			continue
		}
		used["img/"+ce.Hash+".webp"] = true
		used["th/"+ce.Hash+".webp"] = true
		m.Itens = append(m.Itens, Item{Nome: f.name, Categoria: f.cat, Hash: ce.Hash, W: ce.W, H: ce.H, Bytes: sizes[ce.Hash]})
		m.TotalBytes += sizes[ce.Hash]
	}
	m.Total = len(m.Itens)
	itemsJSON, _ := json.Marshal(m.Itens)
	sig := fmt.Sprintf("%x", sha1.Sum(append(itemsJSON, []byte(m.Titulo)...)))

	if sig != lastSent {
		m.Versao = time.Now().Format("2006-01-02T15:04:05")
		b, _ := json.Marshal(m)
		if err := put("manifest.json", b); err != nil {
			return fmt.Errorf("falha ao publicar a lista: %w", err)
		}
		lastSent = sig
		saveCache()
		logf("Catalogo atualizado na nuvem: %d imagens (%.0f MB). Os vendedores ja podem atualizar.", m.Total, float64(m.TotalBytes)/1e6)
	} else if len(todo) == 0 {
		logf("Nada mudou. %d imagens no catalogo.", m.Total)
	}

	// 5. apaga da nuvem o que saiu da pasta
	var del []string
	for name := range remote {
		if !used[name] {
			del = append(del, name)
		}
	}
	if len(del) > 0 && failed == 0 {
		if err := deleteRemote(del); err != nil {
			logf("aviso: nao consegui apagar imagens antigas: %v", err)
		} else {
			logf("Removidas da nuvem %d imagens antigas.", len(del)/2)
		}
	}

	// limpa o cache de arquivos que nao existem mais
	exist := map[string]bool{}
	for _, f := range files {
		exist[f.rel] = true
	}
	cacheMu.Lock()
	for k := range cache {
		if !exist[k] {
			delete(cache, k)
		}
	}
	cacheMu.Unlock()
	saveCache()
	return nil
}

func processAndUpload(f localFile, remote map[string]bool) error {
	fh, err := os.Open(f.abs)
	if err != nil {
		return err
	}
	src, _, err := image.Decode(fh)
	fh.Close()
	if err != nil {
		return fmt.Errorf("imagem invalida: %w", err)
	}
	h := cache[f.rel].Hash

	full := resize(src, cfg.LarguraImagem)
	var bf bytes.Buffer
	if err := webp.Encode(&bf, full, webp.Options{Quality: cfg.QualidadeImg, Method: 4}); err != nil {
		return err
	}
	thumb := resize(full, cfg.LarguraMiniat)
	var bt bytes.Buffer
	if err := webp.Encode(&bt, thumb, webp.Options{Quality: 60, Method: 4}); err != nil {
		return err
	}
	if err := put("img/"+h+".webp", bf.Bytes()); err != nil {
		return err
	}
	if err := put("th/"+h+".webp", bt.Bytes()); err != nil {
		return err
	}
	cacheMu.Lock()
	ce := cache[f.rel]
	ce.W, ce.H = full.Bounds().Dx(), full.Bounds().Dy()
	cache[f.rel] = ce
	sizes[h] = int64(bf.Len())
	remote["img/"+h+".webp"] = true
	remote["th/"+h+".webp"] = true
	cacheMu.Unlock()
	return nil
}

func fillDims(f localFile) {
	fh, err := os.Open(f.abs)
	if err != nil {
		return
	}
	c, _, err := image.DecodeConfig(fh)
	fh.Close()
	if err != nil || c.Width == 0 {
		return
	}
	w, h := c.Width, c.Height
	if w > cfg.LarguraImagem {
		h = int(float64(h) * float64(cfg.LarguraImagem) / float64(w))
		w = cfg.LarguraImagem
	}
	cacheMu.Lock()
	ce := cache[f.rel]
	ce.W, ce.H = w, h
	cache[f.rel] = ce
	cacheMu.Unlock()
}

func resize(src image.Image, w int) image.Image {
	b := src.Bounds()
	if b.Dx() <= w {
		dst := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
		draw.Draw(dst, dst.Bounds(), src, b.Min, draw.Src)
		return dst
	}
	h := int(float64(b.Dy()) * float64(w) / float64(b.Dx()))
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.CatmullRom.Scale(dst, dst.Bounds(), src, b, draw.Over, nil)
	return dst
}

// ---------- comunicacao com a nuvem ----------

func call(method, action string, q url.Values, body []byte) ([]byte, error) {
	if q == nil {
		q = url.Values{}
	}
	q.Set("action", action)
	var lastErr error
	for attempt := 0; attempt < 3; attempt++ {
		req, _ := http.NewRequest(method, cfg.URL+"?"+q.Encode(), bytes.NewReader(body))
		req.Header.Set("x-sync-token", cfg.Token)
		req.Header.Set("Content-Type", "application/octet-stream")
		resp, err := client.Do(req)
		if err != nil {
			lastErr = err
			time.Sleep(time.Duration(attempt+1) * 3 * time.Second)
			continue
		}
		rb, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode == 401 {
			return nil, errors.New("senha de envio recusada (token)")
		}
		if resp.StatusCode >= 300 {
			lastErr = fmt.Errorf("HTTP %d: %s", resp.StatusCode, string(rb))
			time.Sleep(time.Duration(attempt+1) * 3 * time.Second)
			continue
		}
		return rb, nil
	}
	return nil, lastErr
}

func listRemote() (map[string]bool, error) {
	b, err := call("GET", "list", nil, nil)
	if err != nil {
		return nil, err
	}
	var r struct {
		Names []string         `json:"names"`
		Sizes map[string]int64 `json:"sizes"`
	}
	if err := json.Unmarshal(b, &r); err != nil {
		return nil, err
	}
	m := map[string]bool{}
	cacheMu.Lock()
	for _, n := range r.Names {
		m[n] = true
		if strings.HasPrefix(n, "img/") && r.Sizes[n] > 0 {
			sizes[strings.TrimSuffix(strings.TrimPrefix(n, "img/"), ".webp")] = r.Sizes[n]
		}
	}
	cacheMu.Unlock()
	return m, nil
}

func put(path string, data []byte) error {
	_, err := call("POST", "put", url.Values{"path": {path}}, data)
	return err
}

func deleteRemote(paths []string) error {
	b, _ := json.Marshal(map[string]any{"paths": paths})
	_, err := call("POST", "delete", nil, b)
	return err
}

// ---------- iniciar com o Windows ----------

func installStartup(on bool) {
	// Registro do Windows (HKCU\...\Run): abre escondido ao ligar o PC, sem janela preta.
	// Nunca apaga nenhum arquivo do computador.
	k, _, err := registry.CreateKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Run`, registry.QUERY_VALUE|registry.SET_VALUE)
	if err != nil {
		return
	}
	defer k.Close()
	if !on {
		k.DeleteValue("Distribox")
		return
	}
	exe, _ := os.Executable()
	cmd := `"` + exe + `"`
	if old, _, err := k.GetStringValue("Distribox"); err == nil && old == cmd {
		return
	}
	if k.SetStringValue("Distribox", cmd) == nil {
		logf("Configurado para abrir sozinho quando o computador ligar.")
	}
}

var primeiraVez bool

func avisoUmaVez(titulo, texto string) {
	t, _ := windows.UTF16PtrFromString(titulo)
	m, _ := windows.UTF16PtrFromString(texto)
	windows.MessageBox(0, m, t, windows.MB_OK|windows.MB_ICONINFORMATION|windows.MB_SETFOREGROUND)
}
