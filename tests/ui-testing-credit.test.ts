import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

test('UI Testing AI analysis is charged once (50), not by both the page and the server', async () => {
  const page = read('components/UITesting.tsx');
  const call = page.slice(page.indexOf('await performUITesting('), page.indexOf('const aiReport = result?.report'));
  assert.match(call, /skipCreditLogging: true/, 'the page tells the server not to charge');
  assert.match(page, /deductProjectCredits\(\s*project\.id,\s*'ui_testing',\s*'analysis'/, 'the page charges once itself');

  const service = read('geminiService.ts');
  assert.match(service, /functionName === 'performUITesting' && Boolean\(args\?\.\[5\]\?\.skipCreditLogging\)/,
    'the skip flag (6th argument: options) reaches the server');
  assert.match(read('server.ts'), /const isBulkSkip = Boolean\(userContext\?\.skipCreditLogging/, 'the server honours it');

  const { FEATURE_CREDIT_CONFIG } = await import('../creditConfig');
  assert.equal(FEATURE_CREDIT_CONFIG.ui_testing.trial.analysis, 50);
  assert.equal(FEATURE_CREDIT_CONFIG.ui_testing.paid.analysis, 50);
});
