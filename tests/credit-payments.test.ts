import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryPaymentStore } from '../services/paymentStore';
import { createCreditPaymentService } from '../services/creditPaymentsServer';
import { hmacHex, type GatewayPayment, type RazorpayConfig } from '../services/razorpayGateway';
import { createExchangeRateProvider } from '../services/exchangeRateServer';
import {
  DEFAULT_CREDIT_PACKAGES, DEFAULT_PAYMENT_SETTINGS, billingProfileError, computeOrderAmounts, methodsForCurrency, splitGst
} from '../utils/paymentPricing';
import { splitDeduction, summarizeLots, type CreditLot } from '../utils/creditLots';

const config: RazorpayConfig = { keyId: 'rzp_test_key', keySecret: 'key-secret', webhookSecret: 'hook-secret', apiBase: 'https://example.invalid' };
const INDIA = { country: 'IN', name: 'Test Buyer', addressLine: '1 Main Road', city: 'Chennai', state: '33', postalCode: '600036' };
const ABROAD = { country: 'US', name: 'Test Buyer', addressLine: '1 Main St', city: 'Austin', state: 'TX', postalCode: '73301' };

const fakeGateway = () => {
  const orders = new Map<string, { id: string; amount: number; currency: string }>();
  const payments = new Map<string, GatewayPayment[]>();
  let n = 0;
  return {
    orders, payments,
    createOrder: async (input: { amount: number; currency: string }) => {
      const order = { id: `order_${++n}`, amount: input.amount, currency: input.currency, status: 'created' };
      orders.set(order.id, order);
      return order;
    },
    fetchOrderPayments: async (id: string) => payments.get(id) || [],
    fetchPayment: async (id: string) => [...payments.values()].flat().find(p => p.id === id)!,
    capturePayment: async (id: string) => {
      const payment = [...payments.values()].flat().find(p => p.id === id)!;
      payment.status = 'captured';
      return payment;
    },
    pay: (orderId: string, payment: Partial<GatewayPayment> = {}) => {
      const order = orders.get(orderId)!;
      const p: GatewayPayment = { id: `pay_${orderId.replace('_', '')}${(payments.get(orderId) || []).length}x`, order_id: orderId, amount: order.amount, currency: order.currency, status: 'captured', method: 'upi', created_at: Date.now(), ...payment };
      payments.set(orderId, [...(payments.get(orderId) || []), p]);
      return p;
    }
  };
};

const setup = (options: { rate?: number; clock?: { t: number } } = {}) => {
  const store = createMemoryPaymentStore();
  const gateway = fakeGateway();
  const clock = options.clock || { t: Date.UTC(2026, 11, 18, 6) };
  const service = createCreditPaymentService({
    store, gateway: gateway as any, config,
    getRate: async fallback => ({ inrPerUsd: options.rate ?? fallback, updatedAt: clock.t, source: 'live' }),
    now: () => clock.t,
    log: () => {}
  });
  return { store, gateway, service, clock };
};

const order = async (s: ReturnType<typeof setup>, billing = INDIA, extra: Record<string, unknown> = {}) => {
  await s.service.saveBillingProfile('buyer@example.com', billing);
  return s.service.createOrder({
    email: 'buyer@example.com', userName: 'Buyer', projectId: 'p1', projectName: 'Project 1',
    packageId: 'credits-500', paymentMethod: billing.country === 'IN' ? 'upi_qr' : 'card', idempotencyKey: 'key-0001-abcdef', ...extra
  });
};

const webhook = (s: ReturnType<typeof setup>, event: string, payment: GatewayPayment, eventId: string, secret = config.webhookSecret) => {
  const body = { event, payload: { payment: { entity: payment } } };
  const raw = Buffer.from(JSON.stringify(body));
  return s.service.handleWebhook(raw, hmacHex(secret, raw), eventId, body);
};

test('INR prices add 18% GST on top; USD follows the live rate without GST', () => {
  const s = DEFAULT_PAYMENT_SETTINGS;
  const expected = [[250000, 45000, 295000], [1250000, 225000, 1475000], [2500000, 450000, 2950000]];
  DEFAULT_CREDIT_PACKAGES.forEach((pkg, i) => {
    const inr = computeOrderAmounts(pkg, 'INR', s);
    assert.deepEqual([inr.baseAmount, inr.taxAmount, inr.totalAmount], expected[i]);
  });
  assert.deepEqual(DEFAULT_CREDIT_PACKAGES.map(pkg => computeOrderAmounts(pkg, 'USD', s, 92.35).totalAmount), [2707, 13535, 27071]);
  assert.equal(computeOrderAmounts(DEFAULT_CREDIT_PACKAGES[0], 'USD', s, 80).totalAmount, 3125, 'a new rate changes the USD price');
  assert.equal(computeOrderAmounts(DEFAULT_CREDIT_PACKAGES[2], 'USD', s, null).totalAmount, 27072, 'no rate: the stored USD price');
  assert.equal(computeOrderAmounts(DEFAULT_CREDIT_PACKAGES[0], 'USD', s, 92.35).taxAmount, 0);
  const inclusive = computeOrderAmounts(DEFAULT_CREDIT_PACKAGES[0], 'INR', { ...s, gstInclusive: true });
  assert.deepEqual([inclusive.baseAmount, inclusive.taxAmount, inclusive.totalAmount], [211864, 38136, 250000]);
  const usdTaxed = computeOrderAmounts(DEFAULT_CREDIT_PACKAGES[0], 'USD', { ...s, applyGstToUsd: true }, 92.35);
  assert.equal(usdTaxed.totalAmount, 2707 + 487);
});

