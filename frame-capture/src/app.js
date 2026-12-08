import { analyze } from './analyze.js';
import { CONFIG } from './config.js';
import { VIEWS, VIEW_BY_KEY, effectiveView } from './views.js';
import * as store from './store.js';
import { makeZip } from './zip.js';
import { sha256 } from './sha256.js';
import { updateRevision } from './revision.js';

const APP_VERSION = '0.3.0';
const VIEW_KEYS = VIEWS.map(v => v.key);
const bumpRevision = () => updateRevision(scan, VIEW_KEYS);
const $ = id => document.getElementById(id);
const noPrint = () => scan?.print?.status === 'none';
const eff = v => effectiveView(v, noPrint());
const hasPhoto = r => r?.status === 'accepted' || r?.status === 'unverified';
let layout = null;
let scan = null;          // current scan record
let viewIdx = 0;          // index into VIEWS for capture
let returnToSummary = false;
let pending = null;       // captured, not yet accepted
let stream = null, loopTimer = null;
const live = { prev: null, stableSince: null, lastAuto: 0, armed: true, busy: false };

// ---------------------------------------------------------------- navigation
function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  window.scrollTo(0, 0);
  if (id !== 's-capture') stopCamera();
}

function newScanId() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  const abc = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const r = crypto.getRandomValues(new Uint8Array(4));
  return `FC-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${[...r].map(b => abc[b % 32]).join('')}`;
}

async function save() { scan.updatedAt = new Date().toISOString(); await store.saveScan(scan); }

function nextOpenView(from = 0) {
  for (let i = from; i < VIEWS.length; i++) if (!scan.views[VIEWS[i].key]) return i;
  for (let i = 0; i < from; i++) if (!scan.views[VIEWS[i].key]) return i;
  return -1;
}

function advance() {
  if (returnToSummary) { returnToSummary = false; return showSummary(); }
  const i = nextOpenView(viewIdx + 1);
  if (i < 0) return showSummary();
  startCapture(i);
}

// ---------------------------------------------------------------- home / print
async function initHome() {
  const scans = (await store.allScans()) || [];
  const open = scans.filter(s => !s.exportedAt).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))[0];
  $('resume-box').hidden = !open;
  if (open) { $('resume-id').textContent = open.id; $('btn-resume').onclick = () => { scan = open; resume(); }; }
  show('s-home');
}

function resume() {
  if (!scan.print) return showPrint();
  const i = nextOpenView(0);
  if (i < 0) showSummary(); else startCapture(i);
}

$('btn-new').onclick = async () => {
  scan = { id: newScanId(), createdAt: new Date().toISOString(), views: {}, attempts: {}, print: null };
  await save();
  showPrint();
};
async function setPrint(p) {
  const recalibrating = VIEWS.some(v => scan.views[v.key]?.status === 'accepted');
  scan.print = p;
  if (recalibrating) await reanalyseAccepted();
  bumpRevision();
  await save();
  if (recalibrating) return showSummary();
  startCapture(nextOpenView(0));
}

function showPrint() {
  const p = scan.print;
  const now = !p ? '' : p.status === 'none' ? 'no printout' : p.verified ? `measured ${p.measuredMm} mm` : 'not measured';
  $('print-current').textContent = p ? `Current: ${now}. Changing it re-measures the accepted photos and issues a new capture revision.` : '';
  $('print-current').hidden = !p;
  show('s-print');
}

// Re-measure every accepted photo from its stored bytes with the current calibration.
async function reanalyseAccepted() {
  for (const v of VIEWS) {
    const r = scan.views[v.key];
    if (r?.status !== 'accepted') continue;
    const blob = await store.getImage(`${scan.id}/${v.key}`);
    const { result } = await analyseBlob(blob, eff(v));
    // keep an explicit "kept unscaled" decision unscaled
    r.analysis = result;
  }
}
$('btn-print-ok').onclick = () => setPrint({ mode: 'printout', status: 'measured', measuredMm: 100, correction: 1, verified: true });
$('btn-print-other').onclick = () => {
  const v = parseFloat($('print-mm').value);
  if (!(v >= 80 && v <= 120)) { alert('Enter the measured length in mm (80 to 120).'); return; }
  setPrint({ mode: 'printout', status: 'measured', measuredMm: v, correction: v / 100, verified: true });
};
$('btn-print-skip').onclick = () => setPrint({ mode: 'printout', status: 'unchecked', measuredMm: null, correction: 1, verified: false });
$('btn-noprint').onclick = () => setPrint({ mode: 'no-printout', status: 'none', measuredMm: null, correction: 1, verified: false });
$('btn-home').onclick = () => initHome();
$('btn-recal').onclick = () => showPrint();

