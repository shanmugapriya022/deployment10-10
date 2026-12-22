// Credit package purchases: orders, payment confirmation, crediting exactly
// once, invoices and admin data. Server only. Amounts are always computed
// here from stored packages and settings, never taken from the browser.
import crypto from 'crypto';
import type { PaymentStore, StoredDoc } from './paymentStore';
import type { GatewayPayment, RazorpayClient, RazorpayConfig } from './razorpayGateway';
import { verifyCheckoutSignature, verifyWebhookSignature } from './razorpayGateway';
import type { ExchangeRate } from './exchangeRateServer';
import {
  BillingProfile, CreditPackage, DEFAULT_CREDIT_PACKAGES, DEFAULT_PAYMENT_SETTINGS, OrderAmounts, PaymentCurrency, PaymentMethod,
  PaymentSettings, billingProfileError, cleanBillingProfile, computeOrderAmounts, currencyForCountry, financialYear,
  invoiceNumber, isMethodAllowed, packageError, settingsError, splitGst
} from '../utils/paymentPricing';
import { CreditLot, lotBalance, summarizeLots } from '../utils/creditLots';

export type OrderStatus = 'CREATED' | 'PAID' | 'FAILED' | 'EXPIRED' | 'FLAGGED';

export interface PaymentOrder {
  orderId: string;
  userEmail: string;
  userName: string;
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
  exchangeRate?: number;
  paymentMethod: PaymentMethod;
  status: OrderStatus;
  gatewayOrderId: string | null;
  idempotencyKey: string | null;
  billing: BillingProfile;
  createdAt: number;
  expiresAt: number;
  updatedAt: number;
  paymentId?: string;
  paidAt?: number;
  paidAfterExpiry?: boolean;
  gatewayMethod?: string;
  creditExpiresAt?: number;
  lastError?: string;
  flagReason?: string;
  refundNeeded?: boolean;
  extraPaymentIds?: string[];
  refundResolvedAt?: number;
  refundResolvedBy?: string;
  refundNote?: string;
  invoice?: Invoice;
}

export interface Invoice {
  number: string;
  issuedAt: number;
  company: { name: string; address: string; gstin: string; stateCode: string };
  customer: { name: string; companyName?: string; email: string; address: string; gstin?: string; country: string; stateCode?: string };
  packageName: string;
  credits: number;
  currency: PaymentCurrency;
  baseAmount: number;
  taxRatePercent: number;
  cgst: number;
  sgst: number;
  igst: number;
  taxAmount: number;
  totalAmount: number;
  paymentMethod: string;
  paymentId: string;
  orderId: string;
}

export class PaymentError extends Error {
  constructor(public status: number, message: string, public code = 'PAYMENT_ERROR') { super(message); }
}

const ORDERS = 'payment_orders';
const ORDER_EVENTS = 'payment_order_events';
const PAYMENT_EVENTS = 'payment_events';
const LOTS = 'credit_lots';
const LEDGER = 'credit_ledger';
const PACKAGES = 'credit_packages';
const SETTINGS = 'payment_settings';
const DAY = 24 * 60 * 60 * 1000;
const OPEN: OrderStatus[] = ['CREATED', 'FAILED'];

export interface PaymentServiceDeps {
  store: PaymentStore;
  gateway: RazorpayClient | null;
  config: RazorpayConfig;
  getRate: (fallback: number) => Promise<ExchangeRate>;
  now?: () => number;
  /** Called after credits are added, e.g. to refresh cached balances. */
  onCredited?: (order: PaymentOrder) => void;
  sendReceipt?: (order: PaymentOrder) => Promise<void>;
  alertAdmins?: (subject: string, order: PaymentOrder, detail: string) => Promise<void>;
  log?: (message: string, detail?: unknown) => void;
}

