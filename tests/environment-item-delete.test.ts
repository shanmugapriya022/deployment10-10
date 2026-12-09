import test from 'node:test';
import assert from 'node:assert/strict';
import { findRecreatedFolderIds, getDeletedProjectIdsForEnvironment, getHiddenItemIdsForEnvironment, hideDeletedItems, keepHiddenItems, listHiddenItems } from '../utils/projectEnvironmentVisibility';
import { changeHiddenItems, getHiddenItemIds, setSavedHiddenItems } from '../utils/hiddenItemStore';
import { mergeProjectWithBackupData } from '../services/storageBackupService';

const testCase = (id: string, extra = {}) => ({ id, testCaseId: id, title: `Verify ${id}`, steps: ['Open'], expectedResult: 'Opens', ...extra });
const inFolder = { folderId: 'manual_folder_1', isRemovedFromIndividual: true, saved: true };
const shared: any = {
  id: 'p1',
  name: 'P',
  scenarios: [
    {
      id: 'manual_folder_1', scenarioId: 'MANUAL_FOLDER', folderType: 'manual', isFolder: true, title: 'Folder', saved: true,
      testCases: [testCase('tc_man_B', inFolder), testCase('tc_man_C', inFolder)], memberScenarioIds: ['tc_man_B', 'tc_man_C']
    },
    { id: 'scen_1', scenarioId: 'TS-1', title: 'Login', testCases: [testCase('tc_1'), testCase('tc_2')] },
    { id: 'scen_2', scenarioId: 'TS-2', title: 'Logout', testCases: [testCase('tc_3')] }
  ],
  manualTestCases: [testCase('tc_man_A'), testCase('tc_man_B', inFolder), testCase('tc_man_C', inFolder)],
  userStories: [
    { id: 'us_folder', storyId: 'USERSTORY_FOLDER', summary: 'Parent', memberStoryIds: ['us_1'] },
    { id: 'us_sub', storyId: 'USERSTORY_FOLDER', summary: 'Sub', parentFolderId: 'us_folder', memberStoryIds: ['us_2'] },
    { id: 'us_1', storyId: 'US-1', summary: 'One', folderId: 'us_folder' },
    { id: 'us_2', storyId: 'US-2', summary: 'Two', folderId: 'us_sub' }
  ],
  automationFolders: [
    { id: 'af_1', name: 'Smoke', type: 'script', platform: 'web' },
    { id: 'af_2', name: 'Other', type: 'script', platform: 'web' }
  ],
  automationScripts: [{ id: 'scr_1', title: 'A', code: 'a', folderId: 'af_1', folderName: 'Smoke' }, { id: 'scr_2', title: 'B', code: 'b' }],
  recordedFlows: [{ id: 'flow_1', name: 'F1', steps: [] }, { id: 'flow_2', name: 'F2', steps: [] }],
  apiWorkspaces: [{
    id: 'ws_1', name: 'WS', requests: [],
    collections: [{ id: 'col_1', name: 'Col', requests: [{ id: 'req_1', name: 'R1' }, { id: 'req_2', name: 'R2' }], folders: [{ id: 'fol_1', name: 'Fol', requests: [{ id: 'req_3', name: 'R3' }] }] }]
  }],
  performanceScripts: [{ id: 'perf_1', name: 'P1' }],
  uiTestingReports: [{ id: 'ui_1', title: 'U1' }]
};
const ids = (list: any[]) => list.map(item => item.id).sort();
const clone = (value: any) => JSON.parse(JSON.stringify(value));

test('a production delete is hidden in production only, and the reverse', () => {
  for (const [here, other] of [['production', 'staging'], ['staging', 'production']] as const) {
    const states = [{ projectId: 'p1', environment: here, hiddenItemIds: ['tc_man_A', 'tc_man_B'] }];
    const displayed = hideDeletedItems(shared, getHiddenItemIdsForEnvironment(states, here).get('p1'));
    assert.deepEqual(ids(displayed.manualTestCases), ['tc_man_C']);
    assert.deepEqual(ids(displayed.scenarios[0].testCases), ['tc_man_C']);
    assert.equal(hideDeletedItems(shared, getHiddenItemIdsForEnvironment(states, other).get('p1')), shared);
    assert.equal(getDeletedProjectIdsForEnvironment(states, here).size, 0, 'the project itself stays visible');
  }
});

