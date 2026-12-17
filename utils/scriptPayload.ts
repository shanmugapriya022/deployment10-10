/**
 * Pure helpers for durable automation-script payloads (see
 * services/scriptPayloadStore.ts). Kept free of Firebase so they are testable.
 */

export interface ScriptPayload {
  content: string;
  files: Array<{ path: string; content: string }>;
}

/** Markers older storage code appended when it shortened text for Firestore. */
const STORAGE_MARKER = /\s*(?:\.\.\.|…)\s*\[(?:trimmed|truncated) for Firestore\]|\s*…?\s*\[trimmed in Firestore recovery copy\]/gi;

export const hasStorageMarker = (value: unknown): boolean =>
  typeof value === 'string' && new RegExp(STORAGE_MARKER.source, 'i').test(value);

export const stripStorageMarkers = (value: string): string => String(value || '').replace(STORAGE_MARKER, '');

const payloadHasMarker = (payload: ScriptPayload): boolean =>
  hasStorageMarker(payload.content) || (payload.files || []).some(file => hasStorageMarker(file?.content));

/** FNV-1a hash of the serialized payload; empty when the payload is itself trimmed. */
export const payloadSignature = (payload: ScriptPayload): string => {
  const normalized: ScriptPayload = {
    content: String(payload?.content || ''),
    files: (payload?.files || []).filter(file => file?.path).map(file => ({ path: String(file.path), content: String(file.content ?? '') })),
  };
  if (!normalized.content.trim() && normalized.files.length === 0) return '';
  if (payloadHasMarker(normalized)) return '';
  const json = JSON.stringify(normalized);
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${json.length.toString(36)}-${hash.toString(36)}`;
};

/**
 * Characters per chunk document. Firestore's limit is 1 MiB in UTF-8 bytes;
 * 300K characters stays under it even if every character needs 3 bytes.
 */
export const PAYLOAD_CHUNK_CHARS = 300_000;

export const payloadDocBase = (scriptId: string): string => encodeURIComponent(scriptId).replace(/\./g, '%2E');

export const buildPayloadRecords = (scriptId: string, payload: ScriptPayload, signature: string, chunkChars = PAYLOAD_CHUNK_CHARS) => {
  const json = JSON.stringify({
    content: String(payload.content || ''),
    files: (payload.files || []).filter(file => file?.path).map(file => ({ path: String(file.path), content: String(file.content ?? '') })),
  });
  const base = payloadDocBase(scriptId);
  const chunks: Array<{ docId: string; data: Record<string, any> }> = [];
  for (let index = 0, offset = 0; offset < json.length || index === 0; index++, offset += chunkChars) {
    chunks.push({
      docId: `${base}__part_${String(index).padStart(3, '0')}`,
      data: { kind: 'chunk', scriptId, signature, index, data: json.slice(offset, offset + chunkChars) },
    });
  }
  return {
    chunks,
    manifest: {
      docId: base,
      data: { kind: 'manifest', scriptId, signature, parts: chunks.length, updatedAt: new Date().toISOString() },
    },
  };
};

/** Rebuilds payloads from stored records; incomplete or mismatched sets are skipped. */
export const assemblePayloads = (records: Array<Record<string, any>>): Map<string, ScriptPayload> => {
  const result = new Map<string, ScriptPayload>();
  const manifests = records.filter(record => record?.kind === 'manifest' && record.scriptId && record.signature);
  manifests.forEach(manifest => {
    const parts = records
      .filter(record => record?.kind === 'chunk' && record.scriptId === manifest.scriptId && record.signature === manifest.signature)
      .sort((a, b) => a.index - b.index);
    if (parts.length !== manifest.parts || parts.some((part, i) => part.index !== i)) return;
    try {
      const payload = JSON.parse(parts.map(part => part.data).join('')) as ScriptPayload;
      if (payloadSignature(payload) !== manifest.signature) return;
      result.set(String(manifest.scriptId), payload);
    } catch {
      // Corrupt payload: keep whatever the project document holds.
    }
  });
  return result;
};

/**
 * True when a payload has file entries but no code at all: the shape left by
 * the compact project copy that keeps only file names/paths. Saving it would
 * replace stored code with empty files.
 */
export const isHollowPayload = (payload: ScriptPayload): boolean => {
  const files = (payload?.files || []).filter(file => file?.path);
  return !hasRealCode(payload?.content) && files.length > 0 &&
    files.every(file => !String(file.content ?? '').trim());
};

/**
 * Placeholder comments older saves put in `content` when the code lived only
 * in the files array (e.g. "/* POM Suite with 3 files. Preserved in files
 * array. *\/"). They are not code and must not count as such.
 */
const PLACEHOLDER_CONTENT = /^\s*\/\*\s*(?:POM Suite with \d+ files?|Stored with \d+ files?|Unified POM Suite \(\d+ files?\))[^*]*\*\/\s*$/i;
export const hasRealCode = (text: unknown): boolean => {
  const value = String(text ?? '');
  return Boolean(value.trim()) && !PLACEHOLDER_CONTENT.test(value);
};

/**
 * Fills code the incoming copy lost (empty content or empty files) from the
 * stored payload. Files present only in the stored payload are not re-added,
 * so deliberately removed files stay removed; files with code keep the
 * incoming (newer) version.
 */
export const fillMissingCode = (incoming: ScriptPayload, stored: ScriptPayload | undefined): ScriptPayload => {
  if (!stored) return incoming;
  const storedFiles = new Map((stored.files || []).map(file => [file.path, String(file.content ?? '')]));
  return {
    content: hasRealCode(incoming.content) || !hasRealCode(stored.content) ? incoming.content : stored.content,
    files: (incoming.files || []).map(file => {
      const code = String(file?.content ?? '');
      const storedCode = storedFiles.get(file?.path);
      return !code.trim() && storedCode && storedCode.trim() ? { ...file, content: storedCode } : file;
    }),
  };
};

/** Length the emergency Firestore pruning silently cut long strings to. */
export const SILENT_TRUNCATION_LENGTH = 5000;

/**
 * True only for the shapes older storage code produced: missing code
 * (recovery skeleton), marker-trimmed text, or a silent cut at exactly
 * SILENT_TRUNCATION_LENGTH characters. Intentional edits that shorten a
 * script (for example a refinement that removes code) are never matched.
 */
const isShortenedCopy = (current: string | undefined, full: string): boolean => {
  const cur = String(current ?? '');
  const complete = String(full || '');
  if (!hasRealCode(complete) || cur === complete) return false;
  if (!hasRealCode(cur)) return true;
  if (hasStorageMarker(cur)) return true;
  return cur.length === SILENT_TRUNCATION_LENGTH && complete.length > cur.length && complete.startsWith(cur);
};

/** True when a copy may have been cut by storage and must be compared with the stored code before saving. */
export const mayBeShortened = (payload: ScriptPayload, contentIncomplete = false): boolean =>
  contentIncomplete || [payload.content, ...(payload.files || []).map(file => file?.content)]
    .some(text => String(text ?? '').length === SILENT_TRUNCATION_LENGTH);

/**
 * Puts the stored code back where the incoming copy is only the beginning of
 * it, so saving a cut copy can never replace complete code. Real edits are kept.
 */
export const keepStoredCode = (incoming: ScriptPayload, stored: ScriptPayload | undefined, contentIncomplete = false): ScriptPayload => {
  if (!stored) return incoming;
  const keep = (current: string, full: string): string => {
    const cutByStorage = isShortenedCopy(current, full) ||
      (contentIncomplete && hasRealCode(current) && full.length > current.length && full.startsWith(current));
    return cutByStorage ? full : current;
  };
  const storedFiles = new Map((stored.files || []).map(file => [file.path, String(file.content ?? '')]));
  return {
    content: keep(String(incoming.content ?? ''), String(stored.content ?? '')),
    files: (incoming.files || []).map(file => ({ ...file, content: keep(String(file?.content ?? ''), storedFiles.get(file?.path) || '') })),
  };
};

/**
 * Restores full code over trimmed copies. Newer local edits are never
 * overwritten: the stored payload wins only when the current copy is empty,
 * marker-trimmed or a truncated prefix of it. Scripts that are trimmed and
 * cannot be recovered have the storage marker removed and are flagged.
 */
export const restoreScriptPayloads = <T extends { id: string; content?: string; files?: Array<{ path: string; content: string }> }>(
  scripts: T[],
  payloads: Map<string, ScriptPayload>
): T[] => scripts.map(script => {
  if (!script?.id) return script;
  let next: any = script;
  const payload = payloads.get(String(script.id));
  if (payload) {
    const currentFiles = Array.isArray(script.files) ? script.files : [];
    const payloadFiles = Array.isArray(payload.files) ? payload.files : [];
    const contentShortened = isShortenedCopy(script.content, payload.content);
    // A file list is only replaced when files lost their code; a shorter list
    // (a file deliberately removed) is kept.
    const filesShortened = (currentFiles.length === 0 && payloadFiles.length > 0) ||
      currentFiles.some(file => {
        const full = payloadFiles.find(candidate => candidate.path === file.path);
        return Boolean(full) && isShortenedCopy(file.content, full!.content);
      });
    if (contentShortened || filesShortened) {
      const restoredFiles = currentFiles.length === 0
        ? payloadFiles
        : currentFiles.map(file => {
          const full = payloadFiles.find(candidate => candidate.path === file.path);
          return full && isShortenedCopy(file.content, full.content) ? { ...file, content: full.content } : file;
        });
      next = {
        ...script,
        content: contentShortened ? payload.content : script.content,
        files: filesShortened ? restoredFiles : script.files,
      };
    }
  }

  const stillTrimmed = hasStorageMarker(next.content) || (next.files || []).some((file: any) => hasStorageMarker(file?.content));
  if (!stillTrimmed && !next.contentIncomplete && isHollowPayload({ content: next.content || '', files: next.files || [] })) {
    // File names survive but the code exists nowhere: say so instead of
    // showing empty editors.
    next = { ...next, contentIncomplete: true };
  }
  if (stillTrimmed) {
    next = {
      ...next,
      content: stripStorageMarkers(next.content || ''),
      files: (next.files || []).map((file: any) => ({ ...file, content: stripStorageMarkers(file?.content || '') })),
      contentIncomplete: true,
    };
  }

  // Descriptive text may also carry the marker; remove it without flagging.
  const textFields = ['description', 'lastRefinementSummary', 'comments', 'lastExecutionNotes'];
  if (textFields.some(field => hasStorageMarker(next[field]))) {
    next = { ...next };
    textFields.forEach(field => {
      if (hasStorageMarker(next[field])) next[field] = stripStorageMarkers(next[field]);
    });
  }
  return next as T;
});
