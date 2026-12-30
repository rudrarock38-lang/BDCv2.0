import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import {
  syncVaultFileToFirestore,
  syncVaultFolderToFirestore,
} from '../../lib/firestoreSync';
import { publishExamWithDriveAndFirestore } from '../../lib/hybridCloudSync';
import {
  ExamPattern,
  VisualAssetAssociation,
  VisualPdfDocument,
  VisualPdfPage,
  VisualExtractedQuestion,
} from '../../types';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Crop,
  Eye,
  FileSearch,
  FileText,
  Image as ImageIcon,
  KeyRound,
  Languages,
  Layers,
  Link2,
  Loader2,
  Maximize2,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

const OPTION_KEYS = ['A', 'B', 'C', 'D'] as const;

const ROLE_OPTIONS = [
  { value: 'MAIN_DIAGRAM', label: 'Main Question Diagram' },
  { value: 'SUPPORTING_DIAGRAM', label: 'Supporting Diagram' },
  { value: 'OPTION_A', label: 'Option A Image' },
  { value: 'OPTION_B', label: 'Option B Image' },
  { value: 'OPTION_C', label: 'Option C Image' },
  { value: 'OPTION_D', label: 'Option D Image' },
  { value: 'QUESTION_TEXT_CROP', label: 'Question Text Region' },
];

const ROLE_COLORS: Record<string, { border: string; labelBg: string; tag: string }> = {
  MAIN_DIAGRAM: { border: '#4F46E5', labelBg: '#4F46E5', tag: 'Main Diagram' },
  SUPPORTING_DIAGRAM: { border: '#2563EB', labelBg: '#2563EB', tag: 'Supporting' },
  OPTION_A: { border: '#059669', labelBg: '#059669', tag: 'Opt A' },
  OPTION_B: { border: '#059669', labelBg: '#059669', tag: 'Opt B' },
  OPTION_C: { border: '#059669', labelBg: '#059669', tag: 'Opt C' },
  OPTION_D: { border: '#059669', labelBg: '#059669', tag: 'Opt D' },
  AI_RECONSTRUCTED: { border: '#7C3AED', labelBg: '#7C3AED', tag: 'AI SVG' },
  QUESTION_TEXT_CROP: { border: '#D97706', labelBg: '#D97706', tag: 'Text Crop' },
};

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getStatusColorClass(status: string): string {
  switch (String(status || '').trim().toUpperCase()) {
    case 'APPROVED':
    case 'READY_FOR_REVIEW':
    case 'COMPLETED':
    case 'HIGH':
      return 'text-emerald-700';
    case 'NEEDS_REVIEW':
    case 'PARTIALLY_COMPLETED':
    case 'MEDIUM':
      return 'text-amber-700';
    case 'FAILED':
    case 'REJECTED':
    case 'LOW':
    case 'CANCELLED':
      return 'text-rose-700';
    case 'RENDERING':
    case 'RENDERING_PAGES':
    case 'EXTRACTING':
    case 'QUEUED':
    case 'PROCESSING':
    case 'UPLOADED':
      return 'text-blue-700';
    default:
      return 'text-slate-600';
  }
}

function explainExtractionFailureReason(rawError?: string | null): { title: string; reason: string } {
  const msg = String(rawError || '').trim();
  const lower = msg.toLowerCase();
  if (!msg) {
    return {
      title: 'No Questions Detected / Incomplete Scan',
      reason:
        'AI could not isolate clear question boundaries on this page (often due to cover/instruction pages, blurry text, or dense multi-column overlap). Try HD 360-DPI Scan, Drag-Box Region Extract, or Manual Entry.',
    };
  }
  if (lower.includes('429') || lower.includes('quota') || lower.includes('rate limit') || lower.includes('resource_exhausted')) {
    return {
      title: 'Gemini AI Rate Limit / Quota Exhausted',
      reason:
        'Too many concurrent requests hit the Gemini API quota limit. Wait 30–60 seconds and click Retry Failed Pages, or enter this page manually below.',
    };
  }
  if (lower.includes('api key') || lower.includes('api_key') || lower.includes('gemini_api_key') || lower.includes('401') || lower.includes('403')) {
    return {
      title: 'Missing or Invalid Gemini API Key',
      reason:
        'Server AI authentication failed. Check GEMINI_API_KEY configuration on the server, or add questions using the Manual Question Entry form.',
    };
  }
  if (lower.includes('503') || lower.includes('504') || lower.includes('timeout') || lower.includes('unavailable') || lower.includes('overloaded') || lower.includes('fetch failed') || lower.includes('network')) {
    return {
      title: 'AI Model Busy or Page Timeout',
      reason:
        'Gemini Vision timed out or was temporarily overloaded on this heavy page. Use Drag-Box Region Extract to scan 1–2 questions at a time, or click Retry.',
    };
  }
  if (lower.includes('json') || lower.includes('syntaxerror') || lower.includes('unterminated') || lower.includes('parse') || lower.includes('truncated')) {
    return {
      title: 'Dense Page Output Truncated (JSON Parse Error)',
      reason:
        'This page has too many questions/symbols for a single AI response, cutting off the structured output. Drag a smaller box around 1–2 questions on the page to extract cleanly.',
    };
  }
  if (lower.includes('ghostscript') || lower.includes('render') || lower.includes('password') || lower.includes('encrypted') || lower.includes('corrupt')) {
    return {
      title: 'PDF Page Rendering Failed',
      reason:
        'Ghostscript could not render this PDF page to PNG (possibly password-protected, encrypted, or corrupted PDF stream). Re-save an unlocked PDF and upload again.',
    };
  }
  return {
    title: 'Page Extraction Error',
    reason:
      'Automatic AI parsing failed on this page. You can click HD 360-DPI Scan, draw a box around specific questions for Region AI Extract, or type the question manually.',
  };
}

