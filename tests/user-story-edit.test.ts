import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeUserStoriesWithBackup } from '../services/storageBackupService';
import { nextStoryEditTime, withNewestStoryText } from '../utils/userStoryEdits';

const original: any = { id: 'US-1', storyId: 'US-001', summary: 'Old', description: 'Old text', acceptanceCriteria: 'Old AC', createdAt: '2026-12-01T00:00:00.000Z', attachments: ['a.png'] };
const edit = (story: any, summary: string) => ({ ...story, summary, description: `${summary} text`, acceptanceCriteria: `${summary} AC`, contentUpdatedAt: nextStoryEditTime(story) });
const merge = (story: any, ...copies: any[]) => mergeUserStoriesWithBackup('p_story', [story], new Set(), copies)[0];

test('an edited user story keeps the new text when it is saved and after a refresh', () => {
  const edited = edit(original, 'New');
  const saved = merge(edited, original, { ...original, updatedAt: '2030-01-01T00:00:00.000Z' });
  assert.deepEqual([saved.summary, saved.description, saved.acceptanceCriteria], ['New', 'New text', 'New AC']);
  // The refresh delivers old data while this browser holds the edit.
  assert.equal(merge(original, saved, original).summary, 'New');
});

test('the later of two edits wins, and other fields are kept', () => {
  const first = edit(original, 'First');
  const second = edit(first, 'Second');
  assert.equal(merge(first, second).summary, 'Second');
  const merged = merge({ ...second, attachments: undefined }, { ...first, folderId: 'f1' });
  assert.deepEqual([merged.summary, merged.folderId, merged.attachments], ['Second', 'f1', ['a.png']]);
});

test('a device with a slow clock can still edit, and an old copy without an edit time cannot replace an edit', () => {
  const future = { ...original, summary: 'Future', contentUpdatedAt: '2099-01-01T00:00:00.000Z' };
  assert.equal(merge(edit(future, 'After'), future).summary, 'After');
  const edited = edit(original, 'New');
  assert.equal(withNewestStoryText({ ...edited, ...original }, edited, original).summary, 'New');
});
