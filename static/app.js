// Subtitle editor front end. The project JSON is the single source of truth:
// every edit changes `project`, the overlay renders from it, and it is autosaved.
const $ = (s) => document.querySelector(s);
const video = $('#video'), overlay = $('#overlay'), sub = $('#sub'), subText = $('#subText');
const list = $('#segments');

let project = null;      // { video, style, segments: [...] }
let presets = {};
let currentPath = null;
let activeId = null;

const NUDGE = 0.1;      // seconds per ± click
const MIN_SEG = 0.2;    // shortest allowed segment (s)

// ---------- helpers ----------
async function api(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.detail || r.statusText);
  return data;
}
const fmt = (t) => {
  const m = Math.floor(t / 60), s = (t - m * 60).toFixed(2).padStart(5, '0');
  return `${m}:${s}`;
};
// Accepts "1:02.35", "62.35" or "62,35".
function parseTime(str) {
  const parts = str.trim().replace(',', '.').split(':').map(Number);
  if (!parts.length || parts.some((x) => Number.isNaN(x))) return null;
  return parts.reduce((acc, x) => acc * 60 + x, 0);
}
const round3 = (x) => Math.round(x * 1000) / 1000;
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};
let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

// ---------- open / upload / transcribe ----------
async function refreshVideoList() {
  const vids = await api('GET', '/api/videos');
  $('#videoList').innerHTML = vids.map((v) => `<option value="${v.replace(/"/g, '&quot;')}">`).join('');
}

async function openVideo(path, silent = false) {
  try {
    const r = await api('POST', '/api/open', { path });
    currentPath = r.video;
    $('#path').value = r.video;
    store.set('lastVideo', r.video);
    video.src = '/api/video?path=' + encodeURIComponent(r.video);
    setProject(r.project);
    $('#transcribeBtn').disabled = false;
    $('#transcribeBtn').textContent = project ? 'Re-transcribe' : 'Transcribe';
    setSaveStatus(project ? 'Loaded' : '');
  } catch (e) {
    if (!silent) alert(e.message);
  }
}

function setProject(p) {
  project = p;
  undoStack.length = 0;
  redoStack.length = 0;
  $('#exportBtn').disabled = !project;
  $('#exportResult').hidden = true;
  renderList();
  renderStyles();
  layoutOverlay();
}

// ---------- style presets ----------
function renderStyles() {
  $('#styles').innerHTML = Object.entries(presets)
    .map(([id, p]) => `<button data-id="${id}" class="${project?.style === id ? 'on' : ''}">${p.name}</button>`)
    .join('');
}
function setStyle(id) {
  if (!project || project.style === id) return;
  checkpoint();
  project.style = id;
  styleChanged();
  changed();
}
function styleChanged() {
  renderStyles();
  layoutOverlay();
  lastKey = null; // rebuild overlay text
}

// ---------- export ----------
async function exportVideo() {
  if (!project) return;
  await saveNow(); // export renders from the saved JSON
  $('#exportBtn').disabled = true;
  $('#exportResult').hidden = true;
  try {
    const { job } = await api('POST', '/api/export', { path: currentPath, srt: $('#srt').checked });
    const { output } = await pollJob(job);
    const url = '/api/video?path=' + encodeURIComponent(output);
    const name = output.split(/[\\/]/).pop();
    $('#exportResult').innerHTML =
      `✓ <a href="${url}" target="_blank" title="${output.replace(/"/g, '&quot;')}">${name}</a>
       <button id="revealBtn">Show in folder</button>`;
    $('#revealBtn').onclick = () => api('POST', '/api/reveal', { path: output });
    $('#exportResult').hidden = false;
  } catch (e) {
    alert('Export failed: ' + e.message);
  } finally {
    $('#exportBtn').disabled = false;
    hideProgress();
  }
}

