import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isProjectDocumentPath,
  protectProjectDocumentWrite,
  enforceProjectMergeOptions,
  isDocumentTooLargeError,
  documentTooLargeError,
  DOCUMENT_TOO_LARGE_CODE,
} from '../utils/projectDocumentGuard';

test('only top-level project documents are guarded', () => {
  assert.equal(isProjectDocumentPath('projects/8pRqudsm96Tdy1TfIHYi'), true);
  assert.equal(isProjectDocumentPath('projects/abc/folders/f1'), false);
  assert.equal(isProjectDocumentPath('users/a@b.com'), false);
  assert.equal(isProjectDocumentPath('project_plans/abc'), false);
});

test('project writes are always merged, other writes keep their options', () => {
  assert.deepEqual(enforceProjectMergeOptions('projects/p1', { merge: false }), { merge: true });
  assert.deepEqual(enforceProjectMergeOptions('projects/p1', undefined), { merge: true });
  assert.deepEqual(enforceProjectMergeOptions('users/u1', { merge: false }), { merge: false });
  assert.equal(enforceProjectMergeOptions('ragChunks/x', undefined), undefined);
});

test('identity and access fields can never be blanked', () => {
  const safe = protectProjectDocumentWrite('projects/p1', {
    name: '   ', ownerEmail: '', allocatedUserEmails: [], projectRoles: null, scenarios: [], updatedAt: 'now',
  });
  assert.deepEqual(safe, { scenarios: [], updatedAt: 'now' });
});

test('the UI fallback (document ID shown as name) is never saved as the name', () => {
  assert.deepEqual(protectProjectDocumentWrite('projects/8Vmmadoxmf0xlmfSMZ3f', { name: '8Vmmadoxmf0xlmfSMZ3f', x: 1 }), { x: 1 });
});

test('real values and partial updates pass through unchanged', () => {
  const data = { name: 'Vodafone', ownerEmail: 'owner@company.com', allocatedUserEmails: ['a@company.com'], userStories: [{ id: 's1' }] };
  assert.deepEqual(protectProjectDocumentWrite('projects/p1', data), data);
  const partial = { userStories: [], userStoriesCount: 0 };
  assert.deepEqual(protectProjectDocumentWrite('projects/p1', partial), partial);
  const other = { name: '', ownerEmail: '' };
  assert.equal(protectProjectDocumentWrite('users/u1', other), other);
});

test('only the real Firestore size error is treated as "document too large"', () => {
  assert.equal(isDocumentTooLargeError(new Error('Document cannot be written because its size (1,250,112 bytes) exceeds the maximum allowed size of 1,048,576 bytes.')), true);
  assert.equal(isDocumentTooLargeError(new Error('Invalid page size')), false);
  assert.equal(isDocumentTooLargeError(new Error('The request payload size is fine but the network failed')), false);
  const error: any = documentTooLargeError('projects/p1', new Error('x'));
  assert.equal(error.code, DOCUMENT_TOO_LARGE_CODE);
  assert.match(error.message, /kept unchanged/);
});
