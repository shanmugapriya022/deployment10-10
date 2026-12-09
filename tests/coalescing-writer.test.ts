import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoalescingWriter } from '../utils/coalescingWriter';

const tick = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('rapid saves upload only the newest snapshot, and every caller resolves', async () => {
  const sent: string[] = [];
  const writer = createCoalescingWriter<{ id: string; v: number }>(async (_key, body) => { sent.push(body); }, { delayMs: 10 });
  const calls = [1, 2, 3, 4, 5].map(v => writer.write('p1', { id: 'p1', v }));
  await Promise.all(calls);
  assert.deepEqual(sent.map(body => JSON.parse(body).v), [5]);
  assert.equal(writer.pendingCount(), 0);
});

test('saves during a slow upload wait for it, then send only the latest', async () => {
  const sent: number[] = [];
  let active = 0;
  let maxActive = 0;
  const writer = createCoalescingWriter<{ v: number }>(async (_key, body) => {
    active++; maxActive = Math.max(maxActive, active);
    await tick(40);
    sent.push(JSON.parse(body).v);
    active--;
  }, { delayMs: 5 });
  const first = writer.write('p1', { v: 1 });
  await tick(15); // first upload is now in flight
  const rest = [2, 3, 4].map(v => writer.write('p1', { v }));
  await Promise.all([first, ...rest]);
  assert.deepEqual(sent, [1, 4]);
  assert.equal(maxActive, 1);
});

test('an unchanged snapshot is not uploaded again', async () => {
  let count = 0;
  const writer = createCoalescingWriter<{ v: number }>(async () => { count++; }, { delayMs: 1 });
  await writer.write('p1', { v: 1 });
  await writer.write('p1', { v: 1 });
  assert.equal(count, 1);
  await writer.write('p1', { v: 2 });
  assert.equal(count, 2);
});

test('different projects upload independently; failures reject and are retried next time', async () => {
  const sent: string[] = [];
  let fail = true;
  const writer = createCoalescingWriter<{ v: number }>(async (key, body) => {
    if (key === 'bad' && fail) throw new Error('offline');
    sent.push(`${key}:${body}`);
  }, { delayMs: 1 });
  const results = await Promise.allSettled([writer.write('a', { v: 1 }), writer.write('bad', { v: 1 })]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].status, 'rejected');
  fail = false;
  await writer.write('bad', { v: 1 });
  assert.deepEqual(sent, ['a:{"v":1}', 'bad:{"v":1}']);
});
