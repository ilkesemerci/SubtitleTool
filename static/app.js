// Subtitle editor front end. The project JSON is the single source of truth:
// every edit changes `project`, the overlay renders from it, and it is autosaved.
const $ = (s) => document.querySelector(s);
const video = $('#video'), overlay = $('#overlay'), sub = $('#sub'), subText = $('#subText');
const list = $('#segments');

let project = null;      // { video, style, segments: [...] }
let presets = {};
let currentPath = null;
let activeId = null;

// ASS "Fontsize" is the font's full line height (ascent + descent); for Arial-like
// fonts that is ~1.117 em. CSS font-size is the em, so divide to match the export.
const ASS_LINE_EM = 1.117;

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
const round3 = (x) => Math.round(x * 1000) / 1000;
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};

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
    project = r.project;
    $('#transcribeBtn').disabled = false;
    $('#transcribeBtn').textContent = project ? 'Re-transcribe' : 'Transcribe';
    setSaveStatus(project ? 'Loaded' : '');
    renderList();
  } catch (e) {
    if (!silent) alert(e.message);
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
    const result = await pollJob(job);
    project = result;
    $('#transcribeBtn').textContent = 'Re-transcribe';
    setSaveStatus('Saved');
    renderList();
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
  if (!project) return;
  try {
    await api('PUT', '/api/project', project);
    setSaveStatus('Saved ✓');
  } catch (e) {
    setSaveStatus('Save failed', true);
    console.error(e);
  }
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

// ---------- segment list ----------
function renderList() {
  list.innerHTML = '';
  $('#empty').hidden = !!project;
  activeId = null;
  if (!project) return;
  for (const seg of project.segments) {
    const row = document.createElement('div');
    row.className = 'seg';
    row.dataset.id = seg.id;
    row.innerHTML = `<div class="seg-time">${fmt(seg.start)} → ${fmt(seg.end)}</div><textarea rows="1" spellcheck="false"></textarea>`;
    const ta = row.querySelector('textarea');
    ta.value = seg.text;
    let snapshot = null; // words as they were when editing started

    row.addEventListener('click', (e) => { if (e.target !== ta) seek(seg); });
    ta.addEventListener('focus', () => { snapshot = structuredClone(seg.words); seek(seg); });
    ta.addEventListener('input', () => {
      seg.text = ta.value.replace(/\s+/g, ' ').trimStart();
      snapshot ??= structuredClone(seg.words);
      seg.words = retimeWords(snapshot, seg.text, seg.start, seg.end);
      autoGrow(ta);
      lastSubText = null; // force overlay refresh
      changed();
    });
    ta.addEventListener('blur', () => { seg.text = seg.text.trim(); ta.value = seg.text; saveNow(); });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ta.blur(); } });
    list.appendChild(row);
    autoGrow(ta);
  }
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
  const lineH = px(p.size);
  const outline = px(p.outline);
  Object.assign(sub.style, {
    left: `${p.margin_h}%`, right: `${p.margin_h}%`, top: '', bottom: '', transform: '',
    fontFamily: `"${p.font}", Arial, sans-serif`, fontWeight: p.bold ? '700' : '400',
    fontSize: `${lineH / ASS_LINE_EM}px`, lineHeight: `${lineH}px`,
    color: p.color, textTransform: p.uppercase ? 'uppercase' : 'none',
  });
  if (p.position === 'top') sub.style.top = `${p.margin_v}%`;
  else if (p.position === 'center') { sub.style.top = '50%'; sub.style.transform = 'translateY(-50%)'; }
  else sub.style.bottom = `${p.margin_v}%`;

  if (p.box) {
    const pad = Math.max(outline, lineH * 0.25);
    Object.assign(subText.style, {
      background: hexA(p.box_color, p.box_opacity), padding: `0 ${pad}px`, webkitTextStroke: '0',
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

let lastSubText = null;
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
    const text = seg ? seg.text : '';
    if (text !== lastSubText) { subText.textContent = text; lastSubText = text; }
  } else if (lastSubText) { subText.textContent = ''; lastSubText = ''; }
  requestAnimationFrame(tick);
}

// ---------- wiring ----------
$('#openBtn').onclick = () => $('#path').value && openVideo($('#path').value);
$('#path').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#openBtn').click(); });
$('#path').addEventListener('change', () => { if ($('#path').value !== currentPath) $('#openBtn').click(); });
$('#upload').onchange = (e) => e.target.files[0] && uploadVideo(e.target.files[0]);
$('#transcribeBtn').onclick = transcribe;
video.addEventListener('loadedmetadata', layoutOverlay);
new ResizeObserver(layoutOverlay).observe(video);
document.addEventListener('keydown', (e) => {
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
  if (e.code === 'Space' && !typing) { e.preventDefault(); video.paused ? video.play() : video.pause(); }
});
window.addEventListener('beforeunload', () => { if (saveTimer) saveNow(); });

(async function init() {
  presets = await api('GET', '/api/presets');
  await refreshVideoList();
  const last = store.get('lastVideo');
  if (last) openVideo(last, true);
  requestAnimationFrame(tick);
})();
