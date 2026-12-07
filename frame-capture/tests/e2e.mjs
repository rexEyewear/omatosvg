// End-to-end run of the phone flow in a phone-sized Chromium with a fake camera.
// Usage: node e2e.mjs <y4m file> <output dir>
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
const step = (s) => { log.push(s); console.log('·', s); };
const shot = (n) => page.screenshot({ path: path.join(OUT, n + '.png') });
const visible = (id) => page.locator('#' + id).waitFor({ state: 'visible', timeout: 20000 });
const status = () => page.locator('#rev-status').textContent();
async function upload(file) { await page.setInputFiles('#file-input', FX(file)); await visible('s-review'); }
function assert(c, m) { if (!c) { throw new Error('ASSERT: ' + m); } step('ok: ' + m); }

await page.goto(base + '/');
await page.waitForSelector('body[data-ready="1"]');
await shot('01-home');
await page.click('#btn-new');
await visible('s-print');
await shot('02-print-check');
await page.click('#btn-print-ok');
await visible('s-capture');

// FRONT: live camera, wait for automatic capture
const t0 = Date.now();
await page.waitForFunction(() => document.querySelector('#hint')?.textContent.includes('capturing'), null, { timeout: 30000 });
await shot('03-front-live-steady');
await visible('s-review');
step(`front auto-captured after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
assert((await page.locator('#rev-step').textContent()).includes('auto capture'), 'front came from auto capture');
assert((await status()) === 'Looks good', 'front accepted by checks');
await shot('04-front-review');
await page.click('#rev-actions >> text=Use this photo');

// LEFT TEMPLE: camera-app path; blurry -> retake requested
await visible('s-capture');
assert((await page.locator('#cap-title').textContent()) === 'Left temple', 'one instruction at a time: now left temple');
await shot('05-left-temple-instruction');
await upload('temple_left_blur.jpg');
assert((await status()) === 'Retake needed', 'blurry temple: retake requested');
assert((await page.locator('#rev-issues').textContent()).includes('Blurry'), 'reason given: blurry');
assert(await page.locator('#rev-actions >> text=Use this photo').count() === 0, 'blurry photo cannot be accepted');
await shot('06-left-temple-blurry');
await page.click('#rev-actions >> text=Retake');
await visible('s-capture');
// only two mat markers: photo fine, scale not; user chooses retake
await upload('temple_left_twomarkers.jpg');
assert((await status()) === 'Photo is fine, scale is not', 'two markers: scale decision offered');
await shot('07-left-temple-scale-decision');
await page.click('#rev-actions >> text=Retake with the printed reference');
await visible('s-capture');
await upload('temple_left_ok.jpg');
assert((await status()) === 'Looks good', 'good temple accepted');
await shot('08-left-temple-good');
await page.click('#rev-actions >> text=Use this photo');

// RIGHT TEMPLE: skipped -> must be missing, not mirrored
await visible('s-capture');
assert((await page.locator('#cap-title').textContent()) === 'Right temple', 'now right temple');
await page.click('#btn-skip');

// TOP and ANGLED
await page.waitForFunction(() => document.querySelector('#cap-title').textContent === 'Top');
assert((await page.locator('#cap-title').textContent()) === 'Top', 'now top');
await upload('top_motion.jpg');
assert((await status()) === 'Retake needed', 'motion-blurred top: retake requested');
await page.click('#rev-actions >> text=Retake');
await visible('s-capture');
await upload('top_ok.jpg');
assert((await page.locator('#rev-scale').textContent()).includes('Unscaled'), 'top stays unscaled');
await page.click('#rev-actions >> text=Use this photo');
await visible('s-capture');
await upload('angled_ok.jpg');
await page.click('#rev-actions >> text=Use this photo');
await visible('s-summary');
await shot('09-summary');

// ---------------------------------------------------------------- exports and capture revisions
const truth = JSON.parse(fs.readFileSync(y4m + '.json', 'utf8')).truth;
const inspect = (zip) => JSON.parse(execFileSync('python3', [path.join(HERE, 'inspect_bundle.py'), zip], { encoding: 'utf8' }));
let n = 0;
async function exportZip(label) {
  await visible('s-summary');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
  const p = path.join(OUT, `bundle-${++n}-${label}.zip`);
  await dl.saveAs(p);
  const b = inspect(p);
  b.file = dl.suggestedFilename();
  step(`export ${n} (${label}): ${b.file}`);
  return b;
}
const sameExceptExport = (a, b) => {
  const strip = m => { const c = structuredClone(m); delete c.exportedAt; return JSON.stringify(c); };
  return strip(a.manifest) === strip(b.manifest);
};
const img = (b, k) => b.sha[`views/${k}.jpg`];
const meas = (b) => b.manifest.views.front.measurements;

// bundle content sanity on the first export
const A = await exportZip('first');
const M = A.manifest, V = M.views;
assert(A.root === M.scanId && /^FC-/.test(M.scanId), 'zip folder is the scan ID');
assert(/^cr-[0-9a-f]{24}$/.test(M.captureRevision), 'manifest has a capture revision ' + M.captureRevision);
assert(A.file === `${M.scanId}_${M.captureRevision}.zip`, 'file name carries scan ID and revision');
assert(A.readme.includes(M.scanId) && A.readme.includes(M.captureRevision), 'README names both IDs');
assert(['front', 'leftTemple', 'top', 'angled'].every(k => V[k].scanId === M.scanId && V[k].captureRevision === M.captureRevision), 'every view record names both IDs');
assert(V.front.status === 'accepted' && V.front.scale.status === 'scaled' && V.front.captureMode === 'auto', 'front scaled, auto captured');
assert(V.rightTemple.status === 'missing' && !A.names.some(x => x.includes('rightTemple')), 'right temple missing, no file, not mirrored');
assert(V.top.scale.status === 'unscaled' && V.angled.scale.status === 'unscaled', 'top and angled unscaled');
assert(['front', 'leftTemple', 'top', 'angled'].every(k => V[k].imageSha256 === img(A, k)), 'recorded image hashes match the zipped photos');
const tol = v => Math.max(0.8, 0.015 * v);
for (const [k, got, want] of [['overallWidth', meas(A).overallWidth, truth.overallWidth], ['overallHeight', meas(A).overallHeight, truth.overallHeight],
  ['lens A img left', meas(A).lensImageLeft.boxWidthA, truth.lensImageLeft.A], ['lens B img left', meas(A).lensImageLeft.boxHeightB, truth.lensImageLeft.B],
  ['lens A img right', meas(A).lensImageRight.boxWidthA, truth.lensImageRight.A], ['DBL', meas(A).bridgeDBL, truth.bridgeDBL]]) {
  const err = got.valueMm - want;
  assert(Math.abs(err) <= tol(want) && Math.abs(err) <= got.u95Mm, `front from live video ${k}: truth ${want.toFixed(2)} got ${got.valueMm.toFixed(2)} ±${got.u95Mm.toFixed(2)}`);
}
const R0 = M.captureRevision;
assert((await page.locator('#sum-rev').textContent()) === R0, 'overview shows the same revision');

// CASE 1: same capture downloaded twice
await page.waitForTimeout(1100);
const B = await exportZip('same-again');
assert(B.manifest.scanId === M.scanId && B.manifest.captureRevision === R0, 'CASE 1: second download keeps scan ID and revision');
assert(B.manifest.exportedAt !== M.exportedAt, 'CASE 1: export time did change (' + M.exportedAt + ' -> ' + B.manifest.exportedAt + ')');
assert(sameExceptExport(A, B) && JSON.stringify(A.sha['views/front.jpg']) === JSON.stringify(B.sha['views/front.jpg']), 'CASE 1: manifest identical apart from exportedAt');

// CASE 2: rejected retake keeps the original photo
await page.click('#sum-list li[data-key="front"] button');
await visible('s-capture');
await upload('front_rect_finger.jpg');
assert((await status()) === 'Retake needed', 'CASE 2: finger on frame, retake rejected');
await shot('10-front-retake-finger');
await page.click('#rev-actions >> text=Keep the previous photo');
const C = await exportZip('after-rejected-retake');
assert(C.manifest.captureRevision === R0 && C.manifest.scanId === M.scanId, 'CASE 2: revision unchanged after rejected retake');
assert(img(C, 'front') === img(A, 'front') && sameExceptExport(A, C), 'CASE 2: original front photo and manifest unchanged');
assert(C.manifest.revisionHistory.length === M.revisionHistory.length, 'CASE 2: no new history entry (' + M.revisionHistory.length + ' entries, one per step of the first pass)');

// CASE 3a: accept a replacement photo
await page.click('#sum-list li[data-key="leftTemple"] button');
await visible('s-capture');
await upload('temple_left_thick_tort.jpg');
assert((await status()) === 'Looks good', 'CASE 3a: replacement temple passes checks');
await page.click('#rev-actions >> text=Use this photo');
const D = await exportZip('replaced-temple');
const R1 = D.manifest.captureRevision;
assert(D.manifest.scanId === M.scanId && R1 !== R0, 'CASE 3a: same scan ID, new revision ' + R1);
assert(img(D, 'leftTemple') !== img(A, 'leftTemple') && img(D, 'front') === img(A, 'front'), 'CASE 3a: only the temple photo changed');
const h3a = D.manifest.revisionHistory.at(-1);
assert(h3a.captureRevision === R1 && h3a.changes.includes('leftTemple photo replaced'), 'CASE 3a: history says ' + h3a.changes.join('; '));

// CASE 3b: change the calibration
await page.click('#btn-recal');
await visible('s-print');
await shot('12-recalibrate');
await page.fill('#print-mm', '98');
await page.click('#btn-print-other');
const E = await exportZip('recalibrated');
const R2 = E.manifest.captureRevision;
assert(E.manifest.scanId === M.scanId && R2 !== R1 && R2 !== R0, 'CASE 3b: same scan ID, new revision ' + R2);
assert(['front', 'leftTemple', 'top', 'angled'].every(k => img(E, k) === img(D, k)), 'CASE 3b: no photo changed');
assert(E.manifest.print.measuredMm === 98 && E.manifest.views.front.scale.printCorrection === 0.98, 'CASE 3b: new calibration recorded and applied');
for (const k of ['overallWidth', 'overallHeight', 'bridgeDBL']) {
  const r = meas(E)[k].valueMm / meas(D)[k].valueMm;
  assert(Math.abs(r - 0.98) < 0.0015, `CASE 3b: front ${k} re-measured ${meas(D)[k].valueMm} -> ${meas(E)[k].valueMm} (x${r.toFixed(4)})`);
}
assert(E.manifest.revisionHistory.at(-1).changes[0].startsWith('calibration changed'), 'CASE 3b: history says ' + E.manifest.revisionHistory.at(-1).changes[0]);

// extra: entering the same calibration again is not a change
await page.click('#btn-recal');
await visible('s-print');
await page.fill('#print-mm', '98');
await page.click('#btn-print-other');
const F = await exportZip('same-calibration-again');
assert(F.manifest.captureRevision === R2 && F.manifest.revisionHistory.length === E.manifest.revisionHistory.length, 'same calibration entered again: revision unchanged');

// extra: replacement kept explicitly unscaled is also a new revision
await page.click('#sum-list li[data-key="leftTemple"] button');
await visible('s-capture');
await upload('temple_left_twomarkers.jpg');
await page.click('#rev-actions >> text=Keep this view unscaled');
const G = await exportZip('kept-unscaled');
const lt = G.manifest.views.leftTemple;
assert(G.manifest.captureRevision !== R2 && lt.scale.status === 'unscaled' && lt.userDecisions[0].startsWith('kept unscaled'), 'kept unscaled replacement: new revision, reason recorded');
assert(img(G, 'front') === img(A, 'front'), 'front photo still the original from the first export');

await browser.close(); server.close();
fs.writeFileSync(path.join(OUT, 'e2e-log.json'), JSON.stringify({ log, errors }, null, 1));
if (errors.length) { console.error('page errors:', errors); process.exit(1); }
console.log('\nALL E2E CHECKS PASSED');
