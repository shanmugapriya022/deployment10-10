import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultThinkingConfigFor, markLegacyThinkingModel, isThinkingConfigRejection } from '../utils/geminiThinking';

test('Gemini 3-series models use a low thinkingLevel; others keep thinkingBudget 0', () => {
  assert.deepEqual(defaultThinkingConfigFor('gemini-3.8-flash'), { thinkingLevel: 'LOW' });
  assert.deepEqual(defaultThinkingConfigFor('gemini-3.1-flash-lite'), { thinkingLevel: 'LOW' });
  assert.deepEqual(defaultThinkingConfigFor('gemini-2.5-flash'), { thinkingBudget: 0 });
  assert.deepEqual(defaultThinkingConfigFor(''), { thinkingBudget: 0 });
});

test('a model that rejected thinkingLevel falls back to the legacy setting', () => {
  markLegacyThinkingModel('gemini-3.0-test-model');
  assert.deepEqual(defaultThinkingConfigFor('gemini-3.0-test-model'), { thinkingBudget: 0 });
  assert.deepEqual(defaultThinkingConfigFor('gemini-3.8-flash'), { thinkingLevel: 'LOW' });
});

test('only thinking-config rejections trigger the legacy retry', () => {
  assert.equal(isThinkingConfigRejection(new Error('400 INVALID_ARGUMENT: thinking_level is not supported for this model')), true);
  assert.equal(isThinkingConfigRejection(new Error('429 RESOURCE_EXHAUSTED')), false);
  assert.equal(isThinkingConfigRejection(new Error('Gemini model request exceeded 90 seconds')), false);
});
