import { initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { applyChange } from './mirror.js';

const SOURCE_DATABASE = 'ai-studio-880ad9a9-93f0-4629-a7b4-349061b6ea24';

const backupApp = initializeApp({ projectId: process.env.BACKUP_PROJECT_ID || 'automatiqa-backup' }, 'backup');
const backupDb = getFirestore(backupApp);

const toState = snap => (snap?.exists ? { data: snap.data(), updateTime: snap.updateTime } : null);

// Copies every production create and edit to the backup. Deletes are only noted.
export const mirrorToBackup = onDocumentWritten(
  { document: '{document=**}', database: SOURCE_DATABASE, region: 'us-west1', retry: true },
  async event => {
    const before = toState(event.data?.before);
    const after = toState(event.data?.after);
    await applyChange(backupDb, {
      path: event.document,
      before,
      after,
      changedAt: after ? after.updateTime : Timestamp.fromDate(new Date(event.time))
    });
  }
);
