import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { toSafeSheetName, createWorkbookFromRows } from '../utils/spreadsheetUtils';
import { appendGeneratedCases } from '../utils/generatedCaseAppend';
import { validateAppUrlFormat, checkAppUrlReachable } from '../utils/appUrlCheck';
import { removeDuplicateRequirementBlocks } from '../utils/requirementDedup';
import { applyBaseUrlToEnvFiles } from '../utils/envBaseUrl';
import { mergeAppendedFiles, casesWithoutTests, declaredTestNames } from '../utils/appendMerge';
import { orderTestCasesNaturally } from '../utils/testCaseOrder';
import { parseUrlDocMatchVerdict, isConfidentMismatch } from '../utils/urlDocMatch';
import { mergeAndDeduplicateScenarios, appUrlFromLoginContext } from '../services/largeFileTestCaseService';

// ---------- Excel download ----------
test('folder titles with ":" produce a valid Excel sheet name', async () => {
  assert.equal(toSafeSheetName('Workflow: demo video'), 'Workflow demo video');
  assert.equal(toSafeSheetName('Spec: PRD [v2] / final?'), 'Spec PRD v2 final');
  assert.equal(toSafeSheetName("'quoted'"), 'quoted');
  assert.equal(toSafeSheetName(':::'), 'Sheet1');
  assert.ok(toSafeSheetName('x'.repeat(50)).length <= 31);
  const workbook = new ExcelJS.Workbook();
  assert.doesNotThrow(() => workbook.addWorksheet(toSafeSheetName('App: www.example.com')));
  assert.doesNotThrow(() => createWorkbookFromRows([['a']], 'Workflow: login'));
});

// ---------- Regenerating into an existing folder ----------
test('a regeneration with the same numbered IDs is appended, renumbered, not dropped', () => {
  const existing = Array.from({ length: 10 }, (_, i) => ({ id: `old-${i}`, testCaseId: `TC-TS-1-${String(i + 1).padStart(2, '0')}`, title: `Old ${i}`, steps: ['a'] }));
  const incoming = Array.from({ length: 20 }, (_, i) => ({ id: `new-${i}`, testCaseId: `TC-TS-1-${String(i + 1).padStart(2, '0')}`, title: `New ${i}`, steps: ['b'] }));
  const appended = appendGeneratedCases(existing, incoming);
  assert.equal(appended.length, 20);
  assert.equal(appended[0].testCaseId, 'TC-TS-1-11');
  assert.equal(appended[19].testCaseId, 'TC-TS-1-30');
  assert.equal(new Set([...existing, ...appended].map(c => c.testCaseId)).size, 30);
});

test('identical cases (same title and steps) are not appended twice', () => {
  const existing = [{ id: 'a', testCaseId: 'TC-1', title: 'Login works', steps: ['1. Open', '2. Login'] }];
  const appended = appendGeneratedCases(existing, [
    { id: 'b', testCaseId: 'TC-1', title: 'Login  works', steps: ['1. open', '2. login'] },
    { id: 'c', testCaseId: 'TC-2', title: 'Logout works', steps: ['Logout'] }
  ]);
  assert.deepEqual(appended.map(c => c.id), ['c']);
});

// ---------- App URL validation ----------
test('invalid App URLs get a meaningful format error', () => {
  assert.equal(validateAppUrlFormat('https://app.example.com').ok, true);
  assert.equal(validateAppUrlFormat('app.example.com').normalizedUrl, 'https://app.example.com/');
  assert.match(validateAppUrlFormat('htp//broken').error || '', /not a valid/);
  assert.match(validateAppUrlFormat('https://localhost-only').error || '', /not a valid domain/);
  assert.match(validateAppUrlFormat('ftp://files.example.com').error || '', /http/);
  assert.match(validateAppUrlFormat('https://exa mple.com').error || '', /spaces/);
  assert.match(validateAppUrlFormat('https://999.1.1.1').error || '', /not a valid/);
});

