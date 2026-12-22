import test from 'node:test';
import assert from 'node:assert/strict';
import { findOtpSteps, httpErrorMessage, isLoginUrl, isRenderedDespite404, isSameSiteLogin } from '../utils/playbackRules';

test('an app page that answers 404 but renders (saucedemo inventory) counts as reached', () => {
  assert.equal(isRenderedDespite404(404, true, 'Swag Labs', 'Products\nSauce Labs Backpack\nAdd to cart'), true);
});

test('a real 404 page, a redirect away or an empty page still fails', () => {
  assert.equal(isRenderedDespite404(404, true, '404 Not Found', 'Not Found'), false);
  assert.equal(isRenderedDespite404(404, true, 'Shop', 'Sorry, this page does not exist.'), false);
  assert.equal(isRenderedDespite404(404, false, 'Swag Labs', 'Epic sadface: You can only access this page when you are logged in.'), false);
  assert.equal(isRenderedDespite404(404, true, 'Swag Labs', '   '), false);
  assert.equal(isRenderedDespite404(500, true, 'Swag Labs', 'Products'), false);
});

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

test('a consent checkbox that mentions OTP does not stop playback for a code (ReadySetConnect)', () => {
  const consent = 'I consent to receive one-time password (OTP) and account verification text messages. Message frequency is 1 message per request.';
  assert.deepEqual([...findOtpSteps([step('click', 'I accept the Terms of Use and Privacy Policy'), step('click', consent), step('click', 'Sign Up')])], []);
  assert.deepEqual([...findOtpSteps([{ action: 'click', elementName: 'OTP', inputType: 'checkbox', locator: { primary: { value: 'input#otpOptIn' } } }])], []);
});

test('words that only contain the letters "otp" are not code fields', () => {
  assert.deepEqual([...findOtpSteps([step('click', 'footer a.link'), step('fill', 'Photo caption', 'Hello'), step('click', '#hotpink')])], []);
});

test('real code fields are still found', () => {
  assert.deepEqual([...findOtpSteps([step('click', 'Enter OTP'), step('fill', 'Enter OTP', '482913')])], [0, 1]);
  assert.deepEqual([...findOtpSteps([step('fill', 'Verification code', '123456')])], [0]);
  assert.deepEqual([...findOtpSteps([step('fill', 'input#otp', '123456')])], [0]);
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
