import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';
import { ExamPattern, VisualPdfDocument } from '../../types';
import { ManualZeroAiPdfWorkspace } from './ManualZeroAiPdfWorkspace';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cpu,
  ExternalLink,
  FileText,
  HardDrive,
  KeyRound,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  XCircle,
  Zap,
} from 'lucide-react';

type ExtractionEngineMode = 'hybrid_auto' | 'offline_ocr' | 'ai_batch';

interface FreeHybridPdfExtractorProps {
  onOpenInStudio: (docId: string) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatModeLabel(mode?: string): string {
  switch (String(mode || 'standard').toLowerCase()) {
    case 'hybrid_auto':
      return 'Hybrid Auto (Batch AI + Free OCR)';
    case 'offline_ocr':
      return '100% Free Offline OCR';
    case 'ai_batch':
      return 'Multi-Page AI Batch';
    case 'manual_render':
      return 'Manual Pages Only (Zero AI)';
    default:
      return 'Standard Single-Page AI';
  }
}

export const FreeHybridPdfExtractor: React.FC<FreeHybridPdfExtractorProps> = ({
  onOpenInStudio,
}) => {
  const [documents, setDocuments] = useState<VisualPdfDocument[]>([]);
  const [patterns, setPatterns] = useState<ExamPattern[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(true);
  const [workerBusy, setWorkerBusy] = useState(false);
  const [keyPoolCount, setKeyPoolCount] = useState(0);
  const [quotaRateLimited, setQuotaRateLimited] = useState(false);

  // Selected engine settings
  const [engineMode, setEngineMode] = useState<ExtractionEngineMode>('hybrid_auto');
  const [batchPagesPerCall, setBatchPagesPerCall] = useState<number>(4);

  // Upload form
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [examName, setExamName] = useState('');
  const [examYear, setExamYear] = useState('');
  const [shift, setShift] = useState('');
  const [examPatternId, setExamPatternId] = useState('');
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busyDocId, setBusyDocId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<VisualPdfDocument | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(
    null
  );

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoadingDocs(true);
    try {
      const [docsRes, patternsRes] = await Promise.all([
        api.getVisualPdfDocuments(),
        api.getExamPatterns().catch(() => ({ patterns: [] })),
      ]);
      setDocuments(docsRes.documents || []);
      setWorkerBusy(Boolean(docsRes.worker_busy));
      setKeyPoolCount(
        typeof docsRes.gemini_keys_count === 'number'
          ? docsRes.gemini_keys_count
          : docsRes.gemini_configured
          ? 1
          : 0
      );
      setQuotaRateLimited(Boolean(docsRes.gemini_quota_rate_limited));
      if (patternsRes.patterns) setPatterns(patternsRes.patterns);
    } catch (err: any) {
      if (!silent) {
        setBanner({
          type: 'error',
          text: err?.message || 'Failed to load Hybrid PDF Extractor status.',
        });
      }
    } finally {
      if (!silent) setLoadingDocs(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    const hasRunning =
      workerBusy ||
      documents.some((d) =>
        ['UPLOADED', 'QUEUED', 'RENDERING', 'RENDERING_PAGES', 'PROCESSING', 'EXTRACTING'].includes(
          String(d.status || '').trim().toUpperCase()
        )
      );
    if (!hasRunning) return;
    const timer = setInterval(() => {
      loadData(true);
    }, 2800);
    return () => clearInterval(timer);
  }, [workerBusy, documents, loadData]);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedFiles.length === 0) {
      setBanner({ type: 'error', text: 'Select at least one PDF file to start extraction.' });
      return;
    }
    setUploading(true);
    setBanner(null);
    try {
      const res = await api.uploadVisualPdfs({
        files: selectedFiles,
        exam_name: examName.trim() || undefined,
        exam_year: examYear.trim() || undefined,
        shift: shift.trim() || undefined,
        exam_pattern_id: examPatternId || undefined,
        allow_duplicate: allowDuplicate,
        extraction_mode: engineMode,
        batch_pages_per_call: batchPagesPerCall,
      });
      const count = res.uploaded?.length || 0;
      const warnText =
        res.warnings?.length > 0
          ? ` Warnings: ${res.warnings.map((w: any) => `${w.filename}: ${w.reason}`).join(' | ')}`
          : '';
      setBanner({
        type: 'success',
        text: `Queued ${count} PDF${count === 1 ? '' : 's'} using ${formatModeLabel(engineMode)}.${warnText}`,
      });
      setSelectedFiles([]);
      await loadData(true);
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Upload failed.' });
    } finally {
      setUploading(false);
    }
  };

