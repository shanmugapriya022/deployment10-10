import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, Clock, Coins, CreditCard, Download, History, Loader2, QrCode, RefreshCw, Smartphone, Wallet, X, XCircle } from 'lucide-react';
import {
  ClientOrder, PaymentQuote, checkoutDisplayConfig, createPaymentOrder, getInvoice, getOrderStatus, getPaymentQuote,
  listMyOrders, loadRazorpayCheckout, pendingOrderFor, refreshPurchasedCredits, rememberPendingOrder, saveBillingProfile, verifyCheckout
} from '../services/creditPaymentsClient';
import { getProjectCreditSummary } from '../services/tokenConsumptionService';
import {
  BillingProfile, COUNTRIES, INDIAN_STATES, PAYMENT_METHOD_LABELS, PaymentMethod, billingProfileError, formatMoney, methodsForCurrency, perCredit
} from '../utils/paymentPricing';
import { downloadInvoicePdf } from '../utils/invoicePdf';

interface BuyCreditsModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
  projectName: string;
  onCredited?: (order: ClientOrder) => void;
}

type Step = 'loading' | 'billing' | 'packages' | 'waiting' | 'success' | 'failed' | 'expired' | 'history';

const METHOD_ICONS: Record<PaymentMethod, React.ReactNode> = {
  google_pay: <Smartphone size={16} />, phonepe: <Smartphone size={16} />, upi_qr: <QrCode size={16} />, card: <CreditCard size={16} />, paypal: <Wallet size={16} />
};

const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
const formatDate = (timestamp?: number) => (timestamp
  ? new Date(timestamp).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  : '');
const STATUS_LABEL: Record<ClientOrder['status'], string> = { CREATED: 'Pending', PAID: 'Paid', FAILED: 'Failed', EXPIRED: 'Expired', FLAGGED: 'Under review' };
const STATUS_CLASS: Record<ClientOrder['status'], string> = {
  CREATED: 'bg-amber-50 text-amber-800 border-amber-200', PAID: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  FAILED: 'bg-rose-50 text-rose-800 border-rose-200', EXPIRED: 'bg-slate-100 text-slate-600 border-slate-200', FLAGGED: 'bg-violet-50 text-violet-800 border-violet-200'
};

const emptyBilling = (): BillingProfile => ({ country: 'IN', name: '', companyName: '', addressLine: '', city: '', state: '', postalCode: '', gstin: '' });

