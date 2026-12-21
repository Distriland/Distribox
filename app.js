'use strict';
// Distribox - catálogo Distriland offline.
// As páginas ficam guardadas no aparelho (Cache Storage). "Atualizar" baixa só o que mudou
// e apaga do aparelho o que saiu do catálogo (igual ao Dropbox).

const DEFAULT_BASE = 'https://xfqfvjmegdbeflnswpek.supabase.co/storage/v1/object/public/catalogo/';
const BASE = (() => {
  const q = new URLSearchParams(location.search).get('base');
  if (q) localStorage.setItem('dbx-base', q);
  return localStorage.getItem('dbx-base') || DEFAULT_BASE;
})();
const IMG_CACHE = 'dbx-imgs';
const LS_MANIFEST = 'dbx-manifest';
const LS_SYNCED = 'dbx-synced-at';
const THUMB_EST = 20000;
const TABS = [
  { id: 'completo', nome: 'Catálogo completo', cls: '', f: () => true },
  { id: 'lancamentos', nome: 'Lançamentos', cls: 'lan', f: (it) => it.c === 'NOV' },
  { id: 'promocoes', nome: 'Promoções', cls: 'pro', f: (it) => it.c === 'PROMO' },
];

const $ = (id) => document.getElementById(id);
const urlOf = (kind, id) => `${BASE}${kind}/${id}.webp`;
const isMobile = () => innerWidth <= 700;

let manifest = null;
let pendingDiff = null;
let busy = false;
let tab = 'completo';
let marca = '';      // aba temporária de marca escolhida na busca
let list = [];       // páginas da aba atual
let cur = 0;

// ---------- utilidades ----------
function fmtMB(b) { return (b / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: b < 1e7 ? 1 : 0 }) + ' MB'; }
function fmtDate(ts) {
  const d = new Date(ts);
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' ' +
    d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function toast(t, ms = 2800) {
  const e = $('toast');
  e.textContent = t;
  e.hidden = false;
  clearTimeout(e._t);
  e._t = setTimeout(() => { e.hidden = true; }, ms);
}
function loadLocal() {
  try { manifest = JSON.parse(localStorage.getItem(LS_MANIFEST) || 'null'); } catch (_) { manifest = null; }
}

// ---------- abas e páginas ----------
function currentFilter() {
  if (marca) return (it) => it.c === marca;
  return (TABS.find((t) => t.id === tab) || TABS[0]).f;
}

function tabName() {
  return marca || (TABS.find((t) => t.id === tab) || TABS[0]).nome;
}

function renderTabs() {
  const nav = $('mnav');
  nav.textContent = '';
  $('sec').textContent = manifest && !marca ? tabName() : '';
  $('sec').hidden = !!marca;
  $('filtro').hidden = !marca;
  $('filtroN').textContent = marca;
  if (!manifest) return;
  const add = (cls, nome, n, pressed, onClick) => {
    const b = el('button', cls);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(pressed));
    b.append(el('i'), nome, el('small', '', String(n)));
    b.addEventListener('click', () => { closeDrawers(); onClick(); });
    nav.appendChild(b);
  };
  for (const t of TABS) {
    const n = manifest.itens.filter(t.f).length;
    if (!n && t.id !== 'completo') continue;
    add(t.cls, t.nome, n, !marca && tab === t.id, () => { marca = ''; tab = t.id; build(0); });
  }
  if (marca) {
    add('mar', `${marca} (tocar para tirar)`, manifest.itens.filter((it) => it.c === marca).length, true, limparMarca);
  }
}

function limparMarca() {
  const id = list[cur] && list[cur].id;
  marca = '';
  tab = 'completo';
  const all = manifest ? manifest.itens : [];
  const pos = id ? all.findIndex((i) => i.id === id) : 0;
  build(pos >= 0 ? pos : 0);
}
$('filtro').addEventListener('click', limparMarca);

function pageSize(it) {
  const st = $('track');
  const W = st.clientWidth;
  const H = st.clientHeight;
  const ar = it.h / it.w;
  let w = W, h = W * ar;
  if (h > H) { h = H; w = H / ar; }
  return [Math.floor(w), Math.floor(h)];
}

