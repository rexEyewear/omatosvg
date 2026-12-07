// Runs the analyzer on synthetic fixtures inside a phone-sized Chromium page and
// compares against ground truth. Usage: node run-fixtures.mjs dev|holdout
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { serve } from './serve.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const suite = process.argv[2] || 'dev';
const configHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(HERE, '../src/config.js'))).digest('hex');
if (suite === 'holdout') {
  const lock = JSON.parse(fs.readFileSync(path.join(HERE, 'config.lock'), 'utf8'));
  if (lock.sha256 !== configHash) { console.error('config.js changed since freeze; holdout run refused'); process.exit(2); }
}
const truth = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', suite, 'truth.json'), 'utf8'));
const server = await serve(0);
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['Pixel 7'] });
const page = await ctx.newPage();
page.on('pageerror', e => console.error('page error', e));
await page.goto(base + '/tests/harness.html');
await page.waitForFunction(() => window.ready);

const tol = v => Math.max(0.8, 0.015 * v);
const rows = [];
let fails = 0;
for (const fx of truth) {
  const r = await page.evaluate(([u, v]) => window.runFixture(u, v), [`/tests/fixtures/${suite}/${fx.file}`, fx.view]);
  const codes = r.issues.map(i => i.code);
  const checks = [];
  let pass = true;
  const fail = m => { pass = false; checks.push('FAIL ' + m); };
  if (fx.expect === 'accept') {
    if (!r.ok) fail('retake requested: ' + codes.join(','));
    if (fx.unscaled) { if (r.scale.status !== 'unscaled') fail('should stay unscaled'); }
    else if (r.needsScaleDecision || r.scale.status !== 'scaled') fail('scale not established: ' + codes.join(','));
    if (r.ok && r.scale.status === 'scaled' && fx.truth) {
      const m = r.measurements;
      const cmp = (label, got, want) => {
        if (!got) return fail(label + ' missing');
        const err = got.valueMm - want;
        const inBand = Math.abs(err) <= got.u95Mm;
        const ok = Math.abs(err) <= tol(want);
        checks.push(`${ok ? 'ok  ' : 'FAIL'} ${label} truth ${want.toFixed(2)} got ${got.valueMm.toFixed(2)} ±${got.u95Mm.toFixed(2)} err ${err >= 0 ? '+' : ''}${err.toFixed(2)}${inBand ? '' : ' (outside stated band)'}`);
        if (!ok) pass = false;
        if (!inBand) pass = false;
      };
      if (fx.view === 'front') {
        cmp('overallWidth', m.overallWidth, fx.truth.overallWidth);
        cmp('overallHeight', m.overallHeight, fx.truth.overallHeight);
        cmp('imageLeft A', m.lensImageLeft?.boxWidthA, fx.truth.lensImageLeft.A);
        cmp('imageLeft B', m.lensImageLeft?.boxHeightB, fx.truth.lensImageLeft.B);
        cmp('imageRight A', m.lensImageRight?.boxWidthA, fx.truth.lensImageRight.A);
        cmp('imageRight B', m.lensImageRight?.boxHeightB, fx.truth.lensImageRight.B);
        cmp('DBL', m.bridgeDBL, fx.truth.bridgeDBL);
      } else {
        cmp('overallLength', m.overallLength, fx.truth.overallLength);
      }
    }
  } else if (fx.expect === 'retake') {
    if (r.ok) fail('accepted a defective view');
    for (const c of fx.expectCodes) if (!codes.includes(c)) fail('missing issue ' + c + ' (got ' + codes.join(',') + ')');
  } else if (fx.expect === 'scale_decision') {
    if (!r.ok) fail('retake requested: ' + codes.join(','));
    if (!r.needsScaleDecision) fail('no scale decision offered');
    for (const c of fx.expectCodes) if (!codes.includes(c)) fail('missing issue ' + c + ' (got ' + codes.join(',') + ')');
    if (r.scale.status !== 'unscaled') fail('scale invented');
  } else if (fx.expect === 'undetectable') {
    checks.push(`documented limitation: analyzer ${r.ok ? 'ACCEPTED (not detected)' : 'flagged ' + codes.join(',')}`);
  }
  if (!pass) fails++;
  const sh = r.metrics.sharpness;
  rows.push({ file: fx.file, view: fx.view, expect: fx.expect, pass, codes, scale: r.scale.status, sharp: sh == null ? null : +sh.toFixed(3), ms: r.ms, checks, markers: r.metrics.markerIds, scaleInfo: r.scale.status === 'scaled' ? { rms: r.scale.reprojectionRmsPx, tilt: r.scale.tiltRatio, rel: r.scale.relativeSigma } : r.scale.reason });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${fx.file.padEnd(30)} expect=${fx.expect.padEnd(14)} got ok=${r.ok} codes=[${codes}] scale=${r.scale.status} sharp=${sh == null ? '-' : sh.toFixed(3)} ${r.ms}ms`);
  for (const c of checks) console.log('     ' + c);
}
await browser.close(); server.close();
fs.mkdirSync(path.join(HERE, 'results'), { recursive: true });
const summary = { suite, configSha256: configHash, ranAt: new Date().toISOString(), total: rows.length, failed: fails, rows };
fs.writeFileSync(path.join(HERE, 'results', suite + '.json'), JSON.stringify(summary, null, 1));
console.log(`\n${suite}: ${rows.length - fails}/${rows.length} passed. config sha256 ${configHash.slice(0, 12)}`);
process.exit(fails ? 1 : 0);
