#!/usr/bin/env python3
"""Synthetic test images with known geometry for the frame capture prototype.

Every scene is drawn in a flat plane measured in mm (the strip face for fronts,
the mat for temples), then projected to a phone-like image with a homography,
lighting gradient, noise and JPEG compression. Ground truth is computed from the
same mm geometry that was drawn, never from the analyzer.

  python3 gen_fixtures.py dev      -> fixtures/dev
  python3 gen_fixtures.py holdout  -> fixtures/holdout   (run only after config freeze)
  python3 gen_fixtures.py y4m OUT  -> fake camera stream for the browser e2e test
"""
import json, math, os, random, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
LAYOUT = json.load(open(os.path.join(HERE, '..', 'src', 'layout.json')))
SS = 2  # supersampling

PAPER = (244, 243, 238)
INK = (18, 18, 20)


# ---------------------------------------------------------------- shapes (mm)
def superellipse(a, b, n, k=180):
    pts = []
    for i in range(k):
        t = 2 * math.pi * i / k
        c, s = math.cos(t), math.sin(t)
        x = a * math.copysign(abs(c) ** (2 / n), c)
        y = b * math.copysign(abs(s) ** (2 / n), s)
        pts.append((x, y))
    return pts


def lens_outline(kind, A, B):
    """Lens opening in lens-local coords, +x = temporal (outer) side, y down."""
    a, b = A / 2, B / 2
    if kind == 'round':
        pts = superellipse(a, b, 2.0)
    elif kind == 'rect':
        pts = superellipse(a, b, 5.0)
    elif kind == 'cateye':
        base = superellipse(a, b, 2.6)
        pts = []
        for x, y in base:
            if y < 0:
                y = y - 0.32 * B * ((x / a + 1) / 2) ** 3 * (-y / b)
            pts.append((x, y))
    elif kind == 'aviator':
        base = superellipse(a, b, 2.2)
        pts = []
        for x, y in base:
            if y > 0:
                y = y + 0.30 * B * ((1 - x / a) / 2) ** 2 * (y / b)
            pts.append((x, y))
    elif kind == 'hex':
        pts = []
        for i in range(6):
            t = math.pi / 6 + i * math.pi / 3
            pts.append((a * math.cos(t) / math.cos(math.pi / 6), b * math.sin(t)))
    else:
        raise ValueError(kind)
    # recentre the bbox at the origin so A x B is exactly the box
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    sx, sy = A / (max(xs) - min(xs)), B / (max(ys) - min(ys))
    cx, cy = (max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2
    return [((x - cx) * sx, (y - cy) * sy) for x, y in pts]


def bbox(pts):
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    return [min(xs), min(ys), max(xs), max(ys)]


def front_geometry(spec):
    """Returns drawing primitives and truth for a front view, in frame coords (mm)."""
    L, R = spec['left'], spec['right']   # image-left lens, image-right lens
    t = spec['rim']
    dbl = spec['dbl']
    prims = []  # (kind, pts, width)
    truth_boxes = []
    # image-left lens: temporal side is image-left => mirror lens-local x
    lx = -(dbl / 2 + L['A'] / 2)
    rx = dbl / 2 + R['A'] / 2
    lpts = [(lx - x, y) for x, y in lens_outline(L['kind'], L['A'], L['B'])]
    rpts = [(rx + x, y) for x, y in lens_outline(R['kind'], R['A'], R['B'])]
    for pts in (lpts, rpts):
        prims.append(('rim', pts, t))
        truth_boxes.append(bbox(pts))
    lb, rb = truth_boxes
    top = min(lb[1], rb[1])
    # bridge(s)
    by = top + 0.22 * min(L['B'], R['B'])
    bw = spec.get('bridgeWidth', 4.0)
    # bridge ends sit inside the rim band where the nasal edge of each opening crosses height by
    def nasal_x(pts, side):
        xs = []
        for (ax, ay), (bx2, by2) in zip(pts, pts[1:] + pts[:1]):
            if (ay - by) * (by2 - by) <= 0 and ay != by2:
                xs.append(ax + (bx2 - ax) * (by - ay) / (by2 - ay))
        return max(xs) if side > 0 else min(xs)
    x0, x1 = nasal_x(lpts, 1) + t * 0.5, nasal_x(rpts, -1) - t * 0.5
    arc = [(x0 + (x1 - x0) * i / 20, by - 3.5 * math.sin(math.pi * i / 20)) for i in range(21)]
    prims.append(('line', arc, bw))
    if spec.get('doubleBridge'):
        yb2 = top - t * 0.2
        arc2 = [(lb[0] + 12 + (rb[2] - 12 - lb[0] - 12) * i / 30, yb2 - 1.5 * math.sin(math.pi * i / 30)) for i in range(31)]
        prims.append(('line', arc2, 2.4))
    # endpieces
    ey = top + 0.18 * min(L['B'], R['B'])
    ew = spec.get('endpiece', 6.0)
    prims.append(('poly', [(lb[0] - t - ew, ey), (lb[0] + 2, ey), (lb[0] + 2, ey + 8), (lb[0] - t - ew, ey + 8)], 0))
    prims.append(('poly', [(rb[2] - 2, ey), (rb[2] + t + ew, ey), (rb[2] + t + ew, ey + 8), (rb[2] - 2, ey + 8)], 0))
    # overall bbox (analytic): rims are inner outline + band of t, lines extend by width/2
    boxes = []
    for kind, pts, wd in prims:
        b = bbox(pts)
        pad = wd if kind == 'rim' else (wd / 2 if kind == 'line' else 0)
        boxes.append([b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad])
    ov = [min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)]
    truth = {
        'overallWidth': ov[2] - ov[0], 'overallHeight': ov[3] - ov[1],
        'lensImageLeft': {'A': lb[2] - lb[0], 'B': lb[3] - lb[1]},
        'lensImageRight': {'A': rb[2] - rb[0], 'B': rb[3] - rb[1]},
        'bridgeDBL': rb[0] - lb[2],
    }
    return prims, truth, ov


