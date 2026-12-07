'use strict';
const $ = (s) => document.querySelector(s);
const COLORS = ['#e5383b', '#f77f00', '#d4a017', '#2a9d8f', '#3a86ff', '#8338ec', '#ff006e', '#4d908e', '#c9184a', '#577590'];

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
// runtime-only fields stay out of the DB
const strip = ({ raw, buffer, src, t0, error, peaks, ...rest }) => rest;
const saveSnippet = (sn) => put('snippets', strip(sn));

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

// ---------- clipping ----------
function peakOf(b, s = 0, e = b.length) {
  let p = 0;
  for (let c = 0; c < b.numberOfChannels; c++) { const d = b.getChannelData(c); for (let i = s; i < e; i++) { const a = Math.abs(d[i]); if (a > p) p = a; } }
  return p;
}
// Default clip: cut leading/trailing silence.
function autoClip(b) {
  const n = b.length, sr = b.sampleRate, peak = peakOf(b);
  if (peak < 1e-4) return { start: 0, end: b.duration };
  const thr = peak * 0.06;
  let s = n, e = 0;
  for (let c = 0; c < b.numberOfChannels; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < n; i++) if (Math.abs(d[i]) > thr) { if (i < s) s = i; break; }
    for (let i = n - 1; i >= 0; i--) if (Math.abs(d[i]) > thr) { if (i > e) e = i; break; }
  }
  if (s >= e) return { start: 0, end: b.duration };
  return { start: Math.max(0, s / sr - 0.02), end: Math.min(b.duration, e / sr + 0.12) };
}
// Cut the clip out of the raw recording, normalise it and add tiny fades against clicks.
function makeClip(b, clip) {
  const sr = b.sampleRate;
  const s = Math.max(0, Math.floor(clip.start * sr)), e = Math.min(b.length, Math.max(s + 1, Math.floor(clip.end * sr)));
  const peak = peakOf(b, s, e), k = peak > 1e-4 ? Math.min(0.9 / peak, 10) : 1;
  const len = e - s, out = ctx.createBuffer(b.numberOfChannels, len, sr);
  const fade = Math.min(Math.floor(sr * 0.005), len >> 1);
  for (let c = 0; c < b.numberOfChannels; c++) {
    const src = b.getChannelData(c), dst = out.getChannelData(c);
    for (let i = 0; i < len; i++) dst[i] = src[s + i] * k;
    for (let i = 0; i < fade; i++) { dst[i] *= i / fade; dst[len - 1 - i] *= i / fade; }
  }
  return out;
}
async function prepare(sn) {
  try {
    sn.raw = await ctx.decodeAudioData(sn.data.slice(0));
    sn.clip ??= autoClip(sn.raw);
    sn.buffer = makeClip(sn.raw, sn.clip);
    sn.error = false;
  } catch (e) { console.error(e); sn.error = true; }
}

// ---------- snippets ----------
let snippets = [];
const active = new Set();
let editing = false;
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
  sn.t0 = ctx.currentTime;
  active.add(src);
  src.start();
  const el = padEl(sn.id);
  el?.style.setProperty('--p', 0);
  el?.classList.add('playing');
  updateSongGain();
  tick();
}
function stopSnippet(sn) { if (sn.src) { try { sn.src.stop(); } catch {} } }
function stopAll() { snippets.forEach(stopSnippet); }

// progress rings (and the playhead in the clip editor)
let raf = 0;
function tick() {
  cancelAnimationFrame(raf);
  let any = false;
  for (const sn of snippets) {
    if (!sn.src) continue;
    any = true;
    const p = Math.min(1, (ctx.currentTime - sn.t0) / sn.buffer.duration);
    padEl(sn.id)?.style.setProperty('--p', p);
  }
  if (cur && dlg.open) drawWave();
  if (any) raf = requestAnimationFrame(tick);
}