test('GST is CGST+SGST in the company state and IGST elsewhere', () => {
  assert.deepEqual(splitGst(45000, '33', '33'), { cgst: 22500, sgst: 22500, igst: 0 });
  assert.deepEqual(splitGst(45001, '33', '33'), { cgst: 22500, sgst: 22501, igst: 0 });
  assert.deepEqual(splitGst(45000, '29', '33'), { cgst: 0, sgst: 0, igst: 45000 });
  assert.deepEqual(splitGst(0, '29', '33'), { cgst: 0, sgst: 0, igst: 0 });
});

test('billing details are checked, including GSTIN and its state', () => {
  assert.equal(billingProfileError(INDIA), null);
  assert.match(billingProfileError({ ...INDIA, postalCode: '123' })!, /PIN/);
  assert.match(billingProfileError({ ...INDIA, gstin: '33ABCDE1234F1Z5' }) || 'ok', /ok/);
  assert.match(billingProfileError({ ...INDIA, gstin: '29ABCDE1234F1Z5' })!, /state/);
  assert.match(billingProfileError({ ...INDIA, gstin: 'NOTAGSTIN' })!, /not valid/);
  assert.match(billingProfileError({ ...ABROAD, gstin: '33ABCDE1234F1Z5' })!, /Indian/);
});

test('Indian customers pay in INR by UPI only; others in USD by card or PayPal only', async () => {
  assert.deepEqual(methodsForCurrency('INR'), ['google_pay', 'phonepe', 'upi_qr']);
  assert.deepEqual(methodsForCurrency('USD'), ['card', 'paypal']);
  const india = setup();
  await assert.rejects(order(india, INDIA, { paymentMethod: 'card' }), /Google Pay/);
  const indiaOrder = await order(india);
  assert.equal(indiaOrder.currency, 'INR');
  const abroad = setup({ rate: 92.35 });
  await assert.rejects(order(abroad, ABROAD, { paymentMethod: 'google_pay' }), /card or PayPal/);
  const usd = await order(abroad, ABROAD);
  assert.equal(usd.currency, 'USD');
  assert.equal(usd.totalAmount, 13535);
});

test('the gateway order is for exactly the server amount; amounts sent by the browser are ignored', async () => {
  const s = setup();
  const created = await order(s, INDIA, { amount: 1, currency: 'USD', totalAmount: 1, credits: 99999 } as any);
  const gatewayOrder = s.gateway.orders.get(created.gatewayOrderId!)!;
  assert.equal(gatewayOrder.amount, 1475000);
  assert.equal(gatewayOrder.currency, 'INR');
  assert.equal(created.credits, 500);
});

test('without billing details no order is created', async () => {
  const s = setup();
  await assert.rejects(s.service.createOrder({ email: 'new@example.com', userName: 'N', projectId: 'p1', projectName: 'P', packageId: 'credits-100', paymentMethod: 'upi_qr' }), /billing/i);
});

test('a double click creates only one order', async () => {
  const s = setup();
  await s.service.saveBillingProfile('buyer@example.com', INDIA);
  const input = { email: 'buyer@example.com', userName: 'B', projectId: 'p1', projectName: 'P', packageId: 'credits-100', paymentMethod: 'google_pay', idempotencyKey: 'click-12345678' };
  const [a, b] = await Promise.all([s.service.createOrder(input), s.service.createOrder(input)]);
  assert.equal(a.orderId, b.orderId);
  assert.equal(s.gateway.orders.size, 1);
  const again = await s.service.createOrder({ ...input, idempotencyKey: 'click-87654321' });
  assert.equal(again.orderId, a.orderId, 'an open order for the same package is reused');
  assert.equal(s.gateway.orders.size, 1);
});

