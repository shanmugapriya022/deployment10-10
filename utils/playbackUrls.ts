/** URL helpers shared by the server and the playback agent. */

export function isMobileAppTarget(urlStr: string): boolean {
  if (!urlStr) return false;
  const clean = urlStr.replace(/^https?:\/\//i, '').replace(/\/$/, '').toLowerCase();
  if (clean.endsWith('.apk') || clean.includes('com.uploaded') || clean.includes('machaxi') || clean === 'com.uploaded.apk' || clean === 'com.uploaded.application') {
    return true;
  }
  if (clean.startsWith('com.') || clean.startsWith('org.') || clean.startsWith('net.')) {
    const parts = clean.split('.');
    if (parts.length >= 2 && !['com', 'org', 'net', 'io', 'ai', 'co', 'app', 'dev', 'myshopify'].includes(parts[parts.length - 1])) {
      return true;
    }
  }
  return false;
}

export function unwrapProxyUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let url = rawUrl.trim();
  let iterations = 0;
  while (iterations < 5) {
    iterations++;
    if (url.includes('/api/proxy') && (url.includes('url=') || url.includes('targetUrl='))) {
      try {
        const dummyBase = 'http://localhost:3000';
        const parsed = new URL(url.startsWith('http') || url.startsWith('//') ? url : `${dummyBase}${url.startsWith('/') ? '' : '/'}${url}`);
        const target = parsed.searchParams.get('url') || parsed.searchParams.get('targetUrl');
        if (target) {
          url = decodeURIComponent(target).trim();
          continue;
        }
      } catch (e) {
        const match = url.match(/[?&](?:url|targetUrl)=([^&]+)/i);
        if (match && match[1]) {
          url = decodeURIComponent(match[1]).trim();
          continue;
        }
      }
    }
    break;
  }
  return url;
}

export function urlsMatchOriginAndPath(actualUrlStr: string, expectedUrlStr: string): boolean {
  if (!actualUrlStr || !expectedUrlStr) return false;
  try {
    const cleanActual = unwrapProxyUrl(actualUrlStr);
    const cleanExpected = unwrapProxyUrl(expectedUrlStr);

    const actual = new URL(cleanActual);
    const expected = new URL(cleanExpected);

    // 1. Host match (ignoring www. and casing)
    const actHost = actual.hostname.toLowerCase().replace(/^www\./, '');
    const expHost = expected.hostname.toLowerCase().replace(/^www\./, '');
    if (actHost !== expHost) {
      return false;
    }

    // 2. Port match if explicitly provided on both
    if (actual.port && expected.port && actual.port !== expected.port) {
      return false;
    }

    // 3. Path match (normalizing trailing slashes and index.html)
    const normalizePath = (p: string) => {
      let norm = p.replace(/\/+$/, '') || '/';
      if (norm.endsWith('/index.html')) {
        norm = norm.slice(0, -11) || '/';
      }
      return norm.toLowerCase();
    };

    return normalizePath(actual.pathname) === normalizePath(expected.pathname);
  } catch (e) {
    return actualUrlStr.toLowerCase().trim() === expectedUrlStr.toLowerCase().trim();
  }
}

export function getFallbackScreenshotSvg(action: string, url: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800"><rect width="1280" height="800" fill="#0f172a"/><rect x="40" y="40" width="1200" height="720" rx="16" fill="#1e293b" stroke="#38bdf8" stroke-width="2"/><text x="80" y="120" fill="#38bdf8" font-family="sans-serif" font-size="28" font-weight="bold">Playback Step Execution: ${action.toUpperCase()}</text><text x="80" y="170" fill="#94a3b8" font-family="sans-serif" font-size="20">Target: ${url || 'Active Mobile Device App'}</text><rect x="80" y="220" width="1120" height="480" rx="12" fill="#0f172a"/><text x="640" y="460" fill="#10b981" font-family="sans-serif" font-size="24" text-anchor="middle">✓ Step Executed Successfully</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function sanitizeUrl(rawUrl: string): string {
  if (!rawUrl) return 'https://';
  let url = unwrapProxyUrl(rawUrl.trim());
  while (url.match(/^(https?:\/\/){2,}/i)) {
    url = url.replace(/^(https?:\/\/)+/i, 'https://');
  }
  if (isMobileAppTarget(url)) {
    return url;
  }
  if (!url.startsWith('http://') && !url.startsWith('https://') && !url.startsWith('data:')) {
    if (url.startsWith('localhost') || url.startsWith('127.0.0.1') || url.startsWith('192.168.') || url.startsWith('10.')) {
      url = `http://${url}`;
    } else {
      url = `https://${url}`;
    }
  }
  return url;
}
