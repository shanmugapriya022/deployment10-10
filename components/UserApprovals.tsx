import React, { useCallback, useEffect, useState } from 'react';
import { Check, X, RefreshCw, Mail, Loader2, ShieldCheck, Eye } from 'lucide-react';
import { safeFetchJson } from '../services/apiUtils';

type ApprovalRequest = {
  id: string;
  email: string;
  name: string;
  companyName?: string;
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

export default function UserApprovals() {
  const [requests, setRequests] = useState<ApprovalRequest[]>([]);
  const [filter, setFilter] = useState<StatusFilter>('pending');
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [details, setDetails] = useState<ApprovalRequest | null>(null);
  const emailRequestId = new URLSearchParams(window.location.search).get('approvalRequestId') || '';
  const emailAction = new URLSearchParams(window.location.search).get('approvalAction') || '';

  const refresh = useCallback(async () => {
    setLoading(true);
    const result = await safeFetchJson<{ requests?: ApprovalRequest[] }>(`/api/admin/user-approvals?status=${filter}`);
    setLoading(false);
    if (!result.ok) { setMessage(result.error || 'Could not load registration records.'); return; }
    const loaded = result.data?.requests || [];
    setRequests(loaded);
    setMessage('');
    if (emailRequestId && loaded.some(request => request.id === emailRequestId)) setSelectedId(emailRequestId);
  }, [filter, emailRequestId]);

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

  // Mirrors the server's resend rules, so the button only appears when the
  // failed email for the request's current status can actually be resent.
  const canResend = (request: ApprovalRequest) =>
    (request.status === 'pending' && request.emailDeliveryStatus === 'failed') ||
    (request.status === 'approved' && request.confirmationEmailDeliveryStatus === 'failed') ||
    (request.status === 'rejected' && request.rejectionEmailDeliveryStatus === 'failed');

  const dateText = (value?: string) => value ? new Date(value).toLocaleString() : '—';
  const statusStyle = (status: string) => status === 'approved' ? 'bg-emerald-100 text-emerald-700' : status === 'rejected' ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-800';

  return <section className="max-w-6xl mx-auto bg-white rounded-3xl border border-slate-200 shadow-sm p-8">
    <header className="flex flex-wrap items-center justify-between gap-4 mb-6">
      <div className="flex items-center gap-3"><ShieldCheck className="text-teal-600"/><div><h1 className="text-xl font-black text-slate-900">Registration Approvals</h1><p className="text-sm text-slate-500">Review registrations and account decisions.</p></div></div>
      <div className="flex items-center gap-3">
        <select aria-label="Filter registrations by status" value={filter} onChange={event => setFilter(event.target.value as StatusFilter)} className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-bold">
          <option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="all">All statuses</option>
        </select>
        <button onClick={() => void refresh()} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border text-sm font-bold"><RefreshCw size={16}/> Refresh</button>
      </div>
    </header>
    {emailRequestId && <p className="mb-4 p-3 rounded-xl bg-teal-50 text-teal-800 text-sm">Opened from an admin email{emailAction ? ` (${emailAction} requested)` : ''}. Sign-in is required; review the registration below and confirm the action.</p>}
    {message && <p role="status" className="mb-4 text-sm text-slate-600">{message}</p>}
    {loading ? <div className="flex justify-center p-10"><Loader2 className="animate-spin"/></div> : requests.length === 0 ? <p className="py-12 text-center text-slate-500">No registrations match this filter.</p> :
      <div className="space-y-3">{requests.map(request => <article key={request.id} className={`flex flex-wrap items-center justify-between gap-4 p-4 rounded-2xl border ${selectedId === request.id ? 'border-teal-400 bg-teal-50/40' : 'border-slate-200'}`}>
        <div className="min-w-[250px] flex-1">
          <div className="flex flex-wrap items-center gap-2"><h2 className="font-bold text-slate-800">{request.name}</h2><span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${statusStyle(request.status)}`}>{request.status}</span></div>
          <p className="text-sm text-slate-600">{request.email}{request.companyName ? ` · ${request.companyName}` : ''}</p>
          <p className="text-xs text-slate-400">Registered {dateText(request.requestedAt)}{request.approvedBy ? ` · Approved by ${request.approvedBy} ${dateText(request.approvedAt)}` : ''}{request.rejectedBy ? ` · Rejected by ${request.rejectedBy} ${dateText(request.rejectedAt)}` : ''}</p>
          {request.status === 'pending' && request.emailDeliveryStatus === 'failed' && <p className="text-xs text-rose-600">Admin notification email failed.</p>}
          {request.status === 'approved' && request.confirmationEmailDeliveryStatus === 'failed' && <p className="text-xs text-rose-600">Approval email delivery failed.</p>}
          {request.status === 'rejected' && request.rejectionEmailDeliveryStatus === 'failed' && <p className="text-xs text-rose-600">Rejection email delivery failed.</p>}
        </div>
        <div className="flex gap-2">
          <button onClick={() => setDetails(details?.id === request.id ? null : request)} className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border text-xs font-bold"><Eye size={14}/> Details</button>
          {canResend(request) && <button disabled={!!working} onClick={() => void act(request, 'resend')} className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border text-xs font-bold"><Mail size={14}/> {request.status === 'approved' ? 'Resend activation email' : 'Resend email'}</button>}
          {request.status === 'pending' && <>
            <button disabled={!!working} onClick={() => void act(request, 'reject')} className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border text-xs font-bold text-red-700"><X size={14}/> Reject</button>
            <button disabled={!!working} onClick={() => void act(request, 'approve')} className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-teal-600 text-white text-xs font-bold"><Check size={14}/> Approve</button>
          </>}
        </div>
        {details?.id === request.id && <div className="basis-full border-t pt-3 text-sm text-slate-600"><p><strong>Company:</strong> {request.companyName || 'Not provided'}</p><p><strong>Registration time:</strong> {dateText(request.requestedAt)}</p>{request.rejectionReason && <p><strong>Rejection reason:</strong> {request.rejectionReason}</p>}<p><strong>Notification:</strong> {request.emailDeliveryStatus || 'unknown'}{request.confirmationEmailDeliveryStatus ? ` · Approval email ${request.confirmationEmailDeliveryStatus}` : ''}{request.rejectionEmailDeliveryStatus ? ` · Rejection email ${request.rejectionEmailDeliveryStatus}` : ''}</p></div>}
      </article>)}</div>}
  </section>;
}
