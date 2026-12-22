// Empty means any syntactically valid domain is accepted except known
// consumer email providers. Set APPROVED_COMPANY_EMAIL_DOMAINS server-side to
// enforce a narrower organization-specific allowlist.
export const DEFAULT_COMPANY_EMAIL_DOMAINS: string[] = [];
export const PERSONAL_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'ymail.com',
  'outlook.com', 'outlook.in', 'outlook.co.in', 'outlook.co.uk', 'hotmail.com', 'hotmail.co.in', 'hotmail.co.uk', 'live.com', 'live.co.uk', 'msn.com',
  'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com',
  'gmx.com', 'gmx.net', 'mail.com', 'yandex.com', 'yandex.ru', 'rediffmail.com',
  'rediff.com', 'mail.ru', 'inbox.com', 'fastmail.com', 'tutanota.com', 'tuta.io', 'tuta.com',
  'mailinator.com', 'yopmail.com', 'guerrillamail.com', '10minutemail.com'
]);

export const getWorkspaceEmailError = (value: string): string => {
  const email = String(value || '').trim().toLowerCase();
  const atIndex = email.lastIndexOf('@');
  if (atIndex < 1) return '';
  const domain = email.slice(atIndex + 1);
  if (domain.includes('.') && PERSONAL_EMAIL_DOMAINS.has(domain)) {
    return 'Please register using your official company email address. Personal email addresses such as Gmail, Yahoo, and Outlook are not allowed.';
  }
  return '';
};

export const isCorporateEmailAddress = (value: string, allowedDomains: string[] = DEFAULT_COMPANY_EMAIL_DOMAINS): boolean => {
  const email = String(value || '').trim().toLowerCase();
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)) return false;
  const domain = email.slice(email.lastIndexOf('@') + 1);
  const validDomain = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain);
  const normalizedAllowlist = allowedDomains.map(item => item.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
  return validDomain && !PERSONAL_EMAIL_DOMAINS.has(domain) &&
    (normalizedAllowlist.length === 0 || normalizedAllowlist.includes(domain));
};

export const DEFAULT_USER_APPROVAL_ADMINS = [
  'sowbarnya@qaoncloud.com',
  'shanmugapriya@qaoncloud.com',
  'udaya@qaoncloud.com',
  'sushine@qaoncloud.com',
  'narayanan@qaoncloud.com',
  'nidhikumar@qaoncloud.com'
];

// Only these people are emailed when a user signs in. Every approver still
// receives the registration approval requests.
export const LOGIN_NOTIFICATION_RECIPIENTS = [
  'sowbarnya@qaoncloud.com',
  'shanmugapriya@qaoncloud.com'
];

export const isUserApprovalAdmin = (email?: string | null): boolean =>
  DEFAULT_USER_APPROVAL_ADMINS.includes(String(email || '').trim().toLowerCase());
