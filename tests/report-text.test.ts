import test from 'node:test';
import assert from 'node:assert/strict';
import { isTrimmedReportText, replaceTrimMarker, INCOMPLETE_REPORT_NOTE } from '../utils/reportText';

const trimmed = 'CRITICAL LOCATION & COORDINATES INSTRUCTION | Exact UI Change Ne... [trimmed for Firestore]';

test('the storage marker is replaced by a plain note', () => {
  const shown = replaceTrimMarker(trimmed);
  assert.doesNotMatch(shown, /trimmed for Firestore/i);
  assert.ok(shown.startsWith('CRITICAL LOCATION & COORDINATES INSTRUCTION | Exact UI Change Ne…'));
  assert.ok(shown.includes(INCOMPLETE_REPORT_NOTE));
});

test('text stays recognisable as incomplete after the note replaced the marker', () => {
  assert.equal(isTrimmedReportText(trimmed), true);
  assert.equal(isTrimmedReportText(replaceTrimMarker(trimmed)), true);
  assert.equal(isTrimmedReportText('A complete report.'), false);
});

test('complete text is unchanged', () => {
  assert.equal(replaceTrimMarker('# Report\nAll good.'), '# Report\nAll good.');
  assert.equal(replaceTrimMarker(undefined as any), '');
});
