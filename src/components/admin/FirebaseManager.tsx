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
  HardDrive
} from 'lucide-react';
import { writeBatch, doc } from 'firebase/firestore';
import { firebaseConfig, firestoreDb, firebaseAuth, handleFirestoreError, OperationType } from '../../lib/firebase';

const VALID_DOC_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function stripUndefined<T extends Record<string, any>>(obj: T): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null) {
      out[k] = v;
    }
  }
  return out;
}

export const FirebaseManager: React.FC = () => {
  const [statusData, setStatusData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    fetchStatus();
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

  const handleSyncAll = async () => {
    setSyncing(true);
    setFeedback(null);
    try {
      const fbUser = firebaseAuth.currentUser;
      if (!fbUser || !fbUser.emailVerified) {
        setFeedback({
          type: 'error',
          message:
            'Cloud Firestore write requires a verified Google Admin sign-in in Firebase Auth. Please sign in with your verified Google admin account first, then click Sync All Data to Firebase.',
        });
        setSyncing(false);
        return;
      }

      const exported = await api.exportFirebaseData();
      const writes: Array<{ collection: string; id: string; data: Record<string, any> }> = [];

      for (const s of exported.subjects || []) {
        if (!VALID_DOC_ID_RE.test(String(s.id || '')) || !s.name) continue;
        writes.push({
          collection: 'subjects',
          id: String(s.id),
          data: stripUndefined({
            id: String(s.id),
            name: String(s.name).slice(0, 120),
            code: s.code ? String(s.code) : undefined,
            description: s.description ? String(s.description) : undefined,
            created_at: s.created_at ? String(s.created_at) : undefined,
          }),
        });
      }

      for (const t of exported.topics || []) {
        if (!VALID_DOC_ID_RE.test(String(t.id || '')) || !VALID_DOC_ID_RE.test(String(t.subject_id || '')) || !t.name) continue;
        writes.push({
          collection: 'topics',
          id: String(t.id),
          data: stripUndefined({
            id: String(t.id),
            subject_id: String(t.subject_id),
            name: String(t.name).slice(0, 150),
            description: t.description ? String(t.description) : undefined,
            created_at: t.created_at ? String(t.created_at) : undefined,
          }),
        });
      }

      for (const q of exported.questions || []) {
        const ans = String(q.correct_answer || '').toUpperCase();
        if (!VALID_DOC_ID_RE.test(String(q.id || '')) || !q.question_en || !['A', 'B', 'C', 'D'].includes(ans)) continue;
        writes.push({
          collection: 'questions',
          id: String(q.id),
          data: stripUndefined({
            ...q,
            id: String(q.id),
            question_en: String(q.question_en),
            correct_answer: ans,
          }),
        });
      }

      for (const e of exported.exams || []) {
        if (!VALID_DOC_ID_RE.test(String(e.id || '')) || !e.name) continue;
        writes.push({
          collection: 'exams',
          id: String(e.id),
          data: stripUndefined({
            ...e,
            id: String(e.id),
            name: String(e.name).slice(0, 200),
            duration_minutes: Number(e.duration_minutes || 60),
            total_questions: Number(e.total_questions || 0),
          }),
        });
      }

      for (const r of exported.results || []) {
        if (!VALID_DOC_ID_RE.test(String(r.id || '')) || !r.attempt_id || !r.exam_id || !r.student_id) continue;
        writes.push({
          collection: 'results',
          id: String(r.id),
          data: stripUndefined({
            ...r,
            id: String(r.id),
            attempt_id: String(r.attempt_id),
            exam_id: String(r.exam_id),
            student_id: String(r.student_id),
            final_score: Number(r.final_score ?? 0),
          }),
        });
      }

      const publicSettings: Record<string, string> = {};
      for (const [key, val] of Object.entries(exported.settings || {})) {
        if (!key.startsWith('smtp_') && !key.startsWith('firebase_')) {
          publicSettings[key] = String(val);
        }
      }
      writes.push({
        collection: 'settings',
        id: 'public',
        data: {
          ...publicSettings,
          synced_at: new Date().toISOString(),
        },
      });

      const CHUNK_SIZE = 400;
      for (let i = 0; i < writes.length; i += CHUNK_SIZE) {
        const chunk = writes.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(firestoreDb);
        for (const item of chunk) {
          batch.set(doc(firestoreDb, item.collection, item.id), item.data, { merge: true });
        }
        try {
          await batch.commit();
        } catch (fsErr) {
          handleFirestoreError(fsErr, OperationType.WRITE, chunk[0]?.collection || 'batch_sync');
        }
      }

      const breakdown = {
        subjects: (exported.subjects || []).length,
        topics: (exported.topics || []).length,
        questions: (exported.questions || []).length,
        exams: (exported.exams || []).length,
        results: (exported.results || []).length,
        settings: Object.keys(publicSettings).length,
      };

      const res = await api.syncAllToFirebase({
        cloudSynced: true,
        totalSynced: writes.length,
        breakdown,
      });

      if (res.success) {
        setFeedback({
          type: 'success',
          message: `Synced ${writes.length} live documents directly to Cloud Firestore (${currentProjectId}).`
        });
      } else {
        setFeedback({
          type: 'error',
          message: res.error || 'Failed to record Firebase sync summary.'
        });
      }
      await fetchStatus();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Cloud Firestore sync error' });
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
        <div>
          <div className="flex items-center space-x-2">
            <div className="p-2 bg-amber-500/10 text-amber-600 rounded-lg shrink-0">
              <Database className="w-6 h-6" />
            </div>
            <h1 className="text-xl sm:text-3xl font-black text-slate-900 tracking-tight">
              Firebase Cloud Database & Sync
            </h1>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Real-time synchronization engine between local CBT data and Google Firebase Firestore cloud.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={testingConn || syncing}
            className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold rounded-xl shadow-2xs flex items-center space-x-2 transition cursor-pointer disabled:opacity-50"
          >
            <Zap className={`w-4 h-4 text-amber-500 ${testingConn ? 'animate-bounce' : ''}`} />
            <span>{testingConn ? 'Pinging Cloud...' : 'Test Connection'}</span>
          </button>

          <button
            type="button"
            onClick={handleSyncAll}
            disabled={syncing || testingConn}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-xs flex items-center space-x-2 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
            <span>{syncing ? 'Syncing to Cloud...' : 'Sync All Data to Firebase'}</span>
          </button>
        </div>
      </div>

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

      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="p-5 rounded-2xl bg-gradient-to-br from-slate-900 to-indigo-950 text-white shadow-md relative overflow-hidden">
          <div className="absolute top-0 right-0 p-4 opacity-10">
            <Database className="w-24 h-24" />
          </div>
          <div className="flex items-center space-x-2 text-xs font-bold text-indigo-300 uppercase tracking-wider">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Connection Status</span>
          </div>
          <div className="mt-3 flex items-center space-x-3">
            <span className="relative flex h-3.5 w-3.5">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-3.5 w-3.5 bg-emerald-500"></span>
            </span>
            <span className="text-xl font-black text-white">
              {loading ? 'Checking Connection...' : statusData?.connected ? 'Connected to Firestore' : 'Disconnected'}
            </span>
          </div>
          <div className="mt-4 pt-3 border-t border-slate-800 text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-1.5">
            <span>Project ID:</span>
            <span className="font-mono text-white font-bold break-all">{currentProjectId}</span>
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-2xs">
          <div className="flex items-center space-x-2 text-xs font-bold text-slate-500 uppercase tracking-wider">
            <Layers className="w-4 h-4 text-indigo-600" />
            <span>Total Synced to Cloud</span>
          </div>
          <div className="mt-3 text-3xl font-black text-slate-900">
            {statusData?.lastSyncStats?.totalSynced ?? Object.values(breakdown).reduce((a: number, b: any) => a + Number(b || 0), 0)}
            <span className="text-xs font-medium text-slate-400 ml-2">documents</span>
          </div>
          <div className="mt-4 pt-3 border-t border-slate-100 text-[11px] text-slate-500 flex items-center justify-between">
            <span>Status:</span>
            <span className="font-semibold text-emerald-600 flex items-center space-x-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{statusData?.connected ? 'In-Sync' : 'Pending'}</span>
            </span>
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-2xs">
          <div className="flex items-center space-x-2 text-xs font-bold text-slate-500 uppercase tracking-wider">
            <Clock className="w-4 h-4 text-amber-500" />
            <span>Last Sync Time</span>
          </div>
          <div className="mt-3 text-base font-bold text-slate-800 truncate">
            {statusData?.lastSyncStats?.lastSyncTime &&
            !Number.isNaN(new Date(statusData.lastSyncStats.lastSyncTime).getTime())
              ? new Date(statusData.lastSyncStats.lastSyncTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
              : 'Auto-sync active'}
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
            className="text-xs text-indigo-600 hover:text-indigo-800 font-bold flex items-center space-x-1 transition shrink-0"
          >
            <span>Open Firebase Console</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>

        <div className="grid grid-cols-1 xs:grid-cols-2 lg:grid-cols-4 gap-px bg-slate-100 border-b border-slate-100">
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

        <div className="grid grid-cols-1 xs:grid-cols-2 lg:grid-cols-4 gap-px bg-slate-100">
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
