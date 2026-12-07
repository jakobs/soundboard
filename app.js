'use strict';
const $ = (s) => document.querySelector(s);
const COLORS = ['#e5383b', '#f77f00', '#d4a017', '#2a9d8f', '#3a86ff', '#8338ec', '#ff006e', '#6c757d'];

// ---------- storage (IndexedDB; audio is kept as ArrayBuffer for Safari compatibility) ----------
let dbp;
function db() {
  return (dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('soundboard', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('snippets', { keyPath: 'id' });
      r.result.createObjectStore('songs', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req?.result);
    t.onerror = () => rej(t.error);
  });
}
const getAll = (st) => tx(st, 'readonly', (s) => s.getAll());
const put = (st, v) => tx(st, 'readwrite', (s) => s.put(v));
const del = (st, id) => tx(st, 'readwrite', (s) => s.delete(id));
const strip = ({ buffer, src, error, ...rest }) => rest; // runtime-only fields stay out of the DB

// ---------- audio graph ----------
const ctx = new (window.AudioContext || window.webkitAudioContext)();
const snipBus = ctx.createGain();
snipBus.connect(ctx.destination);
const songGain = ctx.createGain();
songGain.connect(ctx.destination);
const songEl = new Audio();
songEl.preload = 'auto';
ctx.createMediaElementSource(songEl).connect(songGain);

function setSession(type) { try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {} }
setSession('playback'); // iOS: play even when the silent switch is on
const unlock = () => { if (ctx.state !== 'running') ctx.resume(); };
document.addEventListener('pointerdown', unlock, true);
document.addEventListener('visibilitychange', () => { if (!document.hidden) unlock(); });

// ---------- snippets ----------
let snippets = [];
const active = new Set();
let editing = false;

// Trim leading/trailing silence and normalise, so pads fire instantly and at even loudness.
function processBuffer(b) {
  const ch = b.numberOfChannels, n = b.length;
  let peak = 0;
  for (let c = 0; c < ch; c++) { const d = b.getChannelData(c); for (let i = 0; i < n; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; } }
  if (peak < 1e-4) return b;
  const thr = peak * 0.06;
  let s = n, e = 0;
  for (let c = 0; c < ch; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < n; i++) if (Math.abs(d[i]) > thr) { if (i < s) s = i; break; }
    for (let i = n - 1; i >= 0; i--) if (Math.abs(d[i]) > thr) { if (i > e) e = i; break; }
  }
  if (s >= e) return b;
  s = Math.max(0, s - Math.floor(b.sampleRate * 0.02));
  e = Math.min(n, e + Math.floor(b.sampleRate * 0.12));
  const k = Math.min(0.9 / peak, 10);
  const out = ctx.createBuffer(ch, e - s, b.sampleRate);
  const fade = Math.min(Math.floor(b.sampleRate * 0.005), (e - s) >> 1);
  for (let c = 0; c < ch; c++) {
    const src = b.getChannelData(c), dst = out.getChannelData(c);
    for (let i = 0; i < e - s; i++) dst[i] = src[s + i] * k;
    for (let i = 0; i < fade; i++) { dst[i] *= i / fade; dst[e - s - 1 - i] *= i / fade; }
  }
  return out;
}

async function prepare(sn) {
  try { sn.buffer = processBuffer(await ctx.decodeAudioData(sn.data.slice(0))); sn.error = false; }
  catch (e) { console.error(e); sn.error = true; }
}

const padEl = (id) => document.querySelector(`.pad[data-id="${id}"]`);

function playSnippet(sn) {
  unlock();
  if (!sn.buffer) return toast(sn.error ? 'This recording cannot be decoded' : 'Still loading…');
  stopSnippet(sn);
  const src = ctx.createBufferSource();
  src.buffer = sn.buffer;
  const g = ctx.createGain();
  g.gain.value = sn.gain;
  src.connect(g).connect(snipBus);
  src.onended = () => {
    active.delete(src);
    if (sn.src === src) { sn.src = null; padEl(sn.id)?.classList.remove('playing'); }
    updateSongGain();
  };
  sn.src = src;
  active.add(src);
  src.start();
  padEl(sn.id)?.classList.add('playing');
  updateSongGain();
}
function stopSnippet(sn) { if (sn.src) { try { sn.src.stop(); } catch {} } }
function stopAll() { snippets.forEach(stopSnippet); }

