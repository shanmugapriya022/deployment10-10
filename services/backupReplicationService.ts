import crypto from 'crypto';
import { initializeApp, getApps, type App } from 'firebase-admin/app';
import { getFirestore, FieldPath, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getStorage as getAdminStorage } from 'firebase-admin/storage';
import firebaseConfig from '../firebase-applet-config.json';
import { resolveBackupConfiguration, validateRestoreConfirmation } from './backupConfiguration';

const LOCK_PATH = 'backup_control/replication_lock';
const RUNS_COLLECTION = 'backup_runs';
const LOCK_LEASE_MS = 2 * 60 * 1000;
const LOCK_HEARTBEAT_MS = 30 * 1000;
const PAGE_SIZE = 100;
const WRITE_BATCH_SIZE = 200;
const MAX_RETRIES = 5;

type BackupInstances = {
  sourceDb: Firestore;
  backupDb: Firestore;
  sourceAuth: Auth;
  backupAuth: Auth;
  sourceProjectId: string;
  sourceDatabaseId: string;
  sourceDatabaseLocation: string;
  backupProjectId: string;
  backupDatabaseId: string;
  backupDatabaseLocation: string;
  retentionDays: number;
};

type AuthSyncResult = { processed: number; created: number; updated: number; errors: number };
type FirestoreSyncResult = {
  rootCollections: number;
  documentsCopied: number;
  subcollectionsCopied: number;
  failedCollections: string[];
  errors: number;
};
type StorageSyncResult = { objectsCopied: number; errors: number; failedObjects: string[]; status: 'success' | 'failed' | 'not_configured' };

let localReplicationRunning = false;

function readRequiredConfig() {
  return resolveBackupConfiguration(process.env, firebaseConfig as any);
}

function getAdminInstances(): BackupInstances {
  const config = readRequiredConfig();
  const apps = getApps();
  const sourceApp: App = apps.find(app => app.name === 'server-primary-backup-source') || initializeApp({ projectId: config.sourceProjectId }, 'server-primary-backup-source');
  const backupApp: App = apps.find(app => app.name === 'server-independent-backup') || initializeApp({ projectId: config.backupProjectId }, 'server-independent-backup');

  // Application Default Credentials are used on Cloud Run. No service-account
  // JSON is loaded from disk, environment values, or frontend configuration.
  return {
    sourceDb: getFirestore(sourceApp, config.sourceDatabaseId),
    backupDb: getFirestore(backupApp, config.backupDatabaseId),
    sourceAuth: getAuth(sourceApp),
    backupAuth: getAuth(backupApp),
    ...config
  };
}

function errorCode(error: any): string {
  return String(error?.code || error?.status || '').toLowerCase();
}

function isRetryable(error: any): boolean {
  const code = errorCode(error);
  const message = String(error?.message || '').toLowerCase();
  return ['4', '8', '10', '13', '14', '429', '500', '502', '503', '504', 'aborted', 'deadline-exceeded', 'resource-exhausted', 'unavailable', 'internal'].includes(code) ||
    ['unavailable', 'deadline exceeded', 'resource exhausted', 'temporarily'].some(part => message.includes(part));
}

async function withRetry<T>(label: string, operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= MAX_RETRIES || !isRetryable(error)) throw error;
      const delayMs = Math.min(8000, 300 * (2 ** attempt)) + Math.floor(Math.random() * 250);
      console.warn(`[BackupReplication] Retrying ${label} after transient failure (attempt ${attempt + 1}/${MAX_RETRIES}).`);
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
}

function snapshotCollectionName(runId: string, rootCollection: string): string {
  const shortRunId = runId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const rootHash = crypto.createHash('sha256').update(rootCollection).digest('hex').slice(0, 12);
  return `backup_${shortRunId}_${rootHash}`;
}

async function acquireDistributedLock(instances: BackupInstances, runId: string): Promise<{ acquired: boolean; sequence?: number }> {
  const lockRef = instances.backupDb.doc(LOCK_PATH);
  return instances.backupDb.runTransaction(async transaction => {
    const snapshot = await transaction.get(lockRef);
    const current = snapshot.data() || {};
    const now = Date.now();
    if (current.status === 'running' && Number(current.leaseExpiresAt || 0) > now) return { acquired: false };
    const sequence = Number(current.sequence || 0) + 1;
    transaction.set(lockRef, {
      status: 'running', runId, sequence,
      leaseExpiresAt: now + LOCK_LEASE_MS,
      startedAt: new Date(now).toISOString(),
      sourceProjectId: instances.sourceProjectId,
      sourceDatabaseId: instances.sourceDatabaseId
    });
    return { acquired: true, sequence };
  });
}

