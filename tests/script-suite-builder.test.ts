import test from 'node:test';
import assert from 'node:assert/strict';
import { buildScriptSuite } from '../utils/scriptSuiteBuilder';
import { validateGeneratedSuite } from '../utils/scriptSuiteValidator';
import { AIJobManager } from '../services/centralGeminiService';

const config = { tool: 'Playwright', language: 'TypeScript' };
const makeCases = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `id${i + 1}`, testCaseId: `TC-${i + 1}`, title: `Case ${i + 1}` }));
const parse = (code: string) => JSON.parse(code);
const specFor = (name: string, cases: any[]) => ({
  path: `tests/${name}.spec.ts`,
  content: `import { test, expect } from '@playwright/test';\n${cases.map(tc => `test('${tc.testCaseId} works', async ({ page }) => { await expect(page).toHaveURL('/'); });`).join('\n')}`
});
const basePage = { path: 'pages/BasePage.ts', content: "import { Page } from '@playwright/test';\nexport class BasePage { constructor(public page: Page) {} }" };
const answer = (cases: any[], context: any) => JSON.stringify([...(context.batchNumber === 1 ? [basePage] : []), specFor(`batch${context.batchNumber}`, cases)]);
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('100 test cases are all generated, several batches at a time', async () => {
  let active = 0;
  let mostActive = 0;
  const progress: number[] = [];
  const result = await buildScriptSuite({
    cases: makeCases(100), config, context: {}, parse,
    onProgress: finished => progress.push(finished),
    request: async (cases, context) => {
      mostActive = Math.max(mostActive, ++active);
      await wait(2);
      active--;
      return answer(cases, context);
    }
  });
  assert.deepEqual(result.missingCases, []);
  assert.deepEqual(result.issues, []);
  assert.equal(mostActive, 3);
  assert.equal(progress.at(-1), 100);
  assert.match(result.code, /TC-100 works/);
});

test('a failing batch keeps the finished test cases and reports its own', async () => {
  const result = await buildScriptSuite({
    cases: makeCases(12), config, context: {}, parse,
    request: async (cases, context) => {
      if (context.batchNumber === 3) throw new Error('AI busy');
      return answer(cases, context);
    }
  });
  assert.deepEqual(result.missingCases.map(tc => tc.testCaseId), ['TC-7', 'TC-8', 'TC-9']);
  assert.match(result.code, /TC-12 works/);
});

test('a first batch that fails twice does not stop the others, but an AI outage stops quickly', async () => {
  let calls = 0;
  await assert.rejects(buildScriptSuite({
    cases: makeCases(100), config, context: {}, parse,
    request: async () => { calls++; throw new Error('AI busy'); }
  }), /AI busy/);
  assert.equal(calls, 2);

  const result = await buildScriptSuite({
    cases: makeCases(9), config, context: {}, parse,
    request: async (cases, context) => {
      if (context.batchNumber === 1) throw new Error('AI busy');
      return answer(cases, context);
    }
  });
  assert.equal(result.missingCases.length, 3);
});

test('two batches that write the same page file do not overwrite each other', async () => {
  const result = await buildScriptSuite({
    cases: makeCases(9), config, context: {}, parse,
    request: async (cases, context) => {
      await wait(2);
      if (context.batchNumber === 1) return answer(cases, context);
      const existing = (context.sharedFrameworkFiles || []).find((file: any) => file.path === 'pages/CartPage.ts');
      const method = `  async step${context.batchNumber}() { await this.page.reload(); }\n`;
      const content = existing
        ? existing.content.replace(/\}$/, `${method}}`)
        : `import { BasePage } from './BasePage';\nexport class CartPage extends BasePage {\n${method}}`;
      return JSON.stringify([{ path: 'pages/CartPage.ts', content }, specFor(`batch${context.batchNumber}`, cases)]);
    }
  });
  assert.match(result.code, /step2/);
  assert.match(result.code, /step3/);
  assert.deepEqual(result.missingCases, []);
});

test('BDD batches run one after another', async () => {
  let active = 0;
  let mostActive = 0;
  await buildScriptSuite({
    cases: makeCases(12), config, context: { isBdd: true }, parse,
    request: async (cases, context) => {
      mostActive = Math.max(mostActive, ++active);
      await wait(2);
      active--;
      return answer(cases, context);
    }
  });
  assert.equal(mostActive, 1);
});

test('correct code is not reported as incomplete', () => {
  const page = {
    path: 'pages/LoginPage.ts',
    content: `import { Page, Locator } from '@playwright/test';
export class LoginPage {
  constructor(public page: Page) {}
  async field(): Promise<Locator> { return this.page.getByPlaceholder('Enter your password'); }
  async pick() { await this.page.getByText(/\\{name/).click(); }
}`
  };
  const spec = {
    path: 'tests/login.spec.ts',
    content: `import { test, expect } from '@playwright/test';
import { LoginPage } from '../pages/LoginPage';
test('TC-1 same as previous password is rejected', async ({ page }) => {
  const loginPage = new LoginPage(page);
  await loginPage.pick();
  await expect(page.getByText('TODO list')).toBeVisible();
});`
  };
  const configFile = { path: 'playwright.config.ts', content: "import { defineConfig } from '@playwright/test';\nexport default defineConfig({\n  use: { baseURL: 'https://example.com' },\n});" };
  const tsconfig = { path: 'tsconfig.json', content: '{\n  // settings\n  "compilerOptions": { "strict": true },\n}' };
  assert.deepEqual(validateGeneratedSuite([page, spec, configFile, tsconfig], { ...config, testCaseIds: ['TC-1'] }), []);
});

test('TC-1 is not covered by a test for TC-10', () => {
  const issues = validateGeneratedSuite([specFor('a', [{ testCaseId: 'TC-10' }])], { ...config, testCaseIds: ['TC-1', 'TC-10'] });
  assert.deepEqual(issues.map(issue => issue.message), ['Test case TC-1 has no implemented test.']);
});

test('another server sees when a job is finished', async () => {
  const stored = new Map<string, any>();
  const db = {
    collection: () => ({
      doc: (id: string) => ({
        set: async (data: any) => {
          if (Object.values(data).includes(undefined)) throw new Error('Cannot use "undefined" as a Firestore value');
          stored.set(id, { ...stored.get(id), ...data });
        },
        get: async () => ({ exists: stored.has(id), data: () => ({ ...stored.get(id) }) })
      }),
      where: () => ({ where: () => ({ limit: () => ({ get: async () => ({ empty: true, docs: [] }) }) }) })
    })
  };
  const [owner, other] = [new AIJobManager(), new AIJobManager()];
  owner.setAdminDb(db);
  other.setAdminDb(db);
  const { id } = await owner.createOrAttachJob({ taskType: 'generateAutomationScript' });
  assert.equal((await other.getJob(id))?.status, 'QUEUED');
  await owner.executeJob(id, async () => 'script');
  const seen = await other.getJob(id);
  assert.equal(seen?.status, 'COMPLETED');
  assert.equal(seen?.result, 'script');
});
