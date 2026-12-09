import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { insertRefineText, REFINE_INSTRUCTIONS_LIMIT } from '../utils/refineText';
import { orderCasesByScreenshot, screenshotNumberOf, buildScreenshotOrderRules } from '../utils/screenshotOrder';
import { isEditableTarget } from '../components/GlobalCopyProtection';

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

// ------------------------------------------------------------ refine paste

test('pasted text is inserted at the cursor and replaces the selection', () => {
  assert.deepEqual(insertRefineText('Only negative', ' login', 4, 4), { value: 'Only login negative', truncated: false, caret: 10 });
  assert.equal(insertRefineText('abc XYZ def', 'new', 4, 7).value, 'abc new def');
  assert.equal(insertRefineText('', 'line1\r\nline2', 0, 0).value, 'line1\nline2');
});

test('text over the limit is cut and reported', () => {
  const long = 'x'.repeat(REFINE_INSTRUCTIONS_LIMIT + 50);
  const result = insertRefineText('ab', long, 2, 2);
  assert.equal(result.value.length, REFINE_INSTRUCTIONS_LIMIT);
  assert.equal(result.truncated, true);
});

test('the Refine Instructions box handles paste itself and has a Paste button', () => {
  const page = read('components/TestCaseManager.tsx');
  const start = page.indexOf('id="refine-instructions-input"');
  const box = page.slice(start, start + 2500);
  assert.match(box, /onPaste=/);
  assert.match(box, /getData\('text\/plain'\)/);
  assert.match(page, /navigator\.clipboard\.readText\(\)/);
});

test('right-click > Paste is allowed in text fields but not on read-only content', () => {
  const source = read('components/GlobalCopyProtection.tsx');
  const handler = source.slice(source.indexOf('const handleContextMenu'), source.indexOf('// 4. Global DOM'));
  assert.match(handler, /if \(isEditableTarget\(e\.target\)\) return;/);
  assert.equal(isEditableTarget(null), false);
});

// --------------------------------------------------------- screenshot order

test('test cases follow the screenshot upload order', () => {
  const cases = [
    { title: 'Cart total', sourceScreenshot: 3 },
    { title: 'Login ok', sourceScreenshot: 1 },
    { title: 'Search', sourceScreenshot: 2 },
    { title: 'Login wrong password', sourceScreenshot: 1 },
    { title: 'Cart remove item', sourceScreenshot: 3 },
    { title: 'Search no results', sourceScreenshot: '2' }
  ];
  assert.deepEqual(orderCasesByScreenshot(cases, 3).map(tc => tc.title),
    ['Login ok', 'Login wrong password', 'Search', 'Search no results', 'Cart total', 'Cart remove item']);
});

test('a case without a number stays with the case before it; titles also count', () => {
  const cases = [
    { title: 'Orders list', sourceScreenshot: 2 },
    { title: 'Orders filter' },
    { title: '[Screenshot 1] Login page loads' }
  ];
  assert.deepEqual(orderCasesByScreenshot(cases, 2).map(tc => tc.title),
    ['[Screenshot 1] Login page loads', 'Orders list', 'Orders filter']);
  assert.equal(screenshotNumberOf({ sourceScreenshot: 9 }, 3), 3);
  assert.equal(screenshotNumberOf({ title: 'no reference' }, 3), null);
});

test('one screenshot or no numbers keeps the AI order', () => {
  const cases = [{ title: 'b' }, { title: 'a' }];
  assert.equal(orderCasesByScreenshot(cases, 1), cases);
  assert.equal(orderCasesByScreenshot(cases, 3), cases);
});

test('the prompt numbers the screenshots and asks for sourceScreenshot', () => {
  const rules = buildScreenshotOrderRules(['login.png', 'orders.png']);
  assert.match(rules, /Screenshot 1 = "login\.png"/);
  assert.match(rules, /Screenshot 2 = "orders\.png"/);
  assert.match(rules, /sourceScreenshot/);
  const service = read('geminiService.ts');
  assert.match(service, /\{ text: `Screenshot \$\{index \+ 1\}:` \}, part\]/);
  assert.match(service, /keepScreenshotOrder\(uniqueCases\)/);
  const page = read('components/TestCaseManager.tsx');
  assert.equal((page.match(/contextPayload\.screenshotNames = screenshots\.map/g) || []).length, 2);
});