async function uploadVideo(file) {
  const fd = new FormData();
  fd.append('file', file);
  showProgress(0, 'Uploading…');
  const r = await fetch('/api/upload', { method: 'POST', body: fd });
  hideProgress();
  if (!r.ok) return alert('Upload failed');
  const { path } = await r.json();
  await refreshVideoList();
  openVideo(path);
}

async function transcribe() {
  if (project && !confirm('Re-transcribe? This replaces the current subtitles and edits.')) return;
  $('#transcribeBtn').disabled = true;
  try {
    const { job } = await api('POST', '/api/transcribe', { path: currentPath, language: $('#lang').value || null });
    setProject(await pollJob(job));
    $('#transcribeBtn').textContent = 'Re-transcribe';
    setSaveStatus('Saved');
  } catch (e) {
    alert('Transcription failed: ' + e.message);
  } finally {
    $('#transcribeBtn').disabled = false;
    hideProgress();
  }
}

function pollJob(id) {
  return new Promise((resolve, reject) => {
    const t = setInterval(async () => {
      try {
        const j = await api('GET', '/api/jobs/' + id);
        showProgress(j.progress, `${j.stage} ${Math.round(j.progress * 100)}%`);
        if (j.status === 'done') { clearInterval(t); resolve(j.result); }
        if (j.status === 'error') { clearInterval(t); reject(new Error(j.error)); }
      } catch (e) { clearInterval(t); reject(e); }
    }, 500);
  });
}

function showProgress(p, text) {
  $('#progress').hidden = false;
  $('#progressBar').style.width = `${p * 100}%`;
  $('#progressText').textContent = text;
}
function hideProgress() { $('#progress').hidden = true; }

// ---------- autosave ----------
let saveTimer = null;
function setSaveStatus(text, err = false) {
  $('#saveStatus').textContent = text;
  $('#saveStatus').classList.toggle('err', err);
}
function changed() {
  setSaveStatus('Unsaved…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
}
async function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!project) return;
  try {
    await api('PUT', '/api/project', project);
    setSaveStatus('Saved ✓');
  } catch (e) {
    setSaveStatus('Save failed', true);
    console.error(e);
  }
}

// ---------- undo / redo ----------
// Whole-project snapshots (style + segments): simple, and a 1-minute video's list is tiny.
const undoStack = [], redoStack = [];
const snap = () => JSON.stringify({ style: project.style, segments: project.segments });
function checkpoint() {
  undoStack.push(snap());
  if (undoStack.length > 300) undoStack.shift();
  redoStack.length = 0;
}
function undo() { travel(undoStack, redoStack, 'Nothing to undo'); }
function redo() { travel(redoStack, undoStack, 'Nothing to redo'); }
function travel(from, to, emptyMsg) {
  if (!project) return;
  if (!from.length) return toast(emptyMsg);
  to.push(snap());
  Object.assign(project, JSON.parse(from.pop()));
  renderList();
  styleChanged();
  changed();
}

// Every structural/timing change goes through here so it is undoable and saved.
function mutate(fn) {
  checkpoint();
  fn();
  project.segments.forEach((s, i) => { s.id = i + 1; });
  renderList();
  changed();
}

// ---------- word timing redistribution ----------
// Keep the timing of words that survived the edit (matched with an LCS diff on
// normalized words), and spread the new/changed words across the gaps between
// them, proportionally to their length.
const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
const MIN_WORD = 0.08; // seconds; minimum time a re-timed word gets

