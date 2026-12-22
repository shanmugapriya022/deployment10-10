import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import express from 'express';
import type { AddressInfo } from 'node:net';
import {
  PROJECT_FEATURES,
  featureForAiFunction,
  featureForRoute,
  isProjectFeatureEnabled,
  isTabAllowed,
  resolveProjectFeatures,
  validateProjectFeatureUpdate,
  dependentFeatures
} from '../utils/projectFeatures.ts';
import { registerProjectFeatureRoutes } from '../services/projectFeatureRoutes.ts';
import { createMemoryProjectFeatureStore } from '../services/projectFeatureStore.ts';

// ---- Registry and rules ----

test('an existing project with no saved choices keeps every feature', () => {
  const resolved = resolveProjectFeatures(undefined);
  assert.ok(PROJECT_FEATURES.every(feature => feature.default === true));
  assert.ok(Object.values(resolved).every(Boolean));
  for (const tab of ['scripts', 'record_play', 'api', 'performance', 'ui_testing', 'reports', 'settings_jira', 'execution_scripts']) {
    assert.equal(isTabAllowed({}, tab), true, tab);
  }
});

test('core pages can never be switched off', () => {
  for (const tab of ['dashboard', 'projects', 'ai_user_generator', 'scenarios', 'cases', 'manual', 'execution_manual_cases', 'user_management', 'payments_admin', 'settings_credits']) {
    assert.equal(isTabAllowed({ scriptGenerator: false, webRecordPlay: false, mobileRecordPlay: false, apiTesting: false, reports: false }, tab), true, tab);
  }
});

test('a feature whose dependency is off is treated as off', () => {
  assert.equal(isProjectFeatureEnabled({ apiTesting: false, apiExecution: true }, 'apiExecution'), false);
  assert.equal(isProjectFeatureEnabled({ scriptGenerator: false, webRecordPlay: false, mobileRecordPlay: true }, 'scriptExecution'), true);
  assert.equal(isProjectFeatureEnabled({ scriptGenerator: false, webRecordPlay: false, mobileRecordPlay: false }, 'scriptExecution'), false);
  assert.deepEqual(dependentFeatures({}, 'apiTesting'), ['apiExecution']);
});

test('unknown keys, non-boolean values and unmet dependencies are refused', () => {
  assert.match(validateProjectFeatureUpdate({}, { madeUp: true }).error!, /Unknown feature/);
  assert.match(validateProjectFeatureUpdate({}, { apiTesting: 'no' }).error!, /true or false/);
  assert.match(validateProjectFeatureUpdate({}, { apiTesting: 1 }).error!, /true or false/);
  assert.match(validateProjectFeatureUpdate({}, null).error!, /object/);
  assert.match(validateProjectFeatureUpdate({}, []).error!, /object/);
  assert.match(validateProjectFeatureUpdate({}, { apiTesting: false }).error!, /API Execution cannot be on/);
  const ok = validateProjectFeatureUpdate({}, { apiTesting: false, apiExecution: false });
  assert.equal(ok.ok, true);
  assert.equal(ok.features!.apiTesting, false);
  assert.equal(ok.features!.scriptGenerator, true);
});

test('routes and AI functions map to their feature; core ones map to none', () => {
  assert.equal(featureForRoute('/api/start-recording'), 'webRecordPlay');
  assert.equal(featureForRoute('/api/run-playback'), 'webRecordPlay');
  assert.equal(featureForRoute('/api/run-playback/otp'), null, 'a running playback can still take its OTP');
  assert.equal(featureForRoute('/api/run-playback/session/close'), null);
  assert.equal(featureForRoute('/api/mobile/app/install'), 'mobileRecordPlay');
  assert.equal(featureForRoute('/api/integration/jira/issues'), 'jiraIntegration');
  assert.equal(featureForRoute('/api/projects/abc/features'), null);
  assert.equal(featureForRoute('/api/credits/deduct'), null);
  assert.equal(featureForAiFunction('generateAutomationScript'), 'scriptGenerator');
  assert.equal(featureForAiFunction('generateApiTestSuite'), 'apiTesting');
  assert.equal(featureForAiFunction('generateFlowAutomationProject', [{ platform: 'mobile' }]), 'mobileRecordPlay');
  assert.equal(featureForAiFunction('generateScenarios'), null, 'AI Scenarios are core');
  assert.equal(featureForAiFunction('generateTestCases'), null);
});

