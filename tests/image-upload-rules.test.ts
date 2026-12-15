import test from 'node:test';
import assert from 'node:assert/strict';
import { isSupportedImageFile, splitSupportedImages } from '../utils/imageUploadRules';

test('PNG, JPG, JPEG and WEBP screenshots are accepted', () => {
  for (const [name, type] of [['a.png', 'image/png'], ['b.JPG', 'image/jpeg'], ['c.jpeg', 'image/jpeg'], ['d.webp', 'image/webp'], ['e.png', '']]) {
    assert.equal(isSupportedImageFile({ name, type }), true, name);
  }
});

test('videos and other files are rejected, even when renamed', () => {
  assert.equal(isSupportedImageFile({ name: '12.11.2026_14.33.44_REC.mp4', type: 'video/mp4' }), false);
  assert.equal(isSupportedImageFile({ name: 'clip.png', type: 'video/mp4' }), false);
  assert.equal(isSupportedImageFile({ name: 'design.gif', type: 'image/gif' }), false);
  assert.equal(isSupportedImageFile({ name: 'spec.pdf', type: 'application/pdf' }), false);
});

test('a mixed selection keeps the images and names the rejected files', () => {
  const { accepted, error } = splitSupportedImages([
    { name: 'screen.png', type: 'image/png' },
    { name: 'rec.mp4', type: 'video/mp4' }
  ]);
  assert.deepEqual(accepted.map(file => file.name), ['screen.png']);
  assert.match(error || '', /rec\.mp4 is not supported\. Upload PNG, JPG, JPEG or WEBP/);
  assert.equal(splitSupportedImages([{ name: 'ok.webp', type: 'image/webp' }]).error, null);
});
