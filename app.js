import { APP_NAME, VERSION, ENGINE_FILES, LIBS, NEURAL_VOICES, SPEEDS, STUDIO_SENTENCES, STUDIO_TARGET, voiceUrls } from './config.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VOICE_CACHE = 'vr-voices-v1';
const ENGINE_CACHE = 'vr-engine-v1';

/* ---------------- Settings ---------------- */
const DEFAULTS = { onboarded: false, mode: 'device', neuralVoice: null, deviceVoice: null, rate: 1, theme: 'dark', wantsClone: false, breath: true };
const S = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem('vr.settings') || '{}'));
const saveSettings = () => localStorage.setItem('vr.settings', JSON.stringify(S));

/* ---------------- IndexedDB ---------------- */
const DB = {
  db: null,
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((res, rej) => {
      const r = indexedDB.open('voicereader', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('books', { keyPath: 'id' });
        d.createObjectStore('texts', { keyPath: 'id' });
        d.createObjectStore('recordings', { keyPath: 'idx' });
        d.createObjectStore('models', { keyPath: 'id' });
      };
      r.onsuccess = () => { this.db = r.result; res(this.db); };
      r.onerror = () => rej(r.error);
    });
  },
  async tx(store, mode, fn) {
    const d = await this.open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode); const st = t.objectStore(store);
      const req = fn(st);
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  },
  get(s, k) { return this.tx(s, 'readonly', (st) => st.get(k)); },
  put(s, v) { return this.tx(s, 'readwrite', (st) => st.put(v)); },
  del(s, k) { return this.tx(s, 'readwrite', (st) => st.delete(k)); },
  all(s) { return this.tx(s, 'readonly', (st) => st.getAll()); },
};

/* ---------------- UI helpers ---------------- */
let toastT;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), ms); }
function busy(text, pct) {
  const b = $('#busy');
  if (text === false) { b.classList.add('hidden'); return; }
  b.classList.remove('hidden'); $('#busy-text').textContent = text;
  $('#busy-bar').style.width = (pct == null ? 0 : Math.round(pct * 100)) + '%';
  $('#busy-bar').parentElement.style.display = pct == null ? 'none' : '';
}
function applyTheme() {
  document.documentElement.dataset.theme = S.theme;
  $('meta[name="theme-color"]').content = S.theme === 'light' ? '#fbf6ef' : '#1a1512';
  $('#theme-toggle').textContent = S.theme === 'light' ? '☾' : '☀︎';
  $('#s-light').checked = S.theme === 'light';
}
const loaded = {};
function loadScript(src) {
  if (loaded[src]) return loaded[src];
  return (loaded[src] = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.crossOrigin = 'anonymous';
    s.onload = res; s.onerror = () => { delete loaded[src]; rej(new Error('Could not load ' + src + ' (are you offline on first use?)')); };
    document.head.appendChild(s);
  }));
}
async function getPdfjs() {
  await loadScript(LIBS.PDF);
  const lib = window.pdfjsLib;
  if (!lib.GlobalWorkerOptions.workerSrc) {
    try { // blob worker from cached code: works offline and avoids cross-origin worker rules
      const code = await (await fetch(LIBS.PDF_WORKER)).text();
      lib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    } catch (e) { lib.GlobalWorkerOptions.workerSrc = LIBS.PDF_WORKER; }
  }
  return lib;
}
async function getJSZip() { await loadScript(LIBS.JSZIP); return window.JSZip; }

/* ---------------- Navigation ---------------- */
let current = null;
const backTarget = { voices: () => (S.onboarded ? 'settings' : 'welcome'), studio: () => (S.onboarded ? 'settings' : 'welcome'), reader: () => 'library', settings: () => 'library' };
function show(name, push = true) { const _pg = document.getElementById("pages"); if (_pg && name !== "reader") _pg.classList.add("hidden");
  if (current === 'reader' && name !== 'reader') Player.pause();
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
  current = name;
  const depth = (history.state && history.state.depth) || 0;
  if (push === 'replace') history.replaceState({ view: name, depth: 0 }, '');
  else if (push) history.pushState({ view: name, depth: depth + 1 }, '');
  if (name === 'library') renderLibrary();
  if (name === 'voices') renderVoices();
  if (name === 'studio') Studio.enter(); else Studio.leave();
  if (name === 'settings') renderSettings();
}
window.addEventListener('popstate', (e) => {
  const v = (e.state && e.state.view) || (S.onboarded ? 'library' : 'welcome');
  show(v, false);
});
$$('[data-back]').forEach((b) => b.addEventListener('click', () => {
  if (history.state && history.state.depth > 0) history.back();
  else show((backTarget[current] || (() => 'library'))(), 'replace');
}));

/* ---------------- Text processing ---------------- */
const segmenter = (typeof Intl !== 'undefined' && Intl.Segmenter) ? new Intl.Segmenter('en', { granularity: 'sentence' }) : null;
function splitSentences(text) {
  text = (text || '').replace(/\s+/g, ' ').trim();
  if (!text) return [];
  let parts;
  if (segmenter) parts = [...segmenter.segment(text)].map((s) => s.segment.trim());
  else parts = text.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)/g) || [text];
  const out = [];
  for (let p of parts) {
    p = p.trim(); if (!p) continue;
    // keep sentences short enough for fast synthesis: break at , ; : near 220 chars
    while (p.length > 260) {
      let cut = -1;
      for (const ch of ['; ', ': ', ', ', ' — ', ' - ']) { const i = p.lastIndexOf(ch, 220); if (i > 60) { cut = i + ch.length - 1; break; } }
      if (cut < 0) { cut = p.lastIndexOf(' ', 220); if (cut < 60) cut = 220; }
      out.push(p.slice(0, cut + 1).trim()); p = p.slice(cut + 1).trim();
    }
    if (p) out.push(p);
  }
  // merge fragments with no letters/digits (e.g. lone page numbers or punctuation) into neighbours
  const merged = [];
  for (const s of out) {
    if (merged.length && (!/[\p{L}\p{N}]/u.test(s) || s.length < 4)) merged[merged.length - 1] += ' ' + s;
    else merged.push(s);
  }
  return merged.filter((s) => /[\p{L}\p{N}]/u.test(s));
}
/* natural reading: split a sentence into clauses at , ; : — and give each a pause like a person would */
function endGap(t) {
  const q = /["'”’)\]]\s*$/.test(t); const c = t.replace(/["'”’)\]\s]+$/, '');
  let g = 200;
  if (/(\.\.\.|…)$/.test(c)) g = 720;
  else if (/[!?]$/.test(c)) g = 560;
  else if (/\.$/.test(c)) g = 480;
  else if (/[;:]$/.test(c)) g = 380;
  else if (/[—–-]$/.test(c)) g = 320;
  else if (/,$/.test(c)) g = 270;
  return g + (q ? 120 : 0);
}
const clauseCache = new Map();
function clausesOf(sent) {
  if (clauseCache.has(sent)) return clauseCache.get(sent);
  let parts = sent.split(/(?<=[,;:—–])\s+|\s+(?=[“"](?=\S))|(?<=\S[”"])\s+/u).map((x) => x.trim()).filter(Boolean);
  const out = [];
  for (const x of parts) {
    if (out.length && (out[out.length - 1].length < 14 || x.length < 8) && !/[;:]$/.test(out[out.length - 1])) out[out.length - 1] += ' ' + x;
    else out.push(x);
  }
  const res = out.filter((x) => /[\p{L}\p{N}]/u.test(x)).map((x) => ({ text: x, gap: endGap(x) }));
  if (!res.length) res.push({ text: sent, gap: endGap(sent) });
  if (clauseCache.size > 400) clauseCache.clear();
  clauseCache.set(sent, res); return res;
}
/* soft breath between sentences, made on the phone (no file) */
const Breath = {
  ctx: null, chars: 0,
  unlock() { try { if (!this.ctx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) this.ctx = new AC(); } if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume(); } catch (e) {} },
  play(ms) {
    try {
      if (!this.ctx) return; const c = this.ctx, d = Math.min(0.55, Math.max(0.28, ms / 1000 * 0.75));
      const n = Math.floor(c.sampleRate * d), b = c.createBuffer(1, n, c.sampleRate), a = b.getChannelData(0);
      let l = 0; for (let i = 0; i < n; i++) { l = 0.97 * l + 0.03 * (Math.random() * 2 - 1); a[i] = l * 6; }
      const src = c.createBufferSource(); src.buffer = b;
      const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 900; f.Q.value = 0.7;
      const g = c.createGain(), t = c.currentTime;
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.05, t + d * 0.45); g.gain.linearRampToValueAtTime(0.0001, t + d);
      src.connect(f); f.connect(g); g.connect(c.destination); src.start(t); src.stop(t + d + 0.02);
    } catch (e) {}
  },
};
function waitFor(ms, tok) { return new Promise((r) => setTimeout(r, ms)).then(() => tok === Player.token); }
/* some PDFs (like many ebook PDFs) hide their text with a shifted font code, so "Library" comes out as "/LEUDU\".
   Detect it by counting common English words and shift the letters back. */