function fmt(t) { if (!isFinite(t)) t = 0; const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${m}:${String(s).padStart(2, '0')}`; }

function render() {
  const wrap = $('#pads');
  wrap.textContent = '';
  for (const sn of snippets) {
    const b = document.createElement('button');
    b.className = 'pad' + (sn.error ? ' err' : '') + (sn.src ? ' playing' : '');
    b.dataset.id = sn.id;
    b.style.setProperty('--c', sn.color);
    b.textContent = sn.name;
    const d = document.createElement('span');
    d.className = 'dur';
    d.textContent = sn.buffer ? sn.buffer.duration.toFixed(1) + 's' : '';
    b.append(d);
    // pointerdown fires on touch-start: no click delay, important on stage
    b.addEventListener('pointerdown', (e) => { if (e.button > 0 || editing) return; e.preventDefault(); playSnippet(sn); });
    b.addEventListener('click', () => { if (editing) openEdit(sn); });
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    wrap.append(b);
  }
  $('#empty').classList.toggle('hidden', snippets.length > 0);
}

async function addSnippet(blob) {
  const n = snippets.length;
  const sn = {
    id: crypto.randomUUID(), name: `Snippet ${n + 1}`, color: COLORS[n % COLORS.length], gain: 1,
    order: (snippets.at(-1)?.order ?? 0) + 1, type: blob.type, data: await blob.arrayBuffer(),
  };
  await prepare(sn);
  snippets.push(sn);
  await put('snippets', strip(sn));
  render();
  openEdit(sn, true);
}

// ---------- recording ----------
let rec = null, recTimer = 0;
async function toggleRecord() {
  if (rec) { rec.stop(); return; }
  if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) return toast('Recording is not supported in this browser');
  setSession('play-and-record');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  } catch (e) { setSession('playback'); return toast('Microphone access denied'); }
  const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
  const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks = [];
  r.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  r.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop()); // release mic so iOS returns to full-quality playback
    setSession('playback');
    clearInterval(recTimer);
    rec = null;
    const btn = $('#recBtn');
    btn.classList.remove('recording');
    btn.textContent = '● Rec';
    if (chunks.length) await addSnippet(new Blob(chunks, { type: r.mimeType || mime || 'audio/webm' }));
  };
  rec = r;
  r.start();
  const t0 = Date.now(), btn = $('#recBtn');
  btn.classList.add('recording');
  btn.textContent = '■ Stop 0.0s';
  recTimer = setInterval(() => { btn.textContent = `■ Stop ${((Date.now() - t0) / 1000).toFixed(1)}s`; }, 100);
}

// ---------- edit dialog ----------
let cur = null;
const dlg = $('#editDlg');
function openEdit(sn, isNew = false) {
  cur = sn;
  $('#edName').value = sn.name;
  $('#edGain').value = sn.gain;
  const cs = $('#edColors');
  cs.textContent = '';
  for (const c of COLORS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.style.background = c;
    b.className = c === sn.color ? 'sel' : '';
    b.onclick = () => { sn.color = c; cs.querySelectorAll('button').forEach((x) => x.classList.toggle('sel', x === b)); save(); };
    cs.append(b);
  }
  dlg.showModal();
  if (isNew) { $('#edName').select(); }
}
async function save() { if (!cur) return; await put('snippets', strip(cur)); render(); }
$('#edName').addEventListener('input', (e) => { cur.name = e.target.value.trim() || 'Untitled'; save(); });
$('#edGain').addEventListener('input', (e) => { cur.gain = +e.target.value; save(); });
$('#edPlay').onclick = () => playSnippet(cur);
function move(dir) {
  const i = snippets.indexOf(cur), j = i + dir;
  if (j < 0 || j >= snippets.length) return;
  [snippets[i], snippets[j]] = [snippets[j], snippets[i]];
  [snippets[i].order, snippets[j].order] = [snippets[j].order, snippets[i].order];
  put('snippets', strip(snippets[i])); put('snippets', strip(snippets[j]));
  render();
}
$('#edLeft').onclick = () => move(-1);
$('#edRight').onclick = () => move(1);
$('#edDelete').onclick = async () => {
  if (!confirm(`Delete "${cur.name}"?`)) return;
  stopSnippet(cur);
  await del('snippets', cur.id);
  snippets = snippets.filter((s) => s !== cur);
  cur = null;
  dlg.close();
  render();
};
dlg.addEventListener('close', () => { cur = null; });

// ---------- song player ----------
let songs = [], songUrl = null;
const LS = localStorage;
let songVol = +(LS.getItem('songVol') ?? 0.8), duckOn = LS.getItem('duckOn') !== '0', duckLvl = +(LS.getItem('duckLvl') ?? 0.3);
$('#songVol').value = songVol; $('#duckOn').checked = duckOn; $('#duckLvl').value = duckLvl;

function updateSongGain() {
  const ducking = duckOn && active.size > 0;
  // fast duck down, gentle recovery
  songGain.gain.setTargetAtTime(songVol * (ducking ? duckLvl : 1), ctx.currentTime, ducking ? 0.04 : 0.3);
}
updateSongGain();
$('#songVol').oninput = (e) => { songVol = +e.target.value; LS.setItem('songVol', songVol); updateSongGain(); };
$('#duckOn').onchange = (e) => { duckOn = e.target.checked; LS.setItem('duckOn', duckOn ? '1' : '0'); updateSongGain(); };
$('#duckLvl').oninput = (e) => { duckLvl = +e.target.value; LS.setItem('duckLvl', duckLvl); updateSongGain(); };

function renderSongs() {
  const sel = $('#songSel');
  sel.textContent = '';
  if (!songs.length) sel.append(new Option('— add a song —', ''));
  for (const s of songs) sel.append(new Option(s.name, s.id));
  const last = LS.getItem('song');
  if (songs.some((s) => s.id === last)) sel.value = last;
  loadSong(sel.value);
}
function loadSong(id) {
  songEl.pause();
  if (songUrl) URL.revokeObjectURL(songUrl);
  songUrl = null;
  const s = songs.find((x) => x.id === id);
  if (!s) { songEl.removeAttribute('src'); songEl.load(); return updatePlay(); }
  LS.setItem('song', id);
  songUrl = URL.createObjectURL(new Blob([s.data], { type: s.type }));
  songEl.src = songUrl;
  updatePlay();
}
$('#songSel').onchange = (e) => loadSong(e.target.value);
$('#songFile').onchange = async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  let last;
  for (const f of files) {
    last = { id: crypto.randomUUID(), name: f.name.replace(/\.[^.]+$/, ''), type: f.type || 'audio/mpeg', data: await f.arrayBuffer() };
    await put('songs', last);
    songs.push(last);
  }
  if (last) { LS.setItem('song', last.id); renderSongs(); toast(files.length > 1 ? `${files.length} songs added` : 'Song added'); }
};
$('#songDel').onclick = async () => {
  const id = $('#songSel').value, s = songs.find((x) => x.id === id);
  if (!s || !confirm(`Remove song "${s.name}"?`)) return;
  await del('songs', id);
  songs = songs.filter((x) => x !== s);
  renderSongs();
};
$('#playBtn').onclick = () => {
  unlock();
  if (!songEl.src) return toast('Add a song first');
  if (songEl.paused) songEl.play().catch((e) => toast('Cannot play: ' + e.message)); else songEl.pause();
};
function updatePlay() { $('#playBtn').textContent = songEl.paused ? '▶' : '❚❚'; }
songEl.addEventListener('play', updatePlay);
songEl.addEventListener('pause', updatePlay);
songEl.addEventListener('ended', updatePlay);
let seeking = false;
songEl.addEventListener('loadedmetadata', () => { $('#seek').max = songEl.duration || 0; $('#tDur').textContent = fmt(songEl.duration); });
songEl.addEventListener('timeupdate', () => { if (!seeking) $('#seek').value = songEl.currentTime; $('#tCur').textContent = fmt(songEl.currentTime); });
$('#seek').addEventListener('input', (e) => { seeking = true; $('#tCur').textContent = fmt(+e.target.value); });
$('#seek').addEventListener('change', (e) => { songEl.currentTime = +e.target.value; seeking = false; });

// ---------- misc ----------
$('#recBtn').onclick = toggleRecord;
$('#stopAll').onclick = () => { stopAll(); songEl.pause(); };
$('#editBtn').onclick = () => {
  editing = !editing;
  document.body.classList.toggle('editing', editing);
  $('#editBtn').classList.toggle('on', editing);
};

let wake = null, wantWake = false;
async function requestWake() {
  try { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); }
  catch { wantWake = false; toast('Keep-awake not available'); }
  $('#wakeBtn').classList.toggle('on', wantWake);
}
$('#wakeBtn').onclick = () => {
  if (!('wakeLock' in navigator)) return toast('Keep-awake not supported in this browser');
  wantWake = !wantWake;
  if (wantWake) requestWake(); else { wake?.release(); $('#wakeBtn').classList.remove('on'); }
};
document.addEventListener('visibilitychange', () => { if (!document.hidden && wantWake && !wake) requestWake(); });

let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 2200);
}

// ---------- boot ----------
(async () => {
  navigator.storage?.persist?.();
  snippets = (await getAll('snippets')).sort((a, b) => a.order - b.order);
  render();
  await Promise.all(snippets.map(prepare));
  render();
  songs = (await getAll('songs')).sort((a, b) => a.name.localeCompare(b.name));
  renderSongs();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