test('every item type is hidden here and unchanged in shared data after a save', () => {
  const itemIds = ['tc_man_A', 'manual_folder_1', 'tc_1', 'scen_2', 'us_folder', 'us_sub', 'us_1', 'af_1', 'scr_1', 'scr_2',
    'flow_1', 'ws_1', 'col_1', 'fol_1', 'req_1', 'req_3', 'perf_1', 'ui_1'];
  for (const hidden of [...itemIds.map(id => new Set([id])), new Set(itemIds)]) {
    const before = clone(shared);
    // An added empty folder field means the same as no field.
    const withoutEmpty = (value: any) => JSON.parse(JSON.stringify(value, (_key, field) => (field === '' ? undefined : field)));
    const displayed = hideDeletedItems(shared, hidden);
    const label = Array.from(hidden).join(',');
    hidden.forEach(id => assert.ok(!JSON.stringify(displayed).includes(`"id":"${id}"`), `${id} is hidden`));
    assert.deepEqual(withoutEmpty(keepHiddenItems(clone(displayed), shared, hidden)), before, `shared data kept: ${label}`);
    assert.deepEqual(clone(shared), before, 'input is not modified');
  }
});

test('the app save path (merge, then keep) keeps deleted cases and adds new ones', () => {
  const hidden = new Set(['tc_man_A', 'tc_man_B', 'manual_folder_1']);
  const displayed: any = hideDeletedItems(shared, hidden);
  const edited = { ...displayed, manualTestCases: [...displayed.manualTestCases, testCase('tc_man_NEW')] };
  const saved: any = keepHiddenItems(mergeProjectWithBackupData(edited, shared, new Set()), shared, hidden);
  assert.deepEqual(ids(saved.manualTestCases), ['tc_man_A', 'tc_man_B', 'tc_man_C', 'tc_man_NEW']);
  assert.deepEqual(saved.scenarios.map((s: any) => s.id), ['manual_folder_1', 'scen_1', 'scen_2'], 'order is kept');
  assert.deepEqual(ids(saved.scenarios[0].testCases), ['tc_man_B', 'tc_man_C']);
  assert.equal(saved.manualTestCases.find((c: any) => c.id === 'tc_man_C').folderId, 'manual_folder_1');
  assert.deepEqual(ids((hideDeletedItems(saved, hidden) as any).manualTestCases), ['tc_man_C', 'tc_man_NEW'], 'still deleted after saving');
});

test('edits are saved, and a stale copy of a hidden item does not overwrite it', () => {
  const hidden = new Set(['tc_1', 'scr_1']);
  const edited = clone(hideDeletedItems(shared, hidden));
  edited.scenarios[1].title = 'Login edited';
  edited.automationScripts.push({ id: 'scr_1', title: 'old', code: 'old' });
  const saved: any = keepHiddenItems(edited, shared, hidden);
  assert.equal(saved.scenarios[1].title, 'Login edited');
  assert.deepEqual(ids(saved.scenarios[1].testCases), ['tc_1', 'tc_2']);
  assert.equal(saved.automationScripts.find((s: any) => s.id === 'scr_1').code, 'a');
});

test('items leave a deleted folder, or move to its parent, and can be moved again', () => {
  const manual: any = hideDeletedItems(shared, new Set(['manual_folder_1']));
  assert.ok(manual.manualTestCases.every((c: any) => !c.folderId && !c.isRemovedFromIndividual));
  const stories: any = hideDeletedItems(shared, new Set(['us_sub']));
  assert.equal(stories.userStories.find((s: any) => s.id === 'us_2').folderId, 'us_folder');

  const hidden = new Set(['af_1']);
  const edited = clone(hideDeletedItems(shared, hidden));
  assert.equal(edited.automationScripts[0].folderId, '');
  Object.assign(edited.automationScripts[0], { folderId: 'af_2', folderName: 'Other' });
  const saved: any = keepHiddenItems(edited, shared, hidden);
  assert.equal(saved.automationScripts[0].folderId, 'af_2');
  assert.equal(saved.automationScripts[0].folderName, 'Other');
});

