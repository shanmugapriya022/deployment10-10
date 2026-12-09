import test from 'node:test';
import assert from 'node:assert/strict';
import { isRichStep, isStrippedStep, flowHasRichSteps, stepsForPayload, restoreFlowSteps } from '../utils/flowPayload';

const rich = (id: string, text: string) => ({
  id, action: 'click', value: text,
  locator: { primary: { type: 'role', value: text, playwright: `page.getByRole('button', { name: '${text}' }).click()` }, alternatives: [] },
  screen: 'Register', platform: 'web', timestamp: 1,
});

test('pruned steps ({ id, action, value }) are recognised as stripped', () => {
  assert.equal(isStrippedStep({ id: 's1', action: 'click', value: 'Register' }), true);
  assert.equal(isRichStep(rich('s1', 'Register')), true);
  assert.equal(isRichStep({ id: 'n', action: 'navigate', url: 'https://x.test' }), true);
});

test('a stripped flow is never stored; a flow with locators is', () => {
  assert.equal(flowHasRichSteps({ id: 'f', steps: [{ id: 's1', action: 'click', value: 'x' }] }), false);
  assert.equal(flowHasRichSteps({ id: 'f', steps: [rich('s1', 'Register')] }), true);
  assert.equal(flowHasRichSteps({ id: 'f', steps: [] }), false);
});

test('large inline screenshots are not stored, locators are', () => {
  const [step] = stepsForPayload([{ ...rich('s1', 'Go'), screenshot: `data:image/png;base64,${'a'.repeat(5000)}`, contextImage: 'https://cdn/x.png' }]);
  assert.equal(step.screenshot, undefined);
  assert.equal(step.contextImage, 'https://cdn/x.png');
  assert.ok(step.locator);
});

test('stored steps restore locators over stripped copies, by step id', () => {
  const stored = new Map([['flow-1', [rich('s1', 'Register'), rich('s2', 'Submit')]]]);
  const [restored] = restoreFlowSteps([{ id: 'flow-1', name: 'Finance', steps: [
    { id: 's1', action: 'click', value: 'Register' },
    { id: 's2', action: 'click', value: 'Submit now' },
  ] }], stored);
  assert.ok((restored.steps![0] as any).locator);
  assert.ok((restored.steps![1] as any).locator);
  assert.equal(restored.steps![1].value, 'Submit now');
});

test('rich (possibly newer) steps and unknown flows are left unchanged', () => {
  const current = { id: 'flow-1', steps: [rich('s1', 'Edited locator')] };
  const stored = new Map([['flow-1', [rich('s1', 'Old')]]]);
  const [same] = restoreFlowSteps([current], stored);
  assert.equal(same, current);
  const other = { id: 'flow-2', steps: [{ id: 'x', action: 'click' }] };
  assert.equal(restoreFlowSteps([other], stored)[0], other);
});

test('an empty step list gets the stored steps', () => {
  const [restored] = restoreFlowSteps([{ id: 'flow-1', steps: [] }], new Map([['flow-1', [rich('s1', 'A')]]]));
  assert.equal(restored.steps!.length, 1);
});