// ---------------------------------------------------------------- capture screen
function renderDots() {
  $('dots').innerHTML = VIEWS.map((v, i) => {
    const r = scan.views[v.key];
    const cls = [r?.status === 'accepted' ? 'done' : r?.status === 'unverified' ? 'unverified' : r?.status === 'missing' ? 'missing' : '', i === viewIdx ? 'cur' : ''].join(' ');
    return `<span class="${cls}" title="${v.title}"></span>`;
  }).join('');
}

function startCapture(i) {
  viewIdx = i;
  const v = eff(VIEWS[i]);
  $('cap-step').textContent = `Step ${i + 1} of ${VIEWS.length}`;
  $('cap-title').textContent = v.title;
  $('cap-instruction').textContent = v.instruction;
  $('cap-tip').textContent = v.tip;
  $('btn-skip').textContent = hasPhoto(scan.views[v.key]) ? 'Keep previous' : 'Skip view';
  renderDots();
  show('s-capture');
  startCamera();
}

$('btn-cap-back').onclick = () => showSummary();

$('btn-skip').onclick = async () => {
  const v = VIEWS[viewIdx];
  if (hasPhoto(scan.views[v.key])) { advance(); return; }
  const why = v.key.endsWith('Temple')
    ? `Skip the ${v.title.toLowerCase()}? It will be marked missing in the bundle. The other temple is never mirrored to fill it in.`
    : `Skip the ${v.title.toLowerCase()} view? It will be marked missing in the bundle.`;
  if (!confirm(why)) return;
  scan.views[v.key] = { status: 'missing', reason: 'skipped by user', at: new Date().toISOString() };
  bumpRevision();
  await save();
  advance();
};

$('file-input').onchange = async (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (!f) return;
  try {
    const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' });
    await processCapture(bmp, 'camera-app');
  } catch (err) { alert('Could not read that photo: ' + err.message); }
};

$('btn-shutter').onclick = async () => {
  if (!stream || $('video').readyState < 2) { $('file-input').click(); return; }
  await captureFromVideo('manual');
};

async function startCamera() {
  stopCamera();
  const nocam = (msg) => { $('nocam').hidden = false; $('auto-on').parentElement.hidden = true; $('nocam-msg').textContent = msg; $('hint').textContent = 'Use Camera app'; $('ring').hidden = true; };
  $('nocam').hidden = true; $('auto-on').parentElement.hidden = false;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return nocam('Live camera needs a secure (https) page. You can still take each photo with your camera app.');
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
  } catch (err) {
    stream = null;
    return nocam('Camera permission was refused or no camera was found. You can still use your camera app.');
  }
  const video = $('video');
  video.srcObject = stream;
  try { await video.play(); } catch (_) { /* autoplay muted should work */ }
  Object.assign(live, { prev: null, stableSince: null, armed: true, busy: false });
  loop();
}

function stopCamera() {
  clearTimeout(loopTimer); loopTimer = null;
  if (stream) { for (const t of stream.getTracks()) t.stop(); stream = null; }
  const v = $('video'); if (v) v.srcObject = null;
  const o = $('overlay'); o.getContext('2d').clearRect(0, 0, o.width, o.height);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopCamera();
  else if (!$('s-capture').hidden) startCamera();
});

const HINTS = {
  no_frame: 'Point at the frame on a plain light background',
  clipped: 'Fit the whole frame in view',
  obstruction: 'Hands off the frame',
  too_small: 'Move closer',
  too_dark: 'More light needed',
  too_bright: 'Too bright, avoid glare',
  blurry: 'Hold still, let it focus',
  scale_missing: null,
  scale_unreliable: 'Hold the phone square to the printout',
};