export const createCreditPaymentService = (deps: PaymentServiceDeps) => {
  const { store } = deps;
  const now = deps.now || Date.now;
  const log = deps.log || ((message: string, detail?: unknown) => console.log(`[Payments] ${message}`, detail ?? ''));

  const audit = (orderId: string, from: string | null, to: string, by: string, reason?: string) =>
    store.set(ORDER_EVENTS, store.newId(), { orderId, from, to, by, reason: reason || '', at: now() }).catch(() => {});

  const getSettings = async (): Promise<PaymentSettings> => ({ ...DEFAULT_PAYMENT_SETTINGS, ...((await store.get(SETTINGS, 'config')) || {}) });

  const listPackages = async (includeInactive = false): Promise<CreditPackage[]> => {
    let docs = await store.query(PACKAGES, []);
    if (docs.length === 0) {
      await Promise.all(DEFAULT_CREDIT_PACKAGES.map(pkg => store.create(PACKAGES, pkg.id, { ...pkg, createdAt: now() })));
      docs = await store.query(PACKAGES, []);
    }
    return docs.map(d => d.data as CreditPackage)
      .filter(pkg => includeInactive || pkg.active)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.credits - b.credits);
  };

  const getBillingProfile = async (email: string): Promise<BillingProfile | null> => {
    const profile = (await store.get('users', email))?.billingProfile;
    return profile && !billingProfileError(profile) ? profile : null;
  };

  const saveBillingProfile = async (email: string, input: Partial<BillingProfile>): Promise<BillingProfile> => {
    const profile = cleanBillingProfile(input || {});
    const error = billingProfileError(profile);
    if (error) throw new PaymentError(400, error, 'INVALID_BILLING');
    await store.set('users', email, { billingProfile: profile, billingProfileUpdatedAt: now() }, true);
    return profile;
  };

  /** Prices for a customer, all computed on the server. */
  const quote = async (email: string) => {
    const [settings, packages, billing] = await Promise.all([getSettings(), listPackages(), getBillingProfile(email)]);
    const rate = await deps.getRate(settings.fallbackInrPerUsd);
    const currency = billing ? currencyForCountry(billing.country) : null;
    return {
      billing,
      currency,
      rate: { inrPerUsd: rate.inrPerUsd, updatedAt: rate.updatedAt, source: rate.source },
      gst: { ratePercent: settings.gstRatePercent, inclusive: settings.gstInclusive, appliesToUsd: settings.applyGstToUsd },
      creditValidityDays: settings.creditValidityDays,
      packages: packages.map(pkg => ({
        id: pkg.id,
        name: pkg.name,
        credits: pkg.credits,
        amounts: currency ? computeOrderAmounts(pkg, currency, settings, rate.inrPerUsd) : null,
        // Reference only: the INR total shown in USD at today's rate.
        approxUsdTotal: currency === 'INR'
          ? Math.round(computeOrderAmounts(pkg, 'INR', settings).totalAmount / rate.inrPerUsd)
          : null
      }))
    };
  };

  const publicOrder = (order: PaymentOrder) => ({
    orderId: order.orderId,
    projectId: order.projectId,
    projectName: order.projectName,
    packageId: order.packageId,
    packageName: order.packageName,
    credits: order.credits,
    currency: order.currency,
    baseAmount: order.baseAmount,
    taxAmount: order.taxAmount,
    totalAmount: order.totalAmount,
    taxRatePercent: order.taxRatePercent,
    paymentMethod: order.paymentMethod,
    status: order.status,
    gatewayOrderId: order.gatewayOrderId,
    createdAt: order.createdAt,
    expiresAt: order.expiresAt,
    paidAt: order.paidAt,
    creditExpiresAt: order.creditExpiresAt,
    lastError: order.lastError,
    invoiceNumber: order.invoice?.number,
    keyId: deps.config.keyId
  });

  const loadOrder = async (orderId: string): Promise<PaymentOrder | null> =>
    /^ord_[a-z0-9]{8,40}$/.test(orderId) ? (await store.get(ORDERS, orderId)) as PaymentOrder | null : null;

  const findOrderByGatewayId = async (gatewayOrderId: string): Promise<PaymentOrder | null> => {
    if (!gatewayOrderId) return null;
    const docs = await store.query(ORDERS, [['gatewayOrderId', gatewayOrderId]], 1);
    return (docs[0]?.data as PaymentOrder) || null;
  };

  const setStatus = async (order: PaymentOrder, status: OrderStatus, by: string, extra: Partial<PaymentOrder> = {}, reason?: string) => {
    const changed = await store.runTransaction(async tx => {
      const current = (await tx.get(ORDERS, order.orderId)) as PaymentOrder | null;
      if (!current || current.status === 'PAID' || current.status === status) return false;
      tx.set(ORDERS, order.orderId, { ...extra, status, updatedAt: now() }, true);
      return current.status;
    });
    if (changed) await audit(order.orderId, changed as string, status, by, reason);
    return Boolean(changed);
  };

  const createOrder = async (input: {
    email: string; userName: string; projectId: string; projectName: string;
    packageId: unknown; paymentMethod: unknown; idempotencyKey?: string | null;
  }) => {
    if (!deps.gateway) throw new PaymentError(503, 'Payments are not configured yet.', 'NOT_CONFIGURED');
    const billing = await getBillingProfile(input.email);
    if (!billing) throw new PaymentError(400, 'Add your billing details first.', 'BILLING_REQUIRED');
    const currency = currencyForCountry(billing.country);
    if (!isMethodAllowed(currency, input.paymentMethod)) {
      throw new PaymentError(400, currency === 'INR' ? 'Choose Google Pay, PhonePe or QR code.' : 'Choose card or PayPal.', 'INVALID_METHOD');
    }
    const method = input.paymentMethod as PaymentMethod;
    const pkg = (await listPackages()).find(p => p.id === input.packageId);
    if (!pkg) throw new PaymentError(400, 'This package is not available.', 'INVALID_PACKAGE');

    // Reuse an unpaid, unexpired order for the same project, package and currency.
    const open = (await store.query(ORDERS, [['userEmail', input.email], ['status', 'CREATED']]))
      .map(d => d.data as PaymentOrder)
      .filter(o => o.projectId === input.projectId && o.packageId === pkg.id && o.currency === currency && o.gatewayOrderId && o.expiresAt - now() > 60000)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (open) {
      if (open.paymentMethod !== method) await store.set(ORDERS, open.orderId, { paymentMethod: method, updatedAt: now() }, true);
      return publicOrder({ ...open, paymentMethod: method });
    }

    const key = typeof input.idempotencyKey === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(input.idempotencyKey) ? input.idempotencyKey : null;
    const orderId = `ord_${key
      ? crypto.createHash('sha256').update(`${input.email}|${key}`).digest('hex').slice(0, 24)
      : crypto.randomBytes(12).toString('hex')}`;

    const settings = await getSettings();
    const rate = currency === 'USD' && settings.usdPricing === 'live' ? await deps.getRate(settings.fallbackInrPerUsd) : null;
    const amounts: OrderAmounts = computeOrderAmounts(pkg, currency, settings, rate?.inrPerUsd);
    const created = now();
    const order: PaymentOrder = {
      orderId,
      userEmail: input.email,
      userName: input.userName,
      projectId: input.projectId,
      projectName: input.projectName,
      packageId: pkg.id,
      packageName: pkg.name,
      credits: pkg.credits,
      currency,
      baseAmount: amounts.baseAmount,
      taxAmount: amounts.taxAmount,
      totalAmount: amounts.totalAmount,
      taxRatePercent: amounts.taxRatePercent,
      ...(amounts.exchangeRate ? { exchangeRate: amounts.exchangeRate } : {}),
      paymentMethod: method,
      status: 'CREATED',
      gatewayOrderId: null,
      idempotencyKey: key,
      billing,
      createdAt: created,
      expiresAt: created + settings.orderExpiryMinutes * 60000,
      updatedAt: created
    };

    if (!(await store.create(ORDERS, orderId, order))) {
      // Same Idempotency-Key: a double click. Return the first order once ready.
      for (let i = 0; i < 25; i++) {
        const existing = await loadOrder(orderId);
        if (existing && existing.userEmail !== input.email) throw new PaymentError(409, 'Order conflict.', 'CONFLICT');
        if (existing?.gatewayOrderId || (existing && existing.status !== 'CREATED')) return publicOrder(existing);
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      throw new PaymentError(409, 'The order is still being created. Please try again.', 'IN_PROGRESS');
    }
    await audit(orderId, null, 'CREATED', input.email, `${pkg.name}, ${currency} ${amounts.totalAmount}`);

    try {
      const gatewayOrder = await deps.gateway.createOrder({
        amount: order.totalAmount,
        currency,
        receipt: orderId,
        notes: { orderId, projectId: input.projectId, packageId: pkg.id, credits: String(pkg.credits) }
      });
      if (gatewayOrder.amount !== order.totalAmount || gatewayOrder.currency !== currency) {
        throw new Error('Gateway order amount does not match.');
      }
      order.gatewayOrderId = gatewayOrder.id;
      await store.set(ORDERS, orderId, { gatewayOrderId: gatewayOrder.id, updatedAt: now() }, true);
    } catch (error: any) {
      await setStatus(order, 'FAILED', 'system', { lastError: 'The payment could not be started.' }, error?.message);
      log('Gateway order failed', error?.message);
      throw new PaymentError(502, 'The payment could not be started. No amount was charged. Please try again.', 'GATEWAY_ERROR');
    }
    return publicOrder(order);
  };

  const buildInvoice = (order: PaymentOrder, paymentId: string, settings: PaymentSettings, sequence: number, issuedAt: number): Invoice => {
    const isIndian = order.currency === 'INR' || order.billing.country === 'IN';
    const stateCode = isIndian ? order.billing.state : undefined;
    const split = splitGst(order.taxAmount, stateCode, settings.companyStateCode);
    return {
      number: invoiceNumber(settings.invoicePrefix, issuedAt, sequence),
      issuedAt,
      company: { name: settings.companyName, address: settings.companyAddress, gstin: settings.companyGstin, stateCode: settings.companyStateCode },
      customer: {
        name: order.billing.name,
        ...(order.billing.companyName ? { companyName: order.billing.companyName } : {}),
        email: order.userEmail,
        address: [order.billing.addressLine, order.billing.city, order.billing.state, order.billing.postalCode].filter(Boolean).join(', '),
        ...(order.billing.gstin ? { gstin: order.billing.gstin } : {}),
        country: order.billing.country,
        ...(stateCode ? { stateCode } : {})
      },
      packageName: order.packageName,
      credits: order.credits,
      currency: order.currency,
      baseAmount: order.baseAmount,
      taxRatePercent: order.taxRatePercent,
      ...split,
      taxAmount: order.taxAmount,
      totalAmount: order.totalAmount,
      paymentMethod: order.paymentMethod,
      paymentId,
      orderId: order.orderId
    };
  };

  /**
   * Adds credits for a captured payment, exactly once. Safe to call from the
   * webhook, the checkout callback, status polling and reconciliation at the
   * same time: one transaction marks the order PAID and records the payment ID;
   * every other call sees that and changes nothing.
   */
  const confirmPayment = async (payment: GatewayPayment, source: string) => {
    if (!payment || payment.status !== 'captured') return { outcome: 'not_captured' as const };
    const located = await findOrderByGatewayId(payment.order_id);
    if (!located) {
      log('Captured payment for an unknown order', { paymentId: payment.id, gatewayOrderId: payment.order_id });
      await store.create(PAYMENT_EVENTS, `pay_${payment.id}`, { kind: 'unknown_order', paymentId: payment.id, gatewayOrderId: payment.order_id, at: now() });
      return { outcome: 'unknown_order' as const };
    }
    const settings = await getSettings();
    const at = now();
    const fy = financialYear(at);

    const result = await store.runTransaction(async tx => {
      const order = (await tx.get(ORDERS, located.orderId)) as PaymentOrder;
      const processed = await tx.get(PAYMENT_EVENTS, `pay_${payment.id}`);
      if (processed) return { outcome: 'duplicate' as const, order };

      const paymentEvent = { orderId: order.orderId, paymentId: payment.id, amount: payment.amount, currency: payment.currency, source, at };
      if (order.status === 'PAID') {
        // A second payment for an order that is already paid: no credits, refund it.
        tx.create(PAYMENT_EVENTS, `pay_${payment.id}`, { ...paymentEvent, kind: 'extra_payment', refundNeeded: true });
        tx.set(ORDERS, order.orderId, { refundNeeded: true, extraPaymentIds: [...(order.extraPaymentIds || []), payment.id], updatedAt: at }, true);
        return { outcome: 'extra_payment' as const, order };
      }
      const mismatch = payment.order_id !== order.gatewayOrderId ? 'order reference'
        : payment.amount !== order.totalAmount ? 'amount'
        : payment.currency !== order.currency ? 'currency' : null;
      if (mismatch) {
        tx.create(PAYMENT_EVENTS, `pay_${payment.id}`, { ...paymentEvent, kind: 'mismatch', mismatch });
        tx.set(ORDERS, order.orderId, { status: 'FLAGGED', flagReason: `Paid ${mismatch} does not match the order.`, paymentId: payment.id, updatedAt: at }, true);
        return { outcome: 'flagged' as const, order, previous: order.status };
      }

      const lots = (await tx.query(LOTS, [['projectId', order.projectId]])).map((d: StoredDoc) => d.data as CreditLot);
      const counterId = `invoice_counter_${fy}`;
      const counter = await tx.get(SETTINGS, counterId);
      const sequence = Number(counter?.next) || 1;
      const balanceBefore = lotBalance(lots, at);
      const expiresAt = at + settings.creditValidityDays * DAY;
      const invoice = buildInvoice(order, payment.id, settings, sequence, at);

      tx.set(SETTINGS, counterId, { next: sequence + 1, updatedAt: at }, true);
      tx.create(PAYMENT_EVENTS, `pay_${payment.id}`, { ...paymentEvent, kind: 'credited' });
      tx.create(LOTS, order.orderId, {
        id: order.orderId, projectId: order.projectId, orderId: order.orderId,
        credits: order.credits, remaining: order.credits, purchasedAt: at, expiresAt
      } satisfies CreditLot);
      tx.create(LEDGER, `buy_${order.orderId}`, {
        orderId: order.orderId, projectId: order.projectId, userEmail: order.userEmail, creditsAdded: order.credits,
        balanceBefore, balanceAfter: balanceBefore + order.credits, expiresAt, at
      });
      tx.set(ORDERS, order.orderId, {
        status: 'PAID', paymentId: payment.id, paidAt: at, paidAfterExpiry: at > order.expiresAt,
        gatewayMethod: [payment.method, payment.wallet].filter(Boolean).join(':'), creditExpiresAt: expiresAt,
        invoice, lastError: null, updatedAt: at
      }, true);
      return { outcome: 'credited' as const, order: { ...order, status: 'PAID' as OrderStatus, paymentId: payment.id, paidAt: at, creditExpiresAt: expiresAt, invoice }, previous: order.status };
    });

    if (result.outcome === 'credited') {
      await audit(result.order.orderId, result.previous, 'PAID', source, `payment ${payment.id}`);
      log('Credits added', { orderId: result.order.orderId, credits: result.order.credits, source });
      try { deps.onCredited?.(result.order); } catch {}
      deps.sendReceipt?.(result.order).catch(error => log('Receipt email failed', error?.message));
    } else if (result.outcome === 'flagged') {
      await audit(result.order.orderId, result.previous, 'FLAGGED', source, `payment ${payment.id} mismatch`);
      deps.alertAdmins?.('Payment flagged', result.order, `Payment ${payment.id} does not match the order. No credits were added.`).catch(() => {});
    } else if (result.outcome === 'extra_payment') {
      await audit(result.order.orderId, 'PAID', 'PAID', source, `extra payment ${payment.id}: refund needed`);
      deps.alertAdmins?.('Refund needed: second payment', result.order, `Payment ${payment.id} was made for an order that is already paid. No credits were added. Refund it from the Razorpay dashboard.`).catch(() => {});
    }
    return { outcome: result.outcome, orderId: result.order.orderId };
  };

  const capturedPayment = async (payment: GatewayPayment, order: PaymentOrder): Promise<GatewayPayment> => {
    if (payment.status !== 'authorized' || !deps.gateway) return payment;
    if (payment.amount !== order.totalAmount || payment.currency !== order.currency) return payment;
    try {
      return await deps.gateway.capturePayment(payment.id, order.totalAmount, order.currency);
    } catch (error: any) {
      log('Capture failed', { paymentId: payment.id, error: error?.message });
      return payment;
    }
  };

  /** Asks Razorpay about an unpaid order and applies what it reports. */
  const syncOrderWithGateway = async (order: PaymentOrder, source: string): Promise<void> => {
    if (!deps.gateway || !order.gatewayOrderId || order.status === 'PAID') return;
    let payments: GatewayPayment[] = [];
    try {
      payments = await deps.gateway.fetchOrderPayments(order.gatewayOrderId);
    } catch (error: any) {
      log('Gateway status check failed', { orderId: order.orderId, error: error?.message });
      return;
    }
    for (const payment of payments) {
      const settled = await capturedPayment(payment, order);
      if (settled.status === 'captured') await confirmPayment(settled, source);
    }
    const fresh = await loadOrder(order.orderId);
    if (!fresh || fresh.status === 'PAID' || fresh.status === 'FLAGGED') return;
    const pending = payments.some(p => p.status === 'created' || p.status === 'authorized');
    const failed = [...payments].sort((a, b) => (b.created_at || 0) - (a.created_at || 0)).find(p => p.status === 'failed');
    if (fresh.status === 'CREATED' && failed && !pending) {
      await setStatus(fresh, 'FAILED', source, { lastError: failed.error_description || 'Payment failed. No amount was charged.' }, failed.error_code || undefined);
    } else if (now() > fresh.expiresAt && !pending && OPEN.includes(fresh.status)) {
      await setStatus(fresh, 'EXPIRED', source);
    }
  };

  const getOrderStatus = async (orderId: string, email: string, isAdmin: boolean) => {
    let order = await loadOrder(orderId);
    if (!order || (order.userEmail !== email && !isAdmin)) throw new PaymentError(404, 'Order not found.', 'NOT_FOUND');
    if (order.status !== 'PAID') {
      await syncOrderWithGateway(order, 'status_check');
      order = (await loadOrder(orderId))!;
    }
    return publicOrder(order);
  };

  /** Called by the browser after Razorpay Checkout reports success. Verified on the server. */
  const verifyCheckout = async (orderId: string, email: string, paymentId: unknown, signature: unknown) => {
    const order = await loadOrder(orderId);
    if (!order || order.userEmail !== email) throw new PaymentError(404, 'Order not found.', 'NOT_FOUND');
    if (typeof paymentId !== 'string' || typeof signature !== 'string' || !/^pay_[A-Za-z0-9]{6,40}$/.test(paymentId) ||
      !order.gatewayOrderId || !verifyCheckoutSignature(deps.config, order.gatewayOrderId, paymentId, signature)) {
      await audit(orderId, order.status, order.status, email, 'invalid checkout signature');
      throw new PaymentError(400, 'The payment could not be verified.', 'INVALID_SIGNATURE');
    }
    if (deps.gateway) {
      try {
        const payment = await capturedPayment(await deps.gateway.fetchPayment(paymentId), order);
        await confirmPayment(payment, 'checkout');
      } catch (error: any) {
        log('Checkout verification fetch failed', error?.message);
      }
    }
    return publicOrder((await loadOrder(orderId))!);
  };

  /** Razorpay webhook. Returns the HTTP status to reply with. */
  const handleWebhook = async (rawBody: Buffer | undefined, signature: string | undefined, eventId: string | undefined, body: any): Promise<number> => {
    if (!verifyWebhookSignature(deps.config, rawBody, signature)) {
      log('Rejected webhook with an invalid signature');
      return 401;
    }
    const key = String(eventId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80) ||
      crypto.createHash('sha256').update(rawBody as Buffer).digest('hex').slice(0, 40);
    // A repeated event is skipped, unless processing it failed before. Everything
    // below is also idempotent on its own, so this only saves work.
    if (!(await store.create(PAYMENT_EVENTS, `evt_${key}`, { kind: 'webhook', event: body?.event, at: now() }))) {
      if ((await store.get(PAYMENT_EVENTS, `evt_${key}`))?.kind !== 'webhook_failed') return 200;
      await store.set(PAYMENT_EVENTS, `evt_${key}`, { kind: 'webhook', event: body?.event, at: now() });
    }

    const payment: GatewayPayment | undefined = body?.payload?.payment?.entity;
    try {
      switch (body?.event) {
        case 'payment.captured':
        case 'order.paid':
          if (payment) await confirmPayment(payment, 'webhook');
          break;
        case 'payment.authorized': {
          const order = payment && (await findOrderByGatewayId(payment.order_id));
          if (payment && order) await confirmPayment(await capturedPayment(payment, order), 'webhook');
          break;
        }
        case 'payment.failed': {
          const order = payment && (await findOrderByGatewayId(payment.order_id));
          if (order && order.status === 'CREATED') {
            await setStatus(order, 'FAILED', 'webhook', { lastError: payment?.error_description || 'Payment failed. No amount was charged.' }, payment?.error_code || undefined);
          }
          break;
        }
        default:
          break;
      }
    } catch (error: any) {
      // Let Razorpay retry: mark the event so the retry is processed.
      await store.set(PAYMENT_EVENTS, `evt_${key}`, { kind: 'webhook_failed', error: String(error?.message || error), at: now() });
      log('Webhook processing failed', error?.message);
      return 500;
    }
    return 200;
  };

  /** Checks recent unpaid orders with Razorpay, in case a webhook was missed. */
  const reconcile = async () => {
    const since = now() - 2 * DAY;
    const candidates: PaymentOrder[] = [];
    for (const status of ['CREATED', 'FAILED', 'EXPIRED'] as OrderStatus[]) {
      const docs = await store.query(ORDERS, [['status', status]], 300);
      candidates.push(...docs.map(d => d.data as PaymentOrder).filter(o => o.createdAt >= since && o.gatewayOrderId));
    }
    for (const order of candidates) await syncOrderWithGateway(order, 'reconcile');
    return { checked: candidates.length };
  };

  const listOrdersForUser = async (email: string) =>
    (await store.query(ORDERS, [['userEmail', email]], 500)).map(d => publicOrder(d.data as PaymentOrder)).sort((a, b) => b.createdAt - a.createdAt);

  const getInvoice = async (orderId: string, email: string, isAdmin: boolean): Promise<Invoice> => {
    const order = await loadOrder(orderId);
    if (!order || (order.userEmail !== email && !isAdmin) || !order.invoice) throw new PaymentError(404, 'Invoice not found.', 'NOT_FOUND');
    return order.invoice;
  };

  const getPurchasedCredits = async (projectIds: string[]) => {
    const ids = [...new Set(projectIds.filter(Boolean))].slice(0, 10);
    if (!ids.length) return summarizeLots([], now());
    const docs = await store.query(LOTS, [['projectId in', ids]]);
    return summarizeLots(docs.map(d => d.data as CreditLot), now());
  };

  /** Takes credits from packs in one transaction. false when they are no longer there. */
  const spendFromLots = async (parts: { id: string; amount: number }[]): Promise<boolean> => {
    if (!parts.length) return true;
    return store.runTransaction(async tx => {
      const at = now();
      const current = await Promise.all(parts.map(part => tx.get(LOTS, part.id)));
      if (current.some((lot, i) => !lot || lot.expiresAt <= at || lot.remaining < parts[i].amount)) return false;
      parts.forEach((part, i) => tx.set(LOTS, part.id, { remaining: current[i].remaining - part.amount, updatedAt: at }, true));
      return true;
    });
  };

  // ---- Super Admin ----
  const adminListOrders = async (filters: { status?: string; currency?: string; method?: string; attention?: boolean }) => {
    const status = filters.status && ['CREATED', 'PAID', 'FAILED', 'EXPIRED', 'FLAGGED'].includes(filters.status) ? filters.status : null;
    const docs = await store.query(ORDERS, status ? [['status', status]] : [], 1000);
    return docs.map(d => d.data as PaymentOrder)
      .filter(o => !filters.currency || o.currency === filters.currency)
      .filter(o => !filters.method || o.paymentMethod === filters.method)
      .filter(o => !filters.attention || o.status === 'FLAGGED' || (o.refundNeeded && !o.refundResolvedAt))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(o => ({
        ...publicOrder(o), userEmail: o.userEmail, userName: o.userName, paymentId: o.paymentId, flagReason: o.flagReason,
        refundNeeded: o.refundNeeded, extraPaymentIds: o.extraPaymentIds, refundResolvedAt: o.refundResolvedAt, paidAfterExpiry: o.paidAfterExpiry,
        gatewayMethod: o.gatewayMethod, billingCountry: o.billing?.country
      }));
  };

  const adminOrderEvents = async (orderId: string) =>
    (await store.query(ORDER_EVENTS, [['orderId', orderId]])).map(d => d.data).sort((a, b) => a.at - b.at);

  const adminSavePackage = async (input: Partial<CreditPackage>, adminEmail: string) => {
    const pkg: CreditPackage = {
      id: String(input.id || '').trim(), name: String(input.name || '').trim(), credits: Number(input.credits),
      priceINR: Number(input.priceINR), priceUSD: Number(input.priceUSD), active: input.active === true, sortOrder: Number(input.sortOrder)
    };
    const error = packageError(pkg);
    if (error) throw new PaymentError(400, error, 'INVALID_PACKAGE');
    await store.set(PACKAGES, pkg.id, { ...pkg, updatedAt: now(), updatedBy: adminEmail }, true);
    return pkg;
  };

  const adminSaveSettings = async (input: Partial<PaymentSettings>, adminEmail: string) => {
    const settings: PaymentSettings = { ...(await getSettings()), ...input } as PaymentSettings;
    const clean: PaymentSettings = {
      gstRatePercent: Number(settings.gstRatePercent), gstInclusive: settings.gstInclusive === true, applyGstToUsd: settings.applyGstToUsd === true,
      usdPricing: settings.usdPricing, fallbackInrPerUsd: Number(settings.fallbackInrPerUsd), orderExpiryMinutes: Number(settings.orderExpiryMinutes),
      creditValidityDays: Number(settings.creditValidityDays), companyName: String(settings.companyName || '').trim(),
      companyAddress: String(settings.companyAddress || '').trim(), companyGstin: String(settings.companyGstin || '').trim().toUpperCase(),
      companyStateCode: String(settings.companyStateCode || ''), invoicePrefix: String(settings.invoicePrefix || '').trim().toUpperCase()
    };
    const error = settingsError(clean);
    if (error) throw new PaymentError(400, error, 'INVALID_SETTINGS');
    await store.set(SETTINGS, 'config', { ...clean, updatedAt: now(), updatedBy: adminEmail }, true);
    return clean;
  };

  const adminResolveRefund = async (orderId: string, adminEmail: string, note: unknown) => {
    const order = await loadOrder(orderId);
    if (!order) throw new PaymentError(404, 'Order not found.', 'NOT_FOUND');
    const text = String(note || '').slice(0, 300);
    await store.set(ORDERS, orderId, { refundResolvedAt: now(), refundResolvedBy: adminEmail, refundNote: text, updatedAt: now() }, true);
    await audit(orderId, order.status, order.status, adminEmail, `refund marked handled: ${text}`);
  };

  return {
    getSettings, listPackages, getBillingProfile, saveBillingProfile, quote, createOrder, getOrderStatus, verifyCheckout,
    handleWebhook, confirmPayment, reconcile, listOrdersForUser, getInvoice, getPurchasedCredits, spendFromLots,
    adminListOrders, adminOrderEvents, adminSavePackage, adminSaveSettings, adminResolveRefund
  };
};

export type CreditPaymentService = ReturnType<typeof createCreditPaymentService>;
