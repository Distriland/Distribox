'use strict';
// Distribox - vitrine offline do catalogo.
// As imagens ficam guardadas no aparelho (Cache Storage). "Atualizar" baixa so o que mudou
// e apaga do aparelho o que saiu do catalogo.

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

const $ = (id) => document.getElementById(id);
const urlOf = (kind, id) => `${BASE}${kind}/${id}.webp`;

let manifest = null;   // catalogo instalado no aparelho
let remote = null;     // ultima versao vista na nuvem
let pendingDiff = null;
let category = '';
let query = '';
let visible = [];
let busy = false;

// ---------- utilidades ----------
function fmtMB(b) { return (b / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: b < 1e7 ? 1 : 0 }) + ' MB'; }
function fmtDate(ts) {
  const d = new Date(ts);
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' às ' +
    d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
function loadLocal() {
  try { manifest = JSON.parse(localStorage.getItem(LS_MANIFEST) || 'null'); } catch (_) { manifest = null; }
}

// ---------- tela ----------
function renderCats() {
  const nav = $('cats');
  nav.textContent = '';
  if (!manifest) return;
  const cats = [];
  for (const it of manifest.itens) if (!cats.includes(it.c)) cats.push(it.c);
  const mk = (label, val) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (val === category) b.className = 'sel';
    b.addEventListener('click', () => { category = val; renderCats(); renderGrid(); scrollTo(0, 0); });
    nav.appendChild(b);
  };
  mk('Todas', '');
  cats.forEach((c) => mk(c, c));
  const sel = nav.querySelector('.sel');
  if (sel) sel.scrollIntoView({ inline: 'center', block: 'nearest' });
}

function renderGrid() {
  const grid = $('grid');
  grid.textContent = '';
  if (!manifest) return;
  const q = query.trim().toUpperCase();
  visible = manifest.itens.filter((it) =>
    (!category || it.c === category) &&
    (!q || it.n.toUpperCase().includes(q) || it.c.toUpperCase().includes(q)));
  const frag = document.createDocumentFragment();
  let lastCat = null;
  visible.forEach((it, i) => {
    if (!category && !q && it.c !== lastCat) {
      const h = document.createElement('div');
      h.className = 'sec';
      h.textContent = it.c;
      frag.appendChild(h);
      lastCat = it.c;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cell';
    const img = document.createElement('img');
    img.className = 'ph';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = it.n;
    img.src = urlOf('th', it.id);
    const lb = document.createElement('span');
    lb.className = 'lb';
    lb.textContent = it.n;
    b.append(img, lb);
    b.addEventListener('click', () => openViewer(i));
    frag.appendChild(b);
  });
  if (!visible.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'Nenhuma página encontrada.';
    frag.appendChild(p);
  }
  grid.appendChild(frag);
}

function renderStatus() {
  const online = navigator.onLine;
  const net = $('net');
  net.textContent = online ? 'Online' : 'Offline';
  net.className = 'pill ' + (online ? 'on' : 'off');
  $('btnUpdate').disabled = !online || busy;
  $('btnUpdate').classList.toggle('dot', !!(pendingDiff && pendingDiff.changes));
  if (manifest) $('title').textContent = manifest.titulo || 'Catálogo';

  const synced = Number(localStorage.getItem(LS_SYNCED) || 0);
  $('foot').textContent = manifest
    ? `${manifest.total} páginas · ${fmtMB(manifest.total_bytes)} · atualizado em ${fmtDate(synced)}`
    : '';

  const banner = $('banner');
  banner.textContent = '';
  let msg = '';
  let action = false;
  if (pendingDiff && pendingDiff.changes) {
    const parts = [];
    if (pendingDiff.added) parts.push(`${pendingDiff.added} nova(s)`);
    if (pendingDiff.removed) parts.push(`${pendingDiff.removed} removida(s)`);
    if (!parts.length) parts.push('ordem ou marcas alteradas');
    msg = `Catálogo novo disponível: ${parts.join(', ')} (${fmtMB(pendingDiff.bytes)}).`;
    action = online;
  } else if (manifest && Date.now() - synced > 24 * 3600e3) {
    const days = Math.floor((Date.now() - synced) / 86400e3);
    msg = online
      ? `Catálogo sem verificar há ${days || 1} dia(s). Toque em Atualizar.`
      : `Catálogo sem atualizar há ${days || 1} dia(s). Conecte-se à internet para atualizar.`;
    action = online;
  }
  banner.hidden = !msg;
  if (msg) {
    const s = document.createElement('span');
    s.textContent = msg;
    banner.appendChild(s);
    if (action) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn';
      b.textContent = 'Atualizar';
      b.addEventListener('click', () => update(true));
      banner.appendChild(b);
    }
  }
  $('empty').hidden = !!manifest || busy;
  $('btnFirst').disabled = !online;
  $('emptyInfo').textContent = online
    ? (remote ? `${remote.total} páginas, cerca de ${fmtMB(remote.total_bytes + remote.total * THUMB_EST)}.` : '')
    : 'Sem internet agora.';
}

