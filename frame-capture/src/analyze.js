// Image checks and measurement for one captured view. Pure functions: takes RGBA
// pixels, returns issues, scale and measurements. No DOM, no network.
import { CONFIG } from './config.js';
import { fitHomography, inv3, apply, localScale, feret, fitLine, intersect } from './geometry.js';

const MSG = {
  too_dark: 'Too dark. Add light or move near a window.',
  too_bright: 'Too bright or washed out. Avoid direct sun or flash glare.',
  no_frame: 'Cannot find the frame. Use a plain light background and fill more of the picture with the frame.',
  too_small: 'The frame is too small in the picture. Move closer.',
  clipped: 'Part of the frame is cut off or touches something dark at the edge of the picture. Fit the whole frame in view.',
  obstruction: 'Something is touching the frame from outside the picture (a finger or object). Let go of the frame and clear the area.',
  blurry: 'Blurry. Hold the phone still or rest it on something, and let it focus.',
  lenses: 'Cannot see two separate lens openings. Check nothing covers the lenses and the background behind them is plain.',
  scale_missing: 'Scale reference not found in the right place.',
  scale_unreliable: 'Scale reference found but it is too tilted or unclear to trust.',
};

export function issue(code, severity, extra) {
  return { code, severity, message: MSG[code] + (extra ? ' ' + extra : '') };
}

function luma(rgba, n) {
  const g = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  return g;
}

// Estimate paper brightness per block (high percentile), patch blocks covered by
// dark objects from their neighbours, upsample bilinearly, divide.
function normalise(gray, w, h) {
  const B = Math.max(16, Math.round(CONFIG.illumBlock * Math.max(w, h) / CONFIG.analysisLongSide));
  const bw = Math.ceil(w / B), bh = Math.ceil(h / B);
  const blk = new Float32Array(bw * bh);
  const hist = new Uint32Array(256);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    hist.fill(0);
    let cnt = 0;
    for (let y = by * B; y < Math.min(h, (by + 1) * B); y += 2)
      for (let x = bx * B; x < Math.min(w, (bx + 1) * B); x += 2) { hist[Math.min(255, gray[y * w + x] | 0)]++; cnt++; }
    let acc = 0, v = 255;
    for (let k = 255; k >= 0; k--) { acc += hist[k]; if (acc >= cnt * 0.1) { v = k; break; } }
    blk[by * bw + bx] = v;
  }
  const sorted = Array.from(blk).sort((a, b) => a - b);
  const ref = sorted[Math.floor(sorted.length * 0.75)] || 255;
  const valid = new Uint8Array(bw * bh);
  for (let i = 0; i < blk.length; i++) valid[i] = blk[i] >= ref * 0.75 ? 1 : 0;
  for (let pass = 0; pass < 50; pass++) {
    let changed = false;
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      const i = by * bw + bx;
      if (valid[i]) continue;
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = bx + dx, y = by + dy;
        if (x < 0 || y < 0 || x >= bw || y >= bh) continue;
        const j = y * bw + x;
        if (valid[j] === 1) { s += blk[j]; c++; }
      }
      if (c) { blk[i] = s / c; valid[i] = 2; changed = true; }
    }
    for (let i = 0; i < valid.length; i++) if (valid[i] === 2) valid[i] = 1;
    if (!changed) break;
  }
  for (let i = 0; i < blk.length; i++) if (!valid[i]) blk[i] = ref;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(bh - 1, Math.max(0, (y + 0.5) / B - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(bh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(bw - 1, Math.max(0, (x + 0.5) / B - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(bw - 1, x0 + 1), tx = fx - x0;
      const p = (blk[y0 * bw + x0] * (1 - tx) + blk[y0 * bw + x1] * tx) * (1 - ty) +
                (blk[y1 * bw + x0] * (1 - tx) + blk[y1 * bw + x1] * tx) * ty;
      out[y * w + x] = gray[y * w + x] / Math.max(p, 1);
    }
  }
  return out;
}

// 8-connected (or 4) component labelling of a binary mask with union find.
function label(mask, w, h, eight = true) {
  const lab = new Int32Array(w * h);
  const parent = [0];
  const find = a => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const unite = (a, b) => { a = find(a); b = find(b); if (a !== b) { if (a < b) parent[b] = a; else parent[a] = b; } };
  let next = 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!mask[i]) continue;
    const ns = [];
    if (x > 0 && mask[i - 1]) ns.push(lab[i - 1]);
    if (y > 0) {
      if (mask[i - w]) ns.push(lab[i - w]);
      if (eight && x > 0 && mask[i - w - 1]) ns.push(lab[i - w - 1]);
      if (eight && x < w - 1 && mask[i - w + 1]) ns.push(lab[i - w + 1]);
    }
    if (!ns.length) { lab[i] = next; parent.push(next); next++; }
    else { let m = ns[0]; for (const v of ns) m = Math.min(m, v); lab[i] = m; for (const v of ns) unite(m, v); }
  }
  const remap = new Int32Array(next);
  let count = 0;
  for (let k = 1; k < next; k++) { const r = find(k); if (!remap[r]) remap[r] = ++count; remap[k] = remap[r]; }
  const stats = Array.from({ length: count + 1 }, () => ({ area: 0, minx: 1e9, miny: 1e9, maxx: -1, maxy: -1, sx: 0, sy: 0, border: 0 }));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!lab[i]) continue;
    const L = remap[lab[i]];
    lab[i] = L;
    const s = stats[L];
    s.area++; s.sx += x; s.sy += y;
    if (x < s.minx) s.minx = x; if (x > s.maxx) s.maxx = x;
    if (y < s.miny) s.miny = y; if (y > s.maxy) s.maxy = y;
  }
  stats.forEach((s, k) => { s.id = k; });
  return { lab, stats, count };
}

