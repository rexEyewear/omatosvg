// Verifies the printable reference: markers decode, and PDF pages are true size.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { serve } from './serve.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = process.argv[2];
const server = await serve(0);
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1000, height: 1200 }, deviceScaleFactor: 2 })).newPage();
await page.goto(base + '/print.html');
await page.waitForFunction(() => document.querySelectorAll('#strip rect').length > 50);
for (const id of ['mat', 'strip']) {
  const el = page.locator('#' + id);
  const box = await el.boundingBox();
  const file = `${OUT}/print-${id}.png`;
  await el.screenshot({ path: file });
  console.log(id, 'css box mm', (box.width * 25.4 / 96).toFixed(2), 'x', (box.height * 25.4 / 96).toFixed(2));
}
for (const fmt of ['A4', 'Letter']) await page.pdf({ path: `${OUT}/reference-${fmt}.pdf`, format: fmt, printBackground: true, preferCSSPageSize: false });
// decode the screenshots with the real detector
await page.goto(base + '/tests/harness.html');
await page.waitForFunction(() => window.ready);
for (const id of ['mat', 'strip']) {
  const b64 = fs.readFileSync(`${OUT}/print-${id}.png`).toString('base64');
  const r = await page.evaluate(async ([b, v]) => {
    const { analyze } = await import('../src/analyze.js');
    const { VIEW_BY_KEY } = await import('../src/views.js');
    const layout = await (await fetch('../src/layout.json')).json();
    const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + b)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height); const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0);
    const res = analyze(g.getImageData(0, 0, c.width, c.height), VIEW_BY_KEY[v], layout, {});
    return { w: bmp.width, markers: res.markers.map(m => ({ id: m.id, side: Math.hypot(m.corners[1][0] - m.corners[0][0], m.corners[1][1] - m.corners[0][1]) })) };
  }, [b64, id === 'mat' ? 'leftTemple' : 'front']);
  const pxPerMm = 2 * 96 / 25.4;
  console.log(id, 'decoded markers:', r.markers.map(m => `${m.id} (${(m.side / pxPerMm).toFixed(2)} mm)`).join(', '));
}
await browser.close(); server.close();