function build(start) {
  list = manifest ? manifest.itens.filter(currentFilter()) : [];
  renderTabs();
  const track = $('track');
  track.textContent = '';
  list.forEach((it, i) => {
    const s = el('div', 'slide');
    const b = el('button', 'pg');
    b.type = 'button';
    b.setAttribute('aria-label', `Ampliar página ${i + 1} (${it.n})`);
    const img = el('img');
    img.alt = it.n;
    img.decoding = 'async';
    b.appendChild(img);
    b.addEventListener('click', (e) => tapPage(i, e));
    s.appendChild(b);
    track.appendChild(s);
  });
  layout();
  go(Math.min(Math.max(start || 0, 0), Math.max(list.length - 1, 0)), false);
}

// Toque simples mostra/esconde o menu; toque duplo amplia.
let tapT = null, uiT = null;
function showUI(on) {
  document.body.classList.toggle('ui', on);
  clearTimeout(uiT);
  if (on) uiT = setTimeout(() => { if (!document.querySelector('.gav.ab:not(.meio)')) showUI(false); }, 6000);
}
function tapPage(i, e) {
  if (tapT) {
    clearTimeout(tapT); tapT = null;
    showUI(false);
    openZoom(i, e.clientX, e.clientY);
    return;
  }
  tapT = setTimeout(() => { tapT = null; showUI(!document.body.classList.contains('ui')); hideHint(); }, 260);
}
$('track').addEventListener('touchstart', (e) => {
  if (e.touches.length === 2) { e.preventDefault(); showUI(false); openZoom(cur); }
}, { passive: false });
document.querySelector('.top').addEventListener('pointerdown', () => showUI(true));

function layout() {
  const slides = $('track').children;
  for (let i = 0; i < slides.length; i++) {
    const [w, h] = pageSize(list[i]);
    const pg = slides[i].firstChild;
    pg.style.width = w + 'px';
    pg.style.height = h + 'px';
  }
  const first = slides[0] && slides[0].firstChild;
  if (first) {
    const gap = ($('track').clientWidth - first.offsetWidth) / 2;
    $('stage').style.setProperty('--sx', Math.max(10, gap - 66) + 'px');
  }
}

function hydrate() {
  const slides = $('track').children;
  for (let j = cur - 2; j <= cur + 2; j++) {
    if (j < 0 || j >= slides.length) continue;
    const img = slides[j].querySelector('img');
    if (!img.getAttribute('src')) img.src = urlOf('img', list[j].id);
  }
}

function updateCounter() {
  const t = list.length ? `${cur + 1} / ${list.length}` : '– / –';
  $('cnt').textContent = t;
  $('sAnt').disabled = $('sPri').disabled = cur <= 0;
  $('sProx').disabled = $('sUlt').disabled = cur >= list.length - 1;
  if (list.length) history.replaceState(history.state, '', `#pagina-${cur + 1}`);
}

function go(i, smooth = true) {
  if (!list.length) { updateCounter(); return; }
  i = Math.min(Math.max(i, 0), list.length - 1);
  cur = i;
  const track = $('track');
  track.scrollTo({ left: i * track.clientWidth, behavior: smooth ? 'smooth' : 'auto' });
  hydrate();
  updateCounter();
}

let scrollT;
$('track').addEventListener('scroll', () => {
  const track = $('track');
  const i = Math.round(track.scrollLeft / track.clientWidth);
  if (i !== cur && i >= 0 && i < list.length) { cur = i; hydrate(); updateCounter(); hideHint(); }
  clearTimeout(scrollT);
  scrollT = setTimeout(hydrate, 120);
}, { passive: true });

$('sAnt').addEventListener('click', () => go(cur - 1));
$('sProx').addEventListener('click', () => go(cur + 1));
$('sPri').addEventListener('click', () => go(0));
$('sUlt').addEventListener('click', () => go(list.length - 1));
addEventListener('keydown', (e) => {
  if (!$('zoom').hidden) return;
  if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') go(cur + 1);
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(cur - 1);
  else if (e.key === 'Home') go(0);
  else if (e.key === 'End') go(list.length - 1);
});
let resizeT;
addEventListener('resize', () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => { layout(); go(cur, false); if (!$('zoom').hidden) zShow(); }, 120);
});
function hideHint() {
  const d = $('dica');
  if (!d.hidden) { d.style.opacity = '0'; setTimeout(() => { d.hidden = true; }, 400); localStorage.setItem('dbx-dica', '1'); }
}
if (localStorage.getItem('dbx-dica')) $('dica').hidden = true;