test('credits are added once, even with webhooks, checkout, polling and reconciliation together', async () => {
  const s = setup();
  const created = await order(s);
  const payment = s.gateway.pay(created.gatewayOrderId!);
  const signature = hmacHex(config.keySecret, `${created.gatewayOrderId}|${payment.id}`);
  const results = await Promise.all([
    webhook(s, 'payment.captured', payment, 'evt_1'),
    webhook(s, 'payment.captured', payment, 'evt_1'),
    webhook(s, 'order.paid', payment, 'evt_2'),
    s.service.verifyCheckout(created.orderId, 'buyer@example.com', payment.id, signature),
    s.service.getOrderStatus(created.orderId, 'buyer@example.com', false),
    s.service.reconcile()
  ]);
  assert.deepEqual(results.slice(0, 3), [200, 200, 200]);
  const lots = s.store.dump('credit_lots');
  assert.equal(lots.length, 1);
  assert.equal(lots[0].data.credits, 500);
  assert.equal(s.store.dump('credit_ledger').length, 1);
  const status = await s.service.getOrderStatus(created.orderId, 'buyer@example.com', false);
  assert.equal(status.status, 'PAID');
  assert.equal(status.invoiceNumber, 'AQ/2026-27/000001');
  assert.equal(lots[0].data.expiresAt - lots[0].data.purchasedAt, 30 * 24 * 60 * 60 * 1000);
});

test('invoices show the GST breakup and are numbered in order', async () => {
  const s = setup();
  const first = await order(s);
  await s.service.confirmPayment(s.gateway.pay(first.gatewayOrderId!), 'test');
  const invoice = await s.service.getInvoice(first.orderId, 'buyer@example.com', false);
  assert.deepEqual([invoice.baseAmount, invoice.cgst, invoice.sgst, invoice.igst, invoice.totalAmount], [1250000, 112500, 112500, 0, 1475000]);
  await s.service.saveBillingProfile('buyer@example.com', { ...INDIA, state: '29', postalCode: '560001', gstin: '29ABCDE1234F1Z5' });
  const second = await s.service.createOrder({ email: 'buyer@example.com', userName: 'B', projectId: 'p1', projectName: 'P', packageId: 'credits-100', paymentMethod: 'phonepe' });
  await s.service.confirmPayment(s.gateway.pay(second.gatewayOrderId!), 'test');
  const igst = await s.service.getInvoice(second.orderId, 'buyer@example.com', false);
  assert.equal(igst.number, 'AQ/2026-27/000002');
  assert.deepEqual([igst.cgst, igst.sgst, igst.igst], [0, 0, 45000]);
  assert.equal(igst.customer.gstin, '29ABCDE1234F1Z5');
  await assert.rejects(s.service.getInvoice(second.orderId, 'someone@example.com', false), /not found/);
});

test('an invalid webhook signature or a wrong amount adds no credits', async () => {
  const s = setup();
  const created = await order(s);
  const payment = s.gateway.pay(created.gatewayOrderId!);
  assert.equal(await webhook(s, 'payment.captured', payment, 'evt_bad', 'wrong-secret'), 401);
  assert.equal(s.store.dump('credit_lots').length, 0);
  await assert.rejects(s.service.verifyCheckout(created.orderId, 'buyer@example.com', payment.id, 'f'.repeat(64)), /verified/);
  assert.equal(s.store.dump('credit_lots').length, 0);

  const other = setup();
  const second = await order(other);
  const cheap = other.gateway.pay(second.gatewayOrderId!, { amount: 100 });
  assert.equal(await webhook(other, 'payment.captured', cheap, 'evt_3'), 200);
  assert.equal(other.store.dump('credit_lots').length, 0);
  assert.equal((await other.service.getOrderStatus(second.orderId, 'buyer@example.com', false)).status, 'FLAGGED');
  const usd = other.gateway.pay(second.gatewayOrderId!, { currency: 'USD' });
  await other.service.confirmPayment(usd, 'test');
  assert.equal(other.store.dump('credit_lots').length, 0);
});

test('failed and expired payments add no credits', async () => {
  const s = setup();
  const created = await order(s);
  const failed = s.gateway.pay(created.gatewayOrderId!, { status: 'failed', error_description: 'Payment declined by bank' });
  await webhook(s, 'payment.failed', failed, 'evt_f');
  const status = await s.service.getOrderStatus(created.orderId, 'buyer@example.com', false);
  assert.equal(status.status, 'FAILED');
  assert.equal(status.lastError, 'Payment declined by bank');

  const clock = { t: Date.UTC(2026, 11, 18, 6) };
  const t = setup({ clock });
  const open = await order(t);
  clock.t += 16 * 60 * 1000;
  assert.equal((await t.service.getOrderStatus(open.orderId, 'buyer@example.com', false)).status, 'EXPIRED');
  assert.equal(t.store.dump('credit_lots').length + s.store.dump('credit_lots').length, 0);
});

