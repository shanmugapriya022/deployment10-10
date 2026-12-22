import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSharedBrowserPool } from '../services/sharedPlaybackBrowser.ts';

class FakeBrowser {
  connected = true;
  closed = 0;
  private listeners: Array<() => void> = [];
  isConnected() { return this.connected; }
  on(_event: 'disconnected', listener: () => void) { this.listeners.push(listener); }
  async close() { this.closed++; this.crash(); }
  crash() { this.connected = false; this.listeners.forEach(listener => listener()); }
}

test('playbacks reuse one warm browser instead of launching each time', async () => {
  let launches = 0;
  const pool = createSharedBrowserPool(async () => { launches++; return new FakeBrowser(); });
  pool.warm();
  const [a, b] = await Promise.all([pool.get(), pool.get()]);
  const c = await pool.get();
  assert.equal(launches, 1);
  assert.equal(a, b);
  assert.equal(a, c);
  await pool.close();
});

test('a crashed browser is replaced on the next playback', async () => {
  const launched: FakeBrowser[] = [];
  const pool = createSharedBrowserPool(async () => { const browser = new FakeBrowser(); launched.push(browser); return browser; });
  const first = await pool.get();
  (first as FakeBrowser).crash();
  const second = await pool.get();
  assert.notEqual(first, second);
  assert.equal(second.isConnected(), true);
  await pool.close();
});

test('a failed launch is not cached: the next playback tries again', async () => {
  let attempt = 0;
  const pool = createSharedBrowserPool(async () => {
    attempt++;
    if (attempt === 1) throw new Error('no chromium');
    return new FakeBrowser();
  });
  await assert.rejects(pool.get(), /no chromium/);
  const browser = await pool.get();
  assert.equal(browser.isConnected(), true);
  await pool.close();
});

test('shutting down closes the shared browser', async () => {
  const browser = new FakeBrowser();
  const pool = createSharedBrowserPool(async () => browser);
  await pool.get();
  await pool.close();
  assert.equal(browser.closed, 1);
  await assert.rejects(pool.get(), /shut down/);
});

test('the server keeps live playback events out of compression and uses the warm browser', () => {
  const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  assert.match(server, /compression\(\{\s*filter: \(req, res\) => !String\(res\.getHeader\('Content-Type'\) \|\| ''\)\.includes\('text\/event-stream'\)/);
  assert.match(server, /registerPlaybackRoutes\(app, \{[\s\S]{0,300}reuseHeadlessBrowser: true/);
  // The playback agent on a tester's computer keeps its own visible browser.
  const agent = readFileSync(new URL('../playback-agent/app.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(agent, /reuseHeadlessBrowser/);
});

test('a playback on the shared browser closes only its own context', () => {
  const engine = readFileSync(new URL('../services/playbackEngine.ts', import.meta.url), 'utf8');
  assert.match(engine, /if \(ownsBrowser\) await browser\.close\(\)\.catch\(\(\) => \{\}\);\s*else await context\?\.close\(\)/);
  assert.match(engine, /session\.ownsBrowser \? session\.browser\.close\(\) : session\.context\.close\(\)/);
  // Visible-browser runs (live OTP entry) never use the shared headless browser.
  assert.match(engine, /if \(sharedBrowser && headless\)/);
});
