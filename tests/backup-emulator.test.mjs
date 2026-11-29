import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'FIRESTORE_EMULATOR_HOST must point to a local Firebase Emulator.');
assert.ok(process.env.FIREBASE_AUTH_EMULATOR_HOST, 'FIREBASE_AUTH_EMULATOR_HOST must point to a local Firebase Emulator.');
assert.ok(process.env.FIREBASE_STORAGE_EMULATOR_HOST || process.env.STORAGE_EMULATOR_HOST, 'Storage emulator host must be configured.');

const sourceProjectId = 'demo-automatiqa';
const backupProjectId = 'demo-automatiqa-backup';
const restoreProjectId = 'demo-automatiqa-restore';
assert.ok(sourceProjectId.startsWith('demo-') && backupProjectId.startsWith('demo-') && restoreProjectId.startsWith('demo-'));

Object.assign(process.env, {
  PRIMARY_PROJECT_ID: sourceProjectId,
  PRIMARY_DATABASE_ID: 'source-backup-test',
  PRIMARY_DATABASE_LOCATION: 'emulator-local',
  BACKUP_PROJECT_ID: backupProjectId,
  BACKUP_DATABASE_ID: '(default)',
  BACKUP_DATABASE_LOCATION: 'emulator-local',
  PRIMARY_BUCKET: `${sourceProjectId}.firebasestorage.app`,
  BACKUP_BUCKET: `${backupProjectId}.firebasestorage.app`,
  BACKUP_RETENTION_DAYS: '30',
  ENABLE_BACKUP_REPLICATION: 'false'
});

const tempDirectory = await fs.mkdtemp(path.join(root, '.tmp-backup-emulator-'));
const bundlePath = path.join(tempDirectory, 'backupReplicationService.cjs');
const requireFromTest = createRequire(import.meta.url);
let sourceApp;
let backupApp;
let restoreApp;