// ---------- gavetas: todas as páginas e busca ----------
function openDrawer(id) {
  closeDrawers();
  clearTimeout(uiT);
  $('veu').classList.add('ab');
  $(id).classList.add('ab');
  history.pushState({ gav: id }, '', location.hash);
}
function closeDrawers(fromPop) {
  const open = document.querySelector('.gav.lado.ab, .gav.esq.ab');
  $('veu').classList.remove('ab');
  document.querySelectorAll('.gav.lado, .gav.esq').forEach((g) => g.classList.remove('ab'));
  if (open && !fromPop && history.state && history.state.gav) history.back();
  if (open) showUI(false);
}
$('veu').addEventListener('click', () => closeDrawers());
document.querySelectorAll('[data-fecha]').forEach((b) => b.addEventListener('click', () => closeDrawers()));

function miniatura(it, label, onClick) {
  const b = el('button', 'mini');
  b.type = 'button';
  const img = el('img');
  img.loading = 'lazy';
  img.alt = it.n;
  img.src = urlOf('th', it.id);
  const s = el('span');
  s.append(el('b', '', label), it.n);
  b.append(img, s);
  b.addEventListener('click', onClick);
  return b;
}

function openGrade() {
  if (!list.length) return;
  const box = $('mins');
  box.textContent = '';
  $('gradeT').textContent = `${tabName()} · ${list.length} páginas`;
  list.forEach((it, i) => {
    const b = miniatura(it, String(i + 1), () => { closeDrawers(); go(i, false); });
    if (i === cur) b.classList.add('at');
    box.appendChild(b);
  });
  openDrawer('grade');
  const at = box.querySelector('.at');
  if (at) at.scrollIntoView({ block: 'center' });
}
$('cnt').addEventListener('click', openGrade);
$('mGrade').addEventListener('click', openGrade);
$('bMenu').addEventListener('click', () => { renderStatus(); openDrawer('menu'); });

function isFull() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }
$('mTela').addEventListener('click', async () => {
  closeDrawers();
  try {
    if (isFull()) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else await (document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen).call(document.documentElement);
  } catch (_) { toast('Este aparelho não permite tela cheia aqui.'); }
});
document.addEventListener('fullscreenchange', () => { $('mTelaT').textContent = isFull() ? 'Sair da tela cheia' : 'Tela cheia'; });

function renderBusca() {
  const q = $('q').value.trim().toUpperCase();
  const marcas = $('marcas');
  const res = $('res');
  marcas.textContent = '';
  res.textContent = '';
  if (!manifest) return;
  const cats = new Map();
  for (const it of manifest.itens) cats.set(it.c, (cats.get(it.c) || 0) + 1);
  const found = [...cats].filter(([c]) => !q || c.includes(q));
  for (const [c, n] of found) {
    const b = el('button');
    b.type = 'button';
    b.append(c, el('small', '', String(n)));
    b.addEventListener('click', () => { marca = c; closeDrawers(); build(0); });
    marcas.appendChild(b);
  }
  $('qInfo').textContent = q ? (found.length ? 'Marcas encontradas' : 'Nenhuma marca com esse nome') : 'Marcas';
  if (q) {
    const pages = manifest.itens.map((it, i) => [it, i]).filter(([it]) => it.n.toUpperCase().includes(q));
    pages.slice(0, 60).forEach(([it, i]) => {
      res.appendChild(miniatura(it, it.c, () => { marca = ''; tab = 'completo'; closeDrawers(); build(i); }));
    });
  }
}
const abrirBusca = () => { renderBusca(); openDrawer('busca'); setTimeout(() => $('q').focus(), 50); };
$('bBusca').addEventListener('click', abrirBusca);
$('mBusca').addEventListener('click', abrirBusca);
let qT;
$('q').addEventListener('input', () => { clearTimeout(qT); qT = setTimeout(renderBusca, 120); });