const previewCanvas = document.createElement('canvas');
function loop() {
  loopTimer = setTimeout(loop, 130);
  const video = $('video');
  if (!stream || video.readyState < 2 || live.busy) return;
  const v = eff(VIEWS[viewIdx]);
  const vw = video.videoWidth, vh = video.videoHeight;
  const k = CONFIG.previewLongSide / Math.max(vw, vh);
  const w = Math.round(vw * k), h = Math.round(vh * k);
  previewCanvas.width = w; previewCanvas.height = h;
  const g = previewCanvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(video, 0, 0, w, h);
  const img = g.getImageData(0, 0, w, h);
  // motion: mean abs luma difference on a sparse grid
  const cur = new Float32Array(Math.ceil(w / 4) * Math.ceil(h / 4));
  let idx = 0;
  for (let y = 0; y < h; y += 4) for (let x = 0; x < w; x += 4) { const j = (y * w + x) * 4; cur[idx++] = 0.299 * img.data[j] + 0.587 * img.data[j + 1] + 0.114 * img.data[j + 2]; }
  let diff = 99;
  if (live.prev && live.prev.length === cur.length) { let s = 0; for (let i = 0; i < cur.length; i++) s += Math.abs(cur[i] - live.prev[i]); diff = s / cur.length; }
  live.prev = cur;
  if (diff > CONFIG.stableDiff * 3) live.armed = true;
  const q = analyze(img, v, layout, { quick: true, printCorrection: scan.print?.correction || 1 });
  drawLiveOverlay(q, w, h);
  const retake = q.issues.find(i => i.severity === 'retake');
  const scaleIssue = q.issues.find(i => i.severity === 'scale');
  const still = diff <= CONFIG.stableDiff;
  const hint = $('hint'); hint.classList.remove('good');
  let ready = false;
  if (retake) hint.textContent = HINTS[retake.code] || retake.message;
  else if (scaleIssue) hint.textContent = v.scale === 'strip' ? 'Show at least 2 strip markers' : 'Show 3 or more mat corner markers';
  else if (!still) hint.textContent = 'Hold still';
  else { ready = true; hint.textContent = $('auto-on').checked ? 'Steady… capturing' : 'Looks good, tap the shutter'; hint.classList.add('good'); }
  const now = performance.now();
  const auto = $('auto-on').checked && live.armed;
  if (ready && auto) {
    live.stableSince ??= now;
    const p = Math.min(1, (now - live.stableSince) / CONFIG.stableMs);
    $('ring').hidden = false;
    $('ring-fg').style.strokeDashoffset = String(276.5 * (1 - p));
    if (p >= 1 && now - live.lastAuto > CONFIG.autoCooldownMs) { live.lastAuto = now; live.armed = false; captureFromVideo('auto'); }
  } else {
    live.stableSince = null;
    $('ring').hidden = true;
  }
}

function drawLiveOverlay(q, w, h) {
  const o = $('overlay'), r = o.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  o.width = Math.round(r.width * dpr); o.height = Math.round(r.height * dpr);
  const g = o.getContext('2d');
  g.clearRect(0, 0, o.width, o.height);
  const s = Math.min(o.width / w, o.height / h), ox = (o.width - w * s) / 2, oy = (o.height - h * s) / 2;
  g.lineWidth = 3 * dpr;
  for (const m of q.markers) {
    g.strokeStyle = '#4fa3ff'; g.beginPath();
    m.corners.forEach((p, i) => (i ? g.lineTo : g.moveTo).call(g, ox + p[0] * s, oy + p[1] * s));
    g.closePath(); g.stroke();
  }
  const b = q.metrics.frameBBox;
  if (b) {
    g.strokeStyle = q.ok ? '#6fcf97' : '#ff7a6b';
    g.setLineDash([10 * dpr, 6 * dpr]);
    g.strokeRect(ox + b[0] * s, oy + b[1] * s, (b[2] - b[0]) * s, (b[3] - b[1]) * s);
    g.setLineDash([]);
  }
}

async function captureFromVideo(mode) {
  const video = $('video');
  if (!stream || video.readyState < 2) return;
  live.busy = true;
  const c = document.createElement('canvas');
  c.width = video.videoWidth; c.height = video.videoHeight;
  c.getContext('2d').drawImage(video, 0, 0);
  if (navigator.vibrate) navigator.vibrate(30);
  await processCapture(c, mode);
  live.busy = false;
}

