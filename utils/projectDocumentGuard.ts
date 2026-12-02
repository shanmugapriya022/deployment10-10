/**
 * Safety rules for writes to top-level project documents (`projects/{id}`).
 *
 * Root cause of "projects disappearing" on Staging: when a merge write failed
 * with Firestore's 1 MiB document-size error, the sync layer retried by
 * REPLACING the whole document with the (often partial) data being written,
 * e.g. only `{ userStories, userStoriesCount, updatedAt }`. That erased
 * `name`, `ownerEmail` and `allocatedUserEmails`, so the project no longer
 * matched any user's project query and looked deleted.
 *
 * These helpers make project writes non-destructive:
 *  - project documents are only ever written with merge semantics;
 *  - identity/access fields can never be blanked by a write;
 *  - a document-size failure is reported, never "fixed" by a replace.
 */

const PROJECT_DOC_PATH = /^projects\/[^/]+$/;

export const isProjectDocumentPath = (path: string): boolean => PROJECT_DOC_PATH.test(String(path || ''));

const projectIdFromPath = (path: string): string => String(path || '').split('/')[1] || '';

/** Firestore's document-size rejection (and only that). */
export const isDocumentTooLargeError = (error: unknown): boolean => {
  const message = String((error as any)?.message || error || '');
  return /exceeds the maximum allowed size|maximum (?:document )?size|1,048,576|1048576 bytes/i.test(message);
};

export const DOCUMENT_TOO_LARGE_CODE = 'FIRESTORE_DOCUMENT_TOO_LARGE';

export const documentTooLargeError = (path: string, cause: unknown): Error => {
  const error: any = new Error(`Firestore document ${path} is at the 1 MiB size limit; the write was not applied and the existing document was kept unchanged.`);
  error.code = DOCUMENT_TOO_LARGE_CODE;
  error.cause = cause;
  return error;
};

const isBlankString = (value: unknown) => typeof value === 'string' && value.trim() === '';

/**
 * Returns a copy of `data` that can never erase a project's identity or
 * access: blank `name`/`ownerEmail`, a `name` that is only the document ID
 * (the UI's display fallback), and an empty `allocatedUserEmails` list are
 * dropped so the stored values are kept. Member removal uses arrayRemove.
 * Non-project paths are returned unchanged.
 */
export const protectProjectDocumentWrite = <T extends Record<string, any>>(path: string, data: T): T => {
  if (!isProjectDocumentPath(path) || !data || typeof data !== 'object' || Array.isArray(data)) return data;
  const projectId = projectIdFromPath(path);
  const safe: Record<string, any> = { ...data };
  if (safe.name === null || isBlankString(safe.name) || (typeof safe.name === 'string' && safe.name.trim() === projectId)) delete safe.name;
  if (safe.ownerEmail === null || isBlankString(safe.ownerEmail)) delete safe.ownerEmail;
  if (safe.allocatedUserEmails === null || (Array.isArray(safe.allocatedUserEmails) && safe.allocatedUserEmails.length === 0)) delete safe.allocatedUserEmails;
  if (safe.projectRoles === null) delete safe.projectRoles;
  return safe as T;
};

/** Project documents must always be written with merge semantics. */
export const enforceProjectMergeOptions = (path: string, options: Record<string, any> | undefined): Record<string, any> | undefined => {
  if (!isProjectDocumentPath(path)) return options;
  return { ...(options || {}), merge: true };
};
