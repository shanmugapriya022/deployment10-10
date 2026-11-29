export interface AutomatiqaEmail {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
}

export interface EmailDeliveryResult {
  delivered: boolean;
  mode: 'resend';
  providerId?: string;
}

const provider = () => String(process.env.AUTOMATIQ_EMAIL_PROVIDER || '').trim().toLowerCase();

export const isAutomatiqaEmailDeliveryConfigured = (): boolean => {
  const activeProvider = provider();
  return activeProvider === 'resend' && Boolean(
    process.env.RESEND_API_KEY?.trim() && process.env.AUTOMATIQ_EMAIL_FROM_ADDRESS?.trim()
  );
};

export async function sendAutomatiqaEmail(email: AutomatiqaEmail): Promise<EmailDeliveryResult> {
  const activeProvider = provider();
  const to = Array.isArray(email.to) ? email.to : [email.to];

  const apiKey = process.env.RESEND_API_KEY?.trim();
  const fromAddress = process.env.AUTOMATIQ_EMAIL_FROM_ADDRESS?.trim();
  if (activeProvider !== 'resend' || !apiKey || !fromAddress) {
    throw new Error('Email delivery is not configured. Set AUTOMATIQ_EMAIL_PROVIDER=resend, RESEND_API_KEY, and AUTOMATIQ_EMAIL_FROM_ADDRESS.');
  }

  const displayName = String(process.env.AUTOMATIQ_EMAIL_FROM_NAME || 'qaoncloudautomatiqa').replace(/[\r\n<>]/g, '').trim();
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: `${displayName} <${fromAddress}>`,
      to,
      subject: email.subject,
      text: email.text,
      ...(email.html ? { html: email.html } : {})
    })
  });

  const responseBody = await response.json().catch(() => ({} as any));
  if (!response.ok) {
    console.error('[AutomatiQA Email] Provider rejected a message:', response.status, responseBody?.message || responseBody?.name || 'unknown error');
    throw new Error(`Email provider request failed with status ${response.status}.`);
  }

  return { delivered: true, mode: 'resend', providerId: String(responseBody?.id || '') || undefined };
}