async function renewDistributedLock(instances: BackupInstances, runId: string, sequence: number): Promise<void> {
  const lockRef = instances.backupDb.doc(LOCK_PATH);
  const renewed = await instances.backupDb.runTransaction(async transaction => {
    const snapshot = await transaction.get(lockRef);
    const data = snapshot.data() || {};
    if (data.runId !== runId || data.sequence !== sequence || data.status !== 'running') return false;
    transaction.update(lockRef, { leaseExpiresAt: Date.now() + LOCK_LEASE_MS });
    return true;
  });
  if (!renewed) throw new Error('Backup lock was lost; stopping this run to prevent conflicting writes.');
}

async function releaseDistributedLock(instances: BackupInstances, runId: string, sequence: number, status: string): Promise<void> {
  const lockRef = instances.backupDb.doc(LOCK_PATH);
  await instances.backupDb.runTransaction(async transaction => {
    const snapshot = await transaction.get(lockRef);
    const data = snapshot.data() || {};
    if (data.runId !== runId || data.sequence !== sequence) return;
    transaction.update(lockRef, { status, leaseExpiresAt: 0, finishedAt: new Date().toISOString() });
  });
}

/**
 * Copy every root collection and recursively traverse every document's child
 * collections into a run-specific namespace. Source deletions are never
 * mirrored, and each run writes to a fresh namespace so an older run cannot
 * overwrite a newer snapshot.
 */
async function copyFirestoreSnapshot(instances: BackupInstances, runId: string, ensureLock: () => void = () => {}): Promise<FirestoreSyncResult> {
  const result: FirestoreSyncResult = { rootCollections: 0, documentsCopied: 0, subcollectionsCopied: 0, failedCollections: [], errors: 0 };
  const runRef = instances.backupDb.collection(RUNS_COLLECTION).doc(runId);
  const rootCollections = await withRetry('listing root collections', () => instances.sourceDb.listCollections());
  result.rootCollections = rootCollections.length;

  for (const rootCollection of rootCollections) {
    ensureLock();
    const snapshotRoot = snapshotCollectionName(runId, rootCollection.id);
    const rootManifestId = crypto.createHash('sha256').update(rootCollection.id).digest('hex');
    const stateRef = runRef.collection('collections').doc(rootManifestId);
    const collectionResult = { documentsCopied: 0, subcollectionsCopied: 0 };
    try {
      const visitCollection = async (sourceCollection: any): Promise<void> => {
        let cursor: any = null;
        while (true) {
          ensureLock();
          let pageQuery: any = sourceCollection.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
          if (cursor) pageQuery = pageQuery.startAfter(cursor);
          const page = await withRetry<any>(`reading ${sourceCollection.path}`, () => pageQuery.get());
          ensureLock();
          if (page.empty) break;

          for (let offset = 0; offset < page.docs.length; offset += WRITE_BATCH_SIZE) {
            const batch = instances.backupDb.batch();
            const docs = page.docs.slice(offset, offset + WRITE_BATCH_SIZE);
            for (const sourceDoc of docs) {
              const pathParts = sourceDoc.ref.path.split('/');
              const relativePath = pathParts.slice(1).join('/');
              const targetRef = instances.backupDb.doc(`${snapshotRoot}/${relativePath}`);
              batch.set(targetRef, sourceDoc.data());
            }
            await withRetry(`writing snapshot page for ${sourceCollection.path}`, () => batch.commit());
            ensureLock();
            collectionResult.documentsCopied += docs.length;
          }

          cursor = page.docs[page.docs.length - 1];
          for (const sourceDoc of page.docs) {
            const children = await withRetry<any[]>(`listing child collections of ${sourceDoc.ref.path}`, () => sourceDoc.ref.listCollections());
            for (const child of children) {
              collectionResult.subcollectionsCopied++;
              await visitCollection(child);
            }
          }
          await runRef.set({
            lastCheckpoint: {
              sourceCollectionPath: sourceCollection.path,
              lastDocumentId: cursor.id,
              documentsCopied: collectionResult.documentsCopied,
              updatedAt: new Date().toISOString()
            }
          }, { merge: true });
        }
      };

      await visitCollection(rootCollection);
      result.documentsCopied += collectionResult.documentsCopied;
      result.subcollectionsCopied += collectionResult.subcollectionsCopied;
      await stateRef.set({
        status: 'success', sourceRootCollection: rootCollection.id, snapshotRoot, documentsCopied: collectionResult.documentsCopied,
        subcollectionsCopied: collectionResult.subcollectionsCopied, completedAt: new Date().toISOString()
      });
    } catch (error: any) {
      result.errors++;
      result.failedCollections.push(rootCollection.id);
      await stateRef.set({
        status: 'failed', sourceRootCollection: rootCollection.id, snapshotRoot, documentsCopied: collectionResult.documentsCopied,
        subcollectionsCopied: collectionResult.subcollectionsCopied,
        error: String(error?.message || 'Collection copy failed').slice(0, 500),
        failedAt: new Date().toISOString()
      }, { merge: true });
      console.error(`[BackupReplication] Collection copy failed: ${rootCollection.id}`, error?.message || error);
    }
  }
  return result;
}

