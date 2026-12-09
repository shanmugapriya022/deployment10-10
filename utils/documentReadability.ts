// Shared (browser + server) checks that an uploaded requirements document
// actually contains readable text. Generating test cases from a corrupted or
// binary file must stop with an error instead of letting the AI invent content.

export const DOCUMENT_UNREADABLE_CODE = 'DOCUMENT_UNREADABLE';

export class UnreadableDocumentError extends Error {
  readonly code = DOCUMENT_UNREADABLE_CODE;
  constructor(fileName: string, reason: string) {
    super(unreadableDocumentMessage(fileName, reason));
    this.name = 'UnreadableDocumentError';
  }
}

export const unreadableDocumentMessage = (fileName: string, reason: string) =>
  `"${fileName || 'The document'}" could not be read: the file ${reason}. Please upload a valid, uncorrupted requirements document.`;

export const isUnreadableDocumentError = (error: unknown): boolean =>
  (error as any)?.code === DOCUMENT_UNREADABLE_CODE || (error as any)?.name === 'UnreadableDocumentError';

const SAMPLE_SIZE = 20000;
const MAX_GARBAGE_RATIO = 0.05;
const MIN_LETTERS = 10;

/**
 * Returns why `text` is not usable document content, or null when it is.
 * Binary data decoded as text shows up as replacement characters (U+FFFD)
 * and control characters; real documents contain almost none.
 */
export function getUnreadableTextReason(text: string | null | undefined): string | null {
  const content = String(text || '');
  if (!content.trim()) return 'contains no readable text';

  const sample = content.slice(0, SAMPLE_SIZE);
  let garbage = 0;
  for (let index = 0; index < sample.length; index++) {
    const code = sample.charCodeAt(index);
    const isControl = code < 32 && code !== 9 && code !== 10 && code !== 13;
    if (code === 0xfffd || isControl) garbage++;
  }
  if (garbage / sample.length > MAX_GARBAGE_RATIO) return 'appears to be corrupted or is not a text document';

  const letters = (sample.match(/\p{L}/gu) || []).length;
  if (letters < MIN_LETTERS) return 'does not contain enough readable text';
  return null;
}

/** Throws UnreadableDocumentError when `text` is not usable document content. */
export function assertReadableDocumentText(text: string | null | undefined, fileName: string): void {
  const reason = getUnreadableTextReason(text);
  if (reason) throw new UnreadableDocumentError(fileName, reason);
}
