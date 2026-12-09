// Run from backup-mirror/ with your own Google login (gcloud auth login):
//   node cli.js copy                       copy everything from production to the backup
//   node cli.js compare                    check that the backup has everything in production
//   node cli.js deleted                    list records deleted in production but kept in the backup
//   node cli.js versions <path>            list earlier versions kept for a record
//   node cli.js save <path> [version]      save the backup's copy (or an earlier version) to a local file
//   node cli.js restore <path>             put a deleted record back; never overwrites production
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { Firestore, Timestamp } from 'firebase-admin/firestore';
import { META, NO_FIELDS, copyAll, metaRef, restoreMissing, retry } from './mirror.js';

// Use the Firestore client's own copy of the login library; a newer one does not send the login.
const require = createRequire(import.meta.url);
const { OAuth2Client } = createRequire(require.resolve('google-gax'))('google-auth-library');

const login = () => ({
  access_token: execSync('gcloud auth print-access-token', { encoding: 'utf8' }).trim(),
  expiry_date: Date.now() + 10 * 60_000
});
const authClient = new OAuth2Client();
authClient.setCredentials(login());
authClient.refreshHandler = async () => login();

const production = new Firestore({ projectId: 'automatiqa', databaseId: 'ai-studio-880ad9a9-93f0-4629-a7b4-349061b6ea24', authClient });
const backup = new Firestore({ projectId: 'automatiqa-backup', authClient });

// Lists every production record, at any depth, without downloading its contents.
async function* listProduction(pageSize = 300) {
  const root = 'projects/automatiqa/databases/ai-studio-880ad9a9-93f0-4629-a7b4-349061b6ea24/documents';
  let last;
  while (true) {
    const structuredQuery = {
      select: { fields: [{ fieldPath: '__name__' }] },
      from: [{ allDescendants: true }],
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit: pageSize,
      ...(last && { startAt: { values: [{ referenceValue: last }], before: false } })
    };
    const rows = await retry(async () => {
      const { token } = await authClient.getAccessToken();
      const response = await fetch(`https://firestore.googleapis.com/v1/${root}:runQuery`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ structuredQuery })
      }).catch(error => { throw Object.assign(error, { code: 14 }); });
      if (!response.ok) throw Object.assign(new Error(await response.text()), { code: response.status >= 500 || response.status === 429 ? 14 : response.status });
      return response.json();
    });
    const found = rows.filter(row => row.document).map(row => row.document);
    if (!found.length) return;
    yield found.map(({ name, updateTime }) => {
      const [, seconds, fraction = ''] = updateTime.match(/^([^.Z]+)(?:[.]([0-9]+))?Z$/);
      return {
        ref: production.doc(name.slice(root.length + 1)),
        updateTime: new Timestamp(Date.parse(`${seconds}Z`) / 1000, Number(fraction.padEnd(9, '0')))
      };
    });
    last = found.at(-1).name;
  }
}

const [command, path, version] = process.argv.slice(2);
const needPath = () => {
  if (!path || path.split('/').length % 2) throw new Error('Give a record path, for example projects/abc123');
};

const commands = {
  async copy() {
    let next = 1000;
    const { checked, copied } = await copyAll(production, backup, progress => {
      if (progress.checked >= next) { console.log(`${progress.checked} checked, ${progress.copied} copied`); next += 1000; }
    }, listProduction());
    console.log(`Done: ${checked} records checked, ${copied} copied, the rest were already in the backup.`);
  },

  async compare() {
    const kept = new Map();
    for (const doc of (await backup.collection(META).get()).docs) kept.set(doc.get('path'), doc.data());
    const perCollection = {};
    const problems = [];
    let total = 0;
    for await (const snaps of listProduction()) {
      const copies = await retry(() => backup.getAll(...snaps.map(s => backup.doc(s.ref.path)), NO_FIELDS));
      snaps.forEach((snap, i) => {
        total++;
        const name = snap.ref.path.split('/').filter((_, n) => n % 2 === 0).join('/');
        perCollection[name] = (perCollection[name] || 0) + 1;
        const meta = kept.get(snap.ref.path);
        if (!copies[i].exists) problems.push(`missing: ${snap.ref.path}`);
        else if (!meta || meta.sourceUpdateTime.valueOf() < snap.updateTime.valueOf()) problems.push(`older: ${snap.ref.path}`);
      });
    }
    console.table(perCollection);
    console.log(`${total} production records checked, ${kept.size} in the backup, ${problems.length} problems.`);
    problems.slice(0, 50).forEach(p => console.log(p));
    if (problems.length) process.exitCode = 1;
  },

  async deleted() {
    const { docs } = await backup.collection(META).orderBy('deletedAt', 'desc').get();
    const gone = docs.filter(doc => doc.get('deletedAt'));
    gone.forEach(doc => console.log(`${doc.get('deletedAt').toDate().toISOString()}  ${doc.get('path')}`));
    console.log(`${gone.length} deleted records kept.`);
  },

  async versions() {
    needPath();
    const refs = await metaRef(backup, path).collection('versions').listDocuments();
    refs.forEach(ref => console.log(ref.id));
    console.log(`${refs.length} earlier versions kept.`);
  },

  async save() {
    needPath();
    const ref = version ? metaRef(backup, path).collection('versions').doc(version) : backup.doc(path);
    const snap = await ref.get();
    if (!snap.exists) throw new Error('Not found in the backup.');
    const file = `${[path, version].filter(Boolean).join('_').replace(/[^\w.-]/g, '_')}.local.json`;
    writeFileSync(file, JSON.stringify(snap.data(), null, 2));
    console.log(`Saved to ${file}`);
  },

  async restore() {
    needPath();
    const result = await restoreMissing(backup, production, path);
    console.log(`Restored: ${result.restored.length}. Already in production, left alone: ${result.alreadyPresent.length}.`);
    result.restored.forEach(p => console.log(p));
  }
};

if (!Object.hasOwn(commands, command || '')) {
  console.error('Use one of: copy, compare, deleted, versions, save, restore');
  process.exit(1);
}
await commands[command]();
