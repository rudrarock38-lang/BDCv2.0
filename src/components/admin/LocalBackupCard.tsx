import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import {
  Download,
  FileSpreadsheet,
  Upload,
  CheckCircle2,
  AlertCircle,
  HardDrive,
  RefreshCw,
} from 'lucide-react';

interface BackupStats {
  subjects: number;
  topics: number;
  questions: number;
  exams: number;
  exam_questions: number;
  students?: number;
  exam_attempts?: number;
  results?: number;
  db_size_bytes: number;
}

interface LocalBackupCardProps {
  onRestored?: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const LocalBackupCard: React.FC<LocalBackupCardProps> = ({ onRestored }) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [stats, setStats] = useState<BackupStats | null>(null);
  const [loadingStats, setLoadingStats] = useState(false);
  const [downloadingJson, setDownloadingJson] = useState(false);
  const [downloadingCsv, setDownloadingCsv] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [overwriteExisting, setOverwriteExisting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const loadStats = async () => {
    setLoadingStats(true);
    try {
      const s = await api.getBackupStats();
      setStats(s);
    } catch {
      // keep card usable even if stats fetch fails transiently
    } finally {
      setLoadingStats(false);
    }
  };

  useEffect(() => {
    void loadStats();
  }, []);

  const handleDownloadJson = async () => {
    setDownloadingJson(true);
    setFeedback(null);
    try {
      const filename = await api.downloadBackupJson();
      setFeedback({
        type: 'success',
        message: `Full backup downloaded: ${filename} (${stats?.questions ?? 0} questions, ${stats?.exams ?? 0} exams).`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Backup download failed.' });
    } finally {
      setDownloadingJson(false);
    }
  };

  const handleDownloadCsv = async () => {
    setDownloadingCsv(true);
    setFeedback(null);
    try {
      const filename = await api.downloadBackupCsv();
      setFeedback({
        type: 'success',
        message: `Excel CSV exported: ${filename} (Hindi + English ready).`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'CSV export failed.' });
    } finally {
      setDownloadingCsv(false);
    }
  };

  const handleRestoreFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setRestoring(true);
    setFeedback(null);
    try {
      const text = await file.text();
      let parsed: any;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('Invalid JSON file. Please select a valid Pariksha CBT backup (.json) file.');
      }
      const res = await api.importBackupJson(parsed, overwriteExisting);
      await loadStats();
      onRestored?.();
      setFeedback({
        type: 'success',
        message: `Restore complete: ${res.restored.questions} question(s), ${res.restored.exams} exam(s), ${res.restored.users ?? 0} candidate(s), ${res.restored.results ?? 0} result(s) processed (${overwriteExisting ? 'overwrite mode' : 'safe merge mode'}).`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Failed to restore backup file.' });
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="bg-white p-4 sm:p-6 rounded-2xl border border-slate-200 shadow-2xs space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900 flex items-center space-x-2">
            <HardDrive className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>Lifetime Backup &amp; Export (100% Free)</span>
          </h3>
          <p className="text-slate-500 text-[11px] mt-1 leading-relaxed">
            Seedha local database se download &amp; restore hota hai — <strong>0 Firebase reads/writes</strong>. 50,000+ questions par bhi bilkul free rahega.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadStats()}
          disabled={loadingStats}
          className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingStats ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-center tabular-nums">
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-base font-black text-slate-900">{stats.questions.toLocaleString()}</div>
            <div className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">Questions</div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-base font-black text-slate-900">{stats.exams.toLocaleString()}</div>
            <div className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">Exams</div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-base font-black text-slate-900">{(stats.students ?? 0).toLocaleString()}</div>
            <div className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">Students</div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-base font-black text-slate-900">{(stats.results ?? 0).toLocaleString()}</div>
            <div className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">Results</div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-base font-black text-slate-900">{stats.subjects.toLocaleString()}</div>
            <div className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">Subjects</div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-base font-black text-slate-900">{formatBytes(stats.db_size_bytes)}</div>
            <div className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">Local DB</div>
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`p-3 rounded-xl border text-xs font-semibold flex items-start space-x-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          )}
          <span className="break-words">{feedback.message}</span>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <button
          type="button"
          onClick={() => void handleDownloadJson()}
          disabled={downloadingJson}
          className="min-h-[46px] px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center space-x-2 transition cursor-pointer disabled:opacity-60"
        >
          <Download className="w-4 h-4 shrink-0" />
          <span>{downloadingJson ? 'Preparing...' : 'Download Full Backup (JSON)'}</span>
        </button>

        <button
          type="button"
          onClick={() => void handleDownloadCsv()}
          disabled={downloadingCsv}
          className="min-h-[46px] px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center justify-center space-x-2 transition cursor-pointer disabled:opacity-60"
        >
          <FileSpreadsheet className="w-4 h-4 shrink-0" />
          <span>{downloadingCsv ? 'Exporting...' : 'Export Questions (Excel CSV)'}</span>
        </button>

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={restoring}
          className="min-h-[46px] px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center space-x-2 transition cursor-pointer disabled:opacity-60"
        >
          <Upload className="w-4 h-4 shrink-0" />
          <span>{restoring ? 'Restoring...' : 'Restore Backup (JSON)'}</span>
        </button>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => void handleRestoreFileChange(e)}
      />

      <label className="inline-flex items-center space-x-2 text-[11px] text-slate-600 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={overwriteExisting}
          onChange={(e) => setOverwriteExisting(e.target.checked)}
          className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500"
        />
        <span>
          Overwrite existing records on restore (unchecked = safe merge, only missing data added)
        </span>
      </label>
    </div>
  );
};
