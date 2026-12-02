import test from 'node:test';
import assert from 'node:assert/strict';
import { findScenariosToHeal } from '../utils/scenarioHeal';

test('scenarios blank in Firestore but present in the merged backup copy are healed', () => {
  const firestore = [
    { id: 'a', title: 'Login', description: '', expectedResults: '' },
    { id: 'b', title: 'Logout', description: 'Logs out', expectedResults: 'Login page shown', scenarioId: 'TS-2' },
    { id: 'c', title: 'Search', description: '', expectedResults: '' },
    { id: 'f', title: 'Folder', isFolder: true, description: '' },
  ];
  const merged = [
    { id: 'a', title: 'Login', description: 'Valid login', expectedResults: 'Dashboard shown', scenarioId: 'TS-1' },
    { id: 'b', title: 'Logout', description: 'Logs out', expectedResults: 'Login page shown', scenarioId: 'TS-2' },
    { id: 'c', title: 'Search', description: '', expectedResults: '' },
    { id: 'f', title: 'Folder', isFolder: true, description: 'not healed' },
    { id: 'new', title: 'Only in backup', description: 'x' },
  ];
  assert.deepEqual(findScenariosToHeal(firestore, merged).map(s => s.id), ['a']);
});

test('nothing is healed when Firestore already has the text', () => {
  const same = [{ id: 'a', description: 'd', expectedResults: 'e', scenarioId: 'TS-1' }];
  assert.deepEqual(findScenariosToHeal(same, same), []);
});