function boundaryOf(lab, w, h, L, s, inMask) {
  // pixels of component L with a 4-neighbour outside it
  const pts = [];
  const has = inMask || ((i) => lab[i] === L);
  for (let y = s.miny; y <= s.maxy; y++) for (let x = s.minx; x <= s.maxx; x++) {
    const i = y * w + x;
    if (!has(i)) continue;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || !has(i - 1) || !has(i + 1) || !has(i - w) || !has(i + w)) pts.push([x, y]);
  }
  return pts;
}

// ---------- markers ----------
function quadCorners(pts) {
  let cx = 0, cy = 0;
  for (const p of pts) { cx += p[0]; cy += p[1]; }
  cx /= pts.length; cy /= pts.length;
  const far = (from) => { let b = null, d = -1; for (const p of pts) { const e = (p[0] - from[0]) ** 2 + (p[1] - from[1]) ** 2; if (e > d) { d = e; b = p; } } return b; };
  const c1 = far([cx, cy]);
  const c3 = far(c1);
  const nx = -(c3[1] - c1[1]), ny = c3[0] - c1[0];
  let c2 = null, c4 = null, dmax = -Infinity, dmin = Infinity;
  for (const p of pts) {
    const d = (p[0] - c1[0]) * nx + (p[1] - c1[1]) * ny;
    if (d > dmax) { dmax = d; c2 = p; }
    if (d < dmin) { dmin = d; c4 = p; }
  }
  let q = [c1, c2, c3, c4];
  // clockwise in image coordinates (y down): positive shoelace
  let a = 0;
  for (let i = 0; i < 4; i++) { const p = q[i], r = q[(i + 1) % 4]; a += p[0] * r[1] - r[0] * p[1]; }
  if (a < 0) q = [c1, c4, c3, c2];
  return q.map(p => [p[0], p[1]]);
}