export const BuyCreditsModal: React.FC<BuyCreditsModalProps> = ({ isOpen, onClose, projectId, projectName, onCredited }) => {
  const [step, setStep] = useState<Step>('loading');
  const [quote, setQuote] = useState<PaymentQuote | null>(null);
  const [loadError, setLoadError] = useState('');
  const [billing, setBilling] = useState<BillingProfile>(emptyBilling());
  const [billingError, setBillingError] = useState('');
  const [savingBilling, setSavingBilling] = useState(false);
  const [packageId, setPackageId] = useState('');
  const [method, setMethod] = useState<PaymentMethod | ''>('');
  const [creating, setCreating] = useState(false);
  const [order, setOrder] = useState<ClientOrder | null>(null);
  const [message, setMessage] = useState('');
  const [slowConfirm, setSlowConfirm] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [history, setHistory] = useState<ClientOrder[] | null>(null);
  const [balance, setBalance] = useState<{ total: number; purchased: number; expiresAt: number | null } | null>(null);
  const pollRef = useRef<number | null>(null);
  const waitStartedRef = useRef(0);
  const clickLockRef = useRef(false);
  // Parents pass a new callback on every render; keep the latest without reloading.
  const onCreditedRef = useRef(onCredited);
  onCreditedRef.current = onCredited;

  const stopPolling = () => { if (pollRef.current) { window.clearInterval(pollRef.current); pollRef.current = null; } };

  const readBalance = useCallback(() => {
    const summary = getProjectCreditSummary(projectId, projectName);
    setBalance({ total: summary.remainingCredits, purchased: summary.purchasedCredits, expiresAt: summary.purchasedCreditsExpiresAt });
  }, [projectId, projectName]);

  const finishPaid = useCallback(async (paid: ClientOrder) => {
    stopPolling();
    rememberPendingOrder(projectId, null);
    setOrder(paid);
    setStep('success');
    await refreshPurchasedCredits(projectId).catch(() => null);
    readBalance();
    toast.success(`${paid.credits.toLocaleString('en-IN')} credits added to ${paid.projectName || projectName}.`);
    onCreditedRef.current?.(paid);
  }, [projectId, projectName, readBalance]);

  const applyStatus = useCallback((current: ClientOrder) => {
    setOrder(current);
    if (current.status === 'PAID') return finishPaid(current);
    if (current.status === 'FAILED') {
      stopPolling();
      rememberPendingOrder(projectId, null);
      setMessage(current.lastError || 'Payment failed. No amount was charged.');
      setStep('failed');
    } else if (current.status === 'EXPIRED') {
      stopPolling();
      rememberPendingOrder(projectId, null);
      setStep('expired');
    } else if (current.status === 'FLAGGED') {
      stopPolling();
      setMessage('We received a payment that needs a manual check. Our team will review it and add the credits. You do not need to pay again.');
      setStep('failed');
    }
  }, [finishPaid, projectId]);

  const startPolling = useCallback((orderId: string) => {
    stopPolling();
    setStep('waiting');
    setSlowConfirm(false);
    waitStartedRef.current = Date.now();
    pollRef.current = window.setInterval(async () => {
      if (Date.now() - waitStartedRef.current > 45000) setSlowConfirm(true);
      try {
        applyStatus(await getOrderStatus(orderId));
      } catch { /* keep waiting; the server confirms payments on its own */ }
    }, 3000);
  }, [applyStatus]);

  const load = useCallback(async () => {
    setStep('loading');
    setLoadError('');
    try {
      const [q] = await Promise.all([getPaymentQuote(), refreshPurchasedCredits(projectId).catch(() => null)]);
      readBalance();
      setQuote(q);
      if (q.billing) setBilling({ ...emptyBilling(), ...q.billing });
      // Show the latest order after a refresh or when the window is reopened.
      const pending = pendingOrderFor(projectId);
      if (pending) {
        try {
          const current = await getOrderStatus(pending);
          if (current.status === 'CREATED' && current.expiresAt > Date.now()) {
            setOrder(current);
            setPackageId(current.packageId);
            setMethod(current.paymentMethod);
            startPolling(current.orderId);
            return;
          }
          if (current.status !== 'CREATED') { applyStatus(current); return; }
          rememberPendingOrder(projectId, null);
        } catch {
          rememberPendingOrder(projectId, null);
        }
      }
      setStep(q.billing ? 'packages' : 'billing');
    } catch (error: any) {
      setLoadError(error?.message || 'Prices could not be loaded.');
      setStep('packages');
    }
  }, [projectId, readBalance, startPolling, applyStatus]);

  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (!isOpen) { stopPolling(); return; }
    setOrder(null); setMessage(''); setPackageId(''); setMethod(''); setHistory(null);
    loadRef.current();
    return stopPolling;
  }, [isOpen, projectId]);

  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isOpen]);

  if (!isOpen) return null;

  const currency = quote?.currency || null;
  const methods = currency ? methodsForCurrency(currency) : [];
  const selected = quote?.packages.find(p => p.id === packageId) || null;
  const secondsLeft = order ? Math.max(0, Math.floor((order.expiresAt - now) / 1000)) : 0;
  const countdown = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`;
  const inputClass = 'w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:border-teal-500';

  const handleSaveBilling = async () => {
    const candidate: BillingProfile = { ...billing, ...(billing.country === 'IN' ? {} : { gstin: '' }) };
    const error = billingProfileError({ ...candidate, companyName: candidate.companyName || undefined, gstin: candidate.gstin || undefined });
    if (error) { setBillingError(error); return; }
    setSavingBilling(true);
    setBillingError('');
    try {
      await saveBillingProfile({ ...candidate, companyName: candidate.companyName || undefined, gstin: candidate.gstin || undefined });
      setPackageId(''); setMethod('');
      await load();
    } catch (error: any) {
      setBillingError(error?.message || 'Billing details could not be saved.');
    } finally {
      setSavingBilling(false);
    }
  };

  const openCheckout = async (current: ClientOrder) => {
    await loadRazorpayCheckout();
    const Razorpay = (window as any).Razorpay;
    let lastFailure = '';
    const checkout = new Razorpay({
      key: current.keyId,
      order_id: current.gatewayOrderId,
      amount: current.totalAmount,
      currency: current.currency,
      name: 'AutomatiQA',
      description: `${current.packageName} for ${current.projectName || projectName}`,
      prefill: { name: billing.name, email: localStorage.getItem('automatiqa_user_email') || undefined },
      notes: { orderId: current.orderId },
      // The payment window closes when the order expires.
      timeout: Math.max(60, Math.floor((current.expiresAt - Date.now()) / 1000)),
      config: checkoutDisplayConfig(current.paymentMethod),
      theme: { color: '#0d9488' },
      handler: async (response: any) => {
        startPolling(current.orderId);
        try {
          applyStatus(await verifyCheckout(current.orderId, response));
        } catch { /* the webhook and polling still confirm it */ }
      },
      modal: {
        ondismiss: async () => {
          try {
            const latest = await getOrderStatus(current.orderId);
            if (latest.status === 'CREATED') {
              setOrder(latest);
              setMessage(lastFailure || 'Payment was not completed. You can try again before the order expires.');
              setStep('packages');
            } else {
              applyStatus(latest);
            }
          } catch {
            startPolling(current.orderId);
          }
        }
      }
    });
    checkout.on('payment.failed', (response: any) => {
      lastFailure = response?.error?.description ? `Payment failed: ${response.error.description}. No amount was charged.` : 'Payment failed. No amount was charged.';
    });
    checkout.open();
  };

  const handlePay = async () => {
    if (!selected || !method || creating || clickLockRef.current) return;
    clickLockRef.current = true;
    setCreating(true);
    setMessage('');
    try {
      const current = await createPaymentOrder({ projectId, packageId: selected.id, paymentMethod: method, idempotencyKey: newKey() });
      setOrder(current);
      rememberPendingOrder(projectId, current.orderId);
      if (current.status === 'PAID') { await finishPaid(current); return; }
      await openCheckout(current);
    } catch (error: any) {
      if (error?.code === 'BILLING_REQUIRED') { setStep('billing'); return; }
      setMessage(error?.message || 'The payment could not be started. No amount was charged.');
    } finally {
      setCreating(false);
      clickLockRef.current = false;
    }
  };

  const startAgain = () => {
    stopPolling();
    rememberPendingOrder(projectId, null);
    setOrder(null); setMessage(''); setStep('packages');
  };

  const showHistory = async () => {
    setStep('history');
    setHistory(null);
    try { setHistory(await listMyOrders()); } catch (error: any) { setHistory([]); toast.error(error?.message || 'Payment history could not be loaded.'); }
  };

  const handleInvoice = async (orderId: string) => {
    try { await downloadInvoicePdf(await getInvoice(orderId)); } catch (error: any) { toast.error(error?.message || 'The invoice could not be downloaded.'); }
  };

  const handleClose = () => { stopPolling(); onClose(); };

  const balanceBar = balance && (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 bg-teal-50 border border-teal-100 rounded-xl text-[11px] text-teal-900">
      <span><strong className="font-black">{balance.total.toLocaleString('en-IN')}</strong> credits available in this project</span>
      {balance.purchased > 0 && balance.expiresAt && (
        <span>{balance.purchased.toLocaleString('en-IN')} purchased, next expiry {formatDate(balance.expiresAt)}</span>
      )}
    </div>
  );

  return (
    <div className="fixed inset-0 z-[130] bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="buy-credits-title">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-teal-50 border border-teal-200 flex items-center justify-center text-teal-600"><Coins size={18} /></div>
            <div>
              <h2 id="buy-credits-title" className="text-sm font-black uppercase tracking-wider text-slate-900">Buy Credits</h2>
              <p className="text-[11px] text-slate-500 font-medium">For project <strong>{projectName}</strong>. Credits are valid for {quote?.creditValidityDays || 30} days from purchase.</p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {step !== 'history' ? (
              <button type="button" onClick={showHistory} className="px-2.5 py-1.5 text-[10px] font-black uppercase text-slate-600 hover:bg-slate-100 rounded-lg flex items-center gap-1 cursor-pointer"><History size={13} /> Payment history</button>
            ) : (
              <button type="button" onClick={() => setStep(quote?.billing ? 'packages' : 'billing')} className="px-2.5 py-1.5 text-[10px] font-black uppercase text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer">Back</button>
            )}
            <button type="button" onClick={handleClose} className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer" aria-label="Close"><X size={18} /></button>
          </div>
        </div>

        <div className="px-6 py-5 space-y-4 overflow-y-auto">
          {step === 'loading' && (
            <div className="py-16 flex flex-col items-center gap-2 text-slate-500 text-xs font-bold"><Loader2 className="animate-spin text-teal-600" size={22} /> Loading prices...</div>
          )}

          {step === 'billing' && (
            <section className="space-y-3">
              <div>
                <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-600">Billing details</h3>
                <p className="text-[11px] text-slate-500">Asked once. Your country decides the currency: India pays in INR, other countries in USD.</p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 text-[10px] font-black uppercase text-slate-500">Country
                  <select value={billing.country} onChange={e => setBilling({ ...billing, country: e.target.value, state: '', gstin: '' })} className={inputClass}>
                    {COUNTRIES.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
                  </select>
                </label>
                <label className="space-y-1 text-[10px] font-black uppercase text-slate-500">Billing name
                  <input value={billing.name} maxLength={120} onChange={e => setBilling({ ...billing, name: e.target.value })} className={inputClass} placeholder="Name on the invoice" />
                </label>
                <label className="space-y-1 text-[10px] font-black uppercase text-slate-500">Company (optional)
                  <input value={billing.companyName || ''} maxLength={160} onChange={e => setBilling({ ...billing, companyName: e.target.value })} className={inputClass} />
                </label>
                <label className="space-y-1 text-[10px] font-black uppercase text-slate-500">Address
                  <input value={billing.addressLine} maxLength={300} onChange={e => setBilling({ ...billing, addressLine: e.target.value })} className={inputClass} />
                </label>
                <label className="space-y-1 text-[10px] font-black uppercase text-slate-500">City
                  <input value={billing.city} maxLength={80} onChange={e => setBilling({ ...billing, city: e.target.value })} className={inputClass} />
                </label>
                <label className="space-y-1 text-[10px] font-black uppercase text-slate-500">{billing.country === 'IN' ? 'State' : 'State / region'}
                  {billing.country === 'IN' ? (
                    <select value={billing.state} onChange={e => setBilling({ ...billing, state: e.target.value })} className={inputClass}>
                      <option value="">Select state</option>
                      {INDIAN_STATES.map(s => <option key={s.code} value={s.code}>{s.name}</option>)}
                    </select>
                  ) : (
                    <input value={billing.state} maxLength={80} onChange={e => setBilling({ ...billing, state: e.target.value })} className={inputClass} />
                  )}
                </label>
                <label className="space-y-1 text-[10px] font-black uppercase text-slate-500">{billing.country === 'IN' ? 'PIN code' : 'Postal code'}
                  <input value={billing.postalCode} maxLength={20} onChange={e => setBilling({ ...billing, postalCode: e.target.value })} className={inputClass} />
                </label>
                {billing.country === 'IN' && (
                  <label className="space-y-1 text-[10px] font-black uppercase text-slate-500">GSTIN (optional, for business invoices)
                    <input value={billing.gstin || ''} maxLength={15} onChange={e => setBilling({ ...billing, gstin: e.target.value.toUpperCase() })} className={inputClass} placeholder="15-character GSTIN" />
                  </label>
                )}
              </div>
              {billingError && <p className="text-[11px] font-bold text-rose-600">{billingError}</p>}
              <div className="flex justify-end gap-2">
                {quote?.billing && <button type="button" onClick={() => setStep('packages')} className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-black uppercase text-slate-600 cursor-pointer">Cancel</button>}
                <button type="button" onClick={handleSaveBilling} disabled={savingBilling} className="px-5 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-black uppercase cursor-pointer disabled:opacity-50 flex items-center gap-1.5">
                  {savingBilling && <Loader2 size={13} className="animate-spin" />} Save and continue
                </button>
              </div>
            </section>
          )}

          {step === 'packages' && (
            <section className="space-y-4">
              {balanceBar}
              {loadError && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 font-bold flex items-center justify-between gap-2">
                  {loadError}<button type="button" onClick={load} className="underline cursor-pointer">Retry</button>
                </div>
              )}
              {quote && !quote.configured && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 font-bold">Online payment is not available yet. Please contact your AutomatiQA administrator.</div>
              )}
              {quote && (
                <>
                  <div className="flex items-center justify-between">
                    <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-600">1. Choose a package</h3>
                    {quote.billing && (
                      <button type="button" onClick={() => setStep('billing')} className="text-[10px] font-bold text-teal-700 hover:underline cursor-pointer">
                        Billing: {quote.billing.name}, {COUNTRIES.find(c => c.code === quote.billing!.country)?.name} (change)
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {quote.packages.map(pkg => {
                      const a = pkg.amounts;
                      const active = pkg.id === packageId;
                      return (
                        <button key={pkg.id} type="button" disabled={!a || creating}
                          onClick={() => { setPackageId(pkg.id); setMessage(''); if (order && order.packageId !== pkg.id) setOrder(null); }}
                          className={`text-left p-4 rounded-2xl border-2 transition-all cursor-pointer disabled:opacity-60 ${active ? 'border-teal-500 bg-teal-50/60 shadow-md' : 'border-slate-200 hover:border-teal-300'}`}>
                          <div className="text-lg font-black text-slate-900">{pkg.credits.toLocaleString('en-IN')} <span className="text-xs font-bold text-slate-500">credits</span></div>
                          {a && (
                            <>
                              <div className="mt-1 text-sm font-black text-teal-700">{formatMoney(a.totalAmount, a.currency)}</div>
                              {a.taxAmount > 0 && <div className="text-[10px] text-slate-500">{formatMoney(a.baseAmount, a.currency)} + {a.taxRatePercent}% GST</div>}
                              {a.currency === 'INR' && pkg.approxUsdTotal !== null && (
                                <div className="text-[10px] text-slate-500">≈ {formatMoney(pkg.approxUsdTotal, 'USD')}</div>
                              )}
                              <div className="mt-1 text-[10px] font-bold text-slate-400">{formatMoney(perCredit(a.totalAmount, pkg.credits), a.currency)} per credit</div>
                            </>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {currency === 'INR' && (
                    <p className="text-[10px] text-slate-500">
                      USD amount is approximate. You will be charged in INR.
                      {quote.rate.source === 'fallback' ? ' (Live exchange rate unavailable; estimate shown.)' : ` Rate updated ${formatDate(quote.rate.updatedAt)}.`}
                    </p>
                  )}
                  {currency === 'USD' && <p className="text-[10px] text-slate-500">Prices in USD at the current exchange rate. The amount is fixed when you click Pay.</p>}

                  {selected?.amounts && (
                    <div className="space-y-3 pt-1">
                      <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-600">2. Order summary</h3>
                      <div className="rounded-2xl border border-slate-200 divide-y divide-slate-100 text-xs">
                        <div className="flex justify-between px-4 py-2"><span className="text-slate-500">Package</span><span className="font-bold">{selected.name}</span></div>
                        <div className="flex justify-between px-4 py-2"><span className="text-slate-500">Credits</span><span className="font-bold">{selected.credits.toLocaleString('en-IN')} (valid {quote.creditValidityDays} days)</span></div>
                        <div className="flex justify-between px-4 py-2"><span className="text-slate-500">Base amount</span><span className="font-bold">{formatMoney(selected.amounts.baseAmount, selected.amounts.currency)}</span></div>
                        {selected.amounts.taxAmount > 0 && (
                          <div className="flex justify-between px-4 py-2"><span className="text-slate-500">GST ({selected.amounts.taxRatePercent}%)</span><span className="font-bold">{formatMoney(selected.amounts.taxAmount, selected.amounts.currency)}</span></div>
                        )}
                        <div className="flex justify-between px-4 py-2.5 bg-slate-50"><span className="font-black">Total payable</span><span className="font-black text-teal-700">{formatMoney(selected.amounts.totalAmount, selected.amounts.currency)} {selected.amounts.currency}</span></div>
                      </div>

                      <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-600">3. Pay with</h3>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        {methods.map(m => (
                          <button key={m} type="button" onClick={() => setMethod(m)} disabled={creating}
                            className={`px-3 py-2.5 rounded-xl border-2 text-xs font-black flex items-center gap-2 cursor-pointer ${method === m ? 'border-teal-500 bg-teal-50 text-teal-800' : 'border-slate-200 text-slate-700 hover:border-teal-300'}`}>
                            {METHOD_ICONS[m]} {PAYMENT_METHOD_LABELS[m]}
                          </button>
                        ))}
                      </div>
                      {order && order.status === 'CREATED' && order.packageId === selected.id && secondsLeft > 0 && (
                        <p className="text-[11px] text-slate-500 flex items-center gap-1"><Clock size={12} /> This order expires in {countdown}.</p>
                      )}
                    </div>
                  )}
                  {message && <p className="text-[11px] font-bold text-rose-600">{message}</p>}
                </>
              )}
            </section>
          )}

          {step === 'waiting' && (
            <section className="py-10 flex flex-col items-center text-center gap-3">
              <Loader2 className="animate-spin text-teal-600" size={30} />
              <h3 className="text-sm font-black text-slate-900">Waiting for payment...</h3>
              {slowConfirm ? (
                <p className="text-xs text-slate-600 max-w-md">We're confirming your payment. Credits will be added automatically. You don't need to pay again; you can close this window.</p>
              ) : (
                <p className="text-xs text-slate-600 max-w-md">Complete the payment in the payment window or your UPI app. This page updates on its own.</p>
              )}
              {order && secondsLeft > 0 && <p className="text-[11px] text-slate-500 flex items-center gap-1"><Clock size={12} /> Order expires in {countdown}</p>}
              {order && order.status === 'CREATED' && secondsLeft > 0 && (
                <button type="button" onClick={() => openCheckout(order).catch(error => toast.error(error?.message))} className="text-[11px] font-bold text-teal-700 hover:underline cursor-pointer">Open the payment window again</button>
              )}
            </section>
          )}

          {step === 'success' && order && (
            <section className="py-8 flex flex-col items-center text-center gap-3">
              <CheckCircle2 className="text-emerald-500" size={40} />
              <h3 className="text-base font-black text-slate-900">Payment successful</h3>
              <p className="text-xs text-slate-600">{order.credits.toLocaleString('en-IN')} credits were added to <strong>{order.projectName || projectName}</strong>.</p>
              {balance && <p className="text-xs text-slate-700">New balance: <strong>{balance.total.toLocaleString('en-IN')} credits</strong>{order.creditExpiresAt ? `. These credits expire on ${formatDate(order.creditExpiresAt)}.` : ''}</p>}
              <div className="flex gap-2">
                {order.invoiceNumber && (
                  <button type="button" onClick={() => handleInvoice(order.orderId)} className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-black uppercase text-slate-700 flex items-center gap-1.5 cursor-pointer"><Download size={13} /> Invoice</button>
                )}
                <button type="button" onClick={handleClose} className="px-5 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-black uppercase cursor-pointer">Done</button>
              </div>
            </section>
          )}

          {step === 'failed' && (
            <section className="py-8 flex flex-col items-center text-center gap-3">
              <XCircle className="text-rose-500" size={40} />
              <h3 className="text-base font-black text-slate-900">{order?.status === 'FLAGGED' ? 'Payment under review' : 'Payment failed'}</h3>
              <p className="text-xs text-slate-600 max-w-md">{message || 'Payment failed. No amount was charged.'}</p>
              {order?.status !== 'FLAGGED' && (
                <button type="button" onClick={startAgain} className="px-5 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-black uppercase flex items-center gap-1.5 cursor-pointer"><RefreshCw size={13} /> Retry</button>
              )}
            </section>
          )}

          {step === 'expired' && (
            <section className="py-8 flex flex-col items-center text-center gap-3">
              <Clock className="text-slate-400" size={40} />
              <h3 className="text-base font-black text-slate-900">This payment session expired</h3>
              <p className="text-xs text-slate-600">No amount was charged. Start again to get a new payment window or QR code.</p>
              <button type="button" onClick={startAgain} className="px-5 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-black uppercase flex items-center gap-1.5 cursor-pointer"><RefreshCw size={13} /> Start again</button>
            </section>
          )}

          {step === 'history' && (
            <section className="space-y-2">
              <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-600">Payment history</h3>
              {history === null ? (
                <div className="py-10 flex justify-center"><Loader2 className="animate-spin text-teal-600" size={20} /></div>
              ) : history.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">No payments yet.</p>
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded-2xl">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 text-[10px] uppercase text-slate-500">
                      <tr><th className="text-left px-3 py-2">Date</th><th className="text-left px-3 py-2">Project</th><th className="text-left px-3 py-2">Package</th><th className="text-right px-3 py-2">Amount</th><th className="text-left px-3 py-2">Status</th><th className="px-3 py-2">Invoice</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {history.map(o => (
                        <tr key={o.orderId}>
                          <td className="px-3 py-2 whitespace-nowrap">{formatDate(o.paidAt || o.createdAt)}</td>
                          <td className="px-3 py-2">{o.projectName}</td>
                          <td className="px-3 py-2">{o.packageName}</td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">{formatMoney(o.totalAmount, o.currency)} {o.currency}</td>
                          <td className="px-3 py-2"><span className={`px-2 py-0.5 rounded-full border text-[10px] font-black ${STATUS_CLASS[o.status]}`}>{STATUS_LABEL[o.status]}</span></td>
                          <td className="px-3 py-2 text-center">
                            {o.invoiceNumber ? (
                              <button type="button" onClick={() => handleInvoice(o.orderId)} className="text-teal-700 hover:underline font-bold inline-flex items-center gap-1 cursor-pointer"><Download size={12} /> {o.invoiceNumber}</button>
                            ) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </div>

        {step === 'packages' && quote?.configured && (
          <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-between gap-3">
            <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Secure payment by Razorpay. Card details never reach AutomatiQA.</p>
            <button type="button" onClick={handlePay} disabled={!selected?.amounts || !method || creating}
              className="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">
              {creating ? <Loader2 size={14} className="animate-spin" /> : <Coins size={14} />}
              {creating ? 'Creating order...' : selected?.amounts ? `Pay ${formatMoney(selected.amounts.totalAmount, selected.amounts.currency)}` : 'Pay'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default BuyCreditsModal;