const COMMON = /\b(the|and|of|to|in|is|that|for|it|with|as|was|on|be|you|this|are|by|not|but|have|from|or|at|we|an|they|his|he|she|her|their|what|will|can)\b/gi;
function engScore(t) { const w = Math.max(1, t.length / 6); const sp = (t.match(/ /g) || []).length / Math.max(1, t.length); if (t.length > 30 && sp < 0.08) return 0; return ((t.match(COMMON) || []).length) / w; }
function shiftText(t, k) { let o = ''; for (const ch of t) { const c = ch.charCodeAt(0); const n = c + k; o += (c < 128 && n >= 32 && n <= 126) ? String.fromCharCode(n) : (c < 32 && ch !== '\n' ? ' ' : ch); } return o; }
function fixGarbled(t) {
  if (!t || t.length < 30) return t;
  const base = engScore(t); if (base >= 0.06) return t;
  let best = t, bs = base;
  for (let k = -40; k <= 40; k++) { if (!k) continue; const d = shiftText(t, k); const sc = engScore(d); if (sc > bs) { bs = sc; best = d; } }
  return bs >= 0.08 && bs > base * 2 ? best.replace(/[ \t]+/g, ' ').trim() : t;
}
function fixBookPages(pages) {
  // find the shift once from the pages with the most text, then use it on every page
  const sample = pages.slice().sort((a, b) => b.length - a.length).slice(0, 6).join(' ');
  if (sample.length < 30 || engScore(sample) >= 0.06) return { pages, changed: false };
  let bk = 0, bs = engScore(sample);
  for (let k = -40; k <= 40; k++) { if (!k) continue; const sc = engScore(shiftText(sample, k)); if (sc > bs) { bs = sc; bk = k; } }
  if (!bk || bs < 0.08) return { pages, changed: false };
  return { pages: pages.map((p) => { const d = shiftText(p, bk).replace(/[ \t]+/g, ' ').trim(); return engScore(d) >= engScore(p) ? d : p; }), changed: true };
}
function cleanPageText(t) {
  return t.replace(/(\p{L})-\n(\p{Ll})/gu, '$1$2').replace(/\u00ad/g, '').replace(/\s*\n\s*/g, ' ').replace(/[ \t]+/g, ' ').trim();
}

/* ---------------- Importers ---------------- */
async function importPDF(file, onProg) {
  const pdfjs = await getPdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  let title = file.name.replace(/\.pdf$/i, '');
  try { const meta = await doc.getMetadata(); if (meta && meta.info && meta.info.Title && meta.info.Title.trim().length > 2) title = meta.info.Title.trim(); } catch (e) {}
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    let t = '';
    for (const it of tc.items) { if ('str' in it) t += it.str + (it.hasEOL ? '\n' : (it.str.endsWith(' ') ? '' : ' ')); }
    pages.push(cleanPageText(t));
    page.cleanup();
    onProg && onProg(i / doc.numPages, `Reading page ${i} of ${doc.numPages}…`);
  }
  await doc.destroy();
  const fx = fixBookPages(pages); if (fixGarbled(title) !== title) title = fixGarbled(title);
  return { title, type: 'PDF', pages: fx.pages };
}
function chunkText(text, size = 3000) {
  const paras = text.split(/\n\s*\n/); const pages = []; let cur = '';
  for (const p of paras) {
    const q = p.replace(/\s+/g, ' ').trim(); if (!q) continue;
    if (cur && (cur.length + q.length) > size) { pages.push(cur); cur = ''; }
    cur += (cur ? '\n\n' : '') + q;
    while (cur.length > size * 1.6) { const i = cur.lastIndexOf('. ', size) + 1 || size; pages.push(cur.slice(0, i).trim()); cur = cur.slice(i).trim(); }
  }
  if (cur) pages.push(cur);
  return pages;
}
async function importTXT(file) {
  return { title: file.name.replace(/\.txt$/i, ''), type: 'TXT', pages: chunkText(await file.text()) };
}
async function importEPUB(file, onProg) {
  const JSZip = await getJSZip();
  const zip = await JSZip.loadAsync(file);
  const xml = (s) => new DOMParser().parseFromString(s, 'application/xml');
  const container = xml(await zip.file('META-INF/container.xml').async('string'));
  const opfPath = container.getElementsByTagName('rootfile')[0].getAttribute('full-path');
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const opf = xml(await zip.file(opfPath).async('string'));
  const titleEl = opf.getElementsByTagName('dc:title')[0] || opf.getElementsByTagName('title')[0];
  const title = (titleEl && titleEl.textContent.trim()) || file.name.replace(/\.epub$/i, '');
  const manifest = {};
  for (const it of opf.getElementsByTagName('item')) manifest[it.getAttribute('id')] = it.getAttribute('href');
  const spine = [...opf.getElementsByTagName('itemref')].map((r) => manifest[r.getAttribute('idref')]).filter(Boolean);
  const pages = [];
  const BLOCK = /^(P|DIV|H[1-6]|LI|BR|TR|BLOCKQUOTE|SECTION|ARTICLE|PRE)$/;
  for (let i = 0; i < spine.length; i++) {
    const path = decodeURIComponent(base + spine[i].split('#')[0]);
    const f = zip.file(path); if (!f) continue;
    const html = await f.async('string');
    let doc = new DOMParser().parseFromString(html, 'application/xhtml+xml');
    if (doc.getElementsByTagName('parsererror').length) doc = new DOMParser().parseFromString(html, 'text/html');
    const body = doc.body || doc.getElementsByTagName('body')[0]; if (!body) continue;
    let text = '';
    const walk = (n) => {
      if (n.nodeType === 3) { text += n.nodeValue; return; }
      if (n.nodeType !== 1) return;
      const tag = n.nodeName.toUpperCase();
      if (tag === 'SCRIPT' || tag === 'STYLE') return;
      for (const c of n.childNodes) walk(c);
      if (BLOCK.test(tag)) text += '\n\n';
    };
    walk(body);
    for (const p of chunkText(text, 4000)) pages.push(p);
    onProg && onProg((i + 1) / spine.length, `Reading section ${i + 1} of ${spine.length}…`);
  }
  return { title, type: 'EPUB', pages };
}
async function addBook(file) {
  const name = file.name.toLowerCase();
  const onProg = (p, t) => busy(t, p);
  busy('Opening ' + file.name + '…', 0);
  try {
    let r;
    if (name.endsWith('.pdf') || file.type === 'application/pdf') r = await importPDF(file, onProg);
    else if (name.endsWith('.epub')) r = await importEPUB(file, onProg);
    else if (name.endsWith('.txt') || file.type.startsWith('text/')) r = await importTXT(file);
    else throw new Error('Unsupported file. Use PDF, EPUB or TXT.');
    const textChars = r.pages.reduce((a, p) => a + p.length, 0);
    if (!textChars) throw new Error('No readable text found. This looks like a scanned (image-only) document.');
    const id = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const first = r.pages.findIndex((p) => p.trim());
    await DB.put('texts', { id, pages: r.pages });
    await DB.put('books', { id, title: r.title, type: r.type, pageCount: r.pages.length, chars: textChars, added: Date.now(), opened: 0, pos: { page: Math.max(0, first), sent: 0 }, progress: 0 });
    toast('Added “' + r.title + '”');
    renderLibrary();
  } catch (e) {
    console.warn(e); toast(e.message || 'Could not open that file', 4500);
  } finally { busy(false); }
}