def temple_geometry(spec):
    """Temple lying flat, hinge at origin pointing +x, y down. Includes edge-on front block."""
    Ls, Lt, ang = spec['straight'], spec['tip'], math.radians(spec['bendDeg'])
    w0, w1 = spec['w0'], spec['w1']
    # centreline
    cl = [(0.0, 0.0)]
    n1 = 40
    for i in range(1, n1 + 1):
        cl.append((Ls * i / n1, 0.0))
    n2 = 25
    for i in range(1, n2 + 1):
        a = ang * (i / n2) ** 1.4
        px, py = cl[-1]
        step = Lt / n2
        cl.append((px + step * math.cos(a), py + step * math.sin(a) * spec.get('dir', 1)))
    # widths
    total = len(cl) - 1
    left, right = [], []
    for i, (x, y) in enumerate(cl):
        if i == 0:
            dx, dy = cl[1][0] - x, cl[1][1] - y
        else:
            dx, dy = x - cl[i - 1][0], y - cl[i - 1][1]
        d = math.hypot(dx, dy)
        nx, ny = -dy / d, dx / d
        f = i / total
        wd = w0 + (w1 - w0) * f
        if f > 0.92:
            wd *= 1.25  # tip bulb
        left.append((x + nx * wd / 2, y + ny * wd / 2))
        right.append((x - nx * wd / 2, y - ny * wd / 2))
    temple = left + right[::-1]
    # rounded tip cap
    tx, ty = cl[-1]
    cap = [(tx + 2.5 * math.cos(t), ty + 2.5 * math.sin(t)) for t in np.linspace(0, 2 * math.pi, 24)]
    # edge-on front at the hinge: depth along -x, spans perpendicular
    fd, fh = spec['frontDepth'], spec['frontSpan']
    front = [(-fd, -fh * 0.3), (2, -fh * 0.3), (2, fh * 0.7), (-fd, fh * 0.7)]
    hinge = [(0, -w0 * 0.8), (10, -w0 * 0.8), (10, w0 * 0.8), (0, w0 * 0.8)]
    polys = [temple, cap, front, hinge]
    allp = [p for poly in polys for p in poly]
    return polys, allp


def feret(pts):
    best = 0
    P = np.array(pts)
    for i in range(len(P)):
        d = np.max(np.hypot(P[:, 0] - P[i, 0], P[:, 1] - P[i, 1]))
        best = max(best, d)
    return float(best)


