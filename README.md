# Distribox — vitrine offline do catálogo Distriland

- **Vitrine (raiz deste repositório):** app web instalável (PWA) para os tablets Android. Guarda o catálogo no aparelho e funciona sem internet. O botão "Atualizar" baixa só as páginas novas ou alteradas e apaga do aparelho as que saíram.
- **`codigo/programa-pc`:** programa do Windows (`Distribox-Enviar.exe`) que lê a pasta do catálogo, otimiza as imagens (WebP) e envia para o Supabase a cada 5 minutos.
- **`codigo/supabase-funcao`:** função `catalogo-sync` do Supabase que recebe os envios do programa.

As imagens ficam no Supabase (bucket público `catalogo`), então para mudar a vitrine de lugar basta copiar os arquivos da raiz para outra hospedagem com HTTPS.

Compilar o programa do PC (precisa do token de envio):

```
cd codigo/programa-pc
GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-s -w -X main.defaultToken=TOKEN" -o Distribox-Enviar.exe .
```
