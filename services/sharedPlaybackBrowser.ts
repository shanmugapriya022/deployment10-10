/**
 * Keeps one headless browser running so a playback does not wait for a cold
 * browser start. Every playback still gets its own browser context (separate
 * cookies, storage and pages), which is closed when that playback ends.
 */

export interface PooledBrowser {
  isConnected(): boolean;
  on(event: 'disconnected', listener: () => void): unknown;
  close(): Promise<void>;
}

export interface SharedBrowserPool<B extends PooledBrowser> {
  /** The running browser, starting one when none is ready. */
  get(): Promise<B>;
  /** Starts the browser in the background; errors are only logged. */
  warm(): void;
  close(): Promise<void>;
}

export function createSharedBrowserPool<B extends PooledBrowser>(
  launch: () => Promise<B>,
  log: (message: string) => void = () => {}
): SharedBrowserPool<B> {
  let pending: Promise<B> | null = null;
  let closed = false;

  const start = (): Promise<B> => {
    const attempt = launch().then(browser => {
      browser.on('disconnected', () => {
        // A crashed or closed browser is replaced on the next request.
        if (pending === attempt) pending = null;
        log('Shared playback browser disconnected; a new one starts on the next playback.');
        if (!closed) setTimeout(() => warm(), 1000);
      });
      return browser;
    });
    attempt.catch(() => { if (pending === attempt) pending = null; });
    pending = attempt;
    return attempt;
  };

  const get = async (): Promise<B> => {
    if (closed) throw new Error('The shared playback browser has been shut down.');
    if (pending) {
      try {
        const browser = await pending;
        if (browser.isConnected()) return browser;
      } catch { /* Start a fresh one below. */ }
      pending = null;
    }
    return start();
  };

  const warm = () => {
    if (closed || pending) return;
    start().then(
      () => log('Shared playback browser is ready.'),
      error => log(`Shared playback browser could not start in advance: ${error?.message || error}`)
    );
  };

  const close = async () => {
    closed = true;
    const current = pending;
    pending = null;
    if (current) await current.then(browser => browser.close()).catch(() => {});
  };

  return { get, warm, close };
}
