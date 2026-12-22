import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Browser } from 'playwright';
import { launchPlaywrightBrowser } from '../services/playwrightEnv.ts';
import { waitForDomQuiet, trackMainFrameNavigation, settleAfterInteraction } from '../services/playbackEngine.ts';

// A page that keeps polling (never "network idle"), a button that only
// changes the page, a button that re-renders after a delay, and a link to a
// page the server is slow to send.
const PAGE_A = `<!doctype html><html><body>
<h1 id="title">Home</h1>
<button id="change" onclick="document.getElementById('title').textContent='Changed'">Change</button>
<button id="late" onclick="setTimeout(function(){var p=document.createElement('p');p.id='late-result';p.textContent='Loaded';document.body.appendChild(p)},400)">Late</button>
<a id="go" href="/slow">Go</a>
<script>setInterval(function(){fetch('/ping')},200)</script>
</body></html>`;
const PAGE_SLOW = `<!doctype html><html><body><h1 id="title">Slow page</h1></body></html>`;

let server: http.Server;
let base = '';
let browser: Browser;

test.before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/ping') { res.end('ok'); return; }
    if (req.url === '/slow') { setTimeout(() => { res.setHeader('Content-Type', 'text/html'); res.end(PAGE_SLOW); }, 1200); return; }
    res.setHeader('Content-Type', 'text/html');
    res.end(PAGE_A);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await launchPlaywrightBrowser({ headless: true });
});

test.after(async () => {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
});

const clickAndSettle = async (selector: string) => {
  const page = await browser.newPage();
  await page.goto(base + '/');
  const tracker = trackMainFrameNavigation(page);
  const before = page.url();
  const started = Date.now();
  await page.click(selector);
  await settleAfterInteraction(page, tracker, before);
  return { page, ms: Date.now() - started };
};

test('a click that only changes the page settles quickly, even while the page keeps polling', async () => {
  const { page, ms } = await clickAndSettle('#change');
  assert.equal(await page.textContent('#title'), 'Changed');
  // Before: up to ~8 s (3 s URL wait + 4 s network wait + page check).
  assert.ok(ms < 1500, `took ${ms} ms`);
  await page.close();
});

test('a click that loads a slow page waits until that page has arrived', async () => {
  const { page, ms } = await clickAndSettle('#go');
  assert.equal(new URL(page.url()).pathname, '/slow');
  assert.equal(await page.textContent('#title'), 'Slow page');
  assert.ok(ms >= 1100, `returned before the page arrived (${ms} ms)`);
  await page.close();
});

test('waiting for the page to be still covers content that appears shortly after a click', async () => {
  const page = await browser.newPage();
  await page.goto(base + '/');
  await page.click('#late');
  await waitForDomQuiet(page, 120, 800);
  // The quiet wait itself returns early; the element appears within its window or the next step's element wait.
  await page.waitForSelector('#late-result', { timeout: 2000 });
  assert.equal(await page.textContent('#late-result'), 'Loaded');
  await page.close();
});

test('waiting for a still page costs little', async () => {
  const page = await browser.newPage();
  await page.goto(base + '/slow');
  const started = Date.now();
  await waitForDomQuiet(page, 120, 800);
  const ms = Date.now() - started;
  assert.ok(ms < 500, `took ${ms} ms`);
  await page.close();
});

const engine = readFileSync(new URL('../services/playbackEngine.ts', import.meta.url), 'utf8');

test('the step loop no longer waits a fixed 3 s for the address to change after every click', () => {
  assert.doesNotMatch(engine, /waitForURL\(url => url\.toString\(\) !== urlBeforeAction, \{ timeout: 3000 \}\)/);
  assert.match(engine, /if \(stepPassed\) await settleAfterInteraction\(targetPage, navTracker, urlBeforeAction\);/);
  assert.match(engine, /navTracker\?\.stop\(\);/);
});

test('the network-quiet wait runs only after a new page loaded, not before every step', () => {
  const ready = engine.slice(engine.indexOf('async function ensurePageFullyReady'), engine.indexOf('// Helper for resilient element finding'));
  assert.match(ready, /if \(options\.afterNavigation\) \{\s*\/\/[^\n]*\n\s*await page\.waitForLoadState\('networkidle'/);
  assert.doesNotMatch(ready, /waitForTimeout\(150\)/);
  assert.doesNotMatch(engine, /waitForLoadState\('networkidle', \{ timeout: 4000 \}\)/);
});
