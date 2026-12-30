import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../api/client';
import {
  ShieldCheck,
  UserPlus,
  Mail,
  Lock,
  Trash2,
  Power,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';

interface ApprovedAdminItem {
  id: string;
  email: string;
  name: string;
  notes: string;
  is_active: boolean;
  added_by: string;
  has_password: boolean;
  created_at: string;
  updated_at: string;
}

export const AdminAccessManager: React.FC = () => {
  const [directAdmins, setDirectAdmins] = useState<string[]>([]);
  const [approvedAdmins, setApprovedAdmins] = useState<ApprovedAdminItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Add New Approved Admin Email form state
  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newNotes, setNewNotes] = useState('');

  // Inline password reset state for existing approved admin
  const [pwModalId, setPwModalId] = useState<string | null>(null);
  const [pwDraft, setPwDraft] = useState('');

  const loadApprovedAdmins = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getApprovedAdminEmails();
      if (Array.isArray(data.direct_admins)) setDirectAdmins(data.direct_admins);
      setApprovedAdmins(Array.isArray(data.approved_admins) ? data.approved_admins : []);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Failed to load approved administrator emails.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadApprovedAdmins();
  }, [loadApprovedAdmins]);

  const handleApproveEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEmail.trim()) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await api.addApprovedAdminEmail({
        email: newEmail.trim(),
        name: newName.trim() || undefined,
        password: newPassword.trim() || undefined,
        notes: newNotes.trim() || undefined,
      });
      setApprovedAdmins(Array.isArray(res.approved_admins) ? res.approved_admins : []);
      setFeedback({
        type: 'success',
        message:
          res.message ||
          `${newEmail.trim().toLowerCase()} approved! Ab ye email Admin Panel me login kar sakta hai.`,
      });
      setNewEmail('');
      setNewName('');
      setNewPassword('');
      setNewNotes('');
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Could not approve administrator email.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (item: ApprovedAdminItem) => {
    setActionId(item.id);
    setFeedback(null);
    try {
      const res = await api.toggleApprovedAdminEmail(item.id, !item.is_active);
      setApprovedAdmins(Array.isArray(res.approved_admins) ? res.approved_admins : []);
      setFeedback({
        type: 'success',
        message: !item.is_active
          ? `${item.email} re-approved for Admin Panel access.`
          : `${item.email} paused — ab ye email Admin Panel me login nahi kar payega.`,
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Failed to update admin email status.',
      });
    } finally {
      setActionId(null);
    }
  };

  const handleSavePassword = async (item: ApprovedAdminItem) => {
    if (pwDraft.trim().length < 6) {
      setFeedback({ type: 'error', message: 'Password kam se kam 6 characters ka hona chahiye.' });
      return;
    }
    setActionId(item.id);
    setFeedback(null);
    try {
      const res = await api.setApprovedAdminPassword(item.id, pwDraft.trim());
      setApprovedAdmins(Array.isArray(res.approved_admins) ? res.approved_admins : []);
      setPwModalId(null);
      setPwDraft('');
      setFeedback({
        type: 'success',
        message: `${item.email} ke liye login password update ho gaya.`,
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Failed to set password.',
      });
    } finally {
      setActionId(null);
    }
  };

  const handleRemove = async (item: ApprovedAdminItem) => {
    setActionId(item.id);
    setFeedback(null);
    try {
      const res = await api.deleteApprovedAdminEmail(item.id);
      setApprovedAdmins(Array.isArray(res.approved_admins) ? res.approved_admins : []);
      setFeedback({
        type: 'success',
        message: `${item.email} removed from Admin Access. Is email ka Admin login turant band kar diya gaya hai.`,
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Failed to remove admin email.',
      });
    } finally {
      setActionId(null);
    }
  };

  return (
    <div className="p-3.5 sm:p-6 lg:p-8 space-y-6 max-w-5xl mx-auto">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div className="flex items-start space-x-3">
          <div className="p-2.5 bg-blue-600/10 text-blue-700 rounded-xl border border-blue-200 shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-display font-extrabold text-slate-900 tracking-tight">
              Admin Access &amp; New Email Approval
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Sirf permanent master emails aur yahan se approved new emails hi Admin Panel me login kar sakte hain.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={loadApprovedAdmins}
          disabled={loading}
          className="min-h-[42px] px-3.5 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold rounded-xl shadow-2xs flex items-center space-x-2 transition cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-blue-600' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-semibold flex items-start space-x-2.5 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {/* Permanent Direct Super Admins Card */}
      <div className="bg-[#0F172A] bg-arch-grid text-white rounded-2xl border border-slate-800 p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center space-x-2 text-xs font-bold uppercase tracking-wider text-blue-300">
            <Lock className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>Permanent Direct Admin Emails (Locked)</span>
          </div>
          <span className="text-[11px] font-semibold text-slate-400">
            Always Authorized · Cannot Be Removed
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          {directAdmins.map((email) => (
            <div
              key={email}
              className="p-3.5 rounded-xl bg-slate-900/90 border border-slate-800 flex items-center justify-between gap-2"
            >
              <div className="flex items-center space-x-2.5 min-w-0">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span className="font-mono text-xs font-bold text-white truncate">{email}</span>
              </div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-300 shrink-0">
                Direct Access
              </span>
            </div>
          ))}
        </div>

        <p className="text-[11px] text-slate-400 leading-relaxed">
          In dono emails ke alawa koi bhi naya email bina yahan se approve kiye Admin Panel me login nahi kar sakta (chahe Google Sign-In kare ya Email/Password).
        </p>
      </div>

      {/* Add New Approved Admin Email + Approved List */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <form
          onSubmit={handleApproveEmail}
          className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-4 sm:p-6 shadow-2xs space-y-4 text-xs"
        >
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center space-x-2">
              <UserPlus className="w-4 h-4 text-blue-600" />
              <span>Approve New Admin Email</span>
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Naya email address yahan add karne par hi wo vyakti apne Google ya Password se Admin Panel login kar payega.
            </p>
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">
              New Admin Email Address *
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <Mail className="w-4 h-4" />
              </div>
              <input
                type="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="e.g. staff.examiner@gmail.com"
                className="w-full min-h-[44px] pl-9 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
              />
            </div>
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">
              Staff Name / Designation (Optional)
            </label>
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Rahul Kumar (Paper Setter)"
              className="w-full min-h-[42px] px-3.5 py-2 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
            />
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">
              Initial Login Password (Optional)
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <KeyRound className="w-4 h-4" />
              </div>
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Leave blank if they will use Google Sign-In"
                className="w-full min-h-[42px] pl-9 pr-3.5 py-2 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
              />
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
              Google Sign-In ke liye password zaroori nahi hai. Email+Password login dena ho to kam se kam 6 letters ka password dalen.
            </p>
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">
              Note (Optional)
            </label>
            <input
              type="text"
              value={newNotes}
              onChange={(e) => setNewNotes(e.target.value)}
              placeholder="e.g. Approved for SSC Mock Upload"
              className="w-full min-h-[42px] px-3.5 py-2 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
            />
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full min-h-[44px] py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-xs transition flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>{saving ? 'Approving Email...' : 'Approve & Grant Admin Login'}</span>
          </button>
        </form>

        {/* Approved Admins Directory */}
        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 p-4 sm:p-6 shadow-2xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Approved Additional Admin Emails ({approvedAdmins.length})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Jab tak yahan status Active rahega, sirf tabhi ye emails Admin Panel open kar sakte hain.
              </p>
            </div>
          </div>

          {approvedAdmins.length === 0 ? (
            <div className="p-6 rounded-xl bg-slate-50 border border-dashed border-slate-300 text-center space-y-2">
              <ShieldAlert className="w-6 h-6 text-slate-400 mx-auto" />
              <p className="text-xs font-bold text-slate-700">
                Abhi koi extra admin email approve nahi hai.
              </p>
              <p className="text-[11px] text-slate-500 max-w-md mx-auto">
                Filhal sirf permanent authorized admin accounts hi Admin Panel me login kar sakte hain.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {approvedAdmins.map((item) => {
                const busy = actionId === item.id;
                return (
                  <div
                    key={item.id}
                    className={`p-4 rounded-xl border transition space-y-3 ${
                      item.is_active
                        ? 'bg-emerald-50/30 border-emerald-200'
                        : 'bg-slate-50 border-slate-200 opacity-80'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-extrabold text-slate-900 break-all">
                            {item.email}
                          </span>
                          <span
                            className={`text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${
                              item.is_active
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-slate-200 text-slate-600'
                            }`}
                          >
                            {item.is_active ? 'Approved' : 'Paused'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 flex flex-wrap gap-x-3 gap-y-0.5">
                          {item.name && <span className="font-semibold text-slate-800">{item.name}</span>}
                          <span>
                            Auth: {item.has_password ? 'Google + Password Ready' : 'Google Sign-In Ready'}
                          </span>
                          {item.added_by && <span>Approved by: {item.added_by}</span>}
                        </div>
                        {item.notes && (
                          <p className="text-[11px] text-slate-500">{item.notes}</p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleToggle(item)}
                          disabled={busy}
                          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border flex items-center space-x-1 transition cursor-pointer disabled:opacity-50 ${
                            item.is_active
                              ? 'bg-white hover:bg-amber-50 text-amber-700 border-slate-300'
                              : 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600'
                          }`}
                        >
                          <Power className="w-3 h-3" />
                          <span>{item.is_active ? 'Pause Access' : 'Approve'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setPwModalId(pwModalId === item.id ? null : item.id);
                            setPwDraft('');
                          }}
                          disabled={busy}
                          className="px-2.5 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-[11px] font-bold flex items-center space-x-1 transition cursor-pointer disabled:opacity-50"
                        >
                          <KeyRound className="w-3 h-3" />
                          <span>{item.has_password ? 'Change Password' : 'Set Password'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleRemove(item)}
                          disabled={busy}
                          className="p-1.5 bg-white hover:bg-rose-50 text-rose-600 border border-slate-300 rounded-lg transition cursor-pointer disabled:opacity-50"
                          title="Remove & revoke admin access"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {pwModalId === item.id && (
                      <div className="pt-2.5 border-t border-slate-200 flex flex-wrap items-center gap-2">
                        <input
                          type="password"
                          value={pwDraft}
                          onChange={(e) => setPwDraft(e.target.value)}
                          placeholder="Enter new login password (min 6 chars)"
                          className="flex-1 min-w-[200px] min-h-[38px] px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => handleSavePassword(item)}
                          disabled={busy}
                          className="min-h-[38px] px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg cursor-pointer disabled:opacity-50"
                        >
                          Save Password
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPwModalId(null);
                            setPwDraft('');
                          }}
                          className="min-h-[38px] px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-lg cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