function retimeWords(oldWords, text, segStart, segEnd) {
  const toks = text.trim().split(/\s+/).filter(Boolean);
  const a = oldWords.map((w) => norm(w.w)), b = toks.map(norm);
  const n = a.length, m = b.length;

  // LCS table
  const L = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      L[i][j] = a[i] && a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);

  const out = toks.map((w) => ({ w, start: null, end: null }));
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] && a[i] === b[j]) { out[j].start = oldWords[i].start; out[j].end = oldWords[i].end; i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) i++;
    else j++;
  }

  const dur = (w) => w.end - w.start;
  for (let j = 0; j < m;) {
    if (out[j].start !== null) { j++; continue; }
    let lo = j, hi = j;
    while (hi < m && out[hi].start === null) hi++;
    const from = () => (lo > 0 ? out[lo - 1].end : segStart);
    const to = () => (hi < m ? out[hi].start : segEnd);
    // A pure insertion between two touching words has no time of its own:
    // borrow it by re-timing the longer neighbour together with the new words.
    while (to() - from() < MIN_WORD * (hi - lo) && (lo > 0 || hi < m)) {
      if (lo > 0 && (hi >= m || dur(out[lo - 1]) >= dur(out[hi]))) lo--;
      else { hi++; while (hi < m && out[hi].start === null) hi++; }
    }
    spread(out, lo, hi, from(), to());
    j = hi;
  }
  return out;
}

function spread(words, lo, hi, t0, t1) {
  const weights = words.slice(lo, hi).map((w) => w.w.length + 1);
  const total = weights.reduce((x, y) => x + y, 0);
  let t = t0;
  for (let i = lo; i < hi; i++) {
    words[i].start = round3(t);
    t += ((t1 - t0) * weights[i - lo]) / total;
    words[i].end = round3(t);
  }
}

// When a segment's bounds change, keep each word's timing if it still fits;
// clamp words at the edges, and only if that squashes a word to (almost)
// nothing, remap all words linearly from the old span to the new one.
function fitWords(words, oldS, oldE, s, e) {
  const clamped = words.map((w) => ({ ...w, start: Math.min(Math.max(w.start, s), e), end: Math.min(Math.max(w.end, s), e) }));
  const ok = clamped.every((w, j) => w.end - w.start >= Math.min(0.05, words[j].end - words[j].start));
  if (ok) return clamped.map((w) => ({ ...w, start: round3(w.start), end: round3(w.end) }));
  const k = (e - s) / Math.max(oldE - oldS, 1e-6);
  return words.map((w) => ({ ...w, start: round3(s + (w.start - oldS) * k), end: round3(s + (w.end - oldS) * k) }));
}

// ---------- timing ----------
// Apply new start/end to segment i. Segments never overlap: we clamp to the
// neighbours (and to 0 / video length) and tell the user when we had to.
function setTiming(i, start, end) {
  const segs = project.segments, seg = segs[i];
  const prev = segs[i - 1], next = segs[i + 1];
  const lo = prev ? prev.end : 0;
  const hi = next ? next.start : (Number.isFinite(video.duration) ? video.duration : Infinity);
  const warn = [];
  let s = start, e = end;
  if (s < lo) { s = lo; warn.push(prev ? 'start clamped to the previous segment' : 'start clamped to 0'); }
  if (e > hi) { e = hi; warn.push(next ? 'end clamped to the next segment' : 'end clamped to the video end'); }
  if (e - s < MIN_SEG) {
    // Keep the edge the user didn't touch; move the edited one back.
    if (s !== seg.start) s = Math.max(lo, e - MIN_SEG); else e = Math.min(hi, s + MIN_SEG);
    warn.push(`segments must be at least ${MIN_SEG}s long`);
  }
  s = round3(s); e = round3(e);
  if (warn.length) toast('⚠ ' + warn.join('; '));
  if (s === seg.start && e === seg.end) return;
  mutate(() => {
    seg.words = fitWords(seg.words, seg.start, seg.end, s, e);
    seg.start = s;
    seg.end = e;
  });
}

