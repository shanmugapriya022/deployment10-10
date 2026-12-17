import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, X, RefreshCw, Mail, Loader2, ShieldCheck, Search } from 'lucide-react';
import { safeFetchJson } from '../services/apiUtils';
import { formatRegistrationSource } from '../utils/registrationSource';

type ApprovalRequest = {
  id: string;
  email: string;
  name: string;
  companyName?: string;
  referralSource?: string;
  referralSourceDetail?: string;
  status: 'pending' | 'approved' | 'rejected' | string;
  requestedAt: string;
  approvedAt?: string;
  rejectedAt?: string;
  approvedBy?: string;
  rejectedBy?: string;
  rejectionReason?: string;
  emailDeliveryStatus?: string;
  confirmationEmailDeliveryStatus?: string;
  rejectionEmailDeliveryStatus?: string;
};

type StatusFilter = 'all' | 'pending' | 'approved' | 'rejected';

const FILTERS: { id: StatusFilter; label: string }[] = [
  { id: 'all', label: 'All users' },
  { id: 'pending', label: 'Pending' },
  { id: 'approved', label: 'Approved' },
  { id: 'rejected', label: 'Rejected' }
];

const dateText = (value?: string) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : '—';
};
const statusStyle = (status: string) => status === 'approved' ? 'bg-emerald-100 text-emerald-700' : status === 'rejected' ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-800';

// Mirrors the server's resend rules, so the button only appears when the
// failed email for the request's current status can actually be resent.
const failedEmail = (request: ApprovalRequest): string => {
  if (request.status === 'pending' && request.emailDeliveryStatus === 'failed') return 'Admin notification email failed.';
  if (request.status === 'approved' && request.confirmationEmailDeliveryStatus === 'failed') return 'Approval email delivery failed.';
  if (request.status === 'rejected' && request.rejectionEmailDeliveryStatus === 'failed') return 'Rejection email delivery failed.';
  return '';
};

