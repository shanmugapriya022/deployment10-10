/**
 * Helpers for report text that older saves shortened to fit the Firestore
 * project document (marked "... [trimmed for Firestore]").
 */

const TRIM_MARKER = /\s*(?:\.\.\.|…)\s*\[(?:trimmed|truncated) for Firestore\]/gi;

export const INCOMPLETE_REPORT_NOTE = 'The rest of this older report was not saved when it was created, so only the part above is available.';

/** True for text that is a shortened copy: the storage marker or the note that replaced it. */
export const isTrimmedReportText = (value: unknown): boolean =>
  typeof value === 'string' && (new RegExp(TRIM_MARKER.source, 'i').test(value) || value.includes(INCOMPLETE_REPORT_NOTE));

/** Replaces the internal storage marker with a plain note for readers. */
export const replaceTrimMarker = (value: string): string =>
  String(value ?? '').replace(TRIM_MARKER, `…\n\n> _${INCOMPLETE_REPORT_NOTE}_`);