  const handleRunModeOnDoc = async (
    doc: VisualPdfDocument,
    mode: ExtractionEngineMode,
    onlyIncomplete = false
  ) => {
    setBusyDocId(doc.id);
    setBanner(null);
    try {
      await api.reprocessVisualPdfDocumentMode(doc.id, {
        extraction_mode: mode,
        batch_pages_per_call: batchPagesPerCall,
        only_incomplete: onlyIncomplete,
      });
      setBanner({
        type: 'success',
        text: `Started "${doc.original_filename}" in ${formatModeLabel(mode)}${
          onlyIncomplete ? ' (pending/failed pages only)' : ' (all pages)'
        }.`,
      });
      await loadData(true);
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to start extraction mode.' });
    } finally {
      setBusyDocId(null);
    }
  };

  const handleCancelDoc = async (doc: VisualPdfDocument) => {
    if (!doc.latest_job_id) return;
    setBusyDocId(doc.id);
    try {
      await api.cancelVisualPdfJob(doc.latest_job_id);
      await loadData(true);
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to cancel active job.' });
    } finally {
      setBusyDocId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteVisualPdfDocument(deleteTarget.id);
      setDeleteTarget(null);
      setBanner({ type: 'success', text: 'PDF document and extracted staging files deleted.' });
      await loadData(true);
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Delete failed.' });
    } finally {
      setDeleting(false);
    }
  };

