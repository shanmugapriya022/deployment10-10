import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeMigrationPlan,
  planConversionBatches,
  findMissingTests,
  findMissingTargetFiles,
  mergeConvertedFiles,
  unmappedSourceFiles,
  isSameStack,
  languagesForTarget,
  buildSuiteMarkdown,
} from '../utils/scriptMigration';

const sourceFiles = [
  { path: 'src/test/java/LoginTest.java', content: 'x'.repeat(12000) },
  { path: 'src/main/java/pages/LoginPage.java', content: 'y'.repeat(12000) },
  { path: 'src/test/resources/data.json', content: '{"user":"a"}' },
];

const rawPlan = {
  detectedSource: { tool: 'Selenium', language: 'Java' },
  summary: 'Two-test login suite.',
  fileMap: [
    { sourcePath: './src/test/java/LoginTest.java', targetPath: 'tests/login.spec.ts', role: 'test' },
    { sourcePath: 'src\\main\\java\\pages\\LoginPage.java', targetPath: 'pages/LoginPage.ts', role: 'page object' },
    { sourcePath: 'does/not/exist.java', targetPath: 'tests/ghost.spec.ts' },
  ],
  newFiles: [{ targetPath: 'playwright.config.ts', purpose: 'runner config' }],
  tests: [
    { sourcePath: 'src/test/java/LoginTest.java', sourceTitle: 'validLogin', targetPath: 'tests/login.spec.ts', targetTestName: 'valid login' },
    { sourcePath: 'src/test/java/LoginTest.java', sourceTitle: 'invalidLogin', targetPath: 'tests/login.spec.ts', targetTestName: 'invalid login' },
  ],
  apiMappings: ['driver.findElement(By.id) -> page.locator(#id)'],
  risks: [],
};

const plan = sanitizeMigrationPlan(rawPlan, sourceFiles, { tool: 'Selenium', language: 'Java' });

test('plan keeps only real source files and normalizes their paths', () => {
  assert.deepEqual(plan.fileMap.map(entry => entry.sourcePath), ['src/test/java/LoginTest.java', 'src/main/java/pages/LoginPage.java']);
  assert.equal(plan.tests.length, 2);
  assert.deepEqual(unmappedSourceFiles(plan, sourceFiles).map(file => file.path), ['src/test/resources/data.json']);
});

test('batches split by size and include infrastructure files', () => {
  const batches = planConversionBatches(plan, sourceFiles, 20000);
  assert.deepEqual(batches, [['tests/login.spec.ts'], ['pages/LoginPage.ts', 'playwright.config.ts']]);
});

test('verification finds missing tests and files, then passes after repair', () => {
  let files = mergeConvertedFiles([], [
    { path: 'tests/login.spec.ts', content: "test('valid login', async () => {});" },
    { path: 'pages/LoginPage.ts', content: 'export class LoginPage {}' },
  ]);
  assert.deepEqual(findMissingTests(plan, files).map(item => item.sourceTitle), ['invalidLogin']);
  assert.deepEqual(findMissingTargetFiles(plan, files), ['playwright.config.ts']);

  files = mergeConvertedFiles(files, [
    { path: './tests/login.spec.ts', content: "test('valid login', async () => {});\ntest('invalid   login', async () => {});" },
    { path: 'playwright.config.ts', content: 'export default {}' },
  ]);
  assert.equal(files.length, 3);
  assert.deepEqual(findMissingTests(plan, files), []);
  assert.deepEqual(findMissingTargetFiles(plan, files), []);
});

test('stack helpers', () => {
  assert.equal(isSameStack({ tool: 'Playwright', language: 'TypeScript' }, { tool: 'playwright', language: 'typescript' }), true);
  assert.equal(isSameStack({ tool: 'Cypress', language: 'TypeScript' }, { tool: 'Playwright', language: 'TypeScript' }), false);
  assert.deepEqual(languagesForTarget('Cypress'), ['TypeScript', 'JavaScript']);
  assert.match(buildSuiteMarkdown([{ path: 'a.spec.ts', content: 'x' }]), /### `a.spec.ts`\n```typescript\nx\n```/);
});
