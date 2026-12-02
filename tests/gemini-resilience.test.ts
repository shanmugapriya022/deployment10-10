import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runWithModelFallback,
  classifyGeminiFailure,
  GEMINI_TIMEOUT_CODE,
  GEMINI_UNAVAILABLE_CODE,
  FRIENDLY_TIMEOUT_MESSAGE,
} from '../utils/geminiResilience';

const options = { fallbackModel: 'gemini-3.1-flash-lite', timeoutMs: 40, backoffMs: 0, sleep: async () => {} };
const never = () => new Promise<string>(() => {});
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

test('a stalled primary model succeeds on the fallback model', async () => {
  const models: string[] = [];
  const result = await runWithModelFallback(async model => {
    models.push(model);
    return model === 'gemini-3.8-flash' ? never() : 'ok';
  }, 'gemini-3.8-flash', options);
  assert.equal(result, 'ok');
  assert.deepEqual(models, ['gemini-3.8-flash', 'gemini-3.1-flash-lite']);
});

test('rate limits and 503s are retried, ending with an extended fallback attempt', async () => {
  const models: string[] = [];
  let calls = 0;
  const result = await runWithModelFallback(async model => {
    models.push(model);
    calls++;
    if (calls === 1) throw fail(429, 'RESOURCE_EXHAUSTED');
    if (calls === 2) throw fail(503, 'UNAVAILABLE: high demand');
    return 'done';
  }, 'gemini-3.8-flash', options);
  assert.equal(result, 'done');
  assert.deepEqual(models, ['gemini-3.8-flash', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite']);
});

test('timeouts on every attempt end with a friendly message and the timeout code', async () => {
  await assert.rejects(runWithModelFallback(() => never(), 'gemini-3.8-flash', options), (error: any) => {
    assert.equal(error.code, GEMINI_TIMEOUT_CODE);
    assert.equal(error.message, FRIENDLY_TIMEOUT_MESSAGE);
    assert.doesNotMatch(error.message, /exceeded \d+ seconds/);
    return true;
  });
});

test('exhausted transient failures use the unavailable code (callers must not re-run)', async () => {
  await assert.rejects(runWithModelFallback(async () => { throw fail(503, 'overloaded'); }, 'gemini-3.8-flash', options),
    (error: any) => error.code === GEMINI_UNAVAILABLE_CODE);
});

test('authentication errors are never retried', async () => {
  let calls = 0;
  await assert.rejects(runWithModelFallback(async () => { calls++; throw fail(403, 'PERMISSION_DENIED'); }, 'gemini-3.8-flash', options));
  assert.equal(calls, 1);
});

test('a model-specific rejection gets one try on the other model', async () => {
  const models: string[] = [];
  const result = await runWithModelFallback(async model => {
    models.push(model);
    if (model === 'gemini-3.8-flash') throw fail(400, 'INVALID_ARGUMENT: unsupported field for this model');
    return 'fallback-ok';
  }, 'gemini-3.8-flash', options);
  assert.equal(result, 'fallback-ok');
  assert.deepEqual(models, ['gemini-3.8-flash', 'gemini-3.1-flash-lite']);
});

test('failure classification', () => {
  assert.equal(classifyGeminiFailure({ code: GEMINI_TIMEOUT_CODE }), 'timeout');
  assert.equal(classifyGeminiFailure(fail(429, 'quota')), 'transient');
  assert.equal(classifyGeminiFailure(new Error('fetch failed')), 'transient');
  assert.equal(classifyGeminiFailure(fail(404, 'model NOT_FOUND')), 'transient');
  assert.equal(classifyGeminiFailure(fail(400, 'INVALID_ARGUMENT')), 'permanent');
  assert.equal(classifyGeminiFailure(fail(403, 'API key not valid')), 'permanent');
});
