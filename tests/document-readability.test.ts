import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getUnreadableTextReason, isUnreadableDocumentError } from '../utils/documentReadability';
import { extractTextFromDurableFile } from '../services/largeFileTestCaseService';

const requirements = 'User Story: As a registered user I can log in with my email and password so that I can see my dashboard.';

test('readable requirement text is accepted', () => {
  assert.equal(getUnreadableTextReason(requirements), null);
  // Non-Latin scripts are readable text too.
  assert.equal(getUnreadableTextReason('பயனர் உள்நுழைவு பக்கம் சரியாக வேலை செய்ய வேண்டும்'), null);
});

test('empty, binary and letter-less content is rejected', () => {
  assert.match(String(getUnreadableTextReason('   \n ')), /no readable text/);
  const binary = Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 37) % 256)).toString('utf-8');
  assert.match(String(getUnreadableTextReason(binary)), /corrupted/);
  assert.match(String(getUnreadableTextReason('12345 67890 !!! ### 2024-01-01')), /enough readable text/);
});

const withTempFile = async (name: string, content: Buffer | string, run: (filePath: string) => Promise<void>) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-readability-'));
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, content);
  try { await run(filePath); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};

test('server rejects a corrupted .docx instead of generating from it', async () => {
  // Starts like a ZIP (as a .docx does) but the archive is truncated garbage.
  const corruptDocx = Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.from(Array.from({ length: 2000 }, (_, i) => (i * 53) % 256))]);
  await withTempFile('requirements.docx', corruptDocx, async filePath => {
    await assert.rejects(extractTextFromDurableFile(filePath, 'requirements.docx'), error => {
      assert.ok(isUnreadableDocumentError(error));
      assert.match((error as Error).message, /could not be read/);
      return true;
    });
  });
});

test('server rejects binary data uploaded as .txt and a fake .pdf', async () => {
  const binary = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 91) % 256));
  await withTempFile('requirements.txt', binary, async filePath => {
    await assert.rejects(extractTextFromDurableFile(filePath, 'requirements.txt'), isUnreadableDocumentError);
  });
  await withTempFile('requirements.pdf', binary, async filePath => {
    await assert.rejects(extractTextFromDurableFile(filePath, 'requirements.pdf'), isUnreadableDocumentError);
  });
});

test('server still extracts a valid text requirements document', async () => {
  await withTempFile('requirements.txt', requirements, async filePath => {
    assert.equal(await extractTextFromDurableFile(filePath, 'requirements.txt'), requirements);
  });
});
