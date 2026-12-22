// Builds a downloadable PDF tax invoice / receipt for a paid credit order.
import type { Invoice } from '../services/creditPaymentsServer';
import { INDIAN_STATES, PAYMENT_METHOD_LABELS, PaymentMethod } from './paymentPricing';

// The PDF's built-in font has no ₹ sign, so amounts use the currency code.
const amount = (minor: number, currency: string) =>
  `${currency} ${((minor || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const stateName = (code?: string) => INDIAN_STATES.find(s => s.code === code)?.name || code || '';

export const invoiceLines = (invoice: Invoice) => {
  const lines: [string, string][] = [[`${invoice.packageName} (${invoice.credits.toLocaleString('en-IN')} credits)`, amount(invoice.baseAmount, invoice.currency)]];
  if (invoice.cgst) lines.push([`CGST @ ${invoice.taxRatePercent / 2}%`, amount(invoice.cgst, invoice.currency)]);
  if (invoice.sgst) lines.push([`SGST @ ${invoice.taxRatePercent / 2}%`, amount(invoice.sgst, invoice.currency)]);
  if (invoice.igst) lines.push([`IGST @ ${invoice.taxRatePercent}%`, amount(invoice.igst, invoice.currency)]);
  lines.push(['Total', amount(invoice.totalAmount, invoice.currency)]);
  return lines;
};

export const downloadInvoicePdf = async (invoice: Invoice) => {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
  const left = 48;
  let y = 56;
  const text = (value: string, x: number, size = 10, bold = false) => {
    pdf.setFont('helvetica', bold ? 'bold' : 'normal');
    pdf.setFontSize(size);
    pdf.text(value, x, y);
  };
  const block = (label: string, values: string[], x: number) => {
    const startY = y;
    text(label, x, 9, true);
    values.filter(Boolean).forEach(value => {
      y += 14;
      pdf.splitTextToSize(value, 240).forEach((part: string, i: number) => { if (i) y += 12; text(part, x, 9); });
    });
    const end = y;
    y = startY;
    return end;
  };

  text(invoice.taxRatePercent > 0 ? 'TAX INVOICE' : 'INVOICE / RECEIPT', left, 18, true);
  y += 24;
  text(`Invoice number: ${invoice.number}`, left, 10, true);
  text(`Date: ${new Date(invoice.issuedAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })}`, 360, 10);
  y += 30;

  const companyEnd = block('From', [invoice.company.name, invoice.company.address,
    invoice.company.gstin ? `GSTIN: ${invoice.company.gstin}` : '', `State: ${stateName(invoice.company.stateCode)} (${invoice.company.stateCode})`], left);
  const customerEnd = block('Bill to', [invoice.customer.name, invoice.customer.companyName || '', invoice.customer.address,
    invoice.customer.gstin ? `GSTIN: ${invoice.customer.gstin}` : '', invoice.customer.email,
    invoice.customer.stateCode ? `Place of supply: ${stateName(invoice.customer.stateCode)} (${invoice.customer.stateCode})` : `Country: ${invoice.customer.country}`], 320);
  y = Math.max(companyEnd, customerEnd) + 36;

  pdf.setDrawColor(200);
  pdf.line(left, y - 14, 547, y - 14);
  text('Description', left, 10, true);
  text('Amount', 460, 10, true);
  y += 8;
  pdf.line(left, y, 547, y);
  invoiceLines(invoice).forEach(([label, value], i, all) => {
    y += 20;
    const isTotal = i === all.length - 1;
    if (isTotal) { pdf.line(left, y - 13, 547, y - 13); }
    text(label, left, 10, isTotal);
    text(value, 460, 10, isTotal);
  });
  y += 36;
  text(`Payment method: ${PAYMENT_METHOD_LABELS[invoice.paymentMethod as PaymentMethod] || invoice.paymentMethod}`, left, 9);
  y += 14;
  text(`Payment ID: ${invoice.paymentId}`, left, 9);
  y += 14;
  text(`Order: ${invoice.orderId}`, left, 9);
  y += 30;
  text('This is a computer-generated invoice.', left, 8);
  pdf.save(`${invoice.number.replace(/[^A-Za-z0-9-]+/g, '_')}.pdf`);
};
