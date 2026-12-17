import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keepStoredCode, mayBeShortened, payloadSignature, restoreScriptPayloads, SILENT_TRUNCATION_LENGTH } from '../utils/scriptPayload';

const full = Array.from({ length: 400 }, (_, i) => `await page.click('#button-${i}');`).join('\n');
const stored = { content: full, files: [{ path: 'pages/a.ts', content: full }, { path: 'pages/b.ts', content: 'const b = 1;' }] };
const cut = full.slice(0, SILENT_TRUNCATION_LENGTH);

test('saving a silently cut copy keeps the complete stored code', () => {
  const incoming = { content: cut, files: [{ path: 'pages/a.ts', content: cut }, { path: 'pages/b.ts', content: 'const b = 2;' }] };
  assert.equal(mayBeShortened(incoming), true);
  const saved = keepStoredCode(incoming, stored);
  assert.equal(saved.content, full);
  assert.equal(saved.files[0].content, full);
  assert.equal(saved.files[1].content, 'const b = 2;', 'a real edit in another file is kept');
});

test('real edits that shorten code are saved', () => {
  const edited = { content: full.slice(0, 1234), files: [{ path: 'pages/a.ts', content: full.slice(0, 1234) }] };
  assert.equal(mayBeShortened(edited), false);
  assert.deepEqual(keepStoredCode(edited, stored), edited);
});

test('a copy flagged incomplete never replaces longer stored code', () => {
  const incoming = { content: full.slice(0, 1000), files: [] };
  assert.equal(mayBeShortened(incoming, true), true);
  assert.equal(keepStoredCode(incoming, stored, true).content, full);
});

test('a marked cut is refused when saving and repaired when loading', () => {
  const marked = { id: 's', content: `${cut}... [trimmed for Firestore]`, files: [{ path: 'pages/a.ts', content: `${cut}... [trimmed for Firestore]` }] };
  assert.equal(payloadSignature(marked), '');
  const [restored] = restoreScriptPayloads([marked], new Map([['s', stored]]));
  assert.equal(restored.content, full);
  assert.equal(restored.files[0].content, full);
});

test('the project document marks every script it has to cut', () => {
  const service = readFileSync(new URL('../services/projectService.ts', import.meta.url), 'utf8');
  const ultra = service.slice(service.indexOf('export const pruneProjectDataUltra'));
  assert.match(ultra, /script\.content = markCut/);
  assert.match(ultra, /file\.content = markCut/);
});
