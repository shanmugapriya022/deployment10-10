import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { planScenarioCount, wantsComprehensiveScenarios, MAX_GENERAL_SCENARIOS, MAX_SCENARIOS_PER_STORY_ITEM } from '../utils/scenarioCount';
import { pollDocumentJob, JOB_LOST_MESSAGE, JOB_STALLED_MESSAGE } from '../utils/documentJobPoll';
import { waitForCloudSync } from '../utils/cloudSync';
import { buildScriptSuite, isRateLimitError } from '../utils/scriptSuiteBuilder';

const root = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

// ---------------------------------------------------------------- scenarios

test('a login URL or detailed description is not limited to 2-5 scenarios', () => {
  const plan = planScenarioCount({ comprehensive: true });
  assert.equal(plan.cap, MAX_GENERAL_SCENARIOS);
  assert.doesNotMatch(plan.directive, /2 to 5|1 to 2/);
  assert.match(plan.directive, /wrong password/);
  assert.match(plan.directive, /blank password/);
  assert.match(plan.directive, /12 to 20/);

  const story = planScenarioCount({ isMultiStoryItem: true, storyLabel: '"US-1: Login"' });
  assert.equal(story.cap, MAX_SCENARIOS_PER_STORY_ITEM);
  assert.doesNotMatch(story.directive, /1 to 2/);

  const exact = planScenarioCount({ requestedCount: 30 });
  assert.equal(exact.cap, 30);
  assert.match(exact.directive, /EXACTLY 30/);
});

test('requests for positive and negative coverage are recognised', () => {
  assert.equal(wantsComprehensiveScenarios('Generate comprehensive positive and negative test scenarios'), true);
  assert.equal(wantsComprehensiveScenarios('cover all negative cases'), true);
  assert.equal(wantsComprehensiveScenarios('positive/negative'), true);
  assert.equal(wantsComprehensiveScenarios('Login page for the admin portal'), false);
});

test('the scenario generator no longer asks for "2 to 5" or caps a single input at 2 or 5', () => {
  const service = read('geminiService.ts');
  assert.doesNotMatch(service, /typically 2 to 5 scenarios/);
  assert.doesNotMatch(service, /Generate ONLY 1 to 2 concise/);
  assert.doesNotMatch(service, /isSingleStoryBatchItem \? 2 : 5/);
  assert.match(service, /isSingleStoryBatchItem = !coversScreenshots && Boolean\(options\?\.isMultiStoryPerItem\)/);
  const page = read('components/ScenarioGenerator.tsx');
  assert.doesNotMatch(page, /MAX_SCREENSHOT_SCENARIOS : 5\)/);
});

// ------------------------------------------------------- save to folder

