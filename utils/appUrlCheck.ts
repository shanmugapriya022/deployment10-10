/**
 * Application URL validation for AI test case generation: the URL must be
 * well-formed and must answer over HTTP, so an unreachable or mistyped URL is
 * reported to the user instead of being copied into generated test steps.
 */
export interface AppUrlCheckResult {
  ok: boolean;
  normalizedUrl: string;
  /** Format is fine but reachability could not be checked from the server (private/local host). */
  skipped?: boolean;
  status?: number;
  error?: string;
}

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[?::1\]?$)/i;

/** Format-only validation; usable in the browser. */
export const validateAppUrlFormat = (raw: string): AppUrlCheckResult => {
  const input = String(raw || '').trim();
  if (!input) return { ok: false, normalizedUrl: '', error: 'Enter the application URL.' };
  if (/\s/.test(input)) {
    return { ok: false, normalizedUrl: input, error: `"${input}" is not a valid URL: it contains spaces.` };
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, normalizedUrl: input, error: `"${input}" is not a valid URL. Use a full address such as https://app.example.com.` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, normalizedUrl: input, error: `Only http:// and https:// application URLs are supported (got ${parsed.protocol}).` };
  }
  const host = parsed.hostname;
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[');
  if (isIp && !host.startsWith('[') && host.split('.').some(part => Number(part) > 255)) {
    return { ok: false, normalizedUrl: parsed.toString(), error: `"${host}" is not a valid IP address.` };
  }
  if (!isIp && host !== 'localhost') {
    const labels = host.split('.');
    const tld = labels[labels.length - 1] || '';
    const labelsValid = labels.every(label => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
    if (labels.length < 2 || !labelsValid || !/^[a-z]{2,63}$|^xn--[a-z0-9-]+$/i.test(tld)) {
      return { ok: false, normalizedUrl: parsed.toString(), error: `"${host}" is not a valid domain name. Check the application URL for typos.` };
    }
  }
  return { ok: true, normalizedUrl: parsed.toString() };
};

const describeNetworkError = (err: any, host: string): string => {
  const code = String(err?.cause?.code || err?.code || '').toUpperCase();
  const message = String(err?.message || '');
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError' || /timed? ?out/i.test(message)) {
    return `The application URL did not respond within the time limit. Check that ${host} is online and publicly reachable.`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || /getaddrinfo/i.test(message)) {
    return `The application URL could not be reached: the domain "${host}" does not exist or cannot be resolved.`;
  }
  if (code === 'ECONNREFUSED') return `The application URL refused the connection. Check that ${host} is running.`;
  if (code === 'ECONNRESET' || code === 'EPIPE') return `The connection to ${host} was closed unexpectedly. Please retry.`;
  if (/CERT|SSL|TLS/i.test(code) || /certificate|ssl|tls/i.test(message)) {
    return `The application URL has an invalid or untrusted HTTPS certificate (${host}).`;
  }
  return `The application URL could not be reached (${message || code || 'network error'}).`;
};

/**
 * Format check plus an HTTP probe (server side). Any HTTP answer below 500
 * other than 404/410 counts as reachable: login pages and bot protection
 * commonly return 401/403 for an anonymous request.
 */
export const checkAppUrlReachable = async (
  raw: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}
): Promise<AppUrlCheckResult> => {
  const format = validateAppUrlFormat(raw);
  if (!format.ok) return format;
  const url = new URL(format.normalizedUrl);
  if (PRIVATE_HOST.test(url.hostname)) {
    return { ok: true, normalizedUrl: format.normalizedUrl, skipped: true };
  }
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs ?? 10000;
  const probe = async (method: 'HEAD' | 'GET') => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchImpl(format.normalizedUrl, {
        method,
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AutomatiQA-URL-Check/1.0)', Accept: 'text/html,*/*' }
      });
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    let response = await probe('HEAD');
    // Some servers reject HEAD; confirm with GET before reporting an error.
    if (response.status === 405 || response.status === 501 || response.status >= 400) {
      try { await response.body?.cancel(); } catch {}
      response = await probe('GET');
    }
    try { await response.body?.cancel(); } catch {}
    const status = response.status;
    if (status === 404 || status === 410) {
      return { ok: false, normalizedUrl: format.normalizedUrl, status, error: `The application URL returned "page not found" (HTTP ${status}). Check the path in the URL.` };
    }
    if (status >= 500) {
      return { ok: false, normalizedUrl: format.normalizedUrl, status, error: `The application URL is not available: the server returned HTTP ${status}.` };
    }
    return { ok: true, normalizedUrl: format.normalizedUrl, status };
  } catch (err: any) {
    return { ok: false, normalizedUrl: format.normalizedUrl, error: describeNetworkError(err, url.hostname) };
  }
};
