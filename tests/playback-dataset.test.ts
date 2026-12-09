import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDatasetRow, findRepeatStart, noMatchMessage } from '../utils/playbackDataset';

let id = 0;
const step = (action: string, name: string, value = ''): any => ({ id: String(++id), action, value, locator: { primary: { type: 'css', value: name } } });
const flowOf = (...steps: any[]): any => ({ id: 'f', name: 'Flow', steps });
const values = (flow: any, row: any) => applyDatasetRow(flow, row).flow.steps.filter((s: any) => s.action === 'fill').map((s: any) => s.value);

const login = [step('navigate', 'https://www.saucedemo.com/'), step('fill', 'Username', 'old'), step('fill', 'Password', 'old'), step('click', 'login-button')];
const checkout = [step('fill', 'First Name', 'a'), step('fill', 'Last Name', 'b'), step('fill', 'Zip/Postal Code', 'c'), step('click', 'continue')];

test('similar column names fill the right checkout fields', () => {
  const flow = flowOf(...login, ...checkout);
  for (const zip of ['Postal Code', 'Zip', 'ZipCode', 'zip_code', 'Pincode', 'Zip/Postal Code']) {
    assert.deepEqual(values(flow, { 'last name': 'L', firstName: 'F', [zip]: '600001' }), ['old', 'old', 'F', 'L', '600001'], zip);
  }
  assert.deepEqual(values(flow, { 'User Name': 'U', Password: 'P' }), ['U', 'P', 'a', 'b', 'c']);
});

test('fields are found from selectors, and unrelated columns are not used', () => {
  const flow = flowOf(step('fill', '[data-test="firstName"]', 'a'), step('fill', '#user-name', 'b'), step('fill', 'div:nth-of-type(4) > input', 'c'));
  assert.deepEqual(values(flow, { 'First Name': 'F', Username: 'U' }), ['F', 'U', 'c']);
  const name = flowOf(step('fill', 'Name', 'recorded'));
  assert.deepEqual(applyDatasetRow(name, { 'Product Name': 'Shirt' }).usedColumns, []);
  assert.deepEqual(values(flowOf(step('fill', 'Search for products', 'x')), { 'Search Product': 'shoes' }), ['shoes']);
});

test('a placeholder in the recorded value is filled', () => {
  assert.deepEqual(values(flowOf(step('fill', 'q', 'buy {{ Product Name }}')), { 'product name': 'Shirt' }), ['buy Shirt']);
});

test('every row runs the whole flow, only an OTP login is reused', () => {
  const rows = [{ 'First Name': 'A' }, { 'First Name': 'B' }];
  assert.equal(findRepeatStart(flowOf(...login, ...checkout), rows), 0);

  const otpLogin = [step('navigate', 'https://shop.example/'), step('fill', 'Phone', '9000000000'), step('click', 'Request OTP'), step('fill', 'Enter OTP', '123456'), step('click', 'Verify')];
  assert.equal(findRepeatStart(flowOf(...otpLogin, ...checkout), rows), 5);
  assert.equal(findRepeatStart(flowOf(...otpLogin, ...checkout, step('click', '[role="button"][name="Logout"]')), rows), 0);
  assert.equal(findRepeatStart(flowOf(...otpLogin, ...checkout), [{ Phone: '1' }, { Phone: '2' }]), 0);
});

test('the message explains why nothing matches', () => {
  assert.match(noMatchMessage(flowOf(step('click', 'add-to-cart')), ['Product']), /only clicks/);
  assert.match(noMatchMessage(flowOf(...login), ['Product', 'Price']), /Username, Password\. Columns in the file: Product, Price/);
});
