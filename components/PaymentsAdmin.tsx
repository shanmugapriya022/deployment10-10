import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, CreditCard, Download, Loader2, Package, RefreshCw, Save, Settings } from 'lucide-react';
import { safeFetchJson } from '../services/apiUtils';
import { downloadInvoicePdf } from '../utils/invoicePdf';
import { getInvoice } from '../services/creditPaymentsClient';
import {
  CreditPackage, INDIAN_STATES, PAYMENT_METHOD_LABELS, PaymentMethod, PaymentSettings, formatMoney, packageError, settingsError
} from '../utils/paymentPricing';

type Tab = 'orders' | 'packages' | 'settings';
const STATUSES = ['', 'CREATED', 'PAID', 'FAILED', 'EXPIRED', 'FLAGGED'];
const formatDate = (timestamp?: number) => (timestamp
  ? new Date(timestamp).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  : '');
const rupees = (paise: number) => (paise / 100).toString();
const toMinor = (value: string) => Math.round(Number(value) * 100);

const PaymentsAdmin: React.FC = () => {
  const [tab, setTab] = useState<Tab>('orders');
  const [orders, setOrders] = useState<any[] | null>(null);
  const [filters, setFilters] = useState({ status: '', currency: '', method: '', attention: false });
  const [events, setEvents] = useState<{ orderId: string; list: any[] } | null>(null);
  const [packages, setPackages] = useState<CreditPackage[]>([]);
  const [settings, setSettings] = useState<PaymentSettings | null>(null);
  const [config, setConfig] = useState<{ configured: boolean; mode: string } | null>(null);
  const [saving, setSaving] = useState('');
  const [reconciling, setReconciling] = useState(false);

  const loadOrders = useCallback(async () => {
    setOrders(null);
    const query = new URLSearchParams();
    if (filters.status) query.set('status', filters.status);
    if (filters.currency) query.set('currency', filters.currency);
    if (filters.method) query.set('method', filters.method);
    if (filters.attention) query.set('attention', 'true');
    const result = await safeFetchJson<any>(`/api/payments/admin/orders?${query}`);
    if (!result.ok) { toast.error(result.error || 'Orders could not be loaded.'); setOrders([]); return; }
    setOrders(result.data.orders || []);
  }, [filters]);

  const loadPackages = useCallback(async () => {
    const result = await safeFetchJson<any>('/api/payments/admin/packages');
    if (!result.ok) { toast.error(result.error || 'Packages could not be loaded.'); return; }
    setPackages(result.data.packages || []);
    setSettings(result.data.settings || null);
  }, []);

  useEffect(() => { loadOrders(); }, [loadOrders]);
  useEffect(() => {
    loadPackages();
    safeFetchJson<any>('/api/payments/config').then(r => r.ok && setConfig({ configured: r.data.configured, mode: r.data.mode }));
  }, [loadPackages]);

  const showEvents = async (orderId: string) => {
    if (events?.orderId === orderId) { setEvents(null); return; }
    const result = await safeFetchJson<any>(`/api/payments/admin/orders/${encodeURIComponent(orderId)}/events`);
    setEvents({ orderId, list: result.ok ? result.data.events || [] : [] });
  };

  const markRefundHandled = async (orderId: string) => {
    const note = window.prompt('Note for the record (for example the Razorpay refund ID):', '');
    if (note === null) return;
    const result = await safeFetchJson<any>(`/api/payments/admin/orders/${encodeURIComponent(orderId)}/refund-handled`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note })
    });
    if (result.ok) { toast.success('Marked as handled.'); loadOrders(); } else toast.error(result.error || 'Could not update the order.');
  };

  const reconcile = async () => {
    setReconciling(true);
    const result = await safeFetchJson<any>('/api/payments/reconcile', { method: 'POST' });
    setReconciling(false);
    if (result.ok) { toast.success(`Checked ${result.data.checked} unpaid order(s) with Razorpay.`); loadOrders(); } else toast.error(result.error || 'Check failed.');
  };

  const savePackage = async (pkg: CreditPackage) => {
    const error = packageError(pkg);
    if (error) { toast.error(error); return; }
    setSaving(pkg.id);
    const result = await safeFetchJson<any>(`/api/payments/admin/packages/${encodeURIComponent(pkg.id)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ package: pkg })
    });
    setSaving('');
    if (result.ok) { toast.success(`${pkg.name} saved.`); loadPackages(); } else toast.error(result.error || 'Could not save the package.');
  };

  const saveSettings = async () => {
    if (!settings) return;
    const error = settingsError(settings);
    if (error) { toast.error(error); return; }
    setSaving('settings');
    const result = await safeFetchJson<any>('/api/payments/admin/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings })
    });
    setSaving('');
    if (result.ok) { toast.success('Payment settings saved.'); setSettings(result.data.settings); } else toast.error(result.error || 'Could not save the settings.');
  };

  const updatePackage = (index: number, patch: Partial<CreditPackage>) =>
    setPackages(list => list.map((p, i) => (i === index ? { ...p, ...patch } : p)));

  const input = 'px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-800 focus:outline-none focus:border-teal-500';
  const attentionCount = (orders || []).filter(o => o.status === 'FLAGGED' || (o.refundNeeded && !o.refundResolvedAt)).length;

  return (
    <div className="space-y-6 pb-16">
      <div className="bg-slate-900 rounded-[2rem] p-6 text-white flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-white/10 flex items-center justify-center text-[#00E1C5]"><CreditCard size={20} /></div>
          <div>
            <h1 className="text-lg font-black">Payments</h1>
            <p className="text-xs text-slate-400">Credit package orders, prices and GST settings.</p>
          </div>
        </div>
        {config && (
          <span className={`px-3 py-1 rounded-full text-[11px] font-black border ${!config.configured ? 'bg-rose-500/20 border-rose-400/40 text-rose-200' : config.mode === 'live' ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200' : 'bg-amber-500/20 border-amber-400/40 text-amber-200'}`}>
            {!config.configured ? 'Razorpay not configured' : config.mode === 'live' ? 'LIVE mode' : 'TEST mode'}
          </span>
        )}
      </div>

      <div className="flex gap-2">
        {([['orders', 'Orders', CreditCard], ['packages', 'Packages', Package], ['settings', 'GST & invoice settings', Settings]] as const).map(([id, label, Icon]) => (
          <button key={id} type="button" onClick={() => setTab(id)} className={`px-4 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 cursor-pointer border ${tab === id ? 'bg-teal-600 text-white border-teal-600' : 'bg-white text-slate-600 border-slate-200 hover:border-teal-300'}`}>
            <Icon size={14} /> {label}
          </button>
        ))}
      </div>

      {tab === 'orders' && (
        <div className="bg-white rounded-3xl border border-slate-200 p-5 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <select value={filters.status} onChange={e => setFilters({ ...filters, status: e.target.value })} className={input}>
              {STATUSES.map(s => <option key={s} value={s}>{s || 'All statuses'}</option>)}
            </select>
            <select value={filters.currency} onChange={e => setFilters({ ...filters, currency: e.target.value })} className={input}>
              <option value="">All currencies</option><option value="INR">INR</option><option value="USD">USD</option>
            </select>
            <select value={filters.method} onChange={e => setFilters({ ...filters, method: e.target.value })} className={input}>
              <option value="">All methods</option>
              {Object.entries(PAYMENT_METHOD_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <label className="flex items-center gap-1.5 text-xs font-bold text-slate-600">
              <input type="checkbox" checked={filters.attention} onChange={e => setFilters({ ...filters, attention: e.target.checked })} /> Flagged / refund needed only
            </label>
            <div className="flex-1" />
            <button type="button" onClick={reconcile} disabled={reconciling} className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-black text-slate-700 flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
              <RefreshCw size={13} className={reconciling ? 'animate-spin' : ''} /> Check unpaid orders with Razorpay
            </button>
          </div>
          {attentionCount > 0 && !filters.attention && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs font-bold text-rose-800 flex items-center gap-2">
              <AlertTriangle size={14} /> {attentionCount} order(s) need attention (flagged or refund needed).
            </div>
          )}
          {orders === null ? (
            <div className="py-10 flex justify-center"><Loader2 className="animate-spin text-teal-600" /></div>
          ) : orders.length === 0 ? (
            <p className="text-xs text-slate-500 text-center py-8">No orders.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500">
                  <tr>
                    <th className="text-left px-3 py-2">Created</th><th className="text-left px-3 py-2">Customer</th><th className="text-left px-3 py-2">Project</th>
                    <th className="text-left px-3 py-2">Package</th><th className="text-right px-3 py-2">Total</th><th className="text-left px-3 py-2">Method</th>
                    <th className="text-left px-3 py-2">Status</th><th className="text-left px-3 py-2">Payment / invoice</th><th className="px-3 py-2"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {orders.map(o => (
                    <React.Fragment key={o.orderId}>
                      <tr className={o.status === 'FLAGGED' || (o.refundNeeded && !o.refundResolvedAt) ? 'bg-rose-50/50' : ''}>
                        <td className="px-3 py-2 whitespace-nowrap">{formatDate(o.createdAt)}</td>
                        <td className="px-3 py-2">{o.userName}<div className="text-[10px] text-slate-500">{o.userEmail} · {o.billingCountry}</div></td>
                        <td className="px-3 py-2">{o.projectName}</td>
                        <td className="px-3 py-2">{o.packageName}</td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">{formatMoney(o.totalAmount, o.currency)} {o.currency}</td>
                        <td className="px-3 py-2">{PAYMENT_METHOD_LABELS[o.paymentMethod as PaymentMethod] || o.paymentMethod}</td>
                        <td className="px-3 py-2">
                          <span className="font-black">{o.status}</span>
                          {o.flagReason && <div className="text-[10px] text-rose-700">{o.flagReason}</div>}
                          {o.refundNeeded && <div className="text-[10px] text-rose-700">{o.refundResolvedAt ? 'Extra payment refunded' : `Refund needed: ${(o.extraPaymentIds || []).join(', ')}`}</div>}
                          {o.paidAfterExpiry && <div className="text-[10px] text-amber-700">Paid after expiry</div>}
                        </td>
                        <td className="px-3 py-2 text-[10px]">
                          {o.paymentId && <div>{o.paymentId}</div>}
                          {o.invoiceNumber && (
                            <button type="button" onClick={async () => { try { await downloadInvoicePdf(await getInvoice(o.orderId)); } catch (e: any) { toast.error(e?.message); } }} className="text-teal-700 font-bold hover:underline inline-flex items-center gap-1 cursor-pointer">
                              <Download size={11} /> {o.invoiceNumber}
                            </button>
                          )}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-right space-x-2">
                          <button type="button" onClick={() => showEvents(o.orderId)} className="text-[10px] font-bold text-slate-600 hover:underline cursor-pointer">History</button>
                          {o.refundNeeded && !o.refundResolvedAt && (
                            <button type="button" onClick={() => markRefundHandled(o.orderId)} className="text-[10px] font-bold text-rose-700 hover:underline cursor-pointer">Mark refunded</button>
                          )}
                        </td>
                      </tr>
                      {events?.orderId === o.orderId && (
                        <tr><td colSpan={9} className="px-3 py-2 bg-slate-50">
                          {events.list.length === 0 ? <span className="text-slate-500">No status changes recorded.</span> : (
                            <ul className="space-y-0.5 text-[11px]">
                              {events.list.map((e, i) => <li key={i}>{formatDate(e.at)}: {e.from || 'new'} → {e.to} by {e.by}{e.reason ? ` (${e.reason})` : ''}</li>)}
                            </ul>
                          )}
                        </td></tr>
                      )}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'packages' && (
        <div className="bg-white rounded-3xl border border-slate-200 p-5 space-y-4">
          <p className="text-xs text-slate-500">INR prices are before GST when GST is exclusive. The USD price is used only when live USD pricing is off or no exchange rate is available. Turning a package off hides it; past orders are not changed.</p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase text-slate-500">
                <tr><th className="text-left px-2 py-2">ID</th><th className="text-left px-2 py-2">Name</th><th className="text-left px-2 py-2">Credits</th><th className="text-left px-2 py-2">Price ₹</th><th className="text-left px-2 py-2">Price $</th><th className="text-left px-2 py-2">Order</th><th className="text-left px-2 py-2">Active</th><th></th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {packages.map((p, i) => (
                  <tr key={i}>
                    <td className="px-2 py-2">{(p as any).isNew ? <input value={p.id} onChange={e => updatePackage(i, { id: e.target.value.toLowerCase() })} className={`${input} w-28`} placeholder="credits-250" /> : <span className="font-mono">{p.id}</span>}</td>
                    <td className="px-2 py-2"><input value={p.name} onChange={e => updatePackage(i, { name: e.target.value })} className={`${input} w-32`} /></td>
                    <td className="px-2 py-2"><input type="number" value={p.credits} onChange={e => updatePackage(i, { credits: Number(e.target.value) })} className={`${input} w-20`} /></td>
                    <td className="px-2 py-2"><input type="number" step="0.01" value={rupees(p.priceINR)} onChange={e => updatePackage(i, { priceINR: toMinor(e.target.value) })} className={`${input} w-24`} /></td>
                    <td className="px-2 py-2"><input type="number" step="0.01" value={rupees(p.priceUSD)} onChange={e => updatePackage(i, { priceUSD: toMinor(e.target.value) })} className={`${input} w-24`} /></td>
                    <td className="px-2 py-2"><input type="number" value={p.sortOrder} onChange={e => updatePackage(i, { sortOrder: Number(e.target.value) })} className={`${input} w-14`} /></td>
                    <td className="px-2 py-2"><input type="checkbox" checked={p.active} onChange={e => updatePackage(i, { active: e.target.checked })} /></td>
                    <td className="px-2 py-2 text-right">
                      <button type="button" onClick={() => savePackage({ id: p.id, name: p.name, credits: p.credits, priceINR: p.priceINR, priceUSD: p.priceUSD, active: p.active, sortOrder: p.sortOrder })} disabled={saving === p.id} className="px-3 py-1.5 bg-teal-600 text-white rounded-lg text-[11px] font-black flex items-center gap-1 cursor-pointer disabled:opacity-50">
                        {saving === p.id ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />} Save
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" onClick={() => setPackages(list => [...list, { id: '', name: '', credits: 100, priceINR: 250000, priceUSD: 2707, active: false, sortOrder: list.length + 1, isNew: true } as any])} className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-black text-slate-700 cursor-pointer">+ Add package</button>
        </div>
      )}

      {tab === 'settings' && settings && (
        <div className="bg-white rounded-3xl border border-slate-200 p-5 space-y-4 max-w-3xl">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <label className="space-y-1 font-bold text-slate-600">GST rate (%)
              <input type="number" value={settings.gstRatePercent} onChange={e => setSettings({ ...settings, gstRatePercent: Number(e.target.value) })} className={`${input} w-full`} />
            </label>
            <label className="space-y-1 font-bold text-slate-600">INR prices are
              <select value={settings.gstInclusive ? 'inclusive' : 'exclusive'} onChange={e => setSettings({ ...settings, gstInclusive: e.target.value === 'inclusive' })} className={`${input} w-full`}>
                <option value="exclusive">Exclusive of GST (GST added at checkout)</option>
                <option value="inclusive">Inclusive of GST</option>
              </select>
            </label>
            <label className="space-y-1 font-bold text-slate-600">GST on USD (international) payments
              <select value={settings.applyGstToUsd ? 'yes' : 'no'} onChange={e => setSettings({ ...settings, applyGstToUsd: e.target.value === 'yes' })} className={`${input} w-full`}>
                <option value="no">No GST (default; confirm with the accountant)</option>
                <option value="yes">Apply GST</option>
              </select>
            </label>
            <label className="space-y-1 font-bold text-slate-600">USD prices
              <select value={settings.usdPricing} onChange={e => setSettings({ ...settings, usdPricing: e.target.value as 'live' | 'fixed' })} className={`${input} w-full`}>
                <option value="live">Live: INR price at the latest exchange rate</option>
                <option value="fixed">Fixed: the USD price set on each package</option>
              </select>
            </label>
            <label className="space-y-1 font-bold text-slate-600">Fallback rate (₹ per $1, if no live rate)
              <input type="number" step="0.01" value={settings.fallbackInrPerUsd} onChange={e => setSettings({ ...settings, fallbackInrPerUsd: Number(e.target.value) })} className={`${input} w-full`} />
            </label>
            <label className="space-y-1 font-bold text-slate-600">Order expires after (minutes)
              <input type="number" value={settings.orderExpiryMinutes} onChange={e => setSettings({ ...settings, orderExpiryMinutes: Number(e.target.value) })} className={`${input} w-full`} />
            </label>
            <label className="space-y-1 font-bold text-slate-600">Purchased credits valid for (days)
              <input type="number" value={settings.creditValidityDays} onChange={e => setSettings({ ...settings, creditValidityDays: Number(e.target.value) })} className={`${input} w-full`} />
            </label>
            <label className="space-y-1 font-bold text-slate-600">Invoice number prefix
              <input value={settings.invoicePrefix} onChange={e => setSettings({ ...settings, invoicePrefix: e.target.value.toUpperCase() })} className={`${input} w-full`} />
            </label>
            <label className="space-y-1 font-bold text-slate-600">Company name (on invoices)
              <input value={settings.companyName} onChange={e => setSettings({ ...settings, companyName: e.target.value })} className={`${input} w-full`} />
            </label>
            <label className="space-y-1 font-bold text-slate-600">Company GSTIN
              <input value={settings.companyGstin} onChange={e => setSettings({ ...settings, companyGstin: e.target.value.toUpperCase() })} className={`${input} w-full`} />
            </label>
            <label className="space-y-1 font-bold text-slate-600 sm:col-span-2">Company address
              <textarea value={settings.companyAddress} onChange={e => setSettings({ ...settings, companyAddress: e.target.value })} rows={2} className={`${input} w-full`} />
            </label>
            <label className="space-y-1 font-bold text-slate-600">Company state (for CGST/SGST or IGST)
              <select value={settings.companyStateCode} onChange={e => setSettings({ ...settings, companyStateCode: e.target.value })} className={`${input} w-full`}>
                {INDIAN_STATES.map(s => <option key={s.code} value={s.code}>{s.name} ({s.code})</option>)}
              </select>
            </label>
          </div>
          <button type="button" onClick={saveSettings} disabled={saving === 'settings'} className="px-5 py-2 bg-teal-600 text-white rounded-xl text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
            {saving === 'settings' ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Save settings
          </button>
        </div>
      )}
    </div>
  );
};

export default PaymentsAdmin;
