import test from 'node:test';
import assert from 'node:assert/strict';
import { isAutomationFolderRecord } from '../utils/userStoryFolders';
import { mergeUserStoriesWithBackup } from '../services/storageBackupService';

const automationRecord = { id: 'folder-1', storyId: 'USERSTORY_FOLDER', name: 'Jove', type: 'script', platform: 'web' } as any;
const savedCopy = { ...automationRecord, summary: 'Untitled Folder', description: 'Organization folder', memberStoryIds: [] } as any;
const storyFolder = { id: 'US_FOLDER-1', storyId: 'USERSTORY_FOLDER', summary: 'Roc', memberStoryIds: [] } as any;

test('Automation folders are recognised, with or without the "Untitled Folder" title', () => {
  assert.equal(isAutomationFolderRecord(automationRecord), true);
  assert.equal(isAutomationFolderRecord(savedCopy), true);
});

test('real user story folders and stories are never hidden', () => {
  assert.equal(isAutomationFolderRecord(storyFolder), false);
  assert.equal(isAutomationFolderRecord({ ...storyFolder, summary: 'Untitled Folder' }), false, 'a folder the user left unnamed');
  assert.equal(isAutomationFolderRecord({ id: 'US_FOLDER-2', memberStoryIds: ['a'], updatedAt: 'x' }), false, 'a partial folder record');
  assert.equal(isAutomationFolderRecord({ ...savedCopy, memberStoryIds: ['a'] }), false, 'a folder that holds stories');
  assert.equal(isAutomationFolderRecord({ id: 'US-1', storyId: 'US-001', name: 'n', type: 't' }), false, 'a story');
});

test('merging drops Automation folders from saved stories and from backups', () => {
  const merged = mergeUserStoriesWithBackup('p-folders-test', [storyFolder, savedCopy], new Set(), [automationRecord, { ...savedCopy, id: 'folder-2' }]);
  assert.deepEqual(merged.map(s => [s.id, s.summary]), [['US_FOLDER-1', 'Roc']]);
});