function refineCorners(q, pts, cxy) {
  // fit a line to boundary pixels along each side, push it out half a pixel, intersect
  const lines = [];
  for (let k = 0; k < 4; k++) {
    const a = q[k], b = q[(k + 1) % 4];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
    const sel = [];
    for (const p of pts) {
      const t = (p[0] - a[0]) * ux + (p[1] - a[1]) * uy;
      const d = Math.abs(-(p[0] - a[0]) * uy + (p[1] - a[1]) * ux);
      if (t > len * 0.15 && t < len * 0.85 && d < 2.5) sel.push(p);
    }
    if (sel.length < 4) return q;
    const l = fitLine(sel);
    // outward normal: away from centre
    let nx = -l.dy, ny = l.dx;
    if ((l.cx - cxy[0]) * nx + (l.cy - cxy[1]) * ny < 0) { nx = -nx; ny = -ny; }
    l.cx += nx * 0.5; l.cy += ny * 0.5;
    lines.push(l);
  }
  const out = [];
  for (let k = 0; k < 4; k++) {
    const p = intersect(lines[(k + 3) % 4], lines[k]);
    if (!p) return q;
    out.push(p);
  }
  return out;
}

function decodeMarker(dark, w, h, corners, layout) {
  const M = layout.marker.modules, nb = layout.marker.innerBits;
  const tries = [];
  for (let r = 0; r < 4; r++) {
    const q = [0, 1, 2, 3].map(k => corners[(k + r) % 4]);
    const H = fitHomography([[0, 0], [M, 0], [M, M], [0, M]], q);
    if (!H) continue;
    const cell = (row, col) => {
      let c = 0, n = 0;
      for (const oy of [-0.22, 0, 0.22]) for (const ox of [-0.22, 0, 0.22]) {
        const [x, y] = apply(H, col + 0.5 + ox, row + 0.5 + oy);
        const xi = Math.round(x), yi = Math.round(y);
        if (xi < 0 || yi < 0 || xi >= w || yi >= h) continue;
        n++; c += dark[yi * w + xi];
      }
      return n ? c / n : 0;
    };
    let bd = 0, bn = 0;
    for (let i = 0; i < M; i++) for (let j = 0; j < M; j++) {
      if (i === 0 || j === 0 || i === M - 1 || j === M - 1) { bn++; bd += cell(i, j) > 0.5 ? 1 : 0; }
    }
    if (bd / bn < CONFIG.markerBorderDarkFrac) return null;
    const bits = [];
    for (let i = 0; i < nb; i++) { let s = ''; for (let j = 0; j < nb; j++) s += cell(i + 1, j + 1) > 0.5 ? '1' : '0'; bits.push(s); }
    for (const [id, code] of Object.entries(layout.codes)) {
      let err = 0;
      for (let i = 0; i < nb; i++) for (let j = 0; j < nb; j++) if (code[i][j] !== bits[i][j]) err++;
      if (err <= CONFIG.markerMaxBitErrors) tries.push({ id: Number(id), err, corners: q });
    }
  }
  tries.sort((a, b) => a.err - b.err);
  return tries[0] || null;
}

function findMarkers(dark, lab, stats, w, h, layout) {
  const found = [];
  for (const s of stats) {
    if (!s.id || s.area < 60) continue;
    const bw = s.maxx - s.minx + 1, bh = s.maxy - s.miny + 1;
    if (bw < CONFIG.markerMinSidePx || bh < CONFIG.markerMinSidePx) continue;
    if (bw > w * 0.6 || bh > h * 0.6) continue;
    if (bw / bh > 3 || bh / bw > 3) continue;
    if (s.minx === 0 || s.miny === 0 || s.maxx === w - 1 || s.maxy === h - 1) continue;
    const pts = boundaryOf(lab, w, h, s.id, s);
    // outer boundary only: keep the points that are extreme along rays is costly; the
    // corner finder uses extremes anyway, and the side fit uses a 2.5 px band.
    const q0 = quadCorners(pts);
    const area = Math.abs(q0.reduce((a, p, i) => { const r = q0[(i + 1) % 4]; return a + p[0] * r[1] - r[0] * p[1]; }, 0)) / 2;
    if (area < bw * bh * 0.4) continue;
    const q = refineCorners(q0, pts, [s.sx / s.area, s.sy / s.area]);
    const m = decodeMarker(dark, w, h, q, layout);
    if (m) {
      m.label = s.id;
      m.center = [q.reduce((a, p) => a + p[0], 0) / 4, q.reduce((a, p) => a + p[1], 0) / 4];
      m.bbox = [Math.min(...q.map(p => p[0])), Math.min(...q.map(p => p[1])), Math.max(...q.map(p => p[0])), Math.max(...q.map(p => p[1]))];
      found.push(m);
    }
  }
  // keep one detection per id (the best)
  const byId = new Map();
  for (const m of found) if (!byId.has(m.id) || byId.get(m.id).err > m.err) byId.set(m.id, m);
  return [...byId.values()];
}