async function analyseBlob(blob, v) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, CONFIG.analysisLongSide / Math.max(bmp.width, bmp.height));
  const ac = document.createElement('canvas');
  ac.width = Math.round(bmp.width * k); ac.height = Math.round(bmp.height * k);
  const ag = ac.getContext('2d', { willReadFrequently: true });
  ag.imageSmoothingQuality = 'high';
  ag.drawImage(bmp, 0, 0, ac.width, ac.height);
  const result = analyze(ag.getImageData(0, 0, ac.width, ac.height), v, layout, {
    origWidth: bmp.width, origHeight: bmp.height,
    printCorrection: scan.print?.correction || 1, printVerified: !!scan.print?.verified,
  });
  delete result.view;
  bmp.close?.();
  return { result, canvas: ac };
}

async function processCapture(source, mode) {
  const v = eff(VIEWS[viewIdx]);
  const W = source.width, H = source.height;
  // keep the full image (capped to keep memory sane on phones), re-encoded so EXIF/GPS is stripped
  const cap = Math.min(1, 4096 / Math.max(W, H));
  const full = document.createElement('canvas');
  full.width = Math.round(W * cap); full.height = Math.round(H * cap);
  full.getContext('2d').drawImage(source, 0, 0, full.width, full.height);
  const blob = await new Promise(r => full.toBlob(r, 'image/jpeg', 0.92));
  // analyse the stored JPEG itself, so the bundle's measurements reproduce from its own files
  const { result, canvas: ac } = await analyseBlob(blob, v);
  scan.attempts[v.key] = (scan.attempts[v.key] || 0) + 1;
  await save();
  pending = { blob, result, mode, width: full.width, height: full.height, analysisCanvas: ac, capturedAt: new Date().toISOString() };
  showReview();
}

// ---------------------------------------------------------------- review
function fmt(m) { return m ? `${m.valueMm.toFixed(1)} mm <span class="muted">±${m.u95Mm.toFixed(1)}</span>` : 'n/a'; }

function showReview() {
  stopCamera();
  const v = VIEWS[viewIdx], r = pending.result;
  $('rev-step').textContent = `Step ${viewIdx + 1} of ${VIEWS.length} · ${pending.mode === 'auto' ? 'auto capture' : pending.mode === 'manual' ? 'manual shutter' : 'camera app'}`;
  $('rev-title').textContent = v.title;
  const c = $('rev-canvas'), ac = pending.analysisCanvas;
  c.width = ac.width; c.height = ac.height;
  const g = c.getContext('2d');
  g.drawImage(ac, 0, 0);
  g.lineWidth = Math.max(2, ac.width / 400);
  for (const m of r.markers) { g.strokeStyle = '#4fa3ff'; g.beginPath(); m.corners.forEach((p, i) => (i ? g.lineTo : g.moveTo).call(g, p[0], p[1])); g.closePath(); g.stroke(); }
  if (r.metrics.frameBBox) { const b = r.metrics.frameBBox; g.strokeStyle = r.ok ? '#6fcf97' : '#ff7a6b'; g.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]); }
  for (const b of r.overlay?.holes || []) { g.strokeStyle = '#e9c46a'; g.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]); }

  const st = $('rev-status');
  const retakes = r.issues.filter(i => i.severity === 'retake');
  const scaleIs = r.issues.filter(i => i.severity === 'scale');
  $('rev-issues').innerHTML = [...retakes, ...scaleIs].map(i => `<li>${i.message}</li>`).join('');
  if (retakes.length) { st.className = 'status bad'; st.textContent = 'Retake needed'; }
  else if (scaleIs.length) { st.className = 'status warn'; st.textContent = 'Photo is fine, scale is not'; }
  else { st.className = 'status ok'; st.textContent = 'Looks good'; }

  const sc = r.scale;
  $('rev-scale').innerHTML = retakes.length ? '' : sc.status === 'scaled'
    ? `<b>Scaled</b> from ${sc.method === 'strip' ? 'strip' : 'mat'} markers ${sc.markersUsed.join(', ')} · ${sc.pxPerMmAtFrame.toFixed(2)} px/mm at the frame · fit ${sc.reprojectionRmsPx} px<br><span class="muted">${sc.planeAssumption}</span>`
    : `<b>Unscaled</b> · <span class="muted">${sc.reason}</span>`;
  const m = r.measurements;
  let rows = '';
  if (m?.units === 'mm') {
    if (m.overallWidth) rows += `<tr><td>Overall width</td><td>${fmt(m.overallWidth)}</td></tr><tr><td>Overall height</td><td>${fmt(m.overallHeight)}</td></tr>`;
    if (m.lensImageLeft) rows += `<tr><td>Lens, wearer right (A × B)</td><td>${m.lensImageLeft.boxWidthA.valueMm.toFixed(1)} × ${m.lensImageLeft.boxHeightB.valueMm.toFixed(1)}</td></tr><tr><td>Lens, wearer left (A × B)</td><td>${m.lensImageRight.boxWidthA.valueMm.toFixed(1)} × ${m.lensImageRight.boxHeightB.valueMm.toFixed(1)}</td></tr><tr><td>Bridge (DBL)</td><td>${fmt(m.bridgeDBL)}</td></tr>`;
    if (m.overallLength) rows += `<tr><td>Straight length incl. hinge</td><td>${fmt(m.overallLength)}</td></tr>`;
  }
  $('rev-meas').innerHTML = rows && !retakes.length ? `<table>${rows}</table><p class="muted">Estimates for the handoff. ± is an approximate 95% band.</p>` : '';

  const acts = $('rev-actions');
  acts.innerHTML = '';
  const btn = (label, cls, fn) => { const b = document.createElement('button'); b.className = 'btn ' + cls; b.textContent = label; b.onclick = fn; acts.appendChild(b); return b; };
  if (retakes.length) {
    btn('Retake', 'primary', () => startCapture(viewIdx));
    if (pending.mode !== 'auto') {
      btn('Save as unverified reference', 'ghost', () => saveUnverified(retakes));
      const note = document.createElement('p');
      note.className = 'small muted';
      note.textContent = 'Keeps this photo in the bundle with the reason attached, marked as reference only. It is never used for measurements or automatic reconstruction.';
      acts.appendChild(note);
    }
  } else if (scaleIs.length) {
    btn('Retake with the printed reference', 'primary', () => startCapture(viewIdx));
    btn('Keep this view unscaled', '', () => accept([`kept unscaled: ${r.scale.reason}`]));
  } else {
    btn('Use this photo', 'primary', () => accept([]));
    btn('Retake', 'ghost', () => startCapture(viewIdx));
  }
  if (hasPhoto(scan.views[v.key])) btn('Keep the previous photo', 'ghost', () => { pending = null; advance(); });
  show('s-review');
}

