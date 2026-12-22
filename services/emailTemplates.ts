export interface EmailTemplate {
  subject: string;
  html: string;
  text: string;
}

export interface RegistrationEmailDetails {
  name: string;
  email: string;
  companyName?: string;
  heardFrom?: string;
  requestedAt?: string;
}

const escapeHtml = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[character] || character));

const layout = (title: string, body: string): string => `<!doctype html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1"/><meta charset="utf-8"/></head>
<body style="margin:0;padding:24px;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#172033">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden">
    <tr><td style="padding:24px 28px;background:#07111d;color:#fff;font-size:18px;font-weight:bold">AutomatiQA</td></tr>
    <tr><td style="padding:28px;line-height:1.6"><h1 style="font-size:22px;line-height:1.3;margin:0 0 18px;color:#122033">${title}</h1>${body}</td></tr>
    <tr><td style="padding:18px 28px;border-top:1px solid #e2e8f0;color:#64748b;font-size:12px">AutomatiQA · Faster · Smarter · Reliable</td></tr>
  </table>
</body></html>`;

const button = (url: string, label: string, color = '#00a896'): string =>
  `<a href="${escapeHtml(url)}" style="display:inline-block;margin:8px 8px 8px 0;padding:12px 18px;border-radius:8px;background:${color};color:#fff;text-decoration:none;font-weight:bold">${escapeHtml(label)}</a>`;

export function registrationApprovalRequestEmail(details: RegistrationEmailDetails, approveUrl: string, rejectUrl: string): EmailTemplate {
  const date = details.requestedAt || new Date().toISOString();
  const company = details.companyName || 'Not provided';
  const heardFrom = details.heardFrom || 'Not recorded';
  return {
    subject: `AutomatiQA account approval requested: ${details.name}`,
    text: `New AutomatiQA registration request\nName: ${details.name}\nCompany email: ${details.email}\nCompany: ${company}\nHeard about AutomatiQA from: ${heardFrom}\nRegistration time: ${date}\n\nAn authorized admin must sign in before taking action.\nApprove: ${approveUrl}\nReject: ${rejectUrl}`,
    html: layout('Registration approval requested', `<p>A user submitted an AutomatiQA account request.</p><p><strong>Name:</strong> ${escapeHtml(details.name)}<br/><strong>Company email:</strong> ${escapeHtml(details.email)}<br/><strong>Company:</strong> ${escapeHtml(company)}<br/><strong>Heard about AutomatiQA from:</strong> ${escapeHtml(heardFrom)}<br/><strong>Registration time:</strong> ${escapeHtml(date)}</p><p>Sign in as an authorized admin to review and confirm a decision.</p>${button(approveUrl, 'Approve Account')}${button(rejectUrl, 'Reject Account', '#b42318')}`)
  };
}

export function accountActivationEmail(name: string, activationUrl: string): EmailTemplate {
  return {
    subject: 'Your AutomatiQA account is approved — set your password',
    text: `Hello ${name},\n\nYour AutomatiQA account was approved. Use this secure, time-limited link to set your password and activate your sign-in: ${activationUrl}\n\nIf you did not request this account, contact the AutomatiQA administrator.`,
    html: layout('Your account is approved', `<p>Hello ${escapeHtml(name)},</p><p>Your AutomatiQA account was approved. Use the secure, time-limited link below to set your password and activate your sign-in.</p>${button(activationUrl, 'Set Password & Sign In')}<p style="font-size:13px;color:#64748b">If you did not request this account, contact the AutomatiQA administrator.</p>`)
  };
}

// Sent to every approver after one of them approves a registration.
export function registrationApprovedAdminEmail(details: RegistrationEmailDetails, approvedBy: string, approvedAt: string): EmailTemplate {
  const company = details.companyName || 'Not provided';
  const heardFrom = details.heardFrom || 'Not recorded';
  return {
    subject: `AutomatiQA account approved: ${details.name}`,
    text: `An AutomatiQA account request was approved.\nName: ${details.name}\nCompany email: ${details.email}\nCompany: ${company}\nHeard about AutomatiQA from: ${heardFrom}\nApproved by: ${approvedBy}\nApproved at: ${approvedAt}\n\nNo action is needed.`,
    html: layout('Account request approved', `<p>An AutomatiQA account request was approved. No action is needed.</p><p><strong>Name:</strong> ${escapeHtml(details.name)}<br/><strong>Company email:</strong> ${escapeHtml(details.email)}<br/><strong>Company:</strong> ${escapeHtml(company)}<br/><strong>Heard about AutomatiQA from:</strong> ${escapeHtml(heardFrom)}<br/><strong>Approved by:</strong> ${escapeHtml(approvedBy)}<br/><strong>Approved at:</strong> ${escapeHtml(approvedAt)}</p>`)
  };
}

export function passwordResetEmail(name: string, resetUrl: string): EmailTemplate {
  return {
    subject: 'Reset your AutomatiQA password',
    text: `Hello ${name},\n\nWe received a request to reset your AutomatiQA password. Use this secure, time-limited link to choose a new password: ${resetUrl}\n\nIf you did not request this, you can ignore this email; your password will not change.`,
    html: layout('Reset your password', `<p>Hello ${escapeHtml(name)},</p><p>We received a request to reset your AutomatiQA password. Use the secure, time-limited link below to choose a new password.</p>${button(resetUrl, 'Reset Password')}<p style="font-size:13px;color:#64748b">If you did not request this, you can ignore this email; your password will not change.</p>`)
  };
}

export function accountRejectionEmail(name: string, reason: string): EmailTemplate {
  const reasonBlock = reason ? `\nReason: ${reason}` : '';
  return {
    subject: 'Update on your AutomatiQA account registration',
    text: `Hello ${name},\n\nYour AutomatiQA account registration was not approved.${reasonBlock}\n\nPlease contact the AutomatiQA administrator if you need more information.`,
    html: layout('Registration decision', `<p>Hello ${escapeHtml(name)},</p><p>Your AutomatiQA account registration was not approved.</p>${reason ? `<p><strong>Reason:</strong> ${escapeHtml(reason)}</p>` : ''}<p>Please contact the AutomatiQA administrator if you need more information.</p>`)
  };
}

export function adminLoginNotificationEmail(name: string, email: string, loginAt: string): EmailTemplate {
  return {
    subject: `AutomatiQA sign-in: ${email}`,
    text: `An approved AutomatiQA user signed in.\nName: ${name}\nCompany email: ${email}\nLogin time: ${loginAt}`,
    html: layout('User sign-in notification', `<p>An approved user signed in to AutomatiQA.</p><p><strong>Name:</strong> ${escapeHtml(name)}<br/><strong>Company email:</strong> ${escapeHtml(email)}<br/><strong>Login time:</strong> ${escapeHtml(loginAt)}</p>`)
  };
}