/* ---------------- Library ---------------- */
async function renderLibrary() {
  const books = (await DB.all('books')).sort((a, b) => (b.opened || b.added) - (a.opened || a.added));
  $('#empty-lib').classList.toggle('hidden', books.length > 0);
  $('#book-list').innerHTML = books.map((b) => `
    <div class="book" data-id="${b.id}">
      <div class="cover">${esc(b.type)}</div>
      <div class="binfo">
        <div class="btitle">${esc(b.title)}</div>
        <div class="bmeta">${b.pageCount} ${b.type === 'PDF' ? 'pages' : 'parts'} · ${Math.round((b.progress || 0) * 100)}% listened</div>
        <div class="pbar"><div style="width:${Math.round((b.progress || 0) * 100)}%"></div></div>
      </div>
      <button class="bdel" data-del="${b.id}" aria-label="Delete book">⋯</button>
    </div>`).join('');
}
$('#book-list').addEventListener('click', async (e) => {
  const del = e.target.closest('[data-del]');
  if (del) {
    e.stopPropagation();
    const b = await DB.get('books', del.dataset.del);
    if (b && confirm(`Remove “${b.title}” from your library?`)) { await DB.del('books', b.id); await DB.del('texts', b.id); renderLibrary(); }
    return;
  }
  const card = e.target.closest('.book'); if (card) openBook(card.dataset.id);
});
$('#add-book').onclick = () => $('#book-input').click();
$('#book-input').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) addBook(f); };
$('#theme-toggle').onclick = () => { S.theme = S.theme === 'light' ? 'dark' : 'light'; saveSettings(); applyTheme(); };
$('#open-settings').onclick = () => show('settings');

/* ---------------- Neural engine (main thread side) ---------------- */
const Neural = {
  worker: null, seq: 0, pending: new Map(), loadedKey: null, loading: null,
  entries: new Map(), wanted: [], busy: false,
  call(type, data = {}, transfer = []) {
    if (!this.worker) {
      this.worker = new Worker('./tts-worker.js', { type: 'module' });
      this.worker.onmessage = (e) => { const p = this.pending.get(e.data.id); if (!p) return; this.pending.delete(e.data.id); e.data.ok ? p.res(e.data) : p.rej(new Error(e.data.error)); };
      this.worker.onerror = (e) => { console.warn('worker error', e.message); for (const p of this.pending.values()) p.rej(new Error(e.message || 'Voice engine failed to start')); this.pending.clear(); };
    }
    const id = ++this.seq;
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.worker.postMessage({ id, type, ...data }, transfer); });
  },
  async modelFor(key) {
    if (key === 'custom') {
      const m = await DB.get('models', 'custom'); if (!m) throw new Error('No custom voice imported');
      return { model: await m.onnx.arrayBuffer(), config: m.config };
    }
    const u = voiceUrls(key); const c = await caches.open(VOICE_CACHE);
    const mr = await c.match(u.model), cr = await c.match(u.config);
    if (!mr || !cr) throw new Error('Voice not downloaded yet');
    return { model: await mr.arrayBuffer(), config: await cr.json() };
  },
  async ensure(key) {
    if (this.loadedKey === key) return;
    if (this.loading && this.loading.key === key) return this.loading.p;
    const p = (async () => {
      const { model, config } = await this.modelFor(key);
      await this.call('load', { key, model, config }, [model]);
      this.loadedKey = key; this.clear();
    })();
    this.loading = { key, p };
    try { await p; } finally { if (this.loading && this.loading.p === p) this.loading = null; }
  },
  clear() { for (const e of this.entries.values()) if (e.url) URL.revokeObjectURL(e.url); this.entries.clear(); },
  entry(text) {
    let e = this.entries.get(text);
    if (!e) { e = { text, state: 'new' }; e.p = new Promise((res, rej) => { e.res = res; e.rej = rej; }); e.p.catch(() => {}); this.entries.set(text, e); }
    return e;
  },
  want(texts) { this.wanted = texts.filter(Boolean); this.wanted.forEach((t) => this.entry(t)); this.gc(); this.pump(); },
  get(text) { if (!this.wanted.includes(text)) this.wanted.unshift(text); const e = this.entry(text); this.pump(); return e.p; },
  gc() {
    if (this.entries.size <= 10) return;
    for (const [t, e] of this.entries) if (!this.wanted.includes(t) && e.state !== 'busy') { if (e.url) URL.revokeObjectURL(e.url); if (e.state === 'new') e.rej(new Error('dropped')); this.entries.delete(t); if (this.entries.size <= 8) break; }
  },
  async pump() {
    if (this.busy) return;
    const t = this.wanted.find((x) => { const e = this.entries.get(x); return e && e.state === 'new'; });
    if (!t) return;
    const e = this.entries.get(t); e.state = 'busy'; this.busy = true;
    try {
      const r = await this.call('synth', { text: t });
      e.url = URL.createObjectURL(new Blob([r.wav], { type: 'audio/wav' })); e.state = 'done'; e.res(e.url);
    } catch (err) { e.state = 'error'; e.rej(err); this.entries.delete(t); }
    this.busy = false; this.pump();
  },
};
async function isVoiceDownloaded(key) {
  const u = voiceUrls(key); const c = await caches.open(VOICE_CACHE);
  return !!((await c.match(u.model)) && (await c.match(u.config)));
}
async function fetchWithProgress(url, onProg) {
  const r = await fetch(url, { mode: 'cors' }); if (!r.ok) throw new Error('Download failed (' + r.status + ')');
  const total = +r.headers.get('Content-Length') || 0;
  if (!r.body || !r.body.getReader) { const b = await r.blob(); onProg && onProg(1); return b; }
  const reader = r.body.getReader(); const chunks = []; let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length; onProg && onProg(total ? got / total : 0, got); }
  return new Blob(chunks);
}
async function pinEngineFiles() {
  const c = await caches.open(ENGINE_CACHE);
  for (const u of ENGINE_FILES) { if (!(await caches.match(u))) { const r = await fetch(u, { mode: 'cors' }); if (r.ok) await c.put(u, r); } }
}
async function downloadVoice(key, onProg) {
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const u = voiceUrls(key); const c = await caches.open(VOICE_CACHE);
  const cfg = await fetchWithProgress(u.config);
  const model = await fetchWithProgress(u.model, (p) => onProg(p * 0.85));
  onProg(0.88, 'Saving engine for offline use…');
  await pinEngineFiles();
  await c.put(u.config, new Response(cfg, { headers: { 'Content-Type': 'application/json' } }));
  await c.put(u.model, new Response(model, { headers: { 'Content-Type': 'application/octet-stream' } }));
  onProg(1);
}

