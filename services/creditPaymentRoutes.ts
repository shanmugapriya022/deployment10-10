// HTTP routes for credit package purchases. All user routes need a signed-in
// user; admin routes need a Super Admin; the webhook is checked by signature.
import type { Express, Request, Response } from 'express';
import { CreditPaymentService, PaymentError } from './creditPaymentsServer';

export interface CreditPaymentRouteOptions {
  service: CreditPaymentService;
  /** Verified email of the signed-in user, or null. */
  signedInEmail: (req: Request) => Promise<string | null>;
  isSuperAdmin: (email: string) => Promise<boolean>;
  /** Checks project access and returns the project's credit ID and name. */
  resolveProject: (email: string, projectId: string) => Promise<{ projectId: string; projectName: string; aliasIds: string[] } | null>;
  userName: (email: string) => Promise<string>;
  /** Checks a Cloud Scheduler token for the reconciliation job. */
  isSchedulerRequest: (req: Request) => Promise<boolean>;
  configured: () => boolean;
  mode: () => string;
}

const ORDER_LIMIT = 10;
const ORDER_WINDOW_MS = 10 * 60 * 1000;

export function registerCreditPaymentRoutes(app: Express, options: CreditPaymentRouteOptions) {
  const { service } = options;
  const recentOrders = new Map<string, number[]>();

  const fail = (res: Response, error: any) => {
    if (error instanceof PaymentError) return res.status(error.status).json({ success: false, error: error.message, code: error.code });
    console.error('[Payments] Request failed:', error?.message || error);
    return res.status(500).json({ success: false, error: 'Something went wrong with the payment request. Please try again.' });
  };

  const user = async (req: Request, res: Response) => {
    const email = await options.signedInEmail(req);
    if (!email) res.status(401).json({ success: false, error: 'Sign in is required.' });
    return email;
  };

  const admin = async (req: Request, res: Response) => {
    const email = await user(req, res);
    if (!email) return null;
    if (!(await options.isSuperAdmin(email))) {
      res.status(403).json({ success: false, error: 'Super Admin access is required.' });
      return null;
    }
    return email;
  };

  const project = async (req: Request, res: Response, email: string, raw: unknown) => {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id || id.length > 200 || id.includes('/')) {
      res.status(400).json({ success: false, error: 'A project is required.' });
      return null;
    }
    const resolved = await options.resolveProject(email, id);
    if (!resolved) res.status(403).json({ success: false, error: 'You do not have access to this project.' });
    return resolved;
  };

  app.get('/api/payments/config', async (req, res) => {
    const email = await user(req, res);
    if (!email) return;
    res.json({ success: true, configured: options.configured(), mode: options.mode() });
  });

  app.get('/api/payments/quote', async (req, res) => {
    try {
      const email = await user(req, res);
      if (!email) return;
      res.json({ success: true, configured: options.configured(), ...(await service.quote(email)) });
    } catch (error) { fail(res, error); }
  });

  app.put('/api/payments/billing-profile', async (req, res) => {
    try {
      const email = await user(req, res);
      if (!email) return;
      res.json({ success: true, billing: await service.saveBillingProfile(email, req.body?.billing || {}) });
    } catch (error) { fail(res, error); }
  });

  app.post('/api/payments/orders', async (req, res) => {
    try {
      const email = await user(req, res);
      if (!email) return;
      const times = (recentOrders.get(email) || []).filter(t => Date.now() - t < ORDER_WINDOW_MS);
      if (times.length >= ORDER_LIMIT) {
        return res.status(429).json({ success: false, error: 'Too many payment attempts. Please wait a few minutes.', code: 'RATE_LIMITED' });
      }
      recentOrders.set(email, [...times, Date.now()]);
      const resolved = await project(req, res, email, req.body?.projectId);
      if (!resolved) return;
      // Only these fields are read; any amount, currency or credits sent are ignored.
      const order = await service.createOrder({
        email,
        userName: await options.userName(email),
        projectId: resolved.projectId,
        projectName: resolved.projectName,
        packageId: req.body?.packageId,
        paymentMethod: req.body?.paymentMethod,
        idempotencyKey: String(req.headers['idempotency-key'] || '') || null
      });
      res.json({ success: true, order });
    } catch (error) { fail(res, error); }
  });

  app.get('/api/payments/orders', async (req, res) => {
    try {
      const email = await user(req, res);
      if (!email) return;
      res.json({ success: true, orders: await service.listOrdersForUser(email) });
    } catch (error) { fail(res, error); }
  });

  app.get('/api/payments/orders/:orderId/status', async (req, res) => {
    try {
      const email = await user(req, res);
      if (!email) return;
      res.json({ success: true, order: await service.getOrderStatus(req.params.orderId, email, await options.isSuperAdmin(email)) });
    } catch (error) { fail(res, error); }
  });

  app.post('/api/payments/orders/:orderId/verify', async (req, res) => {
    try {
      const email = await user(req, res);
      if (!email) return;
      const order = await service.verifyCheckout(req.params.orderId, email, req.body?.razorpay_payment_id, req.body?.razorpay_signature);
      res.json({ success: true, order });
    } catch (error) { fail(res, error); }
  });

  app.get('/api/payments/orders/:orderId/invoice', async (req, res) => {
    try {
      const email = await user(req, res);
      if (!email) return;
      res.json({ success: true, invoice: await service.getInvoice(req.params.orderId, email, await options.isSuperAdmin(email)) });
    } catch (error) { fail(res, error); }
  });

  app.get('/api/payments/projects/:projectId/credits', async (req, res) => {
    try {
      const email = await user(req, res);
      if (!email) return;
      const resolved = await project(req, res, email, req.params.projectId);
      if (!resolved) return;
      res.json({ success: true, projectId: resolved.projectId, purchased: await service.getPurchasedCredits([resolved.projectId, ...resolved.aliasIds]) });
    } catch (error) { fail(res, error); }
  });

  app.post('/api/payments/webhook/razorpay', async (req, res) => {
    try {
      const status = await service.handleWebhook(
        (req as any).rawBody,
        String(req.headers['x-razorpay-signature'] || ''),
        String(req.headers['x-razorpay-event-id'] || ''),
        req.body
      );
      res.status(status).json({ success: status === 200 });
    } catch (error: any) {
      console.error('[Payments] Webhook failed:', error?.message || error);
      res.status(500).json({ success: false });
    }
  });

  // Cloud Scheduler (OIDC token) or a Super Admin can run reconciliation.
  app.post('/api/payments/reconcile', async (req, res) => {
    try {
      if (!(await options.isSchedulerRequest(req))) {
        const email = await admin(req, res);
        if (!email) return;
      }
      res.json({ success: true, ...(await service.reconcile()) });
    } catch (error) { fail(res, error); }
  });

  // ---- Super Admin ----
  app.get('/api/payments/admin/orders', async (req, res) => {
    try {
      if (!(await admin(req, res))) return;
      const q = req.query;
      res.json({ success: true, orders: await service.adminListOrders({
        status: typeof q.status === 'string' ? q.status : undefined,
        currency: typeof q.currency === 'string' ? q.currency : undefined,
        method: typeof q.method === 'string' ? q.method : undefined,
        attention: q.attention === 'true'
      }) });
    } catch (error) { fail(res, error); }
  });

  app.get('/api/payments/admin/orders/:orderId/events', async (req, res) => {
    try {
      if (!(await admin(req, res))) return;
      res.json({ success: true, events: await service.adminOrderEvents(req.params.orderId) });
    } catch (error) { fail(res, error); }
  });

  app.post('/api/payments/admin/orders/:orderId/refund-handled', async (req, res) => {
    try {
      const email = await admin(req, res);
      if (!email) return;
      await service.adminResolveRefund(req.params.orderId, email, req.body?.note);
      res.json({ success: true });
    } catch (error) { fail(res, error); }
  });

  app.get('/api/payments/admin/packages', async (req, res) => {
    try {
      if (!(await admin(req, res))) return;
      res.json({ success: true, packages: await service.listPackages(true), settings: await service.getSettings() });
    } catch (error) { fail(res, error); }
  });

  app.put('/api/payments/admin/packages/:id', async (req, res) => {
    try {
      const email = await admin(req, res);
      if (!email) return;
      res.json({ success: true, package: await service.adminSavePackage({ ...(req.body?.package || {}), id: req.params.id }, email) });
    } catch (error) { fail(res, error); }
  });

  app.put('/api/payments/admin/settings', async (req, res) => {
    try {
      const email = await admin(req, res);
      if (!email) return;
      res.json({ success: true, settings: await service.adminSaveSettings(req.body?.settings || {}, email) });
    } catch (error) { fail(res, error); }
  });
}
