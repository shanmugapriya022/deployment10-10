import assert from 'node:assert/strict';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { applyChange, copyAll, hasRemoval, metaRef, restoreMissing } from './mirror.js';

assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Run only against the Firestore emulator.');
const source = getFirestore(initializeApp({ projectId: 'demo-mirror-source' }, 'source'));
const backup = getFirestore(initializeApp({ projectId: 'demo-mirror-backup' }, 'backup'));

const at = seconds => new Timestamp(1_800_000_000 + seconds, 0);
const state = (data, seconds) => ({ data, updateTime: at(seconds) });
const change = (path, before, after, seconds) => applyChange(backup, { path, before, after, changedAt: at(seconds) });
const read = async path => (await backup.doc(path).get()).data();
const versions = async path => (await metaRef(backup, path).collection('versions').get()).docs.map(d => d.data());

// Removal detection
assert.equal(hasRemoval({ a: 1 }, { a: 2, b: 3 }), false);
assert.equal(hasRemoval({ l: [{ id: 1 }, { id: 2 }] }, { l: [{ id: 2 }, { id: 1 }] }), false, 'reordering is not removal');
assert.equal(hasRemoval({ l: [{ id: 1 }, { id: 2 }] }, { l: [{ id: 1 }, { id: 3 }] }), true, 'replaced item');
assert.equal(hasRemoval({ l: [{ id: 1, t: [{ id: 9 }] }] }, { l: [{ id: 1, t: [] }] }), true, 'nested test case');
assert.equal(hasRemoval({ a: 'x' }, {}), true);
assert.equal(hasRemoval({ a: 'x' }, { a: '' }), true);
assert.equal(hasRemoval({ t: at(1) }, { t: at(2) }), false);

// Create and edit are copied; a test case removed by an edit is kept as a version
const v1 = state({ name: 'P', scenarios: [{ id: 's1' }, { id: 's2' }] }, 1);
const v2 = state({ name: 'P2', scenarios: [{ id: 's1' }] }, 2);
await change('projects/p', null, v1, 1);
await change('projects/p', v1, v2, 2);
assert.deepEqual(await read('projects/p'), v2.data);
assert.deepEqual(await versions('projects/p'), [v1.data]);

// Late and repeated events do not bring back older data or add versions
await change('projects/p', null, v1, 1);
await change('projects/p', v1, v2, 2);
assert.deepEqual(await read('projects/p'), v2.data);
assert.equal((await versions('projects/p')).length, 1);

// Delete keeps the data and records when it happened; a late edit does not clear that
await change('projects/p', v2, null, 3);
await change('projects/p', v1, v2, 2);
assert.deepEqual(await read('projects/p'), v2.data);
assert.ok((await metaRef(backup, 'projects/p').get()).data().deletedAt.isEqual(at(3)));

// Delete arriving before the edits still leaves the final state
await change('projects/q', v2, null, 3);
await change('projects/q', null, v1, 1);
assert.deepEqual(await read('projects/q'), v2.data);

// Re-creating a document clears its deleted mark
await change('projects/q', null, state({ name: 'again' }, 4), 4);
assert.equal((await metaRef(backup, 'projects/q').get()).data().deletedAt, null);

// Full copy includes subcollections and documents under missing parents, and can be repeated
await source.doc('projects/full').set({ name: 'full', when: at(5), ref: source.doc('users/u') });
await source.doc('projects/full/ui_screenshots/one').set({ image: 'x' });
await source.doc('projects/ghost/ui_screenshots/two').set({ image: 'y' });
assert.deepEqual(await copyAll(source, backup), { checked: 3, copied: 3 });
assert.deepEqual(await copyAll(source, backup), { checked: 3, copied: 0 }, 'a second run skips copied documents');
assert.equal((await read('projects/full')).name, 'full');
assert.deepEqual(await read('projects/full/ui_screenshots/one'), { image: 'x' });
assert.deepEqual(await read('projects/ghost/ui_screenshots/two'), { image: 'y' });

// Restore brings back missing documents only
await source.doc('projects/full').delete();
await source.doc('projects/full/ui_screenshots/one').set({ image: 'newer' });
const result = await restoreMissing(backup, source, 'projects/full');
assert.deepEqual(result, { restored: ['projects/full'], alreadyPresent: ['projects/full/ui_screenshots/one'] });
assert.equal((await source.doc('projects/full').get()).data().name, 'full');
assert.equal((await source.doc('projects/full/ui_screenshots/one').get()).data().image, 'newer');

console.log('Backup mirror tests passed.');