/* ---------------- Device voices ---------------- */
function deviceVoices() {
  if (!('speechSynthesis' in window)) return [];
  const v = speechSynthesis.getVoices();
  const q = (x) => (/premium|enhanced|neural|natural/i.test(x.name) ? 2 : GOOD_VOICE.test(x.name) ? 1 : 0);
  return v.slice().sort((a, b) => (b.lang.startsWith('en') - a.lang.startsWith('en')) || (q(b) - q(a)) || a.name.localeCompare(b.name));
}
const GOOD_VOICE = /premium|enhanced|neural|natural|wavenet|siri|google|samantha|ava|zoe|evan|daniel|serena/i;
function findDeviceVoice() { const vs = deviceVoices(); return vs.find((v) => v.voiceURI === S.deviceVoice) || vs.find((v) => v.lang.startsWith('en') && /premium|enhanced|neural|natural/i.test(v.name)) || vs.find((v) => v.lang.startsWith('en') && GOOD_VOICE.test(v.name)) || vs.find((v) => v.lang.startsWith('en') && v.default) || vs.find((v) => v.lang.startsWith('en')) || vs[0] || null; }
if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = () => { if (current === 'voices') fillDeviceSelect(); };
function fillDeviceSelect() {
  const sel = $('#device-voice'); const vs = deviceVoices(); const cur = findDeviceVoice();
  sel.innerHTML = vs.length ? vs.map((v) => `<option value="${esc(v.voiceURI)}" ${cur && v.voiceURI === cur.voiceURI ? 'selected' : ''}>${/premium|enhanced|neural|natural/i.test(v.name) ? '★ ' : ''}${esc(v.name)} (${esc(v.lang)})</option>`).join('') : '<option>No phone voices found</option>';
}
function speakDevice(text, rate) {
  return new Promise((res, rej) => {
    const u = new SpeechSynthesisUtterance(text); const v = findDeviceVoice();
    if (v) { u.voice = v; u.lang = v.lang; }
    u.rate = Math.max(0.5, rate * 0.95); u.pitch = 1; u.onend = () => res(); u.onerror = (e) => (e.error === 'interrupted' || e.error === 'canceled') ? res('cancel') : rej(new Error(e.error));
    speechSynthesis.speak(u);
  });
}

/* ---------------- Voice picker view ---------------- */
function voiceLabel() {
  if (S.mode === 'neural' && S.neuralVoice) { const v = NEURAL_VOICES.find((x) => x.key === S.neuralVoice); return v ? v.name + ' (HD)' : 'HD voice'; }
  if (S.mode === 'custom') return 'My voice';
  const d = findDeviceVoice(); return d ? d.name : 'Phone voice';
}
const dlState = {};
async function renderVoices() {
  fillDeviceSelect();
  const list = $('#neural-list');
  const rows = await Promise.all(NEURAL_VOICES.map(async (v) => ({ v, have: await isVoiceDownloaded(v.key).catch(() => false) })));
  list.innerHTML = rows.map(({ v, have }) => {
    const sel = S.mode === 'neural' && S.neuralVoice === v.key; const d = dlState[v.key];
    return `<div class="card voice ${sel ? 'selected' : ''}" data-key="${v.key}">
      <div class="vinfo"><div class="vname">${v.name} ${sel ? '<span class="badge-ok">✓ in use</span>' : ''}</div>
        <div class="muted small">${v.desc} · ${v.mb} MB</div>
        ${d ? `<div class="pbar"><div style="width:${Math.round(d * 100)}%"></div></div>` : ''}</div>
      <div class="vbtns">${have ? `<button class="btn" data-act="preview">▶</button><button class="btn primary" data-act="use" ${sel ? 'disabled' : ''}>Use</button>`
        : `<button class="btn primary" data-act="download" ${d ? 'disabled' : ''}>${d ? Math.round(d * 100) + '%' : 'Download'}</button>`}</div>
    </div>`;
  }).join('');
  const m = await DB.get('models', 'custom').catch(() => null);
  const cc = $('#custom-voice-card');
  cc.classList.toggle('hidden', !m);
  if (m) cc.innerHTML = `<div class="voice ${S.mode === 'custom' ? 'selected' : ''}"><div class="vinfo"><div class="vname">My voice ${S.mode === 'custom' ? '<span class="badge-ok">✓ in use</span>' : ''}</div><div class="muted small">${esc(m.name)} · imported Piper model</div></div>
    <div class="vbtns"><button class="btn" id="custom-preview">▶</button><button class="btn primary" id="custom-use" ${S.mode === 'custom' ? 'disabled' : ''}>Use</button></div></div>`;
}
$('#neural-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]'); if (!btn) return;
  const key = btn.closest('[data-key]').dataset.key; const v = NEURAL_VOICES.find((x) => x.key === key);
  if (btn.dataset.act === 'download') {
    dlState[key] = 0.01; renderVoices();
    let last = 0;
    try {
      await downloadVoice(key, (p) => { dlState[key] = Math.max(0.01, p); if (Date.now() - last > 300) { last = Date.now(); renderVoices(); } });
      delete dlState[key]; S.mode = 'neural'; S.neuralVoice = key; saveSettings(); toast(v.name + ' is ready — works offline now');
    } catch (err) { delete dlState[key]; toast('Download failed: ' + err.message, 4500); }
    renderVoices();
  } else if (btn.dataset.act === 'use') {
    S.mode = 'neural'; S.neuralVoice = key; saveSettings(); renderVoices(); toast('Using ' + v.name);
  } else if (btn.dataset.act === 'preview') {
    previewNeural(key, `Hi, I'm ${v.name}. I'll read your books to you, even when you're offline.`);
  }
});
$('#custom-voice-card').addEventListener('click', (e) => {
  if (e.target.id === 'custom-use') { S.mode = 'custom'; saveSettings(); renderVoices(); toast('Using your own voice'); }
  if (e.target.id === 'custom-preview') previewNeural('custom', 'This is my own voice, reading my books.');
});
const audio = $('#player');
async function previewNeural(key, text) {
  try {
    busy('Warming up the voice…');
    await Neural.ensure(key);
    const url = await Neural.get(text);
    busy(false); audio.src = url; audio.playbackRate = 1; await audio.play();
  } catch (err) { busy(false); toast('Voice error: ' + err.message, 5000); }
}
$('#device-voice').onchange = (e) => { S.deviceVoice = e.target.value; saveSettings(); };
$('#device-preview').onclick = () => { if (!('speechSynthesis' in window)) return toast('This phone has no built-in voices'); speechSynthesis.cancel(); S.deviceVoice = $('#device-voice').value; speakDevice('Hello! This is how your books will sound.', 1); };
$('#device-use').onclick = () => { S.mode = 'device'; S.deviceVoice = $('#device-voice').value; saveSettings(); renderVoices(); toast('Using ' + voiceLabel()); };
$('#voices-continue').onclick = () => { S.onboarded = true; saveSettings(); show('library', 'replace'); };

/* ---------------- Welcome ---------------- */
$('#choose-normal').onclick = () => { S.wantsClone = false; saveSettings(); show('voices'); };
$('#choose-clone').onclick = () => { S.wantsClone = true; saveSettings(); show('studio'); };

