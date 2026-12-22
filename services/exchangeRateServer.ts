// INR per USD, fetched on the server and cached. Used to price USD orders
// (live pricing) and to show an approximate USD value next to INR prices.

export interface ExchangeRate {
  inrPerUsd: number;
  updatedAt: number;
  source: 'live' | 'cached' | 'fallback';
}

type FetchLike = (url: string, init?: any) => Promise<{ ok: boolean; json: () => Promise<any> }>;

export interface RateStore {
  load: () => Promise<{ inrPerUsd: number; updatedAt: number } | null>;
  save: (rate: { inrPerUsd: number; updatedAt: number }) => Promise<void>;
}

const REFRESH_MS = 6 * 60 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;
const validRate = (rate: unknown): rate is number => typeof rate === 'number' && Number.isFinite(rate) && rate > 10 && rate < 500;

export const createExchangeRateProvider = (options: {
  url?: string;
  fetchImpl?: FetchLike;
  store?: RateStore;
  now?: () => number;
}) => {
  const url = options.url || process.env.EXCHANGE_RATE_URL || 'https://open.er-api.com/v6/latest/USD';
  const fetchImpl = options.fetchImpl || (fetch as any);
  const now = options.now || Date.now;
  let cached: { inrPerUsd: number; updatedAt: number } | null = null;
  let lastAttempt = 0;
  let inFlight: Promise<void> | null = null;

  const refresh = async () => {
    lastAttempt = now();
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
      const data = response.ok ? await response.json() : null;
      const rate = Number(data?.rates?.INR);
      if (!validRate(rate)) throw new Error('No INR rate in response.');
      cached = { inrPerUsd: rate, updatedAt: now() };
      await options.store?.save(cached).catch(() => {});
    } catch (error: any) {
      console.warn('[ExchangeRate] Refresh failed:', error?.message || error);
      if (!cached && options.store) {
        const stored = await options.store.load().catch(() => null);
        if (stored && validRate(stored.inrPerUsd)) cached = stored;
      }
    }
  };

  /** Never throws. Falls back to the last saved rate, then to the configured fallback. */
  const get = async (fallbackInrPerUsd: number): Promise<ExchangeRate> => {
    const stale = !cached || now() - cached.updatedAt > REFRESH_MS;
    if (stale && now() - lastAttempt > (cached ? RETRY_MS : 0)) {
      inFlight = inFlight || refresh().finally(() => { inFlight = null; });
      await inFlight;
    }
    if (cached) return { ...cached, source: now() - cached.updatedAt > REFRESH_MS ? 'cached' : 'live' };
    return { inrPerUsd: fallbackInrPerUsd, updatedAt: 0, source: 'fallback' };
  };

  return { get };
};