async function accept(decisions) {
  const v = VIEWS[viewIdx];
  const p = pending;
  await store.putImage(`${scan.id}/${v.key}`, p.blob);
  scan.views[v.key] = {
    status: 'accepted', captureMode: p.mode, capturedAt: p.capturedAt,
    image: { width: p.width, height: p.height, analysisWidth: p.analysisCanvas.width, analysisHeight: p.analysisCanvas.height },
    decisions, analysis: p.result,
    imageSha256: sha256(new Uint8Array(await p.blob.arrayBuffer())),
    attemptsAtAcceptance: scan.attempts[v.key] || 1,
  };
  pending = null;
  bumpRevision();
  await save();
  advance();
}

// A rejected manual capture the user still wants to keep. Only the photo, the
// rejection reasons and the check metrics are kept: no scale, no measurements.
async function saveUnverified(retakes) {
  const v = VIEWS[viewIdx];
  const p = pending;
  await store.putImage(`${scan.id}/${v.key}`, p.blob);
  scan.views[v.key] = {
    status: 'unverified', captureMode: p.mode, capturedAt: p.capturedAt,
    image: { width: p.width, height: p.height },
    reasons: retakes.map(i => ({ code: i.code, message: i.message })),
    metrics: p.result.metrics,
    imageSha256: sha256(new Uint8Array(await p.blob.arrayBuffer())),
    attemptsAtAcceptance: scan.attempts[v.key] || 1,
  };
  pending = null;
  bumpRevision();
  await save();
  advance();
}

