import test, { after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { generateScenariosFromInput } from '../geminiService';

const screenshots = ['login.png', 'orders.png', 'profile.png'].map((name, index) => ({
  name, mimeType: 'image/png', data: String(index + 1).repeat(80)
}));
const singleStory = { userStoryNumber: 'US-UI-01', userStorySummary: 'UI Analysis: login' };
const scenarios = Array.from({ length: 12 }, (_, index) => ({
  scenarioId: `TS-${index + 1}`, title: `Verify function ${index + 1} of the page`, description: 'Checks one visible function.',
  type: 'Functional', priority: 'High', expectedResults: 'The function works as shown.', userStoryNumber: 'US-UI-01'
}));

let requests: any[] = [];
let failWith = 0;
const fetchMock = mock.method(globalThis, 'fetch', async (_url: any, init: any) => {
  requests.push(JSON.parse(init.body));
  const body = failWith
    ? { error: { code: failWith, message: 'PERMISSION_DENIED' } }
    : { candidates: [{ content: { parts: [{ text: JSON.stringify(scenarios) }] } }] };
  return new Response(JSON.stringify(body), { status: failWith || 200, headers: { 'content-type': 'application/json' } });
});
after(() => fetchMock.mock.restore());

test('every screenshot is sent and all returned scenarios are kept', async () => {
  requests = [];
  const result = await generateScenariosFromInput('Analyze the screenshots', 'text', { ...singleStory, screenshots });
  assert.equal(result.length, 12);
  const parts = requests[0].contents.flatMap((content: any) => content.parts || [content]);
  assert.equal(parts.filter((part: any) => part.inlineData).length, 3);
  const text = parts.map((part: any) => part.text || '').join('\n');
  assert.match(text, /3 attached screenshot\(s\) one by one/);
  assert.doesNotMatch(text, /ONLY 1 to 2/);
});

test('a requested number and a separate story in a multi-story run keep their limits', async () => {
  assert.equal((await generateScenariosFromInput('Generate 4 scenarios', 'text', { ...singleStory, screenshots })).length, 4);
  // One story out of a multi-story run keeps at most 10 scenarios.
  assert.equal((await generateScenariosFromInput('Story', 'text', { ...singleStory, screenshots, isMultiStoryPerItem: true })).length, 10);
  // A single story or description is covered fully (positive, negative, edge),
  // not cut to 2 as before.
  assert.equal((await generateScenariosFromInput('Story', 'text', singleStory)).length, 12);
});

test('an AI failure is reported instead of returning template scenarios', async () => {
  failWith = 403;
  await assert.rejects(generateScenariosFromInput('Analyze the screenshots', 'text', { ...singleStory, screenshots }));
  failWith = 0;
});
