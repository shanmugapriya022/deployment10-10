/**
 * Project feature endpoints and the gate that blocks calls to a switched-off
 * feature. The gate runs before the route handler, so a blocked request never
 * reaches Gemini, a browser launch or file processing.
 */
import type { Express, NextFunction, Request, Response } from 'express';
import {
  ProjectFeatureKey,
  ProjectFeatureMap,
  featureChanges,
  featureDisabledBody,
  featureForAiFunction,
  featureForRoute,
  isProjectFeatureEnabled,
  resolveProjectFeatures,
  validateProjectFeatureUpdate
} from '../utils/projectFeatures';
import type { ProjectFeatureStore } from './projectFeatureStore';

export interface ProjectFeatureRouteOptions {
  store: ProjectFeatureStore;
  /** The signed-in user's email from the request's login token, or null. */
  signedInEmail: (req: Request) => Promise<string | null>;
  isSuperAdmin: (email: string) => Promise<boolean>;
  /** True when the user may open this project (member, owner or Super Admin). */
  canAccessProject: (email: string, projectId: string) => Promise<boolean>;
  now?: () => Date;
  cacheMs?: number;
}

const cleanProjectId = (value: unknown): string => {
  const id = String(value ?? '').trim();
  // Firestore document ids: no slashes, sensible length.
  return id && id.length <= 200 && !id.includes('/') ? id : '';
};

/**
 * The project a request is for: the explicit project in the body or query
 * first, then the X-Project-Id header the app adds to its own API calls.
 */
export const projectIdForRequest = (req: Request): string =>
  cleanProjectId(req.body?.projectId) ||
  cleanProjectId(req.body?.userContext?.projectId) ||
  cleanProjectId(req.query?.projectId) ||
  cleanProjectId(req.get('x-project-id'));

/** The switchable feature a request belongs to, or null for core and shared routes. */
export const featureForRequest = (req: Request): ProjectFeatureKey | null => {
  // Full path: under app.use('/api', ...) req.path no longer starts with /api.
  const path = `${req.baseUrl || ''}${req.path || ''}` || String(req.originalUrl || '').split('?')[0];
  if (req.method === 'POST' && path.replace(/\/+$/, '') === '/api/gemini/call') {
    return featureForAiFunction(req.body?.functionName, Array.isArray(req.body?.args) ? req.body.args : undefined);
  }
  return featureForRoute(path);
};

export function createProjectFeatureGate(store: ProjectFeatureStore, cacheMs = 15000, now: () => number = Date.now) {
  const cache = new Map<string, { features: ProjectFeatureMap; at: number }>();

  const getFeatures = async (projectId: string): Promise<ProjectFeatureMap> => {
    const cached = cache.get(projectId);
    if (cached && now() - cached.at < cacheMs) return cached.features;
    const features = await store.get(projectId);
    cache.set(projectId, { features, at: now() });
    return features;
  };

  const isEnabled = async (projectId: string, feature: ProjectFeatureKey) =>
    isProjectFeatureEnabled(await getFeatures(projectId), feature);

  /** Blocks one route for one feature (use on single routes). */
  const requireFeature = (feature: ProjectFeatureKey | ((req: Request) => ProjectFeatureKey | null)) =>
    async (req: Request, res: Response, next: NextFunction) => {
      const key = typeof feature === 'function' ? feature(req) : feature;
      const projectId = key ? projectIdForRequest(req) : '';
      if (!key || !projectId) return next();
      try {
        if (await isEnabled(projectId, key)) return next();
        return res.status(403).json(featureDisabledBody(key));
      } catch (error: any) {
        // The choices could not be read: keep today's behaviour rather than block everyone.
        console.warn(`[Project features] Could not read features for ${projectId}; allowing ${key}:`, error?.message || error);
        return next();
      }
    };

  return {
    getFeatures,
    isEnabled,
    requireFeature,
    /** One middleware for every switchable route (mounted before the routes). */
    gateAll: requireFeature(featureForRequest),
    forget: (projectId: string) => cache.delete(projectId)
  };
}

export function registerProjectFeatureRoutes(app: Express, options: ProjectFeatureRouteOptions) {
  const gate = createProjectFeatureGate(options.store, options.cacheMs ?? 15000);
  const now = options.now || (() => new Date());

  const authorize = async (req: Request, res: Response): Promise<{ email: string; projectId: string; superAdmin: boolean } | null> => {
    const email = await options.signedInEmail(req);
    if (!email) { res.status(401).json({ error: 'Sign in is required.' }); return null; }
    const projectId = cleanProjectId(req.params.projectId);
    if (!projectId) { res.status(400).json({ error: 'A valid project is required.' }); return null; }
    const superAdmin = await options.isSuperAdmin(email);
    if (!superAdmin && !(await options.canAccessProject(email, projectId))) {
      res.status(403).json({ error: 'You do not have access to this project.' });
      return null;
    }
    return { email, projectId, superAdmin };
  };

  app.get('/api/projects/:projectId/features', async (req, res) => {
    try {
      const auth = await authorize(req, res);
      if (!auth) return;
      const saved = await options.store.get(auth.projectId);
      res.json({ projectId: auth.projectId, saved, features: resolveProjectFeatures(saved), canEdit: auth.superAdmin });
    } catch (error: any) {
      console.error('[Project features] Read failed:', error?.message || error);
      res.status(500).json({ error: 'Could not load project features.' });
    }
  });

  app.put('/api/projects/:projectId/features', async (req, res) => {
    try {
      const auth = await authorize(req, res);
      if (!auth) return;
      if (!auth.superAdmin) return res.status(403).json({ error: 'Only Super Admins can change project features.' });
      const current = await options.store.get(auth.projectId);
      const result = validateProjectFeatureUpdate(current, req.body?.features);
      if (!result.ok || !result.features) return res.status(400).json({ error: result.error });
      const timestamp = now().toISOString();
      const audit = featureChanges(current, result.features).map(change => ({
        ...change,
        projectId: auth.projectId,
        userEmail: auth.email,
        timestamp
      }));
      if (audit.length > 0) await options.store.save(auth.projectId, result.features, audit, auth.email);
      gate.forget(auth.projectId);
      res.json({ projectId: auth.projectId, saved: result.features, features: resolveProjectFeatures(result.features), changed: audit.length });
    } catch (error: any) {
      console.error('[Project features] Save failed:', error?.message || error);
      res.status(500).json({ error: 'Could not save project features.' });
    }
  });

  return gate;
}
