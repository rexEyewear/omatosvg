// End-to-end test of the two fallbacks for phones where the checks reject real shots:
//  A. manual capture saved as an "unverified reference" (in the zip, never measured)
//  B. "No printout" mode (never waits for markers, every view unscaled)
// The fake camera shows a front WITHOUT any printed markers.
// Usage: node e2e-fallbacks.mjs <markerless y4m> <output dir>
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { serve } from './serve.mjs';
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const [y4m, OUT] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const FX = f => path.join(HERE, 'fixtures', 'dev', f);
const server = await serve(0);
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${y4m}`] });
const ctx = await browser.newContext({ ...devices['Pixel 7'], permissions: ['camera'], acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('dialog', d => d.accept());
const log = [];
const step = s => { log.push(s); console.log('·', s); };
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); step('ok: ' + m); };
const shot = n => page.screenshot({ path: path.join(OUT, n + '.png') });
const visible = id => page.locator('#' + id).waitFor({ state: 'visible', timeout: 30000 });
const status = () => page.locator('#rev-status').textContent();
const title = t => page.waitForFunction(x => !document.querySelector('#s-capture').hidden && document.querySelector('#cap-title').textContent === x, t);
async function upload(file) { await page.setInputFiles('#file-input', FX(file)); await visible('s-review'); }
const inspect = zip => JSON.parse(execFileSync('python3', [path.join(HERE, 'inspect_bundle.py'), zip], { encoding: 'utf8' }));
let n = 0;
async function exportZip(label) {
  await visible('s-summary');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
  const p = path.join(OUT, `bundle-${++n}-${label}.zip`);
  await dl.saveAs(p);
  const b = inspect(p);
  step(`export ${n} (${label}): ${dl.suggestedFilename()}`);
  return b;
}
const MEAS_KEYS = ['scale', 'measurements', 'markersAnalysisPx'];
function assertUnverified(b, key, code) {
  const x = b.manifest.views[key];
  assert(x.status === 'unverified_reference', `${key}: status unverified_reference`);
  assert(x.rejectionReasons.some(r => r.code === code) && x.rejectionReasons.every(r => r.message), `${key}: reason attached (${x.rejectionReasons.map(r => r.code).join(', ')})`);
  assert(x.usableForMeasurement === false && x.usableForReconstruction === false, `${key}: flagged not for measurement or reconstruction`);
  assert(MEAS_KEYS.every(k => !(k in x)), `${key}: no scale, measurements or marker geometry in the record`);
  assert(b.names.includes(`views/${key}.unverified.jpg`) && !b.names.includes(`views/${key}.jpg`), `${key}: photo included as views/${key}.unverified.jpg only`);
  assert(b.sha[`views/${key}.unverified.jpg`] === x.imageSha256, `${key}: recorded hash matches the zipped photo`);
  const vj = JSON.parse(execFileSync('python3', ['-c', `import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);print(z.read(sys.argv[2]).decode())`, b.path, `${b.root}/views/${key}.unverified.json`], { encoding: 'utf8' }));
  assert(MEAS_KEYS.every(k => !(k in vj)) && vj.status === 'unverified_reference', `${key}: per view json also has no measurements`);
  assert(!b.manifest.measurementViews.includes(key) && !b.manifest.reconstructionViews.includes(key) && b.manifest.referenceOnlyViews.includes(key), `${key}: listed as reference only, not as a measurement or reconstruction view`);
}

await page.goto(base + '/');
await page.waitForSelector('body[data-ready="1"]');

// =============================== A. printout mode, unverified references
step('--- A: printout mode, camera shows no markers');
await page.click('#btn-new');
await visible('s-print');
await shot('A1-print-options');
await page.click('#btn-print-ok');
await title('Front');
await page.waitForTimeout(5000);
assert(await page.locator('#s-review').isHidden(), 'printout mode: no auto capture without strip markers (waited 5 s)');
assert((await page.locator('#hint').textContent()).includes('strip markers'), 'printout mode: hint asks for strip markers');
await shot('A2-waiting-for-markers');

// genuinely clipped front, manual capture through the camera app
await upload('front_round_clipped.jpg');
assert((await status()) === 'Retake needed', 'clipped front: rejected');
assert((await page.locator('#rev-issues').textContent()).includes('cut off'), 'clipped front: reason shown');
assert(await page.locator('#rev-actions >> text=Use this photo').count() === 0, 'clipped front: cannot be accepted');
assert(await page.locator('#rev-meas table').count() === 0, 'clipped front: no measurements shown');
await shot('A3-clipped-front-unverified-option');
await page.click('#rev-actions >> text=Save as unverified reference');
await title('Left temple');
await upload('temple_left_blur.jpg');
assert((await status()) === 'Retake needed', 'blurry left temple: rejected');
await page.click('#rev-actions >> text=Save as unverified reference');
await title('Right temple');
await upload('temple_right_ok.jpg');
assert((await status()) === 'Looks good', 'good right temple accepted');
await page.click('#rev-actions >> text=Use this photo');
await title('Top');
await upload('top_ok.jpg');
await page.click('#rev-actions >> text=Use this photo');
await title('Angled');
await page.click('#btn-skip');
await visible('s-summary');
assert((await page.locator('#sum-list li[data-key="front"] .st').textContent()).startsWith('Unverified reference'), 'overview marks front as unverified reference');
await shot('A4-summary-unverified');

let b = await exportZip('A-unverified');
b.path = path.join(OUT, `bundle-${n}-A-unverified.zip`);
assert(b.manifest.schema === 'frame-capture-bundle/3' && b.manifest.captureMode === 'printout', 'schema 3, printout mode');
assertUnverified(b, 'front', 'clipped');
assert(b.manifest.views.front.diagnostics.metricsAtCapture.clippedSides.length > 0, 'front: diagnostics show which edge was clipped');
assertUnverified(b, 'leftTemple', 'blurry');
assert(JSON.stringify(b.manifest.measurementViews) === '["rightTemple"]', 'only the right temple is a measurement view');
assert(JSON.stringify(b.manifest.reconstructionViews) === '["rightTemple","top"]', 'reconstruction views: right temple and top only');
assert(b.manifest.views.rightTemple.measurements.units === 'mm' && b.manifest.views.rightTemple.usableForMeasurement === true, 'right temple measured in mm');
assert(b.manifest.views.angled.status === 'missing', 'skipped angled view missing');
assert(b.readme.includes('reference only, not for measurement'), 'README says reference only');
assert(b.manifest.uncertaintyNotes.some(t => t.includes('unverified_reference')), 'manifest note explains unverified references');
const revA = b.manifest.captureRevision;

// replace the unverified front with a good photo
await page.click('#sum-list li[data-key="front"] button');
await title('Front');
await upload('front_round_m.jpg');
assert((await status()) === 'Looks good', 'good front accepted');
await page.click('#rev-actions >> text=Use this photo');
b = await exportZip('A-front-replaced');
assert(b.manifest.views.front.status === 'accepted' && b.manifest.views.front.usableForMeasurement, 'front now accepted and measurable');
assert(b.names.includes('views/front.jpg') && !b.names.includes('views/front.unverified.jpg'), 'unverified front file replaced');
assert(b.manifest.captureRevision !== revA && b.manifest.revisionHistory.at(-1).changes.includes('front photo replaced'), 'new revision: front photo replaced');

// =============================== B. no printout mode
step('--- B: no printout mode');
await page.click('#btn-home');
await page.click('#btn-new');
await visible('s-print');
await page.click('#btn-noprint');
await title('Front');
assert(!(await page.locator('#cap-instruction').textContent()).includes('strip'), 'front instruction does not mention the strip');
assert((await page.locator('#cap-tip').textContent()).includes('No printout'), 'tip says no printout mode');
const t0 = Date.now();
await visible('s-review');
assert((await page.locator('#rev-step').textContent()).includes('auto capture'), `no printout: auto capture fired without markers after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
assert((await status()) === 'Looks good', 'no printout: markerless front accepted by checks');
assert((await page.locator('#rev-scale').textContent()).includes('No printout mode'), 'no printout: shown as unscaled with the reason');
await shot('B1-noprint-front-auto');
await page.click('#rev-actions >> text=Use this photo');
await title('Left temple');
await upload('temple_left_ok.jpg');
assert((await status()) === 'Looks good' && (await page.locator('#rev-scale').textContent()).includes('Unscaled'), 'markers in the photo are ignored: left temple unscaled');
await page.click('#rev-actions >> text=Use this photo');
await title('Right temple');
await upload('temple_right_clipped.jpg');
assert((await status()) === 'Retake needed', 'no printout: genuinely clipped temple still rejected');
await shot('B2-noprint-clipped-temple');
await page.click('#rev-actions >> text=Save as unverified reference');
await title('Top');
await upload('top_ok.jpg');
await page.click('#rev-actions >> text=Use this photo');
await title('Angled');
await upload('angled_ok.jpg');
await page.click('#rev-actions >> text=Use this photo');
await visible('s-summary');
await shot('B3-noprint-summary');
b = await exportZip('B-noprint');
b.path = path.join(OUT, `bundle-${n}-B-noprint.zip`);
const M = b.manifest;
assert(M.captureMode === 'no-printout' && M.print.status === 'none', 'manifest: no printout mode');
assert(M.measurementViews.length === 0, 'no measurement views at all');
const raw = JSON.stringify(M);
assert(!raw.includes('valueMm') && !raw.includes('"units":"mm"'), 'no mm values anywhere in the manifest');
for (const k of ['front', 'leftTemple', 'top', 'angled']) assert(M.views[k].scale.status === 'unscaled' && M.views[k].measurements.units === 'px', `${k}: unscaled, pixels only`);
assert(M.views.front.scale.reason.startsWith('No printout mode') && M.views.leftTemple.captureScaleMode === 'no-printout', 'reason and capture mode recorded');
assert(JSON.stringify(M.reconstructionViews) === '["front","leftTemple","top","angled"]', 'accepted unscaled views remain usable for reconstruction');
assertUnverified(b, 'rightTemple', 'clipped');
const revB = M.captureRevision;

// switch to the printout later: views with markers in the photo become measurable
await page.click('#btn-recal');
await visible('s-print');
await page.click('#btn-print-ok');
b = await exportZip('B-printout-added');
assert(b.manifest.scanId === M.scanId && b.manifest.captureRevision !== revB, 'same scan ID, new revision after leaving no printout mode');
assert(b.manifest.views.leftTemple.scale.status === 'scaled' && b.manifest.views.leftTemple.usableForMeasurement, 'left temple re-measured from its mat markers');
assert(b.manifest.views.front.scale.status === 'unscaled', 'front stays unscaled (no strip in that photo)');
assert(b.manifest.views.rightTemple.status === 'unverified_reference' && !('measurements' in b.manifest.views.rightTemple), 'clipped temple still never measured');
assert(JSON.stringify(b.manifest.measurementViews) === '["leftTemple"]', 'measurement views: left temple only');

await browser.close(); server.close();
fs.writeFileSync(path.join(OUT, 'e2e-fallbacks-log.json'), JSON.stringify({ log, errors }, null, 1));
if (errors.length) { console.error('page errors:', errors); process.exit(1); }
console.log('\nALL FALLBACK E2E CHECKS PASSED');
