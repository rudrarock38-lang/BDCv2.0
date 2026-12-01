import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import { firebaseConfig } from '../../lib/firebase';
import { googleSignIn, getGoogleAccessToken } from '../../lib/googleAuth';
import { sendGmail, buildOtpEmailHtml } from '../../lib/gmail';
import {
  Mail,
  CheckCircle2,
  AlertCircle,
  Send,
  ShieldCheck,
  RefreshCw,
  KeyRound,
  HelpCircle,
  Save,
  Check
} from 'lucide-react';

export const GmailManager: React.FC = () => {
  const [status, setStatus] = useState<{ connected: boolean; senderEmail: string; scope: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [testRecipient, setTestRecipient] = useState('');
  const [testSending, setTestSending] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);

  const [smtpHost, setSmtpHost] = useState('smtp.gmail.com');
  const [smtpPort, setSmtpPort] = useState('587');
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPass, setSmtpPass] = useState('');
  const [hasStoredPassword, setHasStoredPassword] = useState(false);
  const [savingSmtp, setSavingSmtp] = useState(false);
  const [smtpSavedMsg, setSmtpSavedMsg] = useState<string | null>(null);

  const fetchStatus = async () => {
    setLoading(true);
    try {
      const data = await api.getGmailStatus();
      setStatus(data);
      if (data?.senderEmail && !testRecipient) {
        setTestRecipient(data.senderEmail);
      }

      const conf = await api.getGmailConfig();
      if (conf.smtp_host) setSmtpHost(conf.smtp_host);
      if (conf.smtp_port) setSmtpPort(conf.smtp_port);
      if (conf.smtp_user) {
        setSmtpUser(conf.smtp_user);
        if (!testRecipient) setTestRecipient(conf.smtp_user);
      }
      setHasStoredPassword(Boolean(conf.has_password));
    } catch (err) {
      console.warn('Failed to fetch Gmail status', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchStatus();
  }, []);

  const handleConnectGmail = async () => {
    setConnecting(true);
    setTestResult(null);
    try {
      const res = await googleSignIn();
      if (res?.user) {
        if (res.user.email) {
          setTestRecipient(res.user.email);
        }
        await fetchStatus();
        setTestResult({
          success: true,
          message: `Successfully connected Google Workspace account: ${res.user.email}. System can now dispatch live OTP emails!`
        });
      }
    } catch (err: any) {
      setTestResult({
        success: false,
        message: err?.message || 'Google Workspace OAuth authorization cancelled or unavailable. You can configure Gmail SMTP below.'
      });
    } finally {
      setConnecting(false);
    }
  };

  const handleSaveSmtpConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSmtp(true);
    setSmtpSavedMsg(null);
    setTestResult(null);
    try {
      await api.saveGmailConfig({
        smtp_host: smtpHost,
        smtp_port: smtpPort,
        smtp_user: smtpUser,
        smtp_pass: smtpPass
      });
      setSmtpSavedMsg('Gmail mailer credentials saved! Real emails will now be sent directly to recipient inboxes.');
      setHasStoredPassword(true);
      setSmtpPass('');
      await fetchStatus();
    } catch (err: any) {
      setTestResult({
        success: false,
        message: err.message || 'Failed to save mailer configuration'
      });
    } finally {
      setSavingSmtp(false);
    }
  };

  const handleSendTestEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testRecipient.trim()) return;

    setTestSending(true);
    setTestResult(null);

    try {
      const token = await getGoogleAccessToken();
      const res = await api.testSendGmail(testRecipient.trim(), token || undefined);
      setTestResult({
        success: res.success,
        message: res.message
      });
    } catch (err: any) {
      try {
        const token = await getGoogleAccessToken();
        if (token && token.startsWith('ya29.')) {
          const directRes = await sendGmail({
            to: testRecipient.trim(),
            subject: 'Pariksha CBT - Gmail API Direct Dispatch Test',
            htmlBody: buildOtpEmailHtml({
              role: 'admin',
              recipientName: 'Administrator',
              otpCode: Math.floor(100000 + Math.random() * 900000).toString()
            }),
            token
          });
          setTestResult({
            success: true,
            message: `Live email delivered directly via Gmail API to ${testRecipient.trim()} (Message ID: ${directRes.id})!`
          });
        } else {
          throw err;
        }
      } catch (innerErr: any) {
        setTestResult({
          success: false,
          message: innerErr.message || err.message || 'Could not dispatch test email. Please configure your Gmail SMTP App Password or authorize Google Workspace first.'
        });
      }
    } finally {
      setTestSending(false);
    }
  };

  return (
    <div className="p-3.5 sm:p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <div className="flex items-center space-x-2.5">
            <div className="w-10 h-10 rounded-xl bg-red-50 text-red-600 border border-red-200 flex items-center justify-center font-bold">
              <Mail className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                Gmail Mailer & OTP Dispatcher
              </h1>
              <p className="text-xs text-slate-600">
                Official Google Workspace Gmail API & SMTP Mailer for Real Email Delivery
              </p>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={fetchStatus}
          disabled={loading}
          className="self-start sm:self-auto px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-bold rounded-xl shadow-2xs flex items-center space-x-2 transition cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-blue-600' : ''}`} />
          <span>Refresh Status</span>
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-2">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
            API Service
          </span>
          <div className="flex items-center space-x-2">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse"></span>
            <span className="font-bold text-sm text-slate-900">Google Workspace Gmail</span>
          </div>
          <p className="text-xs text-slate-500">
            Project: <strong className="font-mono text-slate-700">{firebaseConfig.projectId}</strong>
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-2">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
            Delivery Protocol
          </span>
          <div className="flex items-center space-x-2">
            <ShieldCheck className="w-4 h-4 text-purple-600" />
            <span className="font-bold text-sm text-slate-900">
              {hasStoredPassword ? 'Direct Gmail SMTP Active' : 'Google OAuth / Mail Relay'}
            </span>
          </div>
          <p className="text-xs text-slate-500">
            {hasStoredPassword ? 'Real Email Delivery Active' : 'Configure SMTP or OAuth Below'}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-2 min-w-0">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
            Sender Mailbox
          </span>
          <div className="flex items-center space-x-2 min-w-0">
            <Mail className="w-4 h-4 text-red-600 shrink-0" />
            <span className="font-mono font-bold text-xs text-slate-900 truncate min-w-0">
              {status?.senderEmail || smtpUser || 'Not Configured'}
            </span>
          </div>
          <p className="text-xs text-slate-500">
            Student & Examiner notifications are sent from this address.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-6 shadow-xs space-y-5">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center space-x-2">
              <KeyRound className="w-4 h-4 text-purple-600" />
              <span>Direct Gmail Mailer Setup (Real Email Delivery)</span>
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Configure your Gmail sender so verification codes and marksheets actually land in candidate & admin inboxes.
            </p>
          </div>

          {smtpSavedMsg && (
            <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-start space-x-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <div className="font-semibold leading-relaxed">{smtpSavedMsg}</div>
            </div>
          )}

          <form onSubmit={handleSaveSmtpConfig} className="space-y-3.5 text-xs">
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Sender Gmail Address *
              </label>
              <input
                type="email"
                required
                value={smtpUser}
                onChange={(e) => setSmtpUser(e.target.value)}
                placeholder="Enter sender Gmail address"
                className="w-full px-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl font-medium text-slate-900 focus:ring-2 focus:ring-purple-500 focus:outline-hidden transition"
              />
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1">
                <label className="block font-bold text-slate-700">
                  Google App Password (16 characters)
                </label>
                {hasStoredPassword && (
                  <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200 flex items-center space-x-1">
                    <Check className="w-3 h-3" />
                    <span>Password Active</span>
                  </span>
                )}
              </div>
              <input
                type="password"
                value={smtpPass}
                onChange={(e) => setSmtpPass(e.target.value)}
                placeholder={hasStoredPassword ? '•••••••••••••••• (Leave blank to keep current)' : 'Enter 16-char Google App Password'}
                className="w-full px-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl font-mono text-slate-900 focus:ring-2 focus:ring-purple-500 focus:outline-hidden transition"
              />
              <div className="mt-1.5 p-2 rounded-lg bg-blue-50 border border-blue-200 text-[11px] text-blue-900 flex items-start space-x-1.5">
                <HelpCircle className="w-3.5 h-3.5 text-blue-600 shrink-0 mt-0.5" />
                <span>
                  How to generate: Google Account → Security → 2-Step Verification → <strong>App passwords</strong> → Name it "Pariksha CBT" and copy the 16 letters.
                </span>
              </div>
            </div>

            <button
              type="submit"
              disabled={savingSmtp}
              className="w-full py-2.5 px-4 bg-purple-700 hover:bg-purple-800 active:bg-purple-900 text-white font-bold text-xs rounded-xl shadow-xs transition flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              <span>{savingSmtp ? 'Saving Configuration...' : 'Save Gmail Mailer Credentials'}</span>
            </button>
          </form>

          <div className="pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={handleConnectGmail}
              disabled={connecting}
              className="w-full py-2 px-3 bg-slate-50 hover:bg-slate-100 text-slate-700 font-semibold text-xs rounded-xl border border-slate-200 transition flex items-center justify-center space-x-2 cursor-pointer"
            >
              <Mail className="w-3.5 h-3.5 text-red-500" />
              <span>{connecting ? 'Connecting...' : 'Authorize Google Workspace Session'}</span>
            </button>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-6 shadow-xs space-y-5">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center space-x-2">
              <Send className="w-4 h-4 text-emerald-600" />
              <span>Send Live Test Verification Email</span>
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Verify actual email delivery to any Gmail or school address in real time.
            </p>
          </div>

          {testResult && (
            <div
              className={`p-3.5 rounded-xl border text-xs flex items-start space-x-2.5 ${
                testResult.success
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}
            >
              {testResult.success ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              )}
              <div className="font-semibold leading-relaxed">{testResult.message}</div>
            </div>
          )}

          <form onSubmit={handleSendTestEmail} className="space-y-4 text-xs">
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Recipient Email Address *
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                  <Mail className="w-4 h-4" />
                </div>
                <input
                  type="email"
                  required
                  value={testRecipient}
                  onChange={(e) => setTestRecipient(e.target.value)}
                  placeholder="Enter recipient email address"
                  className="w-full pl-9 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl font-medium text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-hidden transition"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={testSending}
              className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold text-xs rounded-xl shadow-xs transition flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
              <span>{testSending ? 'Dispatching Live Email...' : 'Send Live Test Email via Gmail'}</span>
            </button>
          </form>

          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-[11px] text-slate-600">
            <div className="font-bold text-slate-800">Email Delivery Note:</div>
            <p>
              When SMTP App Password or Google Workspace OAuth is authorized, verification emails and scorecards are sent directly to candidate mailboxes.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