function showProgress(title, done, total, text) {
  $('progress').hidden = false;
  $('progTitle').textContent = title;
  $('progBar').style.width = total ? `${Math.round((done / total) * 100)}%` : '0';
  $('progText').textContent = text || '';
}

// ---------- sincronizacao ----------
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
    remote = await fetchRemote();
    pendingDiff = await computeDiff(remote);
    if (!pendingDiff.changes) localStorage.setItem(LS_SYNCED, String(Date.now()));
    // Sem gastar dados moveis: baixa sozinho so quando nao esta no 4G.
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
  if (!navigator.onLine) { alertMsg('Sem internet. Conecte-se e tente de novo.'); return; }
  busy = true;
  renderStatus();
  try {
    showProgress('Procurando novidades…', 0, 0);
    remote = await fetchRemote();
    const d = await computeDiff(remote);
    const total = d.need.length;
    let done = 0, failed = 0, idx = 0;
    const title = manifest ? 'Atualizando catálogo…' : 'Baixando catálogo…';
    showProgress(title, 0, total, total ? `0 de ${total} arquivos (${fmtMB(d.bytes)})` : '');
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

    async function worker() {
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
    }
    await Promise.all([worker(), worker(), worker(), worker()]);

    if (failed) {
      alertMsg(`${failed} arquivo(s) não baixaram. A internet caiu? Toque em Atualizar de novo para continuar de onde parou.`);
    } else {
      for (const u of d.stale) await d.cache.delete(u);
      manifest = remote;
      localStorage.setItem(LS_MANIFEST, JSON.stringify(manifest));
      localStorage.setItem(LS_SYNCED, String(Date.now()));
      pendingDiff = null;
      if (category && !manifest.itens.some((i) => i.c === category)) category = '';
      renderCats();
      renderGrid();
      if (userAsked) toast(total || d.stale.length ? 'Catálogo atualizado!' : 'O catálogo já estava atualizado.');
    }
  } catch (e) {
    alertMsg('Não consegui atualizar agora. Verifique a internet e tente de novo.');
    console.warn(e);
  } finally {
    busy = false;
    $('progress').hidden = true;
    renderStatus();
  }
}

function alertMsg(t) { toast(t, 6000); }
function toast(t, ms = 2500) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#14203d;color:#fff;padding:12px 16px;border-radius:10px;z-index:20;max-width:90vw;font-size:15px;box-shadow:0 4px 14px rgba(0,0,0,.3)';
    document.body.appendChild(el);
  }
  el.textContent = t;
  el.hidden = false;
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.hidden = true; }, ms);
}

// ---------- visualizador com zoom ----------
const V = { i: 0, s: 1, x: 0, y: 0, bw: 0, bh: 0, W: 0, H: 0, ptrs: new Map(), pinch: null, drag: null, lastTap: 0 };
const vimg = $('vimg');

function openViewer(i) {
  V.i = i;
  $('viewer').hidden = false;
  document.body.classList.add('lock');
  history.pushState({ viewer: true }, '');
  showImage();
}
function closeViewer(fromPop) {
  if ($('viewer').hidden) return;
  $('viewer').hidden = true;
  document.body.classList.remove('lock');
  if (!fromPop && history.state && history.state.viewer) history.back();
}
function showImage() {
  const it = visible[V.i];
  if (!it) return;
  $('vname').textContent = `${it.n}  (${V.i + 1}/${visible.length})`;
  V.W = innerWidth; V.H = innerHeight;
  const r = Math.min(V.W / it.w, V.H / it.h);
  V.bw = it.w * r; V.bh = it.h * r;
  vimg.style.position = 'absolute';
  vimg.style.left = '0'; vimg.style.top = '0';
  vimg.style.maxWidth = 'none'; vimg.style.maxHeight = 'none';
  vimg.style.width = V.bw + 'px'; vimg.style.height = V.bh + 'px';
  vimg.src = urlOf('img', it.id);
  reset();
  [V.i - 1, V.i + 1].forEach((j) => { if (visible[j]) { const p = new Image(); p.src = urlOf('img', visible[j].id); } });
}
function reset() { V.s = 1; V.x = (V.W - V.bw) / 2; V.y = (V.H - V.bh) / 2; apply(); }
function apply(anim) {
  vimg.style.transition = anim ? 'transform .2s' : 'none';
  vimg.style.transform = `translate(${V.x}px,${V.y}px) scale(${V.s})`;
}
function clamp() {
  const sw = V.bw * V.s, sh = V.bh * V.s;
  V.x = sw <= V.W ? (V.W - sw) / 2 : Math.min(0, Math.max(V.W - sw, V.x));
  V.y = sh <= V.H ? (V.H - sh) / 2 : Math.min(0, Math.max(V.H - sh, V.y));
}
function zoomAt(px, py, ns) {
  const cx = (px - V.x) / V.s, cy = (py - V.y) / V.s;
  V.s = ns; V.x = px - cx * ns; V.y = py - cy * ns;
}
function go(d) {
  const j = V.i + d;
  if (j < 0 || j >= visible.length) { reset(); apply(true); return; }
  V.i = j;
  showImage();
}