test('unreachable App URLs are reported, reachable ones pass', async () => {
  const dnsFailure: any = async () => { const error: any = new Error('fetch failed'); error.cause = { code: 'ENOTFOUND' }; throw error; };
  const notFound = await checkAppUrlReachable('https://nope.example.com', { fetchImpl: dnsFailure });
  assert.equal(notFound.ok, false);
  assert.match(notFound.error || '', /does not exist/);

  const serverError: any = async () => new Response('', { status: 503 });
  assert.match((await checkAppUrlReachable('https://down.example.com', { fetchImpl: serverError })).error || '', /HTTP 503/);

  const missingPage: any = async () => new Response('', { status: 404 });
  assert.match((await checkAppUrlReachable('https://app.example.com/missing', { fetchImpl: missingPage })).error || '', /page not found/);

  const loginProtected: any = async () => new Response('', { status: 403 });
  assert.equal((await checkAppUrlReachable('https://secure.example.com', { fetchImpl: loginProtected })).ok, true);

  const timeout: any = async () => { const error: any = new Error('aborted'); error.name = 'AbortError'; throw error; };
  assert.match((await checkAppUrlReachable('https://slow.example.com', { fetchImpl: timeout })).error || '', /did not respond/);

  const local = await checkAppUrlReachable('http://localhost:3000', { fetchImpl: dnsFailure });
  assert.equal(local.ok, true);
  assert.equal(local.skipped, true);
});

// ---------- Duplicate user stories ----------
test('repeated user stories are removed before document analysis', () => {
  const story = (id: string) => `User Story ${id}: As a registered user I want to reset my password from the login page so that I can regain access.\nAcceptance Criteria:\n1. A reset link is emailed within one minute.\n\n`;
  const doc = `# PRD\nIntro.\n\n${story('US-01')}User Story US-02: As an admin I want to export users to CSV so that I can audit accounts monthly.\n\n${story('US-07')}${story('US-09')}`;
  const { text, removedBlocks } = removeDuplicateRequirementBlocks(doc);
  assert.equal(removedBlocks, 2);
  assert.equal((text.match(/reset my password/g) || []).length, 1);
  assert.match(text, /export users to CSV/);
});

test('identical test cases from different document sections are merged once', () => {
  const tc = { title: 'Reset password with valid email', steps: ['1. Open login', '2. Click Forgot password'], expectedResult: 'Email sent' };
  const merged = mergeAndDeduplicateScenarios([
    [{ title: 'Password reset', testCases: [tc] }],
    [{ title: 'Password reset (again)', testCases: [{ ...tc, steps: ['Open login', 'Click forgot password'] }] }]
  ], 'prd.docx');
  assert.equal(merged.length, 1);
  assert.equal(merged[0].testCases.length, 1);
});

test('the document job reads the App URL from the login context and keeps test intent', () => {
  assert.equal(appUrlFromLoginContext('Global Login Context:\nURL: https://shop.example.com\nUsername: a\nPassword: b'), 'https://shop.example.com');
  assert.equal(appUrlFromLoginContext(''), '');
  const merged = mergeAndDeduplicateScenarios([[{ title: 'Login', scenarioCategory: 'Positive', testCases: [{ title: '[Edge] Max length password', testIntent: 'Edge', steps: ['x'] }] }]], 'prd.docx');
  assert.equal(merged[0].testCases[0].testIntent, 'Edge');
});

// ---------- BASE_URL in .env ----------
test('BASE_URL in .env is the Script Generator target URL', () => {
  const files = applyBaseUrlToEnvFiles([
    { path: '.env', content: 'BASE_URL=https://example.com\nHEADLESS=true' },
    { path: 'config/.env.staging', content: 'HEADLESS=true' },
    { path: '.env.example', content: 'BASE_URL=' },
    { path: 'src/test/resources/config.properties', content: 'base.url=https://example.com\nbrowser=chromium' },
    { path: 'pages/LoginPage.ts', content: 'const BASE_URL="x"' }
  ], 'myapp.example.com/login');
  assert.equal(files[0].content, 'BASE_URL=https://myapp.example.com/login\nHEADLESS=true');
  assert.match(files[1].content, /^BASE_URL=https:\/\/myapp\.example\.com\/login\n/);
  assert.equal(files[2].content, 'BASE_URL=');
  assert.match(files[3].content, /base\.url=https:\/\/myapp\.example\.com\/login/);
  assert.equal(files[4].content, 'const BASE_URL="x"');
});