# ------------------------------------------------------------- rendering
def homography(s, theta, tilt, plane_c, img_c):
    c, si = math.cos(theta), math.sin(theta)
    T1 = np.array([[1, 0, -plane_c[0]], [0, 1, -plane_c[1]], [0, 0, 1]], float)
    RS = np.array([[s * c, -s * si, 0], [s * si, s * c, 0], [0, 0, 1]], float)
    P = np.array([[1, 0, 0], [0, 1, 0], [tilt[0], tilt[1], 1]], float)
    T2 = np.array([[1, 0, img_c[0]], [0, 1, img_c[1]], [0, 0, 1]], float)
    # perspective about the image centre
    return T2 @ P @ RS @ T1


def render(size, H, draw_fn, plane_box, rng, light=(0.86, 1.0), noise=2.5, frame_rgb=None):
    W, Hh = size
    cs = 0  # canvas px per mm
    # sample density: enough to cover the largest local scale
    corners = [(0, 0), (W, 0), (W, Hh), (0, Hh)]
    Hi = np.linalg.inv(H)
    s_est = math.sqrt(abs(np.linalg.det(H[:2, :2])))
    cs = max(4.0, s_est * SS * 1.4)
    x0, y0, x1, y1 = plane_box
    cw, ch = int((x1 - x0) * cs), int((y1 - y0) * cs)
    canvas = Image.new('RGB', (cw, ch), PAPER)
    d = ImageDraw.Draw(canvas)
    to_c = lambda p: ((p[0] - x0) * cs, (p[1] - y0) * cs)
    draw_fn(d, to_c, cs)
    K = np.array([[cs, 0, -x0 * cs], [0, cs, -y0 * cs], [0, 0, 1]], float)
    M = K @ Hi @ np.diag([1 / SS, 1 / SS, 1])
    M = M / M[2, 2]
    coeffs = tuple(M.flatten()[:8])
    big = canvas.transform((W * SS, Hh * SS), Image.PERSPECTIVE, coeffs, Image.BILINEAR, fillcolor=PAPER)
    img = big.resize((W, Hh), Image.LANCZOS)
    a = np.asarray(img).astype(np.float32)
    # lighting: linear gradient + vignette
    yy, xx = np.mgrid[0:Hh, 0:W].astype(np.float32)
    ang = rng.uniform(0, 2 * math.pi)
    g = (xx / W - 0.5) * math.cos(ang) + (yy / Hh - 0.5) * math.sin(ang)
    lo, hi = light
    lum = lo + (hi - lo) * (g - g.min()) / (g.max() - g.min() + 1e-9)
    r2 = ((xx / W - 0.5) ** 2 + (yy / Hh - 0.5) ** 2)
    lum *= 1 - 0.12 * r2
    a = a * lum[..., None]
    a += rng.normal(0, noise, a.shape)
    return np.clip(a, 0, 255)


def draw_marker(d, to_c, cs, mid, cx, cy, size):
    m = LAYOUT['marker']['modules']
    code = LAYOUT['codes'][str(mid)]
    mod = size / m
    for r in range(m):
        for c in range(m):
            black = r in (0, m - 1) or c in (0, m - 1) or code[r - 1][c - 1] == '1'
            if black:
                xa, ya = cx - size / 2 + c * mod, cy - size / 2 + r * mod
                p0, p1 = to_c((xa, ya)), to_c((xa + mod, ya + mod))
                d.rectangle([p0[0], p0[1], p1[0] - 1, p1[1] - 1], fill=INK)


def draw_poly(d, to_c, pts, fill):
    d.polygon([to_c(p) for p in pts], fill=fill)