// ---------- sharpness ----------
function sharpness(gray, w, h, pts) {
  const R = CONFIG.sharpnessWindow;
  const bins = [[], [], [], []];
  const all = [];
  const stride = Math.max(1, Math.floor(pts.length / 6000));
  const at = (x, y) => {
    const x0 = Math.max(0, Math.min(w - 2, Math.floor(x))), y0 = Math.max(0, Math.min(h - 2, Math.floor(y)));
    const tx = Math.min(1, Math.max(0, x - x0)), ty = Math.min(1, Math.max(0, y - y0));
    const i = y0 * w + x0;
    return (gray[i] * (1 - tx) + gray[i + 1] * tx) * (1 - ty) + (gray[i + w] * (1 - tx) + gray[i + w + 1] * tx) * ty;
  };
  for (let k = 0; k < pts.length; k += stride) {
    const [x, y] = pts[k];
    if (x < R + 2 || y < R + 2 || x >= w - R - 2 || y >= h - R - 2) continue;
    let gmax = 0, gx = 0, gy = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const i = (y + dy) * w + x + dx;
      const ax = (gray[i + 1] - gray[i - 1]) / 2, ay = (gray[i + w] - gray[i - w]) / 2;
      const m = Math.hypot(ax, ay);
      if (m > gmax) { gmax = m; gx = ax; gy = ay; }
    }
    if (gmax < 1) continue;
    const ux = gx / gmax, uy = gy / gmax;
    let lo = 1e9, hi = -1e9;
    for (let t = -R; t <= R; t++) { const v = at(x + ux * t, y + uy * t); if (v < lo) lo = v; if (v > hi) hi = v; }
    const contrast = hi - lo;
    if (contrast < 25) continue;
    const r = gmax / contrast;
    const ang = (Math.atan2(gy, gx) + Math.PI) % Math.PI;
    bins[Math.floor(ang / (Math.PI / 4)) % 4].push(r);
    all.push(r);
  }
  const med = a => { if (!a.length) return null; const s = a.slice().sort((p, q) => p - q); return s[Math.floor(s.length / 2)]; };
  const binMed = bins.map(b => (b.length >= 25 ? med(b) : null));
  const valid = binMed.filter(v => v !== null);
  return { overall: med(all), min: valid.length ? Math.min(...valid) : med(all), bins: binMed, samples: all.length };
}

// ---------- scale ----------
function scaleFrom(markers, ref, correction) {
  const wanted = new Map(ref.markers.map(m => [m.id, m]));
  const use = markers.filter(m => wanted.has(m.id));
  if (use.length < ref.minMarkers) return { ok: false, used: use.map(m => m.id), reason: `found ${use.length} of the ${ref.minMarkers} reference markers needed` };
  const S = ref.markerSizeMm / 2;
  const src = [], dst = [];
  for (const m of use) {
    const r = wanted.get(m.id);
    const mm = [[r.cx - S, r.cy - S], [r.cx + S, r.cy - S], [r.cx + S, r.cy + S], [r.cx - S, r.cy + S]];
    for (let k = 0; k < 4; k++) { src.push([mm[k][0] * correction, mm[k][1] * correction]); dst.push(m.corners[k]); }
  }
  const H = fitHomography(src, dst);
  if (!H) return { ok: false, used: use.map(m => m.id), reason: 'reference geometry could not be solved' };
  let se = 0;
  for (let k = 0; k < src.length; k++) { const p = apply(H, src[k][0], src[k][1]); se += (p[0] - dst[k][0]) ** 2 + (p[1] - dst[k][1]) ** 2; }
  const rms = Math.sqrt(se / src.length);
  const scales = use.map(m => { const r = wanted.get(m.id); return localScale(H, r.cx * correction, r.cy * correction); });
  const tilt = Math.max(...scales) / Math.min(...scales);
  let span = 0;
  for (const a of dst) for (const b of dst) span = Math.max(span, Math.hypot(a[0] - b[0], a[1] - b[1]));
  return { ok: true, H, Hinv: inv3(H), rms, tilt, span, used: use.map(m => m.id).sort() };
}