// ---------- status e avisos ----------
function renderStatus() {
  const online = navigator.onLine;
  const synced = Number(localStorage.getItem(LS_SYNCED) || 0);
  const st = $('st');
  st.className = 'st' + (online ? '' : ' off');
  st.textContent = online
    ? (synced ? `Última atualização: ${fmtDate(synced)}` : 'Online')
    : `Sem internet. Usando o catálogo guardado${synced ? ' de ' + fmtDate(synced) : ''}.`;
  $('bAtu').disabled = !online || busy;
  $('bAtu').classList.toggle('gira', busy);
  $('bAtu').lastChild.textContent = pendingDiff && pendingDiff.changes ? 'Atualizar (há novidades)' : 'Atualizar catálogo';
  $('badge').classList.toggle('on', !!(pendingDiff && pendingDiff.changes));

  // Aviso grande (vermelho = tem atualização, amarelo = muito tempo sem atualizar)
  const al = $('alerta');
  let txt = '', cls = '';
  if (manifest && !busy && pendingDiff && pendingDiff.changes) {
    const n = pendingDiff.added;
    txt = online
      ? (n ? `${n} página(s) nova(s) no catálogo · Toque para baixar` : 'Catálogo novo disponível · Toque para baixar')
      : 'Tem atualização · Conecte-se à internet para baixar';
    cls = online ? '' : 'amarelo parado';
  } else if (manifest && !busy && Date.now() - synced > 24 * 3600e3) {
    const days = Math.max(1, Math.floor((Date.now() - synced) / 86400e3));
    txt = online ? `Catálogo sem atualizar há ${days} dia(s) · Toque para atualizar` : `Catálogo sem atualizar há ${days} dia(s) · Conecte-se à internet`;
    cls = online ? 'amarelo' : 'amarelo parado';
  }
  al.hidden = !txt;
  al.className = 'alerta ' + cls;
  $('alertaT').textContent = txt;
  al.disabled = !online;
  $('boas').hidden = !!manifest || busy;
  $('bBaixar').disabled = !online;
}

function showProgress(title, done, total, text) {
  $('prog').hidden = false;
  $('progT').textContent = title;
  $('progB').style.width = total ? `${Math.round((done / total) * 100)}%` : '0';
  $('progX').textContent = text || '';
}