def draw_front(d, to_c, cs, prims, offset, rgb, strip=True, strip_markers=(1, 2, 3)):
    ox, oy = offset
    if strip:
        st = LAYOUT['strip']
        fw, fh = st['faceWidthMm'], st['faceHeightMm']
        d.rectangle([*to_c((-fw / 2, -fh / 2)), *to_c((fw / 2, fh / 2))], fill=(250, 250, 248), outline=(214, 214, 210), width=max(1, int(cs * 0.25)))
        for m in st['markers']:
            if m['id'] in strip_markers:
                draw_marker(d, to_c, cs, m['id'], m['cx'], m['cy'], st['markerSizeMm'])
    sh = lambda pts: [(x + ox, y + oy) for x, y in pts]
    for kind, pts, wd in prims:
        if kind == 'rim':
            P = sh(pts)
            cpts = [to_c(p) for p in P]
            d.polygon(cpts, fill=rgb)
            # band of width wd around the opening = union of discs along a dense outline
            r = wd * cs
            for (ax, ay), (bx, by) in zip(cpts, cpts[1:] + cpts[:1]):
                k = max(1, int(math.hypot(bx - ax, by - ay) / (r * 0.3)))
                for j in range(k):
                    x, y = ax + (bx - ax) * j / k, ay + (by - ay) * j / k
                    d.ellipse([x - r, y - r, x + r, y + r], fill=rgb)
    for kind, pts, wd in prims:
        if kind == 'line':
            d.line([to_c(p) for p in sh(pts)], fill=rgb, width=int(round(wd * cs)), joint='curve')
        elif kind == 'poly':
            draw_poly(d, to_c, sh(pts), rgb)
    for kind, pts, wd in prims:  # punch lens openings last (clear lenses show background)
        if kind == 'rim':
            d.polygon([to_c(p) for p in sh(pts)], fill=PAPER)
    return


def place_front(prims, truth, ov):
    st = LAYOUT['strip']
    # frame rests on the strip: bottom of frame 1 mm above strip top edge
    fh = st['faceHeightMm']
    oy = -fh / 2 - 1.0 - ov[3]
    return oy


def to_img(arr, path, quality=88):
    Image.fromarray(arr.astype(np.uint8)).save(path, quality=quality)


def transform_pts(H, pts):
    out = []
    for x, y in pts:
        v = H @ np.array([x, y, 1.0])
        out.append((v[0] / v[2], v[1] / v[2]))
    return out


# --------------------------------------------------------------- fixture specs
FRAME_DARK = (28, 26, 25)
FRAME_TORT = (74, 44, 28)
FRAME_NAVY = (30, 36, 70)


def front_spec(name, kindL, kindR, A, B, dbl, rim, **kw):
    s = dict(left=dict(kind=kindL, A=A, B=B), right=dict(kind=kindR, A=kw.pop('A2', A), B=kw.pop('B2', B)), dbl=dbl, rim=rim)
    s.update(kw)
    return name, s


def make_front(name, spec, out_dir, rng, size=(2000, 1500), rgb=FRAME_DARK, s=None, theta=None, tilt=None,
               shift=(0, 0), defect=None, strip_markers=(1, 2, 3), strip=True, quality=88, expect=None):
    prims, truth, ov = front_geometry(spec)
    ox = rng.uniform(-8, 8)
    oy = place_front(prims, truth, ov)
    W, Hh = size
    fw = ov[2] - ov[0]
    if s is None:
        s = W * rng.uniform(0.62, 0.72) / max(fw, LAYOUT['strip']['faceWidthMm'])
    theta = math.radians(rng.uniform(-6, 6)) if theta is None else math.radians(theta)
    tilt = (rng.uniform(-4e-5, 4e-5), rng.uniform(-4e-5, 4e-5)) if tilt is None else tilt
    plane_c = (ox * 0.5, (oy + ov[1] + LAYOUT['strip']['faceHeightMm'] / 2) / 2)
    img_c = (W / 2 + shift[0], Hh / 2 + shift[1])
    H = homography(s, theta, tilt, plane_c, img_c)
    box = (-150, -160, 150, 120)

    def fn(d, to_c, cs):
        draw_front(d, to_c, cs, prims, (ox, oy), rgb, strip=strip, strip_markers=strip_markers)
        if defect == 'coin':
            # dark disc lying over the lower rim of the image-left lens, fully inside the image
            lb = bbox([(x + ox, y + oy) for x, y in prims[0][1]])
            cx, cy, r = lb[0] + (lb[2] - lb[0]) * 0.55, lb[3] - 2, 9
            d.ellipse([*to_c((cx - r, cy - r)), *to_c((cx + r, cy + r))], fill=(40, 38, 36))
    arr = render(size, H, fn, box, rng, frame_rgb=rgb)
    arr = apply_defect(arr, defect, H, rng, prims, (ox, oy))
    path = os.path.join(out_dir, name + '.jpg')
    to_img(arr, path, quality)
    return {'file': name + '.jpg', 'view': 'front', 'truth': {k: v for k, v in truth.items()}, 'spec': spec, 'defect': defect, **(expect or {})}


