import test from 'node:test';
import assert from 'node:assert/strict';
import { findOtpSteps, httpErrorMessage, isLoginUrl, isSameSiteLogin } from '../utils/playbackRules';

const step = (action: string, name: string, value = '') => ({ action, locator: { primary: { value: name } }, value });

test('OTP boxes without a name are found from the recorded digits (Flipkart)', () => {
  const steps = [
    step('navigate', 'https://www.flipkart.com/'),
    step('fill', 'Phone Number', '9000000000'),
    step('click', '[role="button"][name="Continue"]'),
    ...[2, 4, 5, 6].map(n => step('fill', `div:nth-of-type(${n}) > div > div > input`, String(n))),
    step('click', '[role="button"][name="Verify"]')
  ];
  assert.deepEqual([...findOtpSteps(steps)], [3, 4, 5, 6]);
});

test('a single code field before a Verify button is an OTP, normal numbers are not', () => {
  assert.deepEqual([...findOtpSteps([step('fill', 'input.x1', '482913'), step('click', 'Verify')])], [0]);
  assert.deepEqual([...findOtpSteps([step('fill', 'Pincode', '600001'), step('click', 'Verify')])], []);
  assert.deepEqual([...findOtpSteps([step('fill', 'Quantity', '2'), step('fill', 'Size', '4'), step('click', 'Add to cart')])], []);
});

test('the "Request OTP" button is clicked, not treated as code entry', () => {
  assert.deepEqual([...findOtpSteps([step('click', 'Request OTP'), step('fill', 'Enter OTP', '1234')])], [1]);
});

test('login pages of the same website are accepted for each other, other pages are not', () => {
  assert.equal(isSameSiteLogin('https://www.amazon.in/ax/claim?x=1', 'https://www.amazon.in/ap/signin?y=2'), true);
  assert.equal(isSameSiteLogin('https://evil.example/login', 'https://www.amazon.in/ap/signin'), false);
  assert.equal(isSameSiteLogin('https://clip.opus.pro/auth/oauth/login', 'https://clip.opus.pro/dashboard'), false);
  assert.equal(isLoginUrl('https://clip.opus.pro/auth/oauth/login'), true);
  assert.equal(isLoginUrl('https://shop.example/authors/books'), false);
});

test('a website block is explained', () => {
  assert.match(httpErrorMessage(403, '', 'https://www.meesho.com/'), /meesho\.com refused .* \(HTTP 403\)/);
  assert.match(httpErrorMessage(404, 'Not Found', 'https://a.example/x'), /HTTP 404 \(Not Found\)/);
});
