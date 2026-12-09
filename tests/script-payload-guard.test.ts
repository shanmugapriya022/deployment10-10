import test from 'node:test';
import assert from 'node:assert/strict';
import { fillMissingCode, isHollowPayload, restoreScriptPayloads } from '../utils/scriptPayload';

const stored = {
  content: '',
  files: [
    { path: 'pom.xml', content: '<project>…</project>' },
    { path: 'src/main/java/pages/BasePage.java', content: 'public class BasePage {}' },
    { path: 'old/Removed.java', content: 'class Removed {}' },
  ],
};

test('a copy with only file names is recognised as hollow', () => {
  assert.equal(isHollowPayload({ content: '', files: [{ path: 'a.java', content: '' }, { path: 'b.java', content: '  ' }] }), true);
  assert.equal(isHollowPayload({ content: '', files: [{ path: 'a.java', content: 'class A {}' }] }), false);
  assert.equal(isHollowPayload({ content: '', files: [] }), false);
});

test('missing code is filled from the stored payload; newer code and removals are kept', () => {
  const incoming = {
    content: '',
    files: [
      { path: 'pom.xml', content: '' },
      { path: 'src/main/java/pages/BasePage.java', content: 'public class BasePage { /* refined */ }' },
    ],
  };
  const merged = fillMissingCode(incoming, stored);
  assert.deepEqual(merged.files, [
    { path: 'pom.xml', content: '<project>…</project>' },
    { path: 'src/main/java/pages/BasePage.java', content: 'public class BasePage { /* refined */ }' },
  ]);
});

test('a hollow copy over a stored payload becomes the stored code, never empty files', () => {
  const hollow = { content: '', files: stored.files.slice(0, 2).map(f => ({ path: f.path, content: '' })) };
  const merged = fillMissingCode(hollow, stored);
  assert.equal(isHollowPayload(merged), false);
  assert.equal(merged.files[1].content, 'public class BasePage {}');
  assert.equal(isHollowPayload(fillMissingCode(hollow, undefined)), true);
});

test('placeholder comments do not count as code', () => {
  const placeholder = '/* POM Suite with 3 files. Preserved in files array. */';
  assert.equal(isHollowPayload({ content: placeholder, files: [{ path: 'a.ts', content: '' }] }), true);
  const merged = fillMissingCode({ content: placeholder, files: [] }, { content: 'Full suite overview…', files: [] });
  assert.equal(merged.content, 'Full suite overview…');
  const [restored] = restoreScriptPayloads([{ id: 's', content: placeholder, files: [] }], new Map([['s', { content: 'Full suite overview…', files: [] }]]));
  assert.equal(restored.content, 'Full suite overview…');
  // A real one-line comment is still code.
  assert.equal(isHollowPayload({ content: '/* login helper */', files: [{ path: 'a.ts', content: '' }] }), false);
});

test('scripts whose code exists nowhere are flagged instead of showing empty editors', () => {
  const [script] = restoreScriptPayloads([{ id: 's1', content: '', files: [{ path: 'pom.xml', content: '' }] }], new Map());
  assert.equal((script as any).contentIncomplete, true);
  const [restored] = restoreScriptPayloads([{ id: 's1', content: '', files: [{ path: 'pom.xml', content: '' }] }], new Map([['s1', stored]]));
  assert.equal(restored.files![0].content, '<project>…</project>');
  assert.equal((restored as any).contentIncomplete, undefined);
});
