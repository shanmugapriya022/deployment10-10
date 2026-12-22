import test from 'node:test';
import assert from 'node:assert/strict';
import { isRichStep, isStrippedStep, flowHasRichSteps, stepsForPayload, restoreFlowSteps, flowsToBackfill, mergeFlowPayloadUpdate } from '../utils/flowPayload';
import { readFileSync } from 'node:fs';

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

test('an old flow with locators only in a local backup is copied to the shared store', () => {
  const firestoreCopy = [{ id: 'flow-1', name: 'Finance Flow new', steps: [{ id: 's1', action: 'click', value: 'Solutions' }] }];
  const browserBackup = [{ id: 'flow-1', name: 'Finance Flow new', steps: [rich('s1', 'Solutions')] }];
  const picked = flowsToBackfill([firestoreCopy, browserBackup], new Map());
  assert.equal(picked.length, 1);
  assert.ok((picked[0].steps![0] as any).locator);
});

test('backfill never replaces stored steps and skips stripped or deleted flows', () => {
  const stored = new Map([['flow-1', [rich('s1', 'Stored')]], ['flow-3', [{ id: 's1', action: 'click', value: 'x' }]]]);
  const local = [
    { id: 'flow-1', steps: [rich('s1', 'Local')] },
    { id: 'flow-2', steps: [{ id: 's1', action: 'click', value: 'x' }] },
    { id: 'flow-3', steps: [rich('s1', 'Fixes a stripped stored copy')] },
    { id: 'Flow-4', steps: [rich('s1', 'Deleted')] },
  ];
  assert.deepEqual(flowsToBackfill([local], stored, ['flow-4']).map(flow => flow.id), ['flow-3']);
});

test('an empty step list gets the stored steps', () => {
  const [restored] = restoreFlowSteps([{ id: 'flow-1', steps: [] }], new Map([['flow-1', [rich('s1', 'A')]]]));
  assert.equal(restored.steps!.length, 1);
});

test('a flow recorded on another device reaches this page through the live update and restores its locators', () => {
  const before = new Map<string, any[]>();
  const assembled = new Map<string, any[]>([['flow-new', [rich('s1', 'I accept')]]]);
  const next = mergeFlowPayloadUpdate(before, assembled, ['flow-new']);
  const stripped = [{ id: 'flow-new', steps: [{ id: 's1', action: 'click', value: 'I accept' }] }];
  const [restored] = restoreFlowSteps(stripped, next);
  assert.equal(isRichStep(restored.steps![0]), true);
});

test('a flow being rewritten keeps its previous steps; a deleted flow is dropped', () => {
  const previous = new Map<string, any[]>([['flow-a', [rich('s1', 'A')]], ['flow-b', [rich('s2', 'B')]]]);
  // flow-a: manifest present but parts mid-rewrite (not assembled); flow-b: manifest gone.
  const next = mergeFlowPayloadUpdate(previous, new Map(), ['flow-a']);
  assert.deepEqual([...next.keys()], ['flow-a']);
  assert.equal(next.get('flow-a'), previous.get('flow-a'));
});

test('App watches stored flow steps live instead of loading them once', () => {
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  assert.match(app, /subscribeFlowPayloads\(\s*projectId,\s*collectionName,/);
  assert.doesNotMatch(app, /loadFlowPayloads\(selectedProjectId/);
  assert.match(app, /stops\.forEach\(stop => stop\(\)\)/);
  const store = readFileSync(new URL('../services/scriptPayloadStore.ts', import.meta.url), 'utf8');
  assert.match(store, /export const subscribeFlowPayloads[\s\S]*?onSnapshot\(/);
});