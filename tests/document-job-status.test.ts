import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The job store writes to <cwd>/data, so run it in a temporary folder.
process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'aq-jobs-')));
const service = import('../services/largeFileTestCaseService');

const hasUndefined = (value: any): boolean => value === undefined ||
  (value !== null && typeof value === 'object' && Object.values(value).some(hasUndefined));

/** Minimal Firestore stand-in: rejects undefined values and documents over the limit. */
const fakeDb = (stored: Map<string, any>, chunks: any[] = [], maxSize = Infinity) => ({
  collection: () => ({
    doc: (id: string) => ({
      set: async (data: any) => {
        if (hasUndefined(data)) throw new Error('Cannot use "undefined" as a Firestore value');
        if (JSON.stringify(data).length > maxSize) throw new Error('exceeds the maximum allowed size');
        stored.set(id, { ...stored.get(id), ...data });
      },
      get: async () => ({ exists: stored.has(id), data: () => ({ ...stored.get(id) }) }),
      collection: () => ({ orderBy: () => ({ get: async () => ({ docs: chunks.map(chunk => ({ data: () => chunk })) }) }) })
    })
  })
});
const job = (jobId: string, extra: any = {}): any => ({
  jobId, projectId: 'p', userId: 'u', fileId: 'f', fileName: 'BRD.docx', feature: 'AI_TEST_CASES', status: 'PROCESSING',
  totalChunks: 1, completedChunks: 0, failedChunks: 0, idempotencyKey: jobId, creditDeducted: false,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...extra
});
const done = { status: 'COMPLETED', updatedAt: '2026-01-01T00:02:00.000Z' };

test('a finished job is saved as completed when the credit record has an empty field', async () => {
  const { saveJobRecord } = await service;
  const stored = new Map<string, any>();
  const db = fakeDb(stored);
  await saveJobRecord(db, job('job_a'));
  await saveJobRecord(db, job('job_a', { ...done, mergedScenarios: [{ title: 'A' }], creditResult: { logRecord: { id: 'l', outputType: undefined } } }));
  assert.equal(stored.get('job_a').status, 'COMPLETED');
  assert.deepEqual(stored.get('job_a').mergedScenarios, [{ title: 'A' }]);
});

test('results too large for one record are rebuilt from the saved sections', async () => {
  const { saveJobRecord, getJobRecord } = await service;
  const stored = new Map<string, any>();
  const db = fakeDb(stored, [{ results: [{ title: 'Login' }] }, { results: [{ title: 'Logout' }] }], 1500);
  await saveJobRecord(db, job('job_b', { ...done, mergedScenarios: [{ title: 'x'.repeat(5000) }] }));
  assert.equal(stored.get('job_b').status, 'COMPLETED');
  // Another server has no local copy of this job.
  stored.set('job_b_other', { ...stored.get('job_b'), jobId: 'job_b_other' });
  const read = await getJobRecord(db, 'job_b_other');
  assert.deepEqual(read?.mergedScenarios?.map(s => s.title), ['Login', 'Logout']);
});

test('a newer state on this server wins over an older saved one', async () => {
  const { saveJobRecord, getJobRecord } = await service;
  const stored = new Map<string, any>([['job_c', job('job_c')]]);
  const db = fakeDb(stored, [], 0);
  await saveJobRecord(db, job('job_c', { ...done, mergedScenarios: [{ title: 'A' }] }));
  assert.equal((await getJobRecord(db, 'job_c'))?.status, 'COMPLETED');
});
