# Live copy of production to `automatiqa-backup`

Every record added or changed in the `automatiqa` database is copied to `automatiqa-backup`. Deletes are not copied. When an edit removes something (for example a test case), the earlier version of that record is kept.

Not covered: login accounts and passwords, uploaded files outside the database, and old values when a value is simply changed to another one.

## Restore

| What was deleted | How to restore |
|---|---|
| A project, using Delete in the app | A Super Admin restores it from the deleted projects list in the app. The data never left production. |
| A whole record, removed from the database | `node cli.js deleted` to find its path, then `node cli.js restore <path>` |
| A test case, script or flow inside a project | `node cli.js versions projects/<id>`, then `node cli.js save projects/<id> <version>`. Copy the missing item from the saved file back into the project. |

`restore` brings back everything kept under that path, including items deleted earlier. It never overwrites records that are still in production.

Run the commands in this folder, after `npm install` and `gcloud auth login`. Saved `.local.json` files contain production data, so delete them when finished.

## Check the backup

`node cli.js compare` checks that every production record is in the backup and up to date. It reads both databases in full, so run it occasionally, not daily. If it reports problems, `node cli.js copy` fills the gaps.

## Deploy a change (PowerShell, in this folder)

Run `npm run test:emulator` first.

```powershell
$sa = "backup-mirror@automatiqa.iam.gserviceaccount.com"
gcloud functions deploy mirror-to-backup --gen2 --project automatiqa --region us-west1 --runtime nodejs22 --source . --entry-point mirrorToBackup --run-service-account $sa --trigger-service-account $sa --trigger-location us-west1 --trigger-event-filters "type=google.cloud.firestore.document.v1.written" --trigger-event-filters "database=ai-studio-880ad9a9-93f0-4629-a7b4-349061b6ea24" --trigger-event-filters "namespace=(default)" --trigger-event-filters-path-pattern 'document={document=**}' --retry --memory 512Mi --timeout 60s --min-instances 0 --max-instances 20 --no-allow-unauthenticated --update-env-vars "FUNCTION_SIGNATURE_TYPE=cloudevent"
```

`FUNCTION_SIGNATURE_TYPE=cloudevent` is required. Without it every event fails.

## Switch it off

`gcloud functions delete mirror-to-backup --gen2 --project automatiqa --region us-west1`

The websites and the data already in the backup are not affected.