test('a second payment for a paid order adds nothing and is marked for refund', async () => {
  const s = setup();
  const created = await order(s);
  await s.service.confirmPayment(s.gateway.pay(created.gatewayOrderId!), 'test');
  await s.service.confirmPayment(s.gateway.pay(created.gatewayOrderId!), 'test');
  assert.equal(s.store.dump('credit_lots').length, 1);
  const attention = await s.service.adminListOrders({ attention: true });
  assert.equal(attention.length, 1);
  assert.equal(attention[0].refundNeeded, true);
});

test('authorized payments are captured, then credited', async () => {
  const s = setup();
  const created = await order(s);
  s.gateway.pay(created.gatewayOrderId!, { status: 'authorized' });
  assert.equal((await s.service.getOrderStatus(created.orderId, 'buyer@example.com', false)).status, 'PAID');
});

test('users only see their own orders', async () => {
  const s = setup();
  const created = await order(s);
  await assert.rejects(s.service.getOrderStatus(created.orderId, 'other@example.com', false), /not found/);
  assert.equal((await s.service.listOrdersForUser('other@example.com')).length, 0);
  assert.equal((await s.service.listOrdersForUser('buyer@example.com')).length, 1);
});

test('purchased credits are spent earliest expiry first and expire after 30 days', async () => {
  const now = Date.UTC(2026, 11, 18);
  const day = 24 * 60 * 60 * 1000;
  const lots: CreditLot[] = [
    { id: 'b', projectId: 'p', orderId: 'b', credits: 100, remaining: 100, purchasedAt: now, expiresAt: now + 30 * day },
    { id: 'a', projectId: 'p', orderId: 'a', credits: 100, remaining: 40, purchasedAt: now - 20 * day, expiresAt: now + 10 * day },
    { id: 'old', projectId: 'p', orderId: 'old', credits: 100, remaining: 100, purchasedAt: now - 40 * day, expiresAt: now - 10 * day }
  ];
  assert.deepEqual(summarizeLots(lots, now).available, 140, 'the expired pack is not counted');
  assert.deepEqual(splitDeduction(50, 0, now + 20 * day, lots, now), { fromPlan: 0, fromLots: [{ id: 'a', amount: 40 }, { id: 'b', amount: 10 }] });
  assert.deepEqual(splitDeduction(50, 30, now + 5 * day, lots, now), { fromPlan: 30, fromLots: [{ id: 'a', amount: 20 }] });
  assert.equal(splitDeduction(500, 30, now + 5 * day, lots, now), null);

  const s = setup();
  const created = await order(s);
  await s.service.confirmPayment(s.gateway.pay(created.gatewayOrderId!), 'test');
  assert.equal((await s.service.getPurchasedCredits(['p1'])).available, 500);
  assert.equal(await s.service.spendFromLots([{ id: created.orderId, amount: 100 }]), true);
  assert.equal(await s.service.spendFromLots([{ id: created.orderId, amount: 401 }]), false);
  assert.equal((await s.service.getPurchasedCredits(['p1'])).available, 400);
  s.clock.t += 31 * day;
  assert.equal((await s.service.getPurchasedCredits(['p1'])).available, 0);
});

test('the USD reference rate survives an exchange rate service failure', async () => {
  let t = 1_000_000;
  const failing = createExchangeRateProvider({ fetchImpl: async () => { throw new Error('down'); }, now: () => t });
  assert.deepEqual(await failing.get(92.35), { inrPerUsd: 92.35, updatedAt: 0, source: 'fallback' });
  const saved = createExchangeRateProvider({
    fetchImpl: async () => { throw new Error('down'); }, now: () => t,
    store: { load: async () => ({ inrPerUsd: 90, updatedAt: 5 }), save: async () => {} }
  });
  assert.equal((await saved.get(92.35)).inrPerUsd, 90);
  let calls = 0;
  const live = createExchangeRateProvider({ fetchImpl: async () => { calls++; return { ok: true, json: async () => ({ rates: { INR: 91.5 } }) }; }, now: () => t });
  assert.deepEqual(await live.get(92.35), { inrPerUsd: 91.5, updatedAt: t, source: 'live' });
  t += 60 * 60 * 1000;
  await live.get(92.35);
  assert.equal(calls, 1, 'cached for hours');
});

test('super admin edits are validated', async () => {
  const s = setup();
  await assert.rejects(s.service.adminSavePackage({ id: 'x', name: '', credits: 0 } as any, 'admin@example.com'), /ID|name/);
  await s.service.adminSavePackage({ ...DEFAULT_CREDIT_PACKAGES[0], active: false }, 'admin@example.com');
  assert.equal((await s.service.listPackages()).some(p => p.id === 'credits-100'), false, 'deactivated packages are hidden');
  await assert.rejects(s.service.adminSaveSettings({ gstRatePercent: 80 }, 'admin@example.com'), /GST/);
  const saved = await s.service.adminSaveSettings({ gstInclusive: true }, 'admin@example.com');
  assert.equal(saved.gstInclusive, true);
});
