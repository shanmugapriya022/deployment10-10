import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { runWithModelFallback, GEMINI_TIMEOUT_CODE } from '../utils/geminiResilience';
import { generateContentStreamed } from '../utils/geminiStream';
import { generateTestCasesFromScenario } from '../geminiService';

const options = { fallbackModel: 'gemini-3.1-flash-lite', timeoutMs: 80, maxStreamMs: 2000, backoffMs: 0, sleep: async () => {} };
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const chunk = (text: string, finishReason?: string) => ({ candidates: [{ content: { parts: [{ text }] }, finishReason }] });

test('a long answer that keeps arriving is not cut off at the time limit', async () => {
  const requested: string[] = [];
  const models = {
    generateContentStream: async (request: any) => {
      requested.push(request.model);
      return (async function* () {
        for (let index = 0; index < 10; index++) { await wait(25); yield chunk(String(index)); }
        yield chunk('', 'STOP');
      })();
    }
  };
  const result = await runWithModelFallback((model, attempt) => generateContentStreamed(models, { model }, attempt), 'gemini-3.8-flash', options);
  assert.equal(result.text, '0123456789');
  assert.deepEqual(requested, ['gemini-3.8-flash']);
});

test('a silent model is stopped, and an endless answer ends at the total limit', async () => {
  const signals: AbortSignal[] = [];
  const silent = runWithModelFallback((_model, attempt) => { signals.push(attempt.signal); return new Promise<string>(() => {}); }, 'gemini-3.8-flash', options);
  await assert.rejects(silent, (error: any) => error.code === GEMINI_TIMEOUT_CODE);
  assert.equal(signals.length, 3);
  assert.ok(signals.every(signal => signal.aborted));

  const timers: any[] = [];
  const endless = runWithModelFallback((_model, attempt) => { timers.push(setInterval(attempt.onProgress, 10)); return new Promise<string>(() => {}); }, 'gemini-3.8-flash', { ...options, maxStreamMs: 150 });
  await assert.rejects(endless, (error: any) => error.code === GEMINI_TIMEOUT_CODE);
  timers.forEach(clearInterval);
});

test('a dropped connection is retried instead of returning half an answer', async () => {
  let calls = 0;
  const models = { generateContentStream: async () => (async function* () { calls++; yield calls === 1 ? chunk('half') : chunk('whole', 'STOP'); })() };
  const result = await runWithModelFallback((model, attempt) => generateContentStreamed(models, { model }, attempt), 'gemini-3.8-flash', options);
  assert.equal(result.text, 'whole');
});

test('video test cases are read from the streamed answer when the main model has no quota', async () => {
  const urls: string[] = [];
  const cases = [{ title: 'Open the cart', steps: ['1. Open the shop page', '2. Click the Cart icon'], expectedResult: 'The cart page shows the added item.', testType: 'Functional', testIntent: 'Positive', priority: 'High', testDataSets: [] }];
  const json = JSON.stringify(cases);
  const fetchMock = mock.method(globalThis, 'fetch', async (url: any) => {
    urls.push(String(url));
    if (String(url).includes('gemini-3.8-flash')) {
      return new Response(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'quota' } }), { status: 429, headers: { 'content-type': 'application/json' } });
    }
    const events = [chunk(json.slice(0, 40)), chunk(json.slice(40), 'STOP')].map(item => `data: ${JSON.stringify(item)}\n\n`).join('');
    return new Response(events, { headers: { 'content-type': 'text/event-stream' } });
  });
  try {
    const result = await generateTestCasesFromScenario({ title: 'Shop' }, {
      refineInstructions: 'one case',
      videoFrames: [{ timestamp: '00:01', image: `data:image/jpeg;base64,${'A'.repeat(80)}` }],
      instructionAnalysis: { understanding: 'One case', inputRole: 'refinement', fieldsSpecified: false, fields: [], requestedCount: 1, focus: [], exclusions: [], formatRules: [], assumptions: [], sourceText: 'one case' }
    });
    assert.deepEqual(result.map((item: any) => item.title), ['Open the cart']);
    assert.ok(urls.every(url => url.includes('streamGenerateContent')));
  } finally {
    fetchMock.mock.restore();
  }
});
