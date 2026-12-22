/**
 * Where project feature choices and their audit log are kept. Only the server
 * writes them. Firestore today; another database needs only a new store.
 *
 * Choices live in their own document (project_features/{projectId}), not on the
 * project document: browsers write project documents directly, so a flag there
 * could be switched back on by anyone, and saving Edit Project would overwrite it.
 */
import type { ProjectFeatureKey, ProjectFeatureMap } from '../utils/projectFeatures';

export interface ProjectFeatureAuditEntry {
  projectId: string;
  feature: ProjectFeatureKey;
  oldValue: boolean;
  newValue: boolean;
  userEmail: string;
  timestamp: string;
}

export interface ProjectFeatureStore {
  /** Saved choices; an empty object when none were saved. */
  get(projectId: string): Promise<ProjectFeatureMap>;
  save(projectId: string, features: Record<ProjectFeatureKey, boolean>, audit: ProjectFeatureAuditEntry[], updatedBy: string): Promise<void>;
}

export const PROJECT_FEATURES_COLLECTION = 'project_features';
export const PROJECT_FEATURE_AUDIT_COLLECTION = 'project_feature_audit';

export function createMemoryProjectFeatureStore() {
  const features = new Map<string, ProjectFeatureMap>();
  const audit: ProjectFeatureAuditEntry[] = [];
  const store: ProjectFeatureStore & { audit: ProjectFeatureAuditEntry[] } = {
    audit,
    async get(projectId) { return { ...(features.get(projectId) || {}) }; },
    async save(projectId, next, entries) {
      features.set(projectId, { ...next });
      audit.push(...entries);
    }
  };
  return store;
}

export function createFirestoreProjectFeatureStore(db: any): ProjectFeatureStore {
  return {
    async get(projectId) {
      const snap = await db.collection(PROJECT_FEATURES_COLLECTION).doc(projectId).get();
      const saved = snap.exists ? snap.data()?.features : null;
      return saved && typeof saved === 'object' ? { ...saved } : {};
    },
    async save(projectId, features, audit, updatedBy) {
      const batch = db.batch();
      batch.set(db.collection(PROJECT_FEATURES_COLLECTION).doc(projectId), {
        projectId,
        features,
        updatedBy,
        updatedAt: new Date().toISOString()
      }, { merge: true });
      for (const entry of audit) batch.set(db.collection(PROJECT_FEATURE_AUDIT_COLLECTION).doc(), entry);
      await batch.commit();
    }
  };
}
