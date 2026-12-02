import nodemailer, { type SendMailOptions, type Transporter } from 'nodemailer';

export interface AutomatiqaEmail {
  to: string | string[];
  subject: string;
  text: string;
  html: string;
}

export interface SmtpConfiguration {
  host: string;
  port: number;
  user: string;
  password: string;
  fromName: string;
}

export interface EmailDeliveryResult {
  delivered: true;
  messageId?: string;
}

export const readSmtpConfiguration = (env: NodeJS.ProcessEnv = process.env): SmtpConfiguration => ({
  host: String(env.SMTP_HOST || 'smtp.gmail.com').trim(),
  port: Number(env.SMTP_PORT || 587),
  user: String(env.SMTP_USER || '').trim(),
  password: String(env.SMTP_PASS || ''),
  fromName: String(env.AUTOMATIQ_EMAIL_FROM_NAME || 'AutomatiQA').replace(/[\r\n<>]/g, '').trim()
});

export const isAutomatiqaEmailDeliveryConfigured = (config = readSmtpConfiguration()): boolean =>
  Boolean(config.host && [465, 587].includes(config.port) && config.user && config.password && config.fromName);

export function createAutomatiqaEmailSender(
  config: SmtpConfiguration,
  transportFactory: typeof nodemailer.createTransport = nodemailer.createTransport
): (email: AutomatiqaEmail) => Promise<EmailDeliveryResult> {
  if (!isAutomatiqaEmailDeliveryConfigured(config)) {
    throw new Error('SMTP email delivery is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER, and SMTP_PASS.');
  }

  const transporter = transportFactory({
    host: config.host,
    port: config.port,
    secure: config.port === 465,
    ...(config.port === 587 ? { requireTLS: true } : {}),
    auth: { user: config.user, pass: config.password }
  });
  const from = `"${config.fromName}" <${config.user}>`;

  return async (email: AutomatiqaEmail) => {
    const options: SendMailOptions = {
      from,
      to: email.to,
      subject: email.subject,
      text: email.text,
      html: email.html
    };
    const result = await (transporter as Transporter).sendMail(options);
    return { delivered: true, messageId: result.messageId };
  };
}

export async function sendAutomatiqaEmail(email: AutomatiqaEmail): Promise<EmailDeliveryResult> {
  const sender = createAutomatiqaEmailSender(readSmtpConfiguration());
  return sender(email);
}
