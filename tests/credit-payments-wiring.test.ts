import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkoutDisplayConfig } from '../services/creditPaymentsClient';
import { createRazorpayClient, verifyWebhookSignature, hmacHex } from '../services/razorpayGateway';

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');
const between = (text: string, start: string, end: string) => text.slice(text.indexOf(start), text.indexOf(end, text.indexOf(start)));

test('the browser never sends an amount, currency or credits when ordering', () => {
  const client = read('services/creditPaymentsClient.ts');
  const create = between(client, 'export const createPaymentOrder', 'export const getOrderStatus');
  assert.match(create, /JSON\.stringify\(\{ projectId: input\.projectId, packageId: input\.packageId, paymentMethod: input\.paymentMethod \}\)/);
  assert.match(create, /'Idempotency-Key': input\.idempotencyKey/);
  const routes = read('services/creditPaymentRoutes.ts');
  const order = between(routes, "app.post('/api/payments/orders'", "app.get('/api/payments/orders'");
  assert.doesNotMatch(order, /req\.body\?\.(amount|currency|credits|totalAmount)/);
});

test('each payment method opens only its own option in Razorpay Checkout', () => {
  const blocks = (method: any) => checkoutDisplayConfig(method).display.blocks.chosen.instruments;
  assert.deepEqual(blocks('google_pay'), [{ method: 'upi', flows: ['intent', 'qr'], apps: ['google_pay'] }]);
  assert.deepEqual(blocks('phonepe'), [{ method: 'upi', flows: ['intent', 'qr'], apps: ['phonepe'] }]);
  assert.deepEqual(blocks('upi_qr'), [{ method: 'upi', flows: ['qr'] }]);
  assert.deepEqual(blocks('card'), [{ method: 'card' }]);
  assert.deepEqual(blocks('paypal'), [{ method: 'wallet', wallets: ['paypal'] }]);
  assert.equal(checkoutDisplayConfig('card').display.preferences.show_default_blocks, false);
});

test('the Pay button is locked while an order is being created', () => {
  const modal = read('components/BuyCreditsModal.tsx');
  const pay = between(modal, 'const handlePay = async', 'const startAgain');
  assert.match(pay, /if \(!selected \|\| !method \|\| creating \|\| clickLockRef\.current\) return;/);
  assert.match(pay, /idempotencyKey: newKey\(\)/);
  assert.match(modal, /disabled=\{!selected\?\.amounts \|\| !method \|\| creating\}/);
  assert.match(modal, /const methods = currency \? methodsForCurrency\(currency\) : \[\];/, 'options follow the currency');
});

test('the gateway order is created with the server amount and our order ID', async () => {
  const calls: any[] = [];
  const client = createRazorpayClient(
    { keyId: 'rzp_test_x', keySecret: 's', webhookSecret: 'w', apiBase: 'https://api.example' },
    async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ id: 'order_1', amount: 295000, currency: 'INR', status: 'created' }) }; }
  );
  await client.createOrder({ amount: 295000, currency: 'INR', receipt: 'ord_abc', notes: { orderId: 'ord_abc' } });
  assert.equal(calls[0].url, 'https://api.example/orders');
  assert.deepEqual(JSON.parse(calls[0].init.body), { amount: 295000, currency: 'INR', receipt: 'ord_abc', notes: { orderId: 'ord_abc' } });
  assert.match(calls[0].init.headers.Authorization, /^Basic /);
});

test('webhook signatures are checked over the exact bytes received', () => {
  const config = { keyId: '', keySecret: '', webhookSecret: 'hook', apiBase: '' };
  const raw = Buffer.from('{"event":"payment.captured"}');
  assert.equal(verifyWebhookSignature(config, raw, hmacHex('hook', raw)), true);
  assert.equal(verifyWebhookSignature(config, Buffer.from('{"event": "payment.captured"}'), hmacHex('hook', raw)), false);
  assert.equal(verifyWebhookSignature(config, raw, undefined), false);
  assert.equal(verifyWebhookSignature({ ...config, webhookSecret: '' }, raw, hmacHex('', raw)), false);
  assert.match(read('server.ts'), /startsWith\('\/api\/payments\/webhook'\)\) req\.rawBody = Buffer\.from\(buf\)/);
});

test('subscription approve, reject and request steps require a signed-in user', () => {
  const server = read('server.ts');
  for (const [route, guard] of [
    ['app.post("/api/subscription/approve"', 'authorizeProjectPlanMutation(req, res)'],
    ['app.post("/api/subscription/reject"', 'authorizeProjectPlanMutation(req, res)'],
    ['app.get("/api/subscription/requests"', 'authorizeProjectPlanMutation(req, res)'],
    ['app.post("/api/credits/project-plan/:projectId/reject-subscription"', 'authorizeProjectPlanMutation(req, res)'],
    ['app.post("/api/credits/project-plan/:projectId/request-subscription"', 'requireSignedInEmail(req, res)'],
    ['app.post("/api/subscription/request"', 'requireSignedInEmail(req, res)']
  ]) {
    const start = server.indexOf(route);
    assert.ok(start > 0, route);
    assert.ok(server.slice(start, start + 400).includes(guard), `${route} is protected`);
  }
  const client = read('services/subscriptionService.ts');
  assert.doesNotMatch(client, /await fetch\('\/api\/subscription\/(approve|request)'/);
});

test('charges use purchased packs only through the pack transaction, and logs record it', () => {
  const server = read('server.ts');
  const deduct = between(server, 'async function deductProjectCreditsServer', 'async function recordTokenLogServer');
  assert.match(deduct, /const lots = await refreshPurchasedLots\(plan, params\.projectIdOrName\);/);
  assert.match(deduct, /splitDeduction\(creditsToDeduct, check\.planRemaining, plan\.cycleEndTimestamp, lots, Date\.now\(\)\)/);
  assert.ok(deduct.indexOf('spendFromLots(split.fromLots)') < deduct.indexOf('recordTokenLogServer('), 'packs are spent before the log is written');
  assert.match(deduct, /purchasedCreditsUsed\r?\n\s*\}\);/);
  assert.equal((server.match(/planCreditsOf\(l, calculateCreditsConsumedServer/g) || []).length, 3, 'plan totals leave out pack-paid charges');
  assert.match(read('services/tokenConsumptionService.ts'), /planCreditsOf\(log, calculateCreditsConsumed\(/);
});
