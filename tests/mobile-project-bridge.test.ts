import test from 'node:test';
import assert from 'node:assert/strict';
import { replaceMobileSubset } from '../utils/mobileProjectBridge';

const ids = (items: { id: string }[]) => items.map(item => item.id);

test('mobile save adds new mobile items and keeps web items', () => {
  const all = [{ id: 'web-1' }, { id: 'mob-1' }];
  const result = replaceMobileSubset(all, [{ id: 'mob-1' }], [{ id: 'mob-1' }, { id: 'mob-2' }]);
  assert.deepEqual(ids(result), ['web-1', 'mob-1', 'mob-2']);
});

test('mobile save removes items the mobile app deleted', () => {
  const all = [{ id: 'web-1' }, { id: 'mob-1' }, { id: 'mob-2' }];
  const result = replaceMobileSubset(all, [{ id: 'mob-1' }, { id: 'mob-2' }], [{ id: 'mob-2' }]);
  assert.deepEqual(ids(result), ['web-1', 'mob-2']);
});

test('mobile save updates edited items instead of duplicating them', () => {
  const all = [{ id: 'mob-1', name: 'old' }];
  const result = replaceMobileSubset(all, all, [{ id: 'mob-1', name: 'new' }, { id: 'mob-1', name: 'newer' }]);
  assert.equal(result.length, 1);
  assert.equal(result[0].name, 'newer');
});

test('a web item is never removed even if the mobile subset is empty', () => {
  const all = [{ id: 'web-1' }, { id: 'web-2' }];
  assert.deepEqual(ids(replaceMobileSubset(all, [], [])), ['web-1', 'web-2']);
});