const stage = $('stage');
stage.addEventListener('pointerdown', (e) => {
  stage.setPointerCapture(e.pointerId);
  V.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (V.ptrs.size === 2) {
    const [a, b] = [...V.ptrs.values()];
    V.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: V.s, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, x: V.x, y: V.y };
    V.drag = null;
  } else if (V.ptrs.size === 1) {
    V.drag = { sx: e.clientX, sy: e.clientY, x: V.x, y: V.y, moved: false };
  }
});
stage.addEventListener('pointermove', (e) => {
  if (!V.ptrs.has(e.pointerId)) return;
  V.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (V.pinch && V.ptrs.size >= 2) {
    const [a, b] = [...V.ptrs.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    const ns = Math.min(6, Math.max(1, V.pinch.s * d / V.pinch.d));
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const cx = (V.pinch.mx - V.pinch.x) / V.pinch.s, cy = (V.pinch.my - V.pinch.y) / V.pinch.s;
    V.s = ns; V.x = mx - cx * ns; V.y = my - cy * ns;
    apply();
  } else if (V.drag) {
    const dx = e.clientX - V.drag.sx, dy = e.clientY - V.drag.sy;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) V.drag.moved = true;
    if (V.s > 1.01) { V.x = V.drag.x + dx; V.y = V.drag.y + dy; }
    else { V.x = V.drag.x + dx; }
    apply();
  }
});
function endPtr(e) {
  if (!V.ptrs.has(e.pointerId)) return;
  V.ptrs.delete(e.pointerId);
  if (V.pinch) {
    if (V.ptrs.size < 2) {
      V.pinch = null;
      if (V.s < 1.05) reset(); else { clamp(); }
      apply(true);
      const rest = [...V.ptrs.values()][0];
      V.drag = rest ? { sx: rest.x, sy: rest.y, x: V.x, y: V.y, moved: true } : null;
    }
    return;
  }
  if (!V.drag) return;
  const dx = e.clientX - V.drag.sx;
  const moved = V.drag.moved;
  V.drag = null;
  if (V.s <= 1.01) {
    if (moved && Math.abs(dx) > 60) { go(dx < 0 ? 1 : -1); return; }
    reset(); apply(true);
  } else { clamp(); apply(true); }
  if (!moved) {
    const now = Date.now();
    if (now - V.lastTap < 300) {
      if (V.s > 1.01) reset(); else { zoomAt(e.clientX, e.clientY, 2.5); clamp(); }
      apply(true);
      V.lastTap = 0;
    } else V.lastTap = now;
  }
}
stage.addEventListener('pointerup', endPtr);
stage.addEventListener('pointercancel', endPtr);
stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  const ns = Math.min(6, Math.max(1, V.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
  zoomAt(e.clientX, e.clientY, ns);
  if (ns === 1) reset(); else clamp();
  apply();
}, { passive: false });

$('vclose').addEventListener('click', () => closeViewer(false));
$('vprev').addEventListener('click', () => go(-1));
$('vnext').addEventListener('click', () => go(1));
addEventListener('keydown', (e) => {
  if ($('viewer').hidden) return;
  if (e.key === 'ArrowRight') go(1);
  else if (e.key === 'ArrowLeft') go(-1);
  else if (e.key === 'Escape') closeViewer(false);
});
addEventListener('popstate', () => closeViewer(true));
addEventListener('resize', () => { if (!$('viewer').hidden) showImage(); });

// Compartilhar a pagina (ex.: WhatsApp do cliente). Converte para JPG, que todo app aceita.
$('vshare').addEventListener('click', async () => {
  const it = visible[V.i];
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
    if (e && e.name !== 'AbortError') toast('Não foi possível compartilhar esta imagem.');
  }
});

// ---------- inicio ----------
let searchT;
$('search').addEventListener('input', (e) => {
  clearTimeout(searchT);
  searchT = setTimeout(() => { query = e.target.value; renderGrid(); }, 150);
});
$('btnUpdate').addEventListener('click', () => update(true));
$('btnFirst').addEventListener('click', () => update(true));
addEventListener('online', () => { renderStatus(); check(); });
addEventListener('offline', renderStatus);
document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
setInterval(check, 30 * 60e3);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn('sw', e));

loadLocal();
renderCats();
renderGrid();
renderStatus();
check();
