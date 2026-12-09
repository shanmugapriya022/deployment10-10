import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMigrationMarkdown } from '../utils/scriptMigration';

test('parses converted files containing quotes and backslashes, plus notes', () => {
  const output = [
    'Here is the migrated suite.',
    '',
    '### `tests/test_login.py`',
    '```python',
    'def test_login(driver):',
    '    driver.find_element(By.CSS_SELECTOR, "input[name=\'user\']").send_keys("a\\\\b")',
    '    assert "Welcome" in driver.title',
    '```',
    '',
    '### `requirements.txt`',
    '```',
    'selenium==4.27.1',
    '```',
    '',
    '### NOTES',
    '- Replaced page.goto with driver.get',
    '- Kept test names',
    '',
    '### UNSUPPORTED',
    '- None',
  ].join('\n');
  const parsed = parseMigrationMarkdown(output);
  assert.deepEqual(parsed.files.map(file => file.path), ['tests/test_login.py', 'requirements.txt']);
  assert.match(parsed.files[0].content, /input\[name='user'\]/);
  assert.match(parsed.files[0].content, /a\\\\b/);
  assert.deepEqual(parsed.notes, ['Replaced page.goto with driver.get', 'Kept test names']);
  assert.deepEqual(parsed.unsupported, []);
});

test('Windows line endings and #### headings are accepted; empty blocks are ignored', () => {
  const parsed = parseMigrationMarkdown('#### `pages\\Login.java`\r\n```java\r\nclass Login {}\r\n```\r\n### `empty.txt`\n```\n\n```\n');
  assert.deepEqual(parsed.files, [{ path: 'pages/Login.java', content: 'class Login {}' }]);
});