test('creating a folder with a deleted folder\'s name finds the deleted one', () => {
  const hidden = new Set(['af_1']);
  const displayed: any = hideDeletedItems(shared, hidden);
  const add = (folder: any) => ({ ...displayed, automationFolders: [...displayed.automationFolders, folder] });
  assert.deepEqual(findRecreatedFolderIds(add({ id: 'n', name: ' smoke', type: 'script' }), shared, hidden), ['af_1']);
  assert.deepEqual(findRecreatedFolderIds(add({ id: 'n', name: 'smoke', type: 'script', platform: 'mobile' }), shared, hidden), []);
  assert.deepEqual(findRecreatedFolderIds(displayed, shared, hidden), []);
});

test('the restore list includes everything deleted with an item', () => {
  const hidden = new Set(['scen_1', 'TC-scen_1', 'tc_1', 'tc_2', 'req_3', 'manual_folder_1']);
  const items = listHiddenItems(shared, hidden);
  assert.deepEqual(ids(items), ['manual_folder_1', 'req_3', 'scen_1']);
  const byId = new Map(items.map(item => [item.id, item]));
  assert.deepEqual([...byId.get('scen_1')!.restoreIds].sort(), ['TC-scen_1', 'scen_1', 'tc_1', 'tc_2']);
  assert.equal(byId.get('manual_folder_1')!.list, 'manualTestCases');
  assert.equal(byId.get('req_3')!.kind, 'API request');
});

test('a delete shows at once, and is undone when saving fails', async () => {
  setSavedHiddenItems(new Map([['p1', new Set(['x'])]]));
  const failing = changeHiddenItems('p1', ['y'], true, async () => { throw new Error('offline'); });
  assert.deepEqual([...getHiddenItemIds('p1')], ['x', 'y']);
  await assert.rejects(failing, /offline/);
  assert.deepEqual([...getHiddenItemIds('p1')], ['x']);
  await changeHiddenItems('p1', ['x'], false, async () => []);
  assert.equal(getHiddenItemIds('p1').size, 0);
  assert.equal(getHiddenItemIds('p2').size, 0);
});

test('two overlapping deletes both stay when answers arrive out of order', async () => {
  setSavedHiddenItems(new Map());
  let finishFirst: (ids: string[]) => void = () => {};
  const first = changeHiddenItems('p1', ['a'], true, () => new Promise(resolve => { finishFirst = resolve; }));
  await changeHiddenItems('p1', ['b'], true, async () => ['a', 'b']);
  finishFirst(['a']);
  await first;
  assert.deepEqual([...getHiddenItemIds('p1')].sort(), ['a', 'b']);
});

test('a deleted API collection stays deleted when a background refresh brings old project data', () => {
  const stored = () => ({
    id: 'p_api',
    apiWorkspaces: [{ id: 'ws', name: 'WS', requests: [], collections: [
      { id: 'col_old', name: 'Old', requests: [{ id: 'r_old', name: 'R' }], folders: [] },
      { id: 'col_keep', name: 'Keep', requests: [], folders: [] }
    ] }]
  });
  const hidden = new Set(['col_old']);
  const collectionIds = (project: any) => project.apiWorkspaces[0].collections.map((item: any) => item.id);

  // Every refresh delivers a new copy that still contains the collection.
  let shown: any = hideDeletedItems(stored(), hidden);
  assert.deepEqual(collectionIds(shown), ['col_keep']);

  // Saving another change and refreshing again does not bring it back.
  const edited = { ...shown, apiWorkspaces: [{ ...shown.apiWorkspaces[0], name: 'Renamed' }] };
  const saved = keepHiddenItems(edited, stored(), hidden);
  shown = hideDeletedItems(saved, hidden);
  assert.deepEqual(collectionIds(shown), ['col_keep']);
  assert.equal(shown.apiWorkspaces[0].name, 'Renamed');
});
