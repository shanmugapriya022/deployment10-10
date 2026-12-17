import test from 'node:test';
import assert from 'node:assert/strict';
import { isGeneratedFile } from '../utils/migrationUpload';
import {
  conversionContext,
  copyUnchangedFiles,
  mergeMigrationPlans,
  planningChunks,
  type MigrationPlan,
} from '../utils/scriptMigration';

const file = (path: string, content = 'x') => ({ path, content });
const plan = (over: Partial<MigrationPlan> = {}): MigrationPlan => ({
  detectedSource: { tool: 'Selenium (BDD/Cucumber)', language: 'Java' }, summary: '', fileMap: [], newFiles: [], tests: [], apiMappings: [], risks: [], ...over,
});

test('reports and logs are recognised, scripts and real data are not', () => {
  const results = '[{"elements":[{"steps":[{"result":{"duration":12,"status":"passed"}}]}]}]';
  for (const item of [file('payor/payor.html'), file('hs_err_pid16300.log'), file('cucumber.json', results), file('testng-results.xml')]) {
    assert.equal(isGeneratedFile(item), true, item.path);
  }
  for (const item of [file('LoginSteps.java'), file('login.feature'), file('users.json', '[{"user":"a"}]'), file('pom.xml'), file('testng.xml'), file('package.json', '{"scripts":{}}')]) {
    assert.equal(isGeneratedFile(item), false, item.path);
  }
});

test('a large suite is planned in parts that lose no file', () => {
  const files = Array.from({ length: 70 }, (_, index) => file(`F${index}.java`, 'x'.repeat(5000)));
  const chunks = planningChunks(files, 120_000, 30);
  assert.ok(chunks.length > 1);
  assert.deepEqual(chunks.flat(), files);
  assert.ok(chunks.every(chunk => chunk.length <= 30 && chunk.length * 5000 <= 120_000));
  // One file bigger than a whole part still gets its own part.
  assert.equal(planningChunks([file('a', 'x'.repeat(500_000)), file('b')], 120_000).length, 2);
});

test('part plans are joined without duplicates, and the main stack wins', () => {
  const testEntry = { sourcePath: 'a.feature', sourceTitle: 'Login', targetPath: 'a.feature', targetTestName: 'Login' };
  const merged = mergeMigrationPlans([
    plan({ detectedSource: { tool: 'Other', language: 'JSON' }, fileMap: [{ sourcePath: 'd.json', targetPath: 'data/d.json' }], newFiles: [{ targetPath: 'package.json', purpose: '' }] }),
    plan({ fileMap: [{ sourcePath: 'a.feature', targetPath: 'a.feature' }], newFiles: [{ targetPath: 'package.json', purpose: '' }], tests: [testEntry, testEntry] }),
  ]);
  assert.equal(merged.detectedSource.tool, 'Selenium (BDD/Cucumber)');
  assert.deepEqual(merged.fileMap.map(entry => entry.sourcePath), ['d.json', 'a.feature']);
  assert.equal(merged.newFiles.length, 1);
  assert.equal(merged.tests.length, 1);
});

test('a conversion request carries the page objects its files use, not the whole suite', () => {
  const files = [file('steps/LoginSteps.java', 'LoginPage page = new LoginPage();'), file('pages/LoginPage.java', 'class LoginPage {}'), file('pages/Other.java', 'y'.repeat(500))];
  const full = plan({ fileMap: files.map(item => ({ sourcePath: item.path, targetPath: `${item.path}.ts` })) });
  assert.deepEqual(conversionContext(full, files, ['steps/LoginSteps.java.ts'], 200).map(item => item.path), ['steps/LoginSteps.java', 'pages/LoginPage.java']);
  assert.equal(conversionContext(full, files, ['steps/LoginSteps.java.ts']).length, 3);
});

test('feature files are copied exactly between BDD frameworks only', () => {
  const files = [file('login.feature', 'Feature: Login'), file('Steps.java')];
  const full = plan({ fileMap: [{ sourcePath: 'login.feature', targetPath: 'features/login.feature' }, { sourcePath: 'Steps.java', targetPath: 'steps.ts' }] });
  const bdd = { tool: 'Playwright (BDD/Cucumber)', language: 'TypeScript' };
  assert.deepEqual(copyUnchangedFiles(full, files, bdd), [file('features/login.feature', 'Feature: Login')]);
  assert.deepEqual(copyUnchangedFiles(full, files, { tool: 'Playwright', language: 'TypeScript' }), []);
  // The user's own instructions may ask for changes, so nothing is copied as is.
  assert.deepEqual(copyUnchangedFiles(full, files, bdd, 'Rename the scenarios'), []);
});