// ---------- split / merge / delete ----------
// Split at the word boundary nearest to the text cursor; the cut happens at the
// start time of the first word of the second half.
function splitAt(i, cursor) {
  const seg = project.segments[i];
  const toks = [...seg.text.matchAll(/\S+/g)];
  // k = number of words that go into the first half
  const k = toks.filter((t) => t.index + t[0].length / 2 < cursor).length;
  if (k === 0 || k === toks.length || seg.words.length !== toks.length) {
    return toast('Put the text cursor between two words to split there');
  }
  const cut = seg.words[k].start;
  if (cut - seg.start < 0.05 || seg.end - cut < 0.05) return toast('Too short to split there');
  mutate(() => {
    const a = seg.words.slice(0, k), b = seg.words.slice(k);
    const second = { id: 0, start: cut, end: seg.end, text: b.map((w) => w.w).join(' '), words: b };
    seg.end = cut;
    seg.text = a.map((w) => w.w).join(' ');
    seg.words = a;
    project.segments.splice(i + 1, 0, second);
  });
}

function mergeNext(i) {
  const segs = project.segments;
  if (i >= segs.length - 1) return toast('No next segment to merge with');
  mutate(() => {
    const a = segs[i], b = segs[i + 1];
    a.text = [a.text, b.text].filter(Boolean).join(' ');
    a.words = [...a.words, ...b.words];
    a.end = b.end;
    segs.splice(i + 1, 1);
  });
}

function deleteSeg(i) {
  mutate(() => project.segments.splice(i, 1));
}

// ---------- segment list ----------
const ICON = { minus: '−', plus: '+', here: 'Now' };
function timeGroup(which) {
  return `<span class="tg" data-which="${which}">
    <button data-act="nudge" data-d="-1" title="${which} −${NUDGE}s">${ICON.minus}</button>
    <input class="t" data-which="${which}" spellcheck="false" title="Type a time (m:ss.xx or seconds), Enter to apply">
    <button data-act="nudge" data-d="1" title="${which} +${NUDGE}s">${ICON.plus}</button>
    <button data-act="here" title="Set ${which} to playhead">${ICON.here}</button>
  </span>`;
}

function renderList() {
  const scroll = list.parentElement.scrollTop;
  list.innerHTML = '';
  $('#empty').hidden = !!project;
  activeId = null;
  lastKey = null;
  if (!project) return;
  project.segments.forEach((seg, i) => {
    const row = document.createElement('div');
    row.className = 'seg';
    row.dataset.id = seg.id;
    row.innerHTML = `
      <div class="seg-time">${timeGroup('start')}<span class="arrow">→</span>${timeGroup('end')}</div>
      <textarea rows="1" spellcheck="false"></textarea>
      <div class="seg-actions">
        <button data-act="split" title="Split at the text cursor (Ctrl+Enter)">✂ Split</button>
        <button data-act="merge" title="Merge with the next segment">⤓ Merge next</button>
        <button data-act="delete" class="danger" title="Delete segment">Delete</button>
      </div>`;
    const ta = row.querySelector('textarea');
    ta.value = seg.text;
    row.querySelector('input[data-which="start"]').value = fmt(seg.start);
    row.querySelector('input[data-which="end"]').value = fmt(seg.end);

    let snapshot = null; // words as they were when editing started
    let editing = false;  // has this focus session already created an undo checkpoint?

    row.addEventListener('click', (e) => {
      if (!e.target.closest('button, input, textarea')) seek(seg);
      const btn = e.target.closest('button');
      if (!btn) return;
      const which = btn.closest('.tg')?.dataset.which;
      const act = btn.dataset.act;
      if (act === 'nudge') {
        const d = NUDGE * Number(btn.dataset.d);
        which === 'start' ? setTiming(i, seg.start + d, seg.end) : setTiming(i, seg.start, seg.end + d);
      } else if (act === 'here') {
        const t = video.currentTime;
        which === 'start' ? setTiming(i, t, seg.end) : setTiming(i, seg.start, t);
      } else if (act === 'split') splitAt(i, ta.selectionStart);
      else if (act === 'merge') mergeNext(i);
      else if (act === 'delete') deleteSeg(i);
    });

    row.querySelectorAll('input.t').forEach((inp) => {
      const apply = () => {
        const t = parseTime(inp.value);
        if (t === null) { toast('Invalid time'); inp.value = fmt(seg[inp.dataset.which]); return; }
        inp.dataset.which === 'start' ? setTiming(i, t, seg.end) : setTiming(i, seg.start, t);
        inp.value = fmt(seg[inp.dataset.which]);
      };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
      inp.addEventListener('change', apply);
    });

    ta.addEventListener('focus', () => { snapshot = structuredClone(seg.words); editing = false; seek(seg); });
    ta.addEventListener('input', () => {
      if (!editing) { checkpoint(); editing = true; } // one undo step per editing session
      snapshot ??= structuredClone(seg.words);
      seg.text = ta.value.replace(/\s+/g, ' ').trimStart();
      seg.words = retimeWords(snapshot, seg.text, seg.start, seg.end);
      autoGrow(ta);
      lastKey = null; // force overlay refresh
      changed();
    });
    ta.addEventListener('blur', () => { seg.text = seg.text.trim(); ta.value = seg.text; if (saveTimer) saveNow(); });
    ta.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) splitAt(i, ta.selectionStart);
      else ta.blur();
    });
    list.appendChild(row);
    autoGrow(ta);
  });
  list.parentElement.scrollTop = scroll;
}
function autoGrow(ta) { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; }
function seek(seg) { video.currentTime = seg.start + 0.001; }