function fmt(t) { if (!isFinite(t)) t = 0; const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${m}:${String(s).padStart(2, '0')}`; }

function render() {
  const wrap = $('#pads');
  wrap.textContent = '';
  snippets.forEach((sn, i) => {
    const b = document.createElement('button');
    b.className = 'pad' + (sn.error ? ' err' : '') + (sn.src ? ' playing' : '');
    b.dataset.id = sn.id;
    b.style.setProperty('--c', COLORS[i % COLORS.length]);
    b.innerHTML = `<span class="ring"></span><span class="num">${i + 1}</span><span class="dur">${sn.buffer ? sn.buffer.duration.toFixed(1) + 's' : ''}</span>`;
    // pointerdown fires on touch-start: no click delay, important on stage
    b.addEventListener('pointerdown', (e) => { if (e.button > 0 || editing) return; e.preventDefault(); playSnippet(sn); });
    b.addEventListener('click', () => { if (editing) openEdit(sn); });
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    wrap.append(b);
  });
  $('#empty').classList.toggle('hidden', snippets.length > 0);
}

async function addSnippet(blob) {
  const sn = { id: crypto.randomUUID(), gain: 1, order: (snippets.at(-1)?.order ?? 0) + 1, type: blob.type, data: await blob.arrayBuffer() };
  await prepare(sn);
  snippets.push(sn);
  await saveSnippet(sn);
  render();
  toast(sn.error ? 'Recording failed' : `Recorded #${snippets.length}`);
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

// ---------- edit dialog: clip editor ----------
let cur = null;
const dlg = $('#editDlg');
const cv = $('#wave');

function openEdit(sn) {
  if (!sn.raw) return toast('This recording cannot be edited');
  cur = sn;
  sn.peaks = null;
  $('#edGain').value = sn.gain;
  $('#edTitle').textContent = `Snippet #${snippets.indexOf(sn) + 1}`;
  dlg.showModal();
  drawWave();
}

function computePeaks(b, w) {
  const d = b.getChannelData(0), step = b.length / w, out = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    let m = 0;
    for (let i = Math.floor(x * step), e = Math.floor((x + 1) * step); i < e; i++) { const a = Math.abs(d[i]); if (a > m) m = a; }
    out[x] = m;
  }
  const p = Math.max(...out) || 1;
  return out.map((v) => v / p);
}

function drawWave() {
  const sn = cur;
  if (!sn) return;
  const dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); sn.peaks = null; }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  sn.peaks ??= computePeaks(sn.raw, Math.max(1, Math.round(W)));
  const dur = sn.raw.duration, xs = (sn.clip.start / dur) * W, xe = (sn.clip.end / dur) * W;
  for (let x = 0; x < sn.peaks.length; x++) {
    const h = Math.max(1, sn.peaks[x] * (H / 2 - 4));
    g.fillStyle = x >= xs && x <= xe ? '#ffb020' : '#555';
    g.fillRect(x, H / 2 - h, 1, h * 2);
  }
  g.fillStyle = '#0006';
  g.fillRect(0, 0, xs, H);
  g.fillRect(xe, 0, W - xe, H);
  for (const x of [xs, xe]) {
    g.fillStyle = '#fff';
    g.fillRect(x - 1.5, 0, 3, H);
    g.beginPath(); g.arc(x, H / 2, 9, 0, Math.PI * 2); g.fill();
  }
  if (sn.src) {
    const px = ((sn.clip.start + (ctx.currentTime - sn.t0)) / dur) * W;
    g.fillStyle = '#4cc9f0';
    g.fillRect(px - 1, 0, 2, H);
  }
  $('#clipInfo').textContent = `${sn.clip.start.toFixed(2)}s – ${sn.clip.end.toFixed(2)}s  ·  ${(sn.clip.end - sn.clip.start).toFixed(2)}s`;
}