def make_temple(name, spec, side, out_dir, rng, size=(1500, 2000), defect=None, mat_markers=(4, 5, 6, 7), rgb=FRAME_DARK,
                tilt=None, expect=None, s=None, shift=(0, 0)):
    polys, allp = temple_geometry(spec)
    true_len = feret(allp)
    mat = LAYOUT['mat']
    # place the temple along the mat's long axis, slightly rotated, centred
    rot = math.radians(90 + rng.uniform(-8, 8))
    bx = bbox(allp)
    cx0, cy0 = (bx[0] + bx[2]) / 2, (bx[1] + bx[3]) / 2
    c, si = math.cos(rot), math.sin(rot)
    mx, my = mat['widthMm'] / 2 + rng.uniform(-6, 6), mat['heightMm'] / 2 + rng.uniform(-6, 6)
    place = lambda p: (mx + (p[0] - cx0) * c - (p[1] - cy0) * si, my + (p[0] - cx0) * si + (p[1] - cy0) * c)
    W, Hh = size
    if s is None:
        s = W * rng.uniform(0.86, 0.92) / (mat['widthMm'] + 8)
    theta = math.radians(rng.uniform(-4, 4))
    tilt = (rng.uniform(-5e-5, 5e-5), rng.uniform(-5e-5, 5e-5)) if tilt is None else tilt
    H = homography(s, theta, tilt, (mat['widthMm'] / 2, mat['heightMm'] / 2), (W / 2 + shift[0], Hh / 2 + shift[1]))
    box = (-40, -40, mat['widthMm'] + 40, mat['heightMm'] + 40)

    def fn(d, to_c, cs):
        for m in mat['markers']:
            if m['id'] in mat_markers:
                draw_marker(d, to_c, cs, m['id'], m['cx'], m['cy'], mat['markerSizeMm'])
        for poly in polys:
            draw_poly(d, to_c, [place(p) for p in poly], rgb)
    arr = render(size, H, fn, box, rng)
    arr = apply_defect(arr, defect, H, rng, None, None)
    path = os.path.join(out_dir, name + '.jpg')
    to_img(arr, path)
    return {'file': name + '.jpg', 'view': side + 'Temple', 'truth': {'overallLength': true_len}, 'spec': spec, 'defect': defect, **(expect or {})}


def make_top(name, out_dir, rng, width=140, temple=145, defect=None, expect=None, size=(1500, 2000)):
    W, Hh = size

    def fn(d, to_c, cs):
        # front seen from above: shallow arc band; temples running down
        arc = [(-width / 2 + width * i / 40, 8 * (1 - (2 * i / 40 - 1) ** 2) * -1) for i in range(41)]
        d.line([to_c(p) for p in arc], fill=FRAME_DARK, width=int(5 * cs), joint='curve')
        for sx in (-1, 1):
            x = sx * (width / 2 - 2)
            d.polygon([to_c(p) for p in [(x - 2.5, 2), (x + 2.5, 2), (x + 2.5 + sx * 4, temple), (x - 2.5 + sx * 4, temple)]], fill=FRAME_DARK)
    s = Hh * 0.75 / (temple + 20)
    H = homography(s, math.radians(rng.uniform(-5, 5)), (0, 0), (0, temple / 2), (W / 2, Hh / 2))
    arr = render(size, H, fn, (-120, -40, 120, temple + 40), rng)
    arr = apply_defect(arr, defect, H, rng, None, None)
    to_img(arr, os.path.join(out_dir, name + '.jpg'))
    return {'file': name + '.jpg', 'view': 'top', 'truth': None, 'defect': defect, **(expect or {})}


def make_angled(name, spec, out_dir, rng, defect=None, expect=None, size=(2000, 1500)):
    prims, truth, ov = front_geometry(spec)
    W, Hh = size

    def fn(d, to_c, cs):
        draw_front(d, to_c, cs, prims, (0, 0), FRAME_DARK, strip=False)
        # left temple receding (in this fake plane it is just a tapered bar)
        x = ov[0] + 2
        d.polygon([to_c(p) for p in [(x, ov[1] + 10), (x - 60, ov[1] + 14), (x - 60, ov[1] + 17), (x, ov[1] + 17)]], fill=FRAME_DARK)
    s = W * 0.55 / (ov[2] - ov[0] + 60)
    H = homography(s, math.radians(rng.uniform(-3, 3)), (-2.2e-4, 0), (-30, (ov[1] + ov[3]) / 2), (W / 2, Hh / 2))
    arr = render(size, H, fn, (-160, -80, 120, 80), rng)
    arr = apply_defect(arr, defect, H, rng, None, None)
    to_img(arr, os.path.join(out_dir, name + '.jpg'))
    return {'file': name + '.jpg', 'view': 'angled', 'truth': None, 'defect': defect, **(expect or {})}


