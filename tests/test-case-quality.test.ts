import test from 'node:test';
import assert from 'node:assert/strict';
import { weakCaseReasons, findWeakCases, isImprovement } from '../utils/testCaseQuality';

const thin = { title: 'Verify input autocomplete behavior', steps: ['Click username field'], expectedResult: 'Browser autocomplete suggestions appear' };
const thin2 = { title: 'Verify focus', steps: ['Load page'], expectedResult: 'Username field should be pre-focused' };
const good = {
  title: 'Verify username autocomplete suggestions',
  steps: [
    'Open the login page at the application URL',
    'Click the Username field',
    'Type "adm" in the Username field',
  ],
  expectedResult: 'A suggestion list appears below the Username field showing previously used usernames starting with "adm".',
};

test('the screenshot examples are flagged as weak', () => {
  assert.ok(weakCaseReasons(thin).some(reason => reason.startsWith('only 1 step')));
  assert.ok(weakCaseReasons(thin2).some(reason => reason.includes('vague step')));
  assert.deepEqual(findWeakCases([good, thin, thin2]).map(item => item.index), [1, 2]);
});

test('a complete case passes', () => {
  assert.deepEqual(weakCaseReasons(good), []);
});

test('parts not in the requested layout are not checked', () => {
  assert.deepEqual(weakCaseReasons({ title: 'x', steps: [] }, { checkSteps: false, checkExpected: false }), []);
  assert.deepEqual(weakCaseReasons({ steps: good.steps }, { checkExpected: false }), []);
});

test('a rewrite replaces the original only when it is stronger', () => {
  assert.equal(isImprovement(thin, good), true);
  assert.equal(isImprovement(good, thin), false);
  assert.equal(isImprovement(thin, thin2), false);
});
