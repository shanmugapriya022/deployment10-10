/** Rules for replaying recorded flows on real websites. */

const stepLabel = (step: any): string =>
  `${step?.locator?.primary?.value || ''} ${step?.elementName || ''} ${step?.placeholder || ''} ${step?.selector || ''}`;
const actionOf = (step: any): string => String(step?.action || '').toLowerCase();
const isFill = (step: any) => ['fill', 'type'].includes(actionOf(step));

const OTP_LABEL = /otp|one.?time.?code|verification code|authenticator/i;
// "Request OTP" sends the code; the tester can only enter it afterwards.
const OTP_REQUEST = /\b(?:request|send|get|resend|generate|login|log in|sign in|continue)\b.{0,20}\botp\b/i;

/**
 * Steps that enter a one-time code. A recorded code is never valid again, so
 * playback asks the tester for a new one. Many sites give their OTP boxes no
 * name, so the recorded typing is checked as well as the label.
 */
export const findOtpSteps = (steps: any[]): Set<number> => {
  const found = new Set<number>();
  steps.forEach((step, index) => {
    const label = stepLabel(step);
    if (isFill(step) && OTP_LABEL.test(label)) found.add(index);
    if (['click', 'focus'].includes(actionOf(step)) && OTP_LABEL.test(label) && !OTP_REQUEST.test(label)) found.add(index);

    // One field with a short number, followed by a Verify button.
    if (isFill(step) && /^\d{4,8}$/.test(String(step.value ?? '').trim()) &&
      !/phone|mobile|pin.?code|zip|postal|card|amount|quantity|password|user|e-?mail/i.test(label)) {
      const next = steps.slice(index + 1).find(item => !['wait', 'assertion', 'press'].includes(actionOf(item)));
      if (actionOf(next) === 'click' && /\bverify\b/i.test(stepLabel(next))) found.add(index);
    }
  });

  // One box per digit: at least three different fields filled with a single digit.
  for (let start = 0; start < steps.length; start++) {
    if (!isFill(steps[start])) continue;
    const fields = new Set<string>();
    let last = start;
    for (let index = start; index < steps.length; index++) {
      const step = steps[index];
      if (isFill(step) && /^(?:\d|[•●*]+)$/.test(String(step.value ?? '').trim())) {
        fields.add(stepLabel(step));
        last = index;
      } else if (!['click', 'focus', 'press', 'clear', 'wait'].includes(actionOf(step))) break;
    }
    if (fields.size >= 3) {
      for (let index = start; index <= last; index++) found.add(index);
      start = last;
    }
  }
  return found;
};

const parse = (url: string): URL | null => {
  try { return new URL(url); } catch { return null; }
};
const hostOf = (url: string) => (parse(url)?.hostname || '').toLowerCase().replace(/^www\./, '');

export const isLoginUrl = (url: string): boolean =>
  /(?:^|[/_.-])(?:log-?in|sign-?in|sso|oauth2?|auth|authenticate)(?:[/_.-]|$)|^\/ax\/claim(?:\/|$)/i.test(parse(url)?.pathname || '');

/** Sites move users between their own login pages (Amazon: /ap/signin to /ax/claim). */
export const isSameSiteLogin = (actualUrl: string, expectedUrl: string): boolean =>
  Boolean(hostOf(actualUrl)) && hostOf(actualUrl) === hostOf(expectedUrl) && isLoginUrl(actualUrl) && isLoginUrl(expectedUrl);

export const loginRequiredMessage = (actualUrl: string, expectedUrl: string): string =>
  `Login required: the website opened its login page (${hostOf(actualUrl)}${parse(actualUrl)?.pathname || ''}) instead of "${parse(expectedUrl)?.pathname || expectedUrl}". ` +
  'This flow was probably recorded while you were already logged in. Log out of the website, record the flow again including the login steps, and run playback again.';

/** 403 and 429 come from the website itself when it does not accept automated browsers. */
export const httpErrorMessage = (status: number, statusText: string, url: string): string =>
  status === 403 || status === 429
    ? `${hostOf(url)} refused the automated playback browser (HTTP ${status}${status === 429 ? ', too many requests' : ''}). ` +
      'This block comes from the website, not from AutomatiQA. Use a test environment of the application, or ask the website owner to allow the playback server.'
    : `Navigation failed: HTTP ${status} (${statusText || 'Error'}) for ${url}`;