// ---------- sincronização (espelho) ----------
async function fetchRemote() {
  const r = await fetch(`${BASE}manifest.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const m = await r.json();
  if (!m || !Array.isArray(m.itens)) throw new Error('lista inválida');
  return m;
}

async function computeDiff(m) {
  const cache = await caches.open(IMG_CACHE);
  const have = new Set((await cache.keys()).map((k) => k.url));
  const want = new Set();
  const need = [];
  let bytes = 0;
  for (const it of m.itens) {
    for (const kind of ['th', 'img']) {
      const u = urlOf(kind, it.id);
      if (want.has(u)) continue;
      want.add(u);
      if (!have.has(u)) { need.push(u); bytes += kind === 'img' ? (it.b || 200000) : THUMB_EST; }
    }
  }
  const oldIds = new Set((manifest ? manifest.itens : []).map((i) => i.id));
  const newIds = new Set(m.itens.map((i) => i.id));
  let added = 0, removed = 0;
  newIds.forEach((id) => { if (!oldIds.has(id)) added++; });
  oldIds.forEach((id) => { if (!newIds.has(id)) removed++; });
  const stale = [...have].filter((u) => !want.has(u));
  const changes = need.length > 0 || stale.length > 0 || !manifest || manifest.versao !== m.versao;
  return { need, stale, bytes, added, removed, changes, cache };
}

async function check() {
  if (!navigator.onLine || busy) return;
  try {
    const remote = await fetchRemote();
    pendingDiff = await computeDiff(remote);
    if (!manifest) $('boasInfo').textContent = `${remote.total} páginas, cerca de ${fmtMB(remote.total_bytes + remote.total * THUMB_EST)}.`;
    if (!pendingDiff.changes) localStorage.setItem(LS_SYNCED, String(Date.now()));
    // Baixa sozinho quando não está nos dados móveis.
    const c = navigator.connection;
    const onCellular = c && (c.type === 'cellular' || c.saveData);
    if (manifest && pendingDiff.changes && !onCellular) await update(false);
  } catch (e) {
    console.warn('check', e);
  }
  renderStatus();
}

async function update(userAsked) {
  if (busy) return;
  if (!navigator.onLine) { toast('Sem internet. Conecte-se e tente de novo.'); return; }
  busy = true;
  renderStatus();
  const keep = list[cur] && list[cur].id;
  try {
    showProgress('Procurando novidades…', 0, 0);
    const remote = await fetchRemote();
    const d = await computeDiff(remote);
    const total = d.need.length;
    let done = 0, failed = 0, idx = 0;
    const title = manifest ? 'Atualizando catálogo…' : 'Baixando catálogo…';
    showProgress(title, 0, total, total ? `0 de ${total} arquivos (${fmtMB(d.bytes)})` : '');
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

    const worker = async () => {
      while (idx < d.need.length) {
        const u = d.need[idx++];
        let ok = false;
        for (let t = 0; t < 3 && !ok; t++) {
          try {
            const r = await fetch(u, { cache: 'no-store', mode: 'cors' });
            if (r.ok) { await d.cache.put(u, r); ok = true; }
          } catch (_) { await new Promise((res) => setTimeout(res, 1000 * (t + 1))); }
        }
        if (!ok) failed++;
        done++;
        showProgress(title, done, total, `${done} de ${total} arquivos`);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);

    if (failed) {
      toast(`${failed} arquivo(s) não baixaram. A internet caiu? Toque em Atualizar para continuar de onde parou.`, 7000);
    } else {
      for (const u of d.stale) await d.cache.delete(u);
      manifest = remote;
      localStorage.setItem(LS_MANIFEST, JSON.stringify(manifest));
      localStorage.setItem(LS_SYNCED, String(Date.now()));
      pendingDiff = null;
      if (marca && !manifest.itens.some((i) => i.c === marca)) marca = '';
      list = manifest.itens.filter(currentFilter());
      const pos = keep ? list.findIndex((i) => i.id === keep) : -1;
      build(pos >= 0 ? pos : Math.min(cur, list.length - 1));
      if (userAsked) toast(total || d.stale.length ? 'Catálogo atualizado!' : 'O catálogo já estava atualizado.');
    }
  } catch (e) {
    toast('Não consegui atualizar agora. Verifique a internet e tente de novo.', 6000);
    console.warn(e);
  } finally {
    busy = false;
    $('prog').hidden = true;
    renderStatus();
  }
}
$('bAtu').addEventListener('click', () => { closeDrawers(); update(true); });
$('bBaixar').addEventListener('click', () => update(true));
$('alerta').addEventListener('click', () => { $('alerta').hidden = true; update(true); });

// ---------- página ampliada (zoom com os dedos) ----------
const Z = { i: 0, s: 1, x: 0, y: 0, bw: 0, bh: 0, W: 0, H: 0, ptrs: new Map(), pinch: null, drag: null, lastTap: 0 };
const zimg = $('zimg');

function openZoom(i, px, py) {
  Z.i = i;
  $('zoom').hidden = false;
  history.pushState({ zoom: true }, '', location.hash);
  zShow();
  if (px != null) { zAt(px, py, 2.5); zClamp(); zApply(true); }
  hideHint();
}
function closeZoom(fromPop) {
  if ($('zoom').hidden) return;
  $('zoom').hidden = true;
  if (Z.i !== cur) go(Z.i, false);
  if (!fromPop && history.state && history.state.zoom) history.back();
}
function zShow() {
  const it = list[Z.i];
  if (!it) return;
  $('zNome').textContent = `${Z.i + 1} / ${list.length} · ${it.n}`;
  Z.W = innerWidth; Z.H = innerHeight;
  const r = Math.min(Z.W / it.w, Z.H / it.h);
  Z.bw = it.w * r; Z.bh = it.h * r;
  zimg.style.width = Z.bw + 'px';
  zimg.style.height = Z.bh + 'px';
  zimg.src = urlOf('img', it.id);
  zReset();
}
function zReset() { Z.s = 1; Z.x = (Z.W - Z.bw) / 2; Z.y = (Z.H - Z.bh) / 2; zApply(); }
function zApply(anim) {
  zimg.style.transition = anim ? 'transform .2s' : 'none';
  zimg.style.transform = `translate(${Z.x}px,${Z.y}px) scale(${Z.s})`;
}
function zClamp() {
  const sw = Z.bw * Z.s, sh = Z.bh * Z.s;
  Z.x = sw <= Z.W ? (Z.W - sw) / 2 : Math.min(0, Math.max(Z.W - sw, Z.x));
  Z.y = sh <= Z.H ? (Z.H - sh) / 2 : Math.min(0, Math.max(Z.H - sh, Z.y));
}
function zAt(px, py, ns) {
  const cx = (px - Z.x) / Z.s, cy = (py - Z.y) / Z.s;
  Z.s = ns; Z.x = px - cx * ns; Z.y = py - cy * ns;
}
function zGo(d) {
  const j = Z.i + d;
  if (j < 0 || j >= list.length) { zReset(); zApply(true); return; }
  Z.i = j;
  zShow();
}

const zst = $('zst');
zst.addEventListener('pointerdown', (e) => {
  zst.setPointerCapture(e.pointerId);
  Z.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (Z.ptrs.size === 2) {
    const [a, b] = [...Z.ptrs.values()];
    Z.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: Z.s, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, x: Z.x, y: Z.y };
    Z.drag = null;
  } else if (Z.ptrs.size === 1) {
    Z.drag = { sx: e.clientX, sy: e.clientY, x: Z.x, y: Z.y, moved: false };
  }
});
zst.addEventListener('pointermove', (e) => {
  if (!Z.ptrs.has(e.pointerId)) return;
  Z.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (Z.pinch && Z.ptrs.size >= 2) {
    const [a, b] = [...Z.ptrs.values()];
    const ns = Math.min(6, Math.max(1, Z.pinch.s * Math.hypot(a.x - b.x, a.y - b.y) / Z.pinch.d));
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const cx = (Z.pinch.mx - Z.pinch.x) / Z.pinch.s, cy = (Z.pinch.my - Z.pinch.y) / Z.pinch.s;
    Z.s = ns; Z.x = mx - cx * ns; Z.y = my - cy * ns;
    zApply();
  } else if (Z.drag) {
    const dx = e.clientX - Z.drag.sx, dy = e.clientY - Z.drag.sy;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) Z.drag.moved = true;
    Z.x = Z.drag.x + dx;
    if (Z.s > 1.01) Z.y = Z.drag.y + dy;
    zApply();
  }
});
function zEnd(e) {
  if (!Z.ptrs.has(e.pointerId)) return;
  Z.ptrs.delete(e.pointerId);
  if (Z.pinch) {
    if (Z.ptrs.size < 2) {
      Z.pinch = null;
      if (Z.s < 1.05) zReset(); else zClamp();
      zApply(true);
      const rest = [...Z.ptrs.values()][0];
      Z.drag = rest ? { sx: rest.x, sy: rest.y, x: Z.x, y: Z.y, moved: true } : null;
    }
    return;
  }
  if (!Z.drag) return;
  const dx = e.clientX - Z.drag.sx;
  const moved = Z.drag.moved;
  Z.drag = null;
  if (Z.s <= 1.01) {
    if (moved && Math.abs(dx) > 60) { zGo(dx < 0 ? 1 : -1); return; }
    zReset(); zApply(true);
  } else { zClamp(); zApply(true); }
  if (!moved) {
    const now = Date.now();
    if (now - Z.lastTap < 300) {
      if (Z.s > 1.01) zReset(); else { zAt(e.clientX, e.clientY, 2.5); zClamp(); }
      zApply(true);
      Z.lastTap = 0;
    } else Z.lastTap = now;
  }
}
zst.addEventListener('pointerup', zEnd);
zst.addEventListener('pointercancel', zEnd);
zst.addEventListener('wheel', (e) => {
  e.preventDefault();
  const ns = Math.min(6, Math.max(1, Z.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
  zAt(e.clientX, e.clientY, ns);
  if (ns === 1) zReset(); else zClamp();
  zApply();
}, { passive: false });
$('zFecha').addEventListener('click', () => closeZoom(false));
addEventListener('keydown', (e) => {
  if ($('zoom').hidden) return;
  if (e.key === 'ArrowRight') zGo(1);
  else if (e.key === 'ArrowLeft') zGo(-1);
  else if (e.key === 'Escape') closeZoom(false);
});

// Compartilhar a página (ex.: WhatsApp do cliente). Converte para JPG, que todo app aceita.
$('zShare').addEventListener('click', async () => {
  const it = list[Z.i];
  if (!it) return;
  try {
    const blob = await (await fetch(urlOf('img', it.id))).blob();
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    const jpg = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.88));
    const file = new File([jpg], `${it.n}.jpg`, { type: 'image/jpeg' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: it.n });
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
  } catch (e) {
    if (e && e.name !== 'AbortError') toast('Não foi possível compartilhar esta página.');
  }
});

addEventListener('popstate', () => { closeZoom(true); closeDrawers(true); });

// ---------- início ----------
addEventListener('online', () => { renderStatus(); check(); });
addEventListener('offline', renderStatus);
document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
setInterval(check, 30 * 60e3);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn('sw', e));

loadLocal();
const m0 = /^#pagina-(\d+)$/.exec(location.hash);
build(m0 ? Number(m0[1]) - 1 : 0);
renderStatus();
check();