// ---- Server: endpoints and gate ----

const USERS: Record<string, { superAdmin: boolean; projects: string[] }> = {
  'super@test.example': { superAdmin: true, projects: [] },
  'member@test.example': { superAdmin: false, projects: ['A', 'B'] },
  'outsider@test.example': { superAdmin: false, projects: [] }
};

async function startServer() {
  const store = createMemoryProjectFeatureStore();
  // Project data kept elsewhere; feature saves must never touch it.
  const projectData: Record<string, { apiTestSuites: string[] }> = { A: { apiTestSuites: ['suite-1'] }, B: { apiTestSuites: ['suite-2'] } };
  const calls = { gemini: 0, recording: 0 };
  const app = express();
  app.use(express.json());
  const gate = registerProjectFeatureRoutes(app, {
    store,
    signedInEmail: async req => { const email = req.get('x-test-user'); return email && USERS[email] ? email : null; },
    isSuperAdmin: async email => Boolean(USERS[email]?.superAdmin),
    canAccessProject: async (email, projectId) => Boolean(USERS[email]?.projects.includes(projectId)),
    cacheMs: 0
  });
  app.use('/api', gate.gateAll);
  app.post('/api/gemini/call', (_req, res) => { calls.gemini++; res.json({ success: true }); });
  app.post('/api/start-recording', (_req, res) => { calls.recording++; res.json({ success: true }); });
  app.post('/api/integration/jira/test', (_req, res) => res.json({ success: true }));
  const server = await new Promise<import('node:http').Server>(resolve => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (path: string, options: { method?: string; user?: string; project?: string; body?: any } = {}) => fetch(`${base}${path}`, {
    method: options.method || 'POST',
    headers: { 'Content-Type': 'application/json', ...(options.user ? { 'x-test-user': options.user } : {}), ...(options.project ? { 'X-Project-Id': options.project } : {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  return { store, projectData, calls, call, close: () => server.close() };
}

test('only Super Admins can change features; others are refused by the API', async () => {
  const s = await startServer();
  try {
    let res = await s.call('/api/projects/A/features', { method: 'PUT', user: 'member@test.example', body: { features: { apiTesting: false, apiExecution: false } } });
    assert.equal(res.status, 403);
    res = await s.call('/api/projects/A/features', { method: 'PUT', body: { features: { reports: false } } });
    assert.equal(res.status, 401);
    res = await s.call('/api/projects/A/features', { method: 'GET', user: 'outsider@test.example' });
    assert.equal(res.status, 403, 'non-members cannot read another project');
    res = await s.call('/api/projects/A/features', { method: 'GET', user: 'member@test.example' });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).canEdit, false, 'members see the settings read-only');
    res = await s.call('/api/projects/A/features', { method: 'PUT', user: 'super@test.example', body: { features: { madeUp: true } } });
    assert.equal(res.status, 400);
    res = await s.call('/api/projects/A/features', { method: 'PUT', user: 'super@test.example', body: { features: { apiTesting: false } } });
    assert.equal(res.status, 400, 'API Execution still needs API Testing');
  } finally { s.close(); }
});

test('switching a feature off in project A blocks it there only, before any Gemini call', async () => {
  const s = await startServer();
  try {
    const res = await s.call('/api/projects/A/features', { method: 'PUT', user: 'super@test.example', body: { features: { apiTesting: false, apiExecution: false, webRecordPlay: false } } });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).changed, 3);

    const blocked = await s.call('/api/gemini/call', { project: 'A', body: { functionName: 'generateApiTestSuite', args: [] } });
    assert.equal(blocked.status, 403);
    assert.deepEqual({ ...(await blocked.json()), message: undefined }, { error: 'FEATURE_DISABLED', feature: 'apiTesting', message: undefined });
    assert.equal(s.calls.gemini, 0, 'a blocked request makes no Gemini call');

    const recording = await s.call('/api/start-recording', { body: { projectId: 'A' } });
    assert.equal(recording.status, 403);
    assert.equal(s.calls.recording, 0);

    // Project B is not affected.
    assert.equal((await s.call('/api/gemini/call', { project: 'B', body: { functionName: 'generateApiTestSuite', args: [] } })).status, 200);
    assert.equal((await s.call('/api/start-recording', { body: { projectId: 'B' } })).status, 200);
    // Core AI functions still work in project A.
    assert.equal((await s.call('/api/gemini/call', { project: 'A', body: { functionName: 'generateScenarios', args: [] } })).status, 200);
    // Features left on still work in project A.
    assert.equal((await s.call('/api/integration/jira/test', { project: 'A', body: {} })).status, 200);
    assert.equal(s.calls.gemini, 2);
  } finally { s.close(); }
});

test('switching off and on again keeps the data and records every change', async () => {
  const s = await startServer();
  try {
    await s.call('/api/projects/A/features', { method: 'PUT', user: 'super@test.example', body: { features: { apiTesting: false, apiExecution: false } } });
    await s.call('/api/projects/A/features', { method: 'PUT', user: 'super@test.example', body: { features: { apiTesting: true, apiExecution: true } } });
    assert.deepEqual(s.projectData.A.apiTestSuites, ['suite-1'], 'project data is untouched');
    assert.equal((await s.call('/api/gemini/call', { project: 'A', body: { functionName: 'generateApiTestSuite', args: [] } })).status, 200);
    assert.equal(s.store.audit.length, 4);
    const first = s.store.audit[0];
    assert.equal(first.projectId, 'A');
    assert.equal(first.userEmail, 'super@test.example');
    assert.equal(first.oldValue, true);
    assert.equal(first.newValue, false);
    assert.ok(first.timestamp);
  } finally { s.close(); }
});

// ---- Browser wiring ----

const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');

test('switched-off features are hidden from the menu and their pages are guarded', () => {
  assert.match(app, /\]\.filter\(item => tabAllowed\(item\.id\)\);\s*\n\s*const automationSubItems/);
  assert.match(app, /'Record and Play'[^\]]*\]\.filter\(item => tabAllowed\(item\.id\)\)/);
  assert.match(app, /const bottomNavItems = \[[\s\S]*?\n  \]\.filter\(item => tabAllowed\(item\.id\)\);/);
  assert.match(app, /\]\.filter\(subItem => tabAllowed\(subItem\.id\)\)\.map/);
  assert.match(app, /if \(activeProject && !tabAllowed\(activeTab\)\) \{\s*return <FeatureDisabledPage/);
});

