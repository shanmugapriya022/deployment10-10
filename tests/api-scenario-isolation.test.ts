import test from 'node:test';
import assert from 'node:assert/strict';
import { apiScenariosOnly } from '../types';

test('copies of AI Scenarios are not listed as API scenarios, even when stamped', () => {
  const ai = [{ id: 'ai-1', title: 'Successful Login to Spectrum Cloud Dashboard' }, { id: 'ai-2', title: 'Verify list update without page reload' }];
  const api = [
    { id: 'y0dmgsyo1', scenarioId: 'API-0228-1', moduleName: 'API Testing', isApiScenario: true },
    { id: 'ai-1', scenarioId: 'TS-001', moduleName: 'User Authentication', isApiScenario: true },
    { id: 'ai-2', moduleName: 'API Testing', isApiScenario: true },
  ];
  assert.deepEqual(apiScenariosOnly(api, ai).map(s => s.id), ['y0dmgsyo1']);
});

test('real API scenarios stay when there are no AI scenarios', () => {
  assert.equal(apiScenariosOnly([{ id: 'a' }, { id: 'b' }], undefined).length, 2);
  assert.deepEqual(apiScenariosOnly(undefined, [{ id: 'a' }]), []);
});