// ---------------------------------------------------------------- summary / export
const thumbUrls = [];
async function showSummary() {
  thumbUrls.splice(0).forEach(u => URL.revokeObjectURL(u));
  $('sum-id').textContent = scan.id;
  const items = [];
  for (const v of VIEWS) {
    const r = scan.views[v.key];
    let thumb = '<div class="ph"></div>', st = '<span class="st">Not captured yet</span>', label = 'Capture';
    if (hasPhoto(r)) {
      const b = await store.getImage(`${scan.id}/${v.key}`);
      if (b) { const u = URL.createObjectURL(b); thumbUrls.push(u); thumb = `<img src="${u}" alt="">`; }
      label = 'Retake';
    }
    if (r?.status === 'accepted') {
      const sc = r.analysis.scale;
      const how = sc.status === 'scaled' ? `scaled (${sc.method})` : (v.scale === 'none' ? 'unscaled by design' : noPrint() ? 'unscaled, no printout' : 'kept unscaled');
      st = `<span class="st ok">Accepted · ${how}</span>`;
    } else if (r?.status === 'unverified') {
      st = `<span class="st unverified">Unverified reference · not for measurement (${r.reasons.map(x => x.code).join(', ')})</span>`;
    } else if (r?.status === 'missing') { st = '<span class="st missing">Missing · skipped</span>'; label = 'Capture'; }
    items.push(`<li data-key="${v.key}">${thumb}<div class="info"><div class="name">${v.title}</div>${st}</div><button class="btn small-btn">${label}</button></li>`);
  }
  $('sum-list').innerHTML = items.join('');
  for (const li of $('sum-list').querySelectorAll('li')) li.querySelector('button').onclick = () => { returnToSummary = true; startCapture(VIEWS.findIndex(v => v.key === li.dataset.key)); };
  const p = scan.print;
  $('sum-print').textContent = p?.status === 'none' ? 'No printout mode: every view is unscaled.' : p?.verified ? `Print check: measured ${p.measuredMm} mm on the 100 mm line (correction ×${p.correction.toFixed(3)}).` : 'Print check: not measured. Scaled views carry extra uncertainty.';
  $('sum-rev').textContent = scan.captureRevision || '';
  $('export-note').textContent = scan.exportedAt ? `Last exported ${new Date(scan.exportedAt).toLocaleString()}` : '';
  show('s-summary');
}

$('btn-export').onclick = async () => {
  const missing = VIEWS.filter(v => !hasPhoto(scan.views[v.key]));
  if (missing.length && !confirm(`${missing.map(v => v.title).join(', ')} will be marked missing in the bundle. Export anyway?`)) return;
  const blob = await buildBundle();
  const fname = `${scan.id}_${scan.captureRevision}.zip`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = fname;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  scan.exportedAt = new Date().toISOString();
  await save();
  $('export-note').textContent = `Saved ${fname} (${(blob.size / 1e6).toFixed(1)} MB). On iPhone it goes to Files › Downloads; on Android to Downloads.`;
};

async function ensureImageHashes() {
  for (const v of VIEWS) {
    const r = scan.views[v.key];
    if (hasPhoto(r) && !r.imageSha256) {
      const b = await store.getImage(`${scan.id}/${v.key}`);
      r.imageSha256 = sha256(new Uint8Array(await b.arrayBuffer()));
    }
  }
}