// ---------- main ----------
export function analyze(img, view, layout, opts = {}) {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const quick = !!opts.quick;
  const issues = [];
  const metrics = { width: w, height: h };
  const gray = luma(data, n);

  let sum = 0, blown = 0;
  for (let i = 0; i < n; i++) { sum += gray[i]; if (gray[i] >= 252) blown++; }
  metrics.meanLuma = sum / n;
  metrics.blownFrac = blown / n;
  if (metrics.meanLuma < CONFIG.tooDarkMean) issues.push(issue('too_dark', 'retake'));
  if (metrics.blownFrac > CONFIG.tooBrightClippedFrac) issues.push(issue('too_bright', 'retake'));

  const norm = normalise(gray, w, h);
  // paper level = median; dark level = mean of clearly dark pixels
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i += 3) hist[Math.min(255, Math.round(Math.min(norm[i], 1.27) * 200))]++;
  let acc = 0, med = 200; const tot = Math.ceil(n / 3);
  for (let k = 0; k < 256; k++) { acc += hist[k]; if (acc >= tot / 2) { med = k; break; } }
  const paper = med / 200;
  let ds = 0, dc = 0;
  for (let i = 0; i < n; i += 3) if (norm[i] < paper * 0.55) { ds += norm[i]; dc++; }
  const darkLevel = dc > n / 3 * 0.0005 ? ds / dc : null;
  metrics.paperLevel = paper; metrics.darkLevel = darkLevel;
  if (darkLevel === null || paper - darkLevel < CONFIG.minPaperContrast) {
    issues.push(issue('no_frame', 'retake'));
    return finish({ issues, metrics, view, markers: [], scale: unscaled(view, 'no frame found'), quick });
  }
  const T = (paper + darkLevel) / 2;
  const dark = new Uint8Array(n);
  for (let i = 0; i < n; i++) dark[i] = norm[i] < T ? 1 : 0;

  const { lab, stats } = label(dark, w, h, true);
  const markers = findMarkers(dark, lab, stats, w, h, layout);
  const markerLabels = new Set(markers.map(m => m.label));
  const inMarker = (s) => markers.some(m => s.minx >= m.bbox[0] - 3 && s.maxx <= m.bbox[2] + 3 && s.miny >= m.bbox[1] - 3 && s.maxy <= m.bbox[3] + 3);

  const minArea = CONFIG.minComponentFrac * n;
  const cands = stats.filter(s => s.id && s.area >= minArea && !markerLabels.has(s.id) && !inMarker(s));
  if (!cands.length) {
    issues.push(issue('no_frame', 'retake'));
    return finish({ issues, metrics, view, markers, scale: unscaled(view, 'no frame found'), quick });
  }
  cands.sort((a, b) => b.area - a.area);
  const main = cands[0];
  const ex = Math.max(main.maxx - main.minx, main.maxy - main.miny) * 0.25;
  const parts = cands.filter(s => s === main || (s.minx >= main.minx - ex && s.maxx <= main.maxx + ex && s.miny >= main.miny - ex && s.maxy <= main.maxy + ex));
  const partIds = new Set(parts.map(s => s.id));
  const frame = new Uint8Array(n);
  let fminx = 1e9, fminy = 1e9, fmaxx = -1, fmaxy = -1, farea = 0;
  for (const s of parts) { fminx = Math.min(fminx, s.minx); fminy = Math.min(fminy, s.miny); fmaxx = Math.max(fmaxx, s.maxx); fmaxy = Math.max(fmaxy, s.maxy); farea += s.area; }
  for (let y = fminy; y <= fmaxy; y++) for (let x = fminx; x <= fmaxx; x++) { const i = y * w + x; if (partIds.has(lab[i])) frame[i] = 1; }
  metrics.frameBBox = [fminx, fminy, fmaxx, fmaxy];
  metrics.frameAreaFrac = farea / n;
  const longFrac = Math.max((fmaxx - fminx + 1) / w, (fmaxy - fminy + 1) / h);
  metrics.frameSpanFrac = longFrac;

  // clipping: frame pixels at the image border
  const bt = CONFIG.borderTouchPx;
  const sides = { top: 0, bottom: 0, left: 0, right: 0 };
  for (let x = 0; x < w; x++) for (let k = 0; k < bt; k++) { if (frame[k * w + x]) sides.top++; if (frame[(h - 1 - k) * w + x]) sides.bottom++; }
  for (let y = 0; y < h; y++) for (let k = 0; k < bt; k++) { if (frame[y * w + k]) sides.left++; if (frame[y * w + w - 1 - k]) sides.right++; }
  const clippedSides = Object.entries(sides).filter(([, v]) => v >= CONFIG.borderTouchMinPx).map(([k]) => k);
  metrics.clippedSides = clippedSides;
  if (clippedSides.length) issues.push(issue('clipped', 'retake', `(edge: ${clippedSides.join(', ')})`));
  else if (longFrac < CONFIG.minFrameLongSideFrac) issues.push(issue('too_small', 'retake'));

  // foreign object: non-paper region (dark or off-colour) that joins the frame to the border
  if (!clippedSides.length) {
    const pc = paperColour(data, norm, paper, n);
    const nonPaper = new Uint8Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      if (dark[i] && !markerLabels.has(lab[i])) { nonPaper[i] = 1; continue; }
      if (gray[i] < 60) continue;
      const r = data[j], g = data[j + 1], b = data[j + 2], s = r + g + b + 1e-6;
      const d = Math.hypot(r / s - pc[0], g / s - pc[1], b / s - pc[2]);
      if (d > 0.05) nonPaper[i] = 1;
    }
    const np = label(nonPaper, w, h, true);
    // which nonPaper components contain frame pixels?
    const touching = new Set();
    for (let y = fminy; y <= fmaxy; y++) for (let x = fminx; x <= fmaxx; x++) { const i = y * w + x; if (frame[i]) touching.add(np.lab[i]); }
    let obstr = false;
    for (const L of touching) {
      const s = np.stats[L];
      if (s.minx <= bt - 1 || s.miny <= bt - 1 || s.maxx >= w - bt || s.maxy >= h - bt) obstr = true;
    }
    metrics.obstructionFromEdge = obstr;
    if (obstr) issues.push(issue('obstruction', 'retake'));
  }

  // sharpness at frame edges
  const fb = boundaryOf(lab, w, h, -1, { minx: fminx, miny: fminy, maxx: fmaxx, maxy: fmaxy }, i => frame[i] === 1);
  const sh = sharpness(gray, w, h, fb);
  metrics.sharpness = sh.min; metrics.sharpnessOverall = sh.overall; metrics.sharpnessBins = sh.bins;
  if (sh.min !== null && sh.min < CONFIG.minEdgeSharpness) issues.push(issue('blurry', 'retake'));

  // scale
  const correction = opts.printCorrection || 1;
  let scale = unscaled(view, null);
  let sres = null;
  if (view.scale !== 'none') {
    const ref = view.scale === 'strip' ? layout.strip : layout.mat;
    sres = scaleFrom(markers, ref, correction);
    if (!sres.ok) {
      issues.push(issue('scale_missing', 'scale', view.scale === 'strip'
        ? `Rest the frame on the printed strip with at least ${ref.minMarkers} strip markers visible, or keep this view unscaled.`
        : `Keep at least ${ref.minMarkers} mat corner markers in view, or keep this view unscaled.`));
      scale = { status: 'unscaled', reason: 'Reference not usable: ' + sres.reason };
    } else if (sres.rms > CONFIG.maxReprojRmsPx || sres.tilt > CONFIG.maxCardTiltRatio) {
      issues.push(issue('scale_unreliable', 'scale', 'Hold the phone square to the printed reference, or keep this view unscaled.'));
      scale = { status: 'unscaled', reason: `Reference too oblique or inconsistent (fit ${sres.rms.toFixed(2)} px, tilt ratio ${sres.tilt.toFixed(2)})` };
      sres.ok = false;
    }
  }
  metrics.markerIds = markers.map(m => m.id).sort();

  const out = { issues, metrics, view, markers, scale, quick };
  if (quick) return finish(out);

  // lens openings (front)
  let holes = [];
  if (view.expectLenses) {
    const notFrame = new Uint8Array(n);
    for (let i = 0; i < n; i++) notFrame[i] = frame[i] ? 0 : 1;
    const hl = label(notFrame, w, h, false);
    holes = hl.stats.filter(s => s.id && s.area >= CONFIG.minLensFrac * n && s.minx > 0 && s.miny > 0 && s.maxx < w - 1 && s.maxy < h - 1)
      .sort((a, b) => b.area - a.area);
    if (holes.length >= 2 && holes[1].area >= holes[0].area * CONFIG.minSecondLensRatio) {
      holes = holes.slice(0, 2).sort((a, b) => a.sx / a.area - b.sx / b.area);
      holes.forEach(s => { s.pts = boundaryOf(hl.lab, w, h, s.id, s); });
    } else {
      issues.push(issue('lenses', 'retake'));
      holes = [];
    }
    metrics.lensCount = holes.length;
  }
  out.overlay = { holes: holes.map(s => [s.minx, s.miny, s.maxx, s.maxy]) };

  // measurements
  const extScale = { w, h, origW: opts.origWidth || w, origH: opts.origHeight || h };
  if (sres && sres.ok) {
    scale = buildScale(sres, view, opts, extScale, [(fminx + fmaxx) / 2, (fminy + fmaxy) / 2], correction);
    out.scale = scale;
    out.measurements = measureMm(view, fb, holes, sres, scale);
  } else {
    out.measurements = measurePx(view, fb, holes);
  }
  return finish(out);
}