/** Full paginated Auth sync. Missing source users are never deleted at target. */
async function copyAuthUsers(instances: BackupInstances, runId: string, ensureLock: () => void = () => {}): Promise<AuthSyncResult> {
  const result: AuthSyncResult = { processed: 0, created: 0, updated: 0, errors: 0 };
  const authSnapshots = instances.backupDb.collection(RUNS_COLLECTION).doc(runId).collection('auth_users');
  let pageToken: string | undefined;
  do {
    ensureLock();
    const page = await withRetry('listing Auth users', () => instances.sourceAuth.listUsers(1000, pageToken));
    ensureLock();
    for (const user of page.users) {
      ensureLock();
      result.processed++;
      try {
        const record: any = {
          email: user.email,
          emailVerified: user.emailVerified,
          displayName: user.displayName,
          photoURL: user.photoURL,
          phoneNumber: user.phoneNumber,
          disabled: user.disabled,
          customClaims: user.customClaims || {}
        };
        Object.keys(record).forEach(key => record[key] === undefined && delete record[key]);
        const authMetadata = Object.fromEntries(Object.entries({
            creationTime: user.metadata.creationTime,
            lastSignInTime: user.metadata.lastSignInTime,
            lastRefreshTime: user.metadata.lastRefreshTime,
            tokensValidAfterTime: user.tokensValidAfterTime
        }).filter(([, value]) => value !== undefined));
        await withRetry('saving versioned Auth user metadata', () => authSnapshots.doc(user.uid).set({ uid: user.uid, record, metadata: authMetadata }));
        try {
          const { customClaims, ...profile } = record;
          await withRetry('updating backup Auth user profile', () => instances.backupAuth.updateUser(user.uid, profile));
          result.updated++;
        } catch (error: any) {
          if (error?.code !== 'auth/user-not-found') throw error;
          await withRetry('creating backup Auth user', () => instances.backupAuth.createUser({ ...record, uid: user.uid }));
          result.created++;
        }
        await withRetry('updating backup Auth custom claims', () => instances.backupAuth.setCustomUserClaims(user.uid, record.customClaims));
      } catch (error: any) {
        result.errors++;
        console.warn(`[BackupReplication] Auth account copy failed (code ${errorCode(error) || 'unknown'}).`);
      }
    }
    pageToken = page.pageToken;
  } while (pageToken);
  return result;
}

/** Versioned, one-way server-side Storage copy. Source objects are never changed or deleted. */
async function copyStorageSnapshot(instances: BackupInstances, runId: string, ensureLock: () => void = () => {}): Promise<StorageSyncResult> {
  const result: StorageSyncResult = { objectsCopied: 0, errors: 0, failedObjects: [], status: 'success' };
  const sourceBucketName = String(process.env.PRIMARY_BUCKET || (firebaseConfig as any).storageBucket || '').trim();
  const backupBucketName = String(process.env.BACKUP_BUCKET || '').trim();
  if (!sourceBucketName || !backupBucketName) {
    result.status = 'not_configured';
    return result;
  }

  const sourceBucket = getAdminStorage(getApps().find(app => app.name === 'server-primary-backup-source')!).bucket(sourceBucketName);
  const backupBucket = getAdminStorage(getApps().find(app => app.name === 'server-independent-backup')!).bucket(backupBucketName);
  let pageToken: string | undefined;
  do {
    ensureLock();
    const [files, nextQuery] = await withRetry('listing Storage objects', () => sourceBucket.getFiles({
      autoPaginate: false,
      maxResults: PAGE_SIZE,
      pageToken
    }));
    pageToken = (nextQuery as any)?.pageToken;

    for (const sourceFile of files) {
      ensureLock();
      const destinationPath = `backup_snapshots/${runId}/${sourceFile.name}`;
      const destinationFile = backupBucket.file(destinationPath);
      try {
        const [sourceMetadata] = await withRetry('reading Storage object metadata', () => sourceFile.getMetadata());
        const copyOptions: any = {
          metadata: Object.fromEntries(Object.entries({
            contentType: sourceMetadata.contentType,
            contentDisposition: sourceMetadata.contentDisposition,
            contentEncoding: sourceMetadata.contentEncoding,
            contentLanguage: sourceMetadata.contentLanguage,
            cacheControl: sourceMetadata.cacheControl,
            metadata: { ...(sourceMetadata.metadata || {}), backupSourcePath: sourceFile.name, backupRunId: runId }
          }).filter(([, value]) => value !== undefined)),
          preconditionOpts: { ifGenerationMatch: 0 }
        };
        try {
          await withRetry('copying a Storage object', () => sourceFile.copy(destinationFile, copyOptions));
        } catch (copyError: any) {
          // A retry after a successful object copy can meet the create-only
          // precondition. Validate and count the existing run-scoped copy.
          if (Number(copyError?.code) !== 412) throw copyError;
        }
        const [destinationMetadata] = await withRetry('validating a Storage object copy', () => destinationFile.getMetadata());
        const checksumMismatch = (sourceMetadata.md5Hash && destinationMetadata.md5Hash !== sourceMetadata.md5Hash) ||
          (sourceMetadata.crc32c && destinationMetadata.crc32c !== sourceMetadata.crc32c);
        if (checksumMismatch || String(destinationMetadata.size) !== String(sourceMetadata.size)) {
          throw new Error(`Integrity check failed for Storage object ${sourceFile.name}.`);
        }
        result.objectsCopied++;
      } catch (error: any) {
        result.errors++;
        result.status = 'failed';
        result.failedObjects.push(sourceFile.name);
        const failureId = crypto.createHash('sha256').update(sourceFile.name).digest('hex');
        await instances.backupDb.collection(RUNS_COLLECTION).doc(runId).collection('storage_failures').doc(failureId).set({
          objectPath: sourceFile.name,
          error: String(error?.message || 'unknown error').slice(0, 500),
          failedAt: new Date().toISOString()
        }).catch(() => {});
        console.warn(`[BackupReplication] Storage object copy failed (record ${failureId.slice(0, 12)}, code ${errorCode(error) || 'unknown'}).`);
      }
    }
  } while (pageToken);
  return result;
}