/* ---------------- Recording studio ---------------- */
const Studio = {
  idx: 0, recs: new Map(), stream: null, rec: null, chunks: [], ctx: null, analyser: null, raf: 0, recording: false, timer: 0, playUrl: null,
  async enter() {
    const all = await DB.all('recordings'); this.recs = new Map(all.map((r) => [r.idx, r]));
    if (this.recs.has(this.idx)) { const first = STUDIO_SENTENCES.findIndex((_, i) => !this.recs.has(i)); if (first >= 0) this.idx = first; }
    this.render(); this.renderModel();
  },
  leave() { this.stopRec(true); if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; } cancelAnimationFrame(this.raf); if (this.ctx) { this.ctx.close().catch(() => {}); this.ctx = null; } },
  render() {
    const n = this.recs.size; const target = STUDIO_TARGET;
    $('#studio-count').textContent = n < target ? `${n} / ${target} recorded` : `${n} recorded ✓ (extras: ${n - target}/${STUDIO_SENTENCES.length - target})`;
    $('#studio-idx').textContent = `Sentence ${this.idx + 1}${this.idx >= target ? ' (extra)' : ''}`;
    $('#studio-bar').style.width = Math.min(100, (n / target) * 100) + '%';
    const s = $('#studio-sentence'); s.textContent = STUDIO_SENTENCES[this.idx]; s.classList.toggle('done', this.recs.has(this.idx));
    $('#studio-play').disabled = !this.recs.has(this.idx) || this.recording;
    $('#studio-redo').disabled = !this.recs.has(this.idx) || this.recording;
    $('#studio-export').disabled = n === 0;
    $('#studio-rec').classList.toggle('on', this.recording);
    $('#studio-prev').disabled = this.idx === 0; $('#studio-next').disabled = this.idx >= STUDIO_SENTENCES.length - 1;
  },
  async mic() {
    if (this.stream) return this.stream;
    if (!navigator.mediaDevices || !window.MediaRecorder) throw new Error('Recording is not supported in this browser.');
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: false } });
    const AC = window.AudioContext || window.webkitAudioContext; this.ctx = new AC();
    const src = this.ctx.createMediaStreamSource(this.stream); this.analyser = this.ctx.createAnalyser(); this.analyser.fftSize = 1024; src.connect(this.analyser);
    const buf = new Float32Array(this.analyser.fftSize);
    const loop = () => {
      this.analyser.getFloatTimeDomainData(buf); let peak = 0, sum = 0;
      for (const v of buf) { sum += v * v; peak = Math.max(peak, Math.abs(v)); }
      const rms = Math.sqrt(sum / buf.length); const lvl = Math.min(1, rms * 6);
      $('#meter-fill').style.width = Math.round(lvl * 100) + '%';
      if (this.recording) $('#meter-hint').textContent = peak > 0.97 ? 'Too loud — move the phone a bit further away' : lvl < 0.05 ? 'Speak up a little…' : 'Sounds good — keep going';
      this.raf = requestAnimationFrame(loop);
    };
    loop();
    return this.stream;
  },
  mime() { for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/ogg']) if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) return m; return ''; },
  async toggleRec() {
    if (this.recording) return this.stopRec();
    try { await this.mic(); } catch (e) { toast('Microphone: ' + (e.message || e.name), 5000); return; }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    const mime = this.mime(); this.chunks = [];
    this.rec = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined);
    const idx = this.idx, t0 = Date.now();
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.rec.onstop = async () => {
      if (this.discard) { this.discard = false; return; }
      const blob = new Blob(this.chunks, { type: this.rec.mimeType || mime || 'audio/webm' });
      const dur = (Date.now() - t0) / 1000;
      if (dur < 0.8) { toast('Too short — try again'); return; }
      const r = { idx, text: STUDIO_SENTENCES[idx], blob, mime: blob.type, dur, at: Date.now() };
      await DB.put('recordings', r); this.recs.set(idx, r);
      $('#meter-hint').textContent = 'Saved. Play it back, or move to the next sentence.';
      if (this.idx === idx && idx < STUDIO_SENTENCES.length - 1) { await sleep(450); this.idx++; }
      this.render();
    };
    this.rec.start(); this.recording = true; this.render();
    $('#meter-hint').textContent = 'Recording… tap again when you finish the sentence';
    clearTimeout(this.timer); this.timer = setTimeout(() => this.recording && this.stopRec(), 15000);
  },
  stopRec(discard = false) {
    if (!this.recording) return; this.recording = false; clearTimeout(this.timer);
    this.discard = discard; try { this.rec.stop(); } catch (e) {}
    this.render();
  },
  play() {
    const r = this.recs.get(this.idx); if (!r) return;
    if (this.playUrl) URL.revokeObjectURL(this.playUrl); this.playUrl = URL.createObjectURL(r.blob);
    audio.src = this.playUrl; audio.playbackRate = 1; audio.play().catch((e) => toast('Playback: ' + e.message));
  },
  async redo() { await DB.del('recordings', this.idx); this.recs.delete(this.idx); this.render(); this.toggleRec(); },
  go(d) { if (this.recording) return; this.idx = Math.max(0, Math.min(STUDIO_SENTENCES.length - 1, this.idx + d)); $('#meter-hint').textContent = this.recs.has(this.idx) ? 'Already recorded — play it back or re-record.' : 'Tap the red button and read the sentence naturally.'; this.render(); },

  async toWav(blob) {
    const AC = window.AudioContext || window.webkitAudioContext; const ac = new AC();
    const ab = await blob.arrayBuffer();
    const decoded = await new Promise((res, rej) => { const p = ac.decodeAudioData(ab, res, rej); if (p && p.then) p.then(res, rej); });
    ac.close && ac.close();
    const rate = 22050; const len = Math.ceil(decoded.duration * rate);
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext; const off = new OAC(1, len, rate);
    const src = off.createBufferSource(); src.buffer = decoded; src.connect(off.destination); src.start();
    const out = await new Promise((res, rej) => { off.oncomplete = (e) => res(e.renderedBuffer); const p = off.startRendering(); if (p && p.then) p.then(res, rej); });
    let d = out.getChannelData(0);
    // trim leading/trailing silence (keep 0.15 s pad) and normalise peak to -1 dBFS
    const thr = 0.02; let a = 0, b = d.length - 1;
    while (a < d.length && Math.abs(d[a]) < thr) a++; while (b > a && Math.abs(d[b]) < thr) b--;
    a = Math.max(0, a - rate * 0.15); b = Math.min(d.length, b + rate * 0.15);
    d = d.slice(a, b); let peak = 0; for (const v of d) peak = Math.max(peak, Math.abs(v));
    const g = peak > 0 ? 0.89 / peak : 1;
    const n = d.length, wav = new DataView(new ArrayBuffer(44 + n * 2));
    const w = (o, s) => { for (let i = 0; i < s.length; i++) wav.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); wav.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
    wav.setUint32(24, rate, true); wav.setUint32(28, rate * 2, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true); w(36, 'data'); wav.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, d[i] * g)); wav.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
    return new Blob([wav.buffer], { type: 'audio/wav' });
  },
  async exportPack() {
    const st = $('#export-status');
    try {
      const JSZip = await getJSZip(); const zip = new JSZip(); const wavs = zip.folder('wavs'); const lines = [];
      const recs = [...this.recs.values()].sort((a, b) => a.idx - b.idx); let raw = 0;
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]; const id = 'myvoice_' + String(r.idx + 1).padStart(4, '0');
        busy(`Preparing recording ${i + 1} of ${recs.length}…`, i / recs.length);
        try { wavs.file(id + '.wav', await this.toWav(r.blob)); }
        catch (e) { const ext = /mp4|aac/.test(r.mime) ? '.m4a' : /ogg/.test(r.mime) ? '.ogg' : '.webm'; wavs.file(id + ext, r.blob); raw++; }
        lines.push(`${id}|${r.text.replace(/\|/g, ' ')}`);
      }
      zip.file('metadata.csv', lines.join('\n') + '\n');
      zip.file('README.txt', PACK_README(recs.length, raw));
      busy('Zipping…', 0.98);
      const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
      busy(false);
      const name = `my-voice-pack-${new Date().toISOString().slice(0, 10)}.zip`;
      const file = new File([blob], name, { type: 'application/zip' });
      if (navigator.canShare && navigator.canShare({ files: [file] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
        try { await navigator.share({ files: [file], title: 'My voice pack' }); st.textContent = 'Shared ' + name; return; } catch (e) { if (e.name === 'AbortError') return; }
      }
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      st.textContent = `Saved ${name} (${(blob.size / 1e6).toFixed(1)} MB, ${recs.length} clips).`;
    } catch (e) { busy(false); st.textContent = 'Export failed: ' + e.message; }
  },
  async renderModel() {
    const m = await DB.get('models', 'custom').catch(() => null); const el = $('#model-status');
    el.innerHTML = m ? `<span class="ok">✓ ${esc(m.name)} imported (${(m.size / 1e6).toFixed(0)} MB).</span> <button class="btn mt-s" id="model-test">▶ Test my voice</button> <button class="btn mt-s" id="model-use">Use for reading</button> <button class="btn mt-s danger" id="model-del">Remove</button>`
      : '<span class="muted">No model imported yet.</span>';
  },
  async importModel(files) {
    const onnx = files.find((f) => /\.onnx$/i.test(f.name)); const json = files.find((f) => /\.json$/i.test(f.name));
    if (!onnx || !json) { toast('Pick BOTH files: the .onnx and the .onnx.json', 4500); return; }
    let config; try { config = JSON.parse(await json.text()); } catch (e) { toast('The .json file could not be read'); return; }
    if (!config.audio || !config.audio.sample_rate || !config.espeak || !config.phoneme_id_map) { toast('That .json is not a Piper voice config', 4500); return; }
    busy('Saving your voice model…');
    try {
      await DB.put('models', { id: 'custom', name: onnx.name.replace(/\.onnx$/i, ''), onnx, config, size: onnx.size, at: Date.now() });
      if (Neural.loadedKey === 'custom') Neural.loadedKey = null;
      busy('Testing your voice…');
      await Neural.ensure('custom');
      const url = await Neural.get('Hello. This is my own voice, running offline on my phone.');
      busy(false); S.mode = 'custom'; saveSettings();
      audio.src = url; audio.playbackRate = 1; audio.play().catch(() => {});
      toast('Your voice works! Books will now be read in your voice.', 4500);
    } catch (e) {
      busy(false); toast('Model saved, but it failed to play: ' + e.message, 6000);
    }
    this.renderModel();
  },
};
const PACK_README = (n, raw) => `${APP_NAME} voice pack
================================
${n} recordings of your voice + metadata.csv in LJSpeech format (id|text).
Audio: wavs/*.wav, 22050 Hz, mono, 16-bit, silence trimmed.${raw ? `\nNote: ${raw} clip(s) could not be converted on the phone and are in their original format — convert them to 22050 Hz mono WAV before training.` : ''}

How to turn this into a voice for ${APP_NAME} (free, no paid service):
1. On a computer (or a free Google Colab GPU), install Piper's trainer
   (github.com/rhasspy/piper -> TRAINING.md, or its successor OHF-Voice/piper1-gpl).
2. Preprocess this folder:  --dataset-format ljspeech --language en-us --sample-rate 22050 --single-speaker
3. Fine-tune from an existing English checkpoint (e.g. lessac medium) for a few
   thousand steps. Fine-tuning is what makes a small dataset like this usable;
   more recordings = better quality (aim for 100+ sentences if you can).
4. Export to ONNX: you get your-voice.onnx and your-voice.onnx.json.
5. In ${APP_NAME}: Settings > Voice studio > Import my voice model, pick both files.
`;
$('#studio-rec').onclick = () => Studio.toggleRec();
$('#studio-prev').onclick = () => Studio.go(-1);
$('#studio-next').onclick = () => Studio.go(1);
$('#studio-play').onclick = () => Studio.play();
$('#studio-redo').onclick = () => Studio.redo();
$('#studio-export').onclick = () => Studio.exportPack();
$('#model-pick').onclick = () => $('#model-input').click();
$('#model-input').onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) Studio.importModel(f); };
$('#model-status').addEventListener('click', async (e) => {
  if (e.target.id === 'model-test') previewNeural('custom', 'Hello. This is my own voice, reading my books.');
  if (e.target.id === 'model-use') { S.mode = 'custom'; saveSettings(); toast('Books will be read in your voice'); }
  if (e.target.id === 'model-del' && confirm('Remove your imported voice model?')) {
    await DB.del('models', 'custom'); if (S.mode === 'custom') { S.mode = S.neuralVoice ? 'neural' : 'device'; saveSettings(); }
    if (Neural.loadedKey === 'custom') Neural.loadedKey = null; Studio.renderModel();
  }
});
$('#studio-to-voices').onclick = () => show('voices');
$('#studio-continue').onclick = () => { S.onboarded = true; saveSettings(); show('library', 'replace'); };