// ---------- overlay ----------
// Place the overlay exactly over the visible video picture (the <video> element
// letterboxes it), then size everything in % of that picture, like the ASS export.
function layoutOverlay() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw) return;
  const ew = video.clientWidth, eh = video.clientHeight;
  const scale = Math.min(ew / vw, eh / vh);
  const w = vw * scale, h = vh * scale;
  Object.assign(overlay.style, {
    left: `${video.offsetLeft + (ew - w) / 2}px`, top: `${video.offsetTop + (eh - h) / 2}px`,
    width: `${w}px`, height: `${h}px`,
  });
  applyPreset(h);
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

function applyPreset(h) {
  const p = presets[project?.style] || presets.classic;
  if (!p) return;
  const px = (pct) => (pct / 100) * h;
  // ASS "Fontsize" is the font's full line height (winAscent + winDescent),
  // i.e. line_em × the em size. CSS font-size is the em, so divide to match.
  const lineH = px(p.size);
  const outline = px(p.outline);
  Object.assign(sub.style, {
    left: `${p.margin_h}%`, right: `${p.margin_h}%`, top: '', bottom: '', transform: '',
    fontFamily: `"${p.font}", Arial, sans-serif`, fontWeight: p.bold ? '700' : '400',
    fontSize: `${lineH / (p.line_em || 1.117)}px`, lineHeight: `${lineH}px`,
    color: p.color, textTransform: p.uppercase ? 'uppercase' : 'none',
  });
  sub.lang = projectLanguage(); // so CSS uppercases Turkish i -> İ like the export
  subText.style.setProperty('--hl', p.highlight || p.color);
  if (p.position === 'top') sub.style.top = `${p.margin_v}%`;
  else if (p.position === 'center') { sub.style.top = '50%'; sub.style.transform = 'translateY(-50%)'; }
  else sub.style.bottom = `${p.margin_v}%`;

  if (p.box) {
    // Same padding formula as the ASS export (BorderStyle 3 pads the box by Outline).
    const pad = Math.max(outline, lineH * 0.25);
    Object.assign(subText.style, {
      background: hexA(p.box_color, p.box_opacity), padding: `${pad}px`, webkitTextStroke: '0',
    });
  } else {
    // A centered stroke of 2x width drawn under the fill = an outside outline like ASS.
    Object.assign(subText.style, {
      background: 'none', padding: '0', webkitTextStroke: `${outline * 2}px ${p.outline_color}`,
    });
  }
  const sh = px(p.shadow || 0);
  subText.style.textShadow = sh ? `${sh}px ${sh}px 0 rgba(0,0,0,.5)` : 'none';
}

