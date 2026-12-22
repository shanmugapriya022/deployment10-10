// Emails for credit purchases: the customer's receipt and admin alerts.
import type { PaymentOrder } from './creditPaymentsServer';
import { formatMoney, PAYMENT_METHOD_LABELS } from '../utils/paymentPricing';

const escapeHtml = (value: unknown): string => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const istDate = (timestamp?: number) => (timestamp
  ? new Date(timestamp).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  : '');

export const creditPurchaseReceiptEmail = (order: PaymentOrder) => {
  const invoice = order.invoice;
  const money = (value: number) => formatMoney(value, order.currency);
  const rows: [string, string][] = [
    ['Invoice number', invoice?.number || ''],
    ['Project', order.projectName],
    ['Package', `${order.packageName} (${order.credits.toLocaleString('en-IN')} credits)`],
    ['Amount', money(order.baseAmount)],
    ...(order.taxAmount > 0 ? [[`GST (${order.taxRatePercent}%)`, money(order.taxAmount)] as [string, string]] : []),
    ['Total paid', money(order.totalAmount)],
    ['Payment method', PAYMENT_METHOD_LABELS[order.paymentMethod] || order.paymentMethod],
    ['Payment ID', order.paymentId || ''],
    ['Credits valid until', istDate(order.creditExpiresAt)]
  ];
  const subject = `AutomatiQA receipt ${invoice?.number || ''}: ${order.credits.toLocaleString('en-IN')} credits added`;
  const text = [
    `Hello ${order.billing?.name || order.userName},`,
    '',
    `Thank you for your payment. ${order.credits.toLocaleString('en-IN')} credits have been added to project "${order.projectName}".`,
    '',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    '',
    'You can download the invoice from Credits Consumption > Payment history in AutomatiQA.'
  ].join('\n');
  const html = `<div style="font-family:Arial,sans-serif;color:#0f172a;max-width:560px">
<p>Hello ${escapeHtml(order.billing?.name || order.userName)},</p>
<p>Thank you for your payment. <strong>${escapeHtml(order.credits.toLocaleString('en-IN'))} credits</strong> have been added to project <strong>${escapeHtml(order.projectName)}</strong>.</p>
<table style="border-collapse:collapse;width:100%;font-size:14px">${rows.map(([label, value]) =>
    `<tr><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;color:#475569">${escapeHtml(label)}</td><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-weight:bold">${escapeHtml(value)}</td></tr>`).join('')}</table>
<p style="font-size:13px;color:#475569">You can download the invoice from Credits Consumption &gt; Payment history in AutomatiQA.</p>
</div>`;
  return { subject, text, html };
};

export const creditPurchaseAdminAlertEmail = (title: string, order: PaymentOrder, detail: string) => {
  const subject = `[AutomatiQA payments] ${title}: ${order.orderId}`;
  const lines = [
    detail,
    '',
    `Order: ${order.orderId}`,
    `Razorpay order: ${order.gatewayOrderId || ''}`,
    `Customer: ${order.userName} (${order.userEmail})`,
    `Project: ${order.projectName}`,
    `Package: ${order.packageName}`,
    `Order amount: ${formatMoney(order.totalAmount, order.currency)}`,
    '',
    'See Payments in AutomatiQA (Super Admin) for details.'
  ];
  return {
    subject,
    text: lines.join('\n'),
    html: `<div style="font-family:Arial,sans-serif">${lines.map(line => `<p style="margin:4px 0">${escapeHtml(line)}</p>`).join('')}</div>`
  };
};
