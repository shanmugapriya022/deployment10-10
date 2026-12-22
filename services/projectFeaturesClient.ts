/**
 * Browser side of project features: loads and saves the choices, tells the app
 * when they change, and adds the open project's id to the app's own API calls
 * so the server can block switched-off features.
 */
import { safeFetchJson } from './apiUtils';
import {
  FEATURE_DISABLED_CODE,
  ProjectFeatureKey,
  ProjectFeatureMap,
  ResolvedProjectFeatures,
  resolveProjectFeatures
} from '../utils/projectFeatures';

export const PROJECT_FEATURES_EVENT = 'project-features-updated';

export interface ProjectFeatureState {
  projectId: string;
  saved: ProjectFeatureMap;
  features: ResolvedProjectFeatures;
  canEdit: boolean;
}

const cache = new Map<string, ProjectFeatureState>();

export const getCachedProjectFeatures = (projectId?: string | null): ProjectFeatureState | null =>
  (projectId && cache.get(projectId)) || null;

const remember = (state: ProjectFeatureState) => {
  cache.set(state.projectId, state);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PROJECT_FEATURES_EVENT, { detail: state }));
  }
  return state;
};

export async function loadProjectFeatures(projectId: string): Promise<ProjectFeatureState> {
  const response = await safeFetchJson<ProjectFeatureState>(`/api/projects/${encodeURIComponent(projectId)}/features`);
  if (!response.ok || !response.data) throw new Error(response.error || (response.data as any)?.error || 'Could not load project features.');
  return remember({
    projectId,
    saved: response.data.saved || {},
    features: response.data.features || resolveProjectFeatures(response.data.saved),
    canEdit: Boolean(response.data.canEdit)
  });
}

export async function saveProjectFeatures(projectId: string, features: Partial<Record<ProjectFeatureKey, boolean>>): Promise<ProjectFeatureState> {
  const response = await safeFetchJson<any>(`/api/projects/${encodeURIComponent(projectId)}/features`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ features })
  });
  if (!response.ok || !response.data) throw new Error((response.data as any)?.error || response.error || 'Could not save project features.');
  const previous = cache.get(projectId);
  return remember({
    projectId,
    saved: response.data.saved || {},
    features: response.data.features || resolveProjectFeatures(response.data.saved),
    canEdit: previous?.canEdit ?? true
  });
}

/** True when a server answer says the feature is switched off for this project. */
export const isFeatureDisabledResponse = (body: any): boolean => body?.error === FEATURE_DISABLED_CODE;

// ---- Project id on the app's own API calls ----

let activeProjectId = '';
let installed = false;

export const setActiveProjectForApi = (projectId?: string | null) => { activeProjectId = String(projectId || ''); };

const isOwnApiCall = (url: string): boolean => {
  if (url.startsWith('/api/')) return true;
  try {
    const parsed = new URL(url, window.location.href);
    return parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/');
  } catch {
    return false;
  }
};

/**
 * Adds X-Project-Id to same-origin /api calls. Nothing else in the request
 * changes, and calls to other sites (such as the playback agent) are untouched.
 */
export function installProjectHeaderOnApiCalls() {
  if (installed || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  installed = true;
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (activeProjectId && isOwnApiCall(url)) {
        const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
        if (!headers.has('X-Project-Id')) headers.set('X-Project-Id', activeProjectId);
        return originalFetch(input, { ...(init || {}), headers });
      }
    } catch { /* Fall through to the unchanged request. */ }
    return originalFetch(input, init);
  };
}
