export interface BackupConfiguration {
  sourceProjectId: string;
  sourceDatabaseId: string;
  sourceDatabaseLocation: string;
  backupProjectId: string;
  backupDatabaseId: string;
  backupDatabaseLocation: string;
  retentionDays: number;
}

export function resolveBackupConfiguration(
  environment: Record<string, string | undefined>,
  sourceFirebaseConfig: Record<string, unknown>
): BackupConfiguration {
  const sourceProjectId = String(environment.PRIMARY_PROJECT_ID || sourceFirebaseConfig.projectId || '').trim();
  const sourceDatabaseId = String(environment.PRIMARY_DATABASE_ID || sourceFirebaseConfig.firestoreDatabaseId || '').trim();
  const sourceDatabaseLocation = String(environment.PRIMARY_DATABASE_LOCATION || '').trim();
  const backupProjectId = String(environment.BACKUP_PROJECT_ID || '').trim();
  const backupDatabaseId = String(environment.BACKUP_DATABASE_ID || '').trim();
  const backupDatabaseLocation = String(environment.BACKUP_DATABASE_LOCATION || '').trim();
  const retentionDays = Number(environment.BACKUP_RETENTION_DAYS || '');
  const missing = [
    !sourceProjectId && 'PRIMARY_PROJECT_ID',
    !sourceDatabaseId && 'PRIMARY_DATABASE_ID',
    !sourceDatabaseLocation && 'PRIMARY_DATABASE_LOCATION',
    !backupProjectId && 'BACKUP_PROJECT_ID',
    !backupDatabaseId && 'BACKUP_DATABASE_ID',
    !backupDatabaseLocation && 'BACKUP_DATABASE_LOCATION',
    (!Number.isInteger(retentionDays) || retentionDays < 1) && 'BACKUP_RETENTION_DAYS (positive whole number)'
  ].filter(Boolean);
  if (missing.length) throw new Error(`Backup replication is not configured: missing ${missing.join(', ')}.`);
  if (sourceProjectId === backupProjectId) throw new Error('Backup project must be independent from the primary project.');
  return { sourceProjectId, sourceDatabaseId, sourceDatabaseLocation, backupProjectId, backupDatabaseId, backupDatabaseLocation, retentionDays };
}

export function validateRestoreConfirmation(
  destinationProjectId: string,
  destinationDatabaseId: string,
  destinationBucketName: string,
  confirmation: string
): string {
  const expectedConfirmation = `RESTORE ${destinationProjectId}/${destinationDatabaseId} INTO BUCKET ${destinationBucketName}`;
  if (!destinationProjectId || !destinationDatabaseId || !destinationBucketName || confirmation !== expectedConfirmation) {
    throw new Error(`To confirm, pass confirmation exactly as: ${expectedConfirmation}`);
  }
  if (!/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/.test(destinationBucketName)) {
    throw new Error('A valid destination Storage bucket name is required.');
  }
  return expectedConfirmation;
}