/** Expire snapshot payloads only after a fully successful newer run; keep two good restore points. */
async function expireOldSnapshots(instances: BackupInstances, currentRunId: string): Promise<{ retentionDays: number; snapshotsExpired: number; errors: number }> {
  const result = { retentionDays: instances.retentionDays, snapshotsExpired: 0, errors: 0 };
  const cutoff = Date.now() - instances.retentionDays * 24 * 60 * 60 * 1000;
  const runs: any[] = [];
  let cursor: any = null;
  while (true) {
    let pageQuery: any = instances.backupDb.collection(RUNS_COLLECTION).orderBy('startedAt', 'desc').limit(PAGE_SIZE);
    if (cursor) pageQuery = pageQuery.startAfter(cursor);
    const page = await withRetry<any>('listing backup retention candidates', () => pageQuery.get());
    if (page.empty) break;
    runs.push(...page.docs);
    cursor = page.docs[page.docs.length - 1];
    if (page.docs.length < PAGE_SIZE) break;
  }
  const keepSuccessfulRuns = new Set(runs.filter(run => run.data()?.status === 'success' && !run.data()?.retentionStatus)
    .slice(0, 2).map(run => run.id));
  const backupApp = getApps().find(app => app.name === 'server-independent-backup');
  const bucketName = String(process.env.BACKUP_BUCKET || '').trim();
  const bucket = bucketName && backupApp ? getAdminStorage(backupApp).bucket(bucketName) : null;

  for (const runDoc of runs) {
    if (runDoc.id === currentRunId || keepSuccessfulRuns.has(runDoc.id)) continue;
    const runData = runDoc.data() || {};
    const startedAt = Date.parse(String(runData.startedAt || ''));
    if (!Number.isFinite(startedAt) || startedAt >= cutoff || runData.retentionStatus === 'expired') continue;
    try {
      await runDoc.ref.set({ retentionStatus: 'expiring', retentionStartedAt: new Date().toISOString() }, { merge: true });
      const manifest = await runDoc.ref.collection('collections').get();
      for (const entry of manifest.docs) {
        const snapshotRoot = String(entry.data()?.snapshotRoot || '');
        if (!snapshotRoot.startsWith(`backup_${runDoc.id}_`)) throw new Error('Invalid run snapshot path in retention manifest.');
        await withRetry(`expiring Firestore snapshot for run ${runDoc.id}`, () => instances.backupDb.recursiveDelete(instances.backupDb.collection(snapshotRoot)));
      }
      await withRetry(`expiring Auth metadata for run ${runDoc.id}`, () => instances.backupDb.recursiveDelete(runDoc.ref.collection('auth_users')));
      await withRetry(`expiring Storage failure metadata for run ${runDoc.id}`, () => instances.backupDb.recursiveDelete(runDoc.ref.collection('storage_failures')));
      if (bucket) {
        await withRetry(`expiring Storage snapshot for run ${runDoc.id}`, () => bucket.deleteFiles({ prefix: `backup_snapshots/${runDoc.id}/`, force: true }));
      }
      await runDoc.ref.set({ retentionStatus: 'expired', snapshotExpiredAt: new Date().toISOString() }, { merge: true });
      result.snapshotsExpired++;
    } catch (error: any) {
      result.errors++;
      await runDoc.ref.set({ retentionStatus: 'cleanup_failed', retentionError: String(error?.message || 'Cleanup failed').slice(0, 300) }, { merge: true }).catch(() => {});
      console.warn(`[BackupReplication] Retention cleanup failed for run ${runDoc.id}:`, error?.message || error);
    }
  }
  return result;
}

