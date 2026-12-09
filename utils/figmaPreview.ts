export const FIGMA_PREVIEW_UNAVAILABLE =
  'Could not get the design image from Figma. Please try again. If it still fails, check that the link is correct and shared as "Anyone with the link can view", or export the frame as PNG and upload it with the Screenshot option.';

export const isFigmaUrl = (url: string): boolean => {
  try {
    const { protocol, hostname } = new URL(url);
    return /^https?:$/.test(protocol) && (hostname === 'figma.com' || hostname.endsWith('.figma.com'));
  } catch {
    return false;
  }
};

const decodeHtml = (text: string) => text
  .replace(/&#x([0-9a-f]{1,5});/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#(\d{1,6});/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Reads the title and preview image link from a Figma page. Figma writes the link HTML-encoded. */
export const readFigmaPage = (html: string): { title: string; imageUrl: string } => {
  const meta = (name: string) => {
    const tag = (html.match(/<meta\s[^>]*>/gi) || []).find(item => new RegExp(`(?:property|name)=["']${name}["']`, 'i').test(item));
    return decodeHtml(tag?.match(/content="([^"]*)"|content='([^']*)'/i)?.slice(1).find(Boolean) || '').trim();
  };
  const title = decodeHtml(html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || '') || meta('og:title');
  const imageUrl = [meta('og:image'), meta('twitter:image')].find(url => /^https:\/\//i.test(url) && !url.includes('default_preview')) || '';
  return { title: title.replace(/\s*(?:\||–|-)\s*Figma\s*$/, '').trim(), imageUrl };
};

/** Returns the design preview, or a null screenshot when Figma does not give one. Error pages are never used as the design. */
export const fetchFigmaPreview = async (url: string, fetcher: typeof fetch = fetch): Promise<{ title: string; screenshot: string | null }> => {
  const page = await fetcher(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8'
    },
    signal: AbortSignal.timeout(10000)
  });
  if (!page.ok) return { title: '', screenshot: null };
  const { title, imageUrl } = readFigmaPage(await page.text());
  if (!imageUrl) return { title, screenshot: null };
  const image = await fetcher(imageUrl, { signal: AbortSignal.timeout(8000) });
  const type = image.headers.get('content-type') || '';
  if (!image.ok || !type.startsWith('image/')) return { title, screenshot: null };
  return { title, screenshot: `data:${type};base64,${Buffer.from(await image.arrayBuffer()).toString('base64')}` };
};
