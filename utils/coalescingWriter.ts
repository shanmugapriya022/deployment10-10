/**
 * Per-key write coalescing for large snapshots (e.g. the full-project server
 * backup). Rapid saves of the same key collapse into one write of the newest
 * snapshot, only one write per key runs at a time, and a snapshot identical to
 * the last one written is skipped. Serialization happens once, at send time,
 * so queued saves never hold their own multi-megabyte copies in memory.
 *
 * Every caller's promise settles when a write that includes its snapshot (or a
 * newer one) finishes.
 */

export const textSignature = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${text.length.toString(36)}-${hash.toString(36)}`;
};

interface Waiter { resolve: () => void; reject: (error: unknown) => void }

export interface CoalescingWriter<T> {
  write: (key: string, value: T) => Promise<void>;
  /** Number of keys with a write waiting or in flight (for tests/diagnostics). */
  pendingCount: () => number;
}

export const createCoalescingWriter = <T>(
  send: (key: string, body: string) => Promise<void>,
  options: { delayMs?: number; serialize?: (value: T) => string } = {}
): CoalescingWriter<T> => {
  const delayMs = options.delayMs ?? 750;
  const serialize = options.serialize ?? ((value: T) => JSON.stringify(value));
  const pending = new Map<string, { value: T; waiters: Waiter[] }>();
  const inFlight = new Set<string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const lastWritten = new Map<string, string>();

  const schedule = (key: string) => {
    if (inFlight.has(key)) return; // flushed when the current write finishes
    const existing = timers.get(key);
    if (existing) clearTimeout(existing);
    timers.set(key, setTimeout(() => { void flush(key); }, delayMs));
  };

  const flush = async (key: string) => {
    timers.delete(key);
    const entry = pending.get(key);
    if (!entry) return;
    pending.delete(key);
    inFlight.add(key);
    try {
      let body: string | null = serialize(entry.value);
      const signature = textSignature(body);
      if (lastWritten.get(key) !== signature) {
        await send(key, body);
        lastWritten.set(key, signature);
      }
      body = null;
      entry.waiters.forEach(waiter => waiter.resolve());
    } catch (error) {
      entry.waiters.forEach(waiter => waiter.reject(error));
    } finally {
      inFlight.delete(key);
      if (pending.has(key)) schedule(key);
    }
  };

  return {
    write: (key, value) => new Promise<void>((resolve, reject) => {
      const entry = pending.get(key);
      if (entry) {
        entry.value = value;
        entry.waiters.push({ resolve, reject });
      } else {
        pending.set(key, { value, waiters: [{ resolve, reject }] });
      }
      schedule(key);
    }),
    pendingCount: () => new Set([...pending.keys(), ...inFlight]).size,
  };
};