function paperColour(data, norm, paper, n) {
  let r = 0, g = 0, b = 0, c = 0;
  for (let i = 0, j = 0; i < n; i += 7, j += 28) {
    if (Math.abs(norm[i] - paper) > 0.06) continue;
    const s = data[j] + data[j + 1] + data[j + 2] + 1e-6;
    r += data[j] / s; g += data[j + 1] / s; b += data[j + 2] / s; c++;
  }
  return c ? [r / c, g / c, b / c] : [1 / 3, 1 / 3, 1 / 3];
}

function unscaled(view, reason) {
  return { status: 'unscaled', reason: view.scale === 'none' ? view.unscaledReason : (reason || 'not evaluated') };
}

function buildScale(sres, view, opts, ext, framePx, correction) {
  const H = sres.H;
  const pc = apply(sres.Hinv, framePx[0], framePx[1]);
  const pxPerMm = localScale(H, pc[0], pc[1]);
  const toOrig = Math.max(ext.origW, ext.origH) / Math.max(ext.w, ext.h);
  const pxPerMmOrig = pxPerMm * toOrig;
  const fitRel = Math.max(2 * sres.rms / sres.span, 0.001);
  let planeRel = 0, distance = null, planeNote;
  const tanH = Math.tan((CONFIG.phoneHfovDeg[1] / 2) * Math.PI / 180);
  const tanL = Math.tan((CONFIG.phoneHfovDeg[0] / 2) * Math.PI / 180);
  const longOrig = Math.max(ext.origW, ext.origH);
  distance = [(longOrig / 2 / tanH) / pxPerMmOrig, (longOrig / 2 / tanL) / pxPerMmOrig];
  const offset = view.scale === 'strip' ? CONFIG.frontPlaneOffsetMm : 3;
  planeRel = offset / distance[0] / Math.sqrt(3);
  planeNote = view.scale === 'strip'
    ? `Assumes the frame front is within ${offset} mm of the strip face. Not verified from the image.`
    : `Assumes the temple lies flat on the mat (outline within ${offset} mm of the paper). The raised front near the hinge is out of plane.`;
  const printRel = opts.printVerified ? 0.003 : CONFIG.unverifiedPrintRel;
  const rel = Math.sqrt(fitRel ** 2 + planeRel ** 2 + printRel ** 2);
  return {
    status: 'scaled',
    method: view.scale,
    markersUsed: sres.used,
    pxPerMmAtFrame: +pxPerMm.toFixed(4),
    pxPerMmAtFrameOriginal: +pxPerMmOrig.toFixed(4),
    homographyMmToAnalysisPx: H.map(v => +v.toPrecision(10)),
    analysisToOriginalScale: +toOrig.toFixed(6),
    reprojectionRmsPx: +sres.rms.toFixed(3),
    tiltRatio: +sres.tilt.toFixed(3),
    estimatedCameraDistanceMm: distance.map(v => Math.round(v)),
    printCorrection: correction,
    printVerified: !!opts.printVerified,
    relativeSigma: { fit: +fitRel.toFixed(4), plane: +planeRel.toFixed(4), print: printRel, combined: +rel.toFixed(4) },
    planeAssumption: planeNote,
    _rel: rel, _mmPerPx: 1 / pxPerMm,
  };
}