// ---------- Append keeps existing scripts ----------
test('an appended test file without the existing tests is added beside it, not over it', () => {
  const existing = [
    { path: 'tests/login.spec.ts', content: "test('TC-01 valid login', async () => {});\ntest('TC-02 invalid login', async () => {});" },
    { path: 'pages/LoginPage.ts', content: 'export class LoginPage {}' }
  ];
  const { files, changedPaths } = mergeAppendedFiles(existing, [
    { path: 'tests/login.spec.ts', content: "test('TC-03 locked account', async () => {});" },
    { path: 'pages/LoginPage.ts', content: 'export class LoginPage { lock() {} }' }
  ]);
  assert.equal(files.find(f => f.path === 'tests/login.spec.ts')!.content, existing[0].content);
  assert.ok(files.some(f => f.path === 'tests/login_appended.spec.ts' && f.content.includes('TC-03')));
  assert.match(files.find(f => f.path === 'pages/LoginPage.ts')!.content, /lock\(\)/);
  assert.deepEqual(changedPaths.sort(), ['pages/LoginPage.ts', 'tests/login_appended.spec.ts']);
});

test('a returned test file that keeps every existing test replaces the stored one', () => {
  const existing = [{ path: 'tests/login.spec.ts', content: "test('TC-01 valid login', async () => {});" }];
  const { files } = mergeAppendedFiles(existing, [{ path: 'tests/login.spec.ts', content: "test('TC-01 valid login', async () => {});\ntest('TC-02 new', async () => {});" }]);
  assert.equal(files.length, 1);
  assert.match(files[0].content, /TC-02/);
});

test('test declarations are recognised across frameworks', () => {
  assert.deepEqual(declaredTestNames("test('A', () => {}); it(\"B\", () => {});"), ['a', 'b']);
  assert.deepEqual(declaredTestNames('def test_login(page):\n  pass'), ['test_login']);
  assert.deepEqual(declaredTestNames('Scenario: User logs in\n  Given x'), ['user logs in']);
  assert.deepEqual(declaredTestNames('@Test\npublic void loginWorks() {}'), ['loginworks']);
});

test('cases the AI skipped during an append are detected', () => {
  const files = [{ path: 'tests/a.spec.ts', content: "import { test, expect } from '@playwright/test';\ntest('TC-01 works', async ({ page }) => { await expect(page).toHaveTitle('x'); });" }];
  const missing = casesWithoutTests(files, [{ id: '1', testCaseId: 'TC-01' }, { id: '2', testCaseId: 'TC-02' }], { language: 'TypeScript', tool: 'Playwright' });
  assert.deepEqual(missing.map(c => c.testCaseId), ['TC-02']);
});

// ---------- Approval order ----------
test('approved cases keep natural test case order', () => {
  const ordered = orderTestCasesNaturally([
    { id: 'a', testCaseId: 'TC-A-10' }, { id: 'b', testCaseId: 'TC-A-02' }, { id: 'c', testCaseId: 'TC-B-01' },
    { id: 'd', testCaseId: 'TC-A-01' }, { id: 'e' }, { id: 'f', testCaseId: 'TC-B-03' }, { id: 'g', testCaseId: 'TC-B-02' }
  ]);
  assert.deepEqual(ordered.map(c => c.id), ['d', 'b', 'a', 'c', 'g', 'f', 'e']);
});

// ---------- URL / document mismatch ----------
test('only a confident URL/document mismatch interrupts generation', () => {
  const mismatch = parseUrlDocMatchVerdict('```json\n{"sameApplication": false, "confidence": 0.92, "reason": "Site is a bank; PRD is a recipe app."}\n```');
  assert.equal(isConfidentMismatch(mismatch), true);
  assert.equal(isConfidentMismatch(parseUrlDocMatchVerdict('{"sameApplication": false, "confidence": 0.4, "reason": "unclear"}')), false);
  assert.equal(isConfidentMismatch(parseUrlDocMatchVerdict('{"sameApplication": true, "confidence": 0.9, "reason": "same"}')), false);
  assert.equal(parseUrlDocMatchVerdict('not json'), null);
});
