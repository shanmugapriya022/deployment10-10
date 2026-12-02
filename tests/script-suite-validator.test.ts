import test from 'node:test';
import assert from 'node:assert/strict';
import { validateGeneratedSuite } from '../utils/scriptSuiteValidator';

const pw = { language: 'TypeScript', tool: 'Playwright' };

const basePage = {
  path: 'pages/BasePage.ts',
  content: `import { Page, Locator, expect } from '@playwright/test';
export class BasePage {
  constructor(public readonly page: Page) {}
  async click(locator: Locator) { await locator.click(); }
}`,
};
const loginPage = {
  path: 'pages/LoginPage.ts',
  content: `import { Page } from '@playwright/test';
import { BasePage } from './BasePage';
export class LoginPage extends BasePage {
  readonly email = this.page.getByLabel('Email');
  constructor(page: Page) { super(page); }
  async login(email: string, password: string) {
    await this.email.fill(email);
    await this.page.getByLabel('Password').fill(password);
    await this.page.getByRole('button', { name: 'Sign in' }).click();
  }
}`,
};
const spec = {
  path: 'tests/login.spec.ts',
  content: `import { test, expect } from '@playwright/test';
import { LoginPage } from '../pages/LoginPage';
test('TC-01 valid login', async ({ page }) => {
  const loginPage = new LoginPage(page);
  await loginPage.login('a@b.c', 'secret');
  await loginPage.click(page.getByRole('link', { name: 'Home' }));
  await expect(page).toHaveURL(/dashboard/);
});`,
};
const pkg = { path: 'package.json', content: '{"devDependencies":{"@playwright/test":"1.47.0"}}' };

test('a complete Playwright suite passes', () => {
  assert.deepEqual(validateGeneratedSuite([basePage, loginPage, spec, pkg], { ...pw, testCaseIds: ['TC-01'] }), []);
});

test('flags a test case that is only mentioned in a comment', () => {
  const issues = validateGeneratedSuite([basePage, loginPage, { ...spec, content: `${spec.content}\n// AutomatiQA test case coverage: TC-02 - Logout` }, pkg], { ...pw, testCaseIds: ['TC-01', 'TC-02'] });
  assert.ok(issues.some(issue => issue.message.includes('TC-02 has no implemented test')));
});

test('flags placeholders, missing assertions and truncated files', () => {
  const bad = {
    path: 'tests/cart.spec.ts',
    content: `import { test } from '@playwright/test';
test('TC-03 cart', async ({ page }) => {
  // TODO: implement the remaining steps
  await page.locator('your-selector').click();
`,
  };
  const messages = validateGeneratedSuite([basePage, bad], pw).map(issue => issue.message).join('\n');
  assert.match(messages, /TODO/);
  assert.match(messages, /placeholder locator/);
  assert.match(messages, /no assertions/);
  assert.match(messages, /Unbalanced braces/);
});

test('flags unresolved imports, missing exports and undefined page-object methods', () => {
  const broken = {
    path: 'tests/login.spec.ts',
    content: `import { test, expect } from '@playwright/test';
import { LoginPage, Helpers } from '../pages/LoginPage';
import { Data } from '../data/missing';
test('TC-01 valid login', async ({ page }) => {
  const loginPage = new LoginPage(page);
  await loginPage.loginWithSso();
  await expect(page).toHaveTitle('x');
});`,
  };
  const messages = validateGeneratedSuite([basePage, loginPage, broken], pw).map(issue => issue.message).join('\n');
  assert.match(messages, /"Helpers" is imported/);
  assert.match(messages, /"\.\.\/data\/missing" does not resolve/);
  assert.match(messages, /LoginPage\.loginWithSso\(\)/);
  assert.doesNotMatch(messages, /LoginPage\.login\(\)/);
});

test('flags invalid JSON and a storage marker', () => {
  const messages = validateGeneratedSuite([
    spec, basePage, loginPage,
    { path: 'data/testData.json', content: '{"a": 1,}' },
    { path: 'utils/env.ts', content: 'export const BASE_URL = process.env.BASE_URL; ... [trimmed for Firestore]' },
  ], pw).map(issue => issue.message).join('\n');
  assert.match(messages, /Invalid JSON/);
  assert.match(messages, /truncated storage marker/);
});

test('python imports and inherited methods are checked', () => {
  const files = [
    { path: 'pages/base_page.py', content: 'class BasePage:\n    def __init__(self, page):\n        self.page = page\n    def open(self, url):\n        self.page.goto(url)\n' },
    { path: 'pages/login_page.py', content: 'from pages.base_page import BasePage\n\nclass LoginPage(BasePage):\n    def login(self, user):\n        self.page.get_by_label("User").fill(user)\n' },
    { path: 'tests/test_login.py', content: 'from pages.login_page import LoginPage\n\ndef test_tc_01_login(page):\n    login_page = LoginPage(page)\n    login_page.open("/")\n    login_page.login("a")\n    login_page.logout()\n    assert page.url.endswith("/home")\n' },
  ];
  const messages = validateGeneratedSuite(files, { language: 'Python', tool: 'Playwright', testCaseIds: ['tc_01'] }).map(issue => issue.message);
  assert.deepEqual(messages, ['Calls LoginPage.logout() but LoginPage does not define it.']);
});

test('BDD suites need features and step definitions; outline placeholders are allowed', () => {
  const feature = { path: 'features/login.feature', content: 'Feature: Login\n  Scenario Outline: TC-01 login as <user>\n    Given I open the login page\n    Examples:\n      | user |\n      | a    |\n' };
  const missingSteps = validateGeneratedSuite([feature], { ...pw, isBdd: true }).map(issue => issue.message);
  assert.ok(missingSteps.includes('BDD suite has no step definition file.'));
  assert.ok(!missingSteps.some(message => message.includes('placeholder')));
});
