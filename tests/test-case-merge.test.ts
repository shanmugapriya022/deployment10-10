import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeScenariosWithBackup } from '../services/storageBackupService';

const scenario = (testCase: Record<string, any>) => ({ id: 'scen-1', title: 'Login', description: 'd', expectedResults: 'e', testCases: [testCase] });

test('test data deleted on another device is not brought back by an older local copy', () => {
  const firestore = [scenario({ id: 'tc-1', title: 'Login', testDataSets: [], updatedAt: '2026-12-03T10:00:00.000Z' })];
  const staleBackup = [scenario({ id: 'tc-1', title: 'Login', testDataSets: ['user=a', 'user=b'] })];
  const [merged] = mergeScenariosWithBackup('merge-test-1', firestore, staleBackup, new Set());
  assert.deepEqual(merged.testCases[0].testDataSets, []);
});

test('the newer local edit wins over an older stored copy', () => {
  const firestore = [scenario({ id: 'tc-1', title: 'Login', testDataSets: ['old'], updatedAt: '2026-12-03T09:00:00.000Z' })];
  const newerBackup = [scenario({ id: 'tc-1', title: 'Login', testDataSets: ['edited'], updatedAt: '2026-12-03T11:00:00.000Z' })];
  const [merged] = mergeScenariosWithBackup('merge-test-2', firestore, newerBackup, new Set());
  assert.deepEqual(merged.testCases[0].testDataSets, ['edited']);
});

test('copies without edit times keep the previous behaviour (backup overlays)', () => {
  const firestore = [scenario({ id: 'tc-1', title: 'Login', testDataSets: ['firestore'] })];
  const backup = [scenario({ id: 'tc-1', title: 'Login', testDataSets: ['backup'] })];
  const [merged] = mergeScenariosWithBackup('merge-test-3', firestore, backup, new Set());
  assert.deepEqual(merged.testCases[0].testDataSets, ['backup']);
});