def apply_defect(arr, defect, H, rng, prims, off):
    if not defect or defect == 'coin':
        return arr
    img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    W, Hh = img.size
    if defect == 'blur':
        img = img.filter(ImageFilter.GaussianBlur(3.5))
    elif defect == 'mildblur':
        img = img.filter(ImageFilter.GaussianBlur(1.0))
    elif defect == 'motion':
        a = np.asarray(img).astype(np.float32)
        L = 15
        k = np.ones(L) / L
        a = np.apply_along_axis(lambda m: np.convolve(m, k, mode='same'), 1, a)
        img = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))
    elif defect == 'dark':
        a = np.asarray(img).astype(np.float32) * 0.17
        img = Image.fromarray(np.clip(a + rng.normal(0, 2, a.shape), 0, 255).astype(np.uint8))
    elif defect in ('finger', 'hand'):
        d = ImageDraw.Draw(img)
        skin = (222, 172, 140)
        if defect == 'finger':
            # finger enters from the top edge and rests on the top rim
            fx = W * rng.uniform(0.35, 0.45)
            bb = frame_bbox_px(H, prims, off)
            tipy = bb[1] + (bb[3] - bb[1]) * 0.22
            wid = W * 0.045
            d.polygon([(fx - wid, -5), (fx + wid, -5), (fx + wid, tipy - wid), (fx - wid, tipy - wid)], fill=skin)
            d.ellipse([fx - wid, tipy - 2 * wid, fx + wid, tipy], fill=skin)
        else:
            # hand from the right side pinching the temple middle
            cy = Hh * rng.uniform(0.45, 0.55)
            d.polygon([(W + 5, cy - Hh * 0.08), (W * 0.52, cy - Hh * 0.03), (W * 0.47, cy + Hh * 0.01), (W * 0.52, cy + Hh * 0.05), (W + 5, cy + Hh * 0.1)], fill=skin)
        img = img.filter(ImageFilter.GaussianBlur(0.6))
    else:
        raise ValueError(defect)
    return np.asarray(img).astype(np.float32)


def frame_bbox_px(H, prims, off):
    pts = []
    for kind, p, wd in prims:
        pts += [(x + off[0], y + off[1]) for x, y in p]
    q = transform_pts(H, pts)
    return bbox(q)


