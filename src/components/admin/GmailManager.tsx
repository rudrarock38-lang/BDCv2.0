import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../api/client';
import { firebaseAuth, firebaseConfig, formatFirebaseError } from '../../lib/firebase';
import {
  googleSignIn,
  getGoogleAccessToken,
  connectGoogleDrive,
  switchGoogleDriveAccount,
  disconnectGoogleDrive,
  hasGoogleDriveToken,
  getGoogleDriveUserEmail,
  subscribeGoogleAuth,
} from '../../lib/googleAuth';
import {
  testGoogleDriveConnection,
  listDriveExamFoldersSummary,
  DriveStructureSummary,
  formatDriveFolderPath,
} from '../../lib/googleDrive';
import { sendGmail, buildOtpEmailHtml } from '../../lib/gmail';
import { DriveImageUploader } from '../common/DriveImageUploader';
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
  Check,
  HardDrive,
  FolderTree,
  FolderOpen,
  ExternalLink,
  Zap,
  LogOut,
  Image as ImageIcon,
  Layers,
  Plus,
  Trash2,
  Star,
  Power,
  RotateCcw,
  Pencil,
  Info,
} from 'lucide-react';

interface EmailSenderItem {
  id: string;
  label: string;
  email: string;
  smtp_host: string;
  smtp_port: number;
  daily_limit: number;
  sent_today: number;
  remaining_today: number;
  last_sent_date: string;
  is_primary: boolean;
  is_enabled: boolean;
  status: string;
  last_error: string | null;
  has_password: boolean;
}

interface EmailPoolSummary {
  total_senders: number;
  active_senders: number;
  ready_senders: number;
  total_sent_today: number;
  total_capacity_today: number;
  remaining_today: number;
  active_primary_email: string;
}

