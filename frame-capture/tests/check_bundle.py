"""Validates exported bundles from the e2e run."""
import hashlib, json, sys, zipfile
z1, z2, camtruth = sys.argv[1:4]
truth = json.load(open(camtruth))['truth']

def load(p):
    z = zipfile.ZipFile(p)
    assert z.testzip() is None, 'zip CRC check failed'
    names = z.namelist()
    root = names[0].split('/')[0]
    assert all(n.startswith(root + '/') for n in names), 'everything under one scan ID folder'
    m = json.loads(z.read(root + '/manifest.json'))
    assert m['scanId'] == root
    return z, root, m, names

z, root, m, names = load(z1)
print('bundle 1:', root, sorted(n.split('/', 1)[1] for n in names))
V = m['views']
assert V['front']['status'] == 'accepted' and V['front']['scale']['status'] == 'scaled' and V['front']['captureMode'] == 'auto'
assert V['leftTemple']['scale']['status'] == 'scaled'
assert V['rightTemple']['status'] == 'missing' and not any('rightTemple' in n for n in names), 'right temple missing, no file, not mirrored'
assert V['top']['scale']['status'] == 'unscaled' and V['angled']['scale']['status'] == 'unscaled'
assert 'reason' in V['top']['scale']
fm = V['front']['measurements']
tol = lambda v: max(0.8, 0.015 * v)
rows = [('overallWidth', fm['overallWidth'], truth['overallWidth']), ('overallHeight', fm['overallHeight'], truth['overallHeight']),
        ('lens A (img left)', fm['lensImageLeft']['boxWidthA'], truth['lensImageLeft']['A']), ('lens B (img left)', fm['lensImageLeft']['boxHeightB'], truth['lensImageLeft']['B']),
        ('lens A (img right)', fm['lensImageRight']['boxWidthA'], truth['lensImageRight']['A']), ('DBL', fm['bridgeDBL'], truth['bridgeDBL'])]
for name, got, want in rows:
    err = got['valueMm'] - want
    ok = abs(err) <= tol(want) and abs(err) <= got['u95Mm']
    print(f"  front from live video: {name:18s} truth {want:7.2f} got {got['valueMm']:7.2f} ±{got['u95Mm']:.2f} err {err:+.2f} {'ok' if ok else 'FAIL'}")
    assert ok
print('  front attempts:', V['front']['attempts'], '(retake with finger was rejected, previous kept)')
assert V['front']['attempts'] == 2
fh1 = hashlib.sha256(z.read(root + '/views/front.jpg')).hexdigest()

z2_, root2, m2, names2 = load(z2)
assert root2 == root, 'same scan ID across exports'
fh2 = hashlib.sha256(z2_.read(root2 + '/views/front.jpg')).hexdigest()
assert fh1 == fh2, 'front image unchanged after retaking another view'
lt = m2['views']['leftTemple']
assert lt['scale']['status'] == 'unscaled' and lt['userDecisions'] and lt['userDecisions'][0].startswith('kept unscaled'), 'explicitly kept unscaled'
print('bundle 2: left temple kept unscaled explicitly:', lt['userDecisions'][0])
print('bundle 2: front image identical to bundle 1 (sha256 match)')
print('ALL BUNDLE CHECKS PASSED')