test('feature choices reload when the project changes or are saved', () => {
  assert.match(app, /setActiveProjectForApi\(activeProjectId\);/);
  assert.match(app, /loadProjectFeatures\(activeProjectId\)/);
  assert.match(app, /window\.addEventListener\(PROJECT_FEATURES_EVENT, onChange\)/);
  assert.match(app, /\}, \[activeProjectId, user\?\.email\]\);/);
});

test('the Features section is in both Create Project and Edit Project, editable by Super Admins only', () => {
  const list = readFileSync(new URL('../components/ProjectList.tsx', import.meta.url), 'utf8');
  assert.match(list, /<ProjectFeaturesEditor canEdit=\{canEditFeatures\} onDraftChange=\{handleNewFeatureDraft\} \/>/);
  assert.match(list, /<ProjectFeaturesEditor projectId=\{editingProject\.id\} canEdit=\{canEditFeatures\} \/>/);
  assert.match(list, /const canEditFeatures = canCreateProject/);
});

test('the server gate runs before every other API route', () => {
  const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  const gateAt = server.indexOf("app.use('/api', projectFeatureGate.gateAll);");
  assert.ok(gateAt > 0);
  const firstRoute = server.search(/app\.(get|post|put|delete|patch)\("\/api\/(?!health)/);
  assert.ok(gateAt < firstRoute, 'gate is mounted before the routes it protects');
});

test('browsers cannot write feature switches directly', () => {
  const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /match \/project_features\/\{projectId\} \{\s*allow read: if isAuthenticated\(\);\s*allow create, update, delete: if false;/);
  assert.match(rules, /match \/project_feature_audit\/\{entryId\} \{\s*allow read: if isSuperAdmin\(\);\s*allow create, update, delete: if false;/);
});