/* ---------------- Reader & player ---------------- */
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
const R = { book: null, pages: [], page: 0, sent: 0, sents: [], cache: new Map() };
function sentsOf(p) { if (!R.cache.has(p)) R.cache.set(p, splitSentences(R.pages[p] || '')); return R.cache.get(p); }
function nextPos(page, sent, n = 1) {
  let p = page, s = sent;
  for (let k = 0; k < n; k++) {
    s++;
    while (p < R.pages.length && s >= sentsOf(p).length) { p++; s = 0; }
    if (p >= R.pages.length) return null;
  }
  return { page: p, sent: s };
}
function upcomingTexts(n) {
  const out = []; let pos = { page: R.page, sent: R.sent };
  const add = (t) => { if (t) for (const c of clausesOf(t)) out.push(c.text); };
  add(sentsOf(R.page)[R.sent]);
  for (let i = 0; i < n; i++) { pos = nextPos(pos.page, pos.sent); if (!pos) break; add(sentsOf(pos.page)[pos.sent]); }
  return out;
}
async function openBook(id) {
  const book = await DB.get('books', id); const t = await DB.get('texts', id);
  if (!book || !t) return toast('Book not found');
  if (book.type === 'PDF' && !t.fixed) { const fx = fixBookPages(t.pages); t.fixed = 1; if (fx.changed) t.pages = fx.pages; DB.put('texts', t); }
  R.book = book; R.pages = t.pages; R.cache = new Map();
  R.page = Math.min(book.pos.page || 0, R.pages.length - 1); R.sent = book.pos.sent || 0;
  if (R.sent >= sentsOf(R.page).length) { const n = nextPos(R.page, -1); if (n) { R.page = n.page; R.sent = n.sent; } }
  book.opened = Date.now(); DB.put('books', book);
  $('#r-title').textContent = book.title;
  Player.rate = S.rate || 1; updateChips();
  renderPage(); show('reader');
  setMediaMeta();
  openPages();
}
/* full book: every page listed, tap one to start reading there */
function openPages() {
  const word = R.book.type === 'PDF' ? 'Page' : 'Part'; const N = R.pages.length;
  $('#pg-title').textContent = R.book.title; $('#pg-sub').textContent = `${N} ${word.toLowerCase()}s · tap one to read from there`;
  const started = (R.book.progress || 0) > 0 && (R.page > 0 || R.sent > 0);
  $('#pg-continue').textContent = started ? `▶ Continue from ${word.toLowerCase()} ${R.page + 1}` : `▶ Start from the beginning`;
  $('#pg-num').max = N; $('#pg-num').value = ''; $('#pg-num').placeholder = `${word} number (1–${N})`;
  $('#pg-list').innerHTML = R.pages.map((t, i) => {
    const pv = (t || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    return `<button class="pg-item${i === R.page ? ' cur' : ''}" data-p="${i}"><b>${word} ${i + 1}</b><span>${pv ? esc(pv) : '<i>No text on this page</i>'}</span></button>`;
  }).join('');
  $('#pages').classList.remove('hidden');
  const cur = $('#pg-list .pg-item.cur'); if (cur) $('#pg-list').scrollTop = Math.max(0, cur.offsetTop - 120);
}
function closePages() { $('#pages').classList.add('hidden'); }
function goPage(p) {
  closePages(); p = Math.max(0, Math.min(R.pages.length - 1, p));
  while (p < R.pages.length - 1 && !sentsOf(p).length) p++;
  Player.jump(p, 0); Player.play();
}
$('#pg-list').addEventListener('click', (e) => { const b = e.target.closest('[data-p]'); if (b) goPage(+b.dataset.p); });
$('#pg-continue').onclick = () => { closePages(); Player.play(); };
$('#pg-go').onclick = () => { const n = parseInt($('#pg-num').value, 10); if (!n || n < 1 || n > R.pages.length) return toast(`Type a number from 1 to ${R.pages.length}`); goPage(n - 1); };
$('#pg-num').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#pg-go').click(); });
$('#pg-close').onclick = closePages;
$('#r-pages').onclick = () => { openPages(); };
$('#r-sub').onclick = () => { openPages(); };
function renderPage() {
  const s = sentsOf(R.page);
  const el = $('#r-text');
  el.innerHTML = s.length ? s.map((x, i) => `<span class="s${i < R.sent ? ' read' : ''}${i === R.sent ? ' cur' : ''}" data-i="${i}">${esc(x)}</span> `).join('')
    : `<p class="empty-page">This page has no readable text (it may be an image or blank). Playback skips it.</p>`;
  updateProgress(); scrollToCur(true);
}
function scrollToCur(instant) {
  const c = $('#r-text .s.cur'); if (!c) return;
  const box = $('#r-text'); const top = c.offsetTop - box.clientHeight * 0.35;
  box.scrollTo({ top: Math.max(0, top), behavior: instant ? 'auto' : 'smooth' });
}
function highlight() {
  $$('#r-text .s').forEach((el) => { const i = +el.dataset.i; el.classList.toggle('cur', i === R.sent); el.classList.toggle('read', i < R.sent); });
  scrollToCur(false); updateProgress();
}
let saveT;
function updateProgress() {
  const n = sentsOf(R.page).length || 1;
  const prog = Math.min(1, (R.page + Math.min(R.sent, n) / n) / Math.max(1, R.pages.length));
  $('#r-bar').style.width = (prog * 100).toFixed(1) + '%';
  $('#r-sub').textContent = `${R.book.type === 'PDF' ? 'Page' : 'Part'} ${R.page + 1} of ${R.pages.length} · ${Math.round(prog * 100)}%`;
  R.book.pos = { page: R.page, sent: R.sent }; R.book.progress = prog;
  clearTimeout(saveT); saveT = setTimeout(() => DB.put('books', R.book), 400);
}
$('#r-text').addEventListener('click', (e) => { const s = e.target.closest('.s'); if (!s) return; Player.jump(R.page, +s.dataset.i); });

const Player = {
  playing: false, token: 0, rate: 1, ignorePause: 0, sleepAt: 0, sleepEndOfPage: false, sleepIv: 0,
  mode() { return S.mode === 'custom' ? 'custom' : S.mode === 'neural' && S.neuralVoice ? 'neural' : 'device'; },
  status(t) { $('#r-status').textContent = t || ''; },
  setPlayingUI() { $('#r-play').textContent = this.playing ? '❚❚' : '▶'; $('#r-play').setAttribute('aria-label', this.playing ? 'Pause' : 'Play'); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = this.playing ? 'playing' : 'paused'; },
  async play() {
    if (this.playing) return;
    if (!sentsOf(R.page).length) { const n = nextPos(R.page, -1); if (!n) return toast('Nothing to read'); R.page = n.page; R.sent = n.sent; renderPage(); }
    this.playing = true; this.setPlayingUI(); Breath.unlock();
    if (this.mode() !== 'device' && !audio.src) { audio.src = SILENT_WAV; audio.play().catch(() => {}); } // unlock audio inside the tap (iOS)
    this.speak();
  },
  pause() {
    if (!this.playing) return; this.playing = false; this.token++;
    this.ignorePause = Date.now() + 600; audio.pause(); if ('speechSynthesis' in window) speechSynthesis.cancel();
    this.setPlayingUI(); this.status('');
  },
  toggle() { this.playing ? this.pause() : this.play(); },
  async speak() {
    const tok = ++this.token; const text = sentsOf(R.page)[R.sent];
    if (!text) return this.advance(tok, 0);
    highlight();
    const mode = this.mode(); const cl = clausesOf(text);
    try {
      if (mode === 'device') {
        if (!('speechSynthesis' in window)) throw new Error('No phone voices available');
        this.status('');
        for (let i = 0; i < cl.length; i++) {
          const r = await speakDevice(cl[i].text, this.rate);
          if (tok !== this.token || r === 'cancel') return;
          if (i < cl.length - 1 && !(await waitFor(cl[i].gap / this.rate, tok))) return;
        }
        return this.advance(tok, cl[cl.length - 1].gap, text);
      }
      const key = mode === 'custom' ? 'custom' : S.neuralVoice;
      if (Neural.loadedKey !== key) this.status('Loading voice…');
      await Neural.ensure(key);
      if (tok !== this.token) return;
      for (let i = 0; i < cl.length; i++) {
        Neural.want(upcomingTexts(2).slice(i)); // this clause + what follows
        const st = setTimeout(() => tok === this.token && this.status('Preparing audio…'), 350);
        const url = await Neural.get(cl[i].text); clearTimeout(st);
        if (tok !== this.token) return;
        this.status('');
        this.ignorePause = Date.now() + 600; audio.src = url; audio.playbackRate = this.rate; audio.preservesPitch = true; audio.webkitPreservesPitch = true;
        await new Promise((res, rej) => { audio.onended = () => res(); audio.play().catch(rej); });
        if (tok !== this.token) return;
        if (i < cl.length - 1 && !(await waitFor(cl[i].gap / this.rate, tok))) return;
      }
      return this.advance(tok, cl[cl.length - 1].gap, text);
    } catch (e) {
      if (tok !== this.token) return;
      console.warn(e);
      if (mode !== 'device') { toast('HD voice problem (' + e.message + '). Switching to phone voice.', 5000); S.mode = 'device'; saveSettings(); updateChips(); return this.speak(); }
      this.pause(); toast('Playback error: ' + e.message, 5000);
    }
  },
  async advance(tok, gap = 0, said = '') {
    if (tok !== this.token || !this.playing) return;
    const n0 = nextPos(R.page, R.sent);
    if (gap && n0) {
      if (n0.page !== R.page) gap += 500; // short rest when turning the page
      Breath.chars += said.length;
      if (S.breath !== false && gap >= 450 && (Breath.chars > 160 || n0.page !== R.page)) { Breath.chars = 0; Breath.play(gap); }
      if (!(await waitFor(gap / this.rate, tok)) || !this.playing) return;
    }
    const n = nextPos(R.page, R.sent);
    if (!n) { this.pause(); R.sent = sentsOf(R.page).length; updateProgress(); R.book.progress = 1; DB.put('books', R.book); toast('You finished the book 🎉'); return; }
    const pageChanged = n.page !== R.page;
    if (pageChanged && this.sleepEndOfPage) { R.page = n.page; R.sent = n.sent; renderPage(); this.clearSleep(); this.pause(); toast('Sleep timer: paused at end of page'); return; }
    R.page = n.page; R.sent = n.sent;
    if (pageChanged) renderPage();
    this.speak();
  },
  jump(page, sent) {
    R.page = Math.max(0, Math.min(R.pages.length - 1, page)); R.sent = Math.max(0, sent);
    const len = sentsOf(R.page).length; if (R.sent >= len) R.sent = Math.max(0, len - 1);
    renderPage();
    if (this.playing) { this.token++; this.ignorePause = Date.now() + 600; audio.pause(); if ('speechSynthesis' in window) speechSynthesis.cancel(); this.speak(); }
  },
  next() { const n = nextPos(R.page, R.sent); if (n) this.jump(n.page, n.sent); },
  prev() {
    if (R.sent > 0) return this.jump(R.page, R.sent - 1);
    let p = R.page - 1; while (p >= 0 && !sentsOf(p).length) p--;
    if (p >= 0) this.jump(p, sentsOf(p).length - 1);
  },
  nextPage() { let p = R.page + 1; while (p < R.pages.length && !sentsOf(p).length) p++; if (p < R.pages.length) this.jump(p, 0); },
  prevPage() { let p = R.sent > 0 ? R.page : R.page - 1; while (p > 0 && !sentsOf(p).length) p--; this.jump(Math.max(0, p), 0); },
  setSleep(min) {
    this.clearSleep();
    if (min === 'page') { this.sleepEndOfPage = true; }
    else if (min > 0) { this.sleepAt = Date.now() + min * 60000; }
    if (this.sleepAt || this.sleepEndOfPage) this.sleepIv = setInterval(() => this.tickSleep(), 1000);
    this.tickSleep();
  },
  clearSleep() { this.sleepAt = 0; this.sleepEndOfPage = false; clearInterval(this.sleepIv); this.tickSleep(); },
  tickSleep() {
    const chip = $('#r-sleep');
    if (this.sleepAt) {
      const left = this.sleepAt - Date.now();
      if (left <= 0) { this.clearSleep(); this.pause(); toast('Sleep timer: paused'); return; }
      chip.textContent = `⏾ ${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`; chip.classList.add('on');
    } else if (this.sleepEndOfPage) { chip.textContent = '⏾ End of page'; chip.classList.add('on'); }
    else { chip.textContent = '⏾ Sleep'; chip.classList.remove('on'); }
  },
};
// If the system pauses our audio (headphones unplugged, phone call, lock-screen pause), reflect it.
audio.addEventListener('pause', () => {
  if (Player.playing && Player.mode() !== 'device' && !audio.ended && Date.now() > Player.ignorePause && audio.src !== SILENT_WAV) Player.pause();
});

function updateChips() {
  $('#r-speed').textContent = (Player.rate || 1) + '×';
  $('#r-voicechip').textContent = '🗣 ' + voiceLabel();
}
function sheet(title, options, onPick, currentVal) {
  $('#sheet-title').textContent = title;
  $('#sheet-options').innerHTML = options.map((o) => `<button class="btn ${o.v === currentVal ? 'on' : ''}" data-v="${o.v}">${o.label}</button>`).join('');
  $('#sheet').classList.remove('hidden');
  $('#sheet-options').onclick = (e) => { const b = e.target.closest('[data-v]'); if (!b) return; const raw = b.dataset.v; onPick(isNaN(+raw) ? raw : +raw); $('#sheet').classList.add('hidden'); };
}
$('#sheet-close').onclick = () => $('#sheet').classList.add('hidden');
$('#sheet').onclick = (e) => { if (e.target.id === 'sheet') $('#sheet').classList.add('hidden'); };
$('#r-speed').onclick = () => sheet('Reading speed', SPEEDS.map((v) => ({ v, label: v + '×' })), (v) => {
  Player.rate = v; S.rate = v; saveSettings(); updateChips();
  if (Player.mode() !== 'device') audio.playbackRate = v; else if (Player.playing) Player.jump(R.page, R.sent);
}, Player.rate);
$('#r-sleep').onclick = () => sheet('Sleep timer', [{ v: 0, label: 'Off' }, { v: 5, label: '5 min' }, { v: 15, label: '15 min' }, { v: 30, label: '30 min' }, { v: 45, label: '45 min' }, { v: 60, label: '60 min' }, { v: 'page', label: 'End of page' }], (v) => Player.setSleep(v));
$('#r-voicechip').onclick = $('#r-voice').onclick = () => { Player.pause(); show('voices'); };
$('#r-play').onclick = () => Player.toggle();
$('#r-next').onclick = () => Player.next();
$('#r-prev').onclick = () => Player.prev();
$('#r-nextpage').onclick = () => Player.nextPage();
$('#r-prevpage').onclick = () => Player.prevPage();

function setMediaMeta() {
  if (!('mediaSession' in navigator) || !R.book) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: R.book.title, artist: APP_NAME, album: voiceLabel(), artwork: [{ src: new URL('./icon-512.png', location.href).href, sizes: '512x512', type: 'image/png' }] });
    const h = { play: () => Player.play(), pause: () => Player.pause(), previoustrack: () => Player.prev(), nexttrack: () => Player.next(), seekbackward: () => Player.prev(), seekforward: () => Player.next(), stop: () => Player.pause() };
    for (const [k, fn] of Object.entries(h)) { try { navigator.mediaSession.setActionHandler(k, fn); } catch (e) {} }
  } catch (e) {}
}