  const handleDeleteFailedAll = async () => {
    setBusyDocId('ALL_FAILED');
    try {
      const res = await api.deleteFailedVisualPdfDocuments();
      setBanner({
        type: 'success',
        text: `Cleaned ${res.deleted_count || 0} failed or cancelled PDF document(s).`,
      });
      await loadData(true);
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Cleanup failed.' });
    } finally {
      setBusyDocId(null);
    }
  };

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-display font-bold text-slate-900 flex items-center gap-2.5">
            <Cpu className="w-6 h-6 text-emerald-600 shrink-0" />
            <span>Free Hybrid &amp; Multi-Key PDF Extractor</span>
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Zero-quota-halt PDF extraction combining 100% Free Local Offline OCR + Pixel Auto-Crop with
            4-page AI Batching and automatic multi-key failover. Existing AI PDF Visual Extractor remains untouched above.
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadData(false)}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-xs font-semibold cursor-pointer self-start"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingDocs ? 'animate-spin' : ''}`} />
          <span>Refresh Queue</span>
        </button>
      </div>

      {banner && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-start justify-between gap-3 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : banner.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-900'
              : 'bg-blue-50 border-blue-200 text-blue-900'
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-current opacity-70 hover:opacity-100 font-bold cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Multi-Key Rotation & Free Local OCR Status Strip */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Server Gemini Key Pool
            </span>
            <KeyRound className="w-4 h-4 text-blue-600" />
          </div>
          <div className="text-lg font-bold text-slate-900">
            {keyPoolCount === 0
              ? '0 Keys Configured'
              : keyPoolCount === 1
              ? '1 Server Key Active'
              : `${keyPoolCount} Keys Configured (Auto-Rotate)`}
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            To use a second free Gemini API key, add <code className="font-mono text-slate-800">GEMINI_API_KEY_2</code>{' '}
            (and optional <code className="font-mono text-slate-800">GEMINI_API_KEY_3</code>) inside{' '}
            <strong>Settings &rarr; Secrets</strong>. Keys rotate automatically on 429 limits without exposing secrets.
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              AI Quota &amp; Routing Health
            </span>
            {quotaRateLimited ? (
              <AlertTriangle className="w-4 h-4 text-amber-600" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
            )}
          </div>
          <div
            className={`text-lg font-bold ${
              quotaRateLimited ? 'text-amber-700' : 'text-emerald-700'
            }`}
          >
            {keyPoolCount === 0
              ? 'Offline OCR Primary'
              : quotaRateLimited
              ? 'AI Cooldown — Offline Auto-Fallback'
              : 'Batch AI + Failover Ready'}
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Uses <code className="font-mono text-slate-800">gemini-3.5-flash-lite</code> +{' '}
            <code className="font-mono text-slate-800">gemini-4-hydrogen</code>. When quota hits 429,
            Hybrid Auto finishes remaining pages locally without stopping.
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Local Free OCR &amp; Cropper
            </span>
            <HardDrive className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-lg font-bold text-slate-900">Tesseract + Pixel Ink Engine</div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Unlimited free local extraction: detects SSC green ticks &amp; red crosses, isolates stem
            diagrams, and crops separate option figures automatically at zero API cost.
          </p>
        </div>
      </div>

      {/* Mode Selection + Upload Form */}
      <form
        onSubmit={handleUpload}
        className="bg-white border border-slate-200 rounded-xl p-5 space-y-5"
      >
        <div className="space-y-2">
          <label className="block text-xs font-bold uppercase tracking-wider text-slate-600">
            1. Choose Extraction Engine Mode
          </label>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={() => setEngineMode('hybrid_auto')}
              className={`text-left p-3.5 rounded-xl border transition cursor-pointer ${
                engineMode === 'hybrid_auto'
                  ? 'border-emerald-600 bg-emerald-50/70 ring-1 ring-emerald-600'
                  : 'border-slate-200 hover:border-slate-300 bg-white'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                  <Zap className="w-4 h-4 text-emerald-600" />
                  Hybrid Auto (Best Free Balance)
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1">
                Sends {batchPagesPerCall} pages per Gemini call across your key pool, then automatically
                switches to 100% Free Local OCR on quota limits. Zero failed pages.
              </p>
            </button>

            <button
              type="button"
              onClick={() => setEngineMode('offline_ocr')}
              className={`text-left p-3.5 rounded-xl border transition cursor-pointer ${
                engineMode === 'offline_ocr'
                  ? 'border-blue-600 bg-blue-50/70 ring-1 ring-blue-600'
                  : 'border-slate-200 hover:border-slate-300 bg-white'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                  <HardDrive className="w-4 h-4 text-blue-600" />
                  100% Free Offline OCR Only
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1">
                Zero Gemini API requests consumed. Best for unlimited bulk PDFs, SSC response sheets,
                and pure offline diagram cropping.
              </p>
            </button>

            <button
              type="button"
              onClick={() => setEngineMode('ai_batch')}
              className={`text-left p-3.5 rounded-xl border transition cursor-pointer ${
                engineMode === 'ai_batch'
                  ? 'border-indigo-600 bg-indigo-50/70 ring-1 ring-indigo-600'
                  : 'border-slate-200 hover:border-slate-300 bg-white'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-indigo-600" />
                  Multi-Page AI Batch Only
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1">
                Saves 4x API quota by grouping {batchPagesPerCall} pages per AI request across configured
                Gemini keys without falling back to local OCR.
              </p>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Exam Name</label>
            <input
              type="text"
              value={examName}
              onChange={(e) => setExamName(e.target.value)}
              placeholder="e.g. SSC CGL Tier-1"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Year</label>
            <input
              type="text"
              value={examYear}
              onChange={(e) => setExamYear(e.target.value)}
              placeholder="e.g. 2024"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Shift / Paper</label>
            <input
              type="text"
              value={shift}
              onChange={(e) => setShift(e.target.value)}
              placeholder="e.g. Shift 1 Morning"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Exam Pattern</label>
            <select
              value={examPatternId}
              onChange={(e) => setExamPatternId(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="">Auto-detect Pattern</option>
              {patterns.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Pages per AI Batch Call
            </label>
            <select
              value={batchPagesPerCall}
              onChange={(e) => setBatchPagesPerCall(Number(e.target.value))}
              disabled={engineMode === 'offline_ocr'}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white disabled:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value={3}>3 Pages / Call (High Detail)</option>
              <option value={4}>4 Pages / Call (Balanced)</option>
              <option value={5}>5 Pages / Call (Max Quota Save)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer">
              <Upload className="w-4 h-4" />
              <span>Select PDF Files</span>
              <input
                type="file"
                accept="application/pdf,.pdf"
                multiple
                onChange={(e) => setSelectedFiles(Array.from(e.target.files || []))}
                className="hidden"
              />
            </label>

            <span className="text-xs text-slate-600">
              {selectedFiles.length > 0
                ? `${selectedFiles.length} PDF(s) ready: ${selectedFiles.map((f) => f.name).join(', ')}`
                : 'Supports multi-file queue (up to 60 MB each)'}
            </span>

            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={allowDuplicate}
                onChange={(e) => setAllowDuplicate(e.target.checked)}
                className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              <span>Re-upload even if duplicate</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={uploading || selectedFiles.length === 0}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
          >
            {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            <span>Start Extraction ({formatModeLabel(engineMode)})</span>
          </button>
        </div>
      </form>

      {/* Queue & Mode-Switch Recovery Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Layers className="w-4 h-4 text-slate-600" />
              <span>PDF Queue &amp; One-Click Free Mode Recovery</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Resume any stuck, partial, or failed PDF directly in 100% Free Offline OCR or Hybrid Auto, then open Review Studio to approve &amp; publish.
            </p>
          </div>

          {documents.some((d) =>
            ['failed', 'cancelled'].includes(String(d.status || '').toLowerCase())
          ) && (
            <button
              type="button"
              disabled={busyDocId === 'ALL_FAILED'}
              onClick={handleDeleteFailedAll}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete All Failed PDFs</span>
            </button>
          )}
        </div>

        {loadingDocs ? (
          <div className="p-10 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Loading extraction queue...</span>
          </div>
        ) : documents.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No PDFs uploaded yet. Upload a PDF above to extract questions in Hybrid or Free Offline mode.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {documents.map((doc) => {
              const statusUpper = String(doc.status || '').toUpperCase();
              const isRunning = [
                'UPLOADED',
                'QUEUED',
                'RENDERING',
                'RENDERING_PAGES',
                'PROCESSING',
                'EXTRACTING',
              ].includes(statusUpper);
              const hasIncomplete =
                Number(doc.failed_pages_count || 0) > 0 ||
                statusUpper === 'FAILED' ||
                statusUpper === 'PARTIALLY_COMPLETED' ||
                statusUpper === 'CANCELLED';

              return (
                <div
                  key={doc.id}
                  className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/70 transition"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <FileText className="w-4 h-4 text-slate-500 shrink-0" />
                      <span className="font-semibold text-sm text-slate-900 truncate max-w-md">
                        {doc.original_filename}
                      </span>
                      <span
                        className={`text-xs font-bold uppercase ${
                          statusUpper === 'COMPLETED'
                            ? 'text-emerald-700'
                            : isRunning
                            ? 'text-blue-700'
                            : statusUpper === 'PARTIALLY_COMPLETED'
                            ? 'text-amber-700'
                            : 'text-rose-700'
                        }`}
                      >
                        {statusUpper} ({Number(doc.progress_percent || 0).toFixed(0)}%)
                      </span>
                    </div>

                    <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span>Mode: {formatModeLabel(doc.extraction_mode)}</span>
                      <span>Pages: {doc.total_pages}</span>
                      <span>Extracted: {doc.extracted_questions_count} Qs</span>
                      <span>Visual Crops: {doc.assets_count}</span>
                      <span>Review: {doc.needs_review_count}</span>
                      {Number(doc.failed_pages_count || 0) > 0 && (
                        <span className="text-rose-700 font-semibold">
                          Failed Pages: {doc.failed_pages_count}
                        </span>
                      )}
                      <span>Size: {formatBytes(doc.file_size_bytes)}</span>
                    </div>

                    {doc.last_error && (
                      <div className="text-xs text-rose-700 truncate max-w-2xl">
                        Note: {doc.last_error}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isRunning && doc.latest_job_id && (
                      <button
                        type="button"
                        disabled={busyDocId === doc.id}
                        onClick={() => handleCancelDoc(doc)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-semibold cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Cancel</span>
                      </button>
                    )}

                    {!isRunning && (
                      <>
                        <button
                          type="button"
                          disabled={busyDocId === doc.id}
                          onClick={() =>
                            handleRunModeOnDoc(doc, 'offline_ocr', hasIncomplete && doc.extracted_questions_count > 0)
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-800 text-xs font-semibold cursor-pointer"
                        >
                          {busyDocId === doc.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <HardDrive className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {hasIncomplete && doc.extracted_questions_count > 0
                              ? 'Finish Pending Free OCR'
                              : 'Run Free Offline OCR'}
                          </span>
                        </button>

                        <button
                          type="button"
                          disabled={busyDocId === doc.id}
                          onClick={() =>
                            handleRunModeOnDoc(doc, 'hybrid_auto', hasIncomplete && doc.extracted_questions_count > 0)
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold cursor-pointer"
                        >
                          <Zap className="w-3.5 h-3.5" />
                          <span>Run Hybrid Auto</span>
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => onOpenInStudio(doc.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                    >
                      <span>Open Review &amp; Publish Studio</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => setDeleteTarget(doc)}
                      aria-label={`Delete ${doc.original_filename}`}
                      className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-rose-600 hover:border-rose-200 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 border border-slate-200 shadow-xl">
            <h3 className="text-base font-bold text-slate-900">Delete PDF Extraction Record?</h3>
            <p className="text-sm text-slate-600">
              Delete <strong>{deleteTarget.original_filename}</strong> and its staging crops? Questions
              already approved into Question Bank or published Exams will stay untouched.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Delete Permanently</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* New Dedicated Section: Zero-AI Manual Page-by-Page Crop & Edit Studio */}
      <ManualZeroAiPdfWorkspace
        documents={documents}
        patterns={patterns}
        onRefreshQueue={() => loadData(true)}
        onOpenInStudio={onOpenInStudio}
      />
    </div>
  );
};