export default function UserApprovals() {
  const [requests, setRequests] = useState<ApprovalRequest[]>([]);
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const emailRequestId = new URLSearchParams(window.location.search).get('approvalRequestId') || '';
  const emailAction = new URLSearchParams(window.location.search).get('approvalAction') || '';

  const refresh = useCallback(async () => {
    setLoading(true);
    const result = await safeFetchJson<{ requests?: ApprovalRequest[] }>('/api/admin/user-approvals?status=all');
    setLoading(false);
    if (!result.ok) { setMessage(result.error || 'Could not load registration records.'); return; }
    setRequests(result.data?.requests || []);
    setMessage('');
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const act = async (request: ApprovalRequest, action: 'approve' | 'reject' | 'resend') => {
    let reason = '';
    if (action === 'reject') {
      const answer = window.prompt(`Optional rejection reason for ${request.email}:`);
      if (answer === null) return;
      reason = answer.trim();
      if (!window.confirm(`Reject registration for ${request.email}?`)) return;
    }
    setWorking(request.id);
    setMessage('');
    const result = await safeFetchJson<{ message?: string }>('/api/admin/user-approvals/action', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: request.email, action, reason })
    });
    setWorking(null);
    const outcome = result.ok ? (result.data?.message || 'Request updated.') : (result.error || 'Could not update request.');
    // Refresh after every successful action (including a resend) so delivery
    // status labels and buttons reflect the server state, then show the outcome.
    if (result.ok) await refresh();
    setMessage(outcome);
  };

  const countFor = (status: StatusFilter) => status === 'all' ? requests.length : requests.filter(request => request.status === status).length;

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return requests
      .filter(request => filter === 'all' || request.status === filter)
      .filter(request => !term || [request.name, request.email, request.companyName, formatRegistrationSource(request.referralSource, request.referralSourceDetail)]
        .some(value => String(value || '').toLowerCase().includes(term)))
      // The request opened from an email comes first, then those waiting for a decision.
      .sort((a, b) => Number(b.id === emailRequestId) - Number(a.id === emailRequestId)
        || Number(b.status === 'pending') - Number(a.status === 'pending'));
  }, [requests, filter, search, emailRequestId]);

  const headClass = 'px-4 py-3 text-left text-xs font-bold text-slate-500 whitespace-nowrap';

  return <section className="w-full bg-white rounded-3xl border border-slate-200 shadow-sm p-8">
    <header className="flex flex-wrap items-center justify-between gap-4 mb-6">
      <div className="flex items-center gap-3"><ShieldCheck className="text-teal-600"/><div><h1 className="text-xl font-black text-slate-900">User Registration Approval</h1><p className="text-sm text-slate-500">Everyone who registered, their status, and how they know about AutomatiQA.</p></div></div>
      <button disabled={loading} onClick={() => void refresh()} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border text-sm font-bold disabled:opacity-50"><RefreshCw size={16} className={loading ? 'animate-spin' : ''}/> Refresh</button>
    </header>

    <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by status">
        {FILTERS.map(item => <button key={item.id} aria-pressed={filter === item.id} onClick={() => setFilter(item.id)} className={`px-4 py-2 rounded-xl border text-sm font-bold ${filter === item.id ? 'border-teal-600 bg-teal-600 text-white' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{item.label} ({countFor(item.id)})</button>)}
      </div>
      <div className="relative w-full sm:w-72">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"/>
        <input aria-label="Search users" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search name, email, company" className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:border-teal-500"/>
      </div>
    </div>

    {emailRequestId && <p className="mb-4 p-3 rounded-xl bg-teal-50 text-teal-800 text-sm">Opened from an admin email{emailAction ? ` (${emailAction} requested)` : ''}. Review the highlighted registration and confirm the action.</p>}
    {message && <p role="status" className="mb-4 text-sm font-semibold text-slate-700">{message}</p>}

    {loading && requests.length === 0 ? <div className="flex justify-center p-10"><Loader2 className="animate-spin"/></div> : visible.length === 0 ? <p className="py-12 text-center text-slate-500">No users match.</p> :
      <div className="overflow-x-auto rounded-2xl border border-slate-200">
        <table className="w-full min-w-[960px] text-sm">
          <thead className="bg-slate-50 border-b border-slate-200"><tr>
            <th className={headClass}>User</th><th className={headClass}>Company</th><th className={headClass}>How they know AutomatiQA</th><th className={headClass}>Registered</th><th className={headClass}>Status</th><th className={headClass}>Action</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">{visible.map(request => {
            const source = formatRegistrationSource(request.referralSource, request.referralSourceDetail);
            const emailProblem = failedEmail(request);
            return <tr key={request.id} className={`align-top ${emailRequestId === request.id ? 'bg-teal-50' : ''}`}>
              <td className="px-4 py-3"><p className="font-bold text-slate-800">{request.name}</p><p className="text-slate-500 break-all">{request.email}</p></td>
              <td className="px-4 py-3 text-slate-600">{request.companyName || '—'}</td>
              <td className={`px-4 py-3 break-words max-w-[240px] ${source ? 'text-slate-700' : 'text-slate-400'}`}>{source || 'Not recorded'}</td>
              <td className="px-4 py-3 text-slate-600 whitespace-nowrap">{dateText(request.requestedAt)}</td>
              <td className="px-4 py-3">
                <span className={`inline-block px-2.5 py-1 rounded-full text-xs font-bold capitalize ${statusStyle(request.status)}`}>{request.status.replace(/_/g, ' ')}</span>
                {request.status === 'approved' && request.approvedBy && <p className="mt-1 text-xs text-slate-500">by {request.approvedBy}<br/>{dateText(request.approvedAt)}</p>}
                {request.status === 'rejected' && request.rejectedBy && <p className="mt-1 text-xs text-slate-500">by {request.rejectedBy}<br/>{dateText(request.rejectedAt)}</p>}
                {request.status === 'rejected' && request.rejectionReason && <p className="mt-1 text-xs text-slate-500 break-words max-w-[240px]">Reason: {request.rejectionReason}</p>}
                {emailProblem && <p className="mt-1 text-xs text-rose-600">{emailProblem}</p>}
              </td>
              <td className="px-4 py-3"><div className="flex flex-wrap gap-2">
                {request.status === 'pending' && <>
                  <button disabled={!!working} onClick={() => void act(request, 'approve')} className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-teal-600 text-white text-xs font-bold disabled:opacity-50"><Check size={14}/> Approve</button>
                  <button disabled={!!working} onClick={() => void act(request, 'reject')} className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border text-xs font-bold text-red-700 disabled:opacity-50"><X size={14}/> Reject</button>
                </>}
                {emailProblem && <button disabled={!!working} onClick={() => void act(request, 'resend')} className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border text-xs font-bold disabled:opacity-50"><Mail size={14}/> {request.status === 'approved' ? 'Resend activation email' : 'Resend email'}</button>}
                {request.status !== 'pending' && !emailProblem && <span className="text-slate-400">—</span>}
              </div></td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
  </section>;
}