export const GmailManager: React.FC = () => {
  // Google Drive & Gmail OAuth state
  const [driveConnected, setDriveConnected] = useState<boolean>(hasGoogleDriveToken());
  const [driveEmail, setDriveEmail] = useState<string | null>(getGoogleDriveUserEmail());
  const [connectingDrive, setConnectingDrive] = useState(false);
  const [switchingGmail, setSwitchingGmail] = useState(false);
  const [testingDrive, setTestingDrive] = useState(false);
  const [driveLatencyMs, setDriveLatencyMs] = useState<number | null>(null);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [driveSummary, setDriveSummary] = useState<DriveStructureSummary | null>(null);
  const [driveFeedback, setDriveFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Quick Folder Test Uploader state
  const [testExamName, setTestExamName] = useState('SSC CGL 2026');
  const [testSubjectName, setTestSubjectName] = useState('Mathematics');
  const [testDiagramUrl, setTestDiagramUrl] = useState('');

  // Gmail Mailer / SMTP state
  const [status, setStatus] = useState<{ connected: boolean; senderEmail: string; scope: string; secrets_configured?: boolean } | null>(null);
  const [secretsConfigured, setSecretsConfigured] = useState(false);
  const [loading, setLoading] = useState(false);
  const [connectingWorkspace, setConnectingWorkspace] = useState(false);
  const [testRecipient, setTestRecipient] = useState('');
  const [testSending, setTestSending] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);

  const [smtpHost, setSmtpHost] = useState('smtp.gmail.com');
  const [smtpPort, setSmtpPort] = useState('587');
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPass, setSmtpPass] = useState('');
  const [senderLabel, setSenderLabel] = useState('');
  const [senderDailyLimit, setSenderDailyLimit] = useState('480');
  const [makePrimaryOnSave, setMakePrimaryOnSave] = useState(true);
  const [editingSenderId, setEditingSenderId] = useState<string | null>(null);
  const [hasStoredPassword, setHasStoredPassword] = useState(false);
  const [savingSmtp, setSavingSmtp] = useState(false);
  const [smtpSavedMsg, setSmtpSavedMsg] = useState<string | null>(null);
  const [smtpErrorMsg, setSmtpErrorMsg] = useState<string | null>(null);

  // Multi-Email OTP Sender Pool state
  const [emailSenders, setEmailSenders] = useState<EmailSenderItem[]>([]);
  const [poolSummary, setPoolSummary] = useState<EmailPoolSummary | null>(null);
  const [senderActionId, setSenderActionId] = useState<string | null>(null);

  const refreshDriveFolders = useCallback(async () => {
    if (!hasGoogleDriveToken()) {
      setDriveSummary(null);
      return;
    }
    setLoadingFolders(true);
    try {
      const summary = await listDriveExamFoldersSummary();
      setDriveSummary(summary);
    } catch (err: any) {
      setDriveFeedback({
        type: 'error',
        message: err?.message || 'Could not load Google Drive Exam/Subject folders.',
      });
    } finally {
      setLoadingFolders(false);
    }
  }, []);

  const fetchStatus = useCallback(async () => {
    setLoading(true);
    try {
      const [data, conf, pool] = await Promise.all([
        api.getGmailStatus(),
        api.getGmailConfig(),
        api.getEmailSenders(),
      ]);
      setStatus(data);
      setSecretsConfigured(Boolean(data?.secrets_configured));
      if (data?.senderEmail) {
        setTestRecipient((prev) => prev || data.senderEmail);
      }
      if (pool?.senders) {
        setEmailSenders(pool.senders);
        setPoolSummary(pool.summary);
      }
      if (!editingSenderId) {
        if (conf.smtp_host) setSmtpHost(conf.smtp_host);
        if (conf.smtp_port) setSmtpPort(conf.smtp_port);
        if (conf.smtp_user && (!pool?.senders || pool.senders.length === 0)) {
          setSmtpUser(conf.smtp_user);
        }
      }
      if (conf.smtp_user) {
        setTestRecipient((prev) => prev || conf.smtp_user);
      }
      setHasStoredPassword(Boolean(conf.has_password || (pool?.summary?.ready_senders ?? 0) > 0));
    } catch (err) {
      console.warn('Failed to fetch Gmail status', err);
    } finally {
      setLoading(false);
    }
  }, [editingSenderId]);

  useEffect(() => {
    fetchStatus();
    if (hasGoogleDriveToken()) {
      void refreshDriveFolders();
    }
    return subscribeGoogleAuth((connected, email) => {
      setDriveConnected(connected);
      setDriveEmail(email);
      if (!connected) {
        setDriveSummary(null);
        setDriveLatencyMs(null);
      }
    });
  }, [fetchStatus, refreshDriveFolders]);

  const handleConnectDriveGmail = async () => {
    setConnectingDrive(true);
    setDriveFeedback(null);
    try {
      await connectGoogleDrive({ forceSelectAccount: true });
      const activeEmail = getGoogleDriveUserEmail();
      setDriveConnected(true);
      setDriveEmail(activeEmail);
      const testRes = await testGoogleDriveConnection();
      setDriveLatencyMs(testRes.latencyMs);
      setDriveFeedback({
        type: 'success',
        message: `Gmail Drive connected (${testRes.email || activeEmail || 'Google Account'})! Question & exam diagrams will auto-organize into Exam / Subject folders.`,
      });
      await refreshDriveFolders();
    } catch (err: any) {
      setDriveFeedback({
        type: 'error',
        message: formatFirebaseError(err),
      });
    } finally {
      setConnectingDrive(false);
    }
  };

  const handleSwitchDriveGmail = async () => {
    setSwitchingGmail(true);
    setDriveFeedback(null);
    try {
      const res = await switchGoogleDriveAccount();
      setDriveConnected(true);
      setDriveEmail(res.email);
      const testRes = await testGoogleDriveConnection();
      setDriveLatencyMs(testRes.latencyMs);
      if (testRes.connected) {
        setDriveFeedback({
          type: 'success',
          message: `Switched Gmail Drive account to ${testRes.email || res.email || 'selected Gmail'}. Firebase Admin session remains unchanged.`,
        });
        await refreshDriveFolders();
      } else {
        setDriveFeedback({
          type: 'error',
          message: testRes.error || 'Switched Google account, but Google Drive API could not verify access.',
        });
      }
    } catch (err: any) {
      setDriveFeedback({
        type: 'error',
        message: formatFirebaseError(err),
      });
    } finally {
      setSwitchingGmail(false);
    }
  };

  const handleDisconnectDriveGmail = async () => {
    await disconnectGoogleDrive();
    setDriveSummary(null);
    setDriveLatencyMs(null);
    setDriveFeedback({
      type: 'success',
      message: 'Disconnected Gmail Drive session. You can reconnect or choose any Gmail anytime.',
    });
  };

  const handleTestDriveConnection = async () => {
    setTestingDrive(true);
    setDriveFeedback(null);
    try {
      const res = await testGoogleDriveConnection();
      setDriveLatencyMs(res.latencyMs);
      if (res.connected) {
        setDriveFeedback({
          type: 'success',
          message: `Google Drive connected cleanly (${res.email || driveEmail || 'Active Gmail'}) • Latency: ${res.latencyMs}ms.`,
        });
        await refreshDriveFolders();
      } else {
        setDriveFeedback({
          type: 'error',
          message: res.error || 'Google Drive is not connected yet.',
        });
      }
    } catch (err: any) {
      setDriveFeedback({
        type: 'error',
        message: err?.message || 'Google Drive connection check failed.',
      });
    } finally {
      setTestingDrive(false);
    }
  };

  const handleConnectWorkspaceSession = async () => {
    setConnectingWorkspace(true);
    setTestResult(null);
    setDriveFeedback(null);
    try {
      const res = await googleSignIn({ includeWorkspaceScopes: true });
      if (res?.user) {
        if (res.user.email) {
          setTestRecipient(res.user.email);
        }
        await fetchStatus();
        await refreshDriveFolders();
        setTestResult({
          success: true,
          message: `Authorized Google Workspace & Drive session: ${res.user.email}. Both Gmail OTP dispatch and Drive auto-uploads are ready!`,
        });
      }
    } catch (err: any) {
      setTestResult({
        success: false,
        message: formatFirebaseError(err),
      });
    } finally {
      setConnectingWorkspace(false);
    }
  };

  const resetSenderForm = () => {
    setEditingSenderId(null);
    setSmtpUser('');
    setSmtpPass('');
    setSenderLabel('');
    setSenderDailyLimit('480');
    setMakePrimaryOnSave(emailSenders.length === 0);
  };

  const handleEditSender = (sender: EmailSenderItem) => {
    setEditingSenderId(sender.id);
    setSmtpUser(sender.email);
    setSenderLabel(sender.label || '');
    setSmtpHost(sender.smtp_host || 'smtp.gmail.com');
    setSmtpPort(String(sender.smtp_port || 587));
    setSenderDailyLimit(String(sender.daily_limit || 480));
    setMakePrimaryOnSave(sender.is_primary);
    setSmtpPass('');
    setSmtpSavedMsg(null);
    setSmtpErrorMsg(null);
  };

  const handleSaveSmtpConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSmtp(true);
    setSmtpSavedMsg(null);
    setSmtpErrorMsg(null);
    setTestResult(null);
    try {
      const res = await api.saveEmailSender({
        id: editingSenderId || undefined,
        label: senderLabel.trim() || undefined,
        email: smtpUser.trim(),
        app_password: smtpPass.trim() || undefined,
        smtp_host: smtpHost.trim() || 'smtp.gmail.com',
        smtp_port: parseInt(smtpPort, 10) || 587,
        daily_limit: parseInt(senderDailyLimit, 10) || 480,
        is_primary: makePrimaryOnSave,
      });
      if (res.senders) setEmailSenders(res.senders);
      if (res.summary) setPoolSummary(res.summary);
      setSmtpSavedMsg(
        editingSenderId
          ? `Updated Gmail sender ${smtpUser.trim()} successfully!`
          : `Added ${smtpUser.trim()} to your OTP Sender Pool! System will auto-switch if any Gmail hits 500/day limit.`
      );
      setHasStoredPassword(true);
      resetSenderForm();
      await fetchStatus();
    } catch (err: any) {
      setSmtpErrorMsg(err?.message || 'Failed to save Gmail sender');
    } finally {
      setSavingSmtp(false);
    }
  };

  const handleSetPrimarySender = async (sender: EmailSenderItem) => {
    setSenderActionId(sender.id);
    setSmtpSavedMsg(null);
    setSmtpErrorMsg(null);
    try {
      const res = await api.setPrimaryEmailSender(sender.id);
      if (res.senders) setEmailSenders(res.senders);
      if (res.summary) setPoolSummary(res.summary);
      setSmtpSavedMsg(`Switched active Primary OTP Sender to ${sender.email} — no password re-entry required!`);
      await fetchStatus();
    } catch (err: any) {
      setSmtpErrorMsg(err?.message || 'Could not switch primary sender');
    } finally {
      setSenderActionId(null);
    }
  };

  const handleToggleSender = async (sender: EmailSenderItem) => {
    setSenderActionId(sender.id);
    setSmtpSavedMsg(null);
    setSmtpErrorMsg(null);
    try {
      const res = await api.toggleEmailSender(sender.id, !sender.is_enabled);
      if (res.senders) setEmailSenders(res.senders);
      if (res.summary) setPoolSummary(res.summary);
      await fetchStatus();
    } catch (err: any) {
      setSmtpErrorMsg(err?.message || 'Could not toggle sender status');
    } finally {
      setSenderActionId(null);
    }
  };

  const handleResetSenderQuota = async (sender: EmailSenderItem) => {
    setSenderActionId(sender.id);
    setSmtpSavedMsg(null);
    setSmtpErrorMsg(null);
    try {
      const res = await api.resetEmailSenderQuota(sender.id);
      if (res.senders) setEmailSenders(res.senders);
      if (res.summary) setPoolSummary(res.summary);
      setSmtpSavedMsg(`Reset today's counter for ${sender.email} to 0.`);
      await fetchStatus();
    } catch (err: any) {
      setSmtpErrorMsg(err?.message || 'Failed to reset sender counter');
    } finally {
      setSenderActionId(null);
    }
  };

  const handleTestPoolSender = async (sender: EmailSenderItem) => {
    setSenderActionId(sender.id);
    setTestResult(null);
    setSmtpErrorMsg(null);
    try {
      const recipient = testRecipient.trim() || sender.email;
      const res = await api.testEmailSender(sender.id, recipient);
      if (res.senders) setEmailSenders(res.senders);
      if (res.summary) setPoolSummary(res.summary);
      setTestResult({
        success: res.success,
        message: res.message,
      });
      await fetchStatus();
    } catch (err: any) {
      setTestResult({
        success: false,
        message: err?.message || 'Test failed for this sender',
      });
    } finally {
      setSenderActionId(null);
    }
  };

  const handleDeleteSender = async (sender: EmailSenderItem) => {
    setSenderActionId(sender.id);
    setSmtpSavedMsg(null);
    setSmtpErrorMsg(null);
    try {
      const res = await api.deleteEmailSender(sender.id);
      if (res.senders) setEmailSenders(res.senders);
      if (res.summary) setPoolSummary(res.summary);
      if (editingSenderId === sender.id) resetSenderForm();
      await fetchStatus();
    } catch (err: any) {
      setSmtpErrorMsg(err?.message || 'Failed to delete sender');
    } finally {
      setSenderActionId(null);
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
        message: res.message,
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
              otpCode: Math.floor(100000 + Math.random() * 900000).toString(),
            }),
            token,
          });
          setTestResult({
            success: true,
            message: `Live email delivered directly via Gmail API to ${testRecipient.trim()} (Message ID: ${directRes.id})!`,
          });
        } else {
          throw err;
        }
      } catch (innerErr: any) {
        setTestResult({
          success: false,
          message:
            innerErr.message ||
            err.message ||
            'Could not dispatch test email. Please configure your Gmail SMTP App Password or authorize Google Workspace first.',
        });
      }
    } finally {
      setTestSending(false);
    }
  };

  const handleRefreshAll = async () => {
    await Promise.all([fetchStatus(), refreshDriveFolders()]);
  };

  const firebaseAdminEmail = firebaseAuth.currentUser?.email || null;

  return (
    <div className="p-3.5 sm:p-6 lg:p-8 space-y-6 sm:space-y-8 max-w-7xl mx-auto">
      {/* Header matching FirebaseManager */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div className="flex items-start space-x-3">
          <div className="p-2.5 bg-red-500/10 text-red-600 rounded-xl border border-red-200/80 shrink-0">
            <Mail className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-display font-extrabold text-slate-900 tracking-tight">
              Gmail &amp; Google Drive Sync Hub
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Connect or switch your Gmail account for automatic Exam → Subject diagram folders, Drive URL auto-paste, and OTP mail delivery.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <button
            type="button"
            onClick={handleTestDriveConnection}
            disabled={testingDrive || connectingDrive || switchingGmail}
            className="min-h-[44px] px-3.5 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold rounded-xl shadow-2xs flex items-center justify-center space-x-2 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <Zap className="w-4 h-4 text-amber-500 shrink-0" />
            <span>{testingDrive ? 'Testing Drive...' : 'Test Connection'}</span>
          </button>

          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={loading || loadingFolders}
            className="min-h-[44px] px-3.5 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold rounded-xl shadow-2xs flex items-center justify-center space-x-2 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${loading || loadingFolders ? 'animate-spin text-indigo-600' : ''}`} />
            <span>Refresh</span>
          </button>

          {driveConnected ? (
            <>
              <button
                type="button"
                onClick={handleSwitchDriveGmail}
                disabled={switchingGmail || connectingDrive}
                className="min-h-[44px] px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-xs flex items-center justify-center space-x-2 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw className={`w-4 h-4 shrink-0 ${switchingGmail ? 'animate-spin' : ''}`} />
                <span>{switchingGmail ? 'Switching Gmail...' : 'Switch Gmail Account'}</span>
              </button>
              <button
                type="button"
                onClick={handleDisconnectDriveGmail}
                className="min-h-[44px] px-3 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold rounded-xl flex items-center justify-center space-x-1.5 transition cursor-pointer whitespace-nowrap"
                title="Disconnect current Drive Gmail"
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" />
                <span>Disconnect</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={handleConnectDriveGmail}
              disabled={connectingDrive}
              className="min-h-[44px] px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-xs flex items-center justify-center space-x-2 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <HardDrive className="w-4 h-4 shrink-0" />
              <span>{connectingDrive ? 'Connecting Gmail...' : 'Connect Gmail Account'}</span>
            </button>
          )}
        </div>
      </div>

      {driveFeedback && (
        <div
          className={`p-4 rounded-xl flex items-start space-x-3 text-xs font-medium ${
            driveFeedback.type === 'success'
              ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
              : 'bg-rose-50 text-rose-900 border border-rose-200'
          }`}
        >
          {driveFeedback.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
          )}
          <div className="flex-1">
            <p className="font-bold">{driveFeedback.type === 'success' ? 'Gmail & Drive Status' : 'Connection Notice'}</p>
            <p className="mt-0.5">{driveFeedback.message}</p>
          </div>
        </div>
      )}

      {/* 3-Card Hero Status Grid matching FirebaseManager */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-5 items-stretch tabular-nums">
        <div className="p-5 rounded-2xl bg-[#0F172A] bg-arch-grid border border-slate-800 text-white shadow-xs relative overflow-hidden flex flex-col justify-between">
          <div>
            <div className="flex items-center space-x-2 text-xs font-bold text-blue-300 uppercase tracking-wider">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Gmail Drive Connection</span>
            </div>
            <div className="mt-3 flex items-center space-x-2.5">
              {driveConnected ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
              ) : (
                <AlertCircle className="w-5 h-5 text-amber-400 shrink-0" />
              )}
              <span className="text-lg sm:text-xl font-display font-extrabold text-white truncate">
                {driveConnected ? 'Connected to Gmail Drive' : 'Not Connected Yet'}
              </span>
            </div>
            <p className="text-xs font-mono text-emerald-300 mt-1.5 truncate">
              {driveConnected ? driveEmail || 'Active OAuth Gmail' : 'Click "Connect Gmail Account" above'}
            </p>
          </div>
          <div className="mt-4 pt-3 border-t border-slate-800 text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-1.5">
            <span>Firebase Admin:</span>
            <span className="font-mono text-white font-bold break-all">
              {firebaseAdminEmail || firebaseConfig.projectId}
            </span>
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-2xs flex flex-col justify-between">
          <div>
            <div className="flex items-center space-x-2 text-xs font-bold text-slate-500 uppercase tracking-wider">
              <FolderTree className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>Auto-Organized Drive Folders</span>
            </div>
            <div className="mt-3 text-3xl font-display font-extrabold text-slate-900">
              {driveConnected ? driveSummary?.totalFolders ?? 0 : '—'}
              <span className="text-xs font-medium text-slate-400 ml-2">
                {driveConnected ? `folders · ${driveSummary?.totalImages ?? 0} diagrams` : 'connect to view'}
              </span>
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-slate-100 text-[11px] text-slate-500 flex items-center justify-between gap-2">
            <span className="truncate font-mono text-slate-700 font-semibold">Pariksha CBT Exam Images</span>
            {driveSummary?.rootWebViewLink ? (
              <a
                href={driveSummary.rootWebViewLink}
                target="_blank"
                rel="noopener noreferrer"
                className="text-indigo-600 hover:text-indigo-800 font-bold inline-flex items-center space-x-1 shrink-0"
              >
                <span>Open Drive</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            ) : (
              <span className="font-semibold text-slate-400">Auto-Created on Upload</span>
            )}
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-2xs flex flex-col justify-between min-w-0">
          <div>
            <div className="flex items-center space-x-2 text-xs font-bold text-slate-500 uppercase tracking-wider">
              <Mail className="w-4 h-4 text-red-500 shrink-0" />
              <span>Multi-Gmail OTP Pool</span>
            </div>
            <div className="mt-3 text-sm sm:text-base font-mono font-extrabold text-slate-900 truncate">
              {poolSummary?.active_primary_email || status?.senderEmail || smtpUser || driveEmail || 'Not Configured'}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
              {poolSummary && poolSummary.total_senders > 0
                ? `${poolSummary.ready_senders} ready sender(s) · ${poolSummary.remaining_today}/${poolSummary.total_capacity_today} OTPs left today`
                : hasStoredPassword
                ? 'Direct Gmail SMTP Active'
                : 'Add App Password below to activate OTP'}
            </p>
          </div>
          <div className="mt-4 pt-3 border-t border-slate-100 text-[11px] text-slate-500 flex items-center justify-between">
            <span>Auto-Failover:</span>
            <span className="font-mono font-bold text-emerald-700">
              {poolSummary && poolSummary.active_senders > 1
                ? `${poolSummary.active_senders} Accounts Linked`
                : poolSummary?.ready_senders
                ? '1 Primary Active'
                : driveLatencyMs != null
                ? `${driveLatencyMs} ms Drive`
                : 'Setup Required'}
            </span>
          </div>
        </div>
      </div>

      {/* Live Drive Exam / Subject Folder Structure Panel (mirroring Firebase Collections panel) */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-black text-slate-900 flex items-center space-x-2">
              <FolderOpen className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>Exam &amp; Subject Folders in Connected Gmail Drive</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Every diagram uploaded during Question or Exam creation auto-saves inside{' '}
              <code className="bg-slate-100 px-1.5 py-0.5 rounded text-indigo-700 font-mono">
                Pariksha CBT Exam Images / &lt;Exam&gt; / &lt;Subject&gt;
              </code>
            </p>
          </div>

          <div className="flex items-center gap-2">
            {driveConnected && (
              <button
                type="button"
                onClick={refreshDriveFolders}
                disabled={loadingFolders}
                className="min-h-[38px] px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingFolders ? 'animate-spin text-indigo-600' : ''}`} />
                <span>{loadingFolders ? 'Scanning Drive...' : 'Scan Folders'}</span>
              </button>
            )}
            <a
              href={driveSummary?.rootWebViewLink || 'https://drive.google.com/drive/my-drive'}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[38px] px-3 py-1.5 inline-flex items-center space-x-1 text-xs text-indigo-600 hover:text-indigo-800 font-bold bg-indigo-50 hover:bg-indigo-100 rounded-xl border border-indigo-200 transition shrink-0"
            >
              <span>Open Google Drive</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        <div className="p-4 sm:p-5 space-y-4">
          {!driveConnected ? (
            <div className="p-6 rounded-2xl bg-slate-50 border border-dashed border-slate-300 text-center space-y-3">
              <div className="w-11 h-11 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto border border-indigo-200">
                <HardDrive className="w-5 h-5" />
              </div>
              <div className="max-w-md mx-auto space-y-1">
                <h3 className="text-sm font-bold text-slate-900">Connect Gmail to Browse &amp; Auto-Store Diagrams</h3>
                <p className="text-xs text-slate-500">
                  Once connected, all question diagrams automatically organize into Exam and Subject folders inside this Gmail&apos;s Google Drive, and you can switch to any other Gmail anytime.
                </p>
              </div>
              <button
                type="button"
                onClick={handleConnectDriveGmail}
                disabled={connectingDrive}
                className="min-h-[42px] px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-xs inline-flex items-center space-x-2 transition cursor-pointer disabled:opacity-50"
              >
                <HardDrive className="w-4 h-4" />
                <span>{connectingDrive ? 'Connecting Gmail...' : 'Connect Gmail Drive Now'}</span>
              </button>
            </div>
          ) : loadingFolders ? (
            <div className="p-6 text-center text-xs text-slate-500 font-semibold flex items-center justify-center space-x-2">
              <RefreshCw className="w-4 h-4 animate-spin text-indigo-600" />
              <span>Loading folders from {driveEmail || 'Google Drive'}...</span>
            </div>
          ) : driveSummary && driveSummary.examFolders.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {driveSummary.examFolders.map((ef) => (
                <div
                  key={ef.id}
                  className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/60 hover:bg-white transition space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center space-x-2 min-w-0">
                      <FolderOpen className="w-4 h-4 text-amber-500 shrink-0" />
                      <span className="text-xs font-extrabold text-slate-900 truncate" title={ef.name}>
                        {ef.name}
                      </span>
                    </div>
                    <a
                      href={ef.webViewLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[10px] font-bold text-indigo-600 hover:text-indigo-800 inline-flex items-center space-x-0.5 shrink-0"
                    >
                      <span>Open</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  {ef.subjects.length > 0 ? (
                    <div className="space-y-1.5 pl-2 border-l-2 border-indigo-200">
                      {ef.subjects.map((sf) => (
                        <div
                          key={sf.id}
                          className="flex items-center justify-between gap-2 bg-white px-2.5 py-1.5 rounded-lg border border-slate-200 text-[11px]"
                        >
                          <div className="flex items-center space-x-1.5 min-w-0">
                            <Layers className="w-3 h-3 text-indigo-500 shrink-0" />
                            <span className="font-semibold text-slate-800 truncate" title={sf.name}>
                              {sf.name}
                            </span>
                          </div>
                          <div className="flex items-center space-x-1.5 shrink-0">
                            <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-bold text-[10px]">
                              {sf.imageCount} img
                            </span>
                            <a
                              href={sf.webViewLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-slate-400 hover:text-indigo-600"
                              title="Open subject folder in Drive"
                            >
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-500 pl-2">
                      {ef.directImageCount} image(s) directly inside exam folder
                    </p>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="p-5 rounded-xl bg-emerald-50/60 border border-emerald-200 text-xs text-emerald-900 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-bold">Gmail Drive is connected and ready ({driveEmail || 'Active Account'})!</p>
                <p className="text-[11px] text-emerald-800 mt-0.5">
                  No Exam folders created yet under &quot;Pariksha CBT Exam Images&quot;. Upload or paste a test diagram below to auto-create your first Exam → Subject folder right now.
                </p>
              </div>
            </div>
          )}

          {/* Quick Live Auto-Folder & Auto-URL Tester */}
          <div className="pt-3 border-t border-slate-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center space-x-2">
                <ImageIcon className="w-4 h-4 text-indigo-600" />
                <span className="text-xs font-extrabold text-slate-900">
                  Quick Test: Auto-Create Exam/Subject Folder &amp; Auto-Paste Drive URL
                </span>
              </div>
              <span className="text-[11px] font-mono text-indigo-700 font-bold">
                Target: {formatDriveFolderPath(testExamName, testSubjectName)}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Exam Name (Folder Level 1)</label>
                <input
                  type="text"
                  value={testExamName}
                  onChange={(e) => setTestExamName(e.target.value)}
                  placeholder="e.g. SSC CGL 2026"
                  className="w-full min-h-[40px] px-3 py-1.5 border border-slate-300 rounded-xl text-xs bg-white focus:ring-2 focus:ring-indigo-500 outline-hidden"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Subject Name (Folder Level 2)</label>
                <input
                  type="text"
                  value={testSubjectName}
                  onChange={(e) => setTestSubjectName(e.target.value)}
                  placeholder="e.g. Mathematics"
                  className="w-full min-h-[40px] px-3 py-1.5 border border-slate-300 rounded-xl text-xs bg-white focus:ring-2 focus:ring-indigo-500 outline-hidden"
                />
              </div>
            </div>

            <DriveImageUploader
              label="Drop, Browse, or Press Ctrl+V to Test Auto-Upload to Drive"
              value={testDiagramUrl}
              onChange={(url) => {
                setTestDiagramUrl(url);
                if (url) {
                  void refreshDriveFolders();
                }
              }}
              examName={testExamName}
              subjectName={testSubjectName}
            />
          </div>
        </div>
      </div>

      {/* Multi-Email OTP Sender Pool & Live Test Email Section */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 bg-white rounded-2xl border border-slate-200 p-4 sm:p-6 shadow-xs space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center space-x-2">
                <KeyRound className="w-4 h-4 text-purple-600" />
                <span>Multi-Gmail OTP Sender Pool (Auto-Switch at 500 Limit)</span>
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Save 1 or multiple Gmail App Passwords once. Switch primary sender anytime in 1 click, and if one hits Gmail&apos;s ~500/day limit, OTPs automatically roll over to your next Gmail.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <span
                className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold ${
                  secretsConfigured
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-amber-50 border-amber-200 text-amber-800'
                }`}
              >
                {secretsConfigured ? 'Secrets Active (Survives Restarts)' : 'DB Only (Add Secrets for Restarts)'}
              </span>
              {poolSummary && poolSummary.total_capacity_today > 0 && (
                <div className="px-3 py-1.5 rounded-xl bg-slate-100 border border-slate-200 text-[11px] font-bold text-slate-800 tabular-nums">
                  Today: {poolSummary.total_sent_today} / {poolSummary.total_capacity_today} OTPs sent
                </div>
              )}
            </div>
          </div>

          {smtpSavedMsg && (
            <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-start space-x-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <div className="font-semibold leading-relaxed">{smtpSavedMsg}</div>
            </div>
          )}

          {smtpErrorMsg && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs flex items-start space-x-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="font-semibold leading-relaxed">{smtpErrorMsg}</div>
            </div>
          )}

          {/* Saved Senders List */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-xs font-bold text-slate-700">
              <span>Saved OTP Senders ({emailSenders.length})</span>
              {emailSenders.length > 0 && (
                <span className="text-[11px] font-medium text-slate-500">
                  Daily counters reset automatically at midnight IST
                </span>
              )}
            </div>

            {emailSenders.length === 0 ? (
              <div className="p-4 rounded-xl bg-amber-50/70 border border-dashed border-amber-300 text-xs text-amber-900 space-y-1.5">
                <p className="font-bold">Abhi koi Gmail App Password save nahi hai.</p>
                <p className="text-[11px] leading-relaxed">
                  Niche apna Gmail aur 16-letter Google App Password save karein (save hote waqt live Gmail verify hoga). Shared App URL ya naye server restart par dubara na daalna pade iske liye AI Studio ke <strong>Settings → Secrets</strong> me ye 2 keys ek baar save kar dein:
                </p>
                <div className="font-mono text-[11px] bg-amber-100/80 px-2.5 py-1.5 rounded-lg text-amber-950">
                  SMTP_USER = aapka_email@gmail.com &nbsp;|&nbsp; SMTP_PASS = 16_letter_app_password
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                {emailSenders.map((sender) => {
                  const pct = Math.min(100, Math.round((sender.sent_today / Math.max(1, sender.daily_limit)) * 100));
                  const busy = senderActionId === sender.id;
                  const statusLabel = !sender.is_enabled
                    ? 'Paused'
                    : sender.status === 'limit_reached' || sender.remaining_today === 0
                    ? 'Limit Reached (Auto-Switched)'
                    : sender.status === 'auth_error'
                    ? 'App Password Error'
                    : 'Ready';
                  const statusTextClass = !sender.is_enabled
                    ? 'text-slate-500'
                    : sender.status === 'limit_reached' || sender.remaining_today === 0
                    ? 'text-amber-700'
                    : sender.status === 'auth_error'
                    ? 'text-rose-700'
                    : 'text-emerald-700';

                  return (
                    <div
                      key={sender.id}
                      className={`p-3.5 rounded-xl border transition space-y-2.5 ${
                        sender.is_primary
                          ? 'bg-indigo-50/40 border-indigo-300'
                          : 'bg-slate-50/70 border-slate-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-mono font-extrabold text-slate-900 break-all">
                              {sender.email}
                            </span>
                            {sender.is_primary && (
                              <span className="text-[10px] font-extrabold uppercase tracking-wider text-indigo-700 bg-indigo-100 px-1.5 py-0.5 rounded">
                                Primary
                              </span>
                            )}
                            {sender.label && (
                              <span className="text-[11px] font-semibold text-slate-500">
                                · {sender.label}
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-[11px]">
                            <span className={`font-bold ${statusTextClass}`}>{statusLabel}</span>
                            <span className="font-mono text-slate-600 tabular-nums">
                              {sender.sent_today} / {sender.daily_limit} sent today
                            </span>
                            <span className="text-slate-500">
                              ({sender.remaining_today} left)
                            </span>
                          </div>
                          {sender.last_error && (
                            <p className="text-[11px] text-rose-700 mt-1 font-medium">{sender.last_error}</p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {!sender.is_primary && (
                            <button
                              type="button"
                              onClick={() => handleSetPrimarySender(sender)}
                              disabled={busy}
                              className="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[11px] font-bold flex items-center space-x-1 transition cursor-pointer disabled:opacity-50"
                              title="Make Primary Sender"
                            >
                              <Star className="w-3 h-3" />
                              <span>Make Primary</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleTestPoolSender(sender)}
                            disabled={busy}
                            className="px-2.5 py-1.5 bg-white hover:bg-emerald-50 text-emerald-700 border border-slate-300 rounded-lg text-[11px] font-bold flex items-center space-x-1 transition cursor-pointer disabled:opacity-50"
                            title="Send test email using this Gmail"
                          >
                            <Send className="w-3 h-3" />
                            <span>Test</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleEditSender(sender)}
                            disabled={busy}
                            className="px-2 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-[11px] font-bold flex items-center space-x-1 transition cursor-pointer disabled:opacity-50"
                            title="Edit sender or update limit without re-typing password"
                          >
                            <Pencil className="w-3 h-3" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleSender(sender)}
                            disabled={busy}
                            className="px-2 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-[11px] font-bold flex items-center space-x-1 transition cursor-pointer disabled:opacity-50"
                            title={sender.is_enabled ? 'Pause this sender' : 'Enable this sender'}
                          >
                            <Power className="w-3 h-3" />
                            <span>{sender.is_enabled ? 'Pause' : 'Enable'}</span>
                          </button>
                          {(sender.sent_today > 0 || sender.status === 'limit_reached' || sender.status === 'auth_error') && (
                            <button
                              type="button"
                              onClick={() => handleResetSenderQuota(sender)}
                              disabled={busy}
                              className="px-2 py-1.5 bg-white hover:bg-amber-50 text-amber-700 border border-slate-300 rounded-lg text-[11px] font-bold flex items-center space-x-1 transition cursor-pointer disabled:opacity-50"
                              title="Reset daily counter & clear limit/error state"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Reset</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeleteSender(sender)}
                            disabled={busy}
                            className="p-1.5 bg-white hover:bg-rose-50 text-rose-600 border border-slate-300 rounded-lg transition cursor-pointer disabled:opacity-50"
                            title="Remove sender from pool"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className={`h-full transition-all ${
                            pct >= 95 ? 'bg-amber-500' : sender.status === 'auth_error' ? 'bg-rose-500' : 'bg-emerald-500'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Add / Update Gmail Sender Form */}
          <form onSubmit={handleSaveSmtpConfig} className="pt-4 border-t border-slate-200 space-y-3.5 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold text-slate-900 flex items-center space-x-1.5">
                <Plus className="w-4 h-4 text-purple-600" />
                <span>{editingSenderId ? 'Edit Saved Gmail Sender' : 'Add Primary or Backup Gmail Sender'}</span>
              </h3>
              {editingSenderId && (
                <button
                  type="button"
                  onClick={resetSenderForm}
                  className="text-[11px] font-bold text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  Cancel Edit
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Sender Gmail Address *
                </label>
                <input
                  type="email"
                  required
                  value={smtpUser}
                  onChange={(e) => setSmtpUser(e.target.value)}
                  placeholder="e.g. pariksha.otp1@gmail.com"
                  className="w-full min-h-[42px] px-3 py-2 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-purple-500 focus:outline-hidden transition"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Label (Optional)
                </label>
                <input
                  type="text"
                  value={senderLabel}
                  onChange={(e) => setSenderLabel(e.target.value)}
                  placeholder="e.g. Backup OTP Account 2"
                  className="w-full min-h-[42px] px-3 py-2 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-purple-500 focus:outline-hidden transition"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1">
                  <label className="block font-bold text-slate-700">
                    Google App Password (16 letters) {editingSenderId ? '(Optional)' : '*'}
                  </label>
                  {editingSenderId && (
                    <span className="text-[11px] font-bold text-emerald-700 flex items-center space-x-1">
                      <Check className="w-3.5 h-3.5" />
                      <span>Stored Securely</span>
                    </span>
                  )}
                </div>
                <input
                  type="password"
                  required={!editingSenderId}
                  value={smtpPass}
                  onChange={(e) => setSmtpPass(e.target.value)}
                  placeholder={editingSenderId ? 'Leave blank to keep existing password' : 'abcd efgh ijkl mnop (spaces auto-cleaned)'}
                  className="w-full min-h-[42px] px-3 py-2 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-mono text-slate-900 focus:ring-2 focus:ring-purple-500 focus:outline-hidden transition"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Daily OTP Limit
                </label>
                <input
                  type="number"
                  min={10}
                  max={2000}
                  value={senderDailyLimit}
                  onChange={(e) => setSenderDailyLimit(e.target.value)}
                  className="w-full min-h-[42px] px-3 py-2 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-mono text-slate-900 focus:ring-2 focus:ring-purple-500 focus:outline-hidden transition"
                />
              </div>
            </div>

            <label className="flex items-center space-x-2 text-xs font-semibold text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={makePrimaryOnSave}
                onChange={(e) => setMakePrimaryOnSave(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-purple-700 focus:ring-purple-500"
              />
              <span>Use this Gmail as Primary OTP sender first (Backup accounts auto-trigger when limit reaches 500)</span>
            </label>

            <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-200 text-[11px] text-blue-900 flex items-start space-x-2">
              <HelpCircle className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p>
                  <strong>App Password (not normal Gmail password):</strong> Google Account → Security → 2-Step Verification → <strong>App passwords</strong> → Name &quot;Pariksha CBT&quot;. App Passwords never expire every hour like OAuth logins.
                </p>
                <p className="text-blue-800">
                  <strong>Permanent across fresh container resets:</strong> Add <code className="bg-blue-100 px-1 rounded">SMTP_USER</code>, <code className="bg-blue-100 px-1 rounded">SMTP_PASS</code> (and optional <code className="bg-blue-100 px-1 rounded">SMTP_USER_2</code>/<code className="bg-blue-100 px-1 rounded">SMTP_PASS_2</code>) in Settings → Secrets once.
                </p>
              </div>
            </div>

            <button
              type="submit"
              disabled={savingSmtp}
              className="w-full min-h-[44px] py-2.5 px-4 bg-purple-700 hover:bg-purple-800 active:bg-purple-900 text-white font-bold text-xs rounded-xl shadow-xs transition flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              <span>
                {savingSmtp
                  ? 'Verifying Gmail & Saving...'
                  : editingSenderId
                  ? 'Verify & Update Gmail Sender'
                  : 'Verify & Save Gmail to OTP Pool'}
              </span>
            </button>
          </form>

          <div className="pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={handleConnectWorkspaceSession}
              disabled={connectingWorkspace}
              className="w-full min-h-[44px] py-2 px-3 bg-slate-50 hover:bg-slate-100 text-slate-700 font-semibold text-xs rounded-xl border border-slate-200 transition flex items-center justify-center space-x-2 cursor-pointer"
            >
              <Mail className="w-3.5 h-3.5 text-red-500" />
              <span>{connectingWorkspace ? 'Connecting...' : 'Authorize Primary Google Workspace Session'}</span>
            </button>
          </div>
        </div>

        <div className="xl:col-span-5 bg-white rounded-2xl border border-slate-200 p-4 sm:p-6 shadow-xs space-y-5">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center space-x-2">
              <Send className="w-4 h-4 text-emerald-600" />
              <span>Send Live Test Verification Email</span>
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Test automatic pool delivery (or click <strong>Test</strong> beside any individual Gmail on the left).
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
                  className="w-full min-h-[44px] pl-9 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-hidden transition"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={testSending}
              className="w-full min-h-[44px] py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold text-xs rounded-xl shadow-xs transition flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
              <span>{testSending ? 'Dispatching Live Email...' : 'Send Live Test Email via Active Pool'}</span>
            </button>
          </form>

          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-[11px] text-slate-600">
            <div className="font-bold text-slate-800 flex items-center space-x-1.5">
              <Info className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              <span>How 500-Limit Auto-Switch Works:</span>
            </div>
            <ul className="list-disc pl-4 space-y-1">
              <li>Each free Gmail sends up to ~500 emails/day (default cap set to 480 for safety).</li>
              <li>When Primary Gmail hits 480/500 or returns Gmail&apos;s daily quota error, the next enabled Gmail sends the student OTP instantly without failure.</li>
              <li>All saved senders stay stored — switch anytime with 1 click on <strong>Make Primary</strong>.</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
};
