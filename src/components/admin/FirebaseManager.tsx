import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import {
  Database,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  ShieldCheck,
  Zap,
  Clock,
  Layers,
  Users,
  FileQuestion,
  Calendar,
  Award,
  HardDrive,
  Download
} from 'lucide-react';
import {
  firebaseConfig,
  firebaseAuth,
  formatFirebaseError,
} from '../../lib/firebase';
import { onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';
import {
  getDataStorageMode,
  hydrateLocalDbFromFirestore,
  setDataStorageMode,
  STORAGE_MODE_EVENT,
  type DataStorageMode,
} from '../../lib/firestoreSync';
import { runFullVerifiedHybridSync } from '../../lib/hybridCloudSync';
import { useAuth } from '../../context/AuthContext';
import { LocalBackupCard } from './LocalBackupCard';

export const FirebaseManager: React.FC = () => {
  const { loginWithGoogle } = useAuth();
  const [statusData, setStatusData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [signingInGoogle, setSigningInGoogle] = useState(false);
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(firebaseAuth.currentUser);
  const [storageMode, setStorageMode] = useState<DataStorageMode>(() => getDataStorageMode());
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    fetchStatus();
    const unsub = onAuthStateChanged(firebaseAuth, (u) => {
      setFbUser(u);
    });
    const onMode = (e: Event) => {
      const next = (e as CustomEvent<{ mode?: DataStorageMode }>).detail?.mode;
      const resolved = next === 'local' ? 'local' : next === 'permanent' ? 'permanent' : getDataStorageMode();
      setStorageMode((prev) => (prev === resolved ? prev : resolved));
    };
    window.addEventListener(STORAGE_MODE_EVENT, onMode);
    return () => {
      unsub();
      window.removeEventListener(STORAGE_MODE_EVENT, onMode);
    };
  }, []);

  const fetchStatus = async () => {
    setLoading(true);
    try {
      const data = await api.getFirebaseStatus();
      setStatusData(data);
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to fetch Firebase status' });
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleAdminAuth = async () => {
    setSigningInGoogle(true);
    setFeedback(null);
    try {
      const authed = await loginWithGoogle('admin');
      setFbUser(firebaseAuth.currentUser);
      await hydrateLocalDbFromFirestore({ force: true }).catch(() => null);
      const syncRes = await runFullVerifiedHybridSync({ force: true }).catch(() => null);
      setFeedback({
        type: 'success',
        message: syncRes?.synced
          ? `Connected Firebase Admin as ${authed.email}. Synced ${syncRes.firestoreDocs} text docs to Firestore${
              syncRes.imagesUploadedToDrive > 0
                ? ` and ${syncRes.imagesUploadedToDrive} image(s) to Google Drive.`
                : '.'
            }`
          : `Connected Firebase Admin session as ${authed.email}. Cloud Firestore sync & restore are ready!`,
      });
      await fetchStatus();
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: formatFirebaseError(err),
      });
    } finally {
      setSigningInGoogle(false);
    }
  };

  const handleTestConnection = async () => {
    setTestingConn(true);
    setFeedback(null);
    try {
      const res = await api.testFirebaseConnection();
      if (res.connected) {
        setFeedback({
          type: 'success',
          message: `Firebase Firestore connected successfully! Latency: ${res.latencyMs}ms (Project: ${res.projectId})`
        });
      } else {
        setFeedback({
          type: 'error',
          message: res.error || 'Firebase connection test failed.'
        });
      }
      await fetchStatus();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Connection test error' });
    } finally {
      setTestingConn(false);
    }
  };

  const handleRestoreFromCloud = async () => {
    setRestoring(true);
    setFeedback(null);
    try {
      const res = await hydrateLocalDbFromFirestore({ force: true });
      if (res.skippedAuth) {
        setFeedback({
          type: 'error',
          message:
            'Cloud Firestore read requires a verified Google Admin sign-in in Firebase Auth. Please sign in with your verified Google admin account first.',
        });
      } else if (res.hydrated && res.restoredCounts) {
        setFeedback({
          type: 'success',
          message: `Restored ${res.restoredCounts.exams || 0} exam(s), ${res.restoredCounts.questions || 0} question(s), and ${res.restoredCounts.question_files || 0} vault paper(s) from Cloud Firestore.`,
        });
      } else if (res.reason === 'cloud_empty') {
        setFeedback({
          type: 'error',
          message: 'Cloud Firestore has no backed-up exams or questions yet. Click "Sync All Data to Firebase" first.',
        });
      } else {
        setFeedback({
          type: 'error',
          message: res.error || 'Could not restore data from Cloud Firestore.',
        });
      }
      await fetchStatus();
    } catch (err: any) {
      setFeedback({ type: 'error', message: formatFirebaseError(err) });
    } finally {
      setRestoring(false);
    }
  };

  const handleSyncAll = async () => {
    setSyncing(true);
    setFeedback(null);
    try {
      const result = await runFullVerifiedHybridSync({ force: true });
      if (!result.firestoreReady) {
        setFeedback({
          type: 'error',
          message:
            'Cloud Firestore write requires a verified Google Admin sign-in in Firebase Auth. Click "Sign In with Google Admin" below first, then sync.',
        });
        return;
      }

      if (result.synced) {
        const imgNote =
          result.imagesUploadedToDrive > 0
            ? ` Uploaded ${result.imagesUploadedToDrive} image(s) to Google Drive.`
            : result.imagesPendingDrive > 0 && !result.driveConnected
            ? ` (${result.imagesPendingDrive} local image(s) waiting — connect Google Drive to move them permanently.)`
            : '';
        setFeedback({
          type: 'success',
          message: `Synced ${result.firestoreDocs} text/exam documents to Cloud Firestore (${currentProjectId}).${imgNote}`,
        });
      } else {
        setFeedback({
          type: 'error',
          message: result.error || 'Failed to sync local data to Cloud Firestore.',
        });
      }
      await fetchStatus();
    } catch (err: any) {
      setFeedback({ type: 'error', message: formatFirebaseError(err) });
    } finally {
      setSyncing(false);
    }
  };

  const breakdown = statusData?.lastSyncStats?.breakdown || {};
  const localCounts = statusData?.localCounts || {};
  const currentProjectId = statusData?.projectId || firebaseConfig.projectId;
  const currentAuthDomain = statusData?.authDomain || firebaseConfig.authDomain;
  const currentStorageBucket = statusData?.storageBucket || firebaseConfig.storageBucket;

  return (
    <div className="p-3.5 sm:p-6 lg:p-8 space-y-6 sm:space-y-8 max-w-7xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div className="flex items-start space-x-3">
          <div className="p-2.5 bg-amber-500/10 text-amber-600 rounded-xl border border-amber-200/80 shrink-0">
            <Database className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-display font-extrabold text-slate-900 tracking-tight">
              Firebase Cloud Database & Sync
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Real-time synchronization engine between local CBT data and Google Firebase Firestore cloud.
            </p>
            <div className="mt-2 inline-flex items-center gap-2 text-xs font-semibold text-slate-700">
              <span>Central Data Mode:</span>
              <button
                type="button"
                role="switch"
                aria-checked={storageMode === 'permanent'}
                onClick={async () => {
                  const nextMode: DataStorageMode = storageMode === 'permanent' ? 'local' : 'permanent';
                  setDataStorageMode(nextMode);
                  setStorageMode(nextMode);
                  try {
                    await api.updateSettings({ storage_mode: nextMode });
                    if (nextMode === 'permanent') {
                      const res = await runFullVerifiedHybridSync({ force: true });
                      if (res.synced) {
                        const imgMsg =
                          res.imagesUploadedToDrive > 0
                            ? ` + ${res.imagesUploadedToDrive} image(s) to Google Drive`
                            : res.imagesPendingDrive > 0 && !res.driveConnected
                            ? ` (${res.imagesPendingDrive} image(s) waiting for Google Drive)`
                            : '';
                        setFeedback({ type: 'success', message: `Permanent Cloud ON — synced ${res.firestoreDocs} text docs to Firestore${imgMsg}.` });
                      }
                    } else {
                      setFeedback({ type: 'success', message: 'Local Only mode ON — automatic Drive & Firestore sync paused.' });
                    }
                  } catch {
                    // ignore
                  }
                }}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  storageMode === 'permanent' ? 'bg-emerald-500' : 'bg-slate-400'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                    storageMode === 'permanent' ? 'translate-x-4.5' : 'translate-x-1'
                  }`}
                />
              </button>
              <span className={storageMode === 'permanent' ? 'text-emerald-700' : 'text-amber-700'}>
                {storageMode === 'permanent' ? 'Permanent Cloud (ON)' : 'Local Only (OFF)'}
              </span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 xs:grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={testingConn || syncing || restoring}
            className="min-h-[44px] px-4 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold rounded-xl shadow-2xs flex items-center justify-center space-x-2 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <Zap className="w-4 h-4 text-amber-500 shrink-0" />
            <span>{testingConn ? 'Pinging Cloud...' : 'Test Connection'}</span>
          </button>

          <button
            type="button"
            onClick={handleRestoreFromCloud}
            disabled={restoring || syncing || testingConn}
            className="min-h-[44px] px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-xs flex items-center justify-center space-x-2 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <Download className={`w-4 h-4 shrink-0 ${restoring ? 'animate-bounce' : ''}`} />
            <span>{restoring ? 'Restoring...' : 'Restore from Cloud'}</span>
          </button>

          <button
            type="button"
            onClick={handleSyncAll}
            disabled={syncing || testingConn || restoring}
            className="min-h-[44px] px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-xs flex items-center justify-center space-x-2 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-4 h-4 shrink-0 ${syncing ? 'animate-spin' : ''}`} />
            <span>{syncing ? 'Syncing to Cloud...' : 'Sync All Data to Firebase'}</span>
          </button>
        </div>
      </div>

      {(!fbUser || !fbUser.emailVerified) && (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start space-x-3 text-xs text-amber-950">
            <ShieldCheck className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-amber-950">Firebase Admin Google Session Required for Cloud Sync</p>
              <p className="text-amber-800 mt-0.5">
                {fbUser
                  ? `Signed in as ${fbUser.email || 'user'}, awaiting verified Google Admin authentication.`
                  : 'You are signed into the local console, but Firebase Cloud Firestore is not authenticated yet.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleGoogleAdminAuth}
            disabled={signingInGoogle || syncing || restoring}
            className="min-h-[42px] px-4 py-2 bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-bold rounded-xl shadow-xs flex items-center justify-center space-x-2 transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{signingInGoogle ? 'Signing In...' : 'Sign In with Google Admin'}</span>
          </button>
        </div>
      )}

      {feedback && (
        <div
          className={`p-4 rounded-xl flex items-start space-x-3 text-xs font-medium ${
            feedback.type === 'success'
              ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
              : 'bg-rose-50 text-rose-900 border border-rose-200'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
          )}
          <div className="flex-1">
            <p className="font-bold">{feedback.type === 'success' ? 'Success' : 'Error Notice'}</p>
            <p className="mt-0.5">{feedback.message}</p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-5 items-stretch tabular-nums">
        <div className="p-5 rounded-2xl bg-[#0F172A] bg-arch-grid border border-slate-800 text-white shadow-xs relative overflow-hidden flex flex-col justify-between">
          <div>
            <div className="flex items-center space-x-2 text-xs font-bold text-blue-300 uppercase tracking-wider">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Connection Status</span>
            </div>
            <div className="mt-3 flex items-center space-x-2.5">
              {statusData?.connected ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
              ) : (
                <AlertCircle className="w-5 h-5 text-amber-400 shrink-0" />
              )}
              <span className="text-lg sm:text-xl font-display font-extrabold text-white">
                {loading ? 'Checking Connection...' : statusData?.connected ? 'Connected to Firestore' : 'Disconnected'}
              </span>
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-slate-800 text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-1.5">
            <span>Project ID:</span>
            <span className="font-mono text-white font-bold break-all">{currentProjectId}</span>
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-2xs flex flex-col justify-between">
          <div>
            <div className="flex items-center space-x-2 text-xs font-bold text-slate-500 uppercase tracking-wider">
              <Layers className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>Total Synced to Cloud</span>
            </div>
            <div className="mt-3 text-3xl font-display font-extrabold text-slate-900">
              {statusData?.lastSyncStats?.totalSynced ?? Object.values(breakdown).reduce((a: number, b: any) => a + Number(b || 0), 0)}
              <span className="text-xs font-medium text-slate-400 ml-2">documents</span>
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-slate-100 text-[11px] text-slate-500 flex items-center justify-between">
            <span>Status:</span>
            <span className="font-semibold text-emerald-600 flex items-center space-x-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{statusData?.connected ? 'In-Sync' : 'Pending'}</span>
            </span>
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-2xs flex flex-col justify-between">
          <div>
            <div className="flex items-center space-x-2 text-xs font-bold text-slate-500 uppercase tracking-wider">
              <Clock className="w-4 h-4 text-amber-500 shrink-0" />
              <span>Last Sync Time</span>
            </div>
            <div className="mt-3 text-lg font-display font-bold text-slate-800 truncate">
              {statusData?.lastSyncStats?.lastSyncTime &&
              !Number.isNaN(new Date(statusData.lastSyncStats.lastSyncTime).getTime())
                ? new Date(statusData.lastSyncStats.lastSyncTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
                : 'Auto-sync active'}
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-slate-100 text-[11px] text-slate-500 flex items-center justify-between">
            <span>Latency:</span>
            <span className="font-mono font-bold text-slate-700">{statusData?.latencyMs != null ? `${statusData.latencyMs} ms` : '—'}</span>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-black text-slate-900">Synced Collections in Firestore</h2>
            <p className="text-xs text-slate-500 mt-0.5 break-words">
              Live document counts uploaded to the Firebase project <code className="bg-slate-100 px-1.5 py-0.5 rounded text-indigo-700 font-mono break-all">{currentProjectId}</code>
            </p>
          </div>
          <a
            href={`https://console.firebase.google.com/project/${currentProjectId}/firestore`}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[44px] inline-flex items-center space-x-1 text-xs text-indigo-600 hover:text-indigo-800 font-bold transition shrink-0"
          >
            <span>Open Firebase Console</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-100 border-b border-slate-100 tabular-nums">
          <div className="p-4 sm:p-5 bg-white">
            <div className="flex items-center space-x-2 text-slate-500 text-xs font-semibold">
              <Users className="w-4 h-4 text-blue-500" />
              <span>Users</span>
            </div>
            <div className="text-2xl font-black text-slate-900 mt-2">
              {breakdown.users ?? localCounts.users ?? 0}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">Students & Admins</div>
          </div>

          <div className="p-4 sm:p-5 bg-white">
            <div className="flex items-center space-x-2 text-slate-500 text-xs font-semibold">
              <FileQuestion className="w-4 h-4 text-purple-500" />
              <span>Questions</span>
            </div>
            <div className="text-2xl font-black text-slate-900 mt-2">
              {breakdown.questions ?? localCounts.questions ?? 0}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">Bilingual Question Bank</div>
          </div>

          <div className="p-4 sm:p-5 bg-white">
            <div className="flex items-center space-x-2 text-slate-500 text-xs font-semibold">
              <Calendar className="w-4 h-4 text-emerald-500" />
              <span>Exams</span>
            </div>
            <div className="text-2xl font-black text-slate-900 mt-2">
              {breakdown.exams ?? localCounts.exams ?? 0}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">Active CBT Tests</div>
          </div>

          <div className="p-4 sm:p-5 bg-white">
            <div className="flex items-center space-x-2 text-slate-500 text-xs font-semibold">
              <Award className="w-4 h-4 text-amber-500" />
              <span>Results & Scores</span>
            </div>
            <div className="text-2xl font-black text-slate-900 mt-2">
              {breakdown.results ?? localCounts.results ?? 0}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">Candidate Evaluations</div>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-100 tabular-nums">
          <div className="p-4 sm:p-5 bg-white">
            <div className="text-xs font-semibold text-slate-500">Subjects & Topics</div>
            <div className="text-lg font-bold text-slate-800 mt-1">
              {(breakdown.subjects ?? localCounts.subjects ?? 0)} Subjects / {(breakdown.topics ?? localCounts.topics ?? 0)} Topics
            </div>
            <div className="text-[11px] text-emerald-600 mt-0.5">Live DB Synced</div>
          </div>

          <div className="p-4 sm:p-5 bg-white">
            <div className="text-xs font-semibold text-slate-500">Exam Attempts</div>
            <div className="text-lg font-bold text-slate-800 mt-1">
              {breakdown.exam_attempts ?? localCounts.exam_attempts ?? 0} Sessions
            </div>
            <div className="text-[11px] text-emerald-600 mt-0.5">Live Timers Stored</div>
          </div>

          <div className="p-4 sm:p-5 bg-white">
            <div className="text-xs font-semibold text-slate-500">Candidate Answers</div>
            <div className="text-lg font-bold text-slate-800 mt-1">
              {breakdown.answers ?? localCounts.answers ?? 0} Responses
            </div>
            <div className="text-[11px] text-emerald-600 mt-0.5">Bilingual Choices</div>
          </div>

          <div className="p-4 sm:p-5 bg-white">
            <div className="text-xs font-semibold text-slate-500">System Configuration</div>
            <div className="text-lg font-bold text-slate-800 mt-1">
              {breakdown.settings ?? localCounts.settings ?? 0} Params
            </div>
            <div className="text-[11px] text-emerald-600 mt-0.5">Center Details & Policies</div>
          </div>
        </div>
      </div>

      <LocalBackupCard onRestored={() => void fetchStatus()} />

      <div className="p-4 sm:p-5 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center space-x-2">
          <HardDrive className="w-4 h-4 text-slate-500" />
          <span>Active Firebase Credentials & Endpoints</span>
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="p-3 bg-white rounded-xl border border-slate-200 min-w-0">
            <span className="text-slate-400 block text-[10px] font-semibold">PROJECT ID</span>
            <span className="font-mono font-bold text-slate-800 break-all block">{currentProjectId}</span>
          </div>
          <div className="p-3 bg-white rounded-xl border border-slate-200 min-w-0">
            <span className="text-slate-400 block text-[10px] font-semibold">AUTH DOMAIN</span>
            <span className="font-mono font-bold text-slate-800 break-all block">{currentAuthDomain}</span>
          </div>
          <div className="p-3 bg-white rounded-xl border border-slate-200 min-w-0">
            <span className="text-slate-400 block text-[10px] font-semibold">STORAGE BUCKET</span>
            <span className="font-mono font-bold text-slate-800 break-all block">{currentStorageBucket}</span>
          </div>
        </div>
      </div>
    </div>
  );
};
