import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import {
  ExamPattern,
  VisualExtractedQuestion,
  VisualPdfDocument,
  VisualPdfPage,
} from '../../types';
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Crop,
  ExternalLink,
  FileSearch,
  Image as ImageIcon,
  Languages,
  Layers,
  Loader2,
  Maximize2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';

interface ManualZeroAiPdfWorkspaceProps {
  documents: VisualPdfDocument[];
  patterns?: ExamPattern[];
  onRefreshQueue: () => Promise<void>;
  onOpenInStudio: (docId: string) => void;
}

const OPTION_KEYS = ['A', 'B', 'C', 'D'] as const;
type OptionKey = (typeof OPTION_KEYS)[number];
type NormBox = [number, number, number, number];
type VisualRole =
  | 'QUESTION_TEXT_CROP'
  | 'MAIN_DIAGRAM'
  | 'OPTION_A'
  | 'OPTION_B'
  | 'OPTION_C'
  | 'OPTION_D';

function CropPreviewThumb({
  imageUrl,
  bbox,
  alt,
  onClick,
}: {
  imageUrl: string;
  bbox: NormBox;
  alt: string;
  onClick?: () => void;
}) {
  const cvsRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let active = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!active || !cvsRef.current) return;
      const [ymin, xmin, ymax, xmax] = bbox;
      const sx = Math.max(0, Math.floor((xmin / 1000) * img.naturalWidth));
      const sy = Math.max(0, Math.floor((ymin / 1000) * img.naturalHeight));
      const sw = Math.max(8, Math.floor(((xmax - xmin) / 1000) * img.naturalWidth));
      const sh = Math.max(8, Math.floor(((ymax - ymin) / 1000) * img.naturalHeight));
      const maxDim = 220;
      const scale = Math.min(1, maxDim / Math.max(sw, sh));
      const dw = Math.max(12, Math.round(sw * scale));
      const dh = Math.max(12, Math.round(sh * scale));
      const cvs = cvsRef.current;
      cvs.width = dw;
      cvs.height = dh;
      const ctx = cvs.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, dw, dh);
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
      }
    };
    img.src = imageUrl;
    return () => {
      active = false;
    };
  }, [imageUrl, bbox]);

  return (
    <canvas
      ref={cvsRef}
      aria-label={alt}
      onClick={onClick}
      className={`max-h-16 max-w-full rounded border border-slate-200 bg-white object-contain ${
        onClick ? 'cursor-pointer' : ''
      }`}
    />
  );
}

function hasDevanagari(text: string): boolean {
  return /[\u0900-\u097F]/.test(text);
}

function parseScrapedQuestionBlock(rawInput: string): {
  question_number_raw: string;
  question_en: string;
  question_hi: string;
  options_en: Record<OptionKey, string>;
  options_hi: Record<OptionKey, string>;
  correct_option: '' | OptionKey;
  explanation_en: string;
} {
  const normalized = rawInput.replace(/\r/g, '').trim();
  const options_en: Record<OptionKey, string> = { A: '', B: '', C: '', D: '' };
  const options_hi: Record<OptionKey, string> = { A: '', B: '', C: '', D: '' };
  if (!normalized) {
    return {
      question_number_raw: '',
      question_en: '',
      question_hi: '',
      options_en,
      options_hi,
      correct_option: '',
      explanation_en: '',
    };
  }

  let working = normalized;
  let correct_option: '' | OptionKey = '';
  let explanation_en = '';

  const expMatch = working.match(/(?:^|\n)\s*(?:Explanation|Solution|Sol|व्याख्या|हल)\s*[:\-]\s*([\s\S]+)$/i);
  if (expMatch && typeof expMatch.index === 'number') {
    explanation_en = expMatch[1].trim();
    working = working.slice(0, expMatch.index).trim();
  }

  const ansMatch = working.match(
    /(?:^|\n|\s)(?:Ans(?:wer)?|Correct(?:\s+Option)?|उत्तर)\s*[:.\-]?\s*[\(\[]?([A-Da-d1-4])[\)\]]?\b/i
  );
  if (ansMatch && typeof ansMatch.index === 'number') {
    const ch = ansMatch[1].toUpperCase();
    const map14: Record<string, OptionKey> = { '1': 'A', '2': 'B', '3': 'C', '4': 'D' };
    correct_option = (['A', 'B', 'C', 'D'].includes(ch) ? ch : map14[ch] || '') as '' | OptionKey;
    working = (working.slice(0, ansMatch.index) + working.slice(ansMatch.index + ansMatch[0].length)).trim();
  }

  const optRegex = /(?:^|\n|\s)\(?([A-Da-d1-4])[\)\.\:]\s+/g;
  const markers: Array<{ key: OptionKey; idx: number; end: number }> = [];
  const map14: Record<string, OptionKey> = { '1': 'A', '2': 'B', '3': 'C', '4': 'D' };
  let m: RegExpExecArray | null;
  while ((m = optRegex.exec(working)) !== null) {
    const rawKey = m[1].toUpperCase();
    const mapped = (['A', 'B', 'C', 'D'].includes(rawKey) ? rawKey : map14[rawKey]) as OptionKey | undefined;
    if (!mapped) continue;
    markers.push({ key: mapped, idx: m.index, end: optRegex.lastIndex });
  }

  // Pick a clean A -> B -> C -> D progression
  let seqStart = -1;
  for (let i = 0; i < markers.length; i++) {
    if (markers[i].key === 'A') {
      const rest = markers.slice(i);
      if (rest.some((x) => x.key === 'B')) {
        seqStart = i;
        break;
      }
    }
  }

  let stemRaw = working;
  if (seqStart >= 0) {
    const seq: Array<{ key: OptionKey; idx: number; end: number }> = [];
    const expected: OptionKey[] = ['A', 'B', 'C', 'D'];
    for (let i = seqStart; i < markers.length && seq.length < 4; i++) {
      if (markers[i].key === expected[seq.length]) {
        seq.push(markers[i]);
      }
    }
    if (seq.length >= 2) {
      stemRaw = working.slice(0, seq[0].idx).trim();
      for (let i = 0; i < seq.length; i++) {
        const start = seq[i].end;
        const stop = i + 1 < seq.length ? seq[i + 1].idx : working.length;
        const val = working.slice(start, stop).replace(/\s+/g, ' ').trim();
        if (hasDevanagari(val) && !/[a-zA-Z]{3,}/.test(val)) {
          options_hi[seq[i].key] = val;
        } else {
          options_en[seq[i].key] = val;
        }
      }
    }
  }

  let question_number_raw = '';
  const qNumMatch = stemRaw.match(/^\s*(?:Q\.?\s*|प्रश्न\s*)?(\d{1,3})[\)\.\:]\s*/i);
  if (qNumMatch) {
    question_number_raw = `Q.${qNumMatch[1]}`;
    stemRaw = stemRaw.slice(qNumMatch[0].length).trim();
  }

  const lines = stemRaw.split('\n').map((l) => l.trim()).filter(Boolean);
  const enLines: string[] = [];
  const hiLines: string[] = [];
  for (const ln of lines) {
    if (hasDevanagari(ln) && !/[a-zA-Z]{4,}/.test(ln)) {
      hiLines.push(ln);
    } else {
      enLines.push(ln);
    }
  }

  return {
    question_number_raw,
    question_en: enLines.join('\n'),
    question_hi: hiLines.join('\n'),
    options_en,
    options_hi,
    correct_option,
    explanation_en,
  };
}

function emptyNewForm(subject = 'General Awareness') {
  return {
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
    correct_option: '' as '' | OptionKey,
    subject_name: subject,
    difficulty: 'medium' as 'easy' | 'medium' | 'hard',
    explanation_en: '',
    question_text_bbox: null as NormBox | null,
    main_diagram_bbox: null as NormBox | null,
    option_a_bbox: null as NormBox | null,
    option_b_bbox: null as NormBox | null,
    option_c_bbox: null as NormBox | null,
    option_d_bbox: null as NormBox | null,
    pendingFiles: {
      QUESTION_TEXT_CROP: null,
      MAIN_DIAGRAM: null,
      OPTION_A: null,
      OPTION_B: null,
      OPTION_C: null,
      OPTION_D: null,
    } as Record<VisualRole, File | null>,
    pendingPreviews: {
      QUESTION_TEXT_CROP: '',
      MAIN_DIAGRAM: '',
      OPTION_A: '',
      OPTION_B: '',
      OPTION_C: '',
      OPTION_D: '',
    } as Record<VisualRole, string>,
  };
}

