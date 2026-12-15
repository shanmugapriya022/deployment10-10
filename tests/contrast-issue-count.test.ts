import test from 'node:test';
import assert from 'node:assert/strict';
import { contrastIssueCountLabel } from '../utils/contrastIssueCount';

test('a contrast image with UI issues shows both counts, matching the report (5 contrast, 3 UI)', () => {
  assert.deepEqual(contrastIssueCountLabel(8, 3, true), { short: '5 + 3 UI', badge: '5 CONTRAST + 3 UI ISSUES' });
});

test('a contrast-only image shows the contrast count alone', () => {
  assert.deepEqual(contrastIssueCountLabel(5, 3, false), { short: '5', badge: '5 CONTRAST ISSUES' });
  assert.deepEqual(contrastIssueCountLabel(4, 0, true), { short: '4', badge: '4 CONTRAST ISSUES' });
});

test('counts never go negative for older saved reports', () => {
  assert.deepEqual(contrastIssueCountLabel(2, 5, true), { short: '0 + 2 UI', badge: '0 CONTRAST + 2 UI ISSUES' });
  assert.deepEqual(contrastIssueCountLabel(0, 0, true), { short: '0', badge: '0 CONTRAST ISSUES' });
});
