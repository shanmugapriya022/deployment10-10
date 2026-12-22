// Browser side of credit purchases: API calls and the purchased-credits
// balance cache. Prices and amounts always come from the server.
import { safeFetchJson } from './apiUtils';
import type { BillingProfile, OrderAmounts, PaymentCurrency, PaymentMethod } from '../utils/paymentPricing';
import type { PurchasedCreditsSummary } from '../utils/creditLots';

export interface QuotePackage {
  id: string;
  name: string;
  credits: number;
  amounts: OrderAmounts | null;
  approxUsdTotal: number | null;
}

export interface PaymentQuote {
  configured: boolean;
  billing: BillingProfile | null;
  currency: PaymentCurrency | null;
  rate: { inrPerUsd: number; updatedAt: number; source: 'live' | 'cached' | 'fallback' };
  gst: { ratePercent: number; inclusive: boolean; appliesToUsd: boolean };
  creditValidityDays: number;
  packages: QuotePackage[];
}

export interface ClientOrder {
  orderId: string;
  projectId: string;
  projectName: string;
  packageId: string;
  packageName: string;
  credits: number;
  currency: PaymentCurrency;
  baseAmount: number;
  taxAmount: number;
  totalAmount: number;
  taxRatePercent: number;
  paymentMethod: PaymentMethod;
  status: 'CREATED' | 'PAID' | 'FAILED' | 'EXPIRED' | 'FLAGGED';
  gatewayOrderId: string | null;
  createdAt: number;
  expiresAt: number;
  paidAt?: number;
  creditExpiresAt?: number;
  lastError?: string;
  invoiceNumber?: string;
  keyId: string;
}

const unwrap = <T>(result: { ok: boolean; data: any; error?: string }, key?: string): T => {
  if (!result.ok) {
    const error: any = new Error(result.error || 'Request failed.');
    error.code = result.data?.code;
    throw error;
  }
  return (key ? result.data?.[key] : result.data) as T;
};

export const getPaymentQuote = async (): Promise<PaymentQuote> => unwrap(await safeFetchJson('/api/payments/quote'));

export const saveBillingProfile = async (billing: BillingProfile): Promise<BillingProfile> =>
  unwrap(await safeFetchJson('/api/payments/billing-profile', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ billing })
  }), 'billing');

/** The amount is never sent: the server prices the order. */
export const createPaymentOrder = async (input: { projectId: string; packageId: string; paymentMethod: PaymentMethod; idempotencyKey: string }): Promise<ClientOrder> =>
  unwrap(await safeFetchJson('/api/payments/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': input.idempotencyKey },
    body: JSON.stringify({ projectId: input.projectId, packageId: input.packageId, paymentMethod: input.paymentMethod })
  }), 'order');

export const getOrderStatus = async (orderId: string): Promise<ClientOrder> =>
  unwrap(await safeFetchJson(`/api/payments/orders/${encodeURIComponent(orderId)}/status`), 'order');

export const verifyCheckout = async (orderId: string, response: { razorpay_payment_id: string; razorpay_signature: string }): Promise<ClientOrder> =>
  unwrap(await safeFetchJson(`/api/payments/orders/${encodeURIComponent(orderId)}/verify`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ razorpay_payment_id: response.razorpay_payment_id, razorpay_signature: response.razorpay_signature })
  }), 'order');

export const listMyOrders = async (): Promise<ClientOrder[]> => unwrap(await safeFetchJson('/api/payments/orders'), 'orders');

export const getInvoice = async (orderId: string) =>
  unwrap<any>(await safeFetchJson(`/api/payments/orders/${encodeURIComponent(orderId)}/invoice`), 'invoice');

// ---- Purchased credits balance ----
const purchased = new Map<string, PurchasedCreditsSummary>();

export const getCachedPurchasedCredits = (...projectIds: (string | undefined)[]): PurchasedCreditsSummary | null => {
  for (const id of projectIds) {
    const hit = id ? purchased.get(id) : undefined;
    if (hit) return hit;
  }
  return null;
};

export const setCachedPurchasedCredits = (projectIds: (string | undefined)[], summary: PurchasedCreditsSummary | null | undefined) => {
  if (!summary || typeof summary.available !== 'number') return;
  const ids = projectIds.filter((id): id is string => Boolean(id));
  const changed = ids.some(id => JSON.stringify(purchased.get(id)) !== JSON.stringify(summary));
  ids.forEach(id => purchased.set(id, summary));
  // Only on a real change: some listeners re-check credits, which would loop.
  if (changed && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('purchased-credits-updated', { detail: { projectIds: ids, summary } }));
    window.dispatchEvent(new CustomEvent('project-plan-updated', { detail: { projectId: ids[0], purchasedCreditsOnly: true } }));
  }
};

export const refreshPurchasedCredits = async (projectId: string): Promise<PurchasedCreditsSummary | null> => {
  if (!projectId) return null;
  const result = await safeFetchJson<any>(`/api/payments/projects/${encodeURIComponent(projectId)}/credits`);
  if (!result.ok || !result.data?.purchased) return null;
  setCachedPurchasedCredits([projectId, result.data.projectId], result.data.purchased);
  return result.data.purchased;
};

// ---- Razorpay Checkout ----
let checkoutScript: Promise<void> | null = null;
export const loadRazorpayCheckout = (): Promise<void> => {
  if ((window as any).Razorpay) return Promise.resolve();
  checkoutScript = checkoutScript || new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => { checkoutScript = null; reject(new Error('The payment window could not be loaded. Check your connection and try again.')); };
    document.body.appendChild(script);
  });
  return checkoutScript;
};

/** Checkout payment blocks for the method the user chose. */
export const checkoutDisplayConfig = (method: PaymentMethod) => {
  const instruments: Record<PaymentMethod, any[]> = {
    google_pay: [{ method: 'upi', flows: ['intent', 'qr'], apps: ['google_pay'] }],
    phonepe: [{ method: 'upi', flows: ['intent', 'qr'], apps: ['phonepe'] }],
    upi_qr: [{ method: 'upi', flows: ['qr'] }],
    card: [{ method: 'card' }],
    paypal: [{ method: 'wallet', wallets: ['paypal'] }]
  };
  return {
    display: {
      blocks: { chosen: { name: 'Pay with', instruments: instruments[method] } },
      sequence: ['block.chosen'],
      preferences: { show_default_blocks: false }
    }
  };
};

const ORDER_KEY = (projectId: string) => `automatiqa_pending_payment_${projectId}`;
export const rememberPendingOrder = (projectId: string, orderId: string | null) => {
  try {
    if (orderId) localStorage.setItem(ORDER_KEY(projectId), orderId);
    else localStorage.removeItem(ORDER_KEY(projectId));
  } catch {}
};
export const pendingOrderFor = (projectId: string): string | null => {
  try { return localStorage.getItem(ORDER_KEY(projectId)); } catch { return null; }
};
