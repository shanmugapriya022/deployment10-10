# Independent Firebase Backup Operations

## Current implementation state

Backup replication is disabled by default in both build configurations. Staging must remain disabled; because both URLs use the same canonical Firestore database, only one Production Cloud Scheduler job should back it up. Cloud Run does not run an in-process timer for this task because instances can scale to zero.

The backup service uses Application Default Credentials, separate Firebase Admin apps, run-scoped Firestore snapshot collections, recursive subcollection traversal, paginated Auth synchronization, run-scoped Storage object copies, a Firestore distributed lease, per-collection checkpoints, run status records, and configurable snapshot retention. Missing or invalid backup configuration fails closed. It does not delete source Firestore documents, Auth users, or Storage objects. Cloud Scheduler calls a dedicated endpoint with a verified Google OIDC identity; the configured service account email and audience must match.

The current `POST /api/admin/backup-restore` API restores Firestore documents, missing Auth users, and missing Storage objects. It requires a Super Admin token, an explicit destination project, database, bucket, and the exact confirmation string `RESTORE <project-id>/<database-id> INTO BUCKET <bucket-name>`. It is create-missing-only: existing Firestore documents, Auth accounts, and Storage objects are left untouched to avoid overwriting newer destination data. Firebase Auth passwords and original creation/sign-in times cannot be restored through these create-user calls. The restore code is implemented but needs testing against a separate destination before it can be treated as a verified recovery procedure.

The recursive Firestore copy reads collections over time. It is a versioned backup run, but it is not a transactionally consistent point-in-time snapshot. Do not claim point-in-time consistency until a tested export/PITR design replaces or supplements it.

## Required configuration

Set these server-side values only after verifying them in Google Cloud Console:

```env
PRIMARY_PROJECT_ID=automatiqa
PRIMARY_DATABASE_ID=ai-studio-880ad9a9-93f0-4629-a7b4-349061b6ea24
PRIMARY_DATABASE_LOCATION=us-west1
PRIMARY_BUCKET=automatiqa.firebasestorage.app
BACKUP_PROJECT_ID=automatiqa-backup
BACKUP_DATABASE_ID=(default)
BACKUP_DATABASE_LOCATION=asia-south1
BACKUP_BUCKET=automatiqa-backup.firebasestorage.app
BACKUP_RETENTION_DAYS=30
ENABLE_BACKUP_REPLICATION=false
BACKUP_SCHEDULER_SERVICE_ACCOUNT=<dedicated scheduler service account email>
BACKUP_SCHEDULER_AUDIENCE=<production Cloud Run service URL>
```

The primary and backup Firestore database IDs and locations, and a 30-day retention period, have been confirmed by the project owner. The bucket name was supplied by the project owner, but bucket existence/permissions still need verification. The backup project's billing plan and billing status also need verification before enabling replication.

Do not add service-account JSON to the repository or frontend. Grant the Production Cloud Run service identity only the source read and backup write permissions needed for Firestore, Auth, and Storage. The Firestore service agent also needs access to a cross-project bucket when managed Firestore export/import is used.

## Rollout order

1. Enable billing on the backup project; confirm the database and Storage bucket are available, then verify the bucket name and permissions.
2. Grant the Production Cloud Run runtime identity only the needed source read and backup write permissions for Firestore, Auth, and Storage. Grant no backup permissions to Staging.
3. Create a dedicated service account for Cloud Scheduler and set `BACKUP_SCHEDULER_SERVICE_ACCOUNT` to its email. Set `BACKUP_SCHEDULER_AUDIENCE` to the exact Production Cloud Run service URL.
4. Deploy with `ENABLE_BACKUP_REPLICATION=false`. Create a Cloud Scheduler HTTP job targeting `POST <production-service-url>/api/internal/backup-scheduled`, using OIDC authentication from the dedicated service account and the same service URL as the token audience. Start with an hourly UTC schedule and a request deadline no longer than the Cloud Run request timeout (currently 15 minutes).
5. Run a controlled backup against safe test resources and inspect all run manifests and failure records.
6. Test a full restore into a separate test project/database/bucket. Verify Firestore, Auth, and Storage results independently.
7. Review backup size, execution time, read/write costs, retention behavior, and the recovery result. Only after that should replication be explicitly enabled for Production; keep Staging disabled.

No deployment, scheduler job, IAM grant, or live backup has been performed by this code change. The synchronous backup endpoint must complete within the configured Cloud Run request timeout; if a full run exceeds that limit, move execution to a Cloud Run Job before enabling recurring backups.

## Local tests without billing or live project access

Run `npm run test:backup:emulator` to start local Firestore, Auth, and Storage emulators and exercise replication, nested Firestore copying, Auth metadata, Storage integrity, create-missing-only restore, and retention. The integration test uses `demo-automatiqa`, `demo-automatiqa-backup`, and `demo-automatiqa-restore` project IDs and asserts that emulator hosts are present; it does not use production credentials or write to either live Firebase project. Firebase CLI and emulator binaries may need to be downloaded on the first run. These tests validate application behavior against emulators, not cross-project IAM, billing, or live backup/restore timing.