async function syncFirestoreCollections(): Promise<FirestoreSyncResult> {
  const instances = getAdminInstances();
  return copyFirestoreSnapshot(instances, `manual_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`);
}

export async function runFullReplication(): Promise<any> {
  if (localReplicationRunning) return { status: 'already_running' };
  localReplicationRunning = true;
  let instances: BackupInstances | null = null;
  let runId = '';
  let sequence = 0;
  let lostLockError: Error | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  try {
    instances = getAdminInstances();
    runId = `${Date.now()}_${crypto.randomUUID().slice(0, 12)}`;
    const lock = await acquireDistributedLock(instances, runId);
    if (!lock.acquired || !lock.sequence) return { status: 'already_running' };
    sequence = lock.sequence;

    const runRef = instances.backupDb.collection(RUNS_COLLECTION).doc(runId);
    const startedAt = new Date().toISOString();
    await runRef.set({
      runId, sequence, status: 'running', startedAt,
      sourceProjectId: instances.sourceProjectId, sourceDatabaseId: instances.sourceDatabaseId,
      sourceDatabaseLocation: instances.sourceDatabaseLocation,
      backupProjectId: instances.backupProjectId, backupDatabaseId: instances.backupDatabaseId,
      backupDatabaseLocation: instances.backupDatabaseLocation,
      mode: 'primary_to_backup'
    });
    heartbeat = setInterval(() => {
      if (instances) void renewDistributedLock(instances, runId, sequence).catch(error => {
        lostLockError = new Error('Backup lock was lost; this run will stop before further copies.');
        console.error('[BackupReplication] Distributed lock renewal failed:', error?.message || error);
      });
    }, LOCK_HEARTBEAT_MS);
    heartbeat.unref?.();

    const ensureLock = () => { if (lostLockError) throw lostLockError; };
    const authResult = await copyAuthUsers(instances, runId, ensureLock);
    ensureLock();
    const firestoreResult = await copyFirestoreSnapshot(instances, runId, ensureLock);
    ensureLock();
    const storageResult = await copyStorageSnapshot(instances, runId, ensureLock);
    ensureLock();
    const storageConfigured = storageResult.status !== 'not_configured';

    const complete = authResult.errors === 0 && firestoreResult.errors === 0 && storageResult.errors === 0 && storageConfigured;
    const status = complete ? 'success' : 'incomplete';
    const finishedAt = new Date().toISOString();
    const summary: any = {
      runId, sequence, status, startedAt, completedAt: finishedAt,
      sourceProjectId: instances.sourceProjectId, sourceDatabaseId: instances.sourceDatabaseId,
      sourceDatabaseLocation: instances.sourceDatabaseLocation,
      backupProjectId: instances.backupProjectId, backupDatabaseId: instances.backupDatabaseId,
      backupDatabaseLocation: instances.backupDatabaseLocation,
      retentionDays: instances.retentionDays,
      auth: authResult, firestore: firestoreResult,
      authSnapshotComplete: authResult.errors === 0,
      storage: { ...storageResult, failedObjects: storageResult.failedObjects.slice(0, 100), failedObjectCount: storageResult.failedObjects.length },
      durationMs: Date.parse(finishedAt) - Date.parse(startedAt)
    };
    await runRef.set(summary, { merge: true });
    if (complete) {
      await instances.backupDb.runTransaction(async transaction => {
        const latestRef = instances!.backupDb.doc('backup_control/latest_successful');
        const latestSnap = await transaction.get(latestRef);
        const latestSequence = Number(latestSnap.data()?.sequence || 0);
        if (sequence > latestSequence) transaction.set(latestRef, { ...summary, sequence });
      });
      const retention = await expireOldSnapshots(instances, runId);
      summary.retention = retention;
      await runRef.set({ retention }, { merge: true });
      await instances.backupDb.runTransaction(async transaction => {
        const latestRef = instances!.backupDb.doc('backup_control/latest_successful');
        const latestSnap = await transaction.get(latestRef);
        if (Number(latestSnap.data()?.sequence || 0) === sequence) transaction.set(latestRef, { retention }, { merge: true });
      });
    }
    await releaseDistributedLock(instances, runId, sequence, status);
    return summary;
  } catch (error: any) {
    const finishedAt = new Date().toISOString();
    const message = String(error?.message || error || 'Backup failed').slice(0, 1000);
    if (instances && runId) {
      await instances.backupDb.collection(RUNS_COLLECTION).doc(runId).set({
        runId, sequence, status: 'failed', completedAt: finishedAt, error: message
      }, { merge: true }).catch(() => {});
      if (sequence) await releaseDistributedLock(instances, runId, sequence, 'failed').catch(() => {});
    }
    console.error('[BackupReplication] Run failed:', message);
    return { status: 'failed', runId: runId || undefined, error: message, completedAt: finishedAt };
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    localReplicationRunning = false;
  }
}

