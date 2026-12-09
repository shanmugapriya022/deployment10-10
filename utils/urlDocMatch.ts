/**
 * Detects an App URL that belongs to a different application than the
 * requirement document (for example a banking site with an e-commerce PRD),
 * so test cases are not generated from mismatched inputs without the user
 * being told.
 */
export interface UrlPageSummary {
  url: string;
  title?: string;
  headings?: string[];
  buttons?: string[];
  inputs?: string[];
  textSnippets?: string[];
}

export interface UrlDocMatchVerdict {
  sameApplication: boolean;
  confidence: number;
  reason: string;
}

const list = (values: unknown, max: number) =>
  (Array.isArray(values) ? values : [])
    .map(value => (typeof value === 'string' ? value : typeof value === 'object' && value ? String((value as any).text || (value as any).label || (value as any).name || '') : ''))
    .map(value => value.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, max);

export const buildUrlDocMatchPrompt = (page: UrlPageSummary, documentExcerpt: string, documentName: string): string => `You check whether a web application and a requirements document describe the SAME product.

WEB APPLICATION (captured live from the App URL):
- URL: ${page.url}
- Page title: ${page.title || '(none)'}
- Headings: ${list(page.headings, 12).join(' | ') || '(none)'}
- Buttons/links: ${list(page.buttons, 20).join(' | ') || '(none)'}
- Input fields: ${list(page.inputs, 15).join(' | ') || '(none)'}
- Visible text: ${list(page.textSnippets, 15).join(' | ').slice(0, 2500) || '(none)'}

REQUIREMENTS DOCUMENT "${documentName}" (beginning):
${documentExcerpt.slice(0, 8000)}

Decide whether the document's requirements are about this web application (same product, domain and features).
- A login or landing page of the described product counts as the same application.
- Generic pages (a login form only) are NOT evidence of a mismatch on their own; only report a mismatch when the product, domain or features clearly differ.
Return JSON: {"sameApplication": boolean, "confidence": number between 0 and 1, "reason": "one short sentence naming what the site is and what the document describes"}`;

export const parseUrlDocMatchVerdict = (rawText: string): UrlDocMatchVerdict | null => {
  let text = String(rawText || '').trim();
  if (text.startsWith('```')) text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    const parsed = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] || text);
    if (typeof parsed?.sameApplication !== 'boolean') return null;
    const confidence = Math.max(0, Math.min(1, Number(parsed.confidence)));
    return {
      sameApplication: parsed.sameApplication,
      confidence: Number.isFinite(confidence) ? confidence : 0,
      reason: String(parsed.reason || '').trim().slice(0, 400)
    };
  } catch {
    return null;
  }
};

/** Only a confident mismatch interrupts generation; uncertain results proceed. */
export const isConfidentMismatch = (verdict: UrlDocMatchVerdict | null): boolean =>
  Boolean(verdict && !verdict.sameApplication && verdict.confidence >= 0.7);