function u95(L, scale) {
  const e = CONFIG.edgeLocPx * scale._mmPerPx;
  return 2 * Math.sqrt((L * scale._rel) ** 2 + 2 * e * e);
}

function mm(v, scale) { return { valueMm: +v.toFixed(2), u95Mm: +u95(v, scale).toFixed(2) }; }

function extents(pts, Hinv) {
  let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
  const mapped = pts.map(p => apply(Hinv, p[0], p[1]));
  for (const [x, y] of mapped) { if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y; }
  return { minx, maxx, miny, maxy, mapped };
}

function measureMm(view, fb, holes, sres, scale) {
  const px = scale._mmPerPx; // one pixel in mm at the frame
  const m = { units: 'mm', note: 'Estimates. u95Mm is an approximate 95% band from reference fit, plane assumption, print check and edge localisation.' };
  const fe = extents(fb, sres.Hinv);
  if (view.scale === 'strip') {
    m.overallWidth = mm(fe.maxx - fe.minx + px, scale);
    m.overallHeight = mm(fe.maxy - fe.miny + px, scale);
    if (holes.length === 2) {
      const [L, R] = holes.map(s => extents(s.pts, sres.Hinv));
      const lens = e => ({ boxWidthA: mm(e.maxx - e.minx + px, scale), boxHeightB: mm(e.maxy - e.miny + px, scale) });
      m.lensImageLeft = { ...lens(L), wearerSide: 'right' };
      m.lensImageRight = { ...lens(R), wearerSide: 'left' };
      m.bridgeDBL = mm(R.minx - L.maxx - px, scale);
      m.boxing = 'Boxing measured along the strip axis (horizontal = strip edge). Image left lens is the wearer right lens.';
    }
  } else {
    const f = feret(fe.mapped);
    m.overallLength = mm(f.length + px, scale);
    m.overallLengthDefinition = 'Longest straight-line extent of the silhouette on the mat (tip to front), not the length along the curve.';
  }
  return m;
}

function measurePx(view, fb, holes) {
  const m = { units: 'px', note: 'Unscaled view: pixel values only, for proportions and shape. Do not convert to mm.' };
  let minx = 1e9, maxx = -1, miny = 1e9, maxy = -1;
  for (const [x, y] of fb) { minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y); }
  m.silhouetteBoxPx = [maxx - minx + 1, maxy - miny + 1];
  if (holes.length === 2) m.lensBoxesPx = holes.map(s => [s.maxx - s.minx + 1, s.maxy - s.miny + 1]);
  return m;
}

function finish(out) {
  const blocking = out.issues.filter(i => i.severity === 'retake');
  const scaleIssues = out.issues.filter(i => i.severity === 'scale');
  out.ok = blocking.length === 0;
  out.needsScaleDecision = out.ok && scaleIssues.length > 0;
  if (out.scale) { delete out.scale._rel; delete out.scale._mmPerPx; }
  out.markers = (out.markers || []).map(m => ({ id: m.id, corners: m.corners.map(p => [+p[0].toFixed(2), +p[1].toFixed(2)]) }));
  return out;
}
