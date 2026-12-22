// Server-only Razorpay client (REST API, no SDK). Keys come from environment
// variables and never reach the browser, except the public key ID.
import crypto from 'crypto';

export interface RazorpayConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  apiBase: string;
}

export const readRazorpayConfig = (env: NodeJS.ProcessEnv = process.env): RazorpayConfig => ({
  keyId: String(env.RAZORPAY_KEY_ID || '').trim(),
  keySecret: String(env.RAZORPAY_KEY_SECRET || '').trim(),
  webhookSecret: String(env.RAZORPAY_WEBHOOK_SECRET || '').trim(),
  apiBase: String(env.RAZORPAY_API_BASE || 'https://api.razorpay.com/v1').replace(/\/+$/, '')
});

export const isRazorpayConfigured = (config: RazorpayConfig): boolean => Boolean(config.keyId && config.keySecret && config.webhookSecret);

/** 'test' for rzp_test_ keys, 'live' for rzp_live_ keys. */
export const razorpayMode = (config: RazorpayConfig): 'test' | 'live' | 'unset' =>
  config.keyId.startsWith('rzp_live_') ? 'live' : config.keyId.startsWith('rzp_test_') ? 'test' : 'unset';

export interface GatewayOrder { id: string; amount: number; currency: string; status: string; receipt?: string }
export interface GatewayPayment {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  /** created | authorized | captured | refunded | failed */
  status: string;
  method?: string;
  wallet?: string | null;
  error_code?: string | null;
  error_description?: string | null;
  created_at?: number;
}

const safeEqualHex = (expected: string, received: string): boolean => {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(received || ''), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

export const hmacHex = (secret: string, payload: string | Buffer): string =>
  crypto.createHmac('sha256', secret).update(payload).digest('hex');

/** Checkout success signature: HMAC(order_id|payment_id, key secret). */
export const verifyCheckoutSignature = (config: RazorpayConfig, gatewayOrderId: string, paymentId: string, signature: string): boolean =>
  Boolean(config.keySecret && gatewayOrderId && paymentId && signature) &&
  safeEqualHex(hmacHex(config.keySecret, `${gatewayOrderId}|${paymentId}`), signature);

/** Webhook signature: HMAC(raw request body, webhook secret). */
export const verifyWebhookSignature = (config: RazorpayConfig, rawBody: Buffer | string | undefined, signature: string | undefined): boolean =>
  Boolean(config.webhookSecret && rawBody && rawBody.length && signature) &&
  safeEqualHex(hmacHex(config.webhookSecret, rawBody as Buffer | string), String(signature));

type FetchLike = (url: string, init?: any) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;

export const createRazorpayClient = (config: RazorpayConfig, fetchImpl: FetchLike = fetch as any) => {
  const call = async <T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> => {
    if (!config.keyId || !config.keySecret) throw new Error('Razorpay is not configured.');
    const response = await fetchImpl(`${config.apiBase}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.keyId}:${config.keySecret}`).toString('base64')}`,
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const description = data?.error?.description || `Razorpay request failed (${response.status}).`;
      const error: any = new Error(description);
      error.status = response.status;
      throw error;
    }
    return data as T;
  };

  return {
    createOrder: (input: { amount: number; currency: string; receipt: string; notes: Record<string, string> }) =>
      call<GatewayOrder>('POST', '/orders', input),
    fetchOrderPayments: async (gatewayOrderId: string): Promise<GatewayPayment[]> =>
      (await call<{ items?: GatewayPayment[] }>('GET', `/orders/${encodeURIComponent(gatewayOrderId)}/payments`)).items || [],
    fetchPayment: (paymentId: string) => call<GatewayPayment>('GET', `/payments/${encodeURIComponent(paymentId)}`),
    capturePayment: (paymentId: string, amount: number, currency: string) =>
      call<GatewayPayment>('POST', `/payments/${encodeURIComponent(paymentId)}/capture`, { amount, currency })
  };
};

export type RazorpayClient = ReturnType<typeof createRazorpayClient>;
