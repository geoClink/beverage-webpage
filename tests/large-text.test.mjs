// Every page with the reader's text doubled, on the smallest phones, a normal phone and a laptop.
// The page must rearrange: no sideways scroll, nothing off the edge, no word split in the middle, and reading text
// really grows (headlines of 24px and up may stop where their longest word still fits). Pages are read from the
// folder, so a new page is checked by itself. Run with: npm ci && npm test
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { chromium } from 'playwright';
import { faintWords } from './wordContrast.mjs';
import { hiddenByBox, untidyFooter, ignoresTextSize, splitWords, textSizes } from './largeText.mjs';

const root = join(import.meta.dirname, '..');
const pages = readdirSync(root).filter((f) => f.endsWith('.html'));
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
let browser, server, base;

before(async () => {
  server = createServer((req, res) => {
    try { res.writeHead(200, { 'content-type': types[extname(req.url)] ?? 'application/octet-stream' }).end(readFileSync(join(root, req.url.split('?')[0]))); }
    catch { res.writeHead(404).end(); }
  }).listen(0);
  base = `http://localhost:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => { await browser.close(); server.close(); });

// Words past either side of the screen. The moving banner and the swipe row are wider than the screen on purpose.
const offScreen = (page) => page.evaluate(() => {
  const out = new Set(); const width = document.documentElement.clientWidth;
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const el = walk.currentNode.parentElement;
    if (!walk.currentNode.data.trim() || el.closest('script,style,noscript,.ticker-wrap,.architecture-grid') || !el.getClientRects().length) continue;
    const range = document.createRange(); range.selectNodeContents(walk.currentNode);
    if ([...range.getClientRects()].some((r) => r.width > 1 && (r.right > width + 1 || r.left < -1))) out.add(`${el.tagName.toLowerCase()} "${walk.currentNode.data.trim().slice(0, 24)}"`);
  }
  return [...out].slice(0, 8);
});

test('the page list is not empty', () => assert.ok(pages.length >= 2, pages.join()));

for (const file of pages) for (const width of [320, 390, 1280]) {
  test(`large text: ${file} at ${width}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: width < 700, reducedMotion: 'reduce' });
    await page.goto(`${base}/${file}`, { waitUntil: 'domcontentloaded' });
    const normal = await textSizes(page);
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await page.waitForTimeout(200);
    assert.ok(normal.length > 5, 'found no text to check');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false, 'scrolls sideways');
    assert.deepEqual(await offScreen(page), [], 'runs off the screen');
    assert.deepEqual(await splitWords(page), [], 'words split in the middle');
    assert.deepEqual(await hiddenByBox(page), [], 'buttons pushed out of their box');
    if (width < 700) assert.deepEqual(await untidyFooter(page), [], 'untidy footer');
    assert.deepEqual(ignoresTextSize(normal, await textSizes(page)), [], 'text that stays small');
    await page.close();
  });
}

// The 3D can is drawn by the processor in a test and takes minutes, so it stays off here
const no3D = () => { const real = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (type, ...rest) { return /webgl/.test(type) ? null : real.call(this, type, ...rest); }; };

// Every word against the real pixels behind it: 4.5:1, or 3:1 for large text
for (const file of pages) for (const [width, size] of [[1280, 100], [390, 100], [390, 200]]) {
  test(`contrast: ${file} at ${width}, text ${size}%`, async () => {
    const page = await (await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: 'reduce' })).newPage();
    await page.addInitScript(no3D);
    await page.goto(`${base}/${file}`, { waitUntil: 'domcontentloaded' });
    await page.addStyleTag({ content: `html { font-size: ${size}% !important; }` });
    await page.waitForTimeout(300);
    assert.deepEqual(await faintWords(page), [], 'too faint');
    await page.context().close();
  });
}

// Visitors who ask for less motion get none: nothing keeps animating
test('less motion: nothing animates', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  for (const file of pages) {
    await page.goto(`${base}/${file}`, { waitUntil: 'load' });
    const moving = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').map((a) => a.animationName ?? a.transitionProperty));
    assert.deepEqual([...new Set(moving)], [], file);
  }
  await page.close();
});
