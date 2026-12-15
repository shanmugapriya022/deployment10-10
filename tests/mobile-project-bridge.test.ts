import test from 'node:test';
import assert from 'node:assert/strict';
import { replaceMobileSubset, settleWithin, MOBILE_SAVE_ACK_MS } from '../utils/mobileProjectBridge';

test('a quick mobile save is confirmed as saved', async () => {
  assert.equal(await settleWithin(Promise.resolve(), 50), 'saved');
});

test('a slow mobile save is confirmed as pending before the frame gives up', async () => {
  const slow = new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(await settleWithin(slow, 20), 'pending');
  assert.ok(MOBILE_SAVE_ACK_MS < 25000, 'host must answer before the 25s frame timeout');
});

test('a mobile save that fails in time is reported as a failure', async () => {
  await assert.rejects(settleWithin(Promise.reject(new Error('denied')), 50), /denied/);
});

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