export async function getBackupStatus(): Promise<any> {
  const enabled = process.env.ENABLE_BACKUP_REPLICATION === 'true';
  try {
    const instances = getAdminInstances();
    const [latestSnap, lockSnap, latestSuccessfulSnap] = await Promise.all([
      instances.backupDb.collection(RUNS_COLLECTION).orderBy('startedAt', 'desc').limit(1).get(),
      instances.backupDb.doc(LOCK_PATH).get(),
      instances.backupDb.doc('backup_control/latest_successful').get()
    ]);
    const latest = latestSnap.empty ? null : latestSnap.docs[0].data();
    const latestSuccessful = latestSuccessfulSnap.data() || null;
    const lock = lockSnap.data() || {};
    return {
      enabled,
      configured: true,
      source: { projectId: instances.sourceProjectId, databaseId: instances.sourceDatabaseId, location: instances.sourceDatabaseLocation },
      destination: { projectId: instances.backupProjectId, databaseId: instances.backupDatabaseId, location: instances.backupDatabaseLocation },
      retentionDays: instances.retentionDays,
      storageConfigured: Boolean(String(process.env.BACKUP_BUCKET || '').trim()),
      schedulerConfigured: Boolean(String(process.env.BACKUP_SCHEDULER_SERVICE_ACCOUNT || '').trim() && String(process.env.BACKUP_SCHEDULER_AUDIENCE || '').trim()),
      currentRun: lock.status === 'running' && Number(lock.leaseExpiresAt || 0) > Date.now() ? { runId: lock.runId, startedAt: lock.startedAt } : null,
      latestAttempt: latest,
      latestSuccessfulRun: latestSuccessful,
      health: latest?.status === 'success' ? 'healthy' : latestSuccessful ? 'degraded' : latest ? 'incomplete' : 'not_run'
    };
  } catch (error: any) {
    return {
      enabled, configured: false, health: 'not_configured',
      error: String(error?.message || error).slice(0, 500)
    };
  }
}