/* ---------------- Settings view ---------------- */
async function renderSettings() {
  $('#s-voice').textContent = voiceLabel(); if ($('#s-breath')) $('#s-breath').checked = S.breath !== false;
  $('#s-speed').innerHTML = SPEEDS.map((v) => `<option value="${v}" ${v === (S.rate || 1) ? 'selected' : ''}>${v}×</option>`).join('');
  $('#s-about').textContent = `${APP_NAME} v${VERSION} · your books and voice never leave this phone`;
  if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); $('#s-storage').textContent = `${(e.usage / 1e6).toFixed(0)} MB`; }
  const ready = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
  $('#s-offline').textContent = ready ? 'Yes ✓' : 'After next open';
}
$('#s-voices').onclick = () => show('voices');
$('#s-studio').onclick = () => show('studio');
$('#s-onboard').onclick = () => show('welcome');
$('#s-breath') && ($('#s-breath').onchange = (e) => { S.breath = e.target.checked; saveSettings(); });
$('#s-light').onchange = (e) => { S.theme = e.target.checked ? 'light' : 'dark'; saveSettings(); applyTheme(); };
$('#s-speed').onchange = (e) => { S.rate = +e.target.value; Player.rate = S.rate; saveSettings(); };
$('#s-clear-cache').onclick = async () => {
  if (!confirm('Delete all downloaded HD voices? You can download them again later.')) return;
  await caches.delete(VOICE_CACHE); Neural.loadedKey = null; if (S.mode === 'neural') { S.mode = 'device'; saveSettings(); }
  toast('HD voices deleted'); renderSettings();
};

/* ---------------- Boot ---------------- */
document.title = APP_NAME;
$$('.app-name').forEach((el) => (el.textContent = APP_NAME));
applyTheme();
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW registration failed', e));
}
// If a neural voice was chosen but its files are gone, fall back to the phone voice.
(async () => { if (S.mode === 'neural' && S.neuralVoice && !(await isVoiceDownloaded(S.neuralVoice).catch(() => false))) { S.mode = 'device'; saveSettings(); } })();
history.replaceState({ view: S.onboarded ? 'library' : 'welcome', depth: 0 }, '');
show(S.onboarded ? 'library' : 'welcome', false);
window.__VR = { S, DB, Neural, Player, R, splitSentences, importPDF, addBook, Studio, downloadVoice, openBook }; // for debugging/tests
