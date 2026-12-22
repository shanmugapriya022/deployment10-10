import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { desiredToggleState } from '../services/playbackEngine.ts';

test('a click on a radio always ends checked; a checkbox flips once', () => {
  assert.equal(desiredToggleState('radio', false), true);
  assert.equal(desiredToggleState('radio', true), true);
  assert.equal(desiredToggleState('checkbox', false), true);
  assert.equal(desiredToggleState('checkbox', true), false);
});

const engine = readFileSync(new URL('../services/playbackEngine.ts', import.meta.url), 'utf8');
const clickBranch = engine.slice(engine.indexOf("} else if (['click', 'dblclick'].includes(action)) {"), engine.indexOf("} else if (action === 'check') {"));

test('checkbox and label clicks ignore the recorded spot and avoid links inside the label', () => {
  assert.match(clickBranch, /const toggle = action === 'click' \? await findToggleControl\(resolvedLoc\) : null;/);
  assert.match(clickBranch, /if \(toggle\) \{\s*delete clickOptions\.position;\s*if \(toggle\.isLabel && toggle\.safePoint\) clickOptions\.position = toggle\.safePoint;/);
  // A link inside a label is a real link click, not a box tick.
  assert.match(engine, /if \(el\.closest\('a, button'\)\) return null;/);
  assert.match(engine, /!hit\.closest\('a, button'\)/);
});

test('after the click the box state is confirmed and corrected', () => {
  assert.match(clickBranch, /if \(toggle\) \{\s*const toggleWarning = await ensureToggleState\(toggle, stepDesc\);/);
  const ensure = engine.slice(engine.indexOf('export async function ensureToggleState'), engine.indexOf('// Helper to ensure web app fully loads'));
  assert.match(ensure, /toggle\.control\.click\(\{ force: true/);
  assert.match(ensure, /dispatchEvent\(new Event\('change', \{ bubbles: true \}\)\)/);
});

test('page code for the box check has no named helper functions', () => {
  const find = engine.slice(engine.indexOf('export async function findToggleControl'), engine.indexOf('export async function ensureToggleState'));
  const pageCode = find.slice(find.indexOf('target.evaluateHandle('), find.indexOf('const control = handle.asElement()'));
  assert.doesNotMatch(pageCode, /=\s*\([^()]*\)\s*=>|function\s+\w+\s*\(/);
});
