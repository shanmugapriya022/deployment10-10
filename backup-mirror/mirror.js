import crypto from 'node:crypto';

// Backup layout:
//   <same path as production>                 latest copy of each document; never deleted
//   _mirror_meta/<hash>                       path, source version, and deletedAt if removed in production
//   _mirror_meta/<hash>/versions/<version>    the document as it was before an edit removed something
export const META = '_mirror_meta';

export const metaRef = (backupDb, path) =>
  backupDb.collection(META).doc(crypto.createHash('sha256').update(path).digest('hex'));

const isNewer = (a, b) => !b || a.valueOf() > b.valueOf();
const isPlainObject = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const itemId = item => (isPlainObject(item) && item.id !== undefined ? String(item.id) : undefined);

/** True when a field, list item or nested item present in `before` is missing from `after`. */
export function hasRemoval(before, after) {
  if (Array.isArray(before)) {
    if (!Array.isArray(after)) return before.length > 0;
    if (after.length < before.length) return true;
    const afterById = new Map(after.map(item => [itemId(item), item]));
    return before.some((item, index) => {
      const id = itemId(item);
      if (id === undefined) return hasRemoval(item, after[index]);
      return !afterById.has(id) || hasRemoval(item, afterById.get(id));
    });
  }
  if (isPlainObject(before)) {
    if (!isPlainObject(after)) return Object.keys(before).length > 0;
    return Object.keys(before).some(key => !(key in after) || hasRemoval(before[key], after[key]));
  }
  // Text that was cleared counts as removed; ordinary value changes do not.
  return typeof before === 'string' && before !== '' && (after === '' || after === null || after === undefined);
}

/**
 * Applies one production change to the backup. `before` and `after` are
 * { data, updateTime } or null. Safe for repeated and out-of-order events.
 */
export async function applyChange(backupDb, { path, before, after, changedAt }) {
  const meta = metaRef(backupDb, path);

  if (before && after && hasRemoval(before.data, after.data)) {
    const t = before.updateTime;
    const versionId = `${t.toDate().toISOString().slice(0, 19)}.${String(t.nanoseconds).padStart(9, '0')}Z`;
    await meta.collection('versions').doc(versionId).set(before.data);
  }

  // On delete, `before` is the final production state, so make sure the backup holds it.
  const latest = after || before;
  if (!latest) return;

  await backupDb.runTransaction(async tx => {
    const current = (await tx.get(meta)).data() || {};
    const update = {};
    if (isNewer(latest.updateTime, current.sourceUpdateTime)) {
      tx.set(backupDb.doc(path), latest.data);
      update.sourceUpdateTime = latest.updateTime;
    }
    if (isNewer(changedAt, current.lastChangeAt)) {
      update.lastChangeAt = changedAt;
      update.deletedAt = after ? null : changedAt;
    }
    if (Object.keys(update).length) tx.set(meta, { path, ...update }, { merge: true });
  });
}

/** Read option: check that documents exist, and their update times, without downloading them. */
export const NO_FIELDS = { fieldMask: [] };

/** Yields batches of every existing document, including those under missing parents. */
export async function* walkDocuments(parent, batchSize = 50, readOptions = {}) {
  for (const collection of await retry(() => parent.listCollections())) {
    const refs = await retry(() => collection.listDocuments());
    for (let i = 0; i < refs.length; i += batchSize) {
      const batch = refs.slice(i, i + batchSize);
      const snaps = await retry(() => batch[0].firestore.getAll(...batch, readOptions));
      yield snaps.filter(snap => snap.exists);
      const withChildren = await Promise.all(batch.map(async ref => ((await retry(() => ref.listCollections())).length ? ref : null)));
      for (const ref of withChildren) if (ref) yield* walkDocuments(ref, batchSize, readOptions);
    }
  }
}

export const retry = async action => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await action();
    } catch (error) {
      // 4 = DEADLINE_EXCEEDED, 8 = RESOURCE_EXHAUSTED, 10 = ABORTED, 13 = INTERNAL, 14 = UNAVAILABLE
      // "Invalid transaction" means a slow connection let the transaction expire.
      const temporary = [4, 8, 10, 13, 14].includes(error.code) || /invalid transaction/i.test(error.details || '');
      if (attempt === 6 || !temporary) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  }
};

/**
 * Copies every production document the backup does not already have, a few at a time.
 * Safe to run again or while the trigger is live. Returns how many were checked and copied.
 * `batches` yields lists of { ref, updateTime }; by default it walks the whole database.
 */
export async function copyAll(sourceDb, backupDb, onProgress = () => {}, batches = walkDocuments(sourceDb, 50, NO_FIELDS), parallel = 8) {
  const result = { checked: 0, copied: 0 };
  for await (const snaps of batches) {
    const metas = snaps.length ? await retry(() => backupDb.getAll(...snaps.map(snap => metaRef(backupDb, snap.ref.path)))) : [];
    const needed = snaps.filter((snap, i) => isNewer(snap.updateTime, metas[i].get('sourceUpdateTime')));
    for (let i = 0; i < needed.length; i += parallel) {
      await Promise.all(needed.slice(i, i + parallel).map(({ ref }) => retry(async () => {
        const snap = await ref.get();
        if (!snap.exists) return; // deleted since it was listed; the trigger handles that
        await applyChange(backupDb, {
          path: ref.path,
          before: null,
          after: { data: snap.data(), updateTime: snap.updateTime },
          changedAt: snap.updateTime
        });
        result.copied++;
      })));
    }
    result.checked += snaps.length;
    onProgress(result);
  }
  return result;
}

/** Restores a document and everything under it. Existing production documents are never overwritten. */
export async function restoreMissing(backupDb, targetDb, path) {
  const result = { restored: [], alreadyPresent: [] };
  const restore = async snap => {
    try {
      await targetDb.doc(snap.ref.path).create(snap.data());
      result.restored.push(snap.ref.path);
    } catch (error) {
      if (error.code !== 6) throw error; // 6 = ALREADY_EXISTS
      result.alreadyPresent.push(snap.ref.path);
    }
  };
  const root = await backupDb.doc(path).get();
  if (root.exists) await restore(root);
  for await (const snaps of walkDocuments(root.ref)) await Promise.all(snaps.map(restore));
  return result;
}
