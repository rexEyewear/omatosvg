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

// Retake FRONT from the summary with a bad photo, keep the previous good one
await page.click('#sum-list li[data-key="front"] button');
await visible('s-capture');
await upload('front_rect_finger.jpg');
assert((await status()) === 'Retake needed', 'finger on frame: retake requested');
await shot('10-front-retake-finger');
await page.click('#rev-actions >> text=Keep the previous photo');
await visible('s-summary');

async function exportZip(name) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
  const p = path.join(OUT, name);
  await dl.saveAs(p);
  return p;
}
const zip1 = await exportZip('bundle-1.zip');
await shot('11-exported');

// Second export: retake left temple with no usable reference and keep it unscaled explicitly
await page.click('#sum-list li[data-key="leftTemple"] button');
await visible('s-capture');
await upload('temple_left_twomarkers.jpg');
await page.click('#rev-actions >> text=Keep this view unscaled');
await visible('s-summary');
const zip2 = await exportZip('bundle-2.zip');

// reload survives: accepted views persist on device
await page.reload();
await page.waitForSelector('body[data-ready="1"]');
step('after reload, scans persisted: ' + (await page.evaluate(async () => (await (await import('./src/store.js')).allScans()).length)));

await browser.close(); server.close();
fs.writeFileSync(path.join(OUT, 'e2e-log.json'), JSON.stringify({ log, errors }, null, 1));
console.log(execFileSync('python3', [path.join(HERE, 'check_bundle.py'), zip1, zip2, y4m + '.json'], { encoding: 'utf8' }));
if (errors.length) { console.error('page errors:', errors); process.exit(1); }