test('Save to Folder closes the dialog without waiting for Firestore', () => {
  const page = read('components/ScenarioGenerator.tsx');
  const start = page.indexOf('const handleSaveScenariosToFolder');
  const body = page.slice(start, page.indexOf('const allNewScenariosSaved', start));
  assert.doesNotMatch(body, /await\s+Promise\.resolve\(onUpdateProject/);
  assert.ok(body.indexOf('setIsFolderSelectModalOpen(false)') > 0);
  assert.ok(body.indexOf('saved: true') > 0, 'generated scenarios are marked saved so the button is replaced');
});

test('a slow cloud write is reported as pending, not as a failure', async () => {
  let finish!: () => void;
  const slow = new Promise<void>(resolve => { finish = resolve; });
  assert.equal(await waitForCloudSync(slow, 5), 'pending');
  finish();
  assert.equal(await waitForCloudSync(Promise.resolve(), 50), 'done');
  await assert.rejects(waitForCloudSync(Promise.reject(new Error('permission-denied')), 50), /permission-denied/);
});

test('the AI test case save no longer shows the Firestore timeout error', () => {
  const page = read('components/TestCaseManager.tsx');
  assert.doesNotMatch(page, /Saving test cases timed out while syncing with Firestore/);
  assert.match(page, /waitForCloudSync\(firestoreSave/);
});

// ------------------------------------------------- document job polling

const fakeClock = () => {
  let time = 0;
  return { now: () => time, sleep: async (ms: number) => { time += ms; } };
};

test('a lost document job fails after 30s instead of loading for 15 minutes', async () => {
  const clock = fakeClock();
  await assert.rejects(pollDocumentJob({
    jobId: 'j1',
    fetchStatus: async () => ({ httpStatus: 404, data: { success: false } }),
    ...clock
  }), new RegExp(JOB_LOST_MESSAGE.slice(0, 40)));
  assert.ok(clock.now() <= 35_000);
});

test('a stalled job is resumed once with progress, then completes', async () => {
  const clock = fakeClock();
  let resumed = 0;
  const result = await pollDocumentJob({
    jobId: 'j2',
    fetchStatus: async () => {
      if (resumed === 0) return { httpStatus: 200, data: { success: true, status: 'PROCESSING', stage: 'Section 1/4', updatedAt: 'a' } };
      return clock.now() > 400_000
        ? { httpStatus: 200, data: { success: true, status: 'COMPLETED', scenarios: [{ title: 'S1' }] } }
        : { httpStatus: 200, data: { success: true, status: 'PROCESSING', stage: 'Section 2/4', updatedAt: String(clock.now()) } };
    },
    resume: async () => { resumed++; return true; },
    ...clock
  });
  assert.equal(resumed, 1);
  assert.equal(result.scenarios?.length, 1);
});

test('a job that stalls again after resuming stops with a clear error', async () => {
  const clock = fakeClock();
  let resumed = 0;
  await assert.rejects(pollDocumentJob({
    jobId: 'j3',
    fetchStatus: async () => ({ httpStatus: 200, data: { success: true, status: 'PROCESSING', stage: 'Section 1/4', updatedAt: 'same' } }),
    resume: async () => { resumed++; return true; },
    ...clock
  }), new RegExp(JOB_STALLED_MESSAGE.slice(0, 40)));
  assert.equal(resumed, 1);
  assert.ok(clock.now() < 15 * 60 * 1000);
});

test('a resumed job keeps the user instructions and login context', () => {
  const server = read('server.ts');
  const start = server.indexOf('/api/ai/testcases/resume-job/:jobId');
  const body = server.slice(start, start + 4000);
  assert.match(body, /aiInstructions: resumeInstructions/);
  assert.match(body, /loginContext:/);
  assert.match(body, /instructionAnalysis: resumeAnalysis/);
});

// ---------------------------------------------- 90-case script generation

const parse = (code: string) => JSON.parse(code);
const makeCases = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `id${i + 1}`, testCaseId: `TC-${i + 1}`, title: `Case ${i + 1}` }));
const answer = (cases: any[], context: any) => JSON.stringify([
  ...(context.batchNumber === 1 ? [{ path: 'pages/BasePage.ts', content: "import { Page } from '@playwright/test';\nexport class BasePage { constructor(public page: Page) {} }" }] : []),
  { path: `tests/batch${context.batchNumber}.spec.ts`, content: `import { test, expect } from '@playwright/test';\n${cases.map(tc => `test('${tc.testCaseId} works', async ({ page }) => { await expect(page).toHaveURL('/'); });`).join('\n')}` }
]);

test('90 test cases are generated in fewer, larger batches', async () => {
  let requests = 0;
  const result = await buildScriptSuite({
    cases: makeCases(90), config: { tool: 'Playwright', language: 'TypeScript' }, context: {}, parse,
    request: async (cases, context) => { requests++; return answer(cases, context); }
  });
  assert.deepEqual(result.missingCases, []);
  assert.equal(requests, 18);
  assert.match(result.code, /TC-90 works/);
});

test('AI rate limits are waited out instead of failing the generation', async () => {
  let rateLimited = 0;
  const pauses: number[] = [];
  const result = await buildScriptSuite({
    cases: makeCases(12), config: { tool: 'Playwright', language: 'TypeScript' }, context: {}, parse,
    sleep: async ms => { pauses.push(ms); },
    request: async (cases, context) => {
      if (rateLimited < 3) {
        rateLimited++;
        throw new Error('Gemini API rate limit or quota reached (HTTP 429). Please wait a moment.');
      }
      return answer(cases, context);
    }
  });
  assert.deepEqual(result.missingCases, []);
  assert.ok(pauses.length >= 1);
  assert.equal(isRateLimitError(new Error('Gemini AI service is temporarily unavailable (HTTP 503).')), true);
  assert.equal(isRateLimitError(new Error('Insufficient credits (quota)')), false);
  assert.equal(isRateLimitError(new Error('AI busy')), false);
});
