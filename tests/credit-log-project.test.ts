import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveLogProjectId } from '../utils/creditLogProject';

test('a charge without a project ID uses the open project\'s real ID when the names match', () => {
  assert.equal(resolveLogProjectId(undefined, 'Sneha', { id: 'aB3xYz', name: 'Sneha' }), 'aB3xYz');
  assert.equal(resolveLogProjectId('', 'sneha ', { id: 'aB3xYz', name: 'Sneha' }), 'aB3xYz');
});

test('an explicit project ID is kept, and another project\'s ID is never borrowed', () => {
  assert.equal(resolveLogProjectId('real-id', 'Sneha', { id: 'other', name: 'Sneha' }), 'real-id');
  assert.equal(resolveLogProjectId(undefined, 'Sneha', { id: 'other', name: 'Banking' }), 'proj-sneha');
  assert.equal(resolveLogProjectId(undefined, 'Sneha', {}), 'proj-sneha');
});

test('API Performance Testing costs 50 per action everywhere the price is defined', async () => {
  const { FEATURE_CREDIT_CONFIG } = await import('../creditConfig');
  assert.deepEqual(FEATURE_CREDIT_CONFIG.api_performance.trial, { analysis: 50, copy: 50, download: 50 });
  assert.deepEqual(FEATURE_CREDIT_CONFIG.api_performance.paid, { analysis: 50, copy: 50, download: 50 });
  assert.equal(FEATURE_CREDIT_CONFIG.web_performance.trial.analysis, 100, 'Web Performance price is unchanged');

  const service = fs.readFileSync(path.join(process.cwd(), 'services/creditService.ts'), 'utf8');
  assert.equal((service.match(/API_PERFORMANCE_TESTING: \{\s*analysis: 50,/g) || []).length, 2, 'Trial and Paid plan tables');
  assert.match(service, /displayName: 'API performance testing',\s*trial: \{ analysis: 50, export: 50 \},\s*paid: \{ analysis: 50, export: 50 \}/);
  const server = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf8');
  assert.match(server, /f\.includes\('perf'\)\)\) \{\s*if \(isExport\) return 50;\s*return 50;/);

  const perf = fs.readFileSync(path.join(process.cwd(), 'components/PerformanceTesting.tsx'), 'utf8');
  // Both actions charge the api_performance 'analysis' price (50) above.
  for (const story of ['PERF-API-JMX', 'PERF-API-REPORT']) {
    assert.match(perf, new RegExp(`chargeApiPerformance\\(\\s*'${story}'`), `${story} charges through the server`);
  }
});

test('Performance API Testing and Web Performance charges pass the real project ID', () => {
  const perf = fs.readFileSync(path.join(process.cwd(), 'components/PerformanceTesting.tsx'), 'utf8');
  assert.match(perf, /deductProjectCredits\(\s*project\.id,\s*'api_performance',\s*'analysis'/, 'charged once, on the server, against project.id');
  assert.doesNotMatch(perf, /addTokenLog\(/, 'no browser-only charge that later disappears');
  const service = fs.readFileSync(path.join(process.cwd(), 'geminiService.ts'), 'utf8');
  for (const fn of ['analyzePerformanceResults', 'generateJMeterArtifacts', 'generatePerformanceScenarios']) {
    assert.match(service, new RegExp(`functionName === '${fn}'(?: \\|\\||,)`), `the ${fn} AI call does not charge again`);
  }
  const web = fs.readFileSync(path.join(process.cwd(), 'components/PerformanceTestingWorkflow.tsx'), 'utf8');
  const webCall = web.slice(web.lastIndexOf('addTokenLog({', web.indexOf('PERF-WEB-CHECKOUT')), web.indexOf('PERF-WEB-CHECKOUT'));
  assert.match(webCall, /projectId: project\?\.id/);
});

test('a charge saved under the project\'s "proj-<name>" alias belongs to that project only', async () => {
  const { isProjectNameAliasId } = await import('../utils/creditLogProject');
  assert.equal(isProjectNameAliasId('proj-project-automatiqa', 'Project AutomatiQA'), true);
  assert.equal(isProjectNameAliasId('PROJ-project---automatiqa-testing', 'Project - AutomatiQA Testing'), true);
  assert.equal(isProjectNameAliasId('proj-project-automatiqa', 'Project AutomatiQA Testing'), false);
  assert.equal(isProjectNameAliasId('aB3xYz', 'aB3xYz'), false, 'a real ID is never treated as a name alias');
  assert.equal(isProjectNameAliasId('proj-', ''), false);
});

test('credits used in a cycle never drop when a source briefly misses a charge', async () => {
  const { applyCycleUsageMark } = await import('../utils/creditLogProject');
  const marks = new Map();
  const cycle = 1_700_000_000_000;
  // The header bar alternated between these two values every few seconds.
  assert.equal(applyCycleUsageMark(marks, 'id:p1', cycle, 250), 250);
  assert.equal(applyCycleUsageMark(marks, 'id:p1', cycle, 200), 250);
  assert.equal(applyCycleUsageMark(marks, 'id:p1', cycle, 300), 300, 'a new charge still raises it');
  assert.equal(applyCycleUsageMark(marks, 'id:p1', cycle - 1000, 0), 300, 'an older cycle\'s record is stale');
  assert.equal(applyCycleUsageMark(marks, 'id:p1', cycle + 1000, 0), 0, 'a renewal starts the new cycle at 0');
  assert.equal(applyCycleUsageMark(marks, 'id:p2', cycle, 40), 40, 'projects are tracked separately');
});

test('the credit summary counts logs for the caller\'s project ID, not only the cached plan record\'s', () => {
  const service = fs.readFileSync(path.join(process.cwd(), 'services/tokenConsumptionService.ts'), 'utf8');
  assert.match(service, /const matchIds = Array\.from\(new Set\(\[projectId, plan\.projectId\]/);
  assert.match(service, /isProjectNameAliasId\(lpidNorm, targetName\)/);
  assert.match(service, /applyCycleUsageMark\(\s*projectCycleUsageMarks/);
  const server = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf8');
  assert.match(server, /isProjectNameAliasId\(logProjId, plan\.projectName\)/);
});
