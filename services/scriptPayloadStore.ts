/**
 * Durable storage for automation script code.
 *
 * The project document is limited to 1 MiB, so it can only hold a trimmed copy
 * of large suites, and the local/server backups are not available on every
 * device (the server backup lives on ephemeral instance disk). The full
 * script payload (markdown content + every file) is therefore stored in its
 * own subcollection, split into chunks well below the per-document limit, and
 * restored over any trimmed copy when a project loads.
 */
import { collection, doc, getDocs, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import type { AutomationScript } from '../types';
import {
  ScriptPayload,
  buildPayloadRecords,
  assemblePayloads,
  payloadSignature,
  restoreScriptPayloads,
} from '../utils/scriptPayload';

const PAYLOAD_COLLECTION = 'automation_script_payloads';
const MAX_BATCH_OPERATIONS = 400;

/** Signatures already written in this session, so unchanged scripts are not rewritten. */
const writtenSignatures = new Map<string, string>();

export const saveAutomationScriptPayloads = async (
  projectId: string,
  scripts: AutomationScript[] = [],
  deletedItemIds: unknown[] = []
): Promise<void> => {
  if (!projectId || !db) return;
  const ref = collection(db, 'projects', projectId, PAYLOAD_COLLECTION);
  const deleted = new Set(
    (Array.isArray(deletedItemIds) ? deletedItemIds : [])
      .filter((id): id is string => typeof id === 'string')
      .map(id => id.trim().toLowerCase())
  );

  const operations: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  for (const script of scripts) {
    if (!script?.id || deleted.has(String(script.id).toLowerCase())) continue;
    const payload: ScriptPayload = { content: script.content || '', files: script.files || [] };
    const signature = payloadSignature(payload);
    // Never overwrite a stored full payload with a copy that is itself trimmed.
    if (!signature) continue;
    const cacheKey = `${projectId}::${script.id}`;
    if (writtenSignatures.get(cacheKey) === signature) continue;

    const records = buildPayloadRecords(String(script.id), payload, signature);
    // Chunks first, manifest last: a reader only trusts a complete manifest.
    records.chunks.forEach(chunk => operations.push(batch => batch.set(doc(ref, chunk.docId), chunk.data)));
    operations.push(batch => batch.set(doc(ref, records.manifest.docId), records.manifest.data));
    writtenSignatures.set(cacheKey, signature);
  }

  if (deleted.size > 0) {
    const existing = await getDocs(ref);
    existing.docs.forEach(snapshot => {
      const scriptId = String(snapshot.data()?.scriptId || '').toLowerCase();
      if (scriptId && deleted.has(scriptId)) operations.push(batch => batch.delete(snapshot.ref));
    });
  }

  for (let start = 0; start < operations.length; start += MAX_BATCH_OPERATIONS) {
    const batch = writeBatch(db);
    operations.slice(start, start + MAX_BATCH_OPERATIONS).forEach(operation => operation(batch));
    await batch.commit();
  }
};

export const loadAutomationScriptPayloads = async (projectId: string): Promise<Map<string, ScriptPayload>> => {
  if (!projectId || !db) return new Map();
  const snapshot = await getDocs(collection(db, 'projects', projectId, PAYLOAD_COLLECTION));
  return assemblePayloads(snapshot.docs.map(d => d.data() as any));
};

export { restoreScriptPayloads };