/** Explicit, confirmed merge-restore. Destination-only documents are preserved. */
export async function restoreBackupSnapshot(
  runId: string,
  destinationProjectId: string,
  destinationDatabaseId: string,
  destinationBucketName: string,
  confirmation: string
): Promise<any> {
  validateRestoreConfirmation(destinationProjectId, destinationDatabaseId, destinationBucketName, confirmation);
  if (!runId) throw new Error('A backup run ID is required.');

  const instances = getAdminInstances();
  if (destinationProjectId === instances.backupProjectId) throw new Error('Restore destination cannot be the backup project.');
  if (destinationBucketName === String(process.env.BACKUP_BUCKET || '').trim()) throw new Error('Restore destination bucket cannot be the backup bucket.');
  const runRef = instances.backupDb.collection(RUNS_COLLECTION).doc(runId);
  const runSnapshot = await runRef.get();
  const run = runSnapshot.data();
  if (!runSnapshot.exists || run?.status !== 'success' || run?.retentionStatus) throw new Error('Only an available, fully successful backup run can be restored.');
  if (run?.authSnapshotComplete !== true || run?.storage?.status !== 'success') throw new Error('This run does not contain complete Auth and Storage snapshots.');

  const manifest = await runRef.collection('collections').get();
  if ((!manifest.size && Number(run?.firestore?.rootCollections || 0) > 0) || manifest.docs.some(entry => entry.data()?.status !== 'success')) {
    throw new Error('Backup collection manifest is incomplete; restore was stopped.');
  }
  const targetAppName = `backup-restore-${crypto.createHash('sha256').update(`${destinationProjectId}/${destinationDatabaseId}/${destinationBucketName}`).digest('hex').slice(0, 12)}`;
  const targetApp: App = getApps().find(app => app.name === targetAppName) || initializeApp({ projectId: destinationProjectId }, targetAppName);
  const destinationDb = getFirestore(targetApp, destinationDatabaseId);
  const destinationAuth = getAuth(targetApp);
  const destinationBucket = getAdminStorage(targetApp).bucket(destinationBucketName);
  const backupApp = getApps().find(app => app.name === 'server-independent-backup');
  if (!backupApp) throw new Error('Backup Storage is not initialized.');
  const backupBucket = getAdminStorage(backupApp).bucket(String(process.env.BACKUP_BUCKET || '').trim());
  const restoreId = `restore_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const lock = await acquireDistributedLock(instances, restoreId);
  if (!lock.acquired || !lock.sequence) throw new Error('Another backup or restore operation is currently running.');
  const restoreRef = instances.backupDb.collection('backup_restore_runs').doc(restoreId);
  const startedAt = new Date().toISOString();
  let documentsRestored = 0;
  let documentsSkippedExisting = 0;
  let authUsersRestored = 0;
  let authUsersSkippedExisting = 0;
  let storageObjectsRestored = 0;
  let storageObjectsSkippedExisting = 0;
  let errors = 0;
  let restoreLostLock: Error | null = null;
  const heartbeat = setInterval(() => {
    void renewDistributedLock(instances, restoreId, lock.sequence!).catch(error => {
      restoreLostLock = new Error('Restore lock was lost; the restore is stopping.');
      console.error('[BackupRestore] Distributed lock renewal failed:', error?.message || error);
    });
  }, LOCK_HEARTBEAT_MS);
  heartbeat.unref?.();
  const ensureRestoreLock = () => { if (restoreLostLock) throw restoreLostLock; };

  try {
    await restoreRef.set({
      restoreId, sourceRunId: runId, destinationProjectId, destinationDatabaseId, destinationBucketName,
      mode: 'create_missing_only', status: 'running', startedAt
    });
    for (const entry of manifest.docs) {
      ensureRestoreLock();
      const manifestData = entry.data();
      const sourceRootCollection = String(manifestData.sourceRootCollection || '');
      const snapshotRoot = String(manifestData.snapshotRoot || '');
      if (!sourceRootCollection || !snapshotRoot) throw new Error(`Invalid snapshot manifest for ${entry.id}.`);
      const visit = async (collectionRef: any): Promise<void> => {
        let cursor: any = null;
        while (true) {
          ensureRestoreLock();
          let pageQuery: any = collectionRef.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
          if (cursor) pageQuery = pageQuery.startAfter(cursor);
          const page = await withRetry<any>(`reading snapshot ${collectionRef.path}`, () => pageQuery.get());
          ensureRestoreLock();
          if (page.empty) break;
          for (let offset = 0; offset < page.docs.length; offset += WRITE_BATCH_SIZE) {
            const docs = page.docs.slice(offset, offset + WRITE_BATCH_SIZE);
            const destinations: Array<{ ref: DocumentReference; data: any }> = [];
            for (const snapshotDoc of docs) {
              const relativePath = snapshotDoc.ref.path.split('/').slice(1).join('/');
              destinations.push({ ref: destinationDb.doc(`${sourceRootCollection}/${relativePath}`), data: snapshotDoc.data() });
            }
            const createBatch = destinationDb.batch();
            destinations.forEach(item => createBatch.create(item.ref, item.data));
            try {
              await withRetry('restoring missing Firestore documents', () => createBatch.commit());
              documentsRestored += destinations.length;
            } catch (error: any) {
              if (!['6', 'already-exists', 'already exists'].includes(errorCode(error)) && !String(error?.message || '').toLowerCase().includes('already exists')) throw error;
              const outcomes: boolean[] = [];
              for (let retryOffset = 0; retryOffset < destinations.length; retryOffset += 10) {
                const retryChunk = destinations.slice(retryOffset, retryOffset + 10);
                outcomes.push(...await Promise.all(retryChunk.map(item => destinationDb.runTransaction(async transaction => {
                  const existing = await transaction.get(item.ref);
                  if (existing.exists) return false;
                  transaction.create(item.ref, item.data);
                  return true;
                }))));
              }
              documentsRestored += outcomes.filter(Boolean).length;
              documentsSkippedExisting += outcomes.filter(created => !created).length;
            }
            ensureRestoreLock();
          }
          cursor = page.docs[page.docs.length - 1];
          for (const snapshotDoc of page.docs) {
            for (const child of await withRetry<any[]>(`listing restored child collections`, () => snapshotDoc.ref.listCollections())) {
              await visit(child);
            }
          }
        }
      };
      await visit(instances.backupDb.collection(snapshotRoot));
    }

    // Restore Auth accounts only when absent at the chosen destination. Existing
    // accounts are left untouched to avoid applying stale claims or disabled state.
    const authUsers = runRef.collection('auth_users');
    let authCursor: any = null;
    while (true) {
      ensureRestoreLock();
      let authQuery: any = authUsers.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
      if (authCursor) authQuery = authQuery.startAfter(authCursor);
      const authPage = await withRetry<any>('reading Auth snapshot page', () => authQuery.get());
      if (authPage.empty) break;
      for (const snapshotUser of authPage.docs) {
        ensureRestoreLock();
        const data = snapshotUser.data();
        try {
          await destinationAuth.getUser(data.uid);
          authUsersSkippedExisting++;
        } catch (error: any) {
          if (error?.code !== 'auth/user-not-found') throw error;
          try {
            await withRetry('creating missing Auth account during restore', () => destinationAuth.createUser({ ...data.record, uid: data.uid }));
            authUsersRestored++;
          } catch (createError: any) {
            if (createError?.code === 'auth/uid-already-exists') authUsersSkippedExisting++;
            else throw createError;
          }
        }
      }
      authCursor = authPage.docs[authPage.docs.length - 1];
      if (authPage.docs.length < PAGE_SIZE) break;
    }

    const storagePrefix = `backup_snapshots/${runId}/`;
    let storagePageToken: string | undefined;
    do {
      ensureRestoreLock();
      const [files, nextQuery] = await withRetry('listing backup Storage snapshot objects', () => backupBucket.getFiles({
        autoPaginate: false, maxResults: PAGE_SIZE, pageToken: storagePageToken, prefix: storagePrefix
      }));
      storagePageToken = (nextQuery as any)?.pageToken;
      for (const backupFile of files) {
        ensureRestoreLock();
        const originalPath = backupFile.name.slice(storagePrefix.length);
        if (!originalPath) continue;
        try {
          const destinationFile = destinationBucket.file(originalPath);
          const [destinationExists] = await withRetry('checking destination Storage object before restore', () => destinationFile.exists());
          if (destinationExists) {
            storageObjectsSkippedExisting++;
            continue;
          }
          const [metadata] = await withRetry('reading backup object metadata for restore', () => backupFile.getMetadata());
          const customMetadata = { ...(metadata.metadata || {}) };
          delete customMetadata.backupRunId;
          delete customMetadata.backupSourcePath;
          const options: any = {
            metadata: Object.fromEntries(Object.entries({
              contentType: metadata.contentType,
              contentDisposition: metadata.contentDisposition,
              contentEncoding: metadata.contentEncoding,
              contentLanguage: metadata.contentLanguage,
              cacheControl: metadata.cacheControl,
              metadata: customMetadata
            }).filter(([, value]) => value !== undefined)),
            preconditionOpts: { ifGenerationMatch: 0 }
          };
          try {
            await withRetry('restoring missing Storage object', () => backupFile.copy(destinationFile, options));
            const [restoredMetadata] = await withRetry('validating restored Storage object', () => destinationFile.getMetadata());
            const checksumMismatch = (metadata.md5Hash && restoredMetadata.md5Hash !== metadata.md5Hash) ||
              (metadata.crc32c && restoredMetadata.crc32c !== metadata.crc32c);
            if (checksumMismatch || String(restoredMetadata.size) !== String(metadata.size)) throw new Error('Storage restore integrity check failed.');
            storageObjectsRestored++;
          } catch (copyError: any) {
            if (Number(copyError?.code) === 412) storageObjectsSkippedExisting++;
            else throw copyError;
          }
        } catch (storageError: any) {
          errors++;
          const errorId = crypto.createHash('sha256').update(backupFile.name).digest('hex');
          await restoreRef.collection('storage_failures').doc(errorId).set({
            objectPath: originalPath,
            error: String(storageError?.message || 'Storage restore failed').slice(0, 500),
            failedAt: new Date().toISOString()
          }).catch(() => {});
          console.warn(`[BackupRestore] Storage restore failed (record ${errorId.slice(0, 12)}, code ${errorCode(storageError) || 'unknown'}).`);
        }
      }
    } while (storagePageToken);

    const completedAt = new Date().toISOString();
    const summary = {
      restoreId, sourceRunId: runId, destinationProjectId, destinationDatabaseId, destinationBucketName,
      mode: 'create_missing_only', status: errors === 0 ? 'success' : 'incomplete',
      documentsRestored, documentsSkippedExisting, authUsersRestored, authUsersSkippedExisting,
      storageObjectsRestored, storageObjectsSkippedExisting, errors, startedAt, completedAt
    };
    await restoreRef.set(summary, { merge: true });
    await releaseDistributedLock(instances, restoreId, lock.sequence, summary.status);
    return summary;
  } catch (error: any) {
    const message = String(error?.message || error || 'Restore failed').slice(0, 1000);
    await restoreRef.set({ status: 'failed', documentsRestored, completedAt: new Date().toISOString(), error: message }, { merge: true }).catch(() => {});
    await releaseDistributedLock(instances, restoreId, lock.sequence, 'failed').catch(() => {});
    throw error;
  } finally {
    clearInterval(heartbeat);
  }
}
