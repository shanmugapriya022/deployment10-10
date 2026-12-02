import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPayloadRecords,
  assemblePayloads,
  payloadSignature,
  restoreScriptPayloads,
  SILENT_TRUNCATION_LENGTH,
} from '../utils/scriptPayload';

const full = 'export const step = true;\n'.repeat(1000);
const payload = { content: full, files: [{ path: 'tests/a.spec.ts', content: full }, { path: 'pages/A.ts', content: 'export class A {}' }] };

test('payload round-trips through chunk records and rejects incomplete sets', () => {
  const signature = payloadSignature(payload);
  const records = buildPayloadRecords('suite/1', payload, signature, 10_000);
  assert.ok(records.chunks.length > 1);
  assert.ok(!records.manifest.docId.includes('/'));
  const all = [records.manifest.data, ...records.chunks.map(chunk => chunk.data)];
  assert.deepEqual(assemblePayloads(all).get('suite/1'), payload);
  assert.equal(assemblePayloads(all.slice(0, -1)).size, 0);
});

test('a trimmed copy is never stored as a payload', () => {
  assert.equal(payloadSignature({ content: 'abc... [trimmed for Firestore]', files: [] }), '');
});

test('restores marker-trimmed, silently cut and skeleton copies', () => {
  const payloads = new Map([['s1', payload], ['s2', payload], ['s3', payload]]);
  const [marker, silent, skeleton] = restoreScriptPayloads([
    { id: 's1', content: `${full.slice(0, 1000)}... [trimmed for Firestore]`, files: payload.files },
    { id: 's2', content: full.slice(0, SILENT_TRUNCATION_LENGTH), files: payload.files },
    { id: 's3', files: [{ path: 'tests/a.spec.ts' } as any, { path: 'pages/A.ts' } as any] },
  ], payloads) as any[];
  assert.equal(marker.content, full);
  assert.equal(silent.content, full);
  assert.equal(skeleton.content, full);
  assert.equal(skeleton.files[0].content, full);
});

test('never reverts intentional edits (shorter code or a removed file)', () => {
  const edited = { id: 's1', content: full.slice(0, 1234), files: [{ path: 'tests/a.spec.ts', content: full.slice(0, 1234) }] };
  const [result] = restoreScriptPayloads([edited], new Map([['s1', payload]]));
  assert.equal(result, edited);
});

test('unrecoverable trimmed scripts lose the marker and are flagged', () => {
  const [result] = restoreScriptPayloads([
    { id: 'legacy', content: 'abc... [trimmed for Firestore]', files: [], description: 'Suite… [trimmed in Firestore recovery copy]' } as any,
  ], new Map()) as any[];
  assert.equal(result.content, 'abc');
  assert.equal(result.description, 'Suite');
  assert.equal(result.contentIncomplete, true);
});
