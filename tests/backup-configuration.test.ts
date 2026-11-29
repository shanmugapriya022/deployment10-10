import assert from 'node:assert/strict';
import { resolveBackupConfiguration, validateRestoreConfirmation } from '../services/backupConfiguration';

const validEnvironment = {
  PRIMARY_PROJECT_ID: 'automatiqa',
  PRIMARY_DATABASE_ID: 'primary-db',
  PRIMARY_DATABASE_LOCATION: 'us-west1',
  BACKUP_PROJECT_ID: 'automatiqa-backup',
  BACKUP_DATABASE_ID: '(default)',
  BACKUP_DATABASE_LOCATION: 'asia-south1',
  BACKUP_RETENTION_DAYS: '30'
};

const resolved = resolveBackupConfiguration(validEnvironment, {});
assert.equal(resolved.sourceProjectId, 'automatiqa');
assert.equal(resolved.backupProjectId, 'automatiqa-backup');
assert.equal(resolved.backupDatabaseId, '(default)');
assert.equal(resolved.retentionDays, 30);

assert.throws(() => resolveBackupConfiguration({ ...validEnvironment, BACKUP_PROJECT_ID: 'automatiqa' }, {}), /independent/);
assert.throws(() => resolveBackupConfiguration({ ...validEnvironment, BACKUP_DATABASE_LOCATION: '' }, {}), /BACKUP_DATABASE_LOCATION/);
assert.throws(() => resolveBackupConfiguration({ ...validEnvironment, BACKUP_RETENTION_DAYS: '1.5' }, {}), /positive whole number/);
assert.throws(() => resolveBackupConfiguration({ ...validEnvironment, BACKUP_RETENTION_DAYS: '0' }, {}), /positive whole number/);

const restoreConfirmation = 'RESTORE automatiqa/test-db INTO BUCKET restore-test-bucket';
assert.equal(validateRestoreConfirmation('automatiqa', 'test-db', 'restore-test-bucket', restoreConfirmation), restoreConfirmation);
assert.throws(() => validateRestoreConfirmation('automatiqa', 'test-db', 'restore-test-bucket', 'yes'), /To confirm/);
assert.throws(() => validateRestoreConfirmation('automatiqa', 'test-db', 'Invalid_Bucket', 'RESTORE automatiqa/test-db INTO BUCKET Invalid_Bucket'), /valid destination Storage bucket/);

console.log('Backup config fail-closed checks and exact restore confirmation validation passed.');