function projectLanguage() {
  if (!project) return 'en';
  if (project.language) return project.language;
  return /[ğĞışŞİ]/.test(project.segments.map((s) => s.text).join(' ')) ? 'tr' : 'en';
}

// Overlay text: one <span> per word so we can light words up as they're spoken.
function buildSub(seg) {
  subText.textContent = '';
  if (!seg) return;
  if (!seg.words.length) { subText.textContent = seg.text; return; }
  seg.words.forEach((w, i) => {
    const s = document.createElement('span');
    s.className = 'w';
    s.textContent = w.w;
    subText.append(s, i + 1 < seg.words.length ? ' ' : '');
  });
}

// Same rules as the ASS export: karaoke = every word whose start has passed is
// lit; word = only the last word that has started.
function highlight(seg, t) {
  const p = presets[project.style];
  if (!p?.highlight || !seg?.words.length) return;
  const spans = subText.querySelectorAll('.w');
  let current = -1;
  seg.words.forEach((w, i) => { if (t >= w.start) current = i; });
  spans.forEach((s, i) => {
    const on = p.highlight_mode === 'word' ? i === current : i <= current;
    if (s.classList.contains('hl') !== on) s.classList.toggle('hl', on);
  });
}

let lastKey = null;
function tick() {
  if (project) {
    const t = video.currentTime;
    const seg = project.segments.find((s) => t >= s.start && t < s.end);
    const id = seg ? seg.id : null;
    if (id !== activeId) {
      list.querySelector('.seg.active')?.classList.remove('active');
      activeId = id;
      const row = id !== null && list.querySelector(`.seg[data-id="${id}"]`);
      if (row) {
        row.classList.add('active');
        // Don't yank the list around while the user is typing.
        if (!list.contains(document.activeElement)) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
    const key = seg ? `${seg.id}|${seg.text}` : '';
    if (key !== lastKey) { buildSub(seg); lastKey = key; }
    highlight(seg, t);
  } else if (lastKey) { subText.textContent = ''; lastKey = ''; }
  requestAnimationFrame(tick);
}

// ---------- wiring ----------
$('#openBtn').onclick = () => $('#path').value && openVideo($('#path').value);
$('#path').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#openBtn').click(); });
$('#path').addEventListener('change', () => { if ($('#path').value !== currentPath) $('#openBtn').click(); });
$('#upload').onchange = (e) => e.target.files[0] && uploadVideo(e.target.files[0]);
$('#transcribeBtn').onclick = transcribe;
$('#exportBtn').onclick = exportVideo;
$('#styles').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setStyle(b.dataset.id); });
video.addEventListener('loadedmetadata', layoutOverlay);
new ResizeObserver(layoutOverlay).observe(video);
// Textarea heights depend on the panel width; re-measure when it changes.
new ResizeObserver(() => list.querySelectorAll('textarea').forEach(autoGrow)).observe($('#side'));
document.addEventListener('keydown', (e) => {
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
  // Ctrl/Cmd+Z = undo, Ctrl/Cmd+Shift+Z (or Ctrl+Y) = redo. We override the
  // textarea's own undo so there is one consistent history for everything.
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    e.shiftKey ? redo() : undo();
  } else if (e.ctrlKey && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    redo();
  } else if (e.code === 'Space' && !typing) {
    e.preventDefault();
    video.paused ? video.play() : video.pause();
  }
});
window.addEventListener('beforeunload', () => { if (saveTimer) saveNow(); });

(async function init() {
  presets = await api('GET', '/api/presets');
  renderStyles();
  await refreshVideoList();
  const last = store.get('lastVideo');
  if (last) openVideo(last, true);
  requestAnimationFrame(tick);
})();
