import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_COMPANY_EMAIL_DOMAINS,
  DEFAULT_USER_APPROVAL_ADMINS,
  LOGIN_NOTIFICATION_RECIPIENTS,
  isCorporateEmailAddress,
  isUserApprovalAdmin
} from '../utils/userApprovalConfig.ts';
import {
  accountActivationEmail,
  accountRejectionEmail,
  adminLoginNotificationEmail,
  registrationApprovalRequestEmail,
  registrationApprovedAdminEmail
} from '../services/emailTemplates.ts';
import {
  createAutomatiqaEmailSender,
  isAutomatiqaEmailDeliveryConfigured,
  readSmtpConfiguration,
  type SmtpConfiguration
} from '../services/emailDelivery.ts';

test('registration accepts valid corporate domains and blocks personal providers', () => {
  assert.equal(isCorporateEmailAddress('qa.person@company.com'), true);
  assert.equal(isCorporateEmailAddress('qa.person@organization.in'), true);
  assert.equal(isCorporateEmailAddress('qa.person@gmail.com'), false);
  assert.equal(isCorporateEmailAddress('qa.person@rediffmail.com'), false);
  assert.equal(isCorporateEmailAddress('qa.person@not-a-domain'), false);
  assert.equal(isCorporateEmailAddress('qa.person@company.com', ['qaoncloud.com']), false);
  assert.deepEqual(DEFAULT_COMPANY_EMAIL_DOMAINS, []);
});

test('every listed approver can open the approvals page, and nobody else can', () => {
  assert.equal(DEFAULT_USER_APPROVAL_ADMINS.length, 6);
  assert.equal(new Set(DEFAULT_USER_APPROVAL_ADMINS).size, 6);
  assert.ok(DEFAULT_USER_APPROVAL_ADMINS.some(email => email.startsWith('nidhikumar@')));
  for (const email of DEFAULT_USER_APPROVAL_ADMINS) {
    // The server compares lower-case addresses, so the list must hold them that way.
    assert.equal(email, email.trim().toLowerCase());
    assert.equal(isCorporateEmailAddress(email), true);
    assert.equal(isUserApprovalAdmin(` ${email.toUpperCase()} `), true);
  }
  assert.equal(isUserApprovalAdmin('someone.else@company.com'), false);
  assert.equal(isUserApprovalAdmin(''), false);
});

test('sign-in emails go to two people only, approval requests to every approver', () => {
  assert.deepEqual(LOGIN_NOTIFICATION_RECIPIENTS.map(email => email.split('@')[0]), ['sowbarnya', 'shanmugapriya']);
  const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  assert.match(server, /adminLoginNotificationEmail\([^;]+;\s+await sendAutomatiqaEmail\(\{ to: LOGIN_NOTIFICATION_RECIPIENTS,/);
  assert.match(server, /registrationApprovalRequestEmail\([^;]+;\s+await sendAutomatiqaEmail\(\{ to: approvalAdminEmails,/);
});

test('every approver is told when a registration is approved', () => {
  const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  assert.match(server, /to: approvalAdminEmails,\s+\.\.\.registrationApprovedAdminEmail\(/);
  const mail = registrationApprovedAdminEmail(
    { name: 'A <B>', email: 'a@company.com', companyName: 'Example & Co', heardFrom: 'Google' },
    'approver@company.com', '2026-12-22T10:00:00Z'
  );
  assert.match(mail.subject, /approved: A <B>/);
  assert.match(mail.html, /A &lt;B&gt;/);
  assert.match(mail.html, /Example &amp; Co/);
  assert.match(mail.text, /Approved by: approver@company.com/);
  assert.match(mail.text, /Heard about AutomatiQA from: Google/);
});

test('email templates provide distinct subjects, dynamic content, HTML and text alternatives', () => {
  const request = registrationApprovalRequestEmail(
    { name: 'A <B>', email: 'a@company.com', companyName: 'Example & Co', heardFrom: 'Others: <friend>', requestedAt: '2026-11-30T10:00:00Z' },
    'https://app.example/approve', 'https://app.example/reject'
  );
  assert.match(request.html, /A &lt;B&gt;/);
  assert.match(request.html, /Example &amp; Co/);
  assert.match(request.html, /Others: &lt;friend&gt;/);
  assert.match(request.text, /Heard about AutomatiQA from: Others: <friend>/);
  assert.match(request.html, /Approve Account/);
  assert.match(request.text, /Registration time/);

  const activation = accountActivationEmail('Taylor', 'https://firebase.example/action?oobCode=one-time');
  assert.match(activation.html, /Set Password &amp; Sign In/);
  assert.match(activation.text, /one-time/);
  assert.notEqual(activation.subject, request.subject);

  const rejection = accountRejectionEmail('Taylor', '<policy reason>');
  assert.match(rejection.html, /&lt;policy reason&gt;/);
  assert.match(rejection.text, /policy reason/);

  const login = adminLoginNotificationEmail('Taylor', 'taylor@company.com', '2026-11-30T10:00:00Z');
  assert.match(login.html, /taylor@company.com/);
  assert.match(login.text, /2026-11-30/);
});

test('SMTP sender refuses missing credentials and sends text plus HTML using SMTP auth', async () => {
  const missing = readSmtpConfiguration({ SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '587' } as NodeJS.ProcessEnv);
  assert.equal(isAutomatiqaEmailDeliveryConfigured(missing), false);
  assert.throws(() => createAutomatiqaEmailSender(missing), /SMTP email delivery is not configured/);

  const config: SmtpConfiguration = {
    host: 'smtp.gmail.com', port: 587, user: 'sender@company.com', password: 'test-secret', fromName: 'AutomatiQA'
  };
  let transportOptions: any;
  let messageOptions: any;
  const sender = createAutomatiqaEmailSender(config, ((options: any) => {
    transportOptions = options;
    return { sendMail: async (message: any) => { messageOptions = message; return { messageId: 'test-message' }; } } as any;
  }) as any);
  const result = await sender({ to: 'admin@company.com', subject: 'Test', text: 'Plain fallback', html: '<p>HTML</p>' });
  assert.equal(transportOptions.host, 'smtp.gmail.com');
  assert.equal(transportOptions.port, 587);
  assert.equal(transportOptions.secure, false);
  assert.equal(transportOptions.requireTLS, true);
  assert.equal(transportOptions.auth.pass, 'test-secret');
  assert.equal(messageOptions.to, 'admin@company.com');
  assert.equal(messageOptions.text, 'Plain fallback');
  assert.equal(messageOptions.html, '<p>HTML</p>');
  assert.deepEqual(result, { delivered: true, messageId: 'test-message' });
});
