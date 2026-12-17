import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { readFileSync } from 'node:fs';
import { decodeText, detectSourceStack, expandZipEntries, readUploadEntries, type UploadEntry } from '../utils/migrationUpload';

const bytes = (data: Uint8Array): ArrayBuffer => new Uint8Array(data).buffer;
const entry = (path: string, content = 'code'): UploadEntry => ({ path, read: async () => bytes(new TextEncoder().encode(content)) });
const paths = (files: { path: string }[]) => files.map(file => file.path);

test('single files and folders are read, and the top folder name is removed', async () => {
  assert.deepEqual(paths((await readUploadEntries([entry('LoginTest.java')])).files), ['LoginTest.java']);
  const folder = await readUploadEntries([entry('suite/src/LoginTest.java'), entry('suite/pom.xml')]);
  assert.deepEqual(paths(folder.files), ['src/LoginTest.java', 'pom.xml']);
  assert.equal(folder.rootFolder, 'suite');
});

test('a chosen folder is never ignored because of its own name', async () => {
  for (const name of ['bin', 'build', 'target', 'dist']) {
    assert.deepEqual(paths((await readUploadEntries([entry(`${name}/a.spec.ts`)])).files), ['a.spec.ts']);
  }
});

test('build output is ignored unless it holds the only scripts', async () => {
  const mixed = await readUploadEntries([entry('s/src/a.ts'), entry('s/dist/a.js'), entry('s/node_modules/x/i.js'), entry('s/package-lock.json')]);
  assert.deepEqual(paths(mixed.files), ['src/a.ts']);
  const only = await readUploadEntries([entry('s/build/a.js'), entry('s/node_modules/x/i.js'), entry('s/logo.png')]);
  assert.deepEqual(paths(only.files), ['build/a.js']);
});

test('files that cannot be migrated are reported, and one bad file does not stop the rest', async () => {
  const bad: UploadEntry = { path: 's/locked.ts', read: async () => { throw new Error('denied'); } };
  const result = await readUploadEntries([entry('s/a.ts'), entry('s/data.xlsx'), entry('s/empty.ts', '  '), bad]);
  assert.deepEqual(paths(result.files), ['a.ts']);
  assert.deepEqual(result.skipped, ['data.xlsx', 'empty.ts', 'locked.ts']);
});

test('Windows UTF-16 text is read and binary data is refused', () => {
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('class A {}', 'utf16le')]);
  assert.equal(decodeText(bytes(utf16)), 'class A {}');
  assert.equal(decodeText(bytes(new Uint8Array([65, 0, 66]))), null);
});

test('a zip is opened like a folder, and a damaged zip gives a clear message', async () => {
  const zip = new JSZip();
  zip.file('suite/tests/a.py', 'from selenium import webdriver');
  zip.file('__MACOSX/suite/._a.py', 'junk');
  const data = await zip.generateAsync({ type: 'uint8array' });
  const result = await readUploadEntries(await expandZipEntries([{ path: 'suite.zip', read: async () => bytes(data) }]));
  assert.deepEqual(result.files, [{ path: 'tests/a.py', content: 'from selenium import webdriver' }]);
  await assert.rejects(expandZipEntries([entry('broken.zip')]), /broken\.zip could not be opened/);
});

test('framework and language are detected from the code', () => {
  const detect = (path: string, content: string, more: { path: string; content: string }[] = []) => detectSourceStack([{ path, content }, ...more]);
  assert.deepEqual(detect('A.java', 'import org.openqa.selenium.By;'), { language: 'Java', tool: 'Selenium' });
  assert.deepEqual(detect('a.cy.js', "cy.visit('/')"), { language: 'JavaScript', tool: 'Cypress' });
  assert.deepEqual(detect('a.py', 'from playwright.sync_api import Page'), { language: 'Python', tool: 'Playwright' });
  assert.deepEqual(detect('A.cs', 'using OpenQA.Selenium;'), { language: 'C#', tool: 'Selenium' });
  assert.deepEqual(detect('S.java', 'import org.openqa.selenium.By;', [{ path: 'login.feature', content: 'Feature: x' }]), { language: 'Java', tool: 'Selenium (BDD/Cucumber)' });
  assert.equal(detect('notes.txt', 'hello').tool, undefined);
});

test('the dialog copies the picked files before clearing the input', () => {
  const modal = readFileSync(new URL('../components/ScriptMigrationModal.tsx', import.meta.url), 'utf8');
  assert.equal(modal.match(/readFiles\(Array\.from\(e\.target\.files \|\| \[\]\)\)/g)?.length, 2);
});
