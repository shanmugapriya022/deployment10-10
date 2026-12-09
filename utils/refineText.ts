/** Most characters kept in the AI Test Cases "Refine Instructions" box. */
export const REFINE_INSTRUCTIONS_LIMIT = 5000;

/**
 * Inserts pasted text at the cursor (replacing any selection). Line endings
 * are normalised and text past the limit is cut, so the caller can tell the
 * user instead of the browser dropping the paste silently.
 */
export const insertRefineText = (
  current: string,
  pasted: string,
  selectionStart: number,
  selectionEnd: number,
  limit: number = REFINE_INSTRUCTIONS_LIMIT
): { value: string; truncated: boolean; caret: number } => {
  const text = String(pasted || '').replace(/\r\n?/g, '\n');
  const start = Math.max(0, Math.min(selectionStart, current.length));
  const end = Math.max(start, Math.min(selectionEnd, current.length));
  const before = current.slice(0, start);
  const after = current.slice(end);
  const room = Math.max(0, limit - before.length - after.length);
  const inserted = text.slice(0, room);
  return {
    value: `${before}${inserted}${after}`,
    truncated: inserted.length < text.length,
    caret: before.length + inserted.length
  };
};
