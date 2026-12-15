import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

test('Record & Play Generate Scripts is charged once (50), for web as well as mobile', () => {
  const page = read('components/RecordAndPlay.tsx');
  const generate = page.slice(page.indexOf('// Deduct 50 credits for GENERATE SCRIPTS'), page.indexOf('const scriptPromise = generateAutomationScript('));
  assert.match(generate, /deductProjectCredits\(\s*project\.id,\s*featureKey,\s*'analysis'/, 'the page charges once itself');

  const service = read('geminiService.ts');
  assert.match(service, /skipCreditLogging:[\s\S]*?\|\|\s*(?:\/\/[^\n]*\n\s*)*functionName === 'generateFlowAutomationProject'(?:,| \|\|)/,
    'the AI request never charges again, whatever the platform');
  assert.doesNotMatch(service, /functionName === 'generateFlowAutomationProject' && args\?\.\[0\]\?\.platform === 'mobile'/);
});
