// Small linear algebra helpers: homography fit, inversion, mapping, hulls.

function solve(A, b) {
  // Gaussian elimination with partial pivoting. A: n x n (array of arrays), b: n
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

function normaliser(pts) {
  let mx = 0, my = 0;
  for (const p of pts) { mx += p[0]; my += p[1]; }
  mx /= pts.length; my /= pts.length;
  let d = 0;
  for (const p of pts) d += Math.hypot(p[0] - mx, p[1] - my);
  d /= pts.length;
  const s = d > 0 ? Math.SQRT2 / d : 1;
  return [s, 0, -s * mx, 0, s, -s * my, 0, 0, 1];
}

export function mul3(a, b) {
  const r = new Array(9).fill(0);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++)
      for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return r;
}

export function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-15) return null;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
          B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
          C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

export function apply(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

// Least squares homography mapping src -> dst (>= 4 points).
export function fitHomography(src, dst) {
  if (src.length < 4) return null;
  const Ts = normaliser(src), Td = normaliser(dst);
  const s = src.map(p => apply(Ts, p[0], p[1]));
  const d = dst.map(p => apply(Td, p[0], p[1]));
  const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0));
  const Atb = new Array(8).fill(0);
  const addRow = (row, v) => {
    for (let i = 0; i < 8; i++) {
      Atb[i] += row[i] * v;
      for (let j = 0; j < 8; j++) AtA[i][j] += row[i] * row[j];
    }
  };
  for (let k = 0; k < s.length; k++) {
    const [x, y] = s[k], [u, v] = d[k];
    addRow([x, y, 1, 0, 0, 0, -u * x, -u * y], u);
    addRow([0, 0, 0, x, y, 1, -v * x, -v * y], v);
  }
  const h = solve(AtA, Atb);
  if (!h) return null;
  const Hn = [...h, 1];
  const TdInv = inv3(Td);
  const H = mul3(mul3(TdInv, Hn), Ts);
  const k = H[8];
  return H.map(v => v / k);
}

// Local pixels-per-unit of H (src units -> px) at src point (x, y): sqrt of |det J|.
export function localScale(H, x, y) {
  const e = 0.5;
  const p0 = apply(H, x, y), px = apply(H, x + e, y), py = apply(H, x, y + e);
  const jx = [(px[0] - p0[0]) / e, (px[1] - p0[1]) / e];
  const jy = [(py[0] - p0[0]) / e, (py[1] - p0[1]) / e];
  return Math.sqrt(Math.abs(jx[0] * jy[1] - jx[1] * jy[0]));
}

export function convexHull(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}

export function feret(points) {
  const hull = convexHull(points);
  let best = 0, pair = null;
  for (let i = 0; i < hull.length; i++)
    for (let j = i + 1; j < hull.length; j++) {
      const d = Math.hypot(hull[i][0] - hull[j][0], hull[i][1] - hull[j][1]);
      if (d > best) { best = d; pair = [hull[i], hull[j]]; }
    }
  return { length: best, pair };
}

// total least squares line through points: returns {cx, cy, dx, dy} (unit direction)
export function fitLine(pts) {
  let mx = 0, my = 0;
  for (const p of pts) { mx += p[0]; my += p[1]; }
  mx /= pts.length; my /= pts.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of pts) {
    const dx = p[0] - mx, dy = p[1] - my;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { cx: mx, cy: my, dx: Math.cos(theta), dy: Math.sin(theta) };
}

export function intersect(l1, l2) {
  const det = l1.dx * (-l2.dy) - l1.dy * (-l2.dx);
  if (Math.abs(det) < 1e-9) return null;
  const rx = l2.cx - l1.cx, ry = l2.cy - l1.cy;
  const t = (rx * (-l2.dy) - ry * (-l2.dx)) / det;
  return [l1.cx + t * l1.dx, l1.cy + t * l1.dy];
}
