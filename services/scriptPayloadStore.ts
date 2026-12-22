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
import { collection, doc, getDocs, onSnapshot, query, where, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import type { AutomationScript } from '../types';
import {
  ScriptPayload,
  buildPayloadRecords,
  assemblePayloads,
  payloadSignature,
  restoreScriptPayloads,
  fillMissingCode,
  isHollowPayload,
  hasRealCode,
  keepStoredCode,
  mayBeShortened,
} from '../utils/scriptPayload';
import { flowHasRichSteps, stepsForPayload, mergeFlowPayloadUpdate } from '../utils/flowPayload';

const PAYLOAD_COLLECTION = 'automation_script_payloads';
const MAX_BATCH_OPERATIONS = 400;

/** Signatures already written in this session, so unchanged scripts are not rewritten. */
const writtenSignatures = new Map<string, string>();
/** Payloads written in this session, newer than what was loaded when the project opened. */
const writtenPayloads = new Map<string, Map<string, ScriptPayload>>();

export const getWrittenScriptPayloads = (projectId: string): Map<string, ScriptPayload> =>
  writtenPayloads.get(projectId) || new Map();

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
  // Stored payloads are read only when an incoming copy is missing code.
  let storedPayloads: Map<string, ScriptPayload> | null = null;
  const loadStored = async () => {
    if (!storedPayloads) {
      storedPayloads = await getDocs(ref)
        .then(snapshot => assemblePayloads(snapshot.docs.map(d => d.data() as any)))
        .catch(() => null);
    }
    return storedPayloads;
  };

  for (const script of scripts) {
    if (!script?.id || deleted.has(String(script.id).toLowerCase())) continue;
    const incoming: ScriptPayload = { content: script.content || '', files: script.files || [] };
    const incomingSignature = payloadSignature(incoming);
    // Never overwrite a stored full payload with a copy that is itself trimmed.
    if (!incomingSignature) continue;
    const cacheKey = `${projectId}::${script.id}`;
    if (writtenSignatures.get(cacheKey) === incomingSignature) continue;
    writtenSignatures.set(cacheKey, incomingSignature);

    // A copy whose files lost their code (compact project copy) must not
    // erase stored code: keep the stored code for those files.
    let payload = incoming;
    const contentIncomplete = Boolean((script as any).contentIncomplete);
    const shortened = mayBeShortened(incoming, contentIncomplete);
    const missingCode = !hasRealCode(incoming.content) ||
      (incoming.files || []).some(file => file?.path && !String(file.content ?? '').trim());
    if (missingCode || shortened) {
      const storedAll = await loadStored();
      if (!storedAll) {
        // The stored code could not be read, so it must not be replaced by a
        // copy that may be incomplete. The next save tries again.
        writtenSignatures.delete(cacheKey);
        continue;
      }
      const stored = storedAll.get(String(script.id));
      payload = keepStoredCode(fillMissingCode(incoming, stored), stored, contentIncomplete);
      if (isHollowPayload(payload)) continue;
      if (stored && payloadSignature(stored) === payloadSignature(payload)) continue;
    }
    const signature = payloadSignature(payload);
    if (!signature) continue;

    const records = buildPayloadRecords(String(script.id), payload, signature);
    // Chunks first, manifest last: a reader only trusts a complete manifest.
    records.chunks.forEach(chunk => operations.push(batch => batch.set(doc(ref, chunk.docId), chunk.data)));
    operations.push(batch => batch.set(doc(ref, records.manifest.docId), records.manifest.data));
    if (!writtenPayloads.has(projectId)) writtenPayloads.set(projectId, new Map());
    writtenPayloads.get(projectId)!.set(String(script.id), payload);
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

export const RECORDED_FLOW_PAYLOADS = 'recorded_flow_payloads';
export const VIDEO_FLOW_PAYLOADS = 'video_flow_payloads';

/**
 * Stores each flow's full steps (with locators) outside the size-limited
 * project document. Flows whose steps were already stripped are skipped, so a
 * stripped copy can never overwrite a stored one.
 */
export const saveFlowPayloads = async (
  projectId: string,
  collectionName: string,
  flows: Array<{ id?: string; steps?: any[] }> = [],
  deletedItemIds: unknown[] = []
): Promise<void> => {
  if (!projectId || !db) return;
  const ref = collection(db, 'projects', projectId, collectionName);
  const deleted = new Set(
    (Array.isArray(deletedItemIds) ? deletedItemIds : [])
      .filter((id): id is string => typeof id === 'string')
      .map(id => id.trim().toLowerCase())
  );
  const operations: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  for (const flow of flows) {
    if (!flow?.id || deleted.has(String(flow.id).toLowerCase()) || !flowHasRichSteps(flow)) continue;
    const payload: ScriptPayload = { content: JSON.stringify(stepsForPayload(flow.steps || [])), files: [] };
    const signature = payloadSignature(payload);
    if (!signature) continue;
    const cacheKey = `${collectionName}::${projectId}::${flow.id}`;
    if (writtenSignatures.get(cacheKey) === signature) continue;
    const records = buildPayloadRecords(String(flow.id), payload, signature);
    records.chunks.forEach(chunk => operations.push(batch => batch.set(doc(ref, chunk.docId), chunk.data)));
    operations.push(batch => batch.set(doc(ref, records.manifest.docId), records.manifest.data));
    writtenSignatures.set(cacheKey, signature);
  }
  if (deleted.size > 0) {
    const existing = await getDocs(ref);
    existing.docs.forEach(snapshot => {
      const flowId = String(snapshot.data()?.scriptId || '').toLowerCase();
      if (flowId && deleted.has(flowId)) operations.push(batch => batch.delete(snapshot.ref));
    });
  }
  for (let start = 0; start < operations.length; start += MAX_BATCH_OPERATIONS) {
    const batch = writeBatch(db);
    operations.slice(start, start + MAX_BATCH_OPERATIONS).forEach(operation => operation(batch));
    await batch.commit();
  }
};

const flowStepsFromRecords = (records: Array<Record<string, any>>): Map<string, any[]> => {
  const result = new Map<string, any[]>();
  assemblePayloads(records).forEach((payload, flowId) => {
    try {
      const steps = JSON.parse(payload.content);
      if (Array.isArray(steps) && steps.length > 0) result.set(flowId, steps);
    } catch {
      // Corrupt payload: keep whatever the project document holds.
    }
  });
  return result;
};

export const loadFlowPayloads = async (projectId: string, collectionName: string): Promise<Map<string, any[]>> => {
  if (!projectId || !db) return new Map();
  const snapshot = await getDocs(collection(db, 'projects', projectId, collectionName));
  return flowStepsFromRecords(snapshot.docs.map(d => d.data() as any));
};

/**
 * Live version of loadFlowPayloads: calls onChange with every flow's full
 * steps now and whenever any device records or edits a flow, so a flow
 * recorded elsewhere shows its locators without reopening the project.
 * Returns the function that stops listening.
 */
export const subscribeFlowPayloads = (
  projectId: string,
  collectionName: string,
  onChange: (steps: Map<string, any[]>) => void,
  onError: (error: Error) => void
): (() => void) => {
  if (!projectId || !db) { onChange(new Map()); return () => {}; }
  let current = new Map<string, any[]>();
  return onSnapshot(
    collection(db, 'projects', projectId, collectionName),
    snapshot => {
      const records = snapshot.docs.map(d => d.data() as any);
      const manifestIds = records.filter(r => r?.kind === 'manifest' && r.scriptId).map(r => String(r.scriptId));
      current = mergeFlowPayloadUpdate(current, flowStepsFromRecords(records), manifestIds);
      onChange(current);
    },
    error => onError(error)
  );
};

/**
 * Generic durable text payload for one artifact (e.g. a performance report),
 * stored in `projects/{projectId}/{collectionName}` with the same chunking and
 * integrity check as script payloads. Firestore needs no CORS setup and is
 * readable by every project member on any device.
 */
export const saveArtifactPayload = async (
  projectId: string,
  collectionName: string,
  artifactId: string,
  content: string
): Promise<void> => {
  if (!projectId || !artifactId || !db) return;
  const payload: ScriptPayload = { content: String(content || ''), files: [] };
  const signature = payloadSignature(payload);
  if (!signature) throw new Error('Report data is empty or trimmed; nothing to store.');
  const ref = collection(db, 'projects', projectId, collectionName);
  const records = buildPayloadRecords(artifactId, payload, signature);
  const batch = writeBatch(db);
  // Chunks first, manifest last: a reader only trusts a complete manifest.
  records.chunks.forEach(chunk => batch.set(doc(ref, chunk.docId), chunk.data));
  batch.set(doc(ref, records.manifest.docId), records.manifest.data);
  await batch.commit();
};

export const loadArtifactPayload = async (
  projectId: string,
  collectionName: string,
  artifactId: string
): Promise<string | null> => {
  if (!projectId || !artifactId || !db) return null;
  const snapshot = await getDocs(query(collection(db, 'projects', projectId, collectionName), where('scriptId', '==', artifactId)));
  const payload = assemblePayloads(snapshot.docs.map(d => d.data() as any)).get(artifactId);
  return payload?.content || null;
};
