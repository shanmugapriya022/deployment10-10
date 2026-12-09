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
  for (const story of ['PERF-API-JMX', 'PERF-API-REPORT']) {
    const after = perf.slice(perf.indexOf(story), perf.indexOf(story) + 800);
    assert.match(after, /creditsConsumed: 50,/, `${story} charges 50`);
  }
});

test('Performance API Testing and Web Performance charges pass the real project ID', () => {
  const perf = fs.readFileSync(path.join(process.cwd(), 'components/PerformanceTesting.tsx'), 'utf8');
  for (const story of ['PERF-API-JMX', 'PERF-API-REPORT']) {
    const call = perf.slice(perf.lastIndexOf('addTokenLog({', perf.indexOf(story)), perf.indexOf(story));
    assert.match(call, /projectId: project\.id/, `${story} charge must pass project.id`);
  }
  const web = fs.readFileSync(path.join(process.cwd(), 'components/PerformanceTestingWorkflow.tsx'), 'utf8');
  const webCall = web.slice(web.lastIndexOf('addTokenLog({', web.indexOf('PERF-WEB-CHECKOUT')), web.indexOf('PERF-WEB-CHECKOUT'));
  assert.match(webCall, /projectId: project\?\.id/);
});