# ------------------------------------------------------------------ suites
def dev_suite(out):
    rng = np.random.default_rng(7)
    R = []
    G = {'expect': 'accept', 'category': 'good'}
    # good fronts: round / rect / cat-eye, sizes, colours, asymmetric
    n, s = front_spec('front_round_m', 'round', 'round', 48, 46, 20, 4.0); R.append(make_front(n, s, out, rng, expect=G))
    n, s = front_spec('front_round_thin_s', 'round', 'round', 44, 42, 21, 1.6, bridgeWidth=2.0, endpiece=4); R.append(make_front(n, s, out, rng, rgb=(60, 58, 55), expect=G))
    n, s = front_spec('front_rect_l', 'rect', 'rect', 56, 40, 17, 5.0); R.append(make_front(n, s, out, rng, rgb=FRAME_TORT, expect=G))
    n, s = front_spec('front_rect_s', 'rect', 'rect', 46, 30, 19, 3.0); R.append(make_front(n, s, out, rng, size=(1600, 1200), expect=G))
    n, s = front_spec('front_cateye_m', 'cateye', 'cateye', 52, 40, 18, 4.5); R.append(make_front(n, s, out, rng, rgb=FRAME_NAVY, expect=G))
    n, s = front_spec('front_cateye_l', 'cateye', 'cateye', 57, 44, 16, 5.5); R.append(make_front(n, s, out, rng, expect=G))
    n, s = front_spec('front_asym', 'round', 'rect', 48, 44, 19, 4.0, A2=53, B2=37); R.append(make_front(n, s, out, rng, expect=G))
    n, s = front_spec('front_rect_tilted', 'rect', 'rect', 52, 38, 18, 4.0); R.append(make_front(n, s, out, rng, theta=11, tilt=(1.2e-4, -8e-5), expect=G))
    n, s = front_spec('front_round_mildblur', 'round', 'round', 50, 47, 20, 4.0); R.append(make_front(n, s, out, rng, defect='mildblur', expect=G))
    # defects that must trigger a retake
    def D(codes): return {'expect': 'retake', 'expectCodes': codes, 'category': 'defect'}
    n, s = front_spec('front_cateye_blur', 'cateye', 'cateye', 52, 40, 18, 4.5); R.append(make_front(n, s, out, rng, defect='blur', expect=D(['blurry'])))
    n, s = front_spec('front_rect_motion', 'rect', 'rect', 52, 38, 18, 4.0); R.append(make_front(n, s, out, rng, defect='motion', expect=D(['blurry'])))
    n, s = front_spec('front_round_clipped', 'round', 'round', 50, 46, 20, 4.0); R.append(make_front(n, s, out, rng, shift=(560, 0), expect=D(['clipped'])))
    n, s = front_spec('front_rect_finger', 'rect', 'rect', 52, 38, 18, 4.0); R.append(make_front(n, s, out, rng, defect='finger', expect=D(['obstruction'])))
    n, s = front_spec('front_round_dark', 'round', 'round', 48, 46, 20, 4.0); R.append(make_front(n, s, out, rng, defect='dark', expect=D(['too_dark'])))
    n, s = front_spec('front_rect_far', 'rect', 'rect', 50, 36, 18, 4.0); R.append(make_front(n, s, out, rng, s=4.0, strip=True, expect=D(['too_small'])))
    # scale problems: view itself fine, scale must not be invented
    SC = {'expect': 'scale_decision', 'expectCodes': ['scale_missing'], 'category': 'scale'}
    n, s = front_spec('front_cateye_nostrip', 'cateye', 'cateye', 52, 40, 18, 4.5); R.append(make_front(n, s, out, rng, strip=False, expect=SC))
    n, s = front_spec('front_round_onemarker', 'round', 'round', 48, 46, 20, 4.0); R.append(make_front(n, s, out, rng, strip_markers=(2,), expect=SC))
    n, s = front_spec('front_rect_oblique', 'rect', 'rect', 52, 38, 18, 4.0); R.append(make_front(n, s, out, rng, tilt=(8e-4, 0), theta=0, expect={'expect': 'scale_decision', 'expectCodes': ['scale_unreliable'], 'category': 'scale'}))
    # known limitation: dark object lying fully inside the image, over the rim
    n, s = front_spec('front_round_coin', 'round', 'round', 48, 46, 20, 4.0); R.append(make_front(n, s, out, rng, defect='coin', expect={'expect': 'undetectable', 'category': 'known_limitation', 'note': 'dark object merged with the rim, fully inside the picture'}))

    # temples: asymmetric pair (different lengths), plus defects
    tl = dict(straight=100, tip=40, bendDeg=38, w0=6.5, w1=3.6, frontDepth=14, frontSpan=42)
    tr = dict(straight=104, tip=42, bendDeg=34, w0=6.5, w1=3.6, frontDepth=14, frontSpan=42, dir=-1)
    R.append(make_temple('temple_left_ok', tl, 'left', out, rng, expect=G))
    R.append(make_temple('temple_right_ok', tr, 'right', out, rng, expect=G))
    tt = dict(straight=92, tip=36, bendDeg=45, w0=9, w1=5, frontDepth=18, frontSpan=48)
    R.append(make_temple('temple_left_thick_tort', tt, 'left', out, rng, rgb=FRAME_TORT, expect=G))
    R.append(make_temple('temple_left_blur', tl, 'left', out, rng, defect='blur', expect=D(['blurry'])))
    R.append(make_temple('temple_right_hand', tr, 'right', out, rng, defect='hand', expect=D(['obstruction'])))
    R.append(make_temple('temple_right_clipped', tr, 'right', out, rng, shift=(0, 620), expect=D(['clipped'])))
    R.append(make_temple('temple_left_twomarkers', tl, 'left', out, rng, mat_markers=(4, 5), expect=SC))
    # top and angled: always unscaled
    UG = {'expect': 'accept', 'category': 'good', 'unscaled': True}
    R.append(make_top('top_ok', out, rng, expect=UG))
    R.append(make_top('top_motion', out, rng, defect='motion', expect=D(['blurry'])))
    n, s = front_spec('x', 'rect', 'rect', 52, 38, 18, 4.0)
    R.append(make_angled('angled_ok', s, out, rng, expect=UG))
    R.append(make_angled('angled_blur', s, out, rng, defect='blur', expect=D(['blurry'])))
    return R


