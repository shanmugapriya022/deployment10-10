import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgentApp } from '../playback-agent/app';
import { readPlaybackAgentState } from '../utils/playbackAgent';

const ORIGIN = 'https://automatiqa.example';

const start = async () => {
  const probe = http.createServer().listen(0, '127.0.0.1');
  await new Promise(resolve => probe.once('listening', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise(resolve => probe.close(resolve));
  let launches = 0;
  const server = createAgentApp([ORIGIN], async () => { launches++; throw new Error('no browser'); }, port).listen(port, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const send = (method: string, path: string, headers: Record<string, string>, body = '') => new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, method, path, headers: { 'Content-Type': 'application/json', ...headers } }, response => {
      let text = '';
      response.on('data', chunk => { text += chunk; }).on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body: text }));
    });
    request.on('error', reject).end(body);
  });
  return { send, launches: () => launches, close: () => server.close() };
};

test('only AutomatiQA pages can use the playback agent', async () => {
  const agent = await start();
  const steps = JSON.stringify({ steps: [{ id: '1', action: 'navigate', value: 'https://example.com' }] });
  try {
    assert.equal((await agent.send('POST', '/api/run-playback', { Origin: 'https://evil.example' }, steps)).status, 403);
    assert.equal((await agent.send('POST', '/api/run-playback', {}, steps)).status, 403);
    assert.equal((await agent.send('GET', '/status', { Origin: ORIGIN, Host: 'evil.example' })).status, 403);
    assert.equal(agent.launches(), 0);

    const status = await agent.send('GET', '/status', { Origin: ORIGIN });
    assert.equal(status.headers['access-control-allow-origin'], ORIGIN);
    assert.equal(readPlaybackAgentState(JSON.parse(status.body)), 'connected');
    assert.equal((await agent.send('OPTIONS', '/api/run-playback', { Origin: ORIGIN })).status, 204);
    assert.match((await agent.send('POST', '/api/run-playback', { Origin: ORIGIN }, steps)).body, /no browser/);
    assert.equal(agent.launches(), 1);
  } finally {
    agent.close();
  }
});

test('an old or foreign program on the agent port is recognised', () => {
  assert.equal(readPlaybackAgentState({ name: 'automatiqa-playback-agent', version: 0 }), 'outdated');
  // Agents from before the checkbox fix must be replaced.
  assert.equal(readPlaybackAgentState({ name: 'automatiqa-playback-agent', version: 1 }), 'outdated');
  assert.equal(readPlaybackAgentState({ status: 'ready' }), 'not_found');
});