export async function buildBundle() {
  await ensureImageHashes();
  if (bumpRevision()) await save();   // only for scans saved before revisions existed
  const ids = { scanId: scan.id, captureRevision: scan.captureRevision };
  const files = [];
  const views = {};
  for (const v of VIEWS) {
    const r = scan.views[v.key];
    if (r?.status === 'accepted') {
      const b = await store.getImage(`${scan.id}/${v.key}`);
      const file = `views/${v.key}.jpg`;
      files.push({ name: file, data: new Uint8Array(await b.arrayBuffer()) });
      const a = r.analysis;
      views[v.key] = {
        ...ids, status: 'accepted', title: v.title, file, imageSha256: r.imageSha256, captureMode: r.captureMode, capturedAt: r.capturedAt,
        usableForMeasurement: a.scale.status === 'scaled', usableForReconstruction: true,
        attempts: r.attemptsAtAcceptance || 1, image: r.image, scaleIntent: v.scale, captureScaleMode: noPrint() && v.scale !== 'none' ? 'no-printout' : v.scale,
        scale: a.scale, measurements: a.measurements,
        checks: { passed: a.ok, issuesAtAcceptance: a.issues, metrics: a.metrics },
        markersAnalysisPx: a.markers, userDecisions: r.decisions,
      };
      files.push({ name: `views/${v.key}.json`, data: JSON.stringify(views[v.key], null, 1) });
    } else if (r?.status === 'unverified') {
      const b = await store.getImage(`${scan.id}/${v.key}`);
      const file = `views/${v.key}.unverified.jpg`;
      files.push({ name: file, data: new Uint8Array(await b.arrayBuffer()) });
      views[v.key] = {
        ...ids, status: 'unverified_reference', title: v.title, file, imageSha256: r.imageSha256,
        captureMode: r.captureMode, capturedAt: r.capturedAt, attempts: r.attemptsAtAcceptance || 1, image: r.image,
        usableForMeasurement: false, usableForReconstruction: false,
        rejectionReasons: r.reasons,
        diagnostics: { metricsAtCapture: r.metrics },
        note: 'The scanner rejected this photo; the user kept it as a reference. Never use it for measurements or automatic reconstruction. No scale or measurements are provided.',
      };
      files.push({ name: `views/${v.key}.unverified.json`, data: JSON.stringify(views[v.key], null, 1) });
    } else {
      views[v.key] = {
        status: 'missing', title: v.title, reason: r?.reason || 'not captured',
        note: 'No image. Nothing was mirrored, copied or inferred from another view to fill this in.',
      };
    }
  }
  const notes = [
    'All lengths are estimates. u95Mm is an approximate 95% band, not a guarantee.',
    'Scaled views assume the measured part of the frame lies in the plane of the printed reference. That assumption is stated per view and is not verified from the image.',
    'Top and angled views are unscaled on purpose; their pixel values are for shape and proportion only.',
    'Hidden geometry is not reconstructed. Missing views are recorded as missing, never mirrored from the other side.',
    'Front view: image left is the wearer right side.',
  ];
  if (VIEWS.some(v => scan.views[v.key]?.status === 'unverified')) notes.push('Views with status unverified_reference failed the capture checks and were kept by the user as reference only. Do not measure or reconstruct from them.');
  if (noPrint()) notes.push('No printout mode: no reference was used, so no view is scaled and there are no mm measurements in this bundle.');
  else if (!scan.print?.verified) notes.push('The printed 100 mm check line was not measured, so print scaling may be off by a few percent.');
  const manifest = {
    schema: 'frame-capture-bundle/3', scanId: scan.id, captureRevision: scan.captureRevision,
    captureMode: noPrint() ? 'no-printout' : 'printout',
    measurementViews: VIEWS.filter(v => views[v.key].usableForMeasurement).map(v => v.key),
    reconstructionViews: VIEWS.filter(v => views[v.key].usableForReconstruction).map(v => v.key),
    referenceOnlyViews: VIEWS.filter(v => views[v.key].status === 'unverified_reference').map(v => v.key),
    captureRevisionDefinition: 'Fingerprint of the capture: scan ID, print calibration or no printout mode, and per view the accepted or unverified photo (image sha256, capture time, user decisions or rejection reasons) or the skip. Export time, attempt counts and rejected retakes do not change it. Same revision = same photos and same calibration.',
    revisionHistory: scan.revisionHistory, app: { name: 'frame-capture-prototype', version: APP_VERSION },
    createdAt: scan.createdAt, exportedAt: new Date().toISOString(),
    print: scan.print, reference: { layoutVersion: layout.version, strip: layout.strip, mat: layout.mat },
    analyzerConfig: CONFIG, viewOrder: VIEWS.map(v => v.key), views, uncertaintyNotes: notes,
    privacy: 'Images were processed on the device only. EXIF metadata (including location) is stripped by re-encoding.',
  };
  files.unshift({ name: 'manifest.json', data: JSON.stringify(manifest, null, 1) });
  const lines = [`Frame capture bundle`, `scanId: ${scan.id}`, `captureRevision: ${scan.captureRevision}`, '', ...VIEWS.map(v => { const x = views[v.key]; return `${v.title}: ${x.status}${x.status === 'accepted' ? ` (${x.scale.status}${x.scale.status === 'scaled' ? ', ' + x.scale.method : ''}, ${x.captureMode})` : x.status === 'unverified_reference' ? ` (reference only, not for measurement: ${x.rejectionReasons.map(i => i.code).join(', ')})` : ` (${x.reason})`}`; }), '', ...notes.map(n => '- ' + n), ''];
  files.push({ name: 'README.txt', data: lines.join('\n') });
  return makeZip(files.map(f => ({ name: `${scan.id}/${f.name}`, data: f.data })));
}

// ---------------------------------------------------------------- boot
(async () => {
  layout = await (await fetch('src/layout.json')).json();
  window.__fc = { get scan() { return scan; }, buildBundle, VIEW_BY_KEY };
  await initHome();
  document.body.dataset.ready = '1';
})();