try {
  await build({
    entryPoints: [path.join(root, 'services/backupReplicationService.ts')],
    outfile: bundlePath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    logLevel: 'silent'
  });
  const { runFullReplication, restoreBackupSnapshot } = requireFromTest(bundlePath);

  sourceApp = initializeApp({ projectId: sourceProjectId }, 'server-primary-backup-source');
  backupApp = initializeApp({ projectId: backupProjectId }, 'server-independent-backup');
  restoreApp = initializeApp({ projectId: restoreProjectId }, 'backup-emulator-restore-target');
  const sourceDb = getFirestore(sourceApp, 'source-backup-test');
  const backupDb = getFirestore(backupApp, '(default)');
  const restoreDb = getFirestore(restoreApp, 'restore-test-db');
  const sourceAuth = getAuth(sourceApp);
  const backupAuth = getAuth(backupApp);
  const restoreAuth = getAuth(restoreApp);
  const sourceBucketName = `${sourceProjectId}.firebasestorage.app`;
  const backupBucketName = `${backupProjectId}.firebasestorage.app`;
  const restoreBucketName = `${restoreProjectId}.firebasestorage.app`;
  const sourceBucket = getStorage(sourceApp).bucket(sourceBucketName);
  const backupBucket = getStorage(backupApp).bucket(backupBucketName);
  const restoreBucket = getStorage(restoreApp).bucket(restoreBucketName);

  await sourceDb.collection('backup_fixture').doc('fixture-1').set({ marker: 'source-one' });
  await sourceDb.collection('backup_fixture').doc('fixture-1').collection('children').doc('child-1').set({ marker: 'nested-source' });
  await sourceDb.collection('backup_fixture').doc('fixture-2').set({ marker: 'source-two' });

  await sourceAuth.createUser({ uid: 'backup-emulator-user-existing', email: 'existing@backup-emulator.invalid', password: 'local-only-test-password', displayName: 'Source Existing User' });
  await sourceAuth.createUser({ uid: 'backup-emulator-user-missing', email: 'missing@backup-emulator.invalid', password: 'local-only-test-password', displayName: 'Source Missing User' });
  await sourceAuth.setCustomUserClaims('backup-emulator-user-missing', { emulatorTest: true });

  await sourceBucket.file('reports/existing.json').save(Buffer.from('{"source":"original"}'), { resumable: false, metadata: { contentType: 'application/json', metadata: { fixture: 'source' } } });
  await sourceBucket.file('reports/new.json').save(Buffer.from('{"source":"new"}'), { resumable: false, metadata: { contentType: 'application/json' } });

  const retentionRuns = [
    { id: 'old_retention_run_a', daysOld: 45 },
    { id: 'old_retention_run_b', daysOld: 44 },
    { id: 'old_retention_run_c', daysOld: 43 }
  ];
  for (const oldRun of retentionRuns) {
    const snapshotRoot = `backup_${oldRun.id}_retention`;
    const runRef = backupDb.collection('backup_runs').doc(oldRun.id);
    const startedAt = new Date(Date.now() - oldRun.daysOld * 24 * 60 * 60 * 1000).toISOString();
    await runRef.set({ runId: oldRun.id, status: 'success', startedAt });
    await runRef.collection('collections').doc('fixture').set({ sourceRootCollection: 'backup_fixture', snapshotRoot, status: 'success' });
    await runRef.collection('auth_users').doc('old-user').set({ uid: 'old-user' });
    await runRef.collection('storage_failures').doc('old-failure').set({ objectPath: 'old.json' });
    await backupDb.collection(snapshotRoot).doc('old-doc').set({ old: true });
    await backupBucket.file(`backup_snapshots/${oldRun.id}/old.json`).save(Buffer.from('old'), { resumable: false });
  }

  const replication = await runFullReplication();
  assert.equal(replication.status, 'success', `replication failed: ${JSON.stringify(replication)}`);
  assert.equal(replication.firestore.documentsCopied, 3, 'copies all top-level fixture documents');
  assert.equal(replication.auth.processed, 2, 'copies all Auth users');
  assert.equal(replication.storage.objectsCopied, 2, 'copies all source Storage objects');

  const runRef = backupDb.collection('backup_runs').doc(replication.runId);
  const manifest = await runRef.collection('collections').where('sourceRootCollection', '==', 'backup_fixture').get();
  assert.equal(manifest.size, 1, 'writes a root-collection snapshot manifest');
  const snapshotRoot = manifest.docs[0].data().snapshotRoot;
  assert.equal((await backupDb.collection(snapshotRoot).doc('fixture-1').get()).data().marker, 'source-one');
  assert.equal((await backupDb.collection(snapshotRoot).doc('fixture-1').collection('children').doc('child-1').get()).data().marker, 'nested-source');
  assert.equal((await backupAuth.getUser('backup-emulator-user-missing')).customClaims.emulatorTest, true);
  assert.ok(await backupBucket.file(`backup_snapshots/${replication.runId}/reports/new.json`).exists().then(result => result[0]));

  await restoreDb.collection('backup_fixture').doc('fixture-1').set({ marker: 'keep-destination-value' });
  await restoreAuth.createUser({ uid: 'backup-emulator-user-existing', email: 'existing@restore-emulator.invalid', password: 'local-only-test-password', displayName: 'Keep Destination User' });
  await restoreBucket.file('reports/existing.json').save(Buffer.from('{"destination":"keep"}'), { resumable: false });

  const restoreConfirmation = `RESTORE ${restoreProjectId}/restore-test-db INTO BUCKET ${restoreBucketName}`;
  const restored = await restoreBackupSnapshot(replication.runId, restoreProjectId, 'restore-test-db', restoreBucketName, restoreConfirmation);
  assert.equal(restored.status, 'success', `restore failed: ${JSON.stringify(restored)}`);
  assert.ok(restored.documentsSkippedExisting >= 1, 'preserves an existing destination Firestore document');
  assert.equal((await restoreDb.collection('backup_fixture').doc('fixture-1').get()).data().marker, 'keep-destination-value');
  assert.equal((await restoreDb.collection('backup_fixture').doc('fixture-2').get()).data().marker, 'source-two');
  assert.equal((await restoreDb.collection('backup_fixture').doc('fixture-1').collection('children').doc('child-1').get()).data().marker, 'nested-source');
  assert.equal((await restoreAuth.getUser('backup-emulator-user-existing')).displayName, 'Keep Destination User');
  assert.equal((await restoreAuth.getUser('backup-emulator-user-missing')).displayName, 'Source Missing User');
  assert.equal((await restoreBucket.file('reports/existing.json').download())[0].toString(), '{"destination":"keep"}');
  assert.equal((await restoreBucket.file('reports/new.json').download())[0].toString(), '{"source":"new"}');

  await Promise.all(retentionRuns.map(async oldRun => {
    const oldRunRef = backupDb.collection('backup_runs').doc(oldRun.id);
    const state = (await oldRunRef.get()).data().retentionStatus;
    if (oldRun.id === 'old_retention_run_c') assert.notEqual(state, 'expired', 'retention keeps the two newest successful runs including the current run');
    else {
      assert.equal(state, 'expired', `${oldRun.id} expires after the successful replacement run`);
      const oldSnapshotRoot = `backup_${oldRun.id}_retention`;
      assert.equal((await backupDb.collection(oldSnapshotRoot).doc('old-doc').get()).exists, false);
      assert.equal((await backupBucket.file(`backup_snapshots/${oldRun.id}/old.json`).exists())[0], false);
    }
    return state;
  }));

  console.log('Local Firebase Emulator integration passed: Firestore recursion, Auth copy, Storage checksums, create-missing-only restore, and snapshot retention.');
} finally {
  for (const app of [sourceApp, backupApp, restoreApp]) {
    if (app) await app.delete().catch(() => {});
  }
  await fs.rm(tempDirectory, { recursive: true, force: true });
}