export const PdfVisualIntelligence: React.FC<{ initialDocId?: string | null }> = ({ initialDocId }) => {
  // Dashboard state
  const [documents, setDocuments] = useState<VisualPdfDocument[]>([]);
  const [patterns, setPatterns] = useState<ExamPattern[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(true);
  const [geminiConfigured, setGeminiConfigured] = useState(true);
  const [workerBusy, setWorkerBusy] = useState(false);

  // Upload form state
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [examName, setExamName] = useState('');
  const [examYear, setExamYear] = useState('');
  const [shift, setShift] = useState('');
  const [examPatternId, setExamPatternId] = useState('');
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [bannerMessage, setBannerMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Studio state
  const [activeDocId, setActiveDocId] = useState<string | null>(initialDocId || null);
  const [activeDoc, setActiveDoc] = useState<VisualPdfDocument | null>(null);
  const [pages, setPages] = useState<VisualPdfPage[]>([]);
  const [sharedAssets, setSharedAssets] = useState<any[]>([]);
  const [activePageNumber, setActivePageNumber] = useState<number | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [diagramOnly, setDiagramOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [questions, setQuestions] = useState<VisualExtractedQuestion[]>([]);
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [selectedQuestionId, setSelectedQuestionId] = useState<string | null>(null);

  // Right pane mode & editable draft state
  const [rightTab, setRightTab] = useState<'edit' | 'preview'>('edit');
  const [previewLang, setPreviewLang] = useState<'en' | 'hi'>('en');
  const [draft, setDraft] = useState<any>(null);
  const [savingQuestion, setSavingQuestion] = useState(false);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [translatingLang, setTranslatingLang] = useState<'en' | 'hi' | null>(null);
  const [translatingAll, setTranslatingAll] = useState(false);
  const [aiFixing, setAiFixing] = useState(false);
  const [matchingKeys, setMatchingKeys] = useState(false);
  const [reprocessingMode, setReprocessingMode] = useState<'normal' | 'hd' | null>(null);
  const [retryingFailedPages, setRetryingFailedPages] = useState(false);
  const [manualExtractOpen, setManualExtractOpen] = useState(false);
  const [regionExtracting, setRegionExtracting] = useState(false);
  const [ocrFillingRegion, setOcrFillingRegion] = useState(false);
  const [regionDragAction, setRegionDragAction] = useState<'ai_region' | 'manual_diagram'>('ai_region');
  const [regionExtractEngine, setRegionExtractEngine] = useState<'auto' | 'ai' | 'offline_ocr'>('auto');
  const [insertAfterQuestionId, setInsertAfterQuestionId] = useState<string>('END');
  const [replaceTargetQuestionId, setReplaceTargetQuestionId] = useState<string>('');
  const [reorderingQs, setReorderingQs] = useState(false);
  const [confirmDeleteQId, setConfirmDeleteQId] = useState<string | null>(null);
  const [deletingQId, setDeletingQId] = useState<string | null>(null);
  const [manualSaving, setManualSaving] = useState(false);
  const [manualForm, setManualForm] = useState({
    question_number_raw: '',
    question_en: '',
    question_hi: '',
    option_a_en: '',
    option_a_hi: '',
    option_b_en: '',
    option_b_hi: '',
    option_c_en: '',
    option_c_hi: '',
    option_d_en: '',
    option_d_hi: '',
    correct_option: '' as '' | 'A' | 'B' | 'C' | 'D',
    subject_name: 'General Awareness',
    difficulty: 'medium' as 'easy' | 'medium' | 'hard',
    explanation_en: '',
    main_diagram_bbox: null as [number, number, number, number] | null,
    question_text_bbox: null as [number, number, number, number] | null,
  });
  const [rebuildingAssetId, setRebuildingAssetId] = useState<string | null>(null);
  const [batchApproving, setBatchApproving] = useState(false);
  const [deleteDocTarget, setDeleteDocTarget] = useState<VisualPdfDocument | null>(null);
  const [confirmDeleteFailedModal, setConfirmDeleteFailedModal] = useState(false);
  const [deletingDoc, setDeletingDoc] = useState(false);

  // Direct Publish Exam Modal State
  const [publishDocTarget, setPublishDocTarget] = useState<VisualPdfDocument | null>(null);
  const [publishingExam, setPublishingExam] = useState(false);
  const [publishForm, setPublishForm] = useState({
    name: '',
    exam_category: '',
    exam_type: 'PYQ Test',
    duration_minutes: 60,
    positive_marks: 2,
    negative_marks: 0.5,
    status: 'live' as 'live' | 'scheduled' | 'draft',
    start_datetime: '',
    end_datetime: '',
    language_mode: 'bilingual' as 'bilingual' | 'en' | 'hi',
    include_ready_unapproved: true,
    results_published: true,
    calculator_enabled: true,
    allow_reattempt: true,
    admit_card_enabled: true,
    instructions: '',
  });

  // Left pane: Manual Recropper, Full-Page Crop Studio & Zoom Modal
  const [cropPageNumber, setCropPageNumber] = useState<number>(1);
  const [recropMode, setRecropMode] = useState(false);
  const [recropRole, setRecropRole] = useState<string>('MAIN_DIAGRAM');
  const [recropTargetAssocId, setRecropTargetAssocId] = useState<string | null>(null);
  const [replaceExistingCrop, setReplaceExistingCrop] = useState(true);
  const [cleanCropMarks, setCleanCropMarks] = useState(true);
  const [savingCrop, setSavingCrop] = useState(false);
  const [dragBox, setDragBox] = useState<{ startX: number; startY: number; curX: number; curY: number } | null>(null);
  const [anchorPoint, setAnchorPoint] = useState<{ x: number; y: number } | null>(null);
  const [hoverPreviewPt, setHoverPreviewPt] = useState<{ x: number; y: number } | null>(null);
  const [isActivelyDragging, setIsActivelyDragging] = useState(false);
  const dragSessionRef = useRef<{
    mode: 'draw' | 'move' | 'nw' | 'ne' | 'sw' | 'se';
    startPt: { x: number; y: number };
    initBox: [number, number, number, number];
    prevDragBox: { startX: number; startY: number; curX: number; curY: number } | null;
    moved: boolean;
  } | null>(null);
  const pageContainerRef = useRef<HTMLDivElement | null>(null);
  const fullPageContainerRef = useRef<HTMLDivElement | null>(null);
  const [fullPageCropOpen, setFullPageCropOpen] = useState(false);
  const [fullPageZoom, setFullPageZoom] = useState<'fit' | 100 | 140 | 180 | 225>('fit');
  const [lastSavedCropPreview, setLastSavedCropPreview] = useState<{
    assetId: string;
    role: string;
    questionId: string;
    savedAt: number;
  } | null>(null);
  const [zoomImageUrl, setZoomImageUrl] = useState<string | null>(null);
  const [uploadAssetRole, setUploadAssetRole] = useState<string>('SUPPORTING_DIAGRAM');
  const [selectedSharedAssetId, setSelectedSharedAssetId] = useState<string>('');

  useEffect(() => {
    setAnchorPoint(null);
    setHoverPreviewPt(null);
    dragSessionRef.current = null;
    setIsActivelyDragging(false);
  }, [cropPageNumber, activePageNumber, selectedQuestionId, recropMode, fullPageCropOpen, manualExtractOpen]);

  useEffect(() => {
    if (!fullPageCropOpen && !zoomImageUrl) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (zoomImageUrl) {
          setZoomImageUrl(null);
        } else if (fullPageCropOpen) {
          setFullPageCropOpen(false);
          setDragBox(null);
          setAnchorPoint(null);
          setHoverPreviewPt(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullPageCropOpen, zoomImageUrl]);

  const loadDocuments = useCallback(async (silent = false) => {
    if (!silent) setLoadingDocs(true);
    try {
      const [docsRes, patternsRes] = await Promise.all([
        api.getVisualPdfDocuments(),
        api.getExamPatterns().catch(() => ({ patterns: [] })),
      ]);
      setDocuments(docsRes.documents || []);
      setWorkerBusy(Boolean(docsRes.worker_busy));
      setGeminiConfigured(Boolean(docsRes.gemini_configured));
      if (patternsRes.patterns) setPatterns(patternsRes.patterns);
    } catch (err: any) {
      if (!silent) {
        setBannerMessage({ type: 'error', text: err?.message || 'Failed to load PDF intelligence queue.' });
      }
    } finally {
      if (!silent) setLoadingDocs(false);
    }
  }, []);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  useEffect(() => {
    if (initialDocId) {
      setActiveDocId(initialDocId);
    }
  }, [initialDocId]);

  // Poll queue while jobs are active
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
      loadDocuments(true);
    }, 2500);
    return () => clearInterval(timer);
  }, [documents, workerBusy, loadDocuments]);

  const loadStudioDocument = useCallback(
    async (docId: string) => {
      setLoadingQuestions(true);
      try {
        const [detailRes, qRes] = await Promise.all([
          api.getVisualPdfDocumentDetail(docId),
          api.getVisualPdfQuestions(docId, {
            page_number: activePageNumber === 'all' ? undefined : activePageNumber,
            verification_status: statusFilter === 'ALL' ? undefined : statusFilter,
            has_diagram: diagramOnly ? 'true' : undefined,
            search: searchQuery.trim() || undefined,
          }),
        ]);
        setActiveDoc(detailRes.document);
        setPages(detailRes.pages || []);
        setSharedAssets(detailRes.shared_assets || []);
        const list = qRes.questions || [];
        setQuestions(list);
        if (list.length > 0) {
          setSelectedQuestionId((prev) => (prev && list.some((q: any) => q.id === prev) ? prev : list[0].id));
        } else {
          setSelectedQuestionId(null);
        }
      } catch (err: any) {
        setBannerMessage({ type: 'error', text: err?.message || 'Failed to load document studio.' });
      } finally {
        setLoadingQuestions(false);
      }
    },
    [activePageNumber, statusFilter, diagramOnly, searchQuery]
  );

  useEffect(() => {
    if (activeDocId) {
      loadStudioDocument(activeDocId);
    }
  }, [activeDocId, loadStudioDocument]);

  const activeQuestion = useMemo(
    () => questions.find((q) => q.id === selectedQuestionId) || null,
    [questions, selectedQuestionId]
  );

  // Sync draft form + canvas page when selected question changes
  useEffect(() => {
    if (!activeQuestion) {
      setDraft(null);
      return;
    }
    setCropPageNumber(activeQuestion.page_number || 1);
    const optMap: Record<string, { text_en: string; text_hi: string }> = {};
    for (const k of OPTION_KEYS) {
      const found = activeQuestion.options?.find((o) => o.option_key === k);
      optMap[k] = {
        text_en: found?.text_en || '',
        text_hi: found?.text_hi || '',
      };
    }
    setDraft({
      question_number_raw: activeQuestion.question_number_raw || '',
      question_en: activeQuestion.question_en || '',
      question_hi: activeQuestion.question_hi || '',
      explanation_en: activeQuestion.explanation_en || '',
      explanation_hi: activeQuestion.explanation_hi || '',
      correct_option: activeQuestion.correct_option || '',
      subject_name: activeQuestion.subject_name || 'General Awareness',
      topic_name: activeQuestion.topic_name || '',
      difficulty: activeQuestion.difficulty || 'medium',
      verification_notes: activeQuestion.verification_notes || '',
      options: optMap,
    });
    setConfirmDeleteQId(null);
  }, [activeQuestion]);

  const activeCropPage = useMemo(
    () => pages.find((p) => p.page_number === cropPageNumber) || pages[0] || null,
    [pages, cropPageNumber]
  );

  const failedPages = useMemo(
    () =>
      pages.filter(
        (p) =>
          String(p.extraction_status || '').toUpperCase() === 'FAILED' ||
          String(p.render_status || '').toUpperCase() === 'FAILED'
      ),
    [pages]
  );

  const activeRecoveryPage = useMemo(() => {
    if (activePageNumber !== 'all') {
      return pages.find((p) => p.page_number === activePageNumber) || activeCropPage || null;
    }
    return pages.find((p) => p.page_number === cropPageNumber) || failedPages[0] || pages[0] || null;
  }, [activePageNumber, pages, activeCropPage, cropPageNumber, failedPages]);

  const recoveryPageQuestions = useMemo(() => {
    if (!activeRecoveryPage) return [];
    return questions.filter((q) => q.page_number === activeRecoveryPage.page_number);
  }, [questions, activeRecoveryPage]);

  // Replace/update question in list seamlessly after mutations
  const syncUpdatedQuestion = (updated: VisualExtractedQuestion) => {
    setQuestions((prev) => prev.map((q) => (q.id === updated.id ? updated : q)));
  };

  // ---------------- UPLOAD HANDLERS ----------------
  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedFiles.length === 0) {
      setBannerMessage({ type: 'error', text: 'Select at least one PDF file to upload.' });
      return;
    }
    setUploading(true);
    setBannerMessage(null);
    try {
      const res = await api.uploadVisualPdfs({
        files: selectedFiles,
        exam_name: examName.trim() || undefined,
        exam_year: examYear.trim() || undefined,
        shift: shift.trim() || undefined,
        exam_pattern_id: examPatternId || undefined,
        allow_duplicate: allowDuplicate,
      });
      const uploadedCount = res.uploaded?.length || 0;
      const warnCount = res.warnings?.length || 0;
      if (uploadedCount > 0) {
        setBannerMessage({
          type: warnCount > 0 ? 'info' : 'success',
          text: `${uploadedCount} PDF(s) queued for high-res page rendering and visual extraction.${
            warnCount > 0 ? ` (${warnCount} skipped/warning: ${res.warnings.map((w: any) => w.reason).join('; ')})` : ''
          }`,
        });
        setSelectedFiles([]);
      } else {
        setBannerMessage({
          type: 'error',
          text: res.warnings?.[0]?.reason || 'No PDF files were accepted.',
        });
      }
      await loadDocuments(true);
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'PDF upload failed.' });
    } finally {
      setUploading(false);
    }
  };

  // ---------------- JOB & PAGE ACTIONS ----------------
  const handleCancelJob = async (jobId: string) => {
    try {
      await api.cancelVisualPdfJob(jobId);
      setBannerMessage({ type: 'info', text: 'Cancellation requested for active extraction job.' });
      await loadDocuments(true);
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Failed to cancel job.' });
    }
  };

  const handleRetryJob = async (jobId: string) => {
    try {
      await api.retryVisualPdfJob(jobId);
      setBannerMessage({ type: 'success', text: 'Extraction job re-queued from last unfinished page.' });
      await loadDocuments(true);
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Failed to retry job.' });
    }
  };

  const handleDeleteDoc = (doc: VisualPdfDocument) => {
    setDeleteDocTarget(doc);
  };

  const confirmDeleteSelectedDoc = async () => {
    if (!deleteDocTarget || deletingDoc) return;
    const target = deleteDocTarget;
    setDeletingDoc(true);
    try {
      await api.deleteVisualPdfDocument(target.id);
      if (activeDocId === target.id) {
        setActiveDocId(null);
      }
      setDeleteDocTarget(null);
      setBannerMessage({ type: 'success', text: `Deleted "${target.original_filename}" successfully.` });
      await loadDocuments(true);
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Delete failed.' });
    } finally {
      setDeletingDoc(false);
    }
  };

  const confirmDeleteAllFailedDocs = async () => {
    if (deletingDoc) return;
    setDeletingDoc(true);
    try {
      const res = await api.deleteFailedVisualPdfDocuments();
      if (activeDoc && ['FAILED', 'CANCELLED'].includes(String(activeDoc.status || '').toUpperCase())) {
        setActiveDocId(null);
      }
      setConfirmDeleteFailedModal(false);
      setBannerMessage({
        type: 'success',
        text: `Removed ${res.deleted_count} failed/cancelled PDF file${res.deleted_count === 1 ? '' : 's'}.`,
      });
      await loadDocuments(true);
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Failed to delete failed PDFs.' });
    } finally {
      setDeletingDoc(false);
    }
  };

  const handleReprocessPage = async (pageId: string, pageNum: number, highDpi = false) => {
    setReprocessingMode(highDpi ? 'hd' : 'normal');
    try {
      const res = await api.reprocessVisualPdfPage(pageId, { high_dpi: highDpi });
      setBannerMessage({
        type: 'success',
        text: `${highDpi ? 'HD 360-DPI Scan' : 'Reprocess'} completed on Page ${pageNum}.${
          res?.answer_keys_matched ? ` Matched ${res.answer_keys_matched} answer key(s).` : ''
        }`,
      });
      if (activeDocId) await loadStudioDocument(activeDocId);
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || `Failed to reprocess page ${pageNum}.` });
    } finally {
      setReprocessingMode(null);
    }
  };

  const handleRetryAllFailedPages = async () => {
    if (!activeDocId || retryingFailedPages) return;
    setRetryingFailedPages(true);
    try {
      await api.retryFailedVisualPdfPages(activeDocId);
      setBannerMessage({
        type: 'success',
        text: `Queued retry for ${failedPages.length} failed page(s). Refresh in a few seconds as background extraction completes.`,
      });
      await loadDocuments(true);
      await loadStudioDocument(activeDocId);
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Failed to queue retry for failed pages.' });
    } finally {
      setRetryingFailedPages(false);
    }
  };

  const handleExtractRegionBox = async (engineOverride?: 'auto' | 'ai' | 'offline_ocr') => {
    if (!activeRecoveryPage || !normalizedDragBbox || regionExtracting) return;
    const chosenEngine = engineOverride || regionExtractEngine;
    setRegionExtracting(true);
    try {
      const res = await api.extractVisualPdfPageRegion(activeRecoveryPage.id, normalizedDragBbox, {
        engine: chosenEngine,
        replace_question_id: replaceTargetQuestionId || null,
        insert_after_question_id: insertAfterQuestionId || 'END',
        question_number_override: manualForm.question_number_raw.trim() || null,
      });
      setDragBox(null);
      setAnchorPoint(null);
      setHoverPreviewPt(null);
      if (res.extractedCount > 0) {
        const modeLabel =
          res.engineUsed === 'offline_ocr' ? 'Free Offline OCR' : 'AI Vision';
        setBannerMessage({
          type: 'success',
          text: `${modeLabel} extracted ${res.extractedCount} question(s) from your cropped box on Page ${activeRecoveryPage.page_number}!`,
        });
        setReplaceTargetQuestionId('');
        setManualExtractOpen(false);
        setActivePageNumber(activeRecoveryPage.page_number);
        if (activeDocId) {
          await loadStudioDocument(activeDocId);
          if (res.questionIds && res.questionIds[0]) {
            setSelectedQuestionId(res.questionIds[0]);
          }
        }
      } else {
        setBannerMessage({
          type: 'info',
          text: 'No complete question detected inside that box. Try "OCR -> Fill Form" or draw a slightly tighter/wider box.',
        });
      }
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Region extraction failed.' });
    } finally {
      setRegionExtracting(false);
    }
  };

  const handleFreeOcrFillManualForm = async () => {
    if (!activeRecoveryPage || !normalizedDragBbox || ocrFillingRegion) return;
    setOcrFillingRegion(true);
    try {
      const res = await api.ocrPreviewVisualPdfPageRegion(activeRecoveryPage.id, normalizedDragBbox);
      setManualForm((prev) => ({
        ...prev,
        question_number_raw: prev.question_number_raw || res.question_number_raw || '',
        question_en: res.question_en || prev.question_en,
        question_hi: res.question_hi || prev.question_hi,
        option_a_en: res.options?.A || prev.option_a_en,
        option_b_en: res.options?.B || prev.option_b_en,
        option_c_en: res.options?.C || prev.option_c_en,
        option_d_en: res.options?.D || prev.option_d_en,
        correct_option: (['A', 'B', 'C', 'D'].includes(res.correct_option)
          ? res.correct_option
          : prev.correct_option) as any,
        subject_name: res.subject_name || prev.subject_name,
        main_diagram_bbox: res.main_diagram_bbox || prev.main_diagram_bbox,
      }));
      setBannerMessage({
        type: 'success',
        text: 'Free Offline OCR filled the cropped box into the Manual Form on the right! Verify/edit text & click Save.',
      });
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Free OCR preview failed on selected box.' });
    } finally {
      setOcrFillingRegion(false);
    }
  };

  const handleAttachBoxToManualForm = (kind: 'diagram' | 'question_crop') => {
    if (!normalizedDragBbox) return;
    const box: [number, number, number, number] = [...normalizedDragBbox];
    if (kind === 'diagram') {
      setManualForm((prev) => ({ ...prev, main_diagram_bbox: box }));
      setBannerMessage({
        type: 'success',
        text: 'Cropped box attached as Diagram for the manual question.',
      });
    } else {
      setManualForm((prev) => ({ ...prev, question_text_bbox: box }));
      setBannerMessage({
        type: 'success',
        text: 'Cropped box attached as Question Image Crop for the manual question.',
      });
    }
  };

  const handleSaveManualQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRecoveryPage || manualSaving) return;
    if (!manualForm.question_en.trim() && !manualForm.question_hi.trim() && !manualForm.question_text_bbox && !manualForm.main_diagram_bbox) {
      setBannerMessage({ type: 'error', text: 'Enter Question text in English/Hindi or attach a cropped box before saving.' });
      return;
    }
    setManualSaving(true);
    try {
      const res = await api.createManualVisualPdfQuestion(activeRecoveryPage.id, {
        question_number_raw: manualForm.question_number_raw.trim() || undefined,
        question_en: manualForm.question_en.trim(),
        question_hi: manualForm.question_hi.trim(),
        correct_option: manualForm.correct_option || null,
        subject_name: manualForm.subject_name,
        difficulty: manualForm.difficulty,
        explanation_en: manualForm.explanation_en.trim() || undefined,
        main_diagram_bbox: manualForm.main_diagram_bbox,
        question_text_bbox: manualForm.question_text_bbox,
        insert_after_question_id: insertAfterQuestionId || 'END',
        options: [
          { option_key: 'A', text_en: manualForm.option_a_en.trim(), text_hi: manualForm.option_a_hi.trim() },
          { option_key: 'B', text_en: manualForm.option_b_en.trim(), text_hi: manualForm.option_b_hi.trim() },
          { option_key: 'C', text_en: manualForm.option_c_en.trim(), text_hi: manualForm.option_c_hi.trim() },
          { option_key: 'D', text_en: manualForm.option_d_en.trim(), text_hi: manualForm.option_d_hi.trim() },
        ],
      });
      setBannerMessage({
        type: 'success',
        text: `Manual question ${res.question?.question_number_raw || ''} saved to Page ${activeRecoveryPage.page_number}!`,
      });
      setManualForm({
        question_number_raw: '',
        question_en: '',
        question_hi: '',
        option_a_en: '',
        option_a_hi: '',
        option_b_en: '',
        option_b_hi: '',
        option_c_en: '',
        option_c_hi: '',
        option_d_en: '',
        option_d_hi: '',
        correct_option: '',
        subject_name: manualForm.subject_name,
        difficulty: 'medium',
        explanation_en: '',
        main_diagram_bbox: null,
        question_text_bbox: null,
      });
      setDragBox(null);
      setAnchorPoint(null);
      setHoverPreviewPt(null);
      setManualExtractOpen(false);
      if (activeDocId) {
        await loadStudioDocument(activeDocId);
        if (res.question?.id) setSelectedQuestionId(res.question.id);
      }
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Failed to save manual question.' });
    } finally {
      setManualSaving(false);
    }
  };

  const handleMoveQuestionOrder = async (questionId: string, direction: 'up' | 'down') => {
    if (!activeDocId || reorderingQs) return;
    setReorderingQs(true);
    try {
      await api.reorderVisualPdfQuestions(activeDocId, {
        action: 'move',
        question_id: questionId,
        direction,
      });
      await loadStudioDocument(activeDocId);
      setSelectedQuestionId(questionId);
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Failed to move question order.' });
    } finally {
      setReorderingQs(false);
    }
  };

  const handleAutoRenumber = async () => {
    if (!activeDocId || reorderingQs) return;
    setReorderingQs(true);
    try {
      const res = await api.reorderVisualPdfQuestions(activeDocId, {
        action: 'auto_renumber',
        prefix: 'Q.',
        start_number: 1,
      });
      setBannerMessage({
        type: 'success',
        text: `Auto-renumbered ${res.updated_count ?? questions.length} questions sequentially (Q.1, Q.2, Q.3...).`,
      });
      const keepId = selectedQuestionId;
      await loadStudioDocument(activeDocId);
      if (keepId) setSelectedQuestionId(keepId);
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Auto-renumber failed.' });
    } finally {
      setReorderingQs(false);
    }
  };

  const handleDeleteQuestion = async (questionId: string) => {
    if (!activeDocId || deletingQId) return;
    setDeletingQId(questionId);
    try {
      const idx = questions.findIndex((q) => q.id === questionId);
      const nextFallbackId =
        questions[idx + 1]?.id || questions[idx - 1]?.id || null;
      await api.deleteVisualPdfQuestion(questionId);
      setConfirmDeleteQId(null);
      setBannerMessage({
        type: 'success',
        text: 'Deleted question from this PDF queue.',
      });
      await loadStudioDocument(activeDocId);
      await loadDocuments(true);
      if (nextFallbackId) setSelectedQuestionId(nextFallbackId);
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Failed to delete question.' });
    } finally {
      setDeletingQId(null);
    }
  };

  const handleMatchAnswerKeys = async (docId: string) => {
    setMatchingKeys(true);
    try {
      const res = await api.applyVisualPdfAnswerKeys(docId);
      setBannerMessage({
        type: res.matched_count > 0 ? 'success' : 'info',
        text:
          res.total_key_entries > 0
            ? `Scanned ${res.total_key_entries} printed answer-key entries and auto-filled ${res.matched_count} pending question(s).`
            : 'No standalone Answer Key tables detected in this PDF yet.',
      });
      if (activeDocId === docId) {
        await loadStudioDocument(docId);
      } else {
        await loadDocuments(true);
      }
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Answer key matching failed.' });
    } finally {
      setMatchingKeys(false);
    }
  };

  const handleBatchTranslateAll = async (docId: string) => {
    setTranslatingAll(true);
    try {
      const res = await api.translateAllVisualPdfQuestions(docId);
      setBannerMessage({
        type: res.translated_count > 0 ? 'success' : 'info',
        text:
          res.translated_count > 0
            ? `Auto-translated ${res.translated_count} question(s) into bilingual Hindi + English.`
            : 'All questions in this document already have bilingual Hindi + English text.',
      });
      if (activeDocId === docId) {
        await loadStudioDocument(docId);
      } else {
        await loadDocuments(true);
      }
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Batch translation failed.' });
    } finally {
      setTranslatingAll(false);
    }
  };

  const startQuickRecropForRole = (
    role: string,
    pageNum?: number,
    assocId?: string | null,
    openFullPage = false
  ) => {
    if (pageNum && pageNum > 0) {
      setCropPageNumber(pageNum);
    }
    setRecropRole(role === 'AI_RECONSTRUCTED' ? 'MAIN_DIAGRAM' : role);
    setRecropTargetAssocId(assocId || null);
    setReplaceExistingCrop(true);
    setDragBox(null);
    if (openFullPage) {
      setFullPageCropOpen(true);
    } else {
      setRecropMode(true);
    }
    setBannerMessage({
      type: 'info',
      text: `Drag a box on the PDF page to crop "${role.replace(/_/g, ' ')}".`,
    });
  };

  const openPublishModalForDoc = (doc: VisualPdfDocument) => {
    const cleanFilename = String(doc.original_filename || 'Exam Paper')
      .replace(/\.pdf$/i, '')
      .replace(/[_-]+/g, ' ')
      .trim();
    const defaultName =
      [doc.exam_name, doc.exam_year, doc.shift].filter(Boolean).join(' ').trim() || cleanFilename;
    const estQuestions = Math.max(10, Number(doc.extracted_questions_count || 25));
    const defaultDuration = Math.max(15, Math.min(180, estQuestions));
    const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
    const endLocal = new Date(Date.now() + 90 * 86400000 - new Date().getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);

    setPublishForm({
      name: defaultName,
      exam_category: doc.exam_name || 'PYQ',
      exam_type: 'PYQ Test',
      duration_minutes: defaultDuration,
      positive_marks: 2,
      negative_marks: 0.5,
      status: 'live',
      start_datetime: nowLocal,
      end_datetime: endLocal,
      language_mode: 'bilingual',
      include_ready_unapproved: true,
      results_published: true,
      calculator_enabled: true,
      allow_reattempt: true,
      admit_card_enabled: true,
      instructions: '',
    });
    setPublishDocTarget(doc);
  };

  const handleConfirmPublishExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!publishDocTarget) return;
    setPublishingExam(true);
    try {
      const payload = {
        ...publishForm,
        start_datetime: publishForm.start_datetime ? new Date(publishForm.start_datetime).toISOString() : undefined,
        end_datetime: publishForm.end_datetime ? new Date(publishForm.end_datetime).toISOString() : undefined,
      };
      const res = await api.publishVisualPdfExam(publishDocTarget.id, payload);

      let cloudNote = '';
      try {
        const dualSync = await publishExamWithDriveAndFirestore({
          exam: res.exam,
          questions: res.questions || [],
          questionIds: res.exam?.question_ids || [],
          subjects: res.subjects || [],
          topics: res.topics || [],
        });
        if (!dualSync.localOnly) {
          if (res.vault_folder) await syncVaultFolderToFirestore(res.vault_folder);
          if (res.vault_file) await syncVaultFileToFirestore(res.vault_file, res.vault_question_ids);
        }
        if (dualSync.localOnly) {
          cloudNote = ' Saved in Local Only mode (Central Switch OFF).';
        } else {
          const drivePart =
            dualSync.imagesUploadedToDrive > 0
              ? ` Uploaded ${dualSync.imagesUploadedToDrive} diagram(s) to Google Drive.`
              : dualSync.imagesPendingDrive > 0 && !dualSync.driveConnected
              ? ` (${dualSync.imagesPendingDrive} diagram(s) waiting for Google Drive connect.)`
              : '';
          const fsPart = dualSync.firestoreSynced
            ? ' Text & exam synced to Firebase Cloud.'
            : dualSync.skippedAuth
            ? ' Sign in as verified Google Admin to sync text to Firebase.'
            : dualSync.error
            ? ` Cloud warning: ${dualSync.error}`
            : '';
          cloudNote = `${drivePart}${fsPart}`;
        }
      } catch {
        cloudNote = ' Saved to server database.';
      }

      setBannerMessage({
        type: 'success',
        text: `Exam "${res.exam?.name}" published (${String(res.exam?.status || 'live').toUpperCase()}) with ${res.total_published_questions} question(s)${
          res.auto_approved_count > 0 ? ` (${res.auto_approved_count} newly approved)` : ''
        }.${cloudNote}`,
      });
      const publishedId = publishDocTarget.id;
      setPublishDocTarget(null);
      await loadDocuments(true);
      if (activeDocId === publishedId) {
        await loadStudioDocument(publishedId);
      }
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Failed to publish exam from PDF.' });
    } finally {
      setPublishingExam(false);
    }
  };

  // ---------------- QUESTION EDITING / EVIDENCE / APPROVAL ----------------
  const buildUpdatePayload = (overrideStatus?: string) => {
    if (!draft) return {};
    return {
      question_number_raw: draft.question_number_raw,
      question_en: draft.question_en,
      question_hi: draft.question_hi,
      explanation_en: draft.explanation_en,
      explanation_hi: draft.explanation_hi,
      correct_option: draft.correct_option || null,
      subject_name: draft.subject_name,
      topic_name: draft.topic_name,
      difficulty: draft.difficulty,
      verification_notes: draft.verification_notes,
      verification_status: overrideStatus,
      options: OPTION_KEYS.map((k) => ({
        option_key: k,
        text_en: draft.options[k]?.text_en ?? '',
        text_hi: draft.options[k]?.text_hi ?? '',
      })),
    };
  };

  const handleSaveQuestion = async (overrideStatus?: string) => {
    if (!activeQuestion || !draft) return;
    setSavingQuestion(true);
    try {
      const res = await api.updateVisualPdfQuestion(activeQuestion.id, buildUpdatePayload(overrideStatus));
      syncUpdatedQuestion(res.question);
      setBannerMessage({ type: 'success', text: `Saved edits for ${activeQuestion.question_number_raw || 'question'}.` });
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Failed to save question.' });
    } finally {
      setSavingQuestion(false);
    }
  };

  const handleTranslate = async (target: 'hi' | 'en') => {
    if (!activeQuestion) return;
    setTranslatingLang(target);
    try {
      // Save current edits first so AI translates latest text
      await api.updateVisualPdfQuestion(activeQuestion.id, buildUpdatePayload());
      const res = await api.translateVisualPdfQuestion(activeQuestion.id, target);
      syncUpdatedQuestion(res.question);
      setBannerMessage({
        type: 'info',
        text: `AI translated missing ${target === 'hi' ? 'Hindi' : 'English'} text (marked AI_TRANSLATED for review).`,
      });
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Translation failed.' });
    } finally {
      setTranslatingLang(null);
    }
  };

  const handleAiFixQuestion = async () => {
    if (!activeQuestion) return;
    setAiFixing(true);
    try {
      const res = await api.aiFixVisualPdfQuestion(activeQuestion.id);
      syncUpdatedQuestion(res.question);
      setBannerMessage({
        type: 'success',
        text: `AI Deep Fix completed: ${res.repair_notes || 'Question layout, formatting & options repaired.'}`,
      });
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'AI Deep Fix failed.' });
    } finally {
      setAiFixing(false);
    }
  };

  const handleVerifyEvidence = async (decision: 'CONFIRMED' | 'OVERRIDDEN' | 'USE_TICK') => {
    if (!activeQuestion) return;
    try {
      const ev = activeQuestion.answer_evidence;
      if (decision === 'USE_TICK') {
        const candidateAns = (ev?.green_tick_option || ev?.chosen_option || '').toUpperCase();
        if (!['A', 'B', 'C', 'D'].includes(candidateAns)) {
          setBannerMessage({ type: 'error', text: 'No valid A–D evidence detected to apply.' });
          return;
        }
        setDraft((prev: any) => ({ ...prev, correct_option: candidateAns }));
        const res = await api.updateVisualPdfEvidence(activeQuestion.id, {
          verification_status: 'CONFIRMED',
          apply_correct_option: candidateAns,
        });
        syncUpdatedQuestion(res.question);
        setBannerMessage({ type: 'success', text: `Official Answer set to ${candidateAns} and evidence marked CONFIRMED.` });
      } else {
        const res = await api.updateVisualPdfEvidence(activeQuestion.id, { verification_status: decision });
        syncUpdatedQuestion(res.question);
        setBannerMessage({ type: 'success', text: `Answer evidence marked ${decision}.` });
      }
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Failed to update answer evidence.' });
    }
  };

  const handleApproveQuestion = async () => {
    if (!activeQuestion || !draft) return;
    const ans = String(draft.correct_option || '').toUpperCase();
    if (!['A', 'B', 'C', 'D'].includes(ans)) {
      setBannerMessage({
        type: 'error',
        text: 'Official Correct Answer (A, B, C, or D) must be explicitly verified before approving to the Question Bank.',
      });
      return;
    }
    setApprovingId(activeQuestion.id);
    try {
      await api.updateVisualPdfQuestion(activeQuestion.id, buildUpdatePayload());
      const res = await api.approveVisualPdfQuestion(activeQuestion.id, { correct_option: ans });
      syncUpdatedQuestion(res.question);
      setBannerMessage({
        type: 'success',
        text: `Approved & published to Question Bank (${res.bank_question?.question_id_code || 'Saved'}).`,
      });
      if (activeDocId) {
        const detail = await api.getVisualPdfDocumentDetail(activeDocId);
        setActiveDoc(detail.document);
      }
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Approval failed.' });
    } finally {
      setApprovingId(null);
    }
  };

  const handleRejectQuestion = async () => {
    if (!activeQuestion) return;
    try {
      const res = await api.rejectVisualPdfQuestion(activeQuestion.id, draft?.verification_notes);
      syncUpdatedQuestion(res.question);
      setBannerMessage({ type: 'info', text: 'Question marked REJECTED.' });
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Reject failed.' });
    }
  };

  const handleBatchApproveReady = async () => {
    if (!activeDocId) return;
    setBatchApproving(true);
    try {
      const res = await api.approveReadyVisualPdfQuestions(activeDocId);
      setBannerMessage({
        type: 'success',
        text: `Batch approved ${res.approved_count} verified questions.${
          res.skipped_duplicates?.length ? ` (${res.skipped_duplicates.length} duplicate(s) skipped)` : ''
        }`,
      });
      await loadStudioDocument(activeDocId);
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Batch approve failed.' });
    } finally {
      setBatchApproving(false);
    }
  };

  // ---------------- MANUAL RECROPPER ----------------
  const toRelativePct = (clientX: number, clientY: number) => {
    const el = fullPageCropOpen ? fullPageContainerRef.current : pageContainerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(1000, Math.round(((clientX - rect.left) / rect.width) * 1000)));
    const y = Math.max(0, Math.min(1000, Math.round(((clientY - rect.top) / rect.height) * 1000)));
    return { x, y };
  };

  const isRecoveryWorkspaceActive = Boolean(manualExtractOpen || !activeQuestion);
  const canDragOnPage = Boolean(
    (fullPageCropOpen && (activeCropPage || activeRecoveryPage)) ||
      (recropMode && activeQuestion) ||
      (isRecoveryWorkspaceActive && activeRecoveryPage)
  );

  const normalizedDragBbox: [number, number, number, number] | null = dragBox
    ? [
        Math.min(dragBox.startY, dragBox.curY),
        Math.min(dragBox.startX, dragBox.curX),
        Math.max(dragBox.startY, dragBox.curY),
        Math.max(dragBox.startX, dragBox.curX),
      ]
    : null;

  const clearSelectionBox = () => {
    dragSessionRef.current = null;
    setIsActivelyDragging(false);
    setDragBox(null);
    setAnchorPoint(null);
    setHoverPreviewPt(null);
    if (isRecoveryWorkspaceActive && regionDragAction === 'manual_diagram') {
      setManualForm((p) => ({ ...p, main_diagram_bbox: null }));
    }
  };

  const syncBoxToRecoveryDiagram = (box: [number, number, number, number]) => {
    if (isRecoveryWorkspaceActive && regionDragAction === 'manual_diagram') {
      setManualForm((prev) => ({ ...prev, main_diagram_bbox: box }));
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canDragOnPage) return;
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if pointer capture is unsupported
    }
    const pt = toRelativePct(e.clientX, e.clientY);
    if (!pt) return;
    dragSessionRef.current = {
      mode: 'draw',
      startPt: pt,
      initBox: [pt.y, pt.x, pt.y, pt.x],
      prevDragBox: dragBox,
      moved: false,
    };
    setIsActivelyDragging(true);
  };

  const startBoxAdjust = (
    mode: 'move' | 'nw' | 'ne' | 'sw' | 'se',
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    if (!canDragOnPage || !normalizedDragBbox) return;
    e.stopPropagation();
    e.preventDefault();
    const containerEl = fullPageCropOpen ? fullPageContainerRef.current : pageContainerRef.current;
    if (containerEl) {
      try {
        containerEl.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    const pt = toRelativePct(e.clientX, e.clientY);
    if (!pt) return;
    setAnchorPoint(null);
    setHoverPreviewPt(null);
    dragSessionRef.current = {
      mode,
      startPt: pt,
      initBox: [...normalizedDragBbox] as [number, number, number, number],
      prevDragBox: dragBox,
      moved: true,
    };
    setIsActivelyDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canDragOnPage) return;
    const pt = toRelativePct(e.clientX, e.clientY);
    if (!pt) return;

    const session = dragSessionRef.current;
    if (!session) {
      // Hover preview only while placing the 2nd corner in 2-click mode
      if (anchorPoint) {
        setHoverPreviewPt(pt);
      }
      return;
    }

    if (session.mode === 'draw') {
      const dx = Math.abs(pt.x - session.startPt.x);
      const dy = Math.abs(pt.y - session.startPt.y);
      const dragThreshold = anchorPoint ? 14 : 8;
      if (!session.moved) {
        if (dx < dragThreshold && dy < dragThreshold) return;
        session.moved = true;
        setAnchorPoint(null);
        setHoverPreviewPt(null);
      }
      setDragBox({ startX: session.startPt.x, startY: session.startPt.y, curX: pt.x, curY: pt.y });
      return;
    }

    const [iymin, ixmin, iymax, ixmax] = session.initBox;
    const dx = pt.x - session.startPt.x;
    const dy = pt.y - session.startPt.y;
    const MIN_SIZE = 12;

    if (session.mode === 'move') {
      const boxW = ixmax - ixmin;
      const boxH = iymax - iymin;
      const newXmin = Math.max(0, Math.min(1000 - boxW, ixmin + dx));
      const newYmin = Math.max(0, Math.min(1000 - boxH, iymin + dy));
      setDragBox({
        startX: newXmin,
        startY: newYmin,
        curX: newXmin + boxW,
        curY: newYmin + boxH,
      });
      return;
    }

    let ymin = iymin;
    let xmin = ixmin;
    let ymax = iymax;
    let xmax = ixmax;
    if (session.mode === 'nw') {
      xmin = Math.min(ixmax - MIN_SIZE, Math.max(0, ixmin + dx));
      ymin = Math.min(iymax - MIN_SIZE, Math.max(0, iymin + dy));
    } else if (session.mode === 'ne') {
      xmax = Math.max(ixmin + MIN_SIZE, Math.min(1000, ixmax + dx));
      ymin = Math.min(iymax - MIN_SIZE, Math.max(0, iymin + dy));
    } else if (session.mode === 'sw') {
      xmin = Math.min(ixmax - MIN_SIZE, Math.max(0, ixmin + dx));
      ymax = Math.max(iymin + MIN_SIZE, Math.min(1000, iymax + dy));
    } else if (session.mode === 'se') {
      xmax = Math.max(ixmin + MIN_SIZE, Math.min(1000, ixmax + dx));
      ymax = Math.max(iymin + MIN_SIZE, Math.min(1000, iymax + dy));
    }
    setDragBox({ startX: xmin, startY: ymin, curX: xmax, curY: ymax });
  };

  const handlePointerCancelOrLost = (e?: React.PointerEvent<HTMLDivElement>) => {
    if (e) {
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
    }
    dragSessionRef.current = null;
    setIsActivelyDragging(false);
  };

  const handlePointerUp = (e?: React.PointerEvent<HTMLDivElement>) => {
    if (e) {
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
    }
    const session = dragSessionRef.current;
    dragSessionRef.current = null;
    setIsActivelyDragging(false);
    if (!canDragOnPage || !session) return;

    const pt = e ? toRelativePct(e.clientX, e.clientY) : null;

    if (session.mode === 'draw' && !session.moved) {
      // Bare click/tap (no drag movement)
      if (!pt) return;
      if (anchorPoint) {
        const w = Math.abs(pt.x - anchorPoint.x);
        const h = Math.abs(pt.y - anchorPoint.y);
        if (w >= 8 && h >= 8) {
          const box: [number, number, number, number] = [
            Math.min(anchorPoint.y, pt.y),
            Math.min(anchorPoint.x, pt.x),
            Math.max(anchorPoint.y, pt.y),
            Math.max(anchorPoint.x, pt.x),
          ];
          setDragBox({ startX: anchorPoint.x, startY: anchorPoint.y, curX: pt.x, curY: pt.y });
          setAnchorPoint(null);
          setHoverPreviewPt(null);
          syncBoxToRecoveryDiagram(box);
        }
        return;
      }

      // If a valid selection box ALREADY exists, do NOT destroy it on an accidental click!
      if (normalizedDragBbox) {
        return;
      }

      // Otherwise start 2-click corner selection
      setAnchorPoint(pt);
      setHoverPreviewPt(pt);
      return;
    }

    // Drag or handle resize completed
    if (session.mode === 'draw' && pt) {
      const w = Math.abs(pt.x - session.startPt.x);
      const h = Math.abs(pt.y - session.startPt.y);
      if (w < 8 || h < 8) {
        // Restore previous valid selection if user accidentally made a tiny twitch
        setDragBox(session.prevDragBox);
        return;
      }
      const box: [number, number, number, number] = [
        Math.min(session.startPt.y, pt.y),
        Math.min(session.startPt.x, pt.x),
        Math.max(session.startPt.y, pt.y),
        Math.max(session.startPt.x, pt.x),
      ];
      syncBoxToRecoveryDiagram(box);
      return;
    }

    if (dragBox) {
      const box: [number, number, number, number] = [
        Math.min(dragBox.startY, dragBox.curY),
        Math.min(dragBox.startX, dragBox.curX),
        Math.max(dragBox.startY, dragBox.curY),
        Math.max(dragBox.startX, dragBox.curX),
      ];
      syncBoxToRecoveryDiagram(box);
    }
  };

  const handleSaveManualCrop = async (closeAfterSave = false) => {
    const targetPage = activeCropPage || activeRecoveryPage;
    if (!activeQuestion || !normalizedDragBbox || !targetPage) return;
    setSavingCrop(true);
    try {
      const res = await api.recropVisualPdfAsset(activeQuestion.id, {
        pdf_page_id: targetPage.id,
        bbox: normalizedDragBbox,
        role: recropRole,
        replace_existing: replaceExistingCrop,
        replace_association_id: recropTargetAssocId || undefined,
        clean_marks: cleanCropMarks,
      });
      syncUpdatedQuestion(res.question);
      setLastSavedCropPreview({
        assetId: res.asset_id,
        role: recropRole,
        questionId: activeQuestion.id,
        savedAt: Date.now(),
      });
      setDragBox(null);
      setAnchorPoint(null);
      setHoverPreviewPt(null);
      setRecropTargetAssocId(null);
      if (closeAfterSave || !fullPageCropOpen) {
        setRecropMode(false);
        setFullPageCropOpen(false);
      }
      setBannerMessage({ type: 'success', text: `Manual crop saved and linked to ${recropRole.replace(/_/g, ' ')}.` });
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Failed to save manual crop.' });
    } finally {
      setSavingCrop(false);
    }
  };

  const renderCropOverlay = (inModal: boolean) => {
    const isManualDiag = isRecoveryWorkspaceActive && regionDragAction === 'manual_diagram';
    const borderColor = isManualDiag ? 'border-indigo-600 bg-indigo-500/20' : 'border-blue-600 bg-blue-500/20';

    const previewBox =
      anchorPoint && hoverPreviewPt
        ? ([
            Math.min(anchorPoint.y, hoverPreviewPt.y),
            Math.min(anchorPoint.x, hoverPreviewPt.x),
            Math.max(anchorPoint.y, hoverPreviewPt.y),
            Math.max(anchorPoint.x, hoverPreviewPt.x),
          ] as [number, number, number, number])
        : null;

    return (
      <>
        {/* 2-Click Start Anchor + Dashed Live Preview */}
        {anchorPoint && (
          <>
            {previewBox && (previewBox[2] - previewBox[0] >= 4 || previewBox[3] - previewBox[1] >= 4) && (
              <div
                className="absolute pointer-events-none border-2 border-dashed border-blue-500 bg-blue-500/10"
                style={{
                  top: `${previewBox[0] / 10}%`,
                  left: `${previewBox[1] / 10}%`,
                  height: `${(previewBox[2] - previewBox[0]) / 10}%`,
                  width: `${(previewBox[3] - previewBox[1]) / 10}%`,
                }}
              />
            )}
            <div
              className="absolute pointer-events-none -translate-x-1/2 -translate-y-1/2 z-20"
              style={{ top: `${anchorPoint.y / 10}%`, left: `${anchorPoint.x / 10}%` }}
            >
              <div className="w-3.5 h-3.5 rounded-full bg-blue-600 border-2 border-white shadow" />
              <span className="absolute left-4 top-0 -translate-y-1/2 px-2 py-0.5 rounded bg-slate-900/90 text-white text-[10px] font-semibold whitespace-nowrap shadow">
                Start point set — click opposite corner
              </span>
            </div>
          </>
        )}

        {/* Active Interactive Selection Box */}
        {normalizedDragBbox && (
          <div
            onPointerDown={(e) => startBoxAdjust('move', e)}
            className={`absolute border-2 ${borderColor} ${
              canDragOnPage ? 'pointer-events-auto cursor-move' : 'pointer-events-none'
            } z-20`}
            style={{
              top: `${normalizedDragBbox[0] / 10}%`,
              left: `${normalizedDragBbox[1] / 10}%`,
              height: `${(normalizedDragBbox[2] - normalizedDragBbox[0]) / 10}%`,
              width: `${(normalizedDragBbox[3] - normalizedDragBbox[1]) / 10}%`,
            }}
          >
            {/* 4 Corner Resize Handles */}
            {canDragOnPage && (
              <>
                <div
                  onPointerDown={(e) => startBoxAdjust('nw', e)}
                  title="Drag corner to resize"
                  className="absolute -top-1.5 -left-1.5 w-3.5 h-3.5 rounded-full bg-white border-2 border-blue-600 shadow cursor-nwse-resize"
                />
                <div
                  onPointerDown={(e) => startBoxAdjust('ne', e)}
                  title="Drag corner to resize"
                  className="absolute -top-1.5 -right-1.5 w-3.5 h-3.5 rounded-full bg-white border-2 border-blue-600 shadow cursor-nesw-resize"
                />
                <div
                  onPointerDown={(e) => startBoxAdjust('sw', e)}
                  title="Drag corner to resize"
                  className="absolute -bottom-1.5 -left-1.5 w-3.5 h-3.5 rounded-full bg-white border-2 border-blue-600 shadow cursor-nesw-resize"
                />
                <div
                  onPointerDown={(e) => startBoxAdjust('se', e)}
                  title="Drag corner to resize"
                  className="absolute -bottom-1.5 -right-1.5 w-3.5 h-3.5 rounded-full bg-white border-2 border-blue-600 shadow cursor-nwse-resize"
                />
              </>
            )}

            {/* Floating Action Bar directly next to box once selection settles */}
            {!isActivelyDragging && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                className={`absolute left-0 flex items-center gap-1.5 px-2 py-1 rounded-lg bg-slate-900/95 text-white shadow-xl border border-slate-700 whitespace-nowrap z-30 ${
                  normalizedDragBbox[2] > 840 ? '-top-9' : '-bottom-9'
                }`}
              >
                <span className="text-[10px] font-mono tabular-nums text-slate-300 pr-1 border-r border-slate-700">
                  {Math.round((normalizedDragBbox[3] - normalizedDragBbox[1]) / 10)}% ×{' '}
                  {Math.round((normalizedDragBbox[2] - normalizedDragBbox[0]) / 10)}%
                </span>

                {!isRecoveryWorkspaceActive && activeQuestion ? (
                  <>
                    <button
                      type="button"
                      disabled={savingCrop}
                      onClick={() => handleSaveManualCrop(false)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-500 text-[11px] font-bold cursor-pointer"
                    >
                      {savingCrop ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                      <span>Save Crop</span>
                    </button>
                    {inModal && (
                      <button
                        type="button"
                        disabled={savingCrop}
                        onClick={() => handleSaveManualCrop(true)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-[11px] font-bold cursor-pointer"
                      >
                        <span>Save &amp; Close</span>
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={regionExtracting}
                      onClick={async () => {
                        await handleExtractRegionBox('offline_ocr');
                        if (inModal) setFullPageCropOpen(false);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-600 text-[11px] font-bold cursor-pointer"
                      title="Extract 1 question from this box using Free Offline OCR"
                    >
                      {regionExtracting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Cpu className="w-3 h-3" />}
                      <span>Free OCR Extract</span>
                    </button>
                    {geminiConfigured && (
                      <button
                        type="button"
                        disabled={regionExtracting}
                        onClick={async () => {
                          await handleExtractRegionBox('ai');
                          if (inModal) setFullPageCropOpen(false);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-500 disabled:bg-slate-600 text-[11px] font-bold cursor-pointer"
                        title="Extract question from this box using Gemini AI"
                      >
                        {regionExtracting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                        <span>AI Extract</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={ocrFillingRegion}
                      onClick={async () => {
                        await handleFreeOcrFillManualForm();
                        if (inModal) setFullPageCropOpen(false);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-500 disabled:bg-slate-600 text-[11px] font-bold cursor-pointer"
                      title="Run free OCR on this box and prefill the Manual Entry form"
                    >
                      {ocrFillingRegion ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileSearch className="w-3 h-3" />}
                      <span>OCR → Form</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        handleAttachBoxToManualForm('diagram');
                        if (inModal) setFullPageCropOpen(false);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-500 text-[11px] font-bold cursor-pointer"
                      title="Attach this cropped box as the Diagram for the manual question"
                    >
                      <ImageIcon className="w-3 h-3" />
                      <span>Use Diagram</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={clearSelectionBox}
                  className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold cursor-pointer"
                >
                  Clear
                </button>
              </div>
            )}
          </div>
        )}
      </>
    );
  };

  // ---------------- VISUAL ASSET MANAGER ACTIONS ----------------
  const handleUpdateAssociation = async (payload: Record<string, any>) => {
    if (!activeQuestion) return;
    try {
      const res = await api.updateVisualPdfAssociations(activeQuestion.id, payload);
      syncUpdatedQuestion(res.question);
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Failed to update visual association.' });
    }
  };

  const handleUploadReplacementAsset = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeQuestion) return;
    try {
      const res = await api.uploadVisualPdfAsset(activeQuestion.id, file, uploadAssetRole);
      syncUpdatedQuestion(res.question);
      setLastSavedCropPreview({
        assetId: res.asset_id,
        role: uploadAssetRole,
        questionId: activeQuestion.id,
        savedAt: Date.now(),
      });
      setBannerMessage({ type: 'success', text: `Uploaded custom image for ${uploadAssetRole}.` });
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'Image upload failed.' });
    }
  };

  const handleReconstructSvg = async (assetId: string) => {
    if (!activeQuestion) return;
    setRebuildingAssetId(assetId);
    try {
      const res = await api.reconstructVisualPdfSvg(activeQuestion.id, assetId);
      syncUpdatedQuestion(res.question);
      setBannerMessage({
        type: 'success',
        text: 'Generated clean AI SVG diagram as a separate AI_RECONSTRUCTED asset (original crop preserved).',
      });
    } catch (err: any) {
      setBannerMessage({ type: 'error', text: err?.message || 'SVG reconstruction failed.' });
    } finally {
      setRebuildingAssetId(null);
    }
  };

  // Filter visual associations shown in Asset Manager (hide internal raw block snapshots from main diagram list, show them cleanly under reference)
  const displayAssociations = useMemo(() => {
    if (!activeQuestion) return [];
    return (activeQuestion.visual_associations || []).filter(
      (a) =>
        a.role !== 'FULL_BLOCK_REFERENCE' &&
        a.role !== 'SOURCE_BLOCK_SNAPSHOT' &&
        a.role !== 'ANSWER_EVIDENCE_SNAPSHOT'
    );
  }, [activeQuestion]);

  const blockSnapshotAssoc = useMemo(() => {
    if (!activeQuestion) return null;
    return (
      activeQuestion.visual_associations?.find(
        (a) => a.role === 'FULL_BLOCK_REFERENCE' || a.role === 'SOURCE_BLOCK_SNAPSHOT'
      ) || null
    );
  }, [activeQuestion]);

  const studentPreviewVisuals = useMemo(() => {
    if (!activeQuestion) return { main: null as VisualAssetAssociation | null, supporting: [] as VisualAssetAssociation[], options: {} as Record<string, VisualAssetAssociation> };
    const assocs = activeQuestion.visual_associations || [];
    const main =
      assocs.find((a) => a.role === 'MAIN_DIAGRAM') ||
      assocs.find((a) => a.role === 'AI_RECONSTRUCTED') ||
      null;
    const supporting = assocs.filter((a) => a.role === 'SUPPORTING_DIAGRAM');
    const options: Record<string, VisualAssetAssociation> = {};
    for (const k of OPTION_KEYS) {
      const match = assocs.find((a) => a.role === `OPTION_${k}`);
      if (match) options[k] = match;
    }
    return { main, supporting, options };
  }, [activeQuestion]);

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1680px] mx-auto">
      {/* Top Banner Notification */}
      {bannerMessage && (
        <div
          className={`flex items-start justify-between gap-3 px-4 py-3 rounded-lg border text-sm ${
            bannerMessage.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-900'
              : bannerMessage.type === 'info'
              ? 'bg-blue-50 border-blue-200 text-blue-900'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            {bannerMessage.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-blue-600" />
            )}
            <span className="break-words">{bannerMessage.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerMessage(null)}
            className="text-slate-500 hover:text-slate-800 shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {!geminiConfigured && (
        <div className="flex items-center gap-3 px-4 py-3 rounded-lg border border-amber-300 bg-amber-50 text-amber-950 text-sm">
          <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
          <span>
            <strong>GEMINI_API_KEY is not configured</strong> on the server. Pages can still be rendered to PNG and manually cropped, but automatic visual extraction and translation require a valid server Gemini key.
          </span>
        </div>
      )}

      {/* ============================================================
          VIEW 1: PDF UPLOAD & PIPELINE QUEUE DASHBOARD
      ============================================================ */}
      {!activeDocId && (
        <div className="space-y-5">
          {/* Header */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-white border border-slate-200 rounded-xl px-5 py-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <FileSearch className="w-5 h-5 text-blue-600" />
                <h1 className="text-lg font-bold text-slate-900 tracking-tight">
                  AI PDF Visual Intelligence &amp; Bilingual PYQ Studio
                </h1>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-[11px] font-mono text-indigo-800">
                  <Cpu className="w-3 h-3" />
                  <span>gemini-4-hydrogen · fallback: gemini-3.1-flash-lite</span>
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1">
                High-DPI page rendering · Lossless diagram &amp; option image cropping · Response-sheet tick/cross separation · Drag-box region &amp; manual recovery
              </p>
            </div>
            <button
              type="button"
              onClick={() => loadDocuments(false)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingDocs ? 'animate-spin' : ''}`} />
              <span>Refresh Queue</span>
            </button>
          </div>

          {/* Upload Zone */}
          <form
            onSubmit={handleUploadSubmit}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-sm font-bold text-slate-900">Upload Source PDF(s) for Visual Extraction</h2>
              <span className="text-xs text-slate-500 font-mono tabular-nums">Max 10 PDFs / batch · Immutable archive</span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              <div className="lg:col-span-5">
                <label className="block border-2 border-dashed border-slate-300 hover:border-blue-500 rounded-xl p-5 text-center cursor-pointer transition bg-slate-50/70">
                  <Upload className="w-6 h-6 text-blue-600 mx-auto mb-2" />
                  <div className="text-sm font-semibold text-slate-800">
                    {selectedFiles.length > 0
                      ? `${selectedFiles.length} PDF file(s) selected`
                      : 'Click to select PDF question papers or response sheets'}
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    Supports text-heavy, scanned, Hindi/Devanagari, geometry &amp; image-option PYQs
                  </div>
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      const files = Array.from(e.target.files || []);
                      setSelectedFiles(files);
                    }}
                  />
                </label>

                {selectedFiles.length > 0 && (
                  <div className="mt-2 space-y-1 max-h-28 overflow-y-auto text-xs text-slate-600">
                    {selectedFiles.map((f, idx) => (
                      <div key={idx} className="flex items-center justify-between px-2 py-1 bg-slate-50 rounded border border-slate-200">
                        <span className="truncate font-medium">{f.name}</span>
                        <span className="font-mono tabular-nums text-slate-500 shrink-0 ml-2">{formatBytes(f.size)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Exam Name</label>
                  <input
                    type="text"
                    value={examName}
                    onChange={(e) => setExamName(e.target.value)}
                    placeholder="e.g. SSC CGL Tier-1"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Exam Pattern</label>
                  <select
                    value={examPatternId}
                    onChange={(e) => setExamPatternId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-blue-500"
                  >
                    <option value="">Auto / General Pattern</option>
                    {patterns.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Year</label>
                  <input
                    type="text"
                    value={examYear}
                    onChange={(e) => setExamYear(e.target.value)}
                    placeholder="e.g. 2020"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Date / Shift</label>
                  <input
                    type="text"
                    value={shift}
                    onChange={(e) => setShift(e.target.value)}
                    placeholder="e.g. 03 Mar Shift-1"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-3 pt-1">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowDuplicate}
                      onChange={(e) => setAllowDuplicate(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>Allow re-uploading duplicate PDF (override SHA-256 check)</span>
                  </label>

                  <button
                    type="submit"
                    disabled={uploading || selectedFiles.length === 0}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition"
                  >
                    {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                    <span>{uploading ? 'Uploading & Queueing...' : 'Start Visual PDF Pipeline'}</span>
                  </button>
                </div>
              </div>
            </div>
          </form>

          {/* Pipeline Queue Table */}
          {(() => {
            const failedOrCancelledCount = documents.filter((d) =>
              ['FAILED', 'CANCELLED'].includes(String(d.status || '').trim().toUpperCase())
            ).length;
            return (
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-bold text-slate-900">
                    Uploaded PDF Documents &amp; Extraction Status
                    <span className="ml-2 text-xs font-mono font-normal text-slate-500 tabular-nums">
                      ({documents.length})
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {failedOrCancelledCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteFailedModal(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs font-semibold text-rose-700 whitespace-nowrap cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Clear Failed ({failedOrCancelledCount})</span>
                      </button>
                    )}
                    {workerBusy && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Background Worker Running
                      </span>
                    )}
                  </div>
                </div>

            {loadingDocs && documents.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">Loading visual PDF queue...</div>
            ) : documents.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <FileText className="w-8 h-8 text-slate-300 mx-auto" />
                <div className="text-sm font-semibold text-slate-700">No PDFs processed yet</div>
                <p className="text-xs text-slate-500">
                  Upload any question paper or response-sheet PDF above to render 300-DPI pages and launch the Visual Intelligence Studio.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {documents.map((doc) => {
                  const docStatus = String(doc.status || '').trim().toUpperCase();
                  const isActiveJob = [
                    'UPLOADED',
                    'QUEUED',
                    'RENDERING',
                    'RENDERING_PAGES',
                    'PROCESSING',
                    'EXTRACTING',
                  ].includes(docStatus);
                  return (
                    <div key={doc.id} className="p-4 sm:px-5 hover:bg-slate-50/70 transition space-y-3">
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                            <span className="text-sm font-bold text-slate-900 truncate">{doc.original_filename}</span>
                            <span className={`text-xs font-bold uppercase tracking-wide ${getStatusColorClass(doc.status)}`}>
                              {doc.status.replace(/_/g, ' ')}
                            </span>
                          </div>
                          <div className="text-xs text-slate-500 font-mono tabular-nums flex flex-wrap gap-x-3 gap-y-0.5">
                            <span>{doc.total_pages} pages</span>
                            <span>·</span>
                            <span>{formatBytes(doc.file_size_bytes)}</span>
                            {doc.exam_name && (
                              <>
                                <span>·</span>
                                <span className="font-sans text-slate-600">{doc.exam_name} {doc.exam_year || ''} {doc.shift || ''}</span>
                              </>
                            )}
                            <span>·</span>
                            <span>{new Date(doc.created_at).toLocaleString()}</span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {isActiveJob && doc.latest_job_id && (
                            <button
                              type="button"
                              onClick={() => handleCancelJob(doc.latest_job_id!)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 hover:border-rose-300 text-xs font-semibold text-slate-700 hover:text-rose-700 whitespace-nowrap cursor-pointer"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>Cancel</span>
                            </button>
                          )}

                          {['FAILED', 'CANCELLED', 'PARTIALLY_COMPLETED'].includes(docStatus) && doc.latest_job_id && (
                            <button
                              type="button"
                              onClick={() => handleRetryJob(doc.latest_job_id!)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs font-semibold text-blue-700 whitespace-nowrap cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>Retry Failed / Resume</span>
                            </button>
                          )}

                          {doc.extracted_questions_count > 0 && (
                            <button
                              type="button"
                              onClick={() => openPublishModalForDoc(doc)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                            >
                              <Rocket className="w-3.5 h-3.5" />
                              <span>{doc.published_exam_id ? 'Update Published Exam' : 'Publish Exam'}</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              setActivePageNumber('all');
                              setStatusFilter('ALL');
                              setActiveDocId(doc.id);
                            }}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Open Review Studio</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDeleteDoc(doc)}
                            className="p-1.5 rounded-lg border border-slate-200 hover:border-rose-300 text-slate-500 hover:text-rose-700 cursor-pointer"
                            title="Delete PDF document & staging assets"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Progress Bar & Numeric Counts */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs text-slate-600">
                          <span>
                            {doc.current_stage
                              ? `${doc.current_stage.replace(/_/g, ' ')}${doc.current_page ? ` · Page ${doc.current_page}/${doc.total_pages}` : ''}`
                              : docStatus === 'READY_FOR_REVIEW' || docStatus === 'COMPLETED'
                              ? 'Extraction Complete'
                              : 'Ready'}
                          </span>
                          <span className="font-mono font-bold tabular-nums text-slate-800">{doc.progress_percent}%</span>
                        </div>
                        <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className={`h-full transition-all duration-300 ${
                              docStatus === 'FAILED'
                                ? 'bg-rose-500'
                                : docStatus === 'PARTIALLY_COMPLETED'
                                ? 'bg-amber-500'
                                : 'bg-blue-600'
                            }`}
                            style={{ width: `${Math.min(100, Math.max(0, doc.progress_percent || 0))}%` }}
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-600 pt-0.5">
                          <span>Detected: <strong>{doc.detected_questions_count}</strong></span>
                          <span>Extracted: <strong>{doc.extracted_questions_count}</strong></span>
                          <span className={doc.needs_review_count > 0 ? 'text-amber-700' : ''}>
                            Needs Review: <strong>{doc.needs_review_count}</strong>
                          </span>
                          <span className={doc.failed_pages_count > 0 ? 'text-rose-700' : ''}>
                            Failed Pages: <strong>{doc.failed_pages_count}</strong>
                          </span>
                          <span>Crops / Assets: <strong>{doc.assets_count}</strong></span>
                          <span className="text-emerald-700">
                            Approved: <strong>{doc.approved_count || 0}</strong>
                          </span>
                        </div>
                        {doc.last_error && (() => {
                          const explained = explainExtractionFailureReason(doc.last_error);
                          return (
                            <div className="text-xs text-rose-900 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 space-y-1">
                              <div className="font-bold flex items-center gap-1.5 text-rose-800">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-600" />
                                <span>{explained.title}</span>
                              </div>
                              <div className="text-rose-800 leading-relaxed">{explained.reason}</div>
                              <div className="text-[11px] font-mono text-rose-700/80 break-all">
                                Technical detail: {doc.last_error}
                              </div>
                            </div>
                          );
                        })()}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
              </div>
            );
          })()}
        </div>
      )}

      {/* ============================================================
          VIEW 2: SIDE-BY-SIDE 3-PANE VISUAL INTELLIGENCE STUDIO
      ============================================================ */}
      {activeDocId && (
        <div className="space-y-4">
          {/* Top Studio Header & Filters */}
          <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    setActiveDocId(null);
                    setRecropMode(false);
                    setManualExtractOpen(false);
                    setDragBox(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Queue</span>
                </button>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="text-sm font-bold text-slate-900 truncate">{activeDoc?.original_filename}</div>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-[10px] font-mono text-indigo-800">
                      <Cpu className="w-3 h-3" />
                      <span>gemini-4-hydrogen</span>
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 font-mono tabular-nums">
                    {activeDoc?.exam_name || 'PYQ'} · {pages.length} pages · {questions.length} matching questions · {activeDoc?.approved_count || 0} approved
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => activeDocId && loadStudioDocument(activeDocId)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingQuestions ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setDragBox(null);
                    setRecropMode(false);
                    setManualExtractOpen((v) => !v);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-bold whitespace-nowrap cursor-pointer ${
                    manualExtractOpen
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900'
                  }`}
                  title="Extract a missed box with AI or manually add a question to the selected page"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{manualExtractOpen ? 'Back to Extracted Qs' : 'Manual / Region Extract'}</span>
                </button>

                <button
                  type="button"
                  disabled={translatingAll || !geminiConfigured}
                  onClick={() => activeDocId && handleBatchTranslateAll(activeDocId)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-xs font-semibold text-indigo-800 whitespace-nowrap cursor-pointer disabled:opacity-50"
                  title="Auto-translate all remaining EN-only / HI-only questions across this PDF in batches"
                >
                  {translatingAll ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Languages className="w-3.5 h-3.5" />}
                  <span>Translate All (EN↔HI)</span>
                </button>

                <button
                  type="button"
                  disabled={matchingKeys}
                  onClick={() => activeDocId && handleMatchAnswerKeys(activeDocId)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs font-semibold text-blue-800 whitespace-nowrap cursor-pointer"
                  title="Scan all PDF pages for printed Answer Key tables and auto-match missing answers"
                >
                  {matchingKeys ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
                  <span>Match Answer Keys</span>
                </button>

                <button
                  type="button"
                  disabled={batchApproving}
                  onClick={handleBatchApproveReady}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 disabled:bg-slate-100 text-emerald-800 text-xs font-bold whitespace-nowrap cursor-pointer"
                >
                  {batchApproving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                  <span>Batch Approve Ready</span>
                </button>

                {activeDoc && (
                  <button
                    type="button"
                    onClick={() => openPublishModalForDoc(activeDoc)}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                  >
                    <Rocket className="w-3.5 h-3.5" />
                    <span>{activeDoc.published_exam_id ? 'Update Published Exam' : 'Publish Exam'}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Failed Pages Diagnostic & Bulk Recovery Strip */}
            {failedPages.length > 0 && (
              <div className="rounded-lg border border-rose-200 bg-rose-50/80 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-rose-900">
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>{failedPages.length} Page(s) Failed Automatic Extraction — Click a page to view reason &amp; recover manually:</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {failedPages.map((fp) => (
                      <button
                        key={fp.id}
                        type="button"
                        onClick={() => {
                          setActivePageNumber(fp.page_number);
                          setCropPageNumber(fp.page_number);
                          setManualExtractOpen(true);
                          setDragBox(null);
                        }}
                        className="px-2 py-0.5 rounded bg-white border border-rose-300 hover:bg-rose-100 text-[11px] font-mono font-bold text-rose-800 cursor-pointer"
                        title={fp.last_error || 'Extraction failed'}
                      >
                        P{fp.page_number} · {explainExtractionFailureReason(fp.last_error).title}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={retryingFailedPages}
                  onClick={handleRetryAllFailedPages}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:bg-rose-300 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {retryingFailedPages ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                  <span>{retryingFailedPages ? 'Queueing...' : `Retry All Failed (${failedPages.length})`}</span>
                </button>
              </div>
            )}

            {/* Page Strip + Filters */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 pt-2 border-t border-slate-100">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setActivePageNumber('all')}
                  className={`px-2.5 py-1 rounded text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer border ${
                    activePageNumber === 'all'
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  All Pages
                </button>
                {pages.map((pg) => (
                  <button
                    key={pg.id}
                    type="button"
                    onClick={() => {
                      setActivePageNumber(pg.page_number);
                      setCropPageNumber(pg.page_number);
                    }}
                    className={`px-2.5 py-1 rounded text-xs font-mono tabular-nums whitespace-nowrap shrink-0 cursor-pointer border flex items-center gap-1 ${
                      activePageNumber === pg.page_number
                        ? 'bg-blue-600 text-white border-blue-600 font-bold'
                        : String(pg.extraction_status || '').toUpperCase() === 'FAILED'
                        ? 'bg-rose-50 text-rose-800 border-rose-200'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <span>P{pg.page_number}</span>
                    {pg.page_type === 'ANSWER_KEY_PAGE' ? (
                      <span className="opacity-85 font-sans text-[10px]">[Key]</span>
                    ) : (
                      <span className="opacity-75">({pg.extracted_count ?? pg.detected_blocks_count ?? 0})</span>
                    )}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search text / Q.no..."
                    className="pl-8 pr-2.5 py-1 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500 w-44"
                  />
                </div>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="px-2.5 py-1 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  <option value="ALL">All Status</option>
                  <option value="EXTRACTED">Extracted</option>
                  <option value="NEEDS_REVIEW">Needs Review</option>
                  <option value="APPROVED">Approved</option>
                  <option value="REJECTED">Rejected</option>
                </select>
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer px-2 py-1 border border-slate-200 rounded-lg bg-white">
                  <input
                    type="checkbox"
                    checked={diagramOnly}
                    onChange={(e) => setDiagramOnly(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>Has Diagrams</span>
                </label>
              </div>
            </div>
          </div>

          {/* Horizontal Question Selector Strip + Order / Auto-Renumber Controls */}
          <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-slate-100">
              <div className="flex items-center gap-2 text-xs text-slate-700">
                <span className="font-bold text-slate-900">
                  Question Sequence ({questions.length})
                </span>
                {activeQuestion && (() => {
                  const samePageQs = questions.filter((q) => q.page_number === activeQuestion.page_number);
                  const posInPage = samePageQs.findIndex((q) => q.id === activeQuestion.id);
                  return (
                    <div className="inline-flex items-center gap-1 bg-slate-100 border border-slate-200 rounded-lg p-0.5">
                      <button
                        type="button"
                        disabled={reorderingQs || posInPage <= 0}
                        onClick={() => handleMoveQuestionOrder(activeQuestion.id, 'up')}
                        className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded hover:bg-white text-[11px] font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                        title={`Move selected question earlier on Page ${activeQuestion.page_number}`}
                      >
                        <ArrowLeft className="w-3 h-3" />
                        <span>Move Prev</span>
                      </button>
                      <span className="px-1.5 text-[10px] font-mono tabular-nums text-slate-600">
                        P{activeQuestion.page_number}: #{posInPage + 1}/{samePageQs.length}
                      </span>
                      <button
                        type="button"
                        disabled={reorderingQs || posInPage < 0 || posInPage >= samePageQs.length - 1}
                        onClick={() => handleMoveQuestionOrder(activeQuestion.id, 'down')}
                        className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded hover:bg-white text-[11px] font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                        title={`Move selected question later on Page ${activeQuestion.page_number}`}
                      >
                        <span>Move Next</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })()}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {questions.length > 0 && (
                  <button
                    type="button"
                    disabled={reorderingQs}
                    onClick={handleAutoRenumber}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-[11px] font-bold text-blue-800 cursor-pointer disabled:opacity-50"
                    title="Re-number all questions in this PDF cleanly Q.1, Q.2, Q.3... to remove gaps (like Q.2 -> Q.4)"
                  >
                    {reorderingQs ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />}
                    <span>
                      Auto-Renumber Q.1..
                      {activePageNumber === 'all' && statusFilter === 'ALL' && !diagramOnly && !searchQuery
                        ? questions.length
                        : activeDoc?.extracted_questions_count || questions.length}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (activeCropPage) setActivePageNumber(activeCropPage.page_number);
                    setStatusFilter('ALL');
                    setDiagramOnly(false);
                    setSearchQuery('');
                    setDragBox(null);
                    setReplaceTargetQuestionId('');
                    setManualExtractOpen(true);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-[11px] font-bold text-amber-900 cursor-pointer"
                  title="Crop & extract a missed question or fix a merged question on any page"
                >
                  <Crop className="w-3 h-3" />
                  <span>Crop / Add Missed Q</span>
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
              {questions.length === 0 ? (
                <span className="text-xs text-slate-500">
                  {loadingQuestions ? 'Loading extracted questions...' : 'No extracted questions match the active filter.'}
                </span>
              ) : (
                questions.map((q, idx) => {
                  const isSelected = q.id === selectedQuestionId;
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => setSelectedQuestionId(q.id)}
                      className={`px-3 py-1.5 rounded-lg border text-left whitespace-nowrap shrink-0 cursor-pointer transition ${
                        isSelected
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-slate-50 hover:bg-slate-100 text-slate-800 border-slate-200'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-bold font-mono tabular-nums">
                        <span>{q.question_number_raw || `Q${idx + 1}`}</span>
                        <span className="opacity-75">· P{q.page_number}</span>
                        {q.correct_option ? (
                          <span className={isSelected ? 'text-blue-100' : 'text-emerald-700'}>[{q.correct_option}]</span>
                        ) : (
                          <span className={isSelected ? 'text-amber-200' : 'text-amber-700'}>[?]</span>
                        )}
                      </div>
                      <div
                        className={`text-[10px] font-semibold uppercase ${
                          isSelected ? 'text-blue-100' : getStatusColorClass(q.verification_status)
                        }`}
                      >
                        {q.verification_status}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* 3-Pane Interactive Workspace OR Failed-Page / Manual Recovery Workspace */}
          {activeQuestion && draft && !manualExtractOpen ? (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
              {/* LEFT PANE (5 cols): Rendered High-Res PDF Page + Interactive Bounding Boxes & Drag-to-Recrop */}
              <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                <div className="px-4 py-2.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-900">
                      Source PDF Page {activeCropPage?.page_number || activeQuestion.page_number}
                    </span>
                    <select
                      value={cropPageNumber}
                      onChange={(e) => setCropPageNumber(Number(e.target.value))}
                      className="text-xs border border-slate-200 rounded px-2 py-0.5 bg-white font-mono"
                      title="Switch displayed source page (useful for cross-page split questions)"
                    >
                      {pages.map((p) => (
                        <option key={p.id} value={p.page_number}>
                          Page {p.page_number}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {activeCropPage && (
                      <>
                        <button
                          type="button"
                          disabled={reprocessingMode !== null}
                          onClick={() => handleReprocessPage(activeCropPage.id, activeCropPage.page_number, false)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
                          title="Re-run AI Visual Extraction on this page"
                        >
                          {reprocessingMode === 'normal' ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />}
                          <span>Reprocess</span>
                        </button>
                        <button
                          type="button"
                          disabled={reprocessingMode !== null}
                          onClick={() => handleReprocessPage(activeCropPage.id, activeCropPage.page_number, true)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs font-semibold text-blue-800 cursor-pointer disabled:opacity-50"
                          title="Re-render at 360 DPI with contrast sharpening for tough scanned pages"
                        >
                          {reprocessingMode === 'hd' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                          <span>HD Scan (360 DPI)</span>
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setRecropMode((v) => !v);
                        setRecropTargetAssocId(null);
                        setDragBox(null);
                      }}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-bold cursor-pointer border whitespace-nowrap shrink-0 ${
                        recropMode
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      <Crop className="w-3 h-3" />
                      <span>{recropMode ? 'Exit Cropper' : 'Manual Recrop'}</span>
                    </button>

                    {activeCropPage && (
                      <button
                        type="button"
                        onClick={() => {
                          setActivePageNumber(activeCropPage.page_number);
                          setStatusFilter('ALL');
                          setDiagramOnly(false);
                          setSearchQuery('');
                          setDragBox(null);
                          setReplaceTargetQuestionId(
                            activeQuestion.page_number === activeCropPage.page_number ? activeQuestion.id : ''
                          );
                          setManualExtractOpen(true);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-bold cursor-pointer border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 whitespace-nowrap shrink-0"
                        title="Open Page Cropper to extract a missed question or split this merged page"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Add / Fix Q (P{activeCropPage.page_number})</span>
                      </button>
                    )}

                    {activeCropPage && (
                      <button
                        type="button"
                        onClick={() => {
                          setDragBox(null);
                          setRecropTargetAssocId(null);
                          setFullPageCropOpen(true);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-bold cursor-pointer border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 whitespace-nowrap shrink-0"
                        title="Open full PDF page in large zoomable view for accurate diagram/option cropping"
                      >
                        <Maximize2 className="w-3 h-3" />
                        <span>Full Page Crop</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Manual Recrop Controls */}
                {recropMode && (
                  <div className="px-4 py-2.5 bg-blue-50 border-b border-blue-200 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-blue-900">Assign crop to:</span>
                        <select
                          value={recropRole}
                          onChange={(e) => {
                            setRecropRole(e.target.value);
                            setRecropTargetAssocId(null);
                          }}
                          className="text-xs border border-blue-200 rounded px-2 py-1 bg-white font-semibold text-slate-800"
                        >
                          {ROLE_OPTIONS.map((r) => (
                            <option key={r.value} value={r.value}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                        <label className="inline-flex items-center gap-1 text-xs text-blue-900 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={replaceExistingCrop}
                            onChange={(e) => setReplaceExistingCrop(e.target.checked)}
                          />
                          <span>Replace existing</span>
                        </label>
                        <label className="inline-flex items-center gap-1 text-xs text-blue-900 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={cleanCropMarks}
                            onChange={(e) => setCleanCropMarks(e.target.checked)}
                          />
                          <span>Strip edge ticks</span>
                        </label>
                      </div>
                      <button
                        type="button"
                        onClick={() => setFullPageCropOpen(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
                      >
                        <Maximize2 className="w-3 h-3" />
                        <span>Expand Full Page</span>
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs text-blue-800">
                      <span>
                        {normalizedDragBbox
                          ? `Selected [${normalizedDragBbox.join(', ')}] — drag corners to resize or click Save Crop`
                          : anchorPoint
                            ? 'Start corner set — now click the opposite end corner to complete the box'
                            : 'Click & drag (or click Start corner then End corner) over any diagram/option below.'}
                      </span>
                      {(normalizedDragBbox || anchorPoint) && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={clearSelectionBox}
                            className="px-2 py-1 rounded border border-blue-300 bg-white text-blue-800 font-semibold cursor-pointer"
                          >
                            Clear
                          </button>
                          {normalizedDragBbox && (
                            <button
                              type="button"
                              disabled={savingCrop}
                              onClick={() => handleSaveManualCrop(false)}
                              className="inline-flex items-center gap-1 px-3 py-1 rounded bg-blue-600 text-white font-bold cursor-pointer"
                            >
                              {savingCrop && <Loader2 className="w-3 h-3 animate-spin" />}
                              <span>Save Crop &amp; Assign</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Rendered Page Viewport + Bounding Boxes */}
                <div className="p-3 bg-slate-100 max-h-[820px] overflow-auto">
                  {activeCropPage ? (
                    <div
                      ref={pageContainerRef}
                      onPointerDown={handlePointerDown}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerCancelOrLost}
                      onLostPointerCapture={handlePointerCancelOrLost}
                      className={`relative w-full select-none bg-white border border-slate-300 ${
                        canDragOnPage ? 'cursor-crosshair touch-none' : ''
                      }`}
                    >
                      <img
                        src={api.getVisualPdfMediaUrl('page', activeCropPage.id)}
                        alt={`PDF Page ${activeCropPage.page_number}`}
                        draggable={false}
                        className="w-full h-auto block"
                      />

                      {/* Question Block Box Overlay */}
                      {activeQuestion.page_number === activeCropPage.page_number &&
                        activeQuestion.source_block_bbox && (
                          <div
                            className="absolute pointer-events-none border-2 border-dashed border-slate-500/80 bg-slate-500/5"
                            style={{
                              top: `${activeQuestion.source_block_bbox[0] / 10}%`,
                              left: `${activeQuestion.source_block_bbox[1] / 10}%`,
                              height: `${(activeQuestion.source_block_bbox[2] - activeQuestion.source_block_bbox[0]) / 10}%`,
                              width: `${(activeQuestion.source_block_bbox[3] - activeQuestion.source_block_bbox[1]) / 10}%`,
                            }}
                          />
                        )}

                      {/* Associated Crop Boxes on Active Page */}
                      {(activeQuestion.visual_associations || [])
                        .filter(
                          (a) =>
                            a.bbox &&
                            a.bbox.length === 4 &&
                            a.role !== 'FULL_BLOCK_REFERENCE' &&
                            a.role !== 'SOURCE_BLOCK_SNAPSHOT' &&
                            a.role !== 'ANSWER_EVIDENCE_SNAPSHOT' &&
                            (a.asset_page_number || activeQuestion.page_number) === activeCropPage.page_number
                        )
                        .map((a) => {
                          const [ymin, xmin, ymax, xmax] = a.bbox!;
                          const palette = ROLE_COLORS[a.role] || {
                            border: '#2563EB',
                            labelBg: '#2563EB',
                            tag: a.role,
                          };
                          return (
                            <div
                              key={a.id}
                              className="absolute pointer-events-none border-2"
                              style={{
                                top: `${ymin / 10}%`,
                                left: `${xmin / 10}%`,
                                height: `${(ymax - ymin) / 10}%`,
                                width: `${(xmax - xmin) / 10}%`,
                                borderColor: palette.border,
                              }}
                            >
                              <span
                                className="absolute -top-4 left-0 text-[10px] font-bold text-white px-1 rounded-t"
                                style={{ backgroundColor: palette.labelBg }}
                              >
                                {palette.tag}
                              </span>
                            </div>
                          );
                        })}

                      {/* Active User Drag Rectangle & 2-Click / Resize Handles */}
                      {!fullPageCropOpen && renderCropOverlay(false)}
                    </div>
                  ) : (
                    <div className="p-8 text-center text-xs text-slate-500">Page render unavailable</div>
                  )}
                </div>
              </div>

              {/* MIDDLE PANE (3 cols): Extracted Snapshot + Associated Visual Assets Manager */}
              <div className="xl:col-span-3 space-y-4">
                {/* Raw Block Snapshot Reference */}
                {blockSnapshotAssoc && (
                  <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-900">Raw Question Block Snapshot</span>
                      <button
                        type="button"
                        onClick={() => setZoomImageUrl(api.getVisualPdfMediaUrl('asset', blockSnapshotAssoc.visual_asset_id))}
                        className="text-xs font-semibold text-blue-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <ZoomIn className="w-3 h-3" />
                        <span>Zoom</span>
                      </button>
                    </div>
                    <img
                      src={api.getVisualPdfMediaUrl('asset', blockSnapshotAssoc.visual_asset_id)}
                      alt="Question block snapshot"
                      className="w-full max-h-40 object-contain rounded border border-slate-200 bg-slate-50 cursor-pointer"
                      onClick={() => setZoomImageUrl(api.getVisualPdfMediaUrl('asset', blockSnapshotAssoc.visual_asset_id))}
                    />
                    <div className="text-[11px] text-slate-500">
                      Original page snapshot (Admin reference only — never shown to students).
                    </div>
                  </div>
                )}

                {/* Visual Assets Manager */}
                <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2 gap-2">
                    <div className="flex items-center gap-1.5">
                      <Layers className="w-4 h-4 text-blue-600" />
                      <h3 className="text-xs font-bold text-slate-900">
                        Associated Diagrams &amp; Option Images ({displayAssociations.length})
                      </h3>
                    </div>
                    {activeCropPage && (
                      <button
                        type="button"
                        onClick={() => startQuickRecropForRole('MAIN_DIAGRAM', activeCropPage.page_number, null, true)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-[11px] font-bold text-indigo-800 cursor-pointer whitespace-nowrap"
                      >
                        <Maximize2 className="w-3 h-3" />
                        <span>Full Crop</span>
                      </button>
                    )}
                  </div>

                  {lastSavedCropPreview && lastSavedCropPreview.questionId === activeQuestion.id && (
                    <div className="flex items-center gap-2.5 p-2 rounded-lg border border-emerald-200 bg-emerald-50/80 text-xs">
                      <img
                        src={api.getVisualPdfMediaUrl('asset', lastSavedCropPreview.assetId)}
                        alt="Saved manual crop"
                        onClick={() =>
                          setZoomImageUrl(api.getVisualPdfMediaUrl('asset', lastSavedCropPreview.assetId))
                        }
                        className="w-12 h-12 object-contain rounded border border-emerald-200 bg-white p-0.5 cursor-pointer shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-emerald-900 text-[11px]">
                          Latest Manual Crop Saved ({lastSavedCropPreview.role.replace(/_/g, ' ')})
                        </div>
                        <div className="text-[11px] text-emerald-700">
                          Click thumbnail to inspect full size.
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setLastSavedCropPreview(null)}
                        className="p-1 text-emerald-700 hover:text-emerald-950 cursor-pointer shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                  {displayAssociations.length === 0 ? (
                    <div className="text-xs text-slate-500 py-4 text-center border border-dashed border-slate-200 rounded-lg space-y-2">
                      <div>No crops linked yet. Use Full Page Crop or upload an image below.</div>
                      {activeCropPage && (
                        <button
                          type="button"
                          onClick={() => startQuickRecropForRole('MAIN_DIAGRAM', activeCropPage.page_number, null, true)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer"
                        >
                          <Maximize2 className="w-3 h-3" />
                          <span>Open Full Page Crop</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3 max-h-[520px] overflow-y-auto pr-0.5">
                      {displayAssociations.map((assoc, idx) => {
                        const mediaUrl = api.getVisualPdfMediaUrl('asset', assoc.visual_asset_id);
                        return (
                          <div key={assoc.id} className="border border-slate-200 rounded-lg p-2.5 space-y-2 bg-slate-50/40">
                            <div className="flex items-center justify-between gap-2">
                              <select
                                value={assoc.role}
                                onChange={(e) =>
                                  handleUpdateAssociation({
                                    association_id: assoc.id,
                                    role: e.target.value,
                                  })
                                }
                                className="text-xs font-bold border border-slate-200 rounded px-1.5 py-1 bg-white text-slate-800 max-w-[165px]"
                              >
                                {ROLE_OPTIONS.map((r) => (
                                  <option key={r.value} value={r.value}>
                                    {r.label}
                                  </option>
                                ))}
                                <option value="AI_RECONSTRUCTED">AI SVG Diagram</option>
                              </select>

                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => {
                                    const prevAssoc = displayAssociations[idx - 1];
                                    if (!prevAssoc) return;
                                    handleUpdateAssociation({
                                      association_id: assoc.id,
                                      swap_with_association_id: prevAssoc.id,
                                    });
                                  }}
                                  className="p-1 rounded border border-slate-200 bg-white disabled:opacity-40 cursor-pointer"
                                  title="Move up"
                                >
                                  <ArrowUp className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === displayAssociations.length - 1}
                                  onClick={() => {
                                    const nextAssoc = displayAssociations[idx + 1];
                                    if (!nextAssoc) return;
                                    handleUpdateAssociation({
                                      association_id: assoc.id,
                                      swap_with_association_id: nextAssoc.id,
                                    });
                                  }}
                                  className="p-1 rounded border border-slate-200 bg-white disabled:opacity-40 cursor-pointer"
                                  title="Move down"
                                >
                                  <ArrowDown className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleUpdateAssociation({ remove_association_id: assoc.id })}
                                  className="p-1 rounded border border-slate-200 bg-white hover:text-rose-700 cursor-pointer"
                                  title="Remove visual association"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            </div>

                            <img
                              src={mediaUrl}
                              alt={assoc.role}
                              onClick={() => setZoomImageUrl(mediaUrl)}
                              className="w-full max-h-36 object-contain rounded border border-slate-200 bg-white p-1 cursor-pointer"
                            />

                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-500">
                              <span>
                                {assoc.width}×{assoc.height}px · {assoc.source_origin.replace(/_/g, ' ')}
                              </span>
                              <span className={`font-sans font-bold ${getStatusColorClass(assoc.visual_quality_status)}`}>
                                {assoc.visual_quality_status}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/70">
                              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(assoc.is_shared)}
                                  onChange={(e) =>
                                    handleUpdateAssociation({
                                      association_id: assoc.id,
                                      is_shared: e.target.checked,
                                    })
                                  }
                                />
                                <span>Shared figure</span>
                              </label>

                              <div className="flex flex-wrap items-center gap-2.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    startQuickRecropForRole(
                                      assoc.role,
                                      assoc.asset_page_number || activeQuestion.page_number,
                                      assoc.id,
                                      false
                                    )
                                  }
                                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 hover:text-blue-700 cursor-pointer"
                                  title="Fix this crop inline on the PDF page"
                                >
                                  <Crop className="w-3 h-3" />
                                  <span>Re-crop</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    startQuickRecropForRole(
                                      assoc.role,
                                      assoc.asset_page_number || activeQuestion.page_number,
                                      assoc.id,
                                      true
                                    )
                                  }
                                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 hover:underline cursor-pointer"
                                  title="Open full-screen page view to crop accurately"
                                >
                                  <Maximize2 className="w-3 h-3" />
                                  <span>Full Crop</span>
                                </button>

                                {assoc.asset_kind !== 'RECONSTRUCTED_SVG' && (
                                  <button
                                    type="button"
                                    disabled={rebuildingAssetId === assoc.visual_asset_id}
                                    onClick={() => handleReconstructSvg(assoc.visual_asset_id)}
                                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:underline cursor-pointer"
                                    title="Create a separate clean AI SVG asset without overwriting this original crop"
                                  >
                                    {rebuildingAssetId === assoc.visual_asset_id ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <Sparkles className="w-3 h-3" />
                                    )}
                                    <span>AI Clean SVG</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Upload Custom Image or Attach Shared Diagram */}
                  <div className="pt-2 border-t border-slate-200 space-y-2.5">
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-bold text-slate-700">Upload Replacement / Custom Image</div>
                      <div className="flex items-center gap-2">
                        <select
                          value={uploadAssetRole}
                          onChange={(e) => setUploadAssetRole(e.target.value)}
                          className="text-xs border border-slate-200 rounded px-2 py-1.5 bg-white flex-1"
                        >
                          {ROLE_OPTIONS.filter((r) => r.value !== 'QUESTION_TEXT_CROP').map((r) => (
                            <option key={r.value} value={r.value}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                        <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold cursor-pointer shrink-0">
                          <ImageIcon className="w-3.5 h-3.5" />
                          <span>Upload</span>
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            className="hidden"
                            onChange={handleUploadReplacementAsset}
                          />
                        </label>
                      </div>
                    </div>

                    {sharedAssets.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-bold text-slate-700">Attach Existing Shared Figure</div>
                        <div className="flex items-center gap-2">
                          <select
                            value={selectedSharedAssetId}
                            onChange={(e) => setSelectedSharedAssetId(e.target.value)}
                            className="text-xs border border-slate-200 rounded px-2 py-1.5 bg-white flex-1"
                          >
                            <option value="">Select shared asset...</option>
                            {sharedAssets.map((sa) => (
                              <option key={sa.id} value={sa.id}>
                                Page {sa.page_number} · {sa.width}×{sa.height}px
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={!selectedSharedAssetId}
                            onClick={() => {
                              if (!selectedSharedAssetId) return;
                              handleUpdateAssociation({
                                attach_shared_asset_id: selectedSharedAssetId,
                                role: 'MAIN_DIAGRAM',
                              });
                              setSelectedSharedAssetId('');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 hover:bg-slate-100 text-xs font-semibold text-slate-700 disabled:opacity-40 cursor-pointer shrink-0"
                          >
                            <Link2 className="w-3.5 h-3.5" />
                            <span>Link</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* RIGHT PANE (4 cols): Answer Evidence Separation + Bilingual Editor + Clean CBT Preview */}
              <div className="xl:col-span-4 space-y-4">
                {/* Duplicate Check Warning */}
                {activeQuestion.duplicate_match && (
                  <div className="px-3.5 py-2.5 rounded-xl border border-amber-300 bg-amber-50 text-amber-950 text-xs flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-bold">Possible Duplicate in Question Bank:</span> Matches{' '}
                      <span className="font-mono font-bold">{activeQuestion.duplicate_match.question_id_code}</span> (
                      {activeQuestion.duplicate_match.question_en?.slice(0, 75)}...).
                    </div>
                  </div>
                )}

                {/* Separate Answer Evidence Verification Box */}
                <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <span className="text-xs font-bold text-slate-900">Response-Sheet Answer Evidence (Isolated)</span>
                    <span className="text-[11px] font-mono text-slate-500">
                      {activeQuestion.answer_evidence?.verification_status || 'UNVERIFIED'}
                    </span>
                  </div>

                  {activeQuestion.answer_evidence ? (
                    <div className="space-y-2 text-xs">
                      <div className="grid grid-cols-2 gap-2 font-mono tabular-nums">
                        <div className="p-2 rounded bg-slate-50 border border-slate-200">
                          <div className="text-[10px] font-sans text-slate-500 uppercase">Green Tick Mark</div>
                          <div className="font-bold text-emerald-700">
                            {activeQuestion.answer_evidence.green_tick_option || 'None'}
                          </div>
                        </div>
                        <div className="p-2 rounded bg-slate-50 border border-slate-200">
                          <div className="text-[10px] font-sans text-slate-500 uppercase">Chosen Option (Untrusted)</div>
                          <div className="font-bold text-slate-800">
                            {activeQuestion.answer_evidence.chosen_option || 'None'}
                          </div>
                        </div>
                      </div>

                      {activeQuestion.answer_evidence.red_cross_options &&
                        activeQuestion.answer_evidence.red_cross_options.length > 0 && (
                          <div className="text-[11px] text-rose-700 font-mono">
                            Red cross marks stripped from: {activeQuestion.answer_evidence.red_cross_options.join(', ')}
                          </div>
                        )}

                      {activeQuestion.answer_evidence.evidence_snippet && (
                        <div className="text-[11px] text-slate-600 bg-slate-50 px-2.5 py-1.5 rounded border border-slate-200">
                          {activeQuestion.answer_evidence.evidence_snippet}
                        </div>
                      )}

                      {!draft.correct_option && (
                        <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1.5 rounded">
                          Official Answer is unverified. Chosen Option is never auto-trusted — select A/B/C/D below or click Use Tick &amp; Confirm.
                        </div>
                      )}

                      <div className="flex flex-wrap gap-2 pt-0.5">
                        {(activeQuestion.answer_evidence.green_tick_option ||
                          activeQuestion.answer_evidence.chosen_option) && (
                          <button
                            type="button"
                            onClick={() => handleVerifyEvidence('USE_TICK')}
                            className="px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                          >
                            Use {activeQuestion.answer_evidence.green_tick_option || activeQuestion.answer_evidence.chosen_option} &amp; Confirm
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleVerifyEvidence('OVERRIDDEN')}
                          className="px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                        >
                          Mark Overridden
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs text-slate-500">
                      No response-sheet marks detected on this question. Select the official answer A–D manually below.
                    </div>
                  )}
                </div>

                {/* Edit vs Clean Student Preview Container */}
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-slate-200 bg-slate-50/70">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setRightTab('edit')}
                        className={`px-3 py-1 rounded-md text-xs font-bold cursor-pointer ${
                          rightTab === 'edit' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-200/70'
                        }`}
                      >
                        Edit Bilingual
                      </button>
                      <button
                        type="button"
                        onClick={() => setRightTab('preview')}
                        className={`px-3 py-1 rounded-md text-xs font-bold cursor-pointer ${
                          rightTab === 'preview' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-200/70'
                        }`}
                      >
                        Clean CBT Preview
                      </button>
                    </div>

                    {rightTab === 'preview' && (
                      <div className="flex items-center gap-1 text-xs">
                        <button
                          type="button"
                          onClick={() => setPreviewLang('en')}
                          className={`px-2 py-0.5 rounded font-bold cursor-pointer ${
                            previewLang === 'en' ? 'bg-slate-900 text-white' : 'text-slate-600'
                          }`}
                        >
                          EN
                        </button>
                        <button
                          type="button"
                          onClick={() => setPreviewLang('hi')}
                          className={`px-2 py-0.5 rounded font-bold cursor-pointer ${
                            previewLang === 'hi' ? 'bg-slate-900 text-white' : 'text-slate-600'
                          }`}
                        >
                          HI
                        </button>
                      </div>
                    )}
                  </div>

                  {rightTab === 'preview' ? (
                    <div className="p-4 space-y-4">
                      <div className="text-[11px] text-emerald-700 font-semibold flex items-center gap-1.5 border-b border-slate-100 pb-2">
                        <Check className="w-3.5 h-3.5" />
                        <span>Clean Student CBT Rendering (zero response marks or admin evidence)</span>
                      </div>

                      <div className="text-sm font-semibold text-slate-900 leading-relaxed whitespace-pre-wrap">
                        {previewLang === 'hi'
                          ? draft.question_hi || draft.question_en || '—'
                          : draft.question_en || draft.question_hi || '—'}
                      </div>

                      {studentPreviewVisuals.main && (
                        <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg flex justify-center">
                          <img
                            src={api.getVisualPdfMediaUrl('asset', studentPreviewVisuals.main.visual_asset_id)}
                            alt="Main Question Diagram"
                            className="max-h-56 object-contain"
                          />
                        </div>
                      )}

                      {studentPreviewVisuals.supporting.length > 0 && (
                        <div className="grid grid-cols-2 gap-2">
                          {studentPreviewVisuals.supporting.map((sup) => (
                            <div key={sup.id} className="p-2 bg-slate-50 border border-slate-200 rounded-lg flex justify-center">
                              <img
                                src={api.getVisualPdfMediaUrl('asset', sup.visual_asset_id)}
                                alt="Supporting Diagram"
                                className="max-h-40 object-contain"
                              />
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="space-y-2">
                        {OPTION_KEYS.map((k) => {
                          const optText =
                            previewLang === 'hi'
                              ? draft.options[k]?.text_hi || draft.options[k]?.text_en
                              : draft.options[k]?.text_en || draft.options[k]?.text_hi;
                          const optVisual = studentPreviewVisuals.options[k];
                          return (
                            <div
                              key={k}
                              className="p-2.5 rounded-lg border border-slate-200 bg-white flex items-start gap-2.5 text-sm"
                            >
                              <span className="w-6 h-6 rounded bg-slate-100 text-slate-800 font-bold text-xs flex items-center justify-center shrink-0">
                                {k}
                              </span>
                              <div className="flex-1 min-w-0 space-y-1.5">
                                {optText && <div className="text-slate-900">{optText}</div>}
                                {optVisual && (
                                  <img
                                    src={api.getVisualPdfMediaUrl('asset', optVisual.visual_asset_id)}
                                    alt={`Option ${k}`}
                                    className="max-h-24 object-contain rounded border border-slate-200 p-0.5 bg-white"
                                  />
                                )}
                                {!optText && !optVisual && <span className="text-xs text-slate-400">(Empty)</span>}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <div className="p-4 space-y-3.5 max-h-[640px] overflow-y-auto">
                      {/* Translation & AI Deep Fix controls */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 text-xs">
                        <span className="text-slate-500">
                          Status: <strong className="text-slate-800">{activeQuestion.translation_status}</strong>
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={aiFixing}
                            onClick={handleAiFixQuestion}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 font-bold cursor-pointer disabled:opacity-50"
                            title="Re-scan cropped block + page image with high reasoning to fix broken columns, Statement/Assertion/Matrix layout, Hindi/English translation, math, AND wrong main/option diagram crops"
                          >
                            {aiFixing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                            <span>AI Deep Fix</span>
                          </button>

                          {!draft.question_hi && draft.question_en && (
                            <button
                              type="button"
                              disabled={translatingLang !== null}
                              onClick={() => handleTranslate('hi')}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-blue-200 bg-blue-50 text-blue-700 font-semibold cursor-pointer"
                            >
                              {translatingLang === 'hi' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Languages className="w-3 h-3" />}
                              <span>AI Translate HI</span>
                            </button>
                          )}
                          {!draft.question_en && draft.question_hi && (
                            <button
                              type="button"
                              disabled={translatingLang !== null}
                              onClick={() => handleTranslate('en')}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-blue-200 bg-blue-50 text-blue-700 font-semibold cursor-pointer"
                            >
                              {translatingLang === 'en' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Languages className="w-3 h-3" />}
                              <span>AI Translate EN</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Linked Question Diagrams Preview (Always visible in Edit tab) */}
                      {(studentPreviewVisuals.main || studentPreviewVisuals.supporting.length > 0) && (
                        <div className="p-2.5 rounded-lg border border-indigo-200 bg-indigo-50/50 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-bold text-indigo-950">
                              Linked Question Diagram(s)
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                startQuickRecropForRole(
                                  'MAIN_DIAGRAM',
                                  activeCropPage?.page_number || activeQuestion.page_number,
                                  studentPreviewVisuals.main?.id || null,
                                  true
                                )
                              }
                              className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-700 hover:underline cursor-pointer"
                            >
                              <Maximize2 className="w-3 h-3" />
                              <span>Edit Crop (Full Page)</span>
                            </button>
                          </div>
                          {studentPreviewVisuals.main && (
                            <div className="flex items-center justify-center bg-white border border-indigo-100 rounded p-1.5">
                              <img
                                src={api.getVisualPdfMediaUrl('asset', studentPreviewVisuals.main.visual_asset_id)}
                                alt="Main Question Diagram"
                                onClick={() =>
                                  setZoomImageUrl(
                                    api.getVisualPdfMediaUrl('asset', studentPreviewVisuals.main!.visual_asset_id)
                                  )
                                }
                                className="max-h-36 object-contain cursor-pointer"
                              />
                            </div>
                          )}
                          {studentPreviewVisuals.supporting.length > 0 && (
                            <div className="grid grid-cols-2 gap-1.5">
                              {studentPreviewVisuals.supporting.map((sup) => (
                                <div
                                  key={sup.id}
                                  className="flex items-center justify-center bg-white border border-indigo-100 rounded p-1"
                                >
                                  <img
                                    src={api.getVisualPdfMediaUrl('asset', sup.visual_asset_id)}
                                    alt="Supporting Diagram"
                                    onClick={() =>
                                      setZoomImageUrl(api.getVisualPdfMediaUrl('asset', sup.visual_asset_id))
                                    }
                                    className="max-h-24 object-contain cursor-pointer"
                                  />
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-start">
                        <div className="sm:col-span-3">
                          <label className="block text-xs font-bold text-slate-700 mb-1">Q. No</label>
                          <input
                            type="text"
                            value={draft.question_number_raw || ''}
                            onChange={(e) => setDraft((p: any) => ({ ...p, question_number_raw: e.target.value }))}
                            placeholder="e.g. Q.3"
                            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg font-mono font-bold focus:outline-none focus:border-blue-500"
                          />
                        </div>
                        <div className="sm:col-span-9">
                          <label className="block text-xs font-bold text-slate-700 mb-1">Question (English)</label>
                          <textarea
                            rows={3}
                            value={draft.question_en}
                            onChange={(e) => setDraft((p: any) => ({ ...p, question_en: e.target.value }))}
                            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Question (Hindi)</label>
                        <textarea
                          rows={2}
                          value={draft.question_hi}
                          onChange={(e) => setDraft((p: any) => ({ ...p, question_hi: e.target.value }))}
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                        />
                      </div>

                      {/* Options A-D */}
                      <div className="space-y-2">
                        <div className="text-xs font-bold text-slate-700">Options A–D (Text &amp; Linked Option Images)</div>
                        {OPTION_KEYS.map((k) => {
                          const optVisual = studentPreviewVisuals.options[k];
                          return (
                            <div key={k} className="p-2 rounded-lg border border-slate-200 bg-slate-50/50 space-y-1.5">
                              <div className="flex items-center justify-between">
                                <span className="text-xs font-bold text-slate-800">Option {k}</span>
                                {optVisual && (
                                  <img
                                    src={api.getVisualPdfMediaUrl('asset', optVisual.visual_asset_id)}
                                    alt={`Opt ${k}`}
                                    onClick={() => setZoomImageUrl(api.getVisualPdfMediaUrl('asset', optVisual.visual_asset_id))}
                                    className="h-8 w-auto object-contain rounded border border-slate-200 bg-white px-1 cursor-pointer"
                                  />
                                )}
                              </div>
                              <input
                                type="text"
                                value={draft.options[k]?.text_en || ''}
                                onChange={(e) =>
                                  setDraft((p: any) => ({
                                    ...p,
                                    options: { ...p.options, [k]: { ...p.options[k], text_en: e.target.value } },
                                  }))
                                }
                                placeholder={`Option ${k} EN (optional if image-only)`}
                                className="w-full px-2 py-1 text-xs border border-slate-200 rounded bg-white"
                              />
                              <input
                                type="text"
                                value={draft.options[k]?.text_hi || ''}
                                onChange={(e) =>
                                  setDraft((p: any) => ({
                                    ...p,
                                    options: { ...p.options, [k]: { ...p.options[k], text_hi: e.target.value } },
                                  }))
                                }
                                placeholder={`Option ${k} HI (optional)`}
                                className="w-full px-2 py-1 text-xs border border-slate-200 rounded bg-white"
                              />
                            </div>
                          );
                        })}
                      </div>

                      {/* Official Verified Answer Selector */}
                      <div className="p-2.5 rounded-lg border border-blue-200 bg-blue-50/60 space-y-1.5">
                        <div className="text-xs font-bold text-blue-950">
                          Official Verified Correct Answer <span className="text-rose-600">*</span>
                        </div>
                        <div className="grid grid-cols-4 gap-2">
                          {OPTION_KEYS.map((k) => (
                            <button
                              key={k}
                              type="button"
                              onClick={() => setDraft((p: any) => ({ ...p, correct_option: k }))}
                              className={`py-1.5 rounded font-mono font-bold text-xs cursor-pointer border ${
                                draft.correct_option === k
                                  ? 'bg-blue-600 text-white border-blue-600'
                                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                              }`}
                            >
                              {k}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1">Subject</label>
                          <input
                            type="text"
                            value={draft.subject_name}
                            onChange={(e) => setDraft((p: any) => ({ ...p, subject_name: e.target.value }))}
                            className="w-full px-2 py-1 text-xs border border-slate-200 rounded"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1">Difficulty</label>
                          <select
                            value={draft.difficulty}
                            onChange={(e) => setDraft((p: any) => ({ ...p, difficulty: e.target.value }))}
                            className="w-full px-2 py-1 text-xs border border-slate-200 rounded bg-white"
                          >
                            <option value="easy">Easy</option>
                            <option value="medium">Medium</option>
                            <option value="hard">Hard</option>
                          </select>
                        </div>
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">Explanation / Notes</label>
                        <textarea
                          rows={2}
                          value={draft.explanation_en}
                          onChange={(e) => setDraft((p: any) => ({ ...p, explanation_en: e.target.value }))}
                          className="w-full px-2 py-1 text-xs border border-slate-200 rounded"
                        />
                      </div>
                    </div>
                  )}

                  {/* Footer Action Bar */}
                  <div className="p-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={savingQuestion}
                        onClick={() => handleSaveQuestion()}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold text-slate-800 cursor-pointer"
                      >
                        {savingQuestion ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                        <span>Save</span>
                      </button>

                      <button
                        type="button"
                        disabled={savingQuestion}
                        onClick={() => handleSaveQuestion('NEEDS_REVIEW')}
                        className="px-2.5 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-xs font-semibold text-amber-900 cursor-pointer"
                      >
                        Needs Review
                      </button>

                      <button
                        type="button"
                        onClick={handleRejectQuestion}
                        className="px-2.5 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-xs font-semibold text-rose-700 cursor-pointer"
                      >
                        Reject
                      </button>

                      {confirmDeleteQId === activeQuestion.id ? (
                        <div className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-rose-300 bg-rose-50">
                          <button
                            type="button"
                            disabled={deletingQId === activeQuestion.id}
                            onClick={() => handleDeleteQuestion(activeQuestion.id)}
                            className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer"
                          >
                            {deletingQId === activeQuestion.id ? 'Deleting...' : 'Confirm Delete'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteQId(null)}
                            className="px-1.5 py-0.5 rounded text-slate-600 hover:bg-white text-[11px] font-semibold cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteQId(activeQuestion.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-xs font-semibold text-rose-700 cursor-pointer"
                          title="Delete this merged or junk question permanently from PDF queue"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Delete Q</span>
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={approvingId === activeQuestion.id || !['A', 'B', 'C', 'D'].includes(String(draft.correct_option || '').toUpperCase())}
                      onClick={handleApproveQuestion}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                    >
                      {approvingId === activeQuestion.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      )}
                      <span>Approve to Question Bank</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : loadingQuestions ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
              Loading page intelligence workspace...
            </div>
          ) : activeRecoveryPage ? (
            <div className="space-y-4">
              {/* Diagnostic Failure Explanation Card */}
              {(() => {
                const isFailed =
                  String(activeRecoveryPage.extraction_status || '').toUpperCase() === 'FAILED' ||
                  String(activeRecoveryPage.render_status || '').toUpperCase() === 'FAILED';
                const explained = explainExtractionFailureReason(activeRecoveryPage.last_error);
                return (
                  <div
                    className={`rounded-xl border px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
                      isFailed ? 'border-rose-200 bg-rose-50' : 'border-amber-200 bg-amber-50'
                    }`}
                  >
                    <div className="space-y-1 min-w-0">
                      <div className={`text-xs font-bold flex items-center gap-2 ${isFailed ? 'text-rose-900' : 'text-amber-950'}`}>
                        <AlertTriangle className={`w-4 h-4 shrink-0 ${isFailed ? 'text-rose-600' : 'text-amber-600'}`} />
                        <span>
                          Page {activeRecoveryPage.page_number}:{' '}
                          {isFailed ? explained.title : 'Manual Question Entry & Drag-Box AI Region Extraction'}
                        </span>
                      </div>
                      <p className={`text-xs leading-relaxed ${isFailed ? 'text-rose-800' : 'text-amber-900'}`}>
                        {isFailed
                          ? explained.reason
                          : 'Use this recovery studio if AI missed any question or diagram on this page. Drag a box directly on the page image to extract a specific region with AI, or type/paste the question manually on the right.'}
                      </p>
                      {activeRecoveryPage.last_error && (
                        <div className="text-[11px] font-mono text-rose-700 break-all">
                          Raw Error: {activeRecoveryPage.last_error}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={reprocessingMode !== null}
                        onClick={() => handleReprocessPage(activeRecoveryPage.id, activeRecoveryPage.page_number, false)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 cursor-pointer disabled:opacity-50"
                      >
                        {reprocessingMode === 'normal' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                        <span>Retry Page (300 DPI)</span>
                      </button>
                      <button
                        type="button"
                        disabled={reprocessingMode !== null}
                        onClick={() => handleReprocessPage(activeRecoveryPage.id, activeRecoveryPage.page_number, true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white text-xs font-bold cursor-pointer"
                      >
                        {reprocessingMode === 'hd' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                        <span>HD 360-DPI Scan</span>
                      </button>
                    </div>
                  </div>
                );
              })()}

              {/* 2-Column Recovery Workspace */}
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
                {/* LEFT: Interactive Page PNG for Drag-Box AI Region Extraction or Manual Diagram Selection */}
                <div className="xl:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                  <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/70 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-900">
                          Page {activeRecoveryPage.page_number} Recovery Canvas
                        </span>
                        <select
                          value={activeRecoveryPage.page_number}
                          onChange={(e) => {
                            const pNum = Number(e.target.value);
                            setActivePageNumber(pNum);
                            setCropPageNumber(pNum);
                            setDragBox(null);
                          }}
                          className="text-xs border border-slate-200 rounded px-2 py-0.5 bg-white font-mono"
                        >
                          {pages.map((p) => (
                            <option key={p.id} value={p.page_number}>
                              Page {p.page_number} {String(p.extraction_status || '').toUpperCase() === 'FAILED' ? '(FAILED)' : `(${p.extracted_count ?? 0} Q)`}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-lg p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => {
                              setRegionDragAction('ai_region');
                              setDragBox(null);
                            }}
                            className={`px-2 py-1 rounded font-bold cursor-pointer ${
                              regionDragAction === 'ai_region' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                            }`}
                          >
                            Drag Box → AI Extract
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRegionDragAction('manual_diagram');
                              setDragBox(null);
                            }}
                            className={`px-2 py-1 rounded font-bold cursor-pointer ${
                              regionDragAction === 'manual_diagram' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                            }`}
                          >
                            Drag Box → Diagram
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => setFullPageCropOpen(true)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-[11px] font-bold text-indigo-800 cursor-pointer"
                        >
                          <Maximize2 className="w-3 h-3" />
                          <span>Full Page</span>
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs pt-1">
                      <span className="text-[11px] font-bold text-slate-700">Already on Page {activeRecoveryPage.page_number}:</span>
                      {recoveryPageQuestions.length === 0 ? (
                        <span className="text-[11px] text-slate-500 italic">None yet</span>
                      ) : (
                        recoveryPageQuestions.map((pq) => (
                          <button
                            key={pq.id}
                            type="button"
                            onClick={() => {
                              setSelectedQuestionId(pq.id);
                              setManualExtractOpen(false);
                            }}
                            className="px-2 py-0.5 rounded bg-white border border-slate-200 hover:border-blue-400 text-[11px] font-mono font-bold text-slate-800 cursor-pointer"
                            title="Jump back to edit this question"
                          >
                            {pq.question_number_raw || 'Q'}
                          </button>
                        ))
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-1">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                          Insert Position (Page Sequence)
                        </label>
                        <select
                          value={insertAfterQuestionId}
                          onChange={(e) => setInsertAfterQuestionId(e.target.value)}
                          className="w-full px-2 py-1 text-xs border border-slate-200 rounded bg-white"
                        >
                          <option value="END">End of Page {activeRecoveryPage.page_number} (Default)</option>
                          <option value="START">Start of Page {activeRecoveryPage.page_number}</option>
                          {recoveryPageQuestions.map((pq) => (
                            <option key={pq.id} value={pq.id}>
                              Right after {pq.question_number_raw || 'Q'}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                          Replace Merged Question? (Optional)
                        </label>
                        <select
                          value={replaceTargetQuestionId}
                          onChange={(e) => setReplaceTargetQuestionId(e.target.value)}
                          className="w-full px-2 py-1 text-xs border border-slate-200 rounded bg-white"
                        >
                          <option value="">Add as New Question (Keep existing)</option>
                          {recoveryPageQuestions.map((pq) => (
                            <option key={pq.id} value={pq.id}>
                              Replace {pq.question_number_raw || 'Q'} (merged block)
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-slate-600">
                        {regionDragAction === 'ai_region'
                          ? 'Drag a box (or click Start then End corner) around 1 missed question, then choose Free OCR or AI Extract.'
                          : 'Drag a box around any diagram or question stem, then attach it to the manual form on the right.'}
                      </span>
                      {(normalizedDragBbox || anchorPoint) && (
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={clearSelectionBox}
                            className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer"
                          >
                            Clear Box
                          </button>
                          {normalizedDragBbox && (
                            <>
                              <button
                                type="button"
                                disabled={regionExtracting}
                                onClick={() => handleExtractRegionBox('offline_ocr')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white font-bold cursor-pointer"
                                title="Extract question from box using 100% Free Offline OCR"
                              >
                                {regionExtracting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Cpu className="w-3 h-3" />}
                                <span>Extract Box (Free OCR)</span>
                              </button>
                              {geminiConfigured && (
                                <button
                                  type="button"
                                  disabled={regionExtracting}
                                  onClick={() => handleExtractRegionBox('ai')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white font-bold cursor-pointer"
                                  title="Extract question from box using Gemini Vision AI"
                                >
                                  {regionExtracting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                                  <span>Extract Box (AI)</span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={ocrFillingRegion}
                                onClick={handleFreeOcrFillManualForm}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 text-white font-bold cursor-pointer"
                                title="Run Free OCR on box and prefill the manual form on the right"
                              >
                                {ocrFillingRegion ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileSearch className="w-3 h-3" />}
                                <span>Crop → Fill Form</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleAttachBoxToManualForm('diagram')}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 font-bold cursor-pointer"
                              >
                                <ImageIcon className="w-3 h-3" />
                                <span>→ Diagram</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleAttachBoxToManualForm('question_crop')}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 font-bold cursor-pointer"
                              >
                                <Crop className="w-3 h-3" />
                                <span>→ Q Image</span>
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="p-3 bg-slate-100 max-h-[820px] overflow-auto">
                    {String(activeRecoveryPage.render_status || '').toLowerCase() !== 'failed' ? (
                      <div
                        ref={pageContainerRef}
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                        onPointerCancel={handlePointerCancelOrLost}
                        onLostPointerCapture={handlePointerCancelOrLost}
                        className="relative w-full select-none touch-none bg-white border border-slate-300 cursor-crosshair"
                      >
                        <img
                          src={api.getVisualPdfMediaUrl('page', activeRecoveryPage.id)}
                          alt={`PDF Page ${activeRecoveryPage.page_number}`}
                          draggable={false}
                          className="w-full h-auto block"
                        />
                        {!fullPageCropOpen && renderCropOverlay(false)}
                      </div>
                    ) : (
                      <div className="p-8 text-center text-xs text-rose-700">
                        Page image could not be rendered ({activeRecoveryPage.last_error || 'render failed'}). You can still add questions manually on the right.
                      </div>
                    )}
                  </div>
                </div>

                {/* RIGHT: Manual Question Entry Form */}
                <form
                  onSubmit={handleSaveManualQuestion}
                  className="xl:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden"
                >
                  <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Manual Question Entry (Page {activeRecoveryPage.page_number})
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Works anytime — even offline or when AI quota fails. Saves directly into this document&apos;s question queue.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {manualForm.main_diagram_bbox && (
                        <button
                          type="button"
                          onClick={() => setManualForm((p) => ({ ...p, main_diagram_bbox: null }))}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-[11px] font-semibold text-indigo-800 cursor-pointer"
                          title="Click to clear attached diagram crop"
                        >
                          <span>Diagram Attached</span>
                          <X className="w-3 h-3" />
                        </button>
                      )}
                      {manualForm.question_text_bbox && (
                        <button
                          type="button"
                          onClick={() => setManualForm((p) => ({ ...p, question_text_bbox: null }))}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-800 cursor-pointer"
                          title="Click to clear attached question stem image crop"
                        >
                          <span>Q-Stem Image Attached</span>
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="p-4 space-y-3 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Q. No</label>
                        <input
                          type="text"
                          value={manualForm.question_number_raw}
                          onChange={(e) => setManualForm((p) => ({ ...p, question_number_raw: e.target.value }))}
                          placeholder="e.g. Q.14"
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Correct Option</label>
                        <select
                          value={manualForm.correct_option}
                          onChange={(e) => setManualForm((p) => ({ ...p, correct_option: e.target.value as any }))}
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white font-bold"
                        >
                          <option value="">Pending</option>
                          <option value="A">Option A</option>
                          <option value="B">Option B</option>
                          <option value="C">Option C</option>
                          <option value="D">Option D</option>
                        </select>
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Subject</label>
                        <input
                          type="text"
                          value={manualForm.subject_name}
                          onChange={(e) => setManualForm((p) => ({ ...p, subject_name: e.target.value }))}
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Difficulty</label>
                        <select
                          value={manualForm.difficulty}
                          onChange={(e) => setManualForm((p) => ({ ...p, difficulty: e.target.value as any }))}
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
                        >
                          <option value="easy">Easy</option>
                          <option value="medium">Medium</option>
                          <option value="hard">Hard</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Question Text (English)</label>
                        <textarea
                          rows={3}
                          value={manualForm.question_en}
                          onChange={(e) => setManualForm((p) => ({ ...p, question_en: e.target.value }))}
                          placeholder="Type or paste question stem in English..."
                          className="w-full px-2.5 py-2 border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Question Text (Hindi / हिन्दी)</label>
                        <textarea
                          rows={3}
                          value={manualForm.question_hi}
                          onChange={(e) => setManualForm((p) => ({ ...p, question_hi: e.target.value }))}
                          placeholder="प्रश्न हिंदी में लिखें (वैकल्पिक)..."
                          className="w-full px-2.5 py-2 border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                        />
                      </div>
                    </div>

                    <div className="space-y-2 pt-1">
                      <div className="font-bold text-slate-700">Options (A – D)</div>
                      {(['A', 'B', 'C', 'D'] as const).map((k) => {
                        const enKey = `option_${k.toLowerCase()}_en` as keyof typeof manualForm;
                        const hiKey = `option_${k.toLowerCase()}_hi` as keyof typeof manualForm;
                        return (
                          <div key={k} className="grid grid-cols-12 gap-2 items-center">
                            <span className="col-span-1 font-mono font-bold text-center py-1.5 rounded bg-slate-100 border border-slate-200 text-slate-800">
                              {k}
                            </span>
                            <input
                              type="text"
                              value={String(manualForm[enKey] || '')}
                              onChange={(e) => setManualForm((p) => ({ ...p, [enKey]: e.target.value }))}
                              placeholder={`Option ${k} (English)`}
                              className="col-span-6 px-2.5 py-1.5 border border-slate-200 rounded-lg"
                            />
                            <input
                              type="text"
                              value={String(manualForm[hiKey] || '')}
                              onChange={(e) => setManualForm((p) => ({ ...p, [hiKey]: e.target.value }))}
                              placeholder={`विकल्प ${k} (Hindi)`}
                              className="col-span-5 px-2.5 py-1.5 border border-slate-200 rounded-lg"
                            />
                          </div>
                        );
                      })}
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Explanation / Solution (Optional)</label>
                      <textarea
                        rows={2}
                        value={manualForm.explanation_en}
                        onChange={(e) => setManualForm((p) => ({ ...p, explanation_en: e.target.value }))}
                        placeholder="Short solution notes..."
                        className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg"
                      />
                    </div>

                    <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                      <span className="text-[11px] text-slate-500">
                        {manualForm.main_diagram_bbox || manualForm.question_text_bbox
                          ? 'Cropped visual attachment ready for saving.'
                          : 'Tip: Draw a box on the left & click "Crop → Fill Form", "→ Diagram", or "→ Q Image".'}
                      </span>
                      <button
                        type="submit"
                        disabled={manualSaving}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white text-xs font-bold cursor-pointer"
                      >
                        {manualSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                        <span>{manualSaving ? 'Saving Question...' : 'Save Manual Question to Page'}</span>
                      </button>
                    </div>
                  </div>
                </form>
              </div>
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
              Select a page or click Manual / Region Extract above to recover missed questions.
            </div>
          )}
        </div>
      )}

      {/* Direct Publish CBT Exam Modal */}
      {publishDocTarget && (
        <div
          onClick={() => !publishingExam && setPublishDocTarget(null)}
          className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleConfirmPublishExam}
            className="bg-white rounded-xl max-w-xl w-full max-h-[92vh] flex flex-col overflow-hidden border border-slate-200 shadow-xl"
          >
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div className="flex items-center gap-2">
                <Rocket className="w-4 h-4 text-emerald-600" />
                <span className="text-sm font-bold text-slate-900">
                  {publishDocTarget.published_exam_id ? 'Update & Publish PDF Exam' : 'Publish Live CBT Exam Directly'}
                </span>
              </div>
              <button
                type="button"
                disabled={publishingExam}
                onClick={() => setPublishDocTarget(null)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-blue-950 space-y-1">
                <div className="font-bold truncate">{publishDocTarget.original_filename}</div>
                <div className="font-mono tabular-nums text-[11px] text-blue-800">
                  Extracted: {publishDocTarget.extracted_questions_count} · Already Approved:{' '}
                  {publishDocTarget.approved_count || 0} · Needs Review: {publishDocTarget.needs_review_count}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-bold text-slate-700 mb-1">Exam Title</label>
                  <input
                    type="text"
                    required
                    value={publishForm.name}
                    onChange={(e) => setPublishForm((p) => ({ ...p, name: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm font-medium focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Category</label>
                  <input
                    type="text"
                    value={publishForm.exam_category}
                    onChange={(e) => setPublishForm((p) => ({ ...p, exam_category: e.target.value }))}
                    placeholder="e.g. SSC CGL, UPSC, RRB"
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Publish Status</label>
                  <select
                    value={publishForm.status}
                    onChange={(e) =>
                      setPublishForm((p) => ({ ...p, status: e.target.value as 'live' | 'scheduled' | 'draft' }))
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white font-semibold"
                  >
                    <option value="live">Live Now (Visible to Students)</option>
                    <option value="scheduled">Scheduled (Start/End Window)</option>
                    <option value="draft">Draft (Admin Only)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Duration (Minutes)</label>
                  <input
                    type="number"
                    min={5}
                    max={300}
                    value={publishForm.duration_minutes}
                    onChange={(e) => setPublishForm((p) => ({ ...p, duration_minutes: Number(e.target.value) || 60 }))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Language Mode</label>
                  <select
                    value={publishForm.language_mode}
                    onChange={(e) =>
                      setPublishForm((p) => ({ ...p, language_mode: e.target.value as 'bilingual' | 'en' | 'hi' }))
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="bilingual">Bilingual (English + Hindi)</option>
                    <option value="en">English Only</option>
                    <option value="hi">Hindi Only</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Positive Marks / Q</label>
                  <input
                    type="number"
                    step="0.25"
                    min={0.25}
                    value={publishForm.positive_marks}
                    onChange={(e) => setPublishForm((p) => ({ ...p, positive_marks: Number(e.target.value) || 2 }))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Negative Marks / Wrong</label>
                  <input
                    type="number"
                    step="0.25"
                    min={0}
                    value={publishForm.negative_marks}
                    onChange={(e) => setPublishForm((p) => ({ ...p, negative_marks: Math.max(0, Number(e.target.value) || 0) }))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
                  />
                </div>

                {publishForm.status === 'scheduled' && (
                  <>
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Start Date &amp; Time</label>
                      <input
                        type="datetime-local"
                        value={publishForm.start_datetime}
                        onChange={(e) => setPublishForm((p) => ({ ...p, start_datetime: e.target.value }))}
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">End Date &amp; Time</label>
                      <input
                        type="datetime-local"
                        value={publishForm.end_datetime}
                        onChange={(e) => setPublishForm((p) => ({ ...p, end_datetime: e.target.value }))}
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                      />
                    </div>
                  </>
                )}
              </div>

              <div className="space-y-2 pt-1 border-t border-slate-100">
                <label className="flex items-center gap-2 cursor-pointer text-slate-800 font-semibold">
                  <input
                    type="checkbox"
                    checked={publishForm.include_ready_unapproved}
                    onChange={(e) => setPublishForm((p) => ({ ...p, include_ready_unapproved: e.target.checked }))}
                    className="rounded border-slate-300 text-emerald-600"
                  />
                  <span>Auto-approve all extracted questions with Verified Answer (A–D) before publishing</span>
                </label>

                <div className="grid grid-cols-2 gap-2 pt-1 text-slate-700">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={publishForm.results_published}
                      onChange={(e) => setPublishForm((p) => ({ ...p, results_published: e.target.checked }))}
                    />
                    <span>Show Results Immediately</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={publishForm.calculator_enabled}
                      onChange={(e) => setPublishForm((p) => ({ ...p, calculator_enabled: e.target.checked }))}
                    />
                    <span>Enable CBT Calculator</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={publishForm.allow_reattempt}
                      onChange={(e) => setPublishForm((p) => ({ ...p, allow_reattempt: e.target.checked }))}
                    />
                    <span>Allow Re-attempts</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={publishForm.admit_card_enabled}
                      onChange={(e) => setPublishForm((p) => ({ ...p, admit_card_enabled: e.target.checked }))}
                    />
                    <span>Enable Admit Card</span>
                  </label>
                </div>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={publishingExam}
                onClick={() => setPublishDocTarget(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={publishingExam}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white text-xs font-bold cursor-pointer"
              >
                {publishingExam ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Rocket className="w-3.5 h-3.5" />}
                <span>{publishingExam ? 'Publishing Exam...' : 'Publish CBT Exam Now'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Single PDF Document Confirmation Modal */}
      {deleteDocTarget && (
        <div
          onClick={() => !deletingDoc && setDeleteDocTarget(null)}
          className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl max-w-md w-full overflow-hidden border border-slate-200 shadow-xl"
          >
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-rose-50/70">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600" />
                <span className="text-sm font-bold text-slate-900">Delete PDF Document</span>
              </div>
              <button
                type="button"
                disabled={deletingDoc}
                onClick={() => setDeleteDocTarget(null)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-2 text-xs text-slate-700">
              <p className="text-sm font-semibold text-slate-900 break-words">
                Delete &ldquo;{deleteDocTarget.original_filename}&rdquo;?
              </p>
              <p className="text-slate-600">
                This permanently removes the uploaded PDF, rendered page images, cropped diagrams, and unapproved staging questions. Already approved Question Bank entries are kept safely.
              </p>
            </div>
            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingDoc}
                onClick={() => setDeleteDocTarget(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingDoc}
                onClick={confirmDeleteSelectedDoc}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:bg-rose-300 text-white text-xs font-bold cursor-pointer"
              >
                {deletingDoc ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>{deletingDoc ? 'Deleting...' : 'Delete PDF'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Clear Failed / Cancelled PDFs Confirmation Modal */}
      {confirmDeleteFailedModal && (
        <div
          onClick={() => !deletingDoc && setConfirmDeleteFailedModal(false)}
          className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl max-w-md w-full overflow-hidden border border-slate-200 shadow-xl"
          >
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-rose-50/70">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600" />
                <span className="text-sm font-bold text-slate-900">Clear All Failed PDFs</span>
              </div>
              <button
                type="button"
                disabled={deletingDoc}
                onClick={() => setConfirmDeleteFailedModal(false)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-2 text-xs text-slate-700">
              <p className="text-sm font-semibold text-slate-900">
                Delete all failed and cancelled PDF uploads?
              </p>
              <p className="text-slate-600">
                Completed, processing, and approved Question Bank entries will remain untouched.
              </p>
            </div>
            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingDoc}
                onClick={() => setConfirmDeleteFailedModal(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingDoc}
                onClick={confirmDeleteAllFailedDocs}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:bg-rose-300 text-white text-xs font-bold cursor-pointer"
              >
                {deletingDoc ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>{deletingDoc ? 'Clearing...' : 'Delete All Failed'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-Page Zoomable Manual Crop Studio Modal */}
      {fullPageCropOpen && (() => {
        const modalPage = isRecoveryWorkspaceActive ? activeRecoveryPage || activeCropPage : activeCropPage || activeRecoveryPage;
        if (!modalPage) return null;
        const pageIdx = pages.findIndex((p) => p.id === modalPage.id);
        const zoomSteps: Array<'fit' | 100 | 140 | 180 | 225> = ['fit', 100, 140, 180, 225];
        const currentZoomIdx = zoomSteps.indexOf(fullPageZoom);
        return (
          <div className="fixed inset-0 z-50 bg-slate-950/92 flex flex-col">
            {/* Top Sticky Control Toolbar */}
            <div className="bg-slate-900 border-b border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-white shrink-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex items-center gap-1.5 text-sm font-bold text-white whitespace-nowrap">
                  <Crop className="w-4 h-4 text-blue-400" />
                  <span>Full-Page Crop Studio</span>
                </div>
                {activeQuestion && !isRecoveryWorkspaceActive && (
                  <span className="text-xs font-mono tabular-nums text-slate-300">
                    {activeQuestion.question_number_raw || 'Selected Question'}
                  </span>
                )}
                <div className="flex items-center gap-1 bg-slate-800 border border-slate-700 rounded-lg p-0.5">
                  <button
                    type="button"
                    disabled={pageIdx <= 0}
                    onClick={() => {
                      const prevPage = pages[pageIdx - 1];
                      if (!prevPage) return;
                      setCropPageNumber(prevPage.page_number);
                      if (isRecoveryWorkspaceActive) setActivePageNumber(prevPage.page_number);
                      setDragBox(null);
                    }}
                    className="p-1 rounded hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                    title="Previous PDF page"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <select
                    value={modalPage.page_number}
                    onChange={(e) => {
                      const pNum = Number(e.target.value);
                      setCropPageNumber(pNum);
                      if (isRecoveryWorkspaceActive) setActivePageNumber(pNum);
                      setDragBox(null);
                    }}
                    className="bg-transparent text-xs font-mono tabular-nums px-1.5 py-0.5 text-slate-100 focus:outline-none"
                  >
                    {pages.map((p) => (
                      <option key={p.id} value={p.page_number} className="bg-slate-900 text-white">
                        Page {p.page_number}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={pageIdx < 0 || pageIdx >= pages.length - 1}
                    onClick={() => {
                      const nextPage = pages[pageIdx + 1];
                      if (!nextPage) return;
                      setCropPageNumber(nextPage.page_number);
                      if (isRecoveryWorkspaceActive) setActivePageNumber(nextPage.page_number);
                      setDragBox(null);
                    }}
                    className="p-1 rounded hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                    title="Next PDF page"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Zoom Presets */}
                <div className="flex items-center gap-1 bg-slate-800 border border-slate-700 rounded-lg p-0.5 text-xs">
                  <button
                    type="button"
                    disabled={currentZoomIdx <= 0}
                    onClick={() => {
                      if (currentZoomIdx > 0) setFullPageZoom(zoomSteps[currentZoomIdx - 1]);
                    }}
                    className="p-1 rounded hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                    title="Zoom out"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  {zoomSteps.map((z) => (
                    <button
                      key={String(z)}
                      type="button"
                      onClick={() => setFullPageZoom(z)}
                      className={`px-2 py-1 rounded font-mono tabular-nums cursor-pointer whitespace-nowrap ${
                        fullPageZoom === z
                          ? 'bg-blue-600 text-white font-bold'
                          : 'text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      {z === 'fit' ? 'Fit' : `${z}%`}
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={currentZoomIdx >= zoomSteps.length - 1}
                    onClick={() => {
                      if (currentZoomIdx < zoomSteps.length - 1) setFullPageZoom(zoomSteps[currentZoomIdx + 1]);
                    }}
                    className="p-1 rounded hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                    title="Zoom in"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Crop Role & Action Controls */}
              <div className="flex flex-wrap items-center gap-2.5">
                {!isRecoveryWorkspaceActive && activeQuestion ? (
                  <>
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs text-slate-300">Assign to:</span>
                      <select
                        value={recropRole}
                        onChange={(e) => {
                          setRecropRole(e.target.value);
                          setRecropTargetAssocId(null);
                        }}
                        className="text-xs border border-slate-700 rounded-lg px-2.5 py-1.5 bg-slate-800 font-semibold text-white"
                      >
                        {ROLE_OPTIONS.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-200 cursor-pointer whitespace-nowrap">
                      <input
                        type="checkbox"
                        checked={replaceExistingCrop}
                        onChange={(e) => setReplaceExistingCrop(e.target.checked)}
                      />
                      <span>Replace existing</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-200 cursor-pointer whitespace-nowrap">
                      <input
                        type="checkbox"
                        checked={cleanCropMarks}
                        onChange={(e) => setCleanCropMarks(e.target.checked)}
                      />
                      <span>Strip edge ticks</span>
                    </label>

                    {normalizedDragBbox ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={clearSelectionBox}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer whitespace-nowrap"
                        >
                          Clear
                        </button>
                        <button
                          type="button"
                          disabled={savingCrop}
                          onClick={() => handleSaveManualCrop(false)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                          title="Save this crop and keep Full-Page Crop Studio open for cropping more diagrams/options"
                        >
                          {savingCrop ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                          <span>Save Crop</span>
                        </button>
                        <button
                          type="button"
                          disabled={savingCrop}
                          onClick={() => handleSaveManualCrop(true)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-400 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                        >
                          <span>Save &amp; Close</span>
                        </button>
                      </div>
                    ) : (
                      <span className="text-xs text-blue-300">
                        {anchorPoint
                          ? 'Start point set — click opposite corner to finish crop box'
                          : 'Drag a box — ya Start aur End corner par click karein'}
                      </span>
                    )}
                  </>
                ) : (
                  <div className="flex items-center gap-2">
                    {(normalizedDragBbox || anchorPoint) && (
                      <button
                        type="button"
                        onClick={clearSelectionBox}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer"
                      >
                        Clear Box
                      </button>
                    )}
                    {normalizedDragBbox && (
                      <>
                        <button
                          type="button"
                          disabled={regionExtracting}
                          onClick={async () => {
                            await handleExtractRegionBox('offline_ocr');
                            setFullPageCropOpen(false);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                        >
                          {regionExtracting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cpu className="w-3.5 h-3.5" />}
                          <span>Free OCR Extract</span>
                        </button>
                        {geminiConfigured && (
                          <button
                            type="button"
                            disabled={regionExtracting}
                            onClick={async () => {
                              await handleExtractRegionBox('ai');
                              setFullPageCropOpen(false);
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
                          >
                            {regionExtracting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                            <span>AI Extract</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={ocrFillingRegion}
                          onClick={async () => {
                            await handleFreeOcrFillManualForm();
                            setFullPageCropOpen(false);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer"
                        >
                          {ocrFillingRegion ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSearch className="w-3.5 h-3.5" />}
                          <span>OCR → Fill Form</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            handleAttachBoxToManualForm('diagram');
                            setFullPageCropOpen(false);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Use Diagram</span>
                        </button>
                      </>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setFullPageCropOpen(false);
                    setDragBox(null);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer whitespace-nowrap"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Close</span>
                </button>
              </div>
            </div>

            {/* Full-Page Scrollable Canvas */}
            <div className="flex-1 overflow-auto bg-slate-950 p-4 sm:p-6 flex justify-center items-start">
              <div
                ref={fullPageContainerRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerCancelOrLost}
                onLostPointerCapture={handlePointerCancelOrLost}
                style={{
                  width: fullPageZoom === 'fit' ? 'min(100%, 1180px)' : `${fullPageZoom}%`,
                  minWidth: fullPageZoom === 'fit' ? undefined : '720px',
                }}
                className="relative select-none touch-none bg-white shadow-2xl border border-slate-700 cursor-crosshair shrink-0"
              >
                <img
                  src={api.getVisualPdfMediaUrl('page', modalPage.id)}
                  alt={`PDF Page ${modalPage.page_number} Full View`}
                  draggable={false}
                  className="w-full h-auto block"
                />

                {/* Question Block Box Overlay */}
                {activeQuestion &&
                  !isRecoveryWorkspaceActive &&
                  activeQuestion.page_number === modalPage.page_number &&
                  activeQuestion.source_block_bbox && (
                    <div
                      className="absolute pointer-events-none border-2 border-dashed border-slate-500/80 bg-slate-500/5"
                      style={{
                        top: `${activeQuestion.source_block_bbox[0] / 10}%`,
                        left: `${activeQuestion.source_block_bbox[1] / 10}%`,
                        height: `${(activeQuestion.source_block_bbox[2] - activeQuestion.source_block_bbox[0]) / 10}%`,
                        width: `${(activeQuestion.source_block_bbox[3] - activeQuestion.source_block_bbox[1]) / 10}%`,
                      }}
                    />
                  )}

                {/* Existing Crop Boxes on This Page */}
                {activeQuestion &&
                  !isRecoveryWorkspaceActive &&
                  (activeQuestion.visual_associations || [])
                    .filter(
                      (a) =>
                        a.bbox &&
                        a.bbox.length === 4 &&
                        a.role !== 'FULL_BLOCK_REFERENCE' &&
                        a.role !== 'SOURCE_BLOCK_SNAPSHOT' &&
                        a.role !== 'ANSWER_EVIDENCE_SNAPSHOT' &&
                        (a.asset_page_number || activeQuestion.page_number) === modalPage.page_number
                    )
                    .map((a) => {
                      const [ymin, xmin, ymax, xmax] = a.bbox!;
                      const palette = ROLE_COLORS[a.role] || {
                        border: '#2563EB',
                        labelBg: '#2563EB',
                        tag: a.role,
                      };
                      return (
                        <div
                          key={a.id}
                          className="absolute pointer-events-none border-2"
                          style={{
                            top: `${ymin / 10}%`,
                            left: `${xmin / 10}%`,
                            height: `${(ymax - ymin) / 10}%`,
                            width: `${(xmax - xmin) / 10}%`,
                            borderColor: palette.border,
                          }}
                        >
                          <span
                            className="absolute -top-5 left-0 text-[10px] font-bold text-white px-1.5 py-0.5 rounded-t whitespace-nowrap"
                            style={{ backgroundColor: palette.labelBg }}
                          >
                            {palette.tag}
                          </span>
                        </div>
                      );
                    })}

                {/* Active User Drag Rectangle & 2-Click / Resize Handles */}
                {renderCropOverlay(true)}
              </div>
            </div>

            {/* Bottom Live Cropped Assets Strip */}
            {!isRecoveryWorkspaceActive && activeQuestion && (displayAssociations.length > 0 || lastSavedCropPreview) && (
              <div className="bg-slate-900 border-t border-slate-800 px-4 py-2 flex items-center gap-3 overflow-x-auto shrink-0">
                <span className="text-[11px] font-bold text-slate-300 whitespace-nowrap shrink-0">
                  Cropped Visuals ({displayAssociations.length}):
                </span>
                {displayAssociations.map((assoc) => {
                  const isFresh =
                    lastSavedCropPreview &&
                    lastSavedCropPreview.assetId === assoc.visual_asset_id;
                  const palette = ROLE_COLORS[assoc.role] || { tag: assoc.role, labelBg: '#2563EB' };
                  return (
                    <div
                      key={assoc.id}
                      className={`flex items-center gap-2 px-2 py-1 rounded-lg border shrink-0 ${
                        isFresh
                          ? 'bg-emerald-950/70 border-emerald-500'
                          : 'bg-slate-800 border-slate-700'
                      }`}
                    >
                      <img
                        src={api.getVisualPdfMediaUrl('asset', assoc.visual_asset_id)}
                        alt={assoc.role}
                        onClick={() => setZoomImageUrl(api.getVisualPdfMediaUrl('asset', assoc.visual_asset_id))}
                        className="h-10 w-14 object-contain bg-white rounded p-0.5 cursor-pointer"
                      />
                      <div className="text-[11px] leading-tight">
                        <div className="font-bold text-white whitespace-nowrap">{palette.tag}</div>
                        <div className="font-mono tabular-nums text-slate-400">
                          {assoc.width}×{assoc.height}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setRecropRole(assoc.role === 'AI_RECONSTRUCTED' ? 'MAIN_DIAGRAM' : assoc.role);
                          setRecropTargetAssocId(assoc.id);
                          setDragBox(null);
                        }}
                        className="px-1.5 py-0.5 rounded bg-slate-700 hover:bg-blue-600 text-[10px] font-semibold text-white cursor-pointer"
                        title="Select this role to re-crop"
                      >
                        Re-crop
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* Image Zoom Lightbox */}
      {zoomImageUrl && (
        <div
          onClick={() => setZoomImageUrl(null)}
          className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-slate-200"
          >
            <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800">High-Resolution Asset Inspection</span>
              <button
                type="button"
                onClick={() => setZoomImageUrl(null)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 overflow-auto flex items-center justify-center bg-slate-50">
              <img src={zoomImageUrl} alt="Zoomed Asset" className="max-w-full max-h-[75vh] object-contain" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