let drag = null;
cv.addEventListener('pointerdown', (e) => {
  if (!cur) return;
  const r = cv.getBoundingClientRect(), t = ((e.clientX - r.left) / r.width) * cur.raw.duration;
  drag = Math.abs(t - cur.clip.start) <= Math.abs(t - cur.clip.end) ? 'start' : 'end';
  cv.setPointerCapture(e.pointerId);
  moveHandle(e);
});
cv.addEventListener('pointermove', (e) => { if (drag) moveHandle(e); });
const endDrag = () => {
  if (!drag) return;
  drag = null;
  applyClip();
  playSnippet(cur); // instant feedback
};
cv.addEventListener('pointerup', endDrag);
cv.addEventListener('pointercancel', endDrag);
function moveHandle(e) {
  const r = cv.getBoundingClientRect(), dur = cur.raw.duration;
  const t = Math.min(dur, Math.max(0, ((e.clientX - r.left) / r.width) * dur));
  const MIN = 0.05;
  if (drag === 'start') cur.clip.start = Math.min(t, cur.clip.end - MIN);
  else cur.clip.end = Math.max(t, cur.clip.start + MIN);
  drawWave();
}
function applyClip() {
  stopSnippet(cur);
  cur.buffer = makeClip(cur.raw, cur.clip);
  saveSnippet(cur);
  render();
  drawWave();
}
$('#edAuto').onclick = () => { cur.clip = autoClip(cur.raw); applyClip(); };
$('#edFull').onclick = () => { cur.clip = { start: 0, end: cur.raw.duration }; applyClip(); };
$('#edPlay').onclick = () => playSnippet(cur);
$('#edGain').addEventListener('input', (e) => { cur.gain = +e.target.value; saveSnippet(cur); });
function move(dir) {
  const i = snippets.indexOf(cur), j = i + dir;
  if (j < 0 || j >= snippets.length) return;
  [snippets[i], snippets[j]] = [snippets[j], snippets[i]];
  [snippets[i].order, snippets[j].order] = [snippets[j].order, snippets[i].order];
  saveSnippet(snippets[i]); saveSnippet(snippets[j]);
  $('#edTitle').textContent = `Snippet #${j + 1}`;
  render();
}
$('#edLeft').onclick = () => move(-1);
$('#edRight').onclick = () => move(1);
$('#edDelete').onclick = async () => {
  if (!confirm(`Delete snippet #${snippets.indexOf(cur) + 1}?`)) return;
  stopSnippet(cur);
  await del('snippets', cur.id);
  snippets = snippets.filter((s) => s !== cur);
  dlg.close();
  render();
};
dlg.addEventListener('close', () => { if (cur) stopSnippet(cur); cur = null; });

// ---------- song player ----------
let songs = [], songUrl = null;
const LS = localStorage;
let songVol = +(LS.getItem('songVol') ?? 0.8), duckLvl = +(LS.getItem('duckLvl') ?? 0.3);
$('#songVol').value = songVol;
$('#duckLvl').value = duckLvl;
const pct = (v) => Math.round(v * 100) + '%';
$('#songVolV').textContent = pct(songVol);
$('#duckLvlV').textContent = pct(duckLvl);

function updateSongGain() {
  const ducking = active.size > 0;
  // fast duck down, gentle recovery
  songGain.gain.setTargetAtTime(songVol * (ducking ? duckLvl : 1), ctx.currentTime, ducking ? 0.04 : 0.3);
}
updateSongGain();
$('#songVol').oninput = (e) => { songVol = +e.target.value; LS.setItem('songVol', songVol); $('#songVolV').textContent = pct(songVol); updateSongGain(); };
$('#duckLvl').oninput = (e) => { duckLvl = +e.target.value; LS.setItem('duckLvl', duckLvl); $('#duckLvlV').textContent = pct(duckLvl); updateSongGain(); };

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
  $('#editBtn').textContent = editing ? '✓ Done' : '✎ Edit';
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