def holdout_suite(out):
    rng = np.random.default_rng(99)
    R = []
    G = {'expect': 'accept', 'category': 'good'}
    def D(codes): return {'expect': 'retake', 'expectCodes': codes, 'category': 'defect'}
    n, s = front_spec('holdout_aviator', 'aviator', 'aviator', 58, 50, 15, 2.2, doubleBridge=True, bridgeWidth=2.4)
    R.append(make_front(n, s, out, rng, rgb=(70, 62, 40), expect=G))
    n, s = front_spec('holdout_hex_asym', 'hex', 'hex', 50, 42, 19, 3.0, A2=47, B2=44)
    R.append(make_front(n, s, out, rng, expect=G))
    n, s = front_spec('holdout_aviator_clipped', 'aviator', 'aviator', 58, 50, 15, 2.2, doubleBridge=True, bridgeWidth=2.4)
    R.append(make_front(n, s, out, rng, shift=(-600, 0), expect=D(['clipped'])))
    n, s = front_spec('holdout_hex_blur', 'hex', 'hex', 50, 42, 19, 3.0)
    R.append(make_front(n, s, out, rng, defect='blur', expect=D(['blurry'])))
    th = dict(straight=110, tip=35, bendDeg=30, w0=3.0, w1=2.2, frontDepth=10, frontSpan=50)
    R.append(make_temple('holdout_temple_thin', th, 'left', out, rng, rgb=(70, 62, 40), expect=G))
    return R


def y4m(path, size=(1280, 720), strip=True):
    """Fake camera stream: a few moving frames, then a steady front view."""
    rng = np.random.default_rng(3)
    n, s = front_spec('cam', 'round', 'round', 48, 46, 20, 4.0)
    tmp = os.path.dirname(path)
    name = 'cam_front' if strip else 'cam_front_nostrip'
    meta = make_front(name, s, tmp, rng, size=size, s=size[0] * 0.66 / 180, theta=2, tilt=(0, 0), strip=strip)
    base = Image.open(os.path.join(tmp, name + '.jpg')).convert('RGB')
    W, Hh = size
    frames = []
    for k in range(5):
        frames.append(base.transform(size, Image.AFFINE, (1, 0, 30 - 12 * k, 0, 1, 10 - 4 * k), fillcolor=PAPER))
    frames += [base] * 16
    with open(path, 'wb') as f:
        f.write(f'YUV4MPEG2 W{W} H{Hh} F5:1 Ip A1:1 C420jpeg\n'.encode())
        for fr in frames:
            a = np.asarray(fr).astype(np.float32)
            Y = 0.299 * a[..., 0] + 0.587 * a[..., 1] + 0.114 * a[..., 2]
            U = -0.1687 * a[..., 0] - 0.3313 * a[..., 1] + 0.5 * a[..., 2] + 128
            V = 0.5 * a[..., 0] - 0.4187 * a[..., 1] - 0.0813 * a[..., 2] + 128
            U = U.reshape(Hh // 2, 2, W // 2, 2).mean(axis=(1, 3))
            V = V.reshape(Hh // 2, 2, W // 2, 2).mean(axis=(1, 3))
            f.write(b'FRAME\n')
            for P in (Y, U, V):
                f.write(np.clip(P, 0, 255).astype(np.uint8).tobytes())
    json.dump(meta, open(path + '.json', 'w'), indent=1)


if __name__ == '__main__':
    mode = sys.argv[1]
    if mode == 'y4m':
        y4m(sys.argv[2], strip=not (len(sys.argv) > 3 and sys.argv[3] == 'nostrip'))
        sys.exit()
    out = os.path.join(HERE, 'fixtures', mode)
    os.makedirs(out, exist_ok=True)
    R = dev_suite(out) if mode == 'dev' else holdout_suite(out)
    json.dump(R, open(os.path.join(out, 'truth.json'), 'w'), indent=1)
    print(f'{len(R)} fixtures -> {out}')