export const ManualZeroAiPdfWorkspace: React.FC<ManualZeroAiPdfWorkspaceProps> = ({
  documents,
  patterns = [],
  onRefreshQueue,
  onOpenInStudio,
}) => {
  // Upload & selected PDF state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [examName, setExamName] = useState('');
  const [examYear, setExamYear] = useState('');
  const [shift, setShift] = useState('');
  const [examPatternId, setExamPatternId] = useState('');
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [activeDocId, setActiveDocId] = useState<string>('');
  const [activeDoc, setActiveDoc] = useState<VisualPdfDocument | null>(null);
  const [docMetaDraft, setDocMetaDraft] = useState({
    exam_name: '',
    exam_year: '',
    shift: '',
    exam_pattern_id: '',
  });
  const [savingDocMeta, setSavingDocMeta] = useState(false);
  const [pages, setPages] = useState<VisualPdfPage[]>([]);
  const [questions, setQuestions] = useState<VisualExtractedQuestion[]>([]);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [currentPageNum, setCurrentPageNum] = useState<number>(1);
  const [banner, setBanner] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(
    null
  );

  // Selected mode: 'new' = add new question to current page; otherwise editing existing question ID
  const [editingQuestionId, setEditingQuestionId] = useState<string | null>(null);
  const [insertAfterQuestionId, setInsertAfterQuestionId] = useState<string>('END');
  const [newForm, setNewForm] = useState(() => emptyNewForm());
  const [editDraft, setEditDraft] = useState<any>(null);

  const [saving, setSaving] = useState(false);
  const [uploadingRole, setUploadingRole] = useState<string | null>(null);
  const [ocrRunning, setOcrRunning] = useState(false);
  const [ocrLang, setOcrLang] = useState<'eng' | 'hin' | 'eng+hin'>('eng+hin');
  const [translatingLang, setTranslatingLang] = useState<'hi' | 'en' | null>(null);
  const [pasteBoxOpen, setPasteBoxOpen] = useState(false);
  const [pasteRawText, setPasteRawText] = useState('');
  const [reordering, setReordering] = useState(false);
  const [confirmDeleteQId, setConfirmDeleteQId] = useState<string | null>(null);
  const [deletingQId, setDeletingQId] = useState<string | null>(null);

  // Interactive crop box & zoom modal state
  const [dragBox, setDragBox] = useState<{
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);
  const [anchorPoint, setAnchorPoint] = useState<{ x: number; y: number } | null>(null);
  const [hoverPreviewPt, setHoverPreviewPt] = useState<{ x: number; y: number } | null>(null);
  const [isActivelyDragging, setIsActivelyDragging] = useState(false);
  const dragSessionRef = useRef<{
    mode: 'draw' | 'move' | 'nw' | 'ne' | 'sw' | 'se';
    startPt: { x: number; y: number };
    initBox: NormBox;
    prevDragBox: { startX: number; startY: number; curX: number; curY: number } | null;
    moved: boolean;
  } | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const modalCanvasRef = useRef<HTMLDivElement | null>(null);
  const [fullPageOpen, setFullPageOpen] = useState(false);
  const [fullPageZoom, setFullPageZoom] = useState<'fit' | 100 | 140 | 180 | 225>('fit');
  const [zoomAssetUrl, setZoomAssetUrl] = useState<string | null>(null);

  // Prefer most recent manual_render document on initial load if none selected
  useEffect(() => {
    if (!activeDocId && documents.length > 0) {
      const manualDoc = documents.find(
        (d) => String(d.extraction_mode || '').toLowerCase() === 'manual_render'
      );
      if (manualDoc) {
        setActiveDocId(manualDoc.id);
      }
    }
  }, [activeDocId, documents]);

  const loadWorkspaceDoc = useCallback(async (docId: string, silent = false) => {
    if (!docId) return;
    if (!silent) setLoadingDoc(true);
    try {
      const [detailRes, qRes] = await Promise.all([
        api.getVisualPdfDocumentDetail(docId),
        api.getVisualPdfQuestions(docId),
      ]);
      setActiveDoc(detailRes.document);
      if (detailRes.document) {
        setDocMetaDraft({
          exam_name: detailRes.document.exam_name || '',
          exam_year: detailRes.document.exam_year || '',
          shift: detailRes.document.shift || '',
          exam_pattern_id: detailRes.document.exam_pattern_id || '',
        });
      }
      const pgList: VisualPdfPage[] = detailRes.pages || [];
      setPages(pgList);
      setQuestions(qRes.questions || []);
      if (pgList.length > 0) {
        setCurrentPageNum((prev) =>
          pgList.some((p) => p.page_number === prev) ? prev : pgList[0].page_number
        );
      }
    } catch (err: any) {
      if (!silent) {
        setBanner({ type: 'error', text: err?.message || 'Failed to load PDF pages.' });
      }
    } finally {
      if (!silent) setLoadingDoc(false);
    }
  }, []);

  useEffect(() => {
    if (activeDocId) {
      loadWorkspaceDoc(activeDocId);
    } else {
      setActiveDoc(null);
      setPages([]);
      setQuestions([]);
    }
  }, [activeDocId, loadWorkspaceDoc]);

  // Poll while pages are still rendering PNGs
  useEffect(() => {
    if (!activeDocId) return;
    const isRendering =
      pages.some((p) => String(p.render_status || '').toLowerCase() === 'pending') ||
      ['UPLOADED', 'QUEUED', 'RENDERING', 'RENDERING_PAGES', 'PROCESSING'].includes(
        String(activeDoc?.status || '').toUpperCase()
      );
    if (!isRendering) return;
    const timer = setInterval(() => {
      loadWorkspaceDoc(activeDocId, true);
    }, 1800);
    return () => clearInterval(timer);
  }, [activeDocId, activeDoc?.status, pages, loadWorkspaceDoc]);

  // Clear selection box on page switch
  useEffect(() => {
    setDragBox(null);
    setAnchorPoint(null);
    setHoverPreviewPt(null);
    dragSessionRef.current = null;
    setIsActivelyDragging(false);
    setConfirmDeleteQId(null);
  }, [currentPageNum, activeDocId, fullPageOpen]);

  // Escape closes full-page or image lightbox modal
  useEffect(() => {
    if (!fullPageOpen && !zoomAssetUrl) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (zoomAssetUrl) setZoomAssetUrl(null);
        else if (fullPageOpen) setFullPageOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullPageOpen, zoomAssetUrl]);

  const activePage = useMemo(
    () => pages.find((p) => p.page_number === currentPageNum) || pages[0] || null,
    [pages, currentPageNum]
  );

  const pageQuestions = useMemo(() => {
    if (!activePage) return [];
    return questions.filter((q) => q.page_number === activePage.page_number);
  }, [questions, activePage]);

  const editingQuestion = useMemo(
    () => (editingQuestionId ? questions.find((q) => q.id === editingQuestionId) || null : null),
    [questions, editingQuestionId]
  );

  // Sync editDraft when selecting an existing question
  useEffect(() => {
    if (!editingQuestion) {
      setEditDraft(null);
      return;
    }
    const optMap: Record<string, { text_en: string; text_hi: string }> = {};
    for (const k of OPTION_KEYS) {
      const found = editingQuestion.options?.find((o) => o.option_key === k);
      optMap[k] = {
        text_en: found?.text_en || '',
        text_hi: found?.text_hi || '',
      };
    }
    setEditDraft({
      question_number_raw: editingQuestion.question_number_raw || '',
      question_en: editingQuestion.question_en || '',
      question_hi: editingQuestion.question_hi || '',
      explanation_en: editingQuestion.explanation_en || '',
      correct_option: editingQuestion.correct_option || '',
      subject_name: editingQuestion.subject_name || 'General Awareness',
      difficulty: editingQuestion.difficulty || 'medium',
      options: optMap,
    });
  }, [editingQuestion]);

  const normalizedDragBbox: NormBox | null = dragBox
    ? [
        Math.min(dragBox.startY, dragBox.curY),
        Math.min(dragBox.startX, dragBox.curX),
        Math.max(dragBox.startY, dragBox.curY),
        Math.max(dragBox.startX, dragBox.curX),
      ]
    : null;

  // ---------------- UPLOAD HANDLER (ZERO AI RENDER-ONLY) ----------------
  const handleUploadZeroAi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || uploading) return;
    setUploading(true);
    setBanner(null);
    try {
      const res = await api.uploadVisualPdfs({
        files: [selectedFile],
        exam_name: examName.trim() || undefined,
        exam_year: examYear.trim() || undefined,
        shift: shift.trim() || undefined,
        exam_pattern_id: examPatternId || undefined,
        allow_duplicate: allowDuplicate,
        extraction_mode: 'manual_render',
      });
      const createdDoc = res.uploaded?.[0]?.document;
      if (createdDoc?.id) {
        setSelectedFile(null);
        setActiveDocId(createdDoc.id);
        setCurrentPageNum(1);
        setEditingQuestionId(null);
        setNewForm(emptyNewForm());
        setBanner({
          type: 'success',
          text: `PDF opened with ${createdDoc.total_pages || 'all'} pages (Zero AI used). Pages are rendering below — crop boxes or upload images & add questions.`,
        });
        await onRefreshQueue();
        await loadWorkspaceDoc(createdDoc.id);
      } else {
        const warn = res.warnings?.[0]?.reason || 'Could not upload PDF.';
        setBanner({ type: 'error', text: warn });
      }
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'PDF upload failed.' });
    } finally {
      setUploading(false);
    }
  };

  const handleSaveDocMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDocId || savingDocMeta) return;
    setSavingDocMeta(true);
    try {
      const res = await api.updateVisualPdfDocumentMetadata(activeDocId, {
        exam_name: docMetaDraft.exam_name.trim(),
        exam_year: docMetaDraft.exam_year.trim(),
        shift: docMetaDraft.shift.trim(),
        exam_pattern_id: docMetaDraft.exam_pattern_id || '',
        sync_questions: true,
      });
      if (res.document) {
        setActiveDoc(res.document);
      }
      await loadWorkspaceDoc(activeDocId, true);
      await onRefreshQueue();
      setBanner({
        type: 'success',
        text: 'Updated PDF Exam Name, Year, Shift & Pattern details across this document.',
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to update exam/shift details.' });
    } finally {
      setSavingDocMeta(false);
    }
  };

  // ---------------- POINTER SELECTION / RESIZE ENGINE ----------------
  const toRelativePct = (clientX: number, clientY: number) => {
    const el = fullPageOpen ? modalCanvasRef.current : canvasRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(1000, Math.round(((clientX - rect.left) / rect.width) * 1000)));
    const y = Math.max(0, Math.min(1000, Math.round(((clientY - rect.top) / rect.height) * 1000)));
    return { x, y };
  };

  const canDrawOnCanvas = Boolean(
    activePage && String(activePage.render_status || '').toLowerCase() !== 'failed'
  );

  const clearSelectionBox = () => {
    dragSessionRef.current = null;
    setIsActivelyDragging(false);
    setDragBox(null);
    setAnchorPoint(null);
    setHoverPreviewPt(null);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canDrawOnCanvas) return;
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if unsupported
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
    if (!canDrawOnCanvas || !normalizedDragBbox) return;
    e.stopPropagation();
    e.preventDefault();
    const container = fullPageOpen ? modalCanvasRef.current : canvasRef.current;
    if (container) {
      try {
        container.setPointerCapture(e.pointerId);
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
      initBox: [...normalizedDragBbox] as NormBox,
      prevDragBox: dragBox,
      moved: true,
    };
    setIsActivelyDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canDrawOnCanvas) return;
    const pt = toRelativePct(e.clientX, e.clientY);
    if (!pt) return;
    const session = dragSessionRef.current;
    if (!session) {
      if (anchorPoint) setHoverPreviewPt(pt);
      return;
    }

    if (session.mode === 'draw') {
      const dx = Math.abs(pt.x - session.startPt.x);
      const dy = Math.abs(pt.y - session.startPt.y);
      const threshold = anchorPoint ? 14 : 8;
      if (!session.moved) {
        if (dx < threshold && dy < threshold) return;
        session.moved = true;
        setAnchorPoint(null);
        setHoverPreviewPt(null);
      }
      setDragBox({
        startX: session.startPt.x,
        startY: session.startPt.y,
        curX: pt.x,
        curY: pt.y,
      });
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
    if (!canDrawOnCanvas || !session) return;

    const pt = e ? toRelativePct(e.clientX, e.clientY) : null;
    if (session.mode === 'draw' && !session.moved) {
      if (!pt) return;
      if (anchorPoint) {
        const w = Math.abs(pt.x - anchorPoint.x);
        const h = Math.abs(pt.y - anchorPoint.y);
        if (w >= 8 && h >= 8) {
          setDragBox({
            startX: anchorPoint.x,
            startY: anchorPoint.y,
            curX: pt.x,
            curY: pt.y,
          });
          setAnchorPoint(null);
          setHoverPreviewPt(null);
        }
        return;
      }
      if (normalizedDragBbox) return;
      setAnchorPoint(pt);
      setHoverPreviewPt(pt);
      return;
    }

    if (session.mode === 'draw' && pt) {
      const w = Math.abs(pt.x - session.startPt.x);
      const h = Math.abs(pt.y - session.startPt.y);
      if (w < 8 || h < 8) {
        setDragBox(session.prevDragBox);
      }
    }
  };

  // ---------------- CROP & MANUAL SAVE / EDIT HANDLERS (NO AI) ----------------
  const handleAttachOrRecropRole = async (
    role: 'QUESTION_TEXT_CROP' | 'MAIN_DIAGRAM' | 'OPTION_A' | 'OPTION_B' | 'OPTION_C' | 'OPTION_D'
  ) => {
    if (!normalizedDragBbox || !activePage) return;
    const box: NormBox = [...normalizedDragBbox];

    if (editingQuestion) {
      setSaving(true);
      try {
        const res = await api.recropVisualPdfAsset(editingQuestion.id, {
          pdf_page_id: activePage.id,
          bbox: box,
          role,
          replace_existing: true,
          clean_marks: true,
        });
        setQuestions((prev) => prev.map((q) => (q.id === res.question.id ? res.question : q)));
        clearSelectionBox();
        if (fullPageOpen) setFullPageOpen(false);
        setBanner({
          type: 'success',
          text: `Saved cropped ${role.replace(/_/g, ' ')} onto ${editingQuestion.question_number_raw || 'question'}.`,
        });
      } catch (err: any) {
        setBanner({ type: 'error', text: err?.message || 'Failed to save cropped asset.' });
      } finally {
        setSaving(false);
      }
      return;
    }

    setNewForm((prev) => {
      const next = { ...prev };
      if (role === 'QUESTION_TEXT_CROP') next.question_text_bbox = box;
      else if (role === 'MAIN_DIAGRAM') next.main_diagram_bbox = box;
      else if (role === 'OPTION_A') next.option_a_bbox = box;
      else if (role === 'OPTION_B') next.option_b_bbox = box;
      else if (role === 'OPTION_C') next.option_c_bbox = box;
      else if (role === 'OPTION_D') next.option_d_bbox = box;
      return next;
    });
    clearSelectionBox();
    if (fullPageOpen) setFullPageOpen(false);
    setBanner({
      type: 'success',
      text: `Attached cropped region as ${role.replace(/_/g, ' ')}. Add text or click Save Question.`,
    });
  };

  const applyParsedFieldsToForm = (parsed: {
    question_number_raw?: string;
    question_en?: string;
    question_hi?: string;
    options?: Record<'A' | 'B' | 'C' | 'D', string>;
    options_en?: Record<'A' | 'B' | 'C' | 'D', string>;
    options_hi?: Record<'A' | 'B' | 'C' | 'D', string>;
    correct_option?: string;
    subject_name?: string;
    explanation_en?: string;
    main_diagram_bbox?: NormBox | null;
  }) => {
    if (editingQuestion && editDraft) {
      setEditDraft((prev: any) => ({
        ...prev,
        question_number_raw: prev.question_number_raw || parsed.question_number_raw || '',
        question_en: parsed.question_en || prev.question_en,
        question_hi: parsed.question_hi || prev.question_hi,
        explanation_en: parsed.explanation_en || prev.explanation_en,
        correct_option: ['A', 'B', 'C', 'D'].includes(String(parsed.correct_option || ''))
          ? parsed.correct_option
          : prev.correct_option,
        subject_name: parsed.subject_name || prev.subject_name,
        options: {
          A: {
            text_en: parsed.options_en?.A || parsed.options?.A || prev.options.A?.text_en || '',
            text_hi: parsed.options_hi?.A || prev.options.A?.text_hi || '',
          },
          B: {
            text_en: parsed.options_en?.B || parsed.options?.B || prev.options.B?.text_en || '',
            text_hi: parsed.options_hi?.B || prev.options.B?.text_hi || '',
          },
          C: {
            text_en: parsed.options_en?.C || parsed.options?.C || prev.options.C?.text_en || '',
            text_hi: parsed.options_hi?.C || prev.options.C?.text_hi || '',
          },
          D: {
            text_en: parsed.options_en?.D || parsed.options?.D || prev.options.D?.text_en || '',
            text_hi: parsed.options_hi?.D || prev.options.D?.text_hi || '',
          },
        },
      }));
    } else {
      setNewForm((prev) => ({
        ...prev,
        question_number_raw: prev.question_number_raw || parsed.question_number_raw || '',
        question_en: parsed.question_en || prev.question_en,
        question_hi: parsed.question_hi || prev.question_hi,
        option_a_en: parsed.options_en?.A || parsed.options?.A || prev.option_a_en,
        option_b_en: parsed.options_en?.B || parsed.options?.B || prev.option_b_en,
        option_c_en: parsed.options_en?.C || parsed.options?.C || prev.option_c_en,
        option_d_en: parsed.options_en?.D || parsed.options?.D || prev.option_d_en,
        option_a_hi: parsed.options_hi?.A || prev.option_a_hi,
        option_b_hi: parsed.options_hi?.B || prev.option_b_hi,
        option_c_hi: parsed.options_hi?.C || prev.option_c_hi,
        option_d_hi: parsed.options_hi?.D || prev.option_d_hi,
        explanation_en: parsed.explanation_en || prev.explanation_en,
        correct_option: (['A', 'B', 'C', 'D'].includes(String(parsed.correct_option || ''))
          ? parsed.correct_option
          : prev.correct_option) as any,
        subject_name: parsed.subject_name || prev.subject_name,
        main_diagram_bbox: parsed.main_diagram_bbox || prev.main_diagram_bbox,
      }));
    }
  };

  const handleFreeLocalOcrFill = async (overrideBox?: NormBox | null) => {
    const targetBox = overrideBox || normalizedDragBbox;
    if (!activePage || !targetBox || ocrRunning) return;
    setOcrRunning(true);
    try {
      const res = await api.ocrPreviewVisualPdfPageRegion(activePage.id, targetBox, ocrLang);
      applyParsedFieldsToForm(res);
      if (fullPageOpen) setFullPageOpen(false);
      setBanner({
        type: 'success',
        text: `Local offline OCR (${ocrLang}) scraped text from your box into the form fields (Zero AI used).`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Local OCR read failed on selected box.' });
    } finally {
      setOcrRunning(false);
    }
  };

  const handleCopyRegionText = async (overrideBox?: NormBox | null) => {
    const targetBox = overrideBox || normalizedDragBbox;
    if (!activePage || !targetBox || ocrRunning) return;
    setOcrRunning(true);
    try {
      const res = await api.ocrPreviewVisualPdfPageRegion(activePage.id, targetBox, ocrLang);
      const textToCopy = String(res.raw_text || res.question_en || res.question_hi || '').trim();
      if (!textToCopy) {
        setBanner({ type: 'error', text: 'No readable text found inside the selected box.' });
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(textToCopy);
      } else {
        const ta = document.createElement('textarea');
        ta.value = textToCopy;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setBanner({
        type: 'success',
        text: `Copied text (${textToCopy.length} chars) from selected box to clipboard!`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to copy text from selected box.' });
    } finally {
      setOcrRunning(false);
    }
  };

  const handleOcrRegionToField = async (
    target: 'q_en' | 'q_hi' | 'A' | 'B' | 'C' | 'D',
    overrideBox?: NormBox | null
  ) => {
    const targetBox = overrideBox || normalizedDragBbox;
    if (!activePage || !targetBox || ocrRunning) return;
    setOcrRunning(true);
    try {
      const res = await api.ocrPreviewVisualPdfPageRegion(activePage.id, targetBox, ocrLang);
      const cleanText = String(res.raw_text || res.question_en || res.question_hi || '')
        .replace(/\s+\n/g, '\n')
        .trim();
      if (!cleanText) {
        setBanner({ type: 'error', text: 'No readable text found inside the selected box.' });
        return;
      }
      const isEdit = Boolean(editingQuestion && editDraft);
      if (target === 'q_en') {
        if (isEdit) setEditDraft((prev: any) => ({ ...prev, question_en: cleanText }));
        else setNewForm((prev) => ({ ...prev, question_en: cleanText }));
      } else if (target === 'q_hi') {
        if (isEdit) setEditDraft((prev: any) => ({ ...prev, question_hi: cleanText }));
        else setNewForm((prev) => ({ ...prev, question_hi: cleanText }));
      } else {
        const low = target.toLowerCase();
        const isHindiText = /[\u0900-\u097F]/.test(cleanText) && !/[A-Za-z]{4,}/.test(cleanText);
        if (isEdit) {
          setEditDraft((prev: any) => ({
            ...prev,
            options: {
              ...prev.options,
              [target]: {
                ...prev.options?.[target],
                text_en: isHindiText ? prev.options?.[target]?.text_en || '' : cleanText,
                text_hi: isHindiText ? cleanText : prev.options?.[target]?.text_hi || '',
              },
            },
          }));
        } else {
          setNewForm((prev) => ({
            ...prev,
            [`option_${low}_${isHindiText ? 'hi' : 'en'}`]: cleanText,
          }));
        }
      }
      if (fullPageOpen) setFullPageOpen(false);
      setBanner({
        type: 'success',
        text: `Scraped text inserted directly into ${
          target === 'q_en' ? 'Question (EN)' : target === 'q_hi' ? 'Question (HI)' : `Option ${target}`
        }!`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Could not read text for this field.' });
    } finally {
      setOcrRunning(false);
    }
  };

  const handleScrapeUploadedFileOcr = async (file: File) => {
    if (!file || ocrRunning) return;
    setOcrRunning(true);
    try {
      const res = await api.ocrPreviewVisualPdfImage(file, ocrLang);
      applyParsedFieldsToForm(res);
      setBanner({
        type: 'success',
        text: `Local offline OCR (${ocrLang}) scraped Question & Options from your uploaded image into the form (Zero AI used).`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Could not read text from uploaded image.' });
    } finally {
      setOcrRunning(false);
    }
  };

  const handleApplyPastedScrape = () => {
    if (!pasteRawText.trim()) return;
    const parsed = parseScrapedQuestionBlock(pasteRawText);
    applyParsedFieldsToForm(parsed);
    setPasteRawText('');
    setPasteBoxOpen(false);
    setBanner({
      type: 'success',
      text: 'Auto-filled Question & Options A–D from your pasted text (Zero AI). Review & edit anytime.',
    });
  };

  const handleTranslateForm = async (targetLang: 'hi' | 'en') => {
    if (translatingLang) return;
    const isEdit = Boolean(editingQuestion && editDraft);
    const sourceQuestion = isEdit
      ? targetLang === 'hi'
        ? editDraft.question_en
        : editDraft.question_hi
      : targetLang === 'hi'
      ? newForm.question_en
      : newForm.question_hi;

    if (!String(sourceQuestion || '').trim()) {
      setBanner({
        type: 'error',
        text:
          targetLang === 'hi'
            ? 'Enter or scrape English Question text first to translate into Hindi.'
            : 'Enter or scrape Hindi Question text first to translate into English.',
      });
      return;
    }

    const sourceOptions = isEdit
      ? OPTION_KEYS.map((k) => ({
          key: k,
          text: targetLang === 'hi' ? editDraft.options[k]?.text_en || '' : editDraft.options[k]?.text_hi || '',
        }))
      : OPTION_KEYS.map((k) => {
          const enK = `option_${k.toLowerCase()}_en` as keyof typeof newForm;
          const hiK = `option_${k.toLowerCase()}_hi` as keyof typeof newForm;
          return {
            key: k,
            text: String((targetLang === 'hi' ? newForm[enK] : newForm[hiK]) || ''),
          };
        });

    const sourceExpl = isEdit ? editDraft.explanation_en || '' : newForm.explanation_en || '';
    setTranslatingLang(targetLang);
    try {
      const res = await api.translateVisualPdfDraft({
        target_language: targetLang,
        question_text: String(sourceQuestion).trim(),
        options: sourceOptions,
        explanation: String(sourceExpl).trim(),
      });
      if (isEdit) {
        setEditDraft((prev: any) => ({
          ...prev,
          question_hi: targetLang === 'hi' ? res.question || prev.question_hi : prev.question_hi,
          question_en: targetLang === 'en' ? res.question || prev.question_en : prev.question_en,
          options: {
            A: {
              ...prev.options.A,
              ...(targetLang === 'hi' ? { text_hi: res.options?.A || prev.options.A?.text_hi || '' } : { text_en: res.options?.A || prev.options.A?.text_en || '' }),
            },
            B: {
              ...prev.options.B,
              ...(targetLang === 'hi' ? { text_hi: res.options?.B || prev.options.B?.text_hi || '' } : { text_en: res.options?.B || prev.options.B?.text_en || '' }),
            },
            C: {
              ...prev.options.C,
              ...(targetLang === 'hi' ? { text_hi: res.options?.C || prev.options.C?.text_hi || '' } : { text_en: res.options?.C || prev.options.C?.text_en || '' }),
            },
            D: {
              ...prev.options.D,
              ...(targetLang === 'hi' ? { text_hi: res.options?.D || prev.options.D?.text_hi || '' } : { text_en: res.options?.D || prev.options.D?.text_en || '' }),
            },
          },
        }));
      } else {
        setNewForm((prev) => ({
          ...prev,
          question_hi: targetLang === 'hi' ? res.question || prev.question_hi : prev.question_hi,
          question_en: targetLang === 'en' ? res.question || prev.question_en : prev.question_en,
          ...(targetLang === 'hi'
            ? {
                option_a_hi: res.options?.A || prev.option_a_hi,
                option_b_hi: res.options?.B || prev.option_b_hi,
                option_c_hi: res.options?.C || prev.option_c_hi,
                option_d_hi: res.options?.D || prev.option_d_hi,
              }
            : {
                option_a_en: res.options?.A || prev.option_a_en,
                option_b_en: res.options?.B || prev.option_b_en,
                option_c_en: res.options?.C || prev.option_c_en,
                option_d_en: res.options?.D || prev.option_d_en,
              }),
        }));
      }
      setBanner({
        type: 'success',
        text: `Translated Question & Options into ${targetLang === 'hi' ? 'Hindi' : 'English'}.`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Translation failed.' });
    } finally {
      setTranslatingLang(null);
    }
  };

  // ---------------- UPLOAD IMAGE FILE / REMOVE VISUAL HANDLERS ----------------
  const handleUploadImageForRole = async (role: VisualRole, file: File | null) => {
    if (!file) return;

    if (editingQuestion) {
      setUploadingRole(role);
      try {
        const res = await api.uploadVisualPdfAsset(editingQuestion.id, file, role);
        setQuestions((prev) => prev.map((q) => (q.id === res.question.id ? res.question : q)));
        setBanner({
          type: 'success',
          text: `Uploaded ${role.replace(/_/g, ' ')} image onto ${editingQuestion.question_number_raw || 'question'}.`,
        });
      } catch (err: any) {
        setBanner({ type: 'error', text: err?.message || 'Image upload failed.' });
      } finally {
        setUploadingRole(null);
      }
      return;
    }

    const previewUrl = URL.createObjectURL(file);
    setNewForm((prev) => {
      if (prev.pendingPreviews[role]) {
        URL.revokeObjectURL(prev.pendingPreviews[role]);
      }
      const next = {
        ...prev,
        pendingFiles: { ...prev.pendingFiles, [role]: file },
        pendingPreviews: { ...prev.pendingPreviews, [role]: previewUrl },
      };
      if (role === 'QUESTION_TEXT_CROP') next.question_text_bbox = null;
      else if (role === 'MAIN_DIAGRAM') next.main_diagram_bbox = null;
      else if (role === 'OPTION_A') next.option_a_bbox = null;
      else if (role === 'OPTION_B') next.option_b_bbox = null;
      else if (role === 'OPTION_C') next.option_c_bbox = null;
      else if (role === 'OPTION_D') next.option_d_bbox = null;
      return next;
    });
    setBanner({
      type: 'success',
      text: `Attached image file as ${role.replace(/_/g, ' ')}. It will save with your question.`,
    });
  };

  const handleRemoveEditRoleVisual = async (assocId: string, roleLabel: string) => {
    if (!editingQuestion) return;
    setUploadingRole(roleLabel);
    try {
      const res = await api.updateVisualPdfAssociations(editingQuestion.id, {
        action: 'remove_association',
        association_id: assocId,
      });
      setQuestions((prev) => prev.map((q) => (q.id === res.question.id ? res.question : q)));
      setBanner({ type: 'success', text: `Removed ${roleLabel.replace(/_/g, ' ')} visual.` });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Could not remove visual.' });
    } finally {
      setUploadingRole(null);
    }
  };

  const clearNewFormRoleVisual = (role: VisualRole) => {
    setNewForm((prev) => {
      if (prev.pendingPreviews[role]) {
        URL.revokeObjectURL(prev.pendingPreviews[role]);
      }
      const next = {
        ...prev,
        pendingFiles: { ...prev.pendingFiles, [role]: null },
        pendingPreviews: { ...prev.pendingPreviews, [role]: '' },
      };
      if (role === 'QUESTION_TEXT_CROP') next.question_text_bbox = null;
      else if (role === 'MAIN_DIAGRAM') next.main_diagram_bbox = null;
      else if (role === 'OPTION_A') next.option_a_bbox = null;
      else if (role === 'OPTION_B') next.option_b_bbox = null;
      else if (role === 'OPTION_C') next.option_c_bbox = null;
      else if (role === 'OPTION_D') next.option_d_bbox = null;
      return next;
    });
  };

  const handleSaveNewQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePage || saving) return;
    const hasText = Boolean(newForm.question_en.trim() || newForm.question_hi.trim());
    const hasCrops = Boolean(
      newForm.question_text_bbox ||
        newForm.main_diagram_bbox ||
        newForm.option_a_bbox ||
        newForm.option_b_bbox ||
        newForm.option_c_bbox ||
        newForm.option_d_bbox
    );
    const pendingEntries = (Object.entries(newForm.pendingFiles) as Array<[VisualRole, File | null]>).filter(
      ([, f]) => Boolean(f)
    );
    const hasPendingUploads = pendingEntries.length > 0;
    if (!hasText && !hasCrops && !hasPendingUploads) {
      setBanner({
        type: 'error',
        text: 'Enter Question text or attach at least one cropped box / uploaded image.',
      });
      return;
    }

    setSaving(true);
    try {
      const res = await api.createManualVisualPdfQuestion(activePage.id, {
        question_number_raw: newForm.question_number_raw.trim() || undefined,
        question_en: newForm.question_en.trim(),
        question_hi: newForm.question_hi.trim(),
        correct_option: newForm.correct_option || null,
        subject_name: newForm.subject_name.trim() || undefined,
        difficulty: newForm.difficulty,
        explanation_en: newForm.explanation_en.trim() || undefined,
        question_text_bbox: newForm.question_text_bbox,
        main_diagram_bbox: newForm.main_diagram_bbox,
        option_a_bbox: newForm.option_a_bbox,
        option_b_bbox: newForm.option_b_bbox,
        option_c_bbox: newForm.option_c_bbox,
        option_d_bbox: newForm.option_d_bbox,
        has_pending_image_uploads: hasPendingUploads,
        insert_after_question_id: insertAfterQuestionId || 'END',
        options: [
          { option_key: 'A', text_en: newForm.option_a_en.trim(), text_hi: newForm.option_a_hi.trim() },
          { option_key: 'B', text_en: newForm.option_b_en.trim(), text_hi: newForm.option_b_hi.trim() },
          { option_key: 'C', text_en: newForm.option_c_en.trim(), text_hi: newForm.option_c_hi.trim() },
          { option_key: 'D', text_en: newForm.option_d_en.trim(), text_hi: newForm.option_d_hi.trim() },
        ],
      });

      const createdId = res.question?.id;
      if (createdId && pendingEntries.length > 0) {
        for (const [role, file] of pendingEntries) {
          if (file) {
            await api.uploadVisualPdfAsset(createdId, file, role);
          }
        }
      }

      Object.values(newForm.pendingPreviews).forEach((u) => {
        if (u) URL.revokeObjectURL(u);
      });
      setNewForm(emptyNewForm(newForm.subject_name));
      clearSelectionBox();
      setBanner({
        type: 'success',
        text: `Saved ${res.question?.question_number_raw || 'Question'} to Page ${activePage.page_number}. Ready for the next question.`,
      });
      if (activeDocId) {
        await loadWorkspaceDoc(activeDocId, true);
        await onRefreshQueue();
      }
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to save question.' });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEditedQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingQuestion || !editDraft || saving) return;
    setSaving(true);
    try {
      const res = await api.updateVisualPdfQuestion(editingQuestion.id, {
        question_number_raw: editDraft.question_number_raw,
        question_en: editDraft.question_en,
        question_hi: editDraft.question_hi,
        explanation_en: editDraft.explanation_en,
        correct_option: editDraft.correct_option || null,
        subject_name: editDraft.subject_name,
        difficulty: editDraft.difficulty,
        options: OPTION_KEYS.map((k) => ({
          option_key: k,
          text_en: editDraft.options[k]?.text_en ?? '',
          text_hi: editDraft.options[k]?.text_hi ?? '',
        })),
      });
      setQuestions((prev) => prev.map((q) => (q.id === res.question.id ? res.question : q)));
      setBanner({
        type: 'success',
        text: `Updated ${res.question.question_number_raw || 'question'} edits.`,
      });
      await onRefreshQueue();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to save question edits.' });
    } finally {
      setSaving(false);
    }
  };

  const handleMoveQuestion = async (qId: string, dir: 'up' | 'down') => {
    if (!activeDocId || reordering) return;
    setReordering(true);
    try {
      const res = await api.reorderVisualPdfQuestions(activeDocId, {
        action: 'move',
        question_id: qId,
        direction: dir,
      });
      setQuestions(res.questions || []);
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Reorder failed.' });
    } finally {
      setReordering(false);
    }
  };

  const handleAutoRenumber = async () => {
    if (!activeDocId || reordering) return;
    setReordering(true);
    try {
      const res = await api.reorderVisualPdfQuestions(activeDocId, {
        action: 'auto_renumber',
        prefix: 'Q.',
        start_number: 1,
      });
      setQuestions(res.questions || []);
      setBanner({
        type: 'success',
        text: `Renumbered ${res.updated_count ?? 0} question(s) sequentially (Q.1, Q.2, Q.3...).`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Auto-renumber failed.' });
    } finally {
      setReordering(false);
    }
  };

  const handleDeleteQuestion = async (qId: string) => {
    if (!activeDocId || deletingQId) return;
    setDeletingQId(qId);
    try {
      await api.deleteVisualPdfQuestion(qId);
      setConfirmDeleteQId(null);
      if (editingQuestionId === qId) setEditingQuestionId(null);
      await loadWorkspaceDoc(activeDocId, true);
      await onRefreshQueue();
      setBanner({ type: 'success', text: 'Deleted question from this page.' });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Delete failed.' });
    } finally {
      setDeletingQId(null);
    }
  };

  // ---------------- SELECTION OVERLAY RENDERER ----------------
  const renderSelectionOverlay = (inModal: boolean) => {
    const previewBox =
      anchorPoint && hoverPreviewPt
        ? ([
            Math.min(anchorPoint.y, hoverPreviewPt.y),
            Math.min(anchorPoint.x, hoverPreviewPt.x),
            Math.max(anchorPoint.y, hoverPreviewPt.y),
            Math.max(anchorPoint.x, hoverPreviewPt.x),
          ] as NormBox)
        : null;

    return (
      <>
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
              <span className="absolute left-4 top-0 -translate-y-1/2 px-2 py-0.5 rounded bg-slate-900 text-white text-[10px] font-semibold whitespace-nowrap shadow">
                Click opposite corner
              </span>
            </div>
          </>
        )}

        {normalizedDragBbox && (
          <div
            onPointerDown={(e) => startBoxAdjust('move', e)}
            className="absolute border-2 border-blue-600 bg-blue-500/15 pointer-events-auto cursor-move z-20"
            style={{
              top: `${normalizedDragBbox[0] / 10}%`,
              left: `${normalizedDragBbox[1] / 10}%`,
              height: `${(normalizedDragBbox[2] - normalizedDragBbox[0]) / 10}%`,
              width: `${(normalizedDragBbox[3] - normalizedDragBbox[1]) / 10}%`,
            }}
          >
            <div
              onPointerDown={(e) => startBoxAdjust('nw', e)}
              className="absolute -top-1.5 -left-1.5 w-3.5 h-3.5 rounded-full bg-white border-2 border-blue-600 shadow cursor-nwse-resize"
            />
            <div
              onPointerDown={(e) => startBoxAdjust('ne', e)}
              className="absolute -top-1.5 -right-1.5 w-3.5 h-3.5 rounded-full bg-white border-2 border-blue-600 shadow cursor-nesw-resize"
            />
            <div
              onPointerDown={(e) => startBoxAdjust('sw', e)}
              className="absolute -bottom-1.5 -left-1.5 w-3.5 h-3.5 rounded-full bg-white border-2 border-blue-600 shadow cursor-nesw-resize"
            />
            <div
              onPointerDown={(e) => startBoxAdjust('se', e)}
              className="absolute -bottom-1.5 -right-1.5 w-3.5 h-3.5 rounded-full bg-white border-2 border-blue-600 shadow cursor-nwse-resize"
            />

            {!isActivelyDragging && !inModal && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                className={`absolute left-0 flex flex-wrap items-center gap-1 px-2 py-1 rounded-lg bg-slate-900/95 text-white shadow-xl border border-slate-700 whitespace-nowrap z-30 ${
                  normalizedDragBbox[2] > 840 ? '-top-10' : '-bottom-10'
                }`}
              >
                <span className="text-[10px] font-mono tabular-nums text-slate-300 pr-1 border-r border-slate-700">
                  {Math.round((normalizedDragBbox[3] - normalizedDragBbox[1]) / 10)}% ×{' '}
                  {Math.round((normalizedDragBbox[2] - normalizedDragBbox[0]) / 10)}%
                </span>
                <button
                  type="button"
                  disabled={ocrRunning}
                  onClick={() => handleFreeLocalOcrFill()}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-500 text-[11px] font-bold cursor-pointer"
                >
                  {ocrRunning ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileSearch className="w-3 h-3" />}
                  <span>Free OCR → Form</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleAttachOrRecropRole('QUESTION_TEXT_CROP')}
                  className="px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-500 text-[11px] font-bold cursor-pointer"
                >
                  → Q Image
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleAttachOrRecropRole('MAIN_DIAGRAM')}
                  className="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-500 text-[11px] font-bold cursor-pointer"
                >
                  → Diagram
                </button>
                <button
                  type="button"
                  onClick={clearSelectionBox}
                  className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] cursor-pointer"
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

  const renderScrapeAndTranslateBar = () => (
    <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50/80 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPasteBoxOpen((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded border text-[11px] font-semibold cursor-pointer ${
              pasteBoxOpen
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white hover:bg-slate-100 text-slate-800 border-slate-300'
            }`}
          >
            <ClipboardPaste className="w-3 h-3" />
            <span>Paste / Scrape Text</span>
          </button>

          {normalizedDragBbox && (
            <button
              type="button"
              disabled={ocrRunning}
              onClick={() => handleFreeLocalOcrFill()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 text-white text-[11px] font-semibold cursor-pointer"
            >
              {ocrRunning ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileSearch className="w-3 h-3" />}
              <span>OCR Crop Box</span>
            </button>
          )}

          <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-[11px] font-semibold cursor-pointer">
            {ocrRunning ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileSearch className="w-3 h-3 text-amber-600" />}
            <span>OCR Image File</span>
            <input
              type="file"
              accept="image/*"
              disabled={ocrRunning}
              onChange={(e) => {
                const f = e.target.files?.[0] || null;
                e.currentTarget.value = '';
                if (f) handleScrapeUploadedFileOcr(f);
              }}
              className="hidden"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={translatingLang !== null}
            onClick={() => handleTranslateForm('hi')}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 text-indigo-800 text-[11px] font-semibold cursor-pointer"
          >
            {translatingLang === 'hi' ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Languages className="w-3 h-3" />
            )}
            <span>EN → HI</span>
          </button>
          <button
            type="button"
            disabled={translatingLang !== null}
            onClick={() => handleTranslateForm('en')}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 text-indigo-800 text-[11px] font-semibold cursor-pointer"
          >
            {translatingLang === 'en' ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Languages className="w-3 h-3" />
            )}
            <span>HI → EN</span>
          </button>
        </div>
      </div>

      {pasteBoxOpen && (
        <div className="space-y-1.5 pt-1 border-t border-slate-200">
          <textarea
            rows={4}
            value={pasteRawText}
            onChange={(e) => setPasteRawText(e.target.value)}
            placeholder="Paste copied / scraped question block here (e.g. Q.12 Question text... (A) ... (B) ... (C) ... (D) ... Ans: B) and click Auto-Fill Fields."
            className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-500"
          />
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => {
                setPasteBoxOpen(false);
                setPasteRawText('');
              }}
              className="px-2.5 py-1 rounded border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!pasteRawText.trim()}
              onClick={handleApplyPastedScrape}
              className="px-3 py-1 rounded bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-[11px] font-bold cursor-pointer"
            >
              Auto-Fill Fields
            </button>
          </div>
        </div>
      )}
    </div>
  );

  const activePageIdx = activePage
    ? pages.findIndex((p) => p.page_number === activePage.page_number)
    : -1;

  return (
    <section className="border-t border-slate-200 pt-6 space-y-5">
      {/* Section Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div>
          <h2 className="text-lg sm:text-xl font-display font-bold text-slate-900 flex items-center gap-2">
            <Crop className="w-5 h-5 text-blue-600 shrink-0" />
            <span>Manual Page-by-Page Crop &amp; Edit Studio (Zero AI)</span>
          </h2>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">
            Upload a PDF to open only its pages (total pages ready in seconds without running any AI).
            Crop diagrams, question stems, or options A–D manually, optionally read text with local free OCR, and edit or reorder questions directly.
          </p>
        </div>

        {activeDoc && (
          <button
            type="button"
            onClick={() => onOpenInStudio(activeDoc.id)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer self-start"
          >
            <span>Open Review &amp; Publish Studio</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {banner && (
        <div
          className={`p-3 rounded-xl border text-xs font-medium flex items-start justify-between gap-3 ${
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
            className="font-bold opacity-70 hover:opacity-100 cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Upload PDF (Pages Only - Zero AI) + Switch Existing PDF + Exam/Shift Metadata */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
        <form onSubmit={handleUploadZeroAi} className="space-y-3">
          <div className="text-xs font-bold text-slate-800">
            1. Upload New PDF (Render Pages Only — Zero AI Used)
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Exam Name</label>
              <input
                type="text"
                value={examName}
                onChange={(e) => setExamName(e.target.value)}
                placeholder="e.g. SSC CGL Tier-1 / UP Police"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Year</label>
              <input
                type="text"
                value={examYear}
                onChange={(e) => setExamYear(e.target.value)}
                placeholder="e.g. 2024"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Shift / Paper</label>
              <input
                type="text"
                value={shift}
                onChange={(e) => setShift(e.target.value)}
                placeholder="e.g. Shift 1 Morning"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Exam Pattern</label>
              <select
                value={examPatternId}
                onChange={(e) => setExamPatternId(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-blue-500"
              >
                <option value="">Auto-detect Pattern</option>
                {patterns.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-3 min-w-0">
              <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0">
                <Upload className="w-3.5 h-3.5" />
                <span>Choose PDF</span>
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                  className="hidden"
                />
              </label>
              <span className="text-xs text-slate-600 truncate max-w-xs">
                {selectedFile ? selectedFile.name : 'No PDF file chosen'}
              </span>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowDuplicate}
                  onChange={(e) => setAllowDuplicate(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Allow duplicate</span>
              </label>
            </div>

            <button
              type="submit"
              disabled={!selectedFile || uploading}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer"
            >
              {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Layers className="w-3.5 h-3.5" />}
              <span>{uploading ? 'Opening Pages...' : 'Open PDF Pages (No AI)'}</span>
            </button>
          </div>
        </form>

        <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
            <label className="text-xs font-semibold text-slate-700 whitespace-nowrap shrink-0">
              Open Existing PDF:
            </label>
            <select
              value={activeDocId}
              onChange={(e) => {
                setActiveDocId(e.target.value);
                setEditingQuestionId(null);
                setCurrentPageNum(1);
              }}
              className="flex-1 max-w-md px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-medium"
            >
              <option value="">-- Select a PDF to inspect pages manually --</option>
              {documents.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.original_filename}
                  {d.exam_name ? ` · ${d.exam_name}` : ''}
                  {d.shift ? ` (${d.shift})` : ''} — {d.total_pages || 0} pages ·{' '}
                  {d.extracted_questions_count || 0} Qs
                </option>
              ))}
            </select>
            {activeDocId && (
              <button
                type="button"
                onClick={() => loadWorkspaceDoc(activeDocId)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingDoc ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            )}
          </div>

          {activeDoc && (
            <div className="flex items-center gap-2 text-xs text-slate-600 font-mono tabular-nums shrink-0">
              <span>Total Pages: {pages.length || activeDoc.total_pages || 0}</span>
              <span aria-hidden="true">·</span>
              <span>Saved Qs: {questions.length}</span>
            </div>
          )}
        </div>

        {activeDoc && (
          <form
            onSubmit={handleSaveDocMetadata}
            className="pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-end"
          >
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                Active PDF Exam Name
              </label>
              <input
                type="text"
                value={docMetaDraft.exam_name}
                onChange={(e) => setDocMetaDraft((p) => ({ ...p, exam_name: e.target.value }))}
                placeholder="Exam Name"
                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">Year</label>
              <input
                type="text"
                value={docMetaDraft.exam_year}
                onChange={(e) => setDocMetaDraft((p) => ({ ...p, exam_year: e.target.value }))}
                placeholder="e.g. 2024"
                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">Shift / Paper</label>
              <input
                type="text"
                value={docMetaDraft.shift}
                onChange={(e) => setDocMetaDraft((p) => ({ ...p, shift: e.target.value }))}
                placeholder="e.g. Shift 1 Morning"
                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">Exam Pattern</label>
              <select
                value={docMetaDraft.exam_pattern_id}
                onChange={(e) => setDocMetaDraft((p) => ({ ...p, exam_pattern_id: e.target.value }))}
                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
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
              <button
                type="submit"
                disabled={savingDocMeta}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                {savingDocMeta ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                <span>Save Exam / Shift</span>
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Page Strip + 2-Column Manual Crop & Edit Workspace */}
      {!activeDocId ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
          <div className="text-sm font-semibold text-slate-800">
            Upload a PDF above or select an existing PDF to open its pages
          </div>
          <p className="text-xs text-slate-500 max-w-lg mx-auto">
            This studio only opens the PDF pages without calling any AI. You can inspect every page, crop boxes manually, and create or edit questions yourself.
          </p>
        </div>
      ) : loadingDoc && pages.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Rendering PDF pages cleanly...</span>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Page Navigator Bar */}
          <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-slate-800">
                <span className="font-bold">PDF Pages ({pages.length})</span>
                <span aria-hidden="true" className="text-slate-300">
                  |
                </span>
                <span className="font-mono tabular-nums text-slate-600">
                  Viewing Page {activePage?.page_number || 1} of {pages.length}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={activePageIdx <= 0}
                  onClick={() => {
                    const prev = pages[activePageIdx - 1];
                    if (prev) setCurrentPageNum(prev.page_number);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Prev Page</span>
                </button>
                <button
                  type="button"
                  disabled={activePageIdx < 0 || activePageIdx >= pages.length - 1}
                  onClick={() => {
                    const nxt = pages[activePageIdx + 1];
                    if (nxt) setCurrentPageNum(nxt.page_number);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  <span>Next Page</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {pages.map((pg) => {
                const pgQCount = questions.filter((q) => q.page_number === pg.page_number).length;
                const isSelected = activePage?.page_number === pg.page_number;
                const isRendered = String(pg.render_status || '').toLowerCase() === 'rendered';
                return (
                  <button
                    key={pg.id}
                    type="button"
                    onClick={() => {
                      setCurrentPageNum(pg.page_number);
                      setEditingQuestionId(null);
                    }}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-mono tabular-nums whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 transition ${
                      isSelected
                        ? 'bg-blue-600 text-white border-blue-600 font-bold'
                        : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                    }`}
                  >
                    <span>Page {pg.page_number}</span>
                    {!isRendered ? (
                      <Loader2 className="w-3 h-3 animate-spin opacity-75" />
                    ) : (
                      <span className={isSelected ? 'text-blue-100' : 'text-slate-500'}>
                        ({pgQCount} Q)
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Interactive 2-Column Crop & Manual Edit Workspace */}
          {activePage && (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
              {/* LEFT: Rendered PDF Page Canvas */}
              <div className="xl:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/70 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-900">
                      Page {activePage.page_number} Canvas
                    </span>
                    <button
                      type="button"
                      onClick={() => setFullPageOpen(true)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-[11px] font-bold text-indigo-800 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Maximize2 className="w-3 h-3" />
                      <span>Full Page Zoom Crop</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                    <span>
                      Drag a box (or click Start then End corner) anywhere on Page {activePage.page_number}, then attach it to Question, Diagram, Options A–D, or run Free OCR.
                    </span>
                  </div>

                  {normalizedDragBbox && (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <select
                          value={ocrLang}
                          onChange={(e) => setOcrLang(e.target.value as 'eng' | 'hin' | 'eng+hin')}
                          className="px-2 py-1 rounded border border-amber-300 bg-amber-50 text-[11px] font-bold text-amber-900 cursor-pointer"
                          title="OCR Language for copying text from this PDF box"
                        >
                          <option value="eng+hin">EN + HI</option>
                          <option value="eng">English</option>
                          <option value="hin">Hindi</option>
                        </select>
                        <button
                          type="button"
                          disabled={ocrRunning}
                          onClick={() => handleFreeLocalOcrFill()}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 text-white text-[11px] font-bold cursor-pointer"
                          title="Read text from this cropped box locally using free offline OCR (no AI)"
                        >
                          {ocrRunning ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileSearch className="w-3 h-3" />}
                          <span>Free OCR → Fill Form</span>
                        </button>
                        <button
                          type="button"
                          disabled={ocrRunning}
                          onClick={() => handleCopyRegionText()}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-900 disabled:bg-slate-300 text-white text-[11px] font-bold cursor-pointer"
                          title="Copy text inside this PDF box directly to clipboard (works on scanned PDFs too)"
                        >
                          <Copy className="w-3 h-3" />
                          <span>Copy Text</span>
                        </button>
                        <button
                          type="button"
                          disabled={ocrRunning}
                          onClick={() => handleOcrRegionToField('q_en')}
                          className="px-2 py-1 rounded border border-amber-300 bg-white hover:bg-amber-50 text-amber-900 text-[11px] font-bold cursor-pointer"
                          title="Extract text from box straight into Question (EN)"
                        >
                          Txt→Q(EN)
                        </button>
                        <button
                          type="button"
                          disabled={ocrRunning}
                          onClick={() => handleOcrRegionToField('q_hi')}
                          className="px-2 py-1 rounded border border-amber-300 bg-white hover:bg-amber-50 text-amber-900 text-[11px] font-bold cursor-pointer"
                          title="Extract text from box straight into Question (HI)"
                        >
                          Txt→Q(HI)
                        </button>
                        {OPTION_KEYS.map((ok) => (
                          <button
                            key={`txt-${ok}`}
                            type="button"
                            disabled={ocrRunning}
                            onClick={() => handleOcrRegionToField(ok)}
                            className="px-2 py-1 rounded border border-amber-200 bg-amber-50/70 hover:bg-amber-100 text-amber-900 text-[11px] font-bold cursor-pointer"
                            title={`Extract text from box straight into Option ${ok}`}
                          >
                            Txt→{ok}
                          </button>
                        ))}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleAttachOrRecropRole('QUESTION_TEXT_CROP')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold cursor-pointer"
                        >
                          <Crop className="w-3 h-3" />
                          <span>→ Q Stem Image</span>
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleAttachOrRecropRole('MAIN_DIAGRAM')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer"
                        >
                          <ImageIcon className="w-3 h-3" />
                          <span>→ Diagram</span>
                        </button>
                        {OPTION_KEYS.map((ok) => (
                          <button
                            key={ok}
                            type="button"
                            disabled={saving}
                            onClick={() => handleAttachOrRecropRole(`OPTION_${ok}` as any)}
                            className="px-2 py-1 rounded border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-[11px] font-bold cursor-pointer"
                            title={`Attach box as Option ${ok} image`}
                          >
                            → Opt {ok}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={clearSelectionBox}
                          className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 text-[11px] font-semibold cursor-pointer"
                        >
                          Clear
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="p-3 bg-slate-100 max-h-[840px] overflow-auto">
                  {String(activePage.render_status || '').toLowerCase() === 'rendered' ? (
                    <div
                      ref={canvasRef}
                      onPointerDown={handlePointerDown}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerCancelOrLost}
                      onLostPointerCapture={handlePointerCancelOrLost}
                      className="relative w-full select-none touch-none bg-white border border-slate-300 cursor-crosshair"
                    >
                      <img
                        src={api.getVisualPdfMediaUrl('page', activePage.id)}
                        alt={`PDF Page ${activePage.page_number}`}
                        referrerPolicy="no-referrer"
                        draggable={false}
                        className="w-full h-auto block"
                      />
                      {!fullPageOpen && renderSelectionOverlay(false)}
                    </div>
                  ) : String(activePage.render_status || '').toLowerCase() === 'failed' ? (
                    <div className="p-10 text-center text-xs text-rose-700">
                      Page {activePage.page_number} render failed ({activePage.last_error || 'error'}). You can still add questions manually on the right.
                    </div>
                  ) : (
                    <div className="p-12 text-center text-xs text-slate-600 flex flex-col items-center gap-2">
                      <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
                      <span>Rendering Page {activePage.page_number} image...</span>
                    </div>
                  )}
                </div>
              </div>

              {/* RIGHT: Page Questions List + Manual Create / Edit Form */}
              <div className="xl:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                {/* Page Questions Selector Header */}
                <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-bold text-slate-900">
                      Page {activePage.page_number} Questions ({pageQuestions.length})
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {questions.length > 0 && (
                        <button
                          type="button"
                          disabled={reordering}
                          onClick={handleAutoRenumber}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-[11px] font-bold text-blue-800 cursor-pointer"
                          title="Renumber all questions cleanly Q.1, Q.2, Q.3..."
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Auto-Renumber</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setEditingQuestionId(null)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer border ${
                          !editingQuestionId
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-white text-emerald-800 border-emerald-300 hover:bg-emerald-50'
                        }`}
                      >
                        <Plus className="w-3 h-3" />
                        <span>New Question on Page {activePage.page_number}</span>
                      </button>
                    </div>
                  </div>

                  {pageQuestions.length > 0 && (
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                      {pageQuestions.map((pq, idx) => {
                        const isEdit = pq.id === editingQuestionId;
                        return (
                          <button
                            key={pq.id}
                            type="button"
                            onClick={() => setEditingQuestionId(pq.id)}
                            className={`px-2.5 py-1 rounded-lg border text-xs font-mono tabular-nums whitespace-nowrap shrink-0 cursor-pointer ${
                              isEdit
                                ? 'bg-blue-600 text-white border-blue-600 font-bold'
                                : 'bg-white hover:bg-slate-100 text-slate-800 border-slate-200'
                            }`}
                          >
                            {pq.question_number_raw || `Q.${idx + 1}`}
                            {pq.correct_option ? ` [${pq.correct_option}]` : ' [?]'}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* MODE A: Editing an Existing Question on this Page */}
                {editingQuestion && editDraft ? (
                  <form onSubmit={handleSaveEditedQuestion} className="p-4 space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                      <span className="font-bold text-slate-900">
                        Editing {editingQuestion.question_number_raw || 'Question'} (Page {activePage.page_number})
                      </span>
                      <div className="flex items-center gap-1.5">
                        {(() => {
                          const pos = pageQuestions.findIndex((q) => q.id === editingQuestion.id);
                          return (
                            <>
                              <button
                                type="button"
                                disabled={reordering || pos <= 0}
                                onClick={() => handleMoveQuestion(editingQuestion.id, 'up')}
                                className="inline-flex items-center gap-0.5 px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-[11px] font-semibold cursor-pointer"
                              >
                                <ArrowLeft className="w-3 h-3" />
                                <span>Prev</span>
                              </button>
                              <button
                                type="button"
                                disabled={reordering || pos < 0 || pos >= pageQuestions.length - 1}
                                onClick={() => handleMoveQuestion(editingQuestion.id, 'down')}
                                className="inline-flex items-center gap-0.5 px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-[11px] font-semibold cursor-pointer"
                              >
                                <span>Next</span>
                                <ArrowRight className="w-3 h-3" />
                              </button>
                            </>
                          );
                        })()}

                        {confirmDeleteQId === editingQuestion.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={deletingQId === editingQuestion.id}
                              onClick={() => handleDeleteQuestion(editingQuestion.id)}
                              className="px-2 py-1 rounded bg-rose-600 text-white text-[11px] font-bold cursor-pointer"
                            >
                              {deletingQId === editingQuestion.id ? 'Deleting...' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteQId(null)}
                              className="px-2 py-1 rounded border border-slate-200 text-[11px] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteQId(editingQuestion.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-rose-200 text-rose-700 hover:bg-rose-50 text-[11px] font-semibold cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Question Image, Main Diagram & Option Visuals (Crop OR Upload File) */}
                    <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-slate-800 flex items-center gap-1.5">
                          <ImageIcon className="w-3.5 h-3.5 text-indigo-600" />
                          <span>Question Image, Main Diagram &amp; Option Visuals (Crop from Page or Upload File)</span>
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {(
                          [
                            { role: 'QUESTION_TEXT_CROP' as VisualRole, label: 'Question Image' },
                            { role: 'MAIN_DIAGRAM' as VisualRole, label: 'Main Diagram' },
                          ] as const
                        ).map(({ role, label }) => {
                          const assoc = (editingQuestion.visual_associations || []).find(
                            (a) => a.role === role
                          );
                          return (
                            <div
                              key={role}
                              className="p-2 rounded-lg border border-slate-200 bg-white space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[11px] font-bold text-slate-800">{label}</span>
                                {assoc && (
                                  <button
                                    type="button"
                                    disabled={uploadingRole === role}
                                    onClick={() => handleRemoveEditRoleVisual(assoc.id, role)}
                                    className="text-[10px] font-semibold text-rose-600 hover:underline cursor-pointer"
                                  >
                                    Remove
                                  </button>
                                )}
                              </div>
                              {assoc ? (
                                <img
                                  src={api.getVisualPdfMediaUrl('asset', assoc.visual_asset_id)}
                                  alt={label}
                                  referrerPolicy="no-referrer"
                                  onClick={() =>
                                    setZoomAssetUrl(api.getVisualPdfMediaUrl('asset', assoc.visual_asset_id))
                                  }
                                  className="h-16 w-full object-contain rounded border border-slate-100 bg-slate-50 cursor-pointer"
                                />
                              ) : (
                                <div className="h-12 rounded border border-dashed border-slate-200 bg-slate-50 flex items-center justify-center text-[10px] text-slate-400">
                                  No {label.toLowerCase()}
                                </div>
                              )}
                              <div className="flex flex-wrap items-center gap-1">
                                {normalizedDragBbox && (
                                  <button
                                    type="button"
                                    disabled={saving}
                                    onClick={() => handleAttachOrRecropRole(role)}
                                    className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-[10px] font-bold cursor-pointer"
                                  >
                                    Use Crop Box
                                  </button>
                                )}
                                <label className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-semibold cursor-pointer">
                                  {uploadingRole === role ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Upload className="w-3 h-3" />
                                  )}
                                  <span>Upload File</span>
                                  <input
                                    type="file"
                                    accept="image/*"
                                    onChange={(e) => {
                                      const f = e.target.files?.[0] || null;
                                      e.currentTarget.value = '';
                                      handleUploadImageForRole(role, f);
                                    }}
                                    className="hidden"
                                  />
                                </label>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {OPTION_KEYS.map((ok) => {
                          const role = `OPTION_${ok}` as VisualRole;
                          const assoc = (editingQuestion.visual_associations || []).find(
                            (a) => a.role === role
                          );
                          return (
                            <div
                              key={role}
                              className="p-2 rounded-lg border border-slate-200 bg-white space-y-1"
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-[10px] font-bold text-slate-700">Opt {ok} Img</span>
                                {assoc && (
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveEditRoleVisual(assoc.id, role)}
                                    className="text-[10px] text-rose-600 hover:underline cursor-pointer"
                                  >
                                    Del
                                  </button>
                                )}
                              </div>
                              {assoc ? (
                                <img
                                  src={api.getVisualPdfMediaUrl('asset', assoc.visual_asset_id)}
                                  alt={`Option ${ok}`}
                                  referrerPolicy="no-referrer"
                                  onClick={() =>
                                    setZoomAssetUrl(api.getVisualPdfMediaUrl('asset', assoc.visual_asset_id))
                                  }
                                  className="h-10 w-full object-contain rounded border border-slate-100 bg-slate-50 cursor-pointer"
                                />
                              ) : (
                                <div className="h-10 rounded border border-dashed border-slate-200 flex items-center justify-center text-[10px] text-slate-400">
                                  None
                                </div>
                              )}
                              <div className="flex flex-wrap gap-1">
                                {normalizedDragBbox && (
                                  <button
                                    type="button"
                                    disabled={saving}
                                    onClick={() => handleAttachOrRecropRole(role)}
                                    className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold cursor-pointer"
                                  >
                                    Box
                                  </button>
                                )}
                                <label className="px-1.5 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-semibold cursor-pointer">
                                  Upload
                                  <input
                                    type="file"
                                    accept="image/*"
                                    onChange={(e) => {
                                      const f = e.target.files?.[0] || null;
                                      e.currentTarget.value = '';
                                      handleUploadImageForRole(role, f);
                                    }}
                                    className="hidden"
                                  />
                                </label>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Q. No</label>
                        <input
                          type="text"
                          value={editDraft.question_number_raw || ''}
                          onChange={(e) =>
                            setEditDraft((p: any) => ({ ...p, question_number_raw: e.target.value }))
                          }
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Correct Option</label>
                        <select
                          value={editDraft.correct_option || ''}
                          onChange={(e) =>
                            setEditDraft((p: any) => ({ ...p, correct_option: e.target.value }))
                          }
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white font-bold"
                        >
                          <option value="">Pending</option>
                          {OPTION_KEYS.map((k) => (
                            <option key={k} value={k}>
                              Option {k}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Subject</label>
                        <input
                          type="text"
                          value={editDraft.subject_name || ''}
                          onChange={(e) =>
                            setEditDraft((p: any) => ({ ...p, subject_name: e.target.value }))
                          }
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Difficulty</label>
                        <select
                          value={editDraft.difficulty || 'medium'}
                          onChange={(e) =>
                            setEditDraft((p: any) => ({ ...p, difficulty: e.target.value }))
                          }
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
                        >
                          <option value="easy">Easy</option>
                          <option value="medium">Medium</option>
                          <option value="hard">Hard</option>
                        </select>
                      </div>
                    </div>

                    {renderScrapeAndTranslateBar()}

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Question (English)</label>
                        <textarea
                          rows={3}
                          value={editDraft.question_en || ''}
                          onChange={(e) =>
                            setEditDraft((p: any) => ({ ...p, question_en: e.target.value }))
                          }
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Question (Hindi)</label>
                        <textarea
                          rows={3}
                          value={editDraft.question_hi || ''}
                          onChange={(e) =>
                            setEditDraft((p: any) => ({ ...p, question_hi: e.target.value }))
                          }
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="font-bold text-slate-700">Options (A – D)</div>
                      {OPTION_KEYS.map((k) => (
                        <div key={k} className="grid grid-cols-12 gap-2 items-center">
                          <span className="col-span-1 font-mono font-bold text-center py-1.5 rounded bg-slate-100 border border-slate-200">
                            {k}
                          </span>
                          <input
                            type="text"
                            value={editDraft.options[k]?.text_en || ''}
                            onChange={(e) =>
                              setEditDraft((p: any) => ({
                                ...p,
                                options: {
                                  ...p.options,
                                  [k]: { ...p.options[k], text_en: e.target.value },
                                },
                              }))
                            }
                            placeholder={`Option ${k} (EN)`}
                            className="col-span-6 px-2.5 py-1.5 border border-slate-200 rounded-lg"
                          />
                          <input
                            type="text"
                            value={editDraft.options[k]?.text_hi || ''}
                            onChange={(e) =>
                              setEditDraft((p: any) => ({
                                ...p,
                                options: {
                                  ...p.options,
                                  [k]: { ...p.options[k], text_hi: e.target.value },
                                },
                              }))
                            }
                            placeholder={`विकल्प ${k} (HI)`}
                            className="col-span-5 px-2.5 py-1.5 border border-slate-200 rounded-lg"
                          />
                        </div>
                      ))}
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Explanation</label>
                      <textarea
                        rows={2}
                        value={editDraft.explanation_en || ''}
                        onChange={(e) =>
                          setEditDraft((p: any) => ({ ...p, explanation_en: e.target.value }))
                        }
                        className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg"
                      />
                    </div>

                    <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                      <button
                        type="submit"
                        disabled={saving}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-xs font-bold cursor-pointer"
                      >
                        {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                        <span>Save Question Edits</span>
                      </button>
                    </div>
                  </form>
                ) : (
                  /* MODE B: Adding a Brand-New Question Manually to this Page */
                  <form onSubmit={handleSaveNewQuestion} className="p-4 space-y-3 text-xs">
                    {/* Dedicated Visuals Panel: Question Image, Main Diagram & Option A-D Images */}
                    <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-slate-800 flex items-center gap-1.5">
                          <ImageIcon className="w-3.5 h-3.5 text-indigo-600" />
                          <span>Question Image, Main Diagram &amp; Option Visuals (Crop from Page or Upload File)</span>
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {(
                          [
                            {
                              role: 'QUESTION_TEXT_CROP' as VisualRole,
                              label: 'Question Image',
                              bbox: newForm.question_text_bbox,
                            },
                            {
                              role: 'MAIN_DIAGRAM' as VisualRole,
                              label: 'Main Diagram',
                              bbox: newForm.main_diagram_bbox,
                            },
                          ] as const
                        ).map(({ role, label, bbox }) => {
                          const uploadedUrl = newForm.pendingPreviews[role];
                          const hasVisual = Boolean(bbox || uploadedUrl);
                          return (
                            <div
                              key={role}
                              className="p-2 rounded-lg border border-slate-200 bg-white space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[11px] font-bold text-slate-800">{label}</span>
                                {hasVisual && (
                                  <button
                                    type="button"
                                    onClick={() => clearNewFormRoleVisual(role)}
                                    className="text-[10px] font-semibold text-rose-600 hover:underline cursor-pointer"
                                  >
                                    Remove
                                  </button>
                                )}
                              </div>
                              {uploadedUrl ? (
                                <img
                                  src={uploadedUrl}
                                  alt={label}
                                  onClick={() => setZoomAssetUrl(uploadedUrl)}
                                  className="h-16 w-full object-contain rounded border border-slate-100 bg-slate-50 cursor-pointer"
                                />
                              ) : bbox ? (
                                <div className="flex justify-center bg-slate-50 rounded border border-slate-100 p-1">
                                  <CropPreviewThumb
                                    imageUrl={api.getVisualPdfMediaUrl('page', activePage.id)}
                                    bbox={bbox}
                                    alt={label}
                                  />
                                </div>
                              ) : (
                                <div className="h-12 rounded border border-dashed border-slate-200 bg-slate-50 flex items-center justify-center text-[10px] text-slate-400">
                                  Drag box on page OR upload image
                                </div>
                              )}
                              <div className="flex flex-wrap items-center gap-1">
                                {normalizedDragBbox && (
                                  <button
                                    type="button"
                                    onClick={() => handleAttachOrRecropRole(role)}
                                    className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-[10px] font-bold cursor-pointer"
                                  >
                                    Use Crop Box
                                  </button>
                                )}
                                <label className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-semibold cursor-pointer">
                                  <Upload className="w-3 h-3" />
                                  <span>Upload File</span>
                                  <input
                                    type="file"
                                    accept="image/*"
                                    onChange={(e) => {
                                      const f = e.target.files?.[0] || null;
                                      e.currentTarget.value = '';
                                      handleUploadImageForRole(role, f);
                                    }}
                                    className="hidden"
                                  />
                                </label>
                                {role === 'QUESTION_TEXT_CROP' &&
                                  (newForm.pendingFiles.QUESTION_TEXT_CROP || bbox) && (
                                    <button
                                      type="button"
                                      disabled={ocrRunning}
                                      onClick={() => {
                                        if (newForm.pendingFiles.QUESTION_TEXT_CROP) {
                                          handleScrapeUploadedFileOcr(newForm.pendingFiles.QUESTION_TEXT_CROP);
                                        } else if (bbox) {
                                          handleFreeLocalOcrFill(bbox);
                                        }
                                      }}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 text-white text-[10px] font-bold cursor-pointer"
                                    >
                                      <FileSearch className="w-3 h-3" />
                                      <span>Read Text</span>
                                    </button>
                                  )}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {OPTION_KEYS.map((ok) => {
                          const role = `OPTION_${ok}` as VisualRole;
                          const bboxKey = `option_${ok.toLowerCase()}_bbox` as
                            | 'option_a_bbox'
                            | 'option_b_bbox'
                            | 'option_c_bbox'
                            | 'option_d_bbox';
                          const bbox = newForm[bboxKey];
                          const uploadedUrl = newForm.pendingPreviews[role];
                          const hasVisual = Boolean(bbox || uploadedUrl);
                          return (
                            <div
                              key={role}
                              className="p-2 rounded-lg border border-slate-200 bg-white space-y-1"
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-[10px] font-bold text-slate-700">Opt {ok} Img</span>
                                {hasVisual && (
                                  <button
                                    type="button"
                                    onClick={() => clearNewFormRoleVisual(role)}
                                    className="text-[10px] text-rose-600 hover:underline cursor-pointer"
                                  >
                                    Del
                                  </button>
                                )}
                              </div>
                              {uploadedUrl ? (
                                <img
                                  src={uploadedUrl}
                                  alt={`Option ${ok}`}
                                  onClick={() => setZoomAssetUrl(uploadedUrl)}
                                  className="h-10 w-full object-contain rounded border border-slate-100 bg-slate-50 cursor-pointer"
                                />
                              ) : bbox ? (
                                <div className="flex justify-center bg-slate-50 rounded border border-slate-100 p-0.5">
                                  <CropPreviewThumb
                                    imageUrl={api.getVisualPdfMediaUrl('page', activePage.id)}
                                    bbox={bbox}
                                    alt={`Option ${ok}`}
                                  />
                                </div>
                              ) : (
                                <div className="h-10 rounded border border-dashed border-slate-200 flex items-center justify-center text-[10px] text-slate-400">
                                  None
                                </div>
                              )}
                              <div className="flex flex-wrap gap-1">
                                {normalizedDragBbox && (
                                  <button
                                    type="button"
                                    onClick={() => handleAttachOrRecropRole(role)}
                                    className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold cursor-pointer"
                                  >
                                    Box
                                  </button>
                                )}
                                <label className="px-1.5 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-semibold cursor-pointer">
                                  Upload
                                  <input
                                    type="file"
                                    accept="image/*"
                                    onChange={(e) => {
                                      const f = e.target.files?.[0] || null;
                                      e.currentTarget.value = '';
                                      handleUploadImageForRole(role, f);
                                    }}
                                    className="hidden"
                                  />
                                </label>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Q. No</label>
                        <input
                          type="text"
                          value={newForm.question_number_raw}
                          onChange={(e) =>
                            setNewForm((p) => ({ ...p, question_number_raw: e.target.value }))
                          }
                          placeholder={`e.g. Q.${questions.length + 1}`}
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Insert Order</label>
                        <select
                          value={insertAfterQuestionId}
                          onChange={(e) => setInsertAfterQuestionId(e.target.value)}
                          className="w-full px-2 py-1.5 border border-slate-200 rounded-lg bg-white"
                        >
                          <option value="END">End of Page {activePage.page_number}</option>
                          <option value="START">Start of Page {activePage.page_number}</option>
                          {pageQuestions.map((pq) => (
                            <option key={pq.id} value={pq.id}>
                              After {pq.question_number_raw || 'Q'}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Correct Option</label>
                        <select
                          value={newForm.correct_option}
                          onChange={(e) =>
                            setNewForm((p) => ({ ...p, correct_option: e.target.value as any }))
                          }
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white font-bold"
                        >
                          <option value="">Pending</option>
                          {OPTION_KEYS.map((k) => (
                            <option key={k} value={k}>
                              Option {k}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Subject</label>
                        <input
                          type="text"
                          value={newForm.subject_name}
                          onChange={(e) =>
                            setNewForm((p) => ({ ...p, subject_name: e.target.value }))
                          }
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg"
                        />
                      </div>
                    </div>

                    {renderScrapeAndTranslateBar()}

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Question Text (English)</label>
                        <textarea
                          rows={3}
                          value={newForm.question_en}
                          onChange={(e) => setNewForm((p) => ({ ...p, question_en: e.target.value }))}
                          placeholder="Type, paste, or click Free OCR → Fill Form after boxing..."
                          className="w-full px-2.5 py-2 border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Question Text (Hindi / हिन्दी)</label>
                        <textarea
                          rows={3}
                          value={newForm.question_hi}
                          onChange={(e) => setNewForm((p) => ({ ...p, question_hi: e.target.value }))}
                          placeholder="प्रश्न हिंदी में लिखें (वैकल्पिक)..."
                          className="w-full px-2.5 py-2 border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="font-bold text-slate-700">Options (A – D)</div>
                      {OPTION_KEYS.map((k) => {
                        const enKey = `option_${k.toLowerCase()}_en` as keyof typeof newForm;
                        const hiKey = `option_${k.toLowerCase()}_hi` as keyof typeof newForm;
                        return (
                          <div key={k} className="grid grid-cols-12 gap-2 items-center">
                            <span className="col-span-1 font-mono font-bold text-center py-1.5 rounded bg-slate-100 border border-slate-200 text-slate-800">
                              {k}
                            </span>
                            <input
                              type="text"
                              value={String(newForm[enKey] || '')}
                              onChange={(e) =>
                                setNewForm((p) => ({ ...p, [enKey]: e.target.value }))
                              }
                              placeholder={`Option ${k} (EN) or attach Opt ${k} crop`}
                              className="col-span-6 px-2.5 py-1.5 border border-slate-200 rounded-lg"
                            />
                            <input
                              type="text"
                              value={String(newForm[hiKey] || '')}
                              onChange={(e) =>
                                setNewForm((p) => ({ ...p, [hiKey]: e.target.value }))
                              }
                              placeholder={`विकल्प ${k} (HI)`}
                              className="col-span-5 px-2.5 py-1.5 border border-slate-200 rounded-lg"
                            />
                          </div>
                        );
                      })}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                      <div className="sm:col-span-2">
                        <label className="block font-bold text-slate-700 mb-1">
                          Explanation (Optional)
                        </label>
                        <input
                          type="text"
                          value={newForm.explanation_en}
                          onChange={(e) =>
                            setNewForm((p) => ({ ...p, explanation_en: e.target.value }))
                          }
                          placeholder="Short solution notes..."
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Difficulty</label>
                        <select
                          value={newForm.difficulty}
                          onChange={(e) =>
                            setNewForm((p) => ({ ...p, difficulty: e.target.value as any }))
                          }
                          className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
                        >
                          <option value="easy">Easy</option>
                          <option value="medium">Medium</option>
                          <option value="hard">Hard</option>
                        </select>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                      <button
                        type="submit"
                        disabled={saving}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white text-xs font-bold cursor-pointer"
                      >
                        {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                        <span>Save Question to Page {activePage.page_number}</span>
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Full-Page Zoomable Modal (Zero AI Crop Studio) */}
      {fullPageOpen && activePage && (
        <div className="fixed inset-0 z-50 bg-slate-950/92 flex flex-col">
          <div className="bg-slate-900 border-b border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-white shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 text-sm font-bold whitespace-nowrap">
                <Crop className="w-4 h-4 text-blue-400" />
                <span>Full-Page Manual Crop (Page {activePage.page_number}/{pages.length})</span>
              </div>

              <div className="flex items-center gap-1 bg-slate-800 border border-slate-700 rounded-lg p-0.5 text-xs">
                <button
                  type="button"
                  disabled={activePageIdx <= 0}
                  onClick={() => {
                    const prev = pages[activePageIdx - 1];
                    if (prev) setCurrentPageNum(prev.page_number);
                  }}
                  className="p-1 rounded hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="px-2 font-mono tabular-nums">P{activePage.page_number}</span>
                <button
                  type="button"
                  disabled={activePageIdx < 0 || activePageIdx >= pages.length - 1}
                  onClick={() => {
                    const nxt = pages[activePageIdx + 1];
                    if (nxt) setCurrentPageNum(nxt.page_number);
                  }}
                  className="p-1 rounded hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-1 bg-slate-800 border border-slate-700 rounded-lg p-0.5 text-xs">
                {(['fit', 100, 140, 180, 225] as const).map((z) => (
                  <button
                    key={String(z)}
                    type="button"
                    onClick={() => setFullPageZoom(z)}
                    className={`px-2 py-1 rounded font-mono tabular-nums cursor-pointer ${
                      fullPageZoom === z ? 'bg-blue-600 text-white font-bold' : 'text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {z === 'fit' ? 'Fit' : `${z}%`}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {normalizedDragBbox ? (
                <>
                  <button
                    type="button"
                    disabled={ocrRunning}
                    onClick={() => handleFreeLocalOcrFill()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer"
                  >
                    {ocrRunning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSearch className="w-3.5 h-3.5" />}
                    <span>Free OCR → Form</span>
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleAttachOrRecropRole('QUESTION_TEXT_CROP')}
                    className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
                  >
                    → Q Image
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleAttachOrRecropRole('MAIN_DIAGRAM')}
                    className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
                  >
                    → Diagram
                  </button>
                  {OPTION_KEYS.map((ok) => (
                    <button
                      key={ok}
                      type="button"
                      disabled={saving}
                      onClick={() => handleAttachOrRecropRole(`OPTION_${ok}` as any)}
                      className="px-2 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                    >
                      Opt {ok}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={clearSelectionBox}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
                  >
                    Clear
                  </button>
                </>
              ) : (
                <span className="text-xs text-blue-300">
                  Drag box or click Start &amp; End corners
                </span>
              )}

              <button
                type="button"
                onClick={() => setFullPageOpen(false)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs font-semibold text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>Close</span>
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-auto bg-slate-950 p-4 flex justify-center items-start">
            <div
              ref={modalCanvasRef}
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
                src={api.getVisualPdfMediaUrl('page', activePage.id)}
                alt={`PDF Page ${activePage.page_number} Zoom`}
                referrerPolicy="no-referrer"
                draggable={false}
                className="w-full h-auto block"
              />
              {renderSelectionOverlay(true)}
            </div>
          </div>
        </div>
      )}

      {/* Zoomed Asset Preview Modal */}
      {zoomAssetUrl && (
        <div
          onClick={() => setZoomAssetUrl(null)}
          className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl max-w-3xl w-full overflow-hidden border border-slate-200 shadow-xl"
          >
            <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800">Cropped Asset Preview</span>
              <button
                type="button"
                onClick={() => setZoomAssetUrl(null)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 bg-slate-50 flex items-center justify-center">
              <img
                src={zoomAssetUrl}
                alt="Zoomed cropped asset"
                referrerPolicy="no-referrer"
                className="max-w-full max-h-[75vh] object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
