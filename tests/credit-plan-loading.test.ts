import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { terminate } from 'firebase/firestore';

// The header credit bar can calculate before the stored plans have loaded.
const DAY = 24 * 60 * 60 * 1000;
const start = Date.now() - 20 * DAY;
const storedPlan = {
  projectId: 'aB3xYz', projectName: 'Project AutomatiQA', planType: 'Paid', allocatedCredits: 1000,
  validityDays: 30, consumedCredits: 320, cycleStartTimestamp: start, cycleEndTimestamp: start + 30 * DAY, status: 'active'
};

const store = new Map<string, string>();
const g = globalThis as any;
g.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); }
};
let serverUp = false;
g.fetch = async () => ({ ok: serverUp, status: serverUp ? 200 : 503, json: async () => ({ success: true, plans: [storedPlan] }) });

// Firebase keeps handles open after the tests finish.
after(() => { setTimeout(() => process.exit(), 100); });

test('usage calculated before the plan loads does not hide the real usage afterwards', async () => {
  const { db } = await import('../firebase');
  await terminate(db); // never contact the real database from a test
  const { getProjectCreditSummary, getProjectPlans, getProjectPlanSync, syncAndUpdateCachedPlans } = await import('../services/tokenConsumptionService');
  const summary = (id = 'aB3xYz', name = 'Project AutomatiQA') => getProjectCreditSummary(id, name, []);

  assert.equal(summary().isPlanLoading, true, 'the temporary plan is reported as loading');
  syncAndUpdateCachedPlans({ ...getProjectPlanSync('aB3xYz', 'Project AutomatiQA'), consumedCredits: 10 }, 'aB3xYz');
  assert.equal(summary().isPlanLoading, true, 'the temporary plan is never saved as the real one');
  await getProjectPlans();
  assert.equal(summary().isPlanLoading, true, 'a failed load is not an answer');

  serverUp = true;
  await getProjectPlans();
  const loaded = summary();
  assert.equal(loaded.isPlanLoading, false);
  assert.deepEqual([loaded.usedCredits, loaded.remainingCredits, loaded.totalPool], [320, 680, 1000]);

  const unknown = summary('zZ9other', 'Banking');
  assert.equal(unknown.isPlanLoading, false, 'a project without a stored plan does not load forever');
  assert.equal(unknown.totalPool, 100, 'it keeps the Trial default');
});

test('"no project" is pending until every project source has answered for this user', async () => {
  const { isActiveProjectPending } = await import('../utils/projectLoadState');
  const base = { hasActiveProject: false, hasSelectedProject: false, userEmail: 'User@example.com', projectsAnsweredFor: null, projectVisibilityReady: true };
  assert.equal(isActiveProjectPending(base), true, 'the list has not arrived');
  assert.equal(isActiveProjectPending({ ...base, projectsAnsweredFor: 'other@example.com' }), true, 'it arrived for a previous user');
  assert.equal(isActiveProjectPending({ ...base, projectsAnsweredFor: 'user@example.com', projectVisibilityReady: false }), true);
  assert.equal(isActiveProjectPending({ ...base, projectsAnsweredFor: 'user@example.com' }), false, 'the user really has no project');
  assert.equal(isActiveProjectPending({ ...base, hasActiveProject: true }), true, 'a stand-in project is not shown');
  assert.equal(isActiveProjectPending({ ...base, hasActiveProject: true, hasSelectedProject: true }), false);
});
