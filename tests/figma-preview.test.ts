import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchFigmaPreview, isFigmaUrl } from '../utils/figmaPreview';

const page = '<title>Shop &amp; Cart – Figma</title><meta property="og:image" content="https:&#47;&#47;www.figma.com&#x2F;file&#47;abc&#47;thumbnail?ver=1&amp;size=2" />';
const url = 'https://www.figma.com/design/abc/Shop';
const answer = (image: Response, requested: string[] = [], html: Response = new Response(page)) =>
  (async (target: any) => { requested.push(String(target)); return requested.length === 1 ? html : image; }) as typeof fetch;

test('the encoded Figma preview link is decoded and its image is returned', async () => {
  const requested: string[] = [];
  const result = await fetchFigmaPreview(url, answer(new Response('img', { headers: { 'content-type': 'image/png' } }), requested));
  assert.equal(requested[1], 'https://www.figma.com/file/abc/thumbnail?ver=1&size=2');
  assert.deepEqual(result, { title: 'Shop & Cart', screenshot: `data:image/png;base64,${Buffer.from('img').toString('base64')}` });
});

test('a 403 or web page answer is never used as the design', async () => {
  const blocked = () => new Response('The request could not be satisfied', { status: 403, headers: { 'content-type': 'text/html' } });
  assert.equal((await fetchFigmaPreview(url, answer(blocked()))).screenshot, null);
  assert.equal((await fetchFigmaPreview(url, answer(blocked(), [], blocked()))).screenshot, null);
  assert.equal((await fetchFigmaPreview(url, answer(new Response('<html>', { headers: { 'content-type': 'text/html' } })))).screenshot, null);
});

test('only Figma links are accepted', () => {
  assert.ok(isFigmaUrl(url) && isFigmaUrl('https://figma.com/file/abc'));
  assert.ok(!['https://figma.com.example.com/x', 'http://169.254.169.254/', 'file:///figma.com', 'abc'].some(isFigmaUrl));
});
