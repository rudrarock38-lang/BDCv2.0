import React, { useState, useEffect, useMemo, useRef } from 'react';
import { api } from '../../api/client';
import { Question, QuestionFile, QuestionFolder, Subject } from '../../types';
import { useAuth } from '../../context/AuthContext';
import {
  syncVaultFolderToFirestore,
  syncVaultFileToFirestore,
  syncQuestionsAndExamToFirestore,
  syncSingleQuestionToFirestore,
  deleteVaultItemFromFirestore,
  batchDeleteQuestionsFromFirestore,
  hydrateLocalDbFromFirestore,
  syncAllLocalDataToFirestore,
} from '../../lib/firestoreSync';
import { parseSpreadsheetFile, fileToCleanBase64 } from '../../lib/spreadsheetParser';
import { resolveDiagramUrlsForBulkRows, hasEmbeddedDiagramsInRows } from '../../lib/googleDrive';
import { hasGoogleDriveToken } from '../../lib/googleAuth';
import { DriveImageUploader } from '../common/DriveImageUploader';
import { SafeImage } from '../common/SafeImage';
import {
  Folder,
  FolderOpen,
  FolderPlus,
  FileText,
  FilePlus,
  FileSpreadsheet,
  Upload,
  Search,
  Eye,
  EyeOff,
  Edit2,
  Trash2,
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  Copy,
  Download,
  CheckCircle2,
  AlertCircle,
  X,
  Plus,
  PlusCircle,
  FolderInput,
  SlidersHorizontal,
  CheckSquare,
  Square,
  Save,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Calendar,
  Clock,
  Layers,
  BookOpen,
  Globe,
  Languages,
  Check,
  Image as ImageIcon,
  Sparkles,
} from 'lucide-react';

interface PyqExamExplorerProps {
  onNavigateToUpload?: (folderId?: string, fileId?: string) => void;
}

interface YearSummary {
  year: string;
  file_count: number;
  live_count: number;
  question_count: number;
}

interface SubExamNode extends QuestionFolder {
  years?: YearSummary[];
}

interface CategoryNode extends QuestionFolder {
  direct_file_count?: number;
  subExams?: SubExamNode[];
}

const DEFAULT_YEARS = ['2025', '2024', '2023', '2022', '2021', '2020', '2019', '2018'];

const CATEGORY_COLORS = [
  { id: 'indigo', label: 'Indigo', bar: 'bg-indigo-600' },
  { id: 'blue', label: 'Blue', bar: 'bg-blue-600' },
  { id: 'emerald', label: 'Emerald', bar: 'bg-emerald-600' },
  { id: 'amber', label: 'Amber', bar: 'bg-amber-500' },
  { id: 'cyan', label: 'Cyan', bar: 'bg-cyan-600' },
  { id: 'rose', label: 'Rose', bar: 'bg-rose-600' },
  { id: 'purple', label: 'Purple', bar: 'bg-purple-600' },
  { id: 'slate', label: 'Slate', bar: 'bg-slate-600' },
];

const TIER_PRESETS = ['Tier-I', 'Tier-II', 'Prelims', 'Mains', 'CBT-1', 'CBT-2', 'Paper-I', 'Paper-II'];
const SHIFT_PRESETS = ['Shift 1 (Morning)', 'Shift 2 (Afternoon)', 'Shift 3 (Evening)', 'Shift 4', 'All Shifts'];

const toDatetimeLocalInput = (iso?: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const fromDatetimeLocalInput = (val: string): string | undefined => {
  if (!val || !val.trim()) return undefined;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toISOString();
};

const getEffectivePublishStatus = (file: QuestionFile): 'draft' | 'scheduled' | 'live' => {
  const s = String(file.publish_status || file.published_exam_status || '').toLowerCase();
  if (s === 'live' || s === 'scheduled' || s === 'draft') return s;
  return file.is_published_to_students ? 'live' : 'draft';
};

const formatScheduleLabel = (iso?: string | null): string | null => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const PyqExamExplorer: React.FC<PyqExamExplorerProps> = ({ onNavigateToUpload }) => {
  const [categories, setCategories] = useState<CategoryNode[]>([]);
  const [allFolders, setAllFolders] = useState<QuestionFolder[]>([]);
  const [allFiles, setAllFiles] = useState<QuestionFile[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [summaryStats, setSummaryStats] = useState({
    total_categories: 0,
    total_sub_exams: 0,
    total_files: 0,
    total_live_files: 0,
    total_scheduled_files: 0,
    total_questions: 0,
  });

  // Navigation Drill-Down State
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [selectedSubExamId, setSelectedSubExamId] = useState<string | null>(null);
  const [selectedYear, setSelectedYear] = useState<string>('all');
  const [globalSearch, setGlobalSearch] = useState<string>('');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | 'published' | 'scheduled' | 'hidden'>('all');

  const { loginWithGoogle } = useAuth();
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [paperCloudWarning, setPaperCloudWarning] = useState<string | null>(null);
  const [syncingCloudBackup, setSyncingCloudBackup] = useState(false);
  const [togglingFileId, setTogglingFileId] = useState<string | null>(null);

  // Open Paper (Date/Shift) Arrangement & In-Place Authoring State
  const [activeFile, setActiveFile] = useState<QuestionFile | null>(null);
  const [paperWorkspaceTab, setPaperWorkspaceTab] = useState<'questions' | 'upload' | 'quick-add' | 'bank'>('questions');
  const [fileQuestions, setFileQuestions] = useState<Question[]>([]);
  const [loadingFileDetail, setLoadingFileDetail] = useState(false);
  const [fileSearchTerm, setFileSearchTerm] = useState('');
  const [fileSubjectFilter, setFileSubjectFilter] = useState('all');
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<string[]>([]);
  const [orderDirty, setOrderDirty] = useState(false);
  const [savingOrder, setSavingOrder] = useState(false);

  // Custom Year quick input inside View 3
  const [showCustomYearInput, setShowCustomYearInput] = useState(false);
  const [customYearValue, setCustomYearValue] = useState('');

  // In-Paper CSV / Excel / PDF Upload State (matching ExamManagement Step 2)
  const paperUploadInputRef = useRef<HTMLInputElement>(null);
  const [paperUploadFile, setPaperUploadFile] = useState<File | null>(null);
  const [paperUploadValidating, setPaperUploadValidating] = useState(false);
  const [paperUploadImporting, setPaperUploadImporting] = useState(false);
  const [paperUploadErrors, setPaperUploadErrors] = useState<{ row: number; reason: string }[]>([]);
  const [paperUploadPreview, setPaperUploadPreview] = useState<any[] | null>(null);
  const [paperUploadSummary, setPaperUploadSummary] = useState<{
    totalRows: number;
    validCount: number;
    existingMatchCount: number;
    mode: 'spreadsheet' | 'pdf';
    pdfQuestions?: any[];
  } | null>(null);
  const [paperUploadSuccessMsg, setPaperUploadSuccessMsg] = useState<string | null>(null);
  const [paperDriveSyncProgress, setPaperDriveSyncProgress] = useState<string | null>(null);
  const [showPaperUploadPreviewList, setShowPaperUploadPreviewList] = useState(false);
  const [paperUploadPreviewOpenIdx, setPaperUploadPreviewOpenIdx] = useState<number | null>(null);

  // Category / Sub-Exam Modal
  const [showFolderModal, setShowFolderModal] = useState(false);
  const [editingFolder, setEditingFolder] = useState<QuestionFolder | null>(null);
  const [folderParentId, setFolderParentId] = useState<string | null>(null);
  const [folderNameInput, setFolderNameInput] = useState('');
  const [folderDescInput, setFolderDescInput] = useState('');
  const [folderColorInput, setFolderColorInput] = useState('blue');
  const [folderDurInput, setFolderDurInput] = useState<number>(60);
  const [folderPosInput, setFolderPosInput] = useState<number>(2);
  const [folderNegInput, setFolderNegInput] = useState<number>(0.5);
  const [folderTotalQInput, setFolderTotalQInput] = useState<number>(100);
  const [savingFolder, setSavingFolder] = useState(false);

  // Date & Shift Paper Modal (Create / Edit / Publish Settings)
  const [showPaperModal, setShowPaperModal] = useState(false);
  const [editingPaper, setEditingPaper] = useState<QuestionFile | null>(null);
  const [paperFolderId, setPaperFolderId] = useState('');
  const [paperNameInput, setPaperNameInput] = useState('');
  const [paperYearInput, setPaperYearInput] = useState('2024');
  const [paperDateInput, setPaperDateInput] = useState('');
  const [paperTierInput, setPaperTierInput] = useState('Tier-I');
  const [paperShiftInput, setPaperShiftInput] = useState('Shift 1 (Morning)');
  const [paperDescInput, setPaperDescInput] = useState('');
  const [paperDurInput, setPaperDurInput] = useState<number>(60);
  const [paperPosInput, setPaperPosInput] = useState<number>(2);
  const [paperNegInput, setPaperNegInput] = useState<number>(0.5);
  const [paperTotalMarksInput, setPaperTotalMarksInput] = useState<string>('');
  const [paperPublishStatusInput, setPaperPublishStatusInput] = useState<'draft' | 'scheduled' | 'live'>('draft');
  const [paperStartDatetimeInput, setPaperStartDatetimeInput] = useState<string>('');
  const [paperEndDatetimeInput, setPaperEndDatetimeInput] = useState<string>('');
  const [paperLangInput, setPaperLangInput] = useState<string>('bilingual');
  const [savingPaper, setSavingPaper] = useState(false);

  // In-Place Upload Marks & Release Schedule Controls
  const [uploadTotalMarksInput, setUploadTotalMarksInput] = useState<string>('');
  const [uploadPublishStatusInput, setUploadPublishStatusInput] = useState<'draft' | 'scheduled' | 'live'>('draft');
  const [uploadStartDatetimeInput, setUploadStartDatetimeInput] = useState<string>('');
  const [uploadEndDatetimeInput, setUploadEndDatetimeInput] = useState<string>('');

  // Dedicated Publish / Schedule Paper Modal
  const [scheduleModalFile, setScheduleModalFile] = useState<QuestionFile | null>(null);
  const [scheduleModalStatus, setScheduleModalStatus] = useState<'draft' | 'scheduled' | 'live'>('draft');
  const [scheduleModalStart, setScheduleModalStart] = useState<string>('');
  const [scheduleModalEnd, setScheduleModalEnd] = useState<string>('');
  const [scheduleModalTotalMarks, setScheduleModalTotalMarks] = useState<string>('');

  // Quick Move Direct Category Paper -> Sub-Exam
  const [paperToReassign, setPaperToReassign] = useState<QuestionFile | null>(null);
  const [reassignTargetFolderId, setReassignTargetFolderId] = useState<string>('');
  const [reassigning, setReassigning] = useState(false);

  // Inline Quick Add Question (En + Hi + Gmail Drive Diagram) Inside Paper
  const [nqLanguageMode, setNqLanguageMode] = useState<'bilingual' | 'en' | 'hi'>('bilingual');
  const [nqSubjectId, setNqSubjectId] = useState('');
  const [nqShowNewSubject, setNqShowNewSubject] = useState(false);
  const [nqNewSubjectName, setNqNewSubjectName] = useState('');
  const [nqCreatingSubject, setNqCreatingSubject] = useState(false);
  const [nqDifficulty, setNqDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [nqMarks, setNqMarks] = useState<number>(2);
  const [nqNegMarks, setNqNegMarks] = useState<number>(0.5);
  const [nqQuestionEn, setNqQuestionEn] = useState('');
  const [nqQuestionHi, setNqQuestionHi] = useState('');
  const [nqOptAEn, setNqOptAEn] = useState('');
  const [nqOptAHi, setNqOptAHi] = useState('');
  const [nqOptBEn, setNqOptBEn] = useState('');
  const [nqOptBHi, setNqOptBHi] = useState('');
  const [nqOptCEn, setNqOptCEn] = useState('');
  const [nqOptCHi, setNqOptCHi] = useState('');
  const [nqOptDEn, setNqOptDEn] = useState('');
  const [nqOptDHi, setNqOptDHi] = useState('');
  const [nqCorrectAns, setNqCorrectAns] = useState<'A' | 'B' | 'C' | 'D'>('A');
  const [nqExpEn, setNqExpEn] = useState('');
  const [nqExpHi, setNqExpHi] = useState('');
  const [nqImageUrl, setNqImageUrl] = useState('');
  const [nqShowOptionImages, setNqShowOptionImages] = useState(false);
  const [nqOptAImg, setNqOptAImg] = useState('');
  const [nqOptBImg, setNqOptBImg] = useState('');
  const [nqOptCImg, setNqOptCImg] = useState('');
  const [nqOptDImg, setNqOptDImg] = useState('');
  const [nqSolImg, setNqSolImg] = useState('');
  const [nqInlineOptImgLetter, setNqInlineOptImgLetter] = useState<'A' | 'B' | 'C' | 'D' | null>(null);
  const [eqInlineOptImgLetter, setEqInlineOptImgLetter] = useState<'A' | 'B' | 'C' | 'D' | null>(null);
  const [savingNewQuestion, setSavingNewQuestion] = useState(false);
  const [nqSuccessBanner, setNqSuccessBanner] = useState<string | null>(null);

  // Inline Pick from Question Bank
  const [bankQuestions, setBankQuestions] = useState<Question[]>([]);
  const [loadingBank, setLoadingBank] = useState(false);
  const [bankSearch, setBankSearch] = useState('');
  const [bankSubjectFilter, setBankSubjectFilter] = useState('all');
  const [bankPickedIds, setBankPickedIds] = useState<string[]>([]);
  const [bankBatchCount, setBankBatchCount] = useState(25);
  const [addingFromBank, setAddingFromBank] = useState(false);

  // Move / Copy Questions Modal
  const [transferMode, setTransferMode] = useState<'move' | 'copy' | null>(null);
  const [targetTransferFileId, setTargetTransferFileId] = useState('');
  const [transferring, setTransferring] = useState(false);

  // Delete Confirmations
  const [folderToDelete, setFolderToDelete] = useState<QuestionFolder | null>(null);
  const [fileToDelete, setFileToDelete] = useState<QuestionFile | null>(null);
  const [deleteOrphanQuestions, setDeleteOrphanQuestions] = useState(false);

  // In-Place Edit Question Modal (Paper Questions tab)
  const [editingQuestion, setEditingQuestion] = useState<Question | null>(null);
  const [eqLangMode, setEqLangMode] = useState<'bilingual' | 'en' | 'hi'>('bilingual');
  const [eqSubjectId, setEqSubjectId] = useState('');
  const [eqDifficulty, setEqDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [eqMarks, setEqMarks] = useState<number>(2);
  const [eqNegMarks, setEqNegMarks] = useState<number>(0.5);
  const [eqQuestionEn, setEqQuestionEn] = useState('');
  const [eqQuestionHi, setEqQuestionHi] = useState('');
  const [eqOptAEn, setEqOptAEn] = useState('');
  const [eqOptAHi, setEqOptAHi] = useState('');
  const [eqOptBEn, setEqOptBEn] = useState('');
  const [eqOptBHi, setEqOptBHi] = useState('');
  const [eqOptCEn, setEqOptCEn] = useState('');
  const [eqOptCHi, setEqOptCHi] = useState('');
  const [eqOptDEn, setEqOptDEn] = useState('');
  const [eqOptDHi, setEqOptDHi] = useState('');
  const [eqCorrectAns, setEqCorrectAns] = useState<'A' | 'B' | 'C' | 'D'>('A');
  const [eqExpEn, setEqExpEn] = useState('');
  const [eqExpHi, setEqExpHi] = useState('');
  const [eqImageUrl, setEqImageUrl] = useState('');
  const [eqOptAImg, setEqOptAImg] = useState('');
  const [eqOptBImg, setEqOptBImg] = useState('');
  const [eqOptCImg, setEqOptCImg] = useState('');
  const [eqOptDImg, setEqOptDImg] = useState('');
  const [eqSolImg, setEqSolImg] = useState('');
  const [eqShowOptionImgs, setEqShowOptionImgs] = useState(false);
  const [savingEditedQuestion, setSavingEditedQuestion] = useState(false);

  const activeFileIdRef = useRef<string | null>(null);
  useEffect(() => {
    activeFileIdRef.current = activeFile?.id || null;
  }, [activeFile?.id]);

  useEffect(() => {
    loadAll();
    const handleCloudHydrated = () => {
      void loadAll();
      const openId = activeFileIdRef.current;
      if (openId) {
        api
          .getVaultFileDetail(openId)
          .then((detailRes) => {
            if (detailRes?.file) {
              setActiveFile(detailRes.file);
              setFileQuestions(Array.isArray(detailRes.questions) ? detailRes.questions : []);
            }
          })
          .catch(() => {});
      }
    };
    window.addEventListener('pariksha:cloud-hydrated', handleCloudHydrated);
    return () => {
      window.removeEventListener('pariksha:cloud-hydrated', handleCloudHydrated);
    };
  }, []);

  const handleConnectGoogleBackup = async () => {
    setSyncingCloudBackup(true);
    try {
      await loginWithGoogle('admin');
      await hydrateLocalDbFromFirestore({ force: true });
      const syncRes = await syncAllLocalDataToFirestore();
      setPaperCloudWarning(null);
      await loadAll();
      if (activeFileIdRef.current) {
        try {
          const detailRes = await api.getVaultFileDetail(activeFileIdRef.current);
          if (detailRes?.file) {
            setActiveFile(detailRes.file);
            setFileQuestions(Array.isArray(detailRes.questions) ? detailRes.questions : []);
          }
        } catch {
          // ignore
        }
      }
      if (syncRes.synced) {
        const examsCount = syncRes.breakdown?.exams || 0;
        const filesCount = syncRes.breakdown?.question_files || 0;
        const questionsCount = syncRes.breakdown?.questions || 0;
        showNotice(
          'success',
          `Google Cloud connected & all papers/exams (${examsCount} exams, ${filesCount} papers, ${questionsCount} questions) backed up permanently!`
        );
      } else {
        showNotice('error', syncRes.error || 'Could not complete cloud backup.');
      }
    } catch (err: any) {
      showNotice('error', err?.message || 'Google Admin sign-in failed.');
    } finally {
      setSyncingCloudBackup(false);
    }
  };

  const showNotice = (type: 'success' | 'error', text: string) => {
    setBanner({ type, text });
    setTimeout(() => {
      setBanner((prev) => (prev?.text === text ? null : prev));
    }, 5000);
  };

  const loadAll = async () => {
    setLoading(true);
    try {
      const [tree, folderList, fileList, subjectList] = await Promise.all([
        api.getPyqHubTree(),
        api.getVaultFolders(),
        api.getVaultFiles(),
        api.getSubjects(),
      ]);
      setCategories(Array.isArray(tree?.categories) ? tree.categories : []);
      setSummaryStats({
        total_categories: tree?.total_categories || 0,
        total_sub_exams: tree?.total_sub_exams || 0,
        total_files: tree?.total_files || 0,
        total_live_files: tree?.total_live_files || 0,
        total_scheduled_files: (tree as any)?.total_scheduled_files || 0,
        total_questions: tree?.total_questions || 0,
      });
      setAllFolders(Array.isArray(folderList) ? folderList : []);
      setAllFiles(Array.isArray(fileList) ? fileList : []);
      setSubjects(Array.isArray(subjectList) ? subjectList : []);
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to load PYQ Exam Explorer.');
    } finally {
      setLoading(false);
    }
  };

  const selectedCategory = useMemo(
    () => categories.find((c) => c.id === selectedCategoryId) || null,
    [categories, selectedCategoryId]
  );

  const selectedSubExam = useMemo(() => {
    if (!selectedSubExamId) return null;
    for (const cat of categories) {
      const hit = (cat.subExams || []).find((s) => s.id === selectedSubExamId);
      if (hit) return hit;
    }
    return null;
  }, [categories, selectedSubExamId]);

  const directCategoryFiles = useMemo(() => {
    if (!selectedCategoryId) return [];
    return allFiles.filter((f) => f.folder_id === selectedCategoryId);
  }, [allFiles, selectedCategoryId]);

  const subExamFiles = useMemo(() => {
    if (!selectedSubExamId) return [];
    return allFiles.filter((f) => f.folder_id === selectedSubExamId);
  }, [allFiles, selectedSubExamId]);

  // Distinct years for the currently opened Sub-Exam (merges existing years + standard recent years)
  const subExamYears = useMemo(() => {
    const counts = new Map<string, { total: number; live: number; questions: number }>();
    subExamFiles.forEach((f) => {
      const yr = String(f.pyq_year || '').trim() || 'Other';
      if (!counts.has(yr)) counts.set(yr, { total: 0, live: 0, questions: 0 });
      const entry = counts.get(yr)!;
      entry.total += 1;
      if (f.is_published_to_students) entry.live += 1;
      entry.questions += Number(f.question_count || 0);
    });
    const allYearKeys = new Set<string>([...DEFAULT_YEARS, ...Array.from(counts.keys())]);
    return Array.from(allYearKeys)
      .sort((a, b) => {
        if (a === 'Other') return 1;
        if (b === 'Other') return -1;
        return b.localeCompare(a);
      })
      .map((yr) => ({
        year: yr,
        total: counts.get(yr)?.total || 0,
        live: counts.get(yr)?.live || 0,
        questions: counts.get(yr)?.questions || 0,
      }));
  }, [subExamFiles]);

  const filteredSubExamPapers = useMemo(() => {
    const term = globalSearch.trim().toLowerCase();
    return subExamFiles.filter((f) => {
      const yr = String(f.pyq_year || '').trim() || 'Other';
      if (selectedYear !== 'all' && yr !== selectedYear) return false;
      const effectiveStatus = getEffectivePublishStatus(f);
      if (visibilityFilter === 'published' && effectiveStatus !== 'live') return false;
      if (visibilityFilter === 'scheduled' && effectiveStatus !== 'scheduled') return false;
      if (visibilityFilter === 'hidden' && effectiveStatus !== 'draft') return false;
      if (term) {
        const hay = `${f.name} ${f.exam_date || ''} ${f.shift || ''} ${f.tier || ''} ${f.pyq_year || ''} ${f.original_filename || ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [subExamFiles, selectedYear, visibilityFilter, globalSearch]);

  // Global search results when at Category or Sub-Exam level
  const globalSearchMatches = useMemo(() => {
    const term = globalSearch.trim().toLowerCase();
    if (!term) return { subExams: [] as SubExamNode[], papers: [] as QuestionFile[] };
    const matchedSubExams: SubExamNode[] = [];
    categories.forEach((c) => {
      (c.subExams || []).forEach((s) => {
        if (
          s.name.toLowerCase().includes(term) ||
          (s.description || '').toLowerCase().includes(term) ||
          c.name.toLowerCase().includes(term)
        ) {
          matchedSubExams.push({ ...s, parent_id: c.id });
        }
      });
    });
    const matchedPapers = allFiles.filter((f) => {
      const hay = `${f.name} ${f.folder_name || ''} ${f.parent_folder_name || ''} ${f.exam_date || ''} ${f.shift || ''} ${f.pyq_year || ''} ${f.tier || ''}`.toLowerCase();
      return hay.includes(term);
    });
    return { subExams: matchedSubExams, papers: matchedPapers };
  }, [globalSearch, categories, allFiles]);

  // Auto-generate clean paper name when creating a new date/shift paper
  const buildSuggestedPaperName = (subName: string, year: string, dateStr: string, tier: string, shift: string) => {
    const parts = [subName, tier, year, dateStr, shift].map((s) => String(s || '').trim()).filter(Boolean);
    return parts.join(' · ') || `${subName} PYQ Paper`;
  };

  // ---------------- FOLDER (CATEGORY / SUB-EXAM) HANDLERS ----------------
  const openCreateCategoryModal = () => {
    setEditingFolder(null);
    setFolderParentId(null);
    setFolderNameInput('');
    setFolderDescInput('');
    setFolderColorInput('indigo');
    setFolderDurInput(60);
    setFolderPosInput(2);
    setFolderNegInput(0.5);
    setFolderTotalQInput(100);
    setShowFolderModal(true);
  };

  const openCreateSubExamModal = (parentCategoryId: string) => {
    setEditingFolder(null);
    setFolderParentId(parentCategoryId);
    setFolderNameInput('');
    setFolderDescInput('');
    setFolderColorInput('blue');
    setFolderDurInput(60);
    setFolderPosInput(2);
    setFolderNegInput(0.5);
    setFolderTotalQInput(100);
    setShowFolderModal(true);
  };

  const openEditFolderModal = (folder: QuestionFolder) => {
    setEditingFolder(folder);
    setFolderParentId(folder.parent_id || null);
    setFolderNameInput(folder.name);
    setFolderDescInput(folder.description || '');
    setFolderColorInput(folder.color || 'blue');
    setFolderDurInput(Number(folder.default_duration || 60));
    setFolderPosInput(Number(folder.default_pos_marks ?? 2));
    setFolderNegInput(Number(folder.default_neg_marks ?? 0.5));
    setFolderTotalQInput(Number(folder.default_total_q || 100));
    setShowFolderModal(true);
  };

  const handleSaveFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderNameInput.trim()) return;
    setSavingFolder(true);
    try {
      let saved: QuestionFolder;
      const payload = {
        name: folderNameInput.trim(),
        description: folderDescInput.trim(),
        color: folderColorInput,
        parent_id: folderParentId,
        folder_type: (folderParentId ? 'exam' : 'category') as 'exam' | 'category',
        default_duration: Number(folderDurInput) || 60,
        default_pos_marks: Number(folderPosInput) || 2,
        default_neg_marks: Number(folderNegInput ?? 0.5),
        default_total_q: Number(folderTotalQInput) || 100,
      };
      if (editingFolder) {
        saved = await api.updateVaultFolder(editingFolder.id, payload);
        showNotice('success', `Updated folder "${saved.name}".`);
      } else {
        saved = await api.createVaultFolder(payload);
        showNotice('success', `Created "${saved.name}" ${folderParentId ? 'sub-exam' : 'category'}.`);
      }
      await syncVaultFolderToFirestore(saved);
      setShowFolderModal(false);
      await loadAll();
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to save folder.');
    } finally {
      setSavingFolder(false);
    }
  };

  const handleDeleteFolder = async () => {
    if (!folderToDelete) return;
    try {
      const res = await api.deleteVaultFolder(folderToDelete.id);
      await deleteVaultItemFromFirestore('question_folders', folderToDelete.id);
      if (Array.isArray(res?.moved_folders)) {
        await Promise.all(res.moved_folders.map((mf: any) => syncVaultFolderToFirestore(mf)));
      }
      if (Array.isArray(res?.moved_files)) {
        await Promise.all(
          res.moved_files.map((mfile: any) =>
            syncVaultFileToFirestore(mfile, Array.isArray(mfile?.question_ids) ? mfile.question_ids : undefined)
          )
        );
      }
      if (Array.isArray(res?.synced_exams)) {
        await Promise.all(
          res.synced_exams.map((ex: any) =>
            syncQuestionsAndExamToFirestore({
              exam: ex,
              questionIds: Array.isArray(ex?.question_ids) ? ex.question_ids : undefined,
            })
          )
        );
      }
      if (selectedSubExamId === folderToDelete.id) setSelectedSubExamId(null);
      if (selectedCategoryId === folderToDelete.id) setSelectedCategoryId(null);
      showNotice('success', `Deleted "${folderToDelete.name}". Any papers inside were safely moved.`);
      setFolderToDelete(null);
      await loadAll();
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to delete folder.');
    }
  };

  // ---------------- PAPER (YEAR + DATE + SHIFT) HANDLERS ----------------
  const openCreatePaperModal = (prefillYear?: string, prefillFolder?: QuestionFolder) => {
    const fallbackSub = categories[0]?.subExams?.[0] || categories[0] || allFolders[0] || null;
    const targetFolder = prefillFolder || selectedSubExam || selectedCategory || fallbackSub;
    const subName = targetFolder?.name || 'SSC CGL';
    const yr = prefillYear && prefillYear !== 'all' && prefillYear !== 'Other' ? prefillYear : '2024';
    const tier = 'Tier-I';
    const shift = 'Shift 1 (Morning)';

    setEditingPaper(null);
    setPaperFolderId(targetFolder?.id || 'fld_ssc_cgl');
    setPaperYearInput(yr);
    setPaperDateInput('');
    setPaperTierInput(tier);
    setPaperShiftInput(shift);
    setPaperNameInput(buildSuggestedPaperName(subName, yr, '', tier, shift));
    setPaperDescInput(`${subName} official previous year paper`);
    setPaperDurInput(Number(targetFolder?.default_duration || 60));
    setPaperPosInput(Number(targetFolder?.default_pos_marks ?? 2));
    setPaperNegInput(Number(targetFolder?.default_neg_marks ?? 0.5));
    const defaultTotalQ = Number(targetFolder?.default_total_q || 0);
    const defaultPos = Number(targetFolder?.default_pos_marks ?? 2);
    setPaperTotalMarksInput(defaultTotalQ > 0 ? String(defaultTotalQ * defaultPos) : '');
    setPaperPublishStatusInput('draft');
    setPaperStartDatetimeInput('');
    setPaperEndDatetimeInput('');
    setPaperLangInput('bilingual');
    setShowPaperModal(true);
  };

  const openEditPaperModal = (file: QuestionFile) => {
    setEditingPaper(file);
    setPaperFolderId(file.folder_id);
    setPaperNameInput(file.name);
    setPaperYearInput(file.pyq_year || '2024');
    setPaperDateInput(file.exam_date || '');
    setPaperTierInput(file.tier || '');
    setPaperShiftInput(file.shift || '');
    setPaperDescInput(file.description || '');
    setPaperDurInput(Number(file.duration_minutes || 60));
    setPaperPosInput(Number(file.positive_marks ?? 2));
    setPaperNegInput(Number(file.negative_marks ?? 0.5));
    setPaperTotalMarksInput(
      file.total_marks !== undefined && file.total_marks !== null && Number(file.total_marks) > 0
        ? String(file.total_marks)
        : ''
    );
    setPaperPublishStatusInput(getEffectivePublishStatus(file));
    setPaperStartDatetimeInput(toDatetimeLocalInput(file.start_datetime));
    setPaperEndDatetimeInput(toDatetimeLocalInput(file.end_datetime));
    setPaperLangInput(file.language_mode || 'bilingual');
    setShowPaperModal(true);
  };

  const handleSavePaper = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paperNameInput.trim()) return;
    if (paperPublishStatusInput === 'scheduled' && !paperStartDatetimeInput) {
      showNotice('error', 'Please select a Publish Date & Time when scheduling a paper.');
      return;
    }
    setSavingPaper(true);
    try {
      const targetSub = allFolders.find((f) => f.id === paperFolderId);
      const parsedTotalMarks = Number(paperTotalMarksInput);
      const payload = {
        folder_id: paperFolderId,
        name: paperNameInput.trim(),
        exam_name: targetSub?.name || selectedSubExam?.name || selectedCategory?.name,
        pyq_year: paperYearInput.trim() || undefined,
        exam_date: paperDateInput.trim() || undefined,
        tier: paperTierInput.trim() || undefined,
        shift: paperShiftInput.trim() || undefined,
        description: paperDescInput.trim(),
        duration_minutes: Number(paperDurInput) || 60,
        positive_marks: Number(paperPosInput) || 2,
        negative_marks: Number(paperNegInput ?? 0),
        total_marks: Number.isFinite(parsedTotalMarks) && parsedTotalMarks > 0 ? parsedTotalMarks : null,
        publish_status: paperPublishStatusInput,
        start_datetime: fromDatetimeLocalInput(paperStartDatetimeInput) || null,
        end_datetime: fromDatetimeLocalInput(paperEndDatetimeInput) || null,
        language_mode: paperLangInput,
      };

      if (editingPaper) {
        const res = await api.updateVaultFile(editingPaper.id, payload);
        const fileSyncRes = await syncVaultFileToFirestore(
          res.file,
          Array.isArray(res.file?.question_ids) ? res.file.question_ids : undefined
        );
        const examSyncRes = res.exam
          ? await syncQuestionsAndExamToFirestore({
              exam: res.exam,
              questionIds: Array.isArray(res.exam?.question_ids) ? res.exam.question_ids : undefined,
            })
          : null;
        if (fileSyncRes.skippedAuth || examSyncRes?.skippedAuth) {
          setPaperCloudWarning(
            'Saved locally only — Firebase Cloud backup was skipped because Google Admin is not signed in. Click "Connect Google & Back Up to Cloud" so this paper stays saved after restart.'
          );
        } else {
          setPaperCloudWarning(null);
        }
        if (activeFile?.id === editingPaper.id) {
          setActiveFile(res.file);
          setUploadTotalMarksInput(res.file.total_marks ? String(res.file.total_marks) : '');
          setUploadPublishStatusInput(getEffectivePublishStatus(res.file));
          setUploadStartDatetimeInput(toDatetimeLocalInput(res.file.start_datetime));
          setUploadEndDatetimeInput(toDatetimeLocalInput(res.file.end_datetime));
        }
        showNotice('success', `Updated paper "${res.file.name}".`);
      } else {
        const res = await api.createVaultFile(payload);
        await syncVaultFolderToFirestore(res.folder);
        const fileSyncRes = await syncVaultFileToFirestore(
          res.file,
          Array.isArray(res.file?.question_ids) ? res.file.question_ids : undefined
        );
        if (fileSyncRes.skippedAuth) {
          setPaperCloudWarning(
            'Saved locally only — Firebase Cloud backup was skipped because Google Admin is not signed in. Click "Connect Google & Back Up to Cloud" so this paper stays saved after restart.'
          );
        } else {
          setPaperCloudWarning(null);
        }
        if (targetSub?.parent_id) {
          setSelectedCategoryId(targetSub.parent_id);
          setSelectedSubExamId(targetSub.id);
        } else if (targetSub) {
          setSelectedCategoryId(targetSub.id);
          setSelectedSubExamId(null);
        }
        if (paperYearInput.trim()) setSelectedYear(paperYearInput.trim());
        showNotice(
          'success',
          `Created "${res.file.name}" as Draft. Upload your questions below with Total Marks & Schedule options!`
        );
        setActiveFile(res.file);
        setFileQuestions([]);
        setPaperUploadFile(null);
        setPaperUploadPreview(null);
        setPaperUploadSummary(null);
        setPaperUploadErrors([]);
        setPaperUploadSuccessMsg(null);
        setNqSuccessBanner(null);
        setNqSubjectId(subjects[0]?.id || '');
        setNqMarks(Number(res.file.positive_marks || 2));
        setNqNegMarks(Number(res.file.negative_marks ?? 0.5));
        setNqLanguageMode(res.file.language_mode === 'en' || res.file.language_mode === 'hi' ? res.file.language_mode : 'bilingual');
        setUploadTotalMarksInput(
          res.file.total_marks ? String(res.file.total_marks) : paperTotalMarksInput
        );
        setUploadPublishStatusInput(paperPublishStatusInput);
        setUploadStartDatetimeInput(paperStartDatetimeInput);
        setUploadEndDatetimeInput(paperEndDatetimeInput);
        setPaperWorkspaceTab('upload');
      }

      setShowPaperModal(false);
      await loadAll();
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to save PYQ paper.');
    } finally {
      setSavingPaper(false);
    }
  };

  const handleReassignPaper = async () => {
    if (!paperToReassign || !reassignTargetFolderId) return;
    setReassigning(true);
    try {
      const targetFolder = allFolders.find((f) => f.id === reassignTargetFolderId);
      const res = await api.updateVaultFile(paperToReassign.id, {
        folder_id: reassignTargetFolderId,
        exam_name: targetFolder?.name || paperToReassign.exam_name,
      });
      await syncVaultFileToFirestore(
        res.file,
        Array.isArray(res.file?.question_ids) ? res.file.question_ids : undefined
      );
      if (res.exam) {
        await syncQuestionsAndExamToFirestore({
          exam: res.exam,
          questionIds: Array.isArray(res.exam?.question_ids) ? res.exam.question_ids : undefined,
        });
      }
      showNotice('success', `Moved "${paperToReassign.name}" into ${targetFolder?.name || 'selected sub-exam'}.`);
      setPaperToReassign(null);
      setReassignTargetFolderId('');
      await loadAll();
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to move paper.');
    } finally {
      setReassigning(false);
    }
  };

  const openScheduleModal = (file: QuestionFile) => {
    setScheduleModalFile(file);
    const currentStatus = getEffectivePublishStatus(file);
    setScheduleModalStatus(currentStatus);
    setScheduleModalStart(toDatetimeLocalInput(file.start_datetime));
    setScheduleModalEnd(toDatetimeLocalInput(file.end_datetime));
    setScheduleModalTotalMarks(
      file.total_marks !== undefined && file.total_marks !== null && Number(file.total_marks) > 0
        ? String(file.total_marks)
        : ''
    );
  };

  const handleSubmitScheduleModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scheduleModalFile) return;
    if (scheduleModalStatus === 'scheduled' && !scheduleModalStart) {
      showNotice('error', 'Please choose a Publish Date & Time to schedule this paper.');
      return;
    }
    setTogglingFileId(scheduleModalFile.id);
    try {
      const parsedMarks = Number(scheduleModalTotalMarks);
      const res = await api.togglePublishVaultFile(scheduleModalFile.id, {
        publish_status: scheduleModalStatus,
        start_datetime: fromDatetimeLocalInput(scheduleModalStart) || null,
        end_datetime: fromDatetimeLocalInput(scheduleModalEnd) || null,
        total_marks: Number.isFinite(parsedMarks) && parsedMarks > 0 ? parsedMarks : null,
      });
      const fileSyncRes = await syncVaultFileToFirestore(
        res.file,
        Array.isArray(res.question_ids) ? res.question_ids : undefined
      );
      let cloudNote = '';
      let skippedCloud = fileSyncRes.skippedAuth;
      if (res.exam) {
        const fbSync = await syncQuestionsAndExamToFirestore({
          exam: res.exam,
          questions: Array.isArray(res.questions) ? res.questions : undefined,
          questionIds: Array.isArray(res.question_ids) ? res.question_ids : undefined,
        });
        if (fbSync.skippedAuth) {
          skippedCloud = true;
        } else if (!fbSync.synced && fbSync.error) {
          cloudNote = ` (Cloud sync note: ${fbSync.error})`;
        }
      }
      if (skippedCloud) {
        setPaperCloudWarning(
          'Saved locally only — Firebase Cloud backup was skipped because Google Admin is not signed in. Click "Connect Google & Back Up to Cloud" so this paper stays saved after restart.'
        );
        cloudNote = ' (Sign in with Google Admin to sync to Firebase Cloud)';
      } else {
        setPaperCloudWarning(null);
      }
      showNotice('success', `${res.message}${cloudNote}`);
      if (activeFile?.id === scheduleModalFile.id) {
        setActiveFile(res.file);
        setUploadTotalMarksInput(res.file.total_marks ? String(res.file.total_marks) : '');
        setUploadPublishStatusInput(getEffectivePublishStatus(res.file));
        setUploadStartDatetimeInput(toDatetimeLocalInput(res.file.start_datetime));
        setUploadEndDatetimeInput(toDatetimeLocalInput(res.file.end_datetime));
      }
      setScheduleModalFile(null);
      await loadAll();
    } catch (err: any) {
      showNotice('error', err.message || 'Could not update paper publish status.');
    } finally {
      setTogglingFileId(null);
    }
  };

  const handleDuplicateFile = async (file: QuestionFile) => {
    try {
      const created = await api.duplicateVaultFile(file.id);
      const dupSync = await syncVaultFileToFirestore(
        created,
        Array.isArray(created?.question_ids) ? created.question_ids : undefined
      );
      if (dupSync.skippedAuth) {
        setPaperCloudWarning(
          'Duplicated locally only — Firebase Cloud backup was skipped because Google Admin is not signed in. Click "Connect Google & Back Up to Cloud" so this paper stays saved after restart.'
        );
      }
      showNotice('success', `Created copy "${created.name}".`);
      await loadAll();
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to duplicate paper.');
    }
  };

  const handleDeleteFile = async () => {
    if (!fileToDelete) return;
    try {
      const res = await api.deleteVaultFile(fileToDelete.id, deleteOrphanQuestions);
      await deleteVaultItemFromFirestore('question_files', fileToDelete.id);
      if (res?.draft_exam) {
        await syncQuestionsAndExamToFirestore({ exam: res.draft_exam });
      }
      if (Array.isArray(res?.deleted_question_ids) && res.deleted_question_ids.length > 0) {
        await batchDeleteQuestionsFromFirestore(res.deleted_question_ids);
      }
      if (activeFile?.id === fileToDelete.id) {
        setActiveFile(null);
        setFileQuestions([]);
      }
      showNotice('success', `Deleted paper "${fileToDelete.name}".`);
      setFileToDelete(null);
      setDeleteOrphanQuestions(false);
      await loadAll();
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to delete paper.');
    }
  };

  // ---------------- OPEN PAPER QUESTION ARRANGEMENT & IN-PLACE UPLOAD ----------------
  const openPaperDetail = async (
    file: QuestionFile,
    initialTab?: 'questions' | 'upload' | 'quick-add' | 'bank'
  ) => {
    // Also sync breadcrumbs if opened from global search
    if (file.parent_folder_id) {
      setSelectedCategoryId(file.parent_folder_id);
      setSelectedSubExamId(file.folder_id);
    } else if (file.folder_id) {
      const folderObj = allFolders.find((f) => f.id === file.folder_id);
      if (folderObj?.parent_id) {
        setSelectedCategoryId(folderObj.parent_id);
        setSelectedSubExamId(folderObj.id);
      } else {
        setSelectedCategoryId(file.folder_id);
        setSelectedSubExamId(null);
      }
    }
    setLoadingFileDetail(true);
    setSelectedQuestionIds([]);
    setFileSearchTerm('');
    setFileSubjectFilter('all');
    setOrderDirty(false);
    setPaperUploadErrors([]);
    setPaperUploadPreview(null);
    setPaperUploadSummary(null);
    setPaperUploadFile(null);
    setPaperUploadSuccessMsg(null);
    setNqSuccessBanner(null);
    if (!nqSubjectId && subjects[0]?.id) setNqSubjectId(subjects[0].id);
    setNqMarks(Number(file.positive_marks || 2));
    setNqNegMarks(Number(file.negative_marks ?? 0.5));
    setNqLanguageMode(file.language_mode === 'en' || file.language_mode === 'hi' ? file.language_mode : 'bilingual');
    setUploadTotalMarksInput(
      file.total_marks !== undefined && file.total_marks !== null && Number(file.total_marks) > 0
        ? String(file.total_marks)
        : ''
    );
    setUploadPublishStatusInput(getEffectivePublishStatus(file));
    setUploadStartDatetimeInput(toDatetimeLocalInput(file.start_datetime));
    setUploadEndDatetimeInput(toDatetimeLocalInput(file.end_datetime));
    if (initialTab) {
      setPaperWorkspaceTab(initialTab);
      if (initialTab === 'bank') void ensureBankLoaded();
    } else {
      setPaperWorkspaceTab('questions');
    }
    try {
      const res = await api.getVaultFileDetail(file.id);
      setActiveFile(res.file);
      setUploadTotalMarksInput(
        res.file.total_marks !== undefined && res.file.total_marks !== null && Number(res.file.total_marks) > 0
          ? String(res.file.total_marks)
          : ''
      );
      setUploadPublishStatusInput(getEffectivePublishStatus(res.file));
      setUploadStartDatetimeInput(toDatetimeLocalInput(res.file.start_datetime));
      setUploadEndDatetimeInput(toDatetimeLocalInput(res.file.end_datetime));
      const loadedQs = Array.isArray(res.questions) ? res.questions : [];
      setFileQuestions(loadedQs);
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to load questions inside this paper.');
    } finally {
      setLoadingFileDetail(false);
    }
  };

  const filteredFileQuestions = useMemo(() => {
    const term = fileSearchTerm.trim().toLowerCase();
    return fileQuestions.filter((q) => {
      if (fileSubjectFilter !== 'all' && q.subject_id !== fileSubjectFilter) return false;
      if (term) {
        const hay = `${q.question_en || ''} ${q.question_hi || ''} ${q.question_id_code || ''} ${q.subject_name || ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [fileQuestions, fileSearchTerm, fileSubjectFilter]);

  const moveQuestionInOrder = (questionId: string, direction: 'up' | 'down') => {
    setFileQuestions((prev) => {
      const idx = prev.findIndex((q) => q.id === questionId);
      if (idx === -1) return prev;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, moved);
      return copy;
    });
    setOrderDirty(true);
  };

  const handleSaveQuestionOrder = async () => {
    if (!activeFile) return;
    setSavingOrder(true);
    try {
      const orderedIds = fileQuestions.map((q) => q.id);
      const res = await api.reorderVaultFileQuestions(activeFile.id, orderedIds);
      if (res.file) await syncVaultFileToFirestore(res.file, orderedIds);
      if (res.exam) {
        await syncQuestionsAndExamToFirestore({ exam: res.exam, questionIds: orderedIds });
      }
      setOrderDirty(false);
      showNotice('success', 'Question order saved and synced.');
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to save question order.');
    } finally {
      setSavingOrder(false);
    }
  };

  const handleRemoveSingleQuestion = async (questionId: string) => {
    if (!activeFile) return;
    try {
      const res = await api.removeQuestionFromVaultFile(activeFile.id, questionId);
      const remaining = fileQuestions.filter((q) => q.id !== questionId);
      const remainingIds = Array.isArray(res.question_ids) ? res.question_ids : remaining.map((q) => q.id);
      setFileQuestions(remaining);
      setSelectedQuestionIds((prev) => prev.filter((id) => id !== questionId));
      setActiveFile(res.file || ((prev) => (prev ? { ...prev, question_count: remaining.length } : prev)));
      if (res.file) await syncVaultFileToFirestore(res.file, remainingIds);
      if (res.exam) {
        await syncQuestionsAndExamToFirestore({
          exam: res.exam,
          questionIds: remainingIds,
        });
      }
      await loadAll();
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to remove question.');
    }
  };

  const handleTransferQuestions = async () => {
    if (!activeFile || !transferMode || !targetTransferFileId || selectedQuestionIds.length === 0) return;
    setTransferring(true);
    try {
      const res = await api.transferVaultFileQuestions(activeFile.id, {
        target_file_id: targetTransferFileId,
        question_ids: selectedQuestionIds,
        mode: transferMode,
      });
      if (res?.source_file) {
        await syncVaultFileToFirestore(
          res.source_file,
          Array.isArray(res.source_question_ids) ? res.source_question_ids : undefined
        );
      }
      if (res?.target_file) {
        await syncVaultFileToFirestore(
          res.target_file,
          Array.isArray(res.target_question_ids) ? res.target_question_ids : undefined
        );
      }
      if (res?.source_exam) {
        await syncQuestionsAndExamToFirestore({
          exam: res.source_exam,
          questionIds: Array.isArray(res.source_question_ids) ? res.source_question_ids : undefined,
        });
      }
      if (res?.target_exam) {
        await syncQuestionsAndExamToFirestore({
          exam: res.target_exam,
          questionIds: Array.isArray(res.target_question_ids) ? res.target_question_ids : undefined,
        });
      }
      const destFile = allFiles.find((f) => f.id === targetTransferFileId);
      showNotice(
        'success',
        `${selectedQuestionIds.length} question(s) ${transferMode === 'move' ? 'moved' : 'copied'} to "${destFile?.name || 'selected paper'}".`
      );
      setTransferMode(null);
      setTargetTransferFileId('');
      setSelectedQuestionIds([]);
      await Promise.all([openPaperDetail(activeFile), loadAll()]);
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to transfer questions.');
    } finally {
      setTransferring(false);
    }
  };

  const openEditQuestionModal = (q: Question) => {
    setEditingQuestion(q);
    const mode = q.language_mode === 'en' || q.language_mode === 'hi' ? q.language_mode : 'bilingual';
    setEqLangMode(mode);
    setEqSubjectId(q.subject_id || subjects[0]?.id || '');
    setEqDifficulty((q.difficulty as any) || 'medium');
    setEqMarks(Number(q.marks ?? 2));
    setEqNegMarks(Number(q.negative_marks ?? 0.5));
    setEqQuestionEn(q.question_en || '');
    setEqQuestionHi(q.question_hi || '');
    setEqOptAEn(q.option_a_en || '');
    setEqOptAHi(q.option_a_hi || '');
    setEqOptBEn(q.option_b_en || '');
    setEqOptBHi(q.option_b_hi || '');
    setEqOptCEn(q.option_c_en || '');
    setEqOptCHi(q.option_c_hi || '');
    setEqOptDEn(q.option_d_en || '');
    setEqOptDHi(q.option_d_hi || '');
    setEqCorrectAns((['A', 'B', 'C', 'D'].includes(String(q.correct_answer || '').toUpperCase())
      ? String(q.correct_answer).toUpperCase()
      : 'A') as 'A' | 'B' | 'C' | 'D');
    setEqExpEn(q.explanation_en || q.explanation || '');
    setEqExpHi(q.explanation_hi || '');
    setEqImageUrl(q.image_url || '');
    setEqOptAImg(q.option_a_image_url || '');
    setEqOptBImg(q.option_b_image_url || '');
    setEqOptCImg(q.option_c_image_url || '');
    setEqOptDImg(q.option_d_image_url || '');
    setEqSolImg(q.solution_image_url || '');
    setEqShowOptionImgs(Boolean(q.option_a_image_url || q.option_b_image_url || q.option_c_image_url || q.option_d_image_url || q.solution_image_url));
  };

  const handleSaveEditedQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingQuestion) return;
    if (!eqQuestionEn.trim() && !eqQuestionHi.trim() && !eqImageUrl.trim()) {
      showNotice('error', 'Please enter question text or upload a question diagram.');
      return;
    }
    const optChecks = [
      { key: 'A', ok: Boolean(eqOptAEn.trim() || eqOptAHi.trim() || eqOptAImg.trim()) },
      { key: 'B', ok: Boolean(eqOptBEn.trim() || eqOptBHi.trim() || eqOptBImg.trim()) },
      { key: 'C', ok: Boolean(eqOptCEn.trim() || eqOptCHi.trim() || eqOptCImg.trim()) },
      { key: 'D', ok: Boolean(eqOptDEn.trim() || eqOptDHi.trim() || eqOptDImg.trim()) },
    ];
    const missingOpts = optChecks.filter((o) => !o.ok).map((o) => o.key);
    if (missingOpts.length > 0) {
      showNotice('error', `Please enter text or upload an image for Option ${missingOpts.join(', ')}.`);
      return;
    }
    setSavingEditedQuestion(true);
    try {
      const updated = await api.updateQuestion(editingQuestion.id, {
        subject_id: eqSubjectId || editingQuestion.subject_id,
        language_mode: eqLangMode,
        difficulty: eqDifficulty,
        marks: Number(eqMarks) || 1,
        negative_marks: Number(eqNegMarks ?? 0),
        question_en: eqQuestionEn.trim() || eqQuestionHi.trim(),
        question_hi: eqQuestionHi.trim(),
        option_a_en: eqOptAEn.trim() || eqOptAHi.trim(),
        option_a_hi: eqOptAHi.trim(),
        option_b_en: eqOptBEn.trim() || eqOptBHi.trim(),
        option_b_hi: eqOptBHi.trim(),
        option_c_en: eqOptCEn.trim() || eqOptCHi.trim(),
        option_c_hi: eqOptCHi.trim(),
        option_d_en: eqOptDEn.trim() || eqOptDHi.trim(),
        option_d_hi: eqOptDHi.trim(),
        correct_answer: eqCorrectAns,
        explanation: eqExpEn.trim() || eqExpHi.trim(),
        explanation_en: eqExpEn.trim(),
        explanation_hi: eqExpHi.trim(),
        image_url: eqImageUrl.trim(),
        option_a_image_url: eqOptAImg.trim(),
        option_b_image_url: eqOptBImg.trim(),
        option_c_image_url: eqOptCImg.trim(),
        option_d_image_url: eqOptDImg.trim(),
        solution_image_url: eqSolImg.trim(),
      });
      await syncSingleQuestionToFirestore(updated);
      setFileQuestions((prev) => prev.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)));
      showNotice('success', `Updated question ${updated.question_id_code || ''} & synced to cloud.`);
      setEditingQuestion(null);
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to update question.');
    } finally {
      setSavingEditedQuestion(false);
    }
  };

  // ---------------- IN-PLACE UPLOAD (CSV / EXCEL / PDF) INSIDE PAPER ----------------
  const processPaperUploadFile = async (file: File) => {
    if (!activeFile) return;
    setPaperUploadFile(file);
    setPaperUploadErrors([]);
    setPaperUploadPreview(null);
    setPaperUploadSummary(null);
    setPaperUploadSuccessMsg(null);
    setPaperUploadValidating(true);

    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
        if (file.size > 25 * 1024 * 1024) {
          setPaperUploadErrors([{ row: 0, reason: 'PDF exceeds 25 MB limit. Split or upload smaller PDF.' }]);
          return;
        }
        const b64 = await fileToCleanBase64(file);
        const res = await api.uploadPdfQuestions({
          pdf_base64: b64,
          exam_hint: activeFile.exam_name || activeFile.folder_name || undefined,
          year_hint: activeFile.pyq_year || undefined,
          shift_hint: activeFile.shift || undefined,
          language_mode: activeFile.language_mode || 'bilingual',
        });
        const extracted = Array.isArray(res?.questions) ? res.questions : [];
        if (extracted.length === 0) {
          setPaperUploadErrors([{ row: 0, reason: 'No questions could be extracted from this PDF. Ensure text/scans are legible.' }]);
          return;
        }
        setPaperUploadPreview(extracted);
        setPaperUploadSummary({
          totalRows: extracted.length,
          validCount: extracted.length,
          existingMatchCount: 0,
          mode: 'pdf',
          pdfQuestions: extracted,
        });
        return;
      }

      const rows = await parseSpreadsheetFile(file);
      if (rows.length === 0) {
        setPaperUploadErrors([{ row: 0, reason: 'The uploaded file contains no data rows.' }]);
        return;
      }

      const res = await api.bulkUploadQuestions(rows, false, {
        file_id: activeFile.id,
        exam_id: activeFile.published_exam_id || undefined,
        subject_id: nqSubjectId || undefined,
        attach_existing: true,
      });

      const validCount = Number(res.validCount || 0);
      const existingMatchCount = Number(res.existingMatchCount || 0);
      if (validCount + existingMatchCount > 0) {
        setPaperUploadPreview(rows);
      }
      setPaperUploadSummary({
        totalRows: res.totalRows ?? rows.length,
        validCount,
        existingMatchCount,
        mode: 'spreadsheet',
      });
      setPaperUploadErrors(res.errors || []);
    } catch (err: any) {
      setPaperUploadErrors([{ row: 0, reason: err.message || 'Failed to parse uploaded file.' }]);
    } finally {
      setPaperUploadValidating(false);
      if (paperUploadInputRef.current) paperUploadInputRef.current.value = '';
    }
  };

  const handlePaperUploadFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processPaperUploadFile(file);
  };

  const handleCommitUploadToPaper = async () => {
    if (!activeFile || !paperUploadPreview || paperUploadPreview.length === 0) return;
    if (uploadPublishStatusInput === 'scheduled' && !uploadStartDatetimeInput) {
      setPaperUploadErrors([{ row: 0, reason: 'Please choose a Publish Date & Time when Scheduling this paper.' }]);
      showNotice('error', 'Please select a Publish Date & Time before uploading as Scheduled.');
      return;
    }
    setPaperUploadImporting(true);
    setPaperUploadSuccessMsg(null);
    try {
      let savedIds: string[] = [];
      let syncedExam: any = null;
      let syncedQuestions: any[] = [];
      let vaultFolder: any = null;
      let vaultFile: any = null;
      let successText = '';

      let syncedVaultQuestionIds: string[] | undefined = undefined;
      const paperExamLabel = activeFile.exam_name || activeFile.folder_name || undefined;
      const parsedTotalMarks = Number(uploadTotalMarksInput);
      const explicitTotalMarks = Number.isFinite(parsedTotalMarks) && parsedTotalMarks > 0 ? parsedTotalMarks : undefined;
      const startIso = fromDatetimeLocalInput(uploadStartDatetimeInput);
      const endIso = fromDatetimeLocalInput(uploadEndDatetimeInput);

      if (paperUploadSummary?.mode === 'pdf' && paperUploadSummary.pdfQuestions?.length) {
        const saveRes = await api.savePyqQuestions({
          questions: paperUploadSummary.pdfQuestions,
          exam_category: paperExamLabel,
          pyq_year: activeFile.pyq_year || undefined,
          exam_date: activeFile.exam_date || undefined,
          shift: activeFile.shift || undefined,
          tier: activeFile.tier || undefined,
          source_type: 'official_pyq',
          folder_id: activeFile.folder_id,
          folder_name: activeFile.folder_name || undefined,
          file_id: activeFile.id,
          file_name: activeFile.name,
          original_filename: paperUploadFile?.name || undefined,
          total_marks: explicitTotalMarks,
          publish_status: uploadPublishStatusInput,
          start_datetime: startIso,
          end_datetime: endIso,
        });
        savedIds = Array.isArray(saveRes.question_ids) ? saveRes.question_ids : [];
        syncedQuestions = Array.isArray(saveRes.questions) ? saveRes.questions : [];
        syncedExam = saveRes.exam || null;
        vaultFolder = saveRes.vault_folder || null;
        vaultFile = saveRes.vault_file || null;
        syncedVaultQuestionIds = Array.isArray(saveRes.vault_question_ids) ? saveRes.vault_question_ids : undefined;
        const statusDesc =
          uploadPublishStatusInput === 'live'
            ? 'and published LIVE on Student Portal'
            : uploadPublishStatusInput === 'scheduled'
            ? `and scheduled for ${formatScheduleLabel(startIso)}`
            : '(saved as Draft)';
        successText = `Success! ${savedIds.length} PDF question(s) extracted and saved into "${activeFile.name}" ${statusDesc}.`;
      } else {
        let rowsToUpload = paperUploadPreview;
        if (hasGoogleDriveToken() || hasEmbeddedDiagramsInRows(paperUploadPreview)) {
          setPaperDriveSyncProgress('Uploading question diagrams to Gmail Drive...');
          const defaultSubName = subjects.find((s) => s.id === nqSubjectId)?.name;
          const driveRes = await resolveDiagramUrlsForBulkRows(paperUploadPreview, {
            examName: paperExamLabel,
            resolveSubjectName: (row) => row.subject_name || row.subject || defaultSubName,
            autoConnect: true,
            onProgress: (done, total) => {
              setPaperDriveSyncProgress(`Uploading diagrams to Gmail Drive (${done}/${total})...`);
            },
          });
          rowsToUpload = driveRes.rows;
          setPaperDriveSyncProgress(null);
        }

        const res = await api.bulkUploadQuestions(rowsToUpload, true, {
          file_id: activeFile.id,
          folder_id: activeFile.folder_id,
          folder_name: activeFile.folder_name || undefined,
          file_name: activeFile.name,
          exam_id: activeFile.published_exam_id || undefined,
          language_mode: activeFile.language_mode || 'bilingual',
          source_type: 'official_pyq',
          source_exam: paperExamLabel,
          source_year: activeFile.pyq_year || undefined,
          exam_date: activeFile.exam_date || undefined,
          shift: activeFile.shift || undefined,
          tier: activeFile.tier || undefined,
          original_filename: paperUploadFile?.name || undefined,
          attach_existing: true,
          total_marks: explicitTotalMarks,
          publish_status: uploadPublishStatusInput,
          start_datetime: startIso,
          end_datetime: endIso,
        });

        savedIds = Array.from(
          new Set([
            ...(Array.isArray(res.imported_question_ids) ? res.imported_question_ids : []),
            ...(Array.isArray(res.matched_existing_ids) ? res.matched_existing_ids : []),
          ])
        );
        syncedExam = res.exam || null;
        syncedQuestions = Array.isArray(res.questions) ? res.questions : [];
        vaultFolder = res.vault_folder || null;
        vaultFile = res.vault_file || null;
        syncedVaultQuestionIds = Array.isArray(res.vault_question_ids) ? res.vault_question_ids : undefined;
        const statusDesc =
          uploadPublishStatusInput === 'live'
            ? '— now LIVE on Student Portal'
            : uploadPublishStatusInput === 'scheduled'
            ? `— scheduled for ${formatScheduleLabel(startIso)}`
            : '— saved as Draft';
        successText = `Success! ${savedIds.length || res.importedCount || 0} question(s) saved into "${activeFile.name}" (${res.validCount || 0} new, ${res.attachedExistingCount || 0} linked) ${statusDesc}.`;
      }

      const examSyncRes = await syncQuestionsAndExamToFirestore({
        exam: syncedExam,
        questions: syncedQuestions,
        questionIds: syncedVaultQuestionIds || savedIds,
      });
      if (vaultFolder) await syncVaultFolderToFirestore(vaultFolder);
      const fileSyncRes = vaultFile
        ? await syncVaultFileToFirestore(vaultFile, syncedVaultQuestionIds || savedIds)
        : null;
      if (examSyncRes.skippedAuth || fileSyncRes?.skippedAuth) {
        setPaperCloudWarning(
          'Saved locally only — Firebase Cloud backup was skipped because Google Admin is not signed in. Click "Connect Google & Back Up to Cloud" so this paper stays saved after restart.'
        );
      } else {
        setPaperCloudWarning(null);
      }

      const detailRes = await api.getVaultFileDetail(activeFile.id);
      setActiveFile(detailRes.file);
      setFileQuestions(Array.isArray(detailRes.questions) ? detailRes.questions : []);
      await loadAll();

      setPaperUploadSuccessMsg(successText);
      setPaperUploadFile(null);
      setPaperUploadPreview(null);
      setPaperUploadSummary(null);
      setPaperUploadErrors([]);
      setPaperDriveSyncProgress(null);
      if (paperUploadInputRef.current) paperUploadInputRef.current.value = '';
      showNotice('success', successText);
    } catch (err: any) {
      setPaperUploadErrors([{ row: 0, reason: err.message || 'Failed to upload questions into this paper.' }]);
      showNotice('error', err.message || 'Failed to upload questions into this paper.');
    } finally {
      setPaperDriveSyncProgress(null);
      setPaperUploadImporting(false);
    }
  };

  const downloadPaperSampleTemplate = () => {
    const headers = [
      'question_en',
      'question_hi',
      'option_a_en',
      'option_a_hi',
      'option_b_en',
      'option_b_hi',
      'option_c_en',
      'option_c_hi',
      'option_d_en',
      'option_d_hi',
      'correct_answer',
      'subject',
      'difficulty',
      'marks',
      'negative_marks',
      'explanation',
      'image_url',
      'option_a_image_url',
      'option_b_image_url',
      'option_c_image_url',
      'option_d_image_url',
    ];
    const sampleRow = [
      'Which planet is known as the Red Planet?',
      'किस ग्रह को लाल ग्रह के रूप में जाना जाता है?',
      'Venus',
      'शुक्र',
      'Mars',
      'मंगल',
      'Jupiter',
      'बृहस्पति',
      'Saturn',
      'शनि',
      'B',
      subjects[0]?.name || 'General Studies',
      'easy',
      String(activeFile?.positive_marks || 2),
      String(activeFile?.negative_marks ?? 0.5),
      'Mars appears red due to iron oxide on its surface.',
      '',
      '',
      '',
      '',
      '',
    ];
    const csvContent = [headers.join(','), sampleRow.map((v) => `"${v}"`).join(',')].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', 'pyq_paper_bilingual_template.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // ---------------- IN-PLACE QUICK ADD QUESTION (EN + HI + GMAIL DRIVE DIAGRAM) ----------------
  const handleQuickCreateSubject = async () => {
    const cleanName = nqNewSubjectName.trim();
    if (!cleanName) return;
    setNqCreatingSubject(true);
    try {
      const code = cleanName
        .replace(/[^a-zA-Z0-9]+/g, '')
        .slice(0, 5)
        .toUpperCase() || 'SUB';
      const created = await api.createSubject({ name: cleanName, code });
      const refreshedSubjects = await api.getSubjects();
      setSubjects(Array.isArray(refreshedSubjects) ? refreshedSubjects : []);
      if (created?.id) setNqSubjectId(created.id);
      setNqNewSubjectName('');
      setNqShowNewSubject(false);
      showNotice('success', `Subject "${created.name}" created & selected.`);
    } catch (err: any) {
      showNotice('error', err.message || 'Could not create subject.');
    } finally {
      setNqCreatingSubject(false);
    }
  };

  const switchToQuickAddTab = () => {
    if (!activeFile) return;
    if (!nqSubjectId) setNqSubjectId(subjects[0]?.id || '');
    setNqMarks(Number(activeFile.positive_marks || 2));
    setNqNegMarks(Number(activeFile.negative_marks ?? 0.5));
    setNqLanguageMode(activeFile.language_mode === 'en' || activeFile.language_mode === 'hi' ? activeFile.language_mode : 'bilingual');
    setPaperWorkspaceTab('quick-add');
  };

  const handleSaveNewQuestionToPaper = async (
    e: React.FormEvent,
    nextAction: 'next' | 'questions' = 'next'
  ) => {
    e.preventDefault();
    if (!activeFile) return;

    const hasEnQ = Boolean(nqQuestionEn.trim());
    const hasHiQ = Boolean(nqQuestionHi.trim());
    const hasImgQ = Boolean(nqImageUrl.trim());
    if (!hasEnQ && !hasHiQ && !hasImgQ) {
      showNotice('error', 'Please enter question text (English/Hindi) or upload a question diagram.');
      return;
    }

    const hasOptA = Boolean(nqOptAEn.trim() || nqOptAHi.trim() || nqOptAImg.trim());
    const hasOptB = Boolean(nqOptBEn.trim() || nqOptBHi.trim() || nqOptBImg.trim());
    const hasOptC = Boolean(nqOptCEn.trim() || nqOptCHi.trim() || nqOptCImg.trim());
    const hasOptD = Boolean(nqOptDEn.trim() || nqOptDHi.trim() || nqOptDImg.trim());
    if (!hasOptA || !hasOptB || !hasOptC || !hasOptD) {
      showNotice('error', 'Please enter text OR upload an image/diagram for all 4 options (A, B, C, D).');
      return;
    }

    setSavingNewQuestion(true);
    setNqSuccessBanner(null);
    try {
      const targetSubId = nqSubjectId || subjects[0]?.id;
      const subObj = subjects.find((s) => s.id === targetSubId);
      const created = await api.createQuestion({
        subject_id: targetSubId || undefined,
        subject_name: subObj?.name || 'General Studies',
        question_en: nqQuestionEn.trim() || nqQuestionHi.trim(),
        question_hi: nqQuestionHi.trim(),
        option_a_en: nqOptAEn.trim() || nqOptAHi.trim(),
        option_a_hi: nqOptAHi.trim(),
        option_b_en: nqOptBEn.trim() || nqOptBHi.trim(),
        option_b_hi: nqOptBHi.trim(),
        option_c_en: nqOptCEn.trim() || nqOptCHi.trim(),
        option_c_hi: nqOptCHi.trim(),
        option_d_en: nqOptDEn.trim() || nqOptDHi.trim(),
        option_d_hi: nqOptDHi.trim(),
        correct_answer: nqCorrectAns,
        difficulty: nqDifficulty,
        marks: Number(nqMarks) || 2,
        negative_marks: Number(nqNegMarks ?? 0.5),
        explanation: nqExpEn.trim() || nqExpHi.trim(),
        explanation_en: nqExpEn.trim(),
        explanation_hi: nqExpHi.trim(),
        image_url: nqImageUrl.trim() || undefined,
        option_a_image_url: nqOptAImg.trim() || undefined,
        option_b_image_url: nqOptBImg.trim() || undefined,
        option_c_image_url: nqOptCImg.trim() || undefined,
        option_d_image_url: nqOptDImg.trim() || undefined,
        solution_image_url: nqSolImg.trim() || undefined,
        source_type: 'official_pyq',
        language_mode: nqLanguageMode,
        exam_category: activeFile.parent_folder_name || activeFile.folder_name || undefined,
        source_exam: activeFile.exam_name || activeFile.folder_name || undefined,
        pyq_year: activeFile.pyq_year || undefined,
        exam_date: activeFile.exam_date || undefined,
        shift: activeFile.shift || undefined,
        tier: activeFile.tier || undefined,
        folder_id: activeFile.folder_id,
        file_id: activeFile.id,
      });

      const fbSync = await syncSingleQuestionToFirestore(created);
      const vaultFileSync = created.vault_file
        ? await syncVaultFileToFirestore(
            created.vault_file,
            Array.isArray(created.vault_question_ids) ? created.vault_question_ids : undefined
          )
        : null;
      if (created.vault_exam) {
        await syncQuestionsAndExamToFirestore({
          exam: created.vault_exam,
          questionIds: Array.isArray(created.vault_question_ids) ? created.vault_question_ids : undefined,
        });
      }
      if (fbSync.skippedAuth || vaultFileSync?.skippedAuth) {
        setPaperCloudWarning(
          'Saved locally only — Firebase Cloud backup was skipped because Google Admin is not signed in. Click "Connect Google & Back Up to Cloud" so this paper stays saved after restart.'
        );
      } else {
        setPaperCloudWarning(null);
      }

      const detailRes = await api.getVaultFileDetail(activeFile.id);
      const updatedList = Array.isArray(detailRes.questions) ? detailRes.questions : [];
      setActiveFile(detailRes.file);
      setFileQuestions(updatedList);
      await loadAll();

      // Clear question fields for rapid continuous entry (#N+1) while keeping Subject / Marks / Language Mode
      setNqQuestionEn('');
      setNqQuestionHi('');
      setNqOptAEn('');
      setNqOptAHi('');
      setNqOptBEn('');
      setNqOptBHi('');
      setNqOptCEn('');
      setNqOptCHi('');
      setNqOptDEn('');
      setNqOptDHi('');
      setNqExpEn('');
      setNqExpHi('');
      setNqImageUrl('');
      setNqOptAImg('');
      setNqOptBImg('');
      setNqOptCImg('');
      setNqOptDImg('');
      setNqSolImg('');

      const newCount = updatedList.length;
      const bannerMsg = `Question ${created.question_id_code || ''} saved into "${activeFile.name}"${fbSync.synced ? ' & synced to Firebase' : ''} (Total: ${newCount} Qs). Form ready for Question #${newCount + 1}.`;
      setNqSuccessBanner(bannerMsg);

      if (nextAction === 'questions') {
        showNotice('success', `Question saved to "${activeFile.name}" (Total: ${newCount} Qs).`);
        setPaperWorkspaceTab('questions');
      }
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to add question.');
    } finally {
      setSavingNewQuestion(false);
    }
  };

  // ---------------- IN-PLACE BANK PICKER ----------------
  const ensureBankLoaded = async () => {
    setBankPickedIds([]);
    setBankSearch('');
    setBankSubjectFilter('all');
    setLoadingBank(true);
    try {
      const allQs = await api.getQuestions();
      setBankQuestions(Array.isArray(allQs) ? allQs : []);
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to load Question Bank.');
    } finally {
      setLoadingBank(false);
    }
  };

  const switchToBankPickerTab = () => {
    setPaperWorkspaceTab('bank');
    void ensureBankLoaded();
  };

  const filteredBankQuestions = useMemo(() => {
    const existingSet = new Set(fileQuestions.map((q) => q.id));
    const term = bankSearch.trim().toLowerCase();
    return bankQuestions.filter((q) => {
      if (existingSet.has(q.id)) return false;
      if (bankSubjectFilter !== 'all' && q.subject_id !== bankSubjectFilter) return false;
      if (term) {
        const hay = `${q.question_en || ''} ${q.question_hi || ''} ${q.exam_category || ''} ${q.pyq_year || ''} ${q.question_id_code || ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [bankQuestions, fileQuestions, bankSearch, bankSubjectFilter]);

  const handleAddPickedFromBank = async () => {
    if (!activeFile || bankPickedIds.length === 0) return;
    setAddingFromBank(true);
    try {
      const res = await api.addQuestionsToVaultFile(activeFile.id, bankPickedIds);
      const examSyncRes = res.exam
        ? await syncQuestionsAndExamToFirestore({
            exam: res.exam,
            questionIds: Array.isArray(res.question_ids) ? res.question_ids : undefined,
          })
        : null;
      const fileSyncRes = res.file
        ? await syncVaultFileToFirestore(
            res.file,
            Array.isArray(res.question_ids) ? res.question_ids : undefined
          )
        : null;
      if (examSyncRes?.skippedAuth || fileSyncRes?.skippedAuth) {
        setPaperCloudWarning(
          'Saved locally only — Firebase Cloud backup was skipped because Google Admin is not signed in. Click "Connect Google & Back Up to Cloud" so this paper stays saved after restart.'
        );
      } else {
        setPaperCloudWarning(null);
      }
      showNotice('success', `Added ${res.added_count || bankPickedIds.length} question(s) to "${activeFile.name}".`);
      setBankPickedIds([]);
      const detailRes = await api.getVaultFileDetail(activeFile.id);
      setActiveFile(detailRes.file);
      setFileQuestions(Array.isArray(detailRes.questions) ? detailRes.questions : []);
      await loadAll();
      setPaperWorkspaceTab('questions');
    } catch (err: any) {
      showNotice('error', err.message || 'Failed to add selected questions.');
    } finally {
      setAddingFromBank(false);
    }
  };

  const handleExportFileCSV = async (file: QuestionFile) => {
    try {
      const detail =
        activeFile?.id === file.id && fileQuestions.length > 0
          ? { file: activeFile, questions: fileQuestions }
          : await api.getVaultFileDetail(file.id);
      const qs: Question[] = detail.questions || [];
      if (qs.length === 0) {
        showNotice('error', 'This paper has no questions to export yet.');
        return;
      }
      const headers = [
        'question_en', 'question_hi', 'option_a_en', 'option_a_hi', 'option_b_en', 'option_b_hi',
        'option_c_en', 'option_c_hi', 'option_d_en', 'option_d_hi', 'correct_answer',
        'subject', 'difficulty', 'marks', 'negative_marks', 'explanation', 'exam_category', 'pyq_year',
      ];
      const csvEscape = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const lines = [
        headers.join(','),
        ...qs.map((q) =>
          [
            q.question_en, q.question_hi || '', q.option_a_en, q.option_a_hi || '',
            q.option_b_en, q.option_b_hi || '', q.option_c_en, q.option_c_hi || '',
            q.option_d_en, q.option_d_hi || '', q.correct_answer || 'A',
            q.subject_name || 'General Studies', q.difficulty || 'medium',
            q.marks ?? 2, q.negative_marks ?? 0.5, q.explanation || '',
            q.exam_category || file.exam_name || '', q.pyq_year || file.pyq_year || '',
          ].map(csvEscape).join(',')
        ),
      ].join('\n');

      const blob = new Blob([lines], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `${file.name.replace(/[^a-zA-Z0-9_-]+/g, '_')}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      showNotice('error', err.message || 'CSV export failed.');
    }
  };

  const getCategoryAccentBar = (color?: string) => {
    return CATEGORY_COLORS.find((c) => c.id === color)?.bar || 'bg-indigo-600';
  };

  const formatExamDateLabel = (dateStr?: string | null) => {
    if (!dateStr) return null;
    const d = new Date(dateStr);
    if (!Number.isNaN(d.getTime()) && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
      return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    }
    return dateStr;
  };

  const isReorderingDisabled = Boolean(fileSearchTerm.trim()) || fileSubjectFilter !== 'all';
  const activeNewQuestionSubjectName = subjects.find((s) => s.id === nqSubjectId)?.name || 'General Studies';

  return (
    <div className="p-3.5 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-5">
      {/* Header & Global Search */}
      <div className="bg-white rounded-2xl border border-slate-200/90 p-5 sm:p-6 shadow-2xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-widest text-blue-600">
              Testbook-Style Nested Hierarchy
            </p>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2.5 mt-1">
              <Layers className="w-6 h-6 text-blue-600 shrink-0" />
              <span>PYQ Exam Explorer</span>
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 mt-1">
              Browse exam boards → sub-exams (CGL, CHSL, NTPC, IBPS...) → years &amp; exact date/shift papers to organize and publish PYQs.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!activeFile && !selectedSubExam && !selectedCategory && (
              <button
                type="button"
                onClick={openCreateCategoryModal}
                className="min-h-[44px] px-4 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-xl flex items-center gap-1.5 transition cursor-pointer shadow-2xs whitespace-nowrap shrink-0"
              >
                <FolderPlus className="w-4 h-4 text-blue-600 shrink-0" />
                <span>New Category</span>
              </button>
            )}

            {selectedCategory && !selectedSubExam && !activeFile && (
              <button
                type="button"
                onClick={() => openCreateSubExamModal(selectedCategory.id)}
                className="min-h-[44px] px-4 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-xl flex items-center gap-1.5 transition cursor-pointer shadow-2xs whitespace-nowrap shrink-0"
              >
                <FolderPlus className="w-4 h-4 text-blue-600 shrink-0" />
                <span>Add {selectedCategory.name} Sub-Exam</span>
              </button>
            )}

            {!activeFile && (
              <button
                type="button"
                onClick={() => openCreatePaperModal(selectedYear)}
                className="min-h-[44px] px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 transition cursor-pointer shadow-xs whitespace-nowrap shrink-0"
              >
                <FilePlus className="w-4 h-4 shrink-0" />
                <span>{selectedSubExam || selectedCategory ? 'Add Date / Shift Paper' : 'Create Paper File'}</span>
              </button>
            )}

            {onNavigateToUpload && (
              <button
                type="button"
                onClick={() =>
                  onNavigateToUpload(
                    activeFile?.folder_id || selectedSubExam?.id || selectedCategory?.id || undefined,
                    activeFile?.id
                  )
                }
                className="min-h-[44px] px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 transition cursor-pointer shadow-sm whitespace-nowrap shrink-0"
              >
                <Upload className="w-4 h-4 shrink-0" />
                <span>{activeFile ? 'Full Bulk Intake' : 'Bulk Upload PYQ'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Breadcrumb + Search Row */}
        <div className="pt-3 border-t border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <nav className="flex flex-wrap items-center gap-1.5 text-xs font-semibold" aria-label="PYQ Breadcrumb">
            <button
              type="button"
              onClick={() => {
                setSelectedCategoryId(null);
                setSelectedSubExamId(null);
                setSelectedYear('all');
                setActiveFile(null);
              }}
              className={`px-2 py-1 rounded-lg transition cursor-pointer ${
                !selectedCategoryId ? 'text-slate-900 font-bold bg-slate-100' : 'text-blue-600 hover:bg-blue-50'
              }`}
            >
              All PYQ Exams
            </button>

            {selectedCategory && (
              <>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <button
                  type="button"
                  onClick={() => {
                    setSelectedSubExamId(null);
                    setSelectedYear('all');
                    setActiveFile(null);
                  }}
                  className={`px-2 py-1 rounded-lg transition cursor-pointer ${
                    !selectedSubExamId && !activeFile
                      ? 'text-slate-900 font-bold bg-slate-100'
                      : 'text-blue-600 hover:bg-blue-50'
                  }`}
                >
                  {selectedCategory.name}
                </button>
              </>
            )}

            {selectedSubExam && (
              <>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <button
                  type="button"
                  onClick={() => setActiveFile(null)}
                  className={`px-2 py-1 rounded-lg transition cursor-pointer ${
                    !activeFile ? 'text-slate-900 font-bold bg-slate-100' : 'text-blue-600 hover:bg-blue-50'
                  }`}
                >
                  {selectedSubExam.name}
                </button>
              </>
            )}

            {selectedSubExam && selectedYear !== 'all' && !activeFile && (
              <>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span className="px-2 py-1 rounded-lg bg-slate-100 text-slate-900 font-bold tabular-nums">
                  {selectedYear}
                </span>
              </>
            )}

            {activeFile && (
              <>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span className="px-2 py-1 rounded-lg bg-slate-100 text-slate-900 font-bold truncate max-w-[260px]">
                  {activeFile.name}
                </span>
              </>
            )}
          </nav>

          {!activeFile && (
            <div className="relative w-full md:w-80">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder="Search exam, year, date, shift (e.g. SSC CGL 2024)..."
                className="w-full min-h-[42px] pl-8 pr-8 py-1.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs focus:ring-2 focus:ring-blue-500 outline-none"
              />
              {globalSearch && (
                <button
                  type="button"
                  onClick={() => setGlobalSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`p-3.5 rounded-xl border flex items-center justify-between text-xs font-semibold ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          <button type="button" onClick={() => setBanner(null)} className="p-1 rounded-lg hover:bg-black/5 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {paperCloudWarning && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 font-semibold">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{paperCloudWarning}</span>
          </div>
          <button
            type="button"
            disabled={syncingCloudBackup}
            onClick={handleConnectGoogleBackup}
            className="px-3.5 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap"
          >
            {syncingCloudBackup ? 'Backing up to Cloud...' : 'Connect Google & Back Up to Cloud'}
          </button>
        </div>
      )}

      {/* Obsidian Metrics Strip */}
      <div className="bg-[#0F172A] bg-arch-grid rounded-2xl border border-slate-800 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-white shadow-sm">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-slate-300">
          <span>
            <strong className="font-display text-white font-bold tabular-nums text-sm mr-1">{summaryStats.total_categories}</strong> Exam Categories
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-display text-white font-bold tabular-nums text-sm mr-1">{summaryStats.total_sub_exams}</strong> Sub-Exams
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-display text-white font-bold tabular-nums text-sm mr-1">{summaryStats.total_files}</strong> Shift Papers
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-display text-emerald-400 font-bold tabular-nums text-sm mr-1">{summaryStats.total_live_files}</strong> Live
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-display text-amber-400 font-bold tabular-nums text-sm mr-1">{summaryStats.total_scheduled_files}</strong> Scheduled
          </span>
          <span className="text-slate-600">·</span>
          <span>
            <strong className="font-display text-blue-400 font-bold tabular-nums text-sm mr-1">{summaryStats.total_questions}</strong> PYQ Questions
          </span>
        </div>
      </div>

      {loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 py-16 text-center text-xs text-slate-500">
          <div className="inline-block animate-spin rounded-full h-7 w-7 border-b-2 border-blue-600 mb-3" />
          <p>Loading PYQ Exam Hierarchy...</p>
        </div>
      ) : activeFile ? (
        /* ==================== VIEW 4: IN-PLACE PAPER WORKSPACE (QUESTIONS + UPLOAD + QUICK ADD + BANK) ==================== */
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50/70 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    setActiveFile(null);
                    setFileQuestions([]);
                    setSelectedQuestionIds([]);
                    setOrderDirty(false);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:text-blue-800 cursor-pointer mb-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to {selectedSubExam?.name || activeFile.folder_name || 'Papers'}</span>
                </button>

                <h2 className="font-display text-lg sm:text-xl font-bold text-slate-900">{activeFile.name}</h2>

                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600 tabular-nums">
                  <span className="font-semibold text-slate-800">
                    {activeFile.parent_folder_name ? `${activeFile.parent_folder_name} / ` : ''}
                    {activeFile.folder_name || 'PYQ'}
                  </span>
                  {activeFile.tier && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span>{activeFile.tier}</span>
                    </>
                  )}
                  {activeFile.pyq_year && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span>Year {activeFile.pyq_year}</span>
                    </>
                  )}
                  {activeFile.exam_date && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span>Date: {formatExamDateLabel(activeFile.exam_date)}</span>
                    </>
                  )}
                  {activeFile.shift && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span>{activeFile.shift}</span>
                    </>
                  )}
                  <span className="text-slate-300">·</span>
                  <span>
                    <strong className="text-slate-900">{fileQuestions.length}</strong> Questions
                  </span>
                  <span className="text-slate-300">·</span>
                  <span>
                    <strong className="text-blue-700">
                      {activeFile.total_marks && Number(activeFile.total_marks) > 0
                        ? Number(activeFile.total_marks)
                        : fileQuestions.length * Number(activeFile.positive_marks || 2)}
                    </strong> Total Marks
                  </span>
                  <span className="text-slate-300">·</span>
                  <span>
                    {activeFile.duration_minutes}m (+{activeFile.positive_marks} / -{activeFile.negative_marks})
                  </span>
                  {getEffectivePublishStatus(activeFile) === 'scheduled' && activeFile.start_datetime && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className="text-amber-700 font-bold">
                        Scheduled: {formatScheduleLabel(activeFile.start_datetime)}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(() => {
                  const eff = getEffectivePublishStatus(activeFile);
                  return (
                    <button
                      type="button"
                      disabled={togglingFileId === activeFile.id}
                      onClick={() => openScheduleModal(activeFile)}
                      className={`min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 border transition cursor-pointer whitespace-nowrap shrink-0 ${
                        eff === 'live'
                          ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600'
                          : eff === 'scheduled'
                          ? 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300'
                          : 'bg-white hover:bg-slate-50 text-slate-800 border-slate-300'
                      }`}
                    >
                      {eff === 'live' ? (
                        <>
                          <Eye className="w-4 h-4 shrink-0" />
                          <span>Live · Edit Status</span>
                        </>
                      ) : eff === 'scheduled' ? (
                        <>
                          <Clock className="w-4 h-4 text-amber-700 shrink-0" />
                          <span>Scheduled · Edit</span>
                        </>
                      ) : (
                        <>
                          <EyeOff className="w-4 h-4 text-slate-500 shrink-0" />
                          <span>Draft · Publish / Schedule</span>
                        </>
                      )}
                    </button>
                  );
                })()}

                <button
                  type="button"
                  onClick={() => openEditPaperModal(activeFile)}
                  className="min-h-[44px] px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-xl flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  <span>Paper Settings</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleExportFileCSV(activeFile)}
                  className="min-h-[44px] px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-xl flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            {/* 4-Tab In-Place Workspace Switcher (matching Exam Creation workflow) */}
            <div className="flex overflow-x-auto scrollbar-none flex-nowrap gap-1 bg-slate-200/75 p-1 rounded-xl text-xs font-bold">
              <button
                type="button"
                onClick={() => setPaperWorkspaceTab('questions')}
                className={`min-h-[40px] shrink-0 whitespace-nowrap px-3.5 flex-1 py-2 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  paperWorkspaceTab === 'questions'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileText className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span>Paper Questions ({fileQuestions.length})</span>
              </button>

              <button
                type="button"
                onClick={() => setPaperWorkspaceTab('upload')}
                className={`min-h-[40px] shrink-0 whitespace-nowrap px-3.5 flex-1 py-2 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  paperWorkspaceTab === 'upload'
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Upload className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span>Upload Questions (CSV / Excel / PDF)</span>
              </button>

              <button
                type="button"
                onClick={switchToQuickAddTab}
                className={`min-h-[40px] shrink-0 whitespace-nowrap px-3.5 flex-1 py-2 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  paperWorkspaceTab === 'quick-add'
                    ? 'bg-white text-indigo-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <PlusCircle className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                <span>Quick Add Question (+ Diagram)</span>
              </button>

              <button
                type="button"
                onClick={switchToBankPickerTab}
                className={`min-h-[40px] shrink-0 whitespace-nowrap px-3.5 flex-1 py-2 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  paperWorkspaceTab === 'bank'
                    ? 'bg-white text-emerald-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>Pick from Question Bank</span>
              </button>
            </div>
          </div>

          <div className="p-4 sm:p-5">
            {paperWorkspaceTab === 'questions' && (
              <div className="space-y-4">
                {/* Search / Filter / Bulk Transfer Bar */}
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 pb-3 border-b border-slate-100">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 flex-1">
                    <div className="relative w-full sm:max-w-xs">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={fileSearchTerm}
                        onChange={(e) => setFileSearchTerm(e.target.value)}
                        placeholder="Filter questions in this paper..."
                        className="w-full min-h-[42px] pl-8 pr-3 py-1.5 bg-white border border-slate-300 rounded-xl text-sm sm:text-xs"
                      />
                    </div>
                    <select
                      value={fileSubjectFilter}
                      onChange={(e) => setFileSubjectFilter(e.target.value)}
                      className="min-h-[42px] px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold text-slate-700"
                    >
                      <option value="all">All Subjects</option>
                      {subjects.map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {orderDirty && (
                      <button
                        type="button"
                        disabled={savingOrder}
                        onClick={handleSaveQuestionOrder}
                        className="min-h-[42px] px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Save className="w-3.5 h-3.5 shrink-0" />
                        <span>{savingOrder ? 'Saving...' : 'Save Order'}</span>
                      </button>
                    )}

                    {selectedQuestionIds.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setTransferMode('move');
                            setTargetTransferFileId('');
                          }}
                          className="min-h-[42px] px-3.5 py-2 bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 text-xs font-bold rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <FolderInput className="w-3.5 h-3.5 shrink-0" />
                          <span>Move ({selectedQuestionIds.length})</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setTransferMode('copy');
                            setTargetTransferFileId('');
                          }}
                          className="min-h-[42px] px-3.5 py-2 bg-blue-50 hover:bg-blue-100 border border-blue-300 text-blue-900 text-xs font-bold rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <Copy className="w-3.5 h-3.5 shrink-0" />
                          <span>Copy ({selectedQuestionIds.length})</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {loadingFileDetail ? (
                  <div className="py-12 text-center text-xs text-slate-500">
                    <div className="inline-block animate-spin rounded-full h-6 w-6 border-b-2 border-blue-600 mb-2" />
                    <p>Loading questions in this paper...</p>
                  </div>
                ) : filteredFileQuestions.length === 0 ? (
                  <div className="py-12 text-center space-y-3">
                    <FileText className="w-10 h-10 text-slate-300 mx-auto" />
                    <div className="text-sm font-bold text-slate-800">
                      {fileQuestions.length === 0 ? 'No Questions in This Date/Shift Paper Yet' : 'No Questions Match Current Filter'}
                    </div>
                    <p className="text-xs text-slate-500 max-w-md mx-auto">
                      Upload a CSV/Excel/PDF directly into this paper, add bilingual questions with Gmail Drive diagrams, or pick from the Question Bank.
                    </p>
                    <div className="flex flex-wrap justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setPaperWorkspaceTab('upload')}
                        className="min-h-[42px] px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl cursor-pointer flex items-center gap-1.5"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>Upload CSV / Excel / PDF</span>
                      </button>
                      <button
                        type="button"
                        onClick={switchToQuickAddTab}
                        className="min-h-[42px] px-4 py-2 bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-bold rounded-xl cursor-pointer"
                      >
                        + Quick Add Question &amp; Diagram
                      </button>
                      <button
                        type="button"
                        onClick={switchToBankPickerTab}
                        className="min-h-[42px] px-4 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-bold rounded-xl cursor-pointer"
                      >
                        + Pick from Question Bank
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between text-xs text-slate-500 pb-1">
                      <button
                        type="button"
                        onClick={() => {
                          if (selectedQuestionIds.length === filteredFileQuestions.length) {
                            setSelectedQuestionIds([]);
                          } else {
                            setSelectedQuestionIds(filteredFileQuestions.map((q) => q.id));
                          }
                        }}
                        className="inline-flex items-center gap-1.5 font-semibold text-slate-700 hover:text-blue-700 cursor-pointer py-1"
                      >
                        {selectedQuestionIds.length === filteredFileQuestions.length ? (
                          <CheckSquare className="w-4 h-4 text-blue-600" />
                        ) : (
                          <Square className="w-4 h-4 text-slate-400" />
                        )}
                        <span>Select All Visible ({filteredFileQuestions.length})</span>
                      </button>

                      {isReorderingDisabled && (
                        <span className="text-[11px] text-amber-700">Clear filter to reorder questions</span>
                      )}
                    </div>

                    {filteredFileQuestions.map((q, idx) => {
                      const isChecked = selectedQuestionIds.includes(q.id);
                      return (
                        <div
                          key={q.id}
                          className={`p-3.5 rounded-xl border transition flex items-start gap-3 ${
                            isChecked ? 'border-blue-300 bg-blue-50/40' : 'border-slate-200 bg-white hover:border-slate-300'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedQuestionIds((prev) =>
                                prev.includes(q.id) ? prev.filter((id) => id !== q.id) : [...prev, q.id]
                              )
                            }
                            className="mt-0.5 text-slate-500 hover:text-blue-600 cursor-pointer shrink-0"
                            aria-label="Select question"
                          >
                            {isChecked ? <CheckSquare className="w-4 h-4 text-blue-600" /> : <Square className="w-4 h-4 text-slate-400" />}
                          </button>

                          <div className="flex-1 min-w-0 space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 font-semibold">
                                <span className="font-mono font-bold text-blue-700 tabular-nums">Q{idx + 1}</span>
                                {q.question_id_code && (
                                  <>
                                    <span className="text-slate-300">·</span>
                                    <span className="font-mono">{q.question_id_code}</span>
                                  </>
                                )}
                                <span className="text-slate-300">·</span>
                                <span className="text-slate-700">{q.subject_name || 'General'}</span>
                                <span className="text-slate-300">·</span>
                                <span className="capitalize">{q.difficulty}</span>
                                <span className="text-slate-300">·</span>
                                <span className="text-emerald-700 font-bold">Ans: {q.correct_answer || 'A'}</span>
                              </div>

                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => openEditQuestionModal(q)}
                                  className="p-2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 cursor-pointer"
                                  title="Edit question text, options, answer, or diagram"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={isReorderingDisabled || idx === 0}
                                  onClick={() => moveQuestionInOrder(q.id, 'up')}
                                  className="p-2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 disabled:opacity-30 cursor-pointer"
                                  title="Move Up"
                                >
                                  <ArrowUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={isReorderingDisabled || idx === filteredFileQuestions.length - 1}
                                  onClick={() => moveQuestionInOrder(q.id, 'down')}
                                  className="p-2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 disabled:opacity-30 cursor-pointer"
                                  title="Move Down"
                                >
                                  <ArrowDown className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveSingleQuestion(q.id)}
                                  className="p-2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                                  title="Remove from this paper"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            <p className="text-xs sm:text-sm font-semibold text-slate-900 leading-snug">
                              {q.question_en || q.question_hi || (q.image_url ? '[Diagram Question]' : '')}
                            </p>
                            {q.question_hi && q.question_hi !== q.question_en && (
                              <p className="text-xs text-slate-600 leading-snug">{q.question_hi}</p>
                            )}
                            {q.image_url && (
                              <div className="pt-1">
                                <SafeImage
                                  src={q.image_url}
                                  alt="Question Diagram"
                                  className="max-h-28 rounded-lg border border-slate-200 bg-slate-50 object-contain"
                                />
                              </div>
                            )}
                            {(q.option_a_image_url || q.option_b_image_url || q.option_c_image_url || q.option_d_image_url) && (
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 pt-1">
                                {(['A', 'B', 'C', 'D'] as const).map((ltr) => {
                                  const lw = ltr.toLowerCase();
                                  const optTxt = (q as any)[`option_${lw}_en`] || (q as any)[`option_${lw}_hi`] || '';
                                  const optImg = (q as any)[`option_${lw}_image_url`];
                                  return (
                                    <div key={ltr} className="p-1.5 rounded-lg border border-slate-200 bg-slate-50 text-[10px] space-y-1">
                                      <span className="font-bold text-slate-700 block truncate">
                                        {ltr}: {optTxt || (optImg ? 'Image Option' : '—')}
                                      </span>
                                      {optImg && (
                                        <SafeImage
                                          src={optImg}
                                          alt={`Option ${ltr}`}
                                          className="max-h-12 w-full object-contain rounded bg-white border border-slate-100"
                                        />
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {paperWorkspaceTab === 'upload' && (
              <div className="space-y-4 bg-slate-50 p-4 sm:p-5 rounded-2xl border border-slate-200">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
                  <div>
                    <h4 className="font-extrabold text-sm text-slate-900">
                      Upload Questions Directly Into "{activeFile.name}"
                    </h4>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Upload a CSV, Excel (.xlsx/.xls), JSON, or PYQ PDF file. Questions save into this exact folder &amp; paper, and embedded diagrams auto-save to Gmail Drive.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {onNavigateToUpload && (
                      <button
                        type="button"
                        onClick={() => onNavigateToUpload(activeFile.folder_id, activeFile.id)}
                        className="min-h-[42px] px-3.5 py-2 rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer whitespace-nowrap"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                        <span>Open AI Paste &amp; Intake</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={downloadPaperSampleTemplate}
                      className="min-h-[42px] px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                      <span>Sample CSV Template</span>
                    </button>
                  </div>
                </div>

                <div className="bg-white p-3.5 sm:p-4 rounded-xl border border-slate-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-slate-800">
                      Marks &amp; Upload Release Settings
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Set Total Marks &amp; choose Draft, Scheduled Date, or Live
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        Total Marks (Optional)
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        min={1}
                        value={uploadTotalMarksInput}
                        onChange={(e) => setUploadTotalMarksInput(e.target.value)}
                        placeholder={`Auto (${(paperUploadSummary?.validCount || fileQuestions.length || 0) * Number(activeFile.positive_marks || 2)})`}
                        className="w-full min-h-[42px] px-3 py-1.5 border border-slate-300 rounded-xl text-xs font-bold bg-white"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        Portal Release Status
                      </label>
                      <select
                        value={uploadPublishStatusInput}
                        onChange={(e) => setUploadPublishStatusInput(e.target.value as 'draft' | 'scheduled' | 'live')}
                        className="w-full min-h-[42px] px-3 py-1.5 border border-slate-300 rounded-xl text-xs font-bold bg-white"
                      >
                        <option value="draft">Draft (Save Only · Hidden)</option>
                        <option value="scheduled">Scheduled (Date &amp; Time)</option>
                        <option value="live">Live (Publish Immediately)</option>
                      </select>
                    </div>

                    {uploadPublishStatusInput === 'scheduled' && (
                      <div>
                        <label className="block text-[11px] font-bold text-amber-800 mb-1">
                          Publish Date &amp; Time *
                        </label>
                        <input
                          type="datetime-local"
                          value={uploadStartDatetimeInput}
                          onChange={(e) => setUploadStartDatetimeInput(e.target.value)}
                          className="w-full min-h-[42px] px-2.5 py-1.5 border border-amber-300 rounded-xl text-xs font-semibold bg-amber-50/40"
                        />
                      </div>
                    )}

                    {(uploadPublishStatusInput === 'scheduled' || uploadPublishStatusInput === 'live') && (
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Close Date &amp; Time (Opt)
                        </label>
                        <input
                          type="datetime-local"
                          value={uploadEndDatetimeInput}
                          onChange={(e) => setUploadEndDatetimeInput(e.target.value)}
                          className="w-full min-h-[42px] px-2.5 py-1.5 border border-slate-300 rounded-xl text-xs bg-white"
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={async (e) => {
                    e.preventDefault();
                    const dropped = e.dataTransfer.files?.[0];
                    if (dropped) await processPaperUploadFile(dropped);
                  }}
                  className="border-2 border-dashed border-blue-200 hover:border-blue-400 bg-white rounded-2xl p-6 text-center transition"
                >
                  <Upload className="w-10 h-10 text-blue-500 mx-auto mb-2" />
                  <label className="block text-xs font-bold text-slate-800 cursor-pointer">
                    <span>
                      {paperUploadValidating
                        ? 'Reading & validating file (PDF extraction may take a few seconds)...'
                        : 'Click to browse or drag & drop CSV, Excel (.xlsx/.xls), JSON, or PDF (.pdf) file'}
                    </span>
                    <input
                      ref={paperUploadInputRef}
                      type="file"
                      accept=".csv, .xlsx, .xls, .pdf, .json, .txt, application/pdf"
                      onChange={handlePaperUploadFileChange}
                      className="hidden"
                    />
                  </label>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Supports bilingual CSV/Excel spreadsheets (question_en, question_hi, options A–D, answer, subject, image_url) or Question Paper PDFs (up to 25 MB).
                  </p>
                  {paperUploadFile && (
                    <div className="mt-3 inline-flex items-center gap-2 bg-blue-50 text-blue-800 px-3 py-1.5 rounded-lg text-xs font-bold border border-blue-200">
                      <FileSpreadsheet className="w-4 h-4 shrink-0" />
                      <span>{paperUploadFile.name}</span>
                    </div>
                  )}
                </div>

                {paperUploadSuccessMsg && (
                  <div className="p-3.5 bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl text-xs font-bold flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>{paperUploadSuccessMsg}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPaperWorkspaceTab('questions')}
                      className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold cursor-pointer"
                    >
                      View Paper Questions ({fileQuestions.length})
                    </button>
                  </div>
                )}

                {paperCloudWarning && (
                  <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 font-semibold">
                      <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>{paperCloudWarning}</span>
                    </div>
                    <button
                      type="button"
                      disabled={syncingCloudBackup}
                      onClick={handleConnectGoogleBackup}
                      className="px-3.5 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap"
                    >
                      {syncingCloudBackup ? 'Backing up to Cloud...' : 'Connect Google & Back Up to Cloud'}
                    </button>
                  </div>
                )}

                {paperUploadErrors.length > 0 && (
                  <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs space-y-1">
                    <div className="flex items-center gap-1.5 font-bold">
                      <AlertCircle className="w-4 h-4 text-rose-600" />
                      <span>Validation Issues Found ({paperUploadErrors.length}):</span>
                    </div>
                    <ul className="list-disc list-inside text-[11px] text-rose-700 max-h-36 overflow-y-auto space-y-0.5">
                      {paperUploadErrors.slice(0, 10).map((errItem, idx) => (
                        <li key={idx}>
                          {errItem.row > 0 ? `Row ${errItem.row}: ` : ''}
                          {errItem.reason}
                        </li>
                      ))}
                      {paperUploadErrors.length > 10 && (
                        <li className="font-semibold">...and {paperUploadErrors.length - 10} more row issue(s).</li>
                      )}
                    </ul>
                  </div>
                )}

                {paperUploadPreview && paperUploadPreview.length > 0 && paperUploadSummary && (
                  <div className="space-y-3 pt-2">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-slate-700">
                          {paperDriveSyncProgress
                            ? paperDriveSyncProgress
                            : paperUploadSummary.mode === 'pdf'
                            ? `Extracted ${paperUploadSummary.validCount} PDF questions ready to save into "${activeFile.name}"`
                            : `Ready to save into paper: ${paperUploadSummary.validCount} new + ${paperUploadSummary.existingMatchCount} matched bank questions (of ${paperUploadSummary.totalRows} rows)`}
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowPaperUploadPreviewList((v) => !v)}
                          className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-[11px] font-bold text-indigo-700 flex items-center gap-1 cursor-pointer"
                        >
                          <ImageIcon className="w-3.5 h-3.5" />
                          <span>{showPaperUploadPreviewList ? 'Hide Q & Option Images Editor' : 'Attach Q / Option A–D Images'}</span>
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={paperUploadImporting}
                        onClick={handleCommitUploadToPaper}
                        className="min-h-[44px] px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs transition cursor-pointer whitespace-nowrap"
                      >
                        {paperUploadImporting ? (
                          <span>{paperDriveSyncProgress ? 'Uploading Diagrams...' : 'Saving Into Paper...'}</span>
                        ) : (
                          <>
                            <Check className="w-4 h-4 shrink-0" />
                            <span>Upload &amp; Save Into This Paper</span>
                          </>
                        )}
                      </button>
                    </div>

                    {showPaperUploadPreviewList && (
                      <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100 max-h-96 overflow-y-auto">
                        {paperUploadPreview.map((row, rIdx) => {
                          const isOpen = paperUploadPreviewOpenIdx === rIdx;
                          const optImgCount = [
                            row.option_a_image_url,
                            row.option_b_image_url,
                            row.option_c_image_url,
                            row.option_d_image_url,
                          ].filter(Boolean).length;
                          const updatePaperRowField = (field: string, value: string) => {
                            setPaperUploadPreview((prev) =>
                              prev ? prev.map((r, i) => (i === rIdx ? { ...r, [field]: value } : r)) : prev
                            );
                            if (paperUploadSummary.mode === 'pdf' && paperUploadSummary.pdfQuestions) {
                              setPaperUploadSummary((prev) =>
                                prev && prev.pdfQuestions
                                  ? {
                                      ...prev,
                                      pdfQuestions: prev.pdfQuestions.map((r, i) =>
                                        i === rIdx ? { ...r, [field]: value } : r
                                      ),
                                    }
                                  : prev
                              );
                            }
                          };
                          const paperExamName = activeFile.exam_name || activeFile.folder_name || undefined;
                          const paperSubName = subjects.find((s) => s.id === nqSubjectId)?.name;

                          return (
                            <div key={rIdx} className="p-3 space-y-2 text-xs">
                              <div className="flex items-center justify-between gap-2">
                                <p className="font-semibold text-slate-800 truncate flex-1">
                                  <span className="font-mono text-slate-400 mr-1.5">#{rIdx + 1}</span>
                                  {row.question_en || row.question || row.question_hi || 'Diagram Question'}
                                </p>
                                <button
                                  type="button"
                                  onClick={() => setPaperUploadPreviewOpenIdx(isOpen ? null : rIdx)}
                                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold cursor-pointer shrink-0 ${
                                    row.image_url || optImgCount > 0
                                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                      : 'bg-indigo-50 border-indigo-200 text-indigo-700'
                                  }`}
                                >
                                  {isOpen ? 'Done' : row.image_url || optImgCount > 0 ? `Images (Q:${row.image_url ? 1 : 0}, Opt:${optImgCount})` : '+ Attach Images'}
                                </button>
                              </div>
                              {isOpen && (
                                <div className="p-2.5 bg-slate-50 rounded-xl border border-slate-200 space-y-2.5">
                                  <DriveImageUploader
                                    compact
                                    label="Question Diagram"
                                    value={row.image_url || ''}
                                    onChange={(url) => updatePaperRowField('image_url', url)}
                                    examName={paperExamName}
                                    subjectName={paperSubName}
                                  />
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                    {(['A', 'B', 'C', 'D'] as const).map((ltr) => {
                                      const lw = ltr.toLowerCase();
                                      const imgKey = `option_${lw}_image_url`;
                                      const txtKey = `option_${lw}_en`;
                                      return (
                                        <div key={ltr} className="bg-white p-2 rounded-lg border border-slate-200 space-y-1.5">
                                          <DriveImageUploader
                                            compact
                                            label={`Option ${ltr} Image`}
                                            value={row[imgKey] || ''}
                                            onChange={(url) => {
                                              updatePaperRowField(imgKey, url);
                                              if (url && row[txtKey] === `Option ${ltr}`) {
                                                updatePaperRowField(txtKey, '');
                                              }
                                            }}
                                            examName={paperExamName}
                                            subjectName={paperSubName}
                                          />
                                          <input
                                            type="text"
                                            value={row[txtKey] ?? ''}
                                            onChange={(e) => updatePaperRowField(txtKey, e.target.value)}
                                            placeholder={`Option ${ltr} text (blank = image only)`}
                                            className="w-full px-2 py-1 border border-slate-200 rounded text-[11px] bg-slate-50"
                                          />
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {paperWorkspaceTab === 'quick-add' && (
              <form
                onSubmit={(e) => handleSaveNewQuestionToPaper(e, 'next')}
                className="bg-slate-50 p-3.5 sm:p-5 rounded-2xl border border-slate-200 space-y-4 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
                  <div>
                    <h4 className="font-extrabold text-slate-900 text-sm flex items-center gap-2">
                      <Languages className="w-4 h-4 text-indigo-600" />
                      <span>Quick Add Question Into "{activeFile.name}"</span>
                    </h4>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Diagrams save automatically to Gmail Drive: Pariksha CBT Exam Images / {activeFile.exam_name || activeFile.folder_name} / {activeNewQuestionSubjectName}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1 bg-white p-1 rounded-xl border border-slate-200 shadow-2xs max-w-full">
                    <button
                      type="button"
                      onClick={() => setNqLanguageMode('bilingual')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                        nqLanguageMode === 'bilingual'
                          ? 'bg-indigo-600 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Globe className="w-3.5 h-3.5" />
                      <span>Bilingual (En + Hi)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setNqLanguageMode('en')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                        nqLanguageMode === 'en' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <span>English Only</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setNqLanguageMode('hi')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                        nqLanguageMode === 'hi' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <span>Hindi Only</span>
                    </button>
                  </div>
                </div>

                {nqSuccessBanner && (
                  <div className="p-3.5 bg-emerald-50 border border-emerald-300 text-emerald-950 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                      <span className="font-bold text-xs">{nqSuccessBanner}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPaperWorkspaceTab('questions')}
                      className="px-3.5 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold transition flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <span>View All ({fileQuestions.length})</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {/* Question Statement */}
                <div className="space-y-2">
                  {nqLanguageMode === 'bilingual' ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="bg-white p-3 rounded-xl border border-slate-200 space-y-1">
                        <div className="flex items-center justify-between">
                          <label className="font-bold text-slate-800 text-[11px]">Question Statement (English) *</label>
                          <span className="text-[10px] font-bold uppercase text-blue-700">English</span>
                        </div>
                        <textarea
                          rows={3}
                          value={nqQuestionEn}
                          onChange={(e) => setNqQuestionEn(e.target.value)}
                          placeholder="Type question in English..."
                          className="w-full p-2.5 border border-slate-200 rounded-lg text-xs bg-slate-50/50 focus:bg-white focus:ring-2 focus:ring-indigo-500 outline-none"
                        />
                      </div>
                      <div className="bg-white p-3 rounded-xl border border-amber-200 space-y-1">
                        <div className="flex items-center justify-between">
                          <label className="font-bold text-slate-800 text-[11px]">Question Statement (Hindi)</label>
                          <span className="text-[10px] font-bold uppercase text-amber-800">Hindi</span>
                        </div>
                        <textarea
                          rows={3}
                          value={nqQuestionHi}
                          onChange={(e) => setNqQuestionHi(e.target.value)}
                          placeholder="प्रश्न हिंदी में लिखें (वैकल्पिक)..."
                          className="w-full p-2.5 border border-amber-200 rounded-lg text-xs bg-amber-50/20 focus:bg-white focus:ring-2 focus:ring-amber-500 outline-none"
                        />
                      </div>
                    </div>
                  ) : nqLanguageMode === 'en' ? (
                    <div className="bg-white p-3.5 rounded-xl border border-slate-200 space-y-1">
                      <label className="block font-bold text-slate-800 text-xs">Question Statement (English) *</label>
                      <textarea
                        rows={3}
                        value={nqQuestionEn}
                        onChange={(e) => setNqQuestionEn(e.target.value)}
                        placeholder="Type English question statement here..."
                        className="w-full p-2.5 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                      />
                    </div>
                  ) : (
                    <div className="bg-white p-3.5 rounded-xl border border-amber-200 space-y-1">
                      <label className="block font-bold text-slate-800 text-xs">Question Statement (Hindi) *</label>
                      <textarea
                        rows={3}
                        value={nqQuestionHi}
                        onChange={(e) => setNqQuestionHi(e.target.value)}
                        placeholder="प्रश्न हिंदी में लिखें..."
                        className="w-full p-2.5 border border-amber-300 rounded-lg text-xs focus:ring-2 focus:ring-amber-500 outline-none"
                      />
                    </div>
                  )}
                </div>

                {/* Options A, B, C, D + Radio Answer Key */}
                <div className="bg-white p-4 rounded-xl border border-slate-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                    <span className="font-bold text-slate-800 text-xs uppercase tracking-wider">
                      Answer Options (A, B, C, D) &amp; Correct Key
                    </span>
                    <span className="text-[11px] text-slate-500">Enter text, upload an image (image-only allowed), or both</span>
                  </div>

                  {(['A', 'B', 'C', 'D'] as const).map((letter) => {
                    const enVal = letter === 'A' ? nqOptAEn : letter === 'B' ? nqOptBEn : letter === 'C' ? nqOptCEn : nqOptDEn;
                    const setEnVal = letter === 'A' ? setNqOptAEn : letter === 'B' ? setNqOptBEn : letter === 'C' ? setNqOptCEn : setNqOptDEn;
                    const hiVal = letter === 'A' ? nqOptAHi : letter === 'B' ? nqOptBHi : letter === 'C' ? nqOptCHi : nqOptDHi;
                    const setHiVal = letter === 'A' ? setNqOptAHi : letter === 'B' ? setNqOptBHi : letter === 'C' ? setNqOptCHi : setNqOptDHi;
                    const imgVal = letter === 'A' ? nqOptAImg : letter === 'B' ? nqOptBImg : letter === 'C' ? nqOptCImg : nqOptDImg;
                    const setImgVal = letter === 'A' ? setNqOptAImg : letter === 'B' ? setNqOptBImg : letter === 'C' ? setNqOptCImg : setNqOptDImg;
                    const isCorrect = nqCorrectAns === letter;
                    const isImgOpen = nqInlineOptImgLetter === letter || Boolean(imgVal);

                    return (
                      <div
                        key={letter}
                        className={`p-3 rounded-xl border transition space-y-2.5 ${
                          isCorrect ? 'bg-emerald-50/60 border-emerald-300 ring-1 ring-emerald-300' : 'bg-slate-50/50 border-slate-200'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-6 h-6 rounded-lg flex items-center justify-center font-black text-xs ${
                                isCorrect ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-700'
                              }`}
                            >
                              {letter}
                            </span>
                            <span className="font-bold text-slate-800 text-xs">Option {letter}</span>
                            <button
                              type="button"
                              onClick={() => setNqInlineOptImgLetter(nqInlineOptImgLetter === letter ? null : letter)}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold cursor-pointer ${
                                imgVal
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                  : 'bg-white border-indigo-200 text-indigo-700 hover:bg-indigo-50'
                              }`}
                            >
                              <ImageIcon className="w-3 h-3" />
                              <span>{imgVal ? 'Image Added' : isImgOpen ? 'Hide Image' : '+ Option Image'}</span>
                            </button>
                          </div>

                          <label className="flex items-center gap-1.5 cursor-pointer bg-white px-2.5 py-1 rounded-lg border border-slate-200">
                            <input
                              type="radio"
                              name="pyqQuickCorrectAnswer"
                              checked={isCorrect}
                              onChange={() => setNqCorrectAns(letter)}
                              className="w-3.5 h-3.5 text-emerald-600 cursor-pointer"
                            />
                            <span className={`text-[11px] font-bold ${isCorrect ? 'text-emerald-700' : 'text-slate-600'}`}>
                              {isCorrect ? 'Correct Answer' : 'Mark Correct'}
                            </span>
                          </label>
                        </div>

                        {nqLanguageMode === 'bilingual' ? (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              type="text"
                              value={enVal}
                              onChange={(e) => setEnVal(e.target.value)}
                              placeholder={`Option ${letter} English (optional if image uploaded)`}
                              className="w-full min-h-[38px] px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
                            />
                            <input
                              type="text"
                              value={hiVal}
                              onChange={(e) => setHiVal(e.target.value)}
                              placeholder={`विकल्प ${letter} (हिंदी)`}
                              className="w-full min-h-[38px] px-3 py-1.5 border border-amber-300 rounded-lg text-xs bg-white"
                            />
                          </div>
                        ) : nqLanguageMode === 'en' ? (
                          <input
                            type="text"
                            value={enVal}
                            onChange={(e) => setEnVal(e.target.value)}
                            placeholder={`Option ${letter} English (optional if image uploaded)`}
                            className="w-full min-h-[38px] px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
                          />
                        ) : (
                          <input
                            type="text"
                            value={hiVal}
                            onChange={(e) => setHiVal(e.target.value)}
                            placeholder={`विकल्प ${letter} (हिंदी) (इमेज अपलोड होने पर वैकल्पिक)`}
                            className="w-full min-h-[38px] px-3 py-1.5 border border-amber-300 rounded-lg text-xs bg-white"
                          />
                        )}

                        {isImgOpen && (
                          <div className="pt-1">
                            <DriveImageUploader
                              compact
                              label={`Option ${letter} Image / Diagram (Image-only option supported)`}
                              value={imgVal}
                              onChange={setImgVal}
                              examName={activeFile.exam_name || activeFile.folder_name || undefined}
                              subjectName={activeNewQuestionSubjectName}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Subject (with quick add), Difficulty, Marks, Negative */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 bg-white p-3.5 rounded-xl border border-slate-200">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="font-bold text-slate-700 text-[11px]">Subject *</label>
                      <button
                        type="button"
                        onClick={() => setNqShowNewSubject((v) => !v)}
                        className="text-[10px] font-bold text-blue-600 hover:underline cursor-pointer"
                      >
                        {nqShowNewSubject ? 'Cancel' : '+ New Subject'}
                      </button>
                    </div>
                    {nqShowNewSubject ? (
                      <div className="flex gap-1">
                        <input
                          type="text"
                          value={nqNewSubjectName}
                          onChange={(e) => setNqNewSubjectName(e.target.value)}
                          placeholder="Subject name..."
                          className="w-full min-h-[38px] px-2 py-1 border border-blue-300 rounded-lg text-xs bg-white"
                        />
                        <button
                          type="button"
                          disabled={nqCreatingSubject || !nqNewSubjectName.trim()}
                          onClick={handleQuickCreateSubject}
                          className="px-2.5 bg-blue-600 text-white rounded-lg text-[11px] font-bold cursor-pointer disabled:opacity-50"
                        >
                          Add
                        </button>
                      </div>
                    ) : (
                      <select
                        value={nqSubjectId}
                        onChange={(e) => setNqSubjectId(e.target.value)}
                        className="w-full min-h-[38px] px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-medium text-xs"
                      >
                        {subjects.map((s) => (
                          <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                      </select>
                    )}
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 text-[11px] mb-1">Difficulty</label>
                    <select
                      value={nqDifficulty}
                      onChange={(e) => setNqDifficulty(e.target.value as any)}
                      className="w-full min-h-[38px] px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-medium text-xs"
                    >
                      <option value="easy">Easy</option>
                      <option value="medium">Medium</option>
                      <option value="hard">Hard</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 text-[11px] mb-1">Correct Marks (+)</label>
                    <input
                      type="number"
                      step="0.25"
                      value={nqMarks}
                      onChange={(e) => setNqMarks(Number(e.target.value) || 1)}
                      className="w-full min-h-[38px] px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-medium text-xs"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 text-[11px] mb-1">Negative Marks (-)</label>
                    <input
                      type="number"
                      step="0.05"
                      min={0}
                      value={nqNegMarks}
                      onChange={(e) => setNqNegMarks(Number(e.target.value) || 0)}
                      className="w-full min-h-[38px] px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-medium text-xs"
                    />
                  </div>
                </div>

                {/* Explanation */}
                <div className="bg-white p-3.5 rounded-xl border border-slate-200 space-y-2">
                  <label className="block font-bold text-slate-800 text-xs">
                    Explanation &amp; Solution <span className="text-slate-400 font-normal">(Optional)</span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={nqExpEn}
                      onChange={(e) => setNqExpEn(e.target.value)}
                      placeholder="Solution / Explanation in English..."
                      className="w-full min-h-[38px] px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
                    />
                    <input
                      type="text"
                      value={nqExpHi}
                      onChange={(e) => setNqExpHi(e.target.value)}
                      placeholder="हिंदी में व्याख्या (वैकल्पिक)..."
                      className="w-full min-h-[38px] px-3 py-1.5 border border-amber-300 rounded-lg text-xs bg-white"
                    />
                  </div>
                </div>

                {/* Gmail Drive Diagram Uploads */}
                <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-4">
                  <DriveImageUploader
                    label="Question Diagram / Image (Auto-Save to Gmail Drive Exam/Subject Folder)"
                    value={nqImageUrl}
                    onChange={setNqImageUrl}
                    examName={activeFile.exam_name || activeFile.folder_name || undefined}
                    subjectName={activeNewQuestionSubjectName}
                  />

                  <div className="pt-2 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => setNqShowOptionImages((v) => !v)}
                      className="w-full py-2.5 px-3 rounded-xl bg-slate-50 border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold flex items-center justify-between transition cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <ImageIcon className="w-4 h-4 text-indigo-600" />
                        <span>Option A–D &amp; Solution Diagrams (Optional)</span>
                      </span>
                      {nqShowOptionImages ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>

                    {nqShowOptionImages && (
                      <div className="mt-3 space-y-3 p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <DriveImageUploader
                            label="Option A Diagram"
                            value={nqOptAImg}
                            onChange={setNqOptAImg}
                            compact
                            examName={activeFile.exam_name || activeFile.folder_name || undefined}
                            subjectName={activeNewQuestionSubjectName}
                          />
                          <DriveImageUploader
                            label="Option B Diagram"
                            value={nqOptBImg}
                            onChange={setNqOptBImg}
                            compact
                            examName={activeFile.exam_name || activeFile.folder_name || undefined}
                            subjectName={activeNewQuestionSubjectName}
                          />
                          <DriveImageUploader
                            label="Option C Diagram"
                            value={nqOptCImg}
                            onChange={setNqOptCImg}
                            compact
                            examName={activeFile.exam_name || activeFile.folder_name || undefined}
                            subjectName={activeNewQuestionSubjectName}
                          />
                          <DriveImageUploader
                            label="Option D Diagram"
                            value={nqOptDImg}
                            onChange={setNqOptDImg}
                            compact
                            examName={activeFile.exam_name || activeFile.folder_name || undefined}
                            subjectName={activeNewQuestionSubjectName}
                          />
                        </div>
                        <DriveImageUploader
                          label="Solution Diagram"
                          value={nqSolImg}
                          onChange={setNqSolImg}
                          compact
                          examName={activeFile.exam_name || activeFile.folder_name || undefined}
                          subjectName={activeNewQuestionSubjectName}
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap justify-end gap-2 pt-2">
                  <button
                    type="button"
                    disabled={savingNewQuestion}
                    onClick={(e) => handleSaveNewQuestionToPaper(e, 'questions')}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    Save &amp; View Paper
                  </button>
                  <button
                    type="submit"
                    disabled={savingNewQuestion}
                    className="min-h-[44px] px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-xs"
                  >
                    <PlusCircle className="w-4 h-4 shrink-0" />
                    <span>{savingNewQuestion ? 'Saving...' : 'Save & Add Next Question'}</span>
                  </button>
                </div>
              </form>
            )}

            {paperWorkspaceTab === 'bank' && (
              <div className="space-y-4">
                <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 min-w-[200px]">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={bankSearch}
                        onChange={(e) => setBankSearch(e.target.value)}
                        placeholder="Search Question Bank by text, exam, year, or code..."
                        className="w-full min-h-[42px] pl-8 pr-3 py-1.5 border border-slate-300 rounded-xl text-xs bg-white"
                      />
                    </div>
                    <select
                      value={bankSubjectFilter}
                      onChange={(e) => setBankSubjectFilter(e.target.value)}
                      className="min-h-[42px] px-3 py-1.5 border border-slate-300 rounded-xl text-xs font-semibold bg-white"
                    >
                      <option value="all">All Subjects</option>
                      {subjects.map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        const visibleIds = filteredBankQuestions.slice(0, 100).map((q) => q.id);
                        setBankPickedIds(Array.from(new Set([...bankPickedIds, ...visibleIds])));
                      }}
                      className="min-h-[42px] px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-bold cursor-pointer whitespace-nowrap"
                    >
                      Select Visible ({Math.min(100, filteredBankQuestions.length)})
                    </button>
                    <button
                      type="button"
                      onClick={() => setBankPickedIds([])}
                      className="min-h-[42px] px-3 py-1.5 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-bold cursor-pointer whitespace-nowrap"
                    >
                      Clear
                    </button>
                  </div>

                  <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-700">Quick Select First:</span>
                      <input
                        type="number"
                        min={1}
                        max={200}
                        value={bankBatchCount}
                        onChange={(e) => setBankBatchCount(Math.max(1, Number(e.target.value) || 25))}
                        className="w-16 min-h-[36px] px-2 py-1 border border-slate-300 rounded-lg text-xs font-bold text-center bg-white tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const picked = filteredBankQuestions.slice(0, bankBatchCount).map((q) => q.id);
                          setBankPickedIds(Array.from(new Set([...bankPickedIds, ...picked])));
                        }}
                        className="min-h-[36px] px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                      >
                        + Select First {bankBatchCount}
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={bankPickedIds.length === 0 || addingFromBank}
                      onClick={handleAddPickedFromBank}
                      className="min-h-[40px] px-4 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      {addingFromBank ? 'Adding...' : `Add ${bankPickedIds.length} Selected Question(s) to Paper`}
                    </button>
                  </div>
                </div>

                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-[440px] overflow-y-auto">
                  {loadingBank ? (
                    <div className="py-10 text-center text-xs text-slate-500">Loading Question Bank...</div>
                  ) : filteredBankQuestions.length === 0 ? (
                    <div className="py-10 text-center text-xs text-slate-500">
                      No matching questions available (already attached questions are hidden).
                    </div>
                  ) : (
                    filteredBankQuestions.slice(0, 100).map((q) => {
                      const picked = bankPickedIds.includes(q.id);
                      return (
                        <div
                          key={q.id}
                          onClick={() =>
                            setBankPickedIds((prev) => (prev.includes(q.id) ? prev.filter((id) => id !== q.id) : [...prev, q.id]))
                          }
                          className={`p-3.5 cursor-pointer flex items-start gap-2.5 transition ${
                            picked ? 'bg-blue-50/50' : 'hover:bg-slate-50'
                          }`}
                        >
                          {picked ? (
                            <CheckSquare className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
                          ) : (
                            <Square className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="text-[11px] font-semibold text-slate-500 tabular-nums">
                              {[q.question_id_code, q.subject_name || 'General', q.exam_category, q.pyq_year]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                            <p className="text-xs font-semibold text-slate-900 mt-0.5 line-clamp-2">{q.question_en}</p>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : globalSearch.trim() && !selectedSubExam ? (
        /* ==================== GLOBAL SEARCH ACROSS EXAMS & SHIFT PAPERS ==================== */
        <div className="space-y-5">
          {globalSearchMatches.subExams.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200/90 p-5 space-y-3">
              <h2 className="text-sm font-bold text-slate-900">
                Matching Sub-Exams ({globalSearchMatches.subExams.length})
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {globalSearchMatches.subExams.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => {
                      setSelectedCategoryId(sub.parent_id || null);
                      setSelectedSubExamId(sub.id);
                      setSelectedYear('all');
                      setGlobalSearch('');
                    }}
                    className="p-4 rounded-xl border border-slate-200 hover:border-blue-400 hover:bg-blue-50/30 text-left transition cursor-pointer flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-slate-900 truncate">{sub.name}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                        {sub.file_count || 0} Papers · {sub.question_count || 0} Qs
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="bg-white rounded-2xl border border-slate-200/90 p-5 space-y-3">
            <h2 className="text-sm font-bold text-slate-900">
              Matching Date &amp; Shift Papers ({globalSearchMatches.papers.length})
            </h2>
            {globalSearchMatches.papers.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">No shift papers match "{globalSearch}".</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {globalSearchMatches.papers.map((paper) => (
                  <div
                    key={paper.id}
                    onClick={() => openPaperDetail(paper)}
                    className="p-4 rounded-xl border border-slate-200 hover:border-blue-400 cursor-pointer flex items-center justify-between gap-3 transition"
                  >
                    <div className="min-w-0">
                      <div className="text-[11px] font-bold text-blue-700">
                        {paper.parent_folder_name ? `${paper.parent_folder_name} · ` : ''}
                        {paper.folder_name}
                      </div>
                      <div className="text-sm font-bold text-slate-900 truncate mt-0.5">{paper.name}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                        {[paper.pyq_year, formatExamDateLabel(paper.exam_date), paper.shift, `${paper.question_count || 0} Qs`]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : selectedSubExam ? (
        /* ==================== VIEW 3: INSIDE SUB-EXAM -> YEARS + DATE/SHIFT PAPERS ==================== */
        <div className="space-y-5">
          {/* Sub-Exam Info Bar & Year Folder Selector */}
          <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-2xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedSubExamId(null);
                    setSelectedYear('all');
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:text-blue-800 cursor-pointer mb-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to {selectedCategory?.name || 'All Categories'}</span>
                </button>
                <h2 className="font-display text-xl font-bold text-slate-900">{selectedSubExam.name}</h2>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  {selectedSubExam.description || `${selectedSubExam.name} previous year papers`} · Default Pattern: {selectedSubExam.default_duration || 60}m, +{selectedSubExam.default_pos_marks ?? 2} / -{selectedSubExam.default_neg_marks ?? 0.5}, {selectedSubExam.default_total_q || 100} Qs
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={visibilityFilter}
                  onChange={(e) => setVisibilityFilter(e.target.value as any)}
                  className="min-h-[42px] px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-semibold text-slate-700"
                >
                  <option value="all">All Papers ({subExamFiles.length})</option>
                  <option value="published">Live Only</option>
                  <option value="scheduled">Scheduled Only</option>
                  <option value="hidden">Draft / Hidden</option>
                </select>
                <button
                  type="button"
                  onClick={() => openEditFolderModal(selectedSubExam)}
                  className="min-h-[42px] px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl text-xs font-semibold text-slate-700 flex items-center gap-1.5 cursor-pointer"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                  <span>Edit Exam Pattern</span>
                </button>
              </div>
            </div>

            {/* Testbook-style Year Folder Tabs */}
            <div className="pt-3 border-t border-slate-100">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">
                Select Year Folder
              </div>
              <div className="flex items-center gap-2 overflow-x-auto sm:flex-wrap pb-1 sm:pb-0 scrollbar-none">
                <button
                  type="button"
                  onClick={() => setSelectedYear('all')}
                  className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
                    selectedYear === 'all'
                      ? 'bg-[#0F172A] text-white border-[#0F172A]'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  All Years ({subExamFiles.length})
                </button>

                {subExamYears.map((yrObj) => (
                  <button
                    key={yrObj.year}
                    type="button"
                    onClick={() => setSelectedYear(yrObj.year)}
                    className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
                      selectedYear === yrObj.year
                        ? 'bg-blue-600 text-white border-blue-600'
                        : yrObj.total > 0
                        ? 'bg-blue-50/60 text-blue-800 border-blue-200 hover:bg-blue-100/70'
                        : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {yrObj.year} ({yrObj.total})
                  </button>
                ))}

                {showCustomYearInput ? (
                  <div className="flex items-center gap-1 shrink-0">
                    <input
                      type="text"
                      value={customYearValue}
                      onChange={(e) => setCustomYearValue(e.target.value)}
                      placeholder="e.g. 2016"
                      className="w-24 min-h-[38px] px-2.5 py-1 border border-blue-400 rounded-xl text-xs font-bold bg-white"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const yr = customYearValue.trim();
                        if (yr) {
                          setShowCustomYearInput(false);
                          setCustomYearValue('');
                          openCreatePaperModal(yr);
                        }
                      }}
                      className="min-h-[38px] px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold cursor-pointer whitespace-nowrap"
                    >
                      + Create Paper
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowCustomYearInput(false);
                        setCustomYearValue('');
                      }}
                      className="p-2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowCustomYearInput(true)}
                    className="min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-bold border border-dashed border-slate-300 text-slate-600 hover:border-blue-400 hover:text-blue-700 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    + Custom Year Paper
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Date & Shift Papers List */}
          {filteredSubExamPapers.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200/90 p-10 text-center space-y-3">
              <Calendar className="w-10 h-10 text-slate-300 mx-auto" />
              <h3 className="text-base font-display font-bold text-slate-900">
                No Papers in {selectedSubExam.name} {selectedYear !== 'all' ? `(${selectedYear})` : ''} Yet
              </h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Create a date-wise shift file (e.g. 09 Sep 2024 · Tier-I · Shift 1) right here and upload CSV/Excel/PDF or add questions inside it.
              </p>
              <div className="flex flex-wrap justify-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => openCreatePaperModal(selectedYear)}
                  className="min-h-[44px] px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 cursor-pointer"
                >
                  <FilePlus className="w-4 h-4" />
                  <span>+ Create {selectedYear !== 'all' ? selectedYear : ''} Date &amp; Shift Paper</span>
                </button>
                {onNavigateToUpload && (
                  <button
                    type="button"
                    onClick={() => onNavigateToUpload(selectedSubExam.id)}
                    className="min-h-[44px] px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    <span>Bulk Upload Into {selectedSubExam.name}</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredSubExamPapers.map((file) => {
                const effStatus = getEffectivePublishStatus(file);
                const dateLabel = formatExamDateLabel(file.exam_date);
                const scheduleLabel = formatScheduleLabel(file.start_datetime);
                const displayTotalMarks =
                  file.total_marks && Number(file.total_marks) > 0
                    ? Number(file.total_marks)
                    : (file.question_count || 0) * Number(file.positive_marks || 2);
                return (
                  <div
                    key={file.id}
                    className="bg-white rounded-2xl border border-slate-200/90 hover:border-blue-300 p-4 sm:p-5 transition flex flex-col justify-between gap-4 shadow-2xs"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => openPaperDetail(file)}
                          className="text-left group cursor-pointer flex-1 min-w-0"
                        >
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-bold uppercase tracking-wider mb-1">
                            <span
                              className={
                                effStatus === 'live'
                                  ? 'text-emerald-700'
                                  : effStatus === 'scheduled'
                                  ? 'text-amber-700'
                                  : 'text-slate-500'
                              }
                            >
                              {effStatus === 'live'
                                ? 'Live to Students'
                                : effStatus === 'scheduled'
                                ? `Scheduled${scheduleLabel ? ` · ${scheduleLabel}` : ''}`
                                : 'Draft / Hidden'}
                            </span>
                            {file.tier && (
                              <>
                                <span className="text-slate-300">·</span>
                                <span className="text-blue-700">{file.tier}</span>
                              </>
                            )}
                            {file.pyq_year && (
                              <>
                                <span className="text-slate-300">·</span>
                                <span className="font-mono text-slate-700">{file.pyq_year}</span>
                              </>
                            )}
                          </div>
                          <h3 className="font-display font-bold text-base text-slate-900 group-hover:text-blue-700 transition">
                            {file.name}
                          </h3>
                        </button>

                        <button
                          type="button"
                          disabled={togglingFileId === file.id}
                          onClick={() => openScheduleModal(file)}
                          className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition ${
                            effStatus === 'live'
                              ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600'
                              : effStatus === 'scheduled'
                              ? 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300'
                              : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-300'
                          }`}
                        >
                          {effStatus === 'live' ? (
                            <Eye className="w-3.5 h-3.5" />
                          ) : effStatus === 'scheduled' ? (
                            <Clock className="w-3.5 h-3.5 text-amber-700" />
                          ) : (
                            <EyeOff className="w-3.5 h-3.5 text-slate-400" />
                          )}
                          <span>{effStatus === 'live' ? 'Live' : effStatus === 'scheduled' ? 'Scheduled' : 'Draft'}</span>
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 tabular-nums">
                        {dateLabel && (
                          <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
                            <Calendar className="w-3.5 h-3.5 text-blue-600" />
                            <span>{dateLabel}</span>
                          </span>
                        )}
                        {file.shift && (
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5 text-slate-400" />
                            <span>{file.shift}</span>
                          </span>
                        )}
                        <span>
                          <strong className="text-slate-900">{file.question_count || 0}</strong> Questions
                        </span>
                        <span className="text-slate-300">·</span>
                        <span>
                          <strong className="text-blue-700">{displayTotalMarks}</strong> Marks
                        </span>
                        <span className="text-slate-300">·</span>
                        <span>
                          {file.duration_minutes}m (+{file.positive_marks} / -{file.negative_marks})
                        </span>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => openPaperDetail(file, (file.question_count || 0) === 0 ? 'upload' : 'questions')}
                        className="min-h-[40px] px-3.5 py-1.5 bg-[#0F172A] hover:bg-blue-700 text-white text-xs font-bold rounded-xl cursor-pointer whitespace-nowrap transition"
                      >
                        {(file.question_count || 0) === 0 ? 'Open & Upload Questions' : 'Arrange & Add Questions'}
                      </button>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openPaperDetail(file, 'upload')}
                          className="p-2 min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-600 hover:text-blue-700 hover:bg-blue-50 cursor-pointer"
                          title="Upload CSV / Excel / PDF directly into this paper"
                        >
                          <Upload className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditPaperModal(file)}
                          className="p-2 min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-600 hover:text-blue-700 hover:bg-blue-50 cursor-pointer"
                          title="Edit Date, Shift & Test Settings"
                        >
                          <SlidersHorizontal className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExportFileCSV(file)}
                          className="p-2 min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-600 hover:text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                          title="Export Paper CSV"
                        >
                          <Download className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDuplicateFile(file)}
                          className="p-2 min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-600 hover:text-blue-700 hover:bg-blue-50 cursor-pointer"
                          title="Duplicate Paper"
                        >
                          <Copy className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setFileToDelete(file);
                            setDeleteOrphanQuestions(false);
                          }}
                          className="p-2 min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                          title="Delete Paper"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : selectedCategory ? (
        /* ==================== VIEW 2: SUB-EXAMS INSIDE CATEGORY (e.g. SSC -> CGL, CHSL, MTS...) ==================== */
        <div className="space-y-5">
          <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <button
                type="button"
                onClick={() => setSelectedCategoryId(null)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:text-blue-800 cursor-pointer mb-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to All Exam Categories</span>
              </button>
              <h2 className="font-display text-xl font-bold text-slate-900">{selectedCategory.name}</h2>
              <p className="text-xs text-slate-500 mt-0.5">{selectedCategory.description}</p>
            </div>
            <div className="flex items-center gap-2 text-xs text-slate-600 tabular-nums">
              <span>
                <strong className="text-slate-900">{(selectedCategory.subExams || []).length}</strong> Sub-Exams
              </span>
              <span className="text-slate-300">·</span>
              <span>
                <strong className="text-slate-900">{selectedCategory.file_count || 0}</strong> Papers
              </span>
              <span className="text-slate-300">·</span>
              <span>
                <strong className="text-blue-700">{selectedCategory.question_count || 0}</strong> Questions
              </span>
            </div>
          </div>

          {/* Sub-Exam Grid */}
          {(selectedCategory.subExams || []).length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200/90 p-10 text-center space-y-3">
              <Folder className="w-10 h-10 text-slate-300 mx-auto" />
              <div className="text-sm font-bold text-slate-800">No Sub-Exams in {selectedCategory.name} Yet</div>
              <button
                type="button"
                onClick={() => openCreateSubExamModal(selectedCategory.id)}
                className="min-h-[42px] px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl cursor-pointer"
              >
                + Add First Sub-Exam
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {(selectedCategory.subExams || []).map((sub) => (
                <div
                  key={sub.id}
                  className="bg-white rounded-2xl border border-slate-200/90 hover:border-blue-400 hover:shadow-sm transition flex flex-col justify-between overflow-hidden"
                >
                  <div
                    onClick={() => {
                      setSelectedSubExamId(sub.id);
                      setSelectedYear('all');
                    }}
                    className="p-5 cursor-pointer space-y-2.5 flex-1"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                          <FolderOpen className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <h3 className="font-display font-bold text-base text-slate-900 truncate">{sub.name}</h3>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            {sub.default_duration || 60}m · +{sub.default_pos_marks ?? 2}/-{sub.default_neg_marks ?? 0.5} · {sub.default_total_q || 100} Qs
                          </div>
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0 mt-1" />
                    </div>

                    <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed">
                      {sub.description || 'Year & date-wise previous year papers'}
                    </p>

                    {/* Years quick preview */}
                    {sub.years && sub.years.length > 0 && (
                      <div className="text-[11px] text-slate-500 pt-1 tabular-nums">
                        Years:{' '}
                        <span className="font-semibold text-slate-800">
                          {sub.years.slice(0, 4).map((y) => `${y.year} (${y.file_count})`).join(' · ')}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="px-5 py-3 bg-slate-50/80 border-t border-slate-100 flex items-center justify-between text-xs tabular-nums">
                    <div className="text-slate-600">
                      <strong className="text-slate-900">{sub.file_count || 0}</strong> Papers ·{' '}
                      <strong className="text-emerald-700">{sub.published_count || 0}</strong> Live ·{' '}
                      <strong className="text-blue-700">{sub.question_count || 0}</strong> Qs
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openCreatePaperModal(undefined, sub);
                        }}
                        className="px-2 py-1 rounded-lg text-emerald-700 hover:bg-emerald-50 font-bold text-[11px] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        title={`Create new paper inside ${sub.name}`}
                      >
                        <FilePlus className="w-3.5 h-3.5" />
                        <span>+ Paper</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditFolderModal(sub)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 cursor-pointer"
                        title="Edit Sub-Exam"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setFolderToDelete(sub)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                        title="Delete Sub-Exam"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Direct Category-Level Papers (older uploads stored on parent category, easy 1-click move to Sub-Exam) */}
          {directCategoryFiles.length > 0 && (
            <div className="bg-amber-50/60 rounded-2xl border border-amber-200 p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-amber-950">
                    General "{selectedCategory.name}" Papers ({directCategoryFiles.length})
                  </h3>
                  <p className="text-xs text-amber-800">
                    These papers are directly inside {selectedCategory.name}. Open them or move them into a specific sub-exam folder above.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {directCategoryFiles.map((df) => (
                  <div
                    key={df.id}
                    className="bg-white rounded-xl border border-amber-200/80 p-3.5 flex items-center justify-between gap-3"
                  >
                    <div onClick={() => openPaperDetail(df)} className="min-w-0 flex-1 cursor-pointer">
                      <div className="text-xs font-bold text-slate-900 truncate hover:text-blue-700">{df.name}</div>
                      <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                        {[df.pyq_year, df.shift, `${df.question_count || 0} Qs`].filter(Boolean).join(' · ')}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => openPaperDetail(df, 'upload')}
                        className="min-h-[36px] px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-bold rounded-lg cursor-pointer whitespace-nowrap flex items-center gap-1"
                        title="Upload CSV / Excel / PDF directly into this paper"
                      >
                        <Upload className="w-3 h-3" />
                        <span>Upload</span>
                      </button>
                      {(selectedCategory.subExams || []).length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setPaperToReassign(df);
                            setReassignTargetFolderId((selectedCategory.subExams || [])[0]?.id || '');
                          }}
                          className="min-h-[36px] px-2.5 py-1 bg-amber-100 hover:bg-amber-200 text-amber-950 text-[11px] font-bold rounded-lg cursor-pointer whitespace-nowrap"
                        >
                          Move to Sub-Exam
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openPaperDetail(df)}
                        className="min-h-[36px] px-2.5 py-1 bg-slate-900 text-white text-[11px] font-bold rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        Open
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* ==================== VIEW 1: ALL EXAM CATEGORIES (SSC, RAILWAY, BANKING, UPSC...) ==================== */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {categories.map((cat) => {
            const topSubs = (cat.subExams || []).slice(0, 4).map((s) => s.name);
            const remainingSubsCount = Math.max(0, (cat.subExams || []).length - topSubs.length);
            return (
              <div
                key={cat.id}
                className="bg-white rounded-2xl border border-slate-200/90 hover:border-blue-400 hover:shadow-md transition flex flex-col justify-between overflow-hidden"
              >
                <div className={`h-1.5 w-full ${getCategoryAccentBar(cat.color)}`} />

                <div
                  onClick={() => {
                    setSelectedCategoryId(cat.id);
                    setSelectedSubExamId(null);
                    setSelectedYear('all');
                  }}
                  className="p-5 cursor-pointer space-y-3 flex-1"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="font-display font-bold text-lg text-slate-900 truncate">{cat.name}</h2>
                      <p className="text-xs text-slate-500 mt-0.5 line-clamp-2">{cat.description}</p>
                    </div>
                    <ChevronRight className="w-5 h-5 text-slate-400 shrink-0 mt-0.5" />
                  </div>

                  {topSubs.length > 0 && (
                    <div className="text-xs text-slate-600 leading-relaxed">
                      <span className="text-slate-400 font-semibold">Includes: </span>
                      <span className="font-medium text-slate-800">
                        {topSubs.join(' · ')}
                        {remainingSubsCount > 0 ? ` · +${remainingSubsCount} more` : ''}
                      </span>
                    </div>
                  )}
                </div>

                <div className="px-5 py-3 bg-slate-50/80 border-t border-slate-100 flex items-center justify-between text-xs tabular-nums">
                  <div className="text-slate-600">
                    <strong className="text-slate-900">{(cat.subExams || []).length}</strong> Sub-Exams ·{' '}
                    <strong className="text-slate-900">{cat.file_count || 0}</strong> Papers ·{' '}
                    <strong className="text-blue-700">{cat.question_count || 0}</strong> Qs
                  </div>
                  {cat.id !== 'fld_general' && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openCreateSubExamModal(cat.id);
                        }}
                        className="px-2 py-1 rounded-lg text-blue-700 hover:bg-blue-50 font-bold text-[11px] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        title={`Add custom sub-exam inside ${cat.name}`}
                      >
                        <FolderPlus className="w-3.5 h-3.5" />
                        <span>+ Sub-Exam</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditFolderModal(cat)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 cursor-pointer"
                        title="Edit Category"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setFolderToDelete(cat)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                        title="Delete Category"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ==================== MODAL: CREATE / EDIT CATEGORY OR SUB-EXAM ==================== */}
      {showFolderModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col">
            <div className="p-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <h3 className="font-extrabold text-sm text-slate-900">
                {editingFolder
                  ? `Edit "${editingFolder.name}"`
                  : folderParentId
                  ? 'Add Sub-Exam Folder'
                  : 'Create New Exam Category'}
              </h3>
              <button
                type="button"
                onClick={() => setShowFolderModal(false)}
                className="min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveFolder} className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1">
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">
                  {folderParentId ? 'Sub-Exam Name *' : 'Category Name *'}
                </label>
                <input
                  type="text"
                  required
                  value={folderNameInput}
                  onChange={(e) => setFolderNameInput(e.target.value)}
                  placeholder={folderParentId ? 'e.g. SSC Scientific Assistant, RRB Ministerial' : 'e.g. Judiciary & Law'}
                  className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Description</label>
                <input
                  type="text"
                  value={folderDescInput}
                  onChange={(e) => setFolderDescInput(e.target.value)}
                  placeholder="Short description of papers inside this folder"
                  className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                />
              </div>

              {folderParentId ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Duration (min)</label>
                    <input
                      type="number"
                      min={5}
                      value={folderDurInput}
                      onChange={(e) => setFolderDurInput(Number(e.target.value) || 60)}
                      className="w-full min-h-[42px] px-2.5 py-1.5 border border-slate-300 rounded-xl text-xs font-semibold"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">+ Marks / Q</label>
                    <input
                      type="number"
                      step="0.25"
                      min={0.5}
                      value={folderPosInput}
                      onChange={(e) => setFolderPosInput(Number(e.target.value) || 1)}
                      className="w-full min-h-[42px] px-2.5 py-1.5 border border-slate-300 rounded-xl text-xs font-semibold"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">- Negative</label>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      value={folderNegInput}
                      onChange={(e) => setFolderNegInput(Number(e.target.value) || 0)}
                      className="w-full min-h-[42px] px-2.5 py-1.5 border border-slate-300 rounded-xl text-xs font-semibold"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Total Qs</label>
                    <input
                      type="number"
                      min={5}
                      value={folderTotalQInput}
                      onChange={(e) => setFolderTotalQInput(Number(e.target.value) || 100)}
                      className="w-full min-h-[42px] px-2.5 py-1.5 border border-slate-300 rounded-xl text-xs font-semibold"
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1.5">Header Accent Color</label>
                  <div className="flex flex-wrap gap-2">
                    {CATEGORY_COLORS.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setFolderColorInput(c.id)}
                        className={`min-h-[38px] px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                          folderColorInput === c.id ? 'border-blue-600 bg-blue-50 text-blue-900' : 'border-slate-200 text-slate-600'
                        }`}
                      >
                        <span className={`w-2.5 h-2.5 rounded-full ${c.bar}`} />
                        <span>{c.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowFolderModal(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingFolder}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {savingFolder ? 'Saving...' : editingFolder ? 'Save Changes' : 'Create Folder'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: CREATE / EDIT DATE & SHIFT PAPER ==================== */}
      {showPaperModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-xl w-full border border-slate-200 shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col">
            <div className="p-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <h3 className="font-extrabold text-sm text-slate-900">
                {editingPaper ? `Edit Paper: ${editingPaper.name}` : 'Create Year / Date & Shift Paper'}
              </h3>
              <button
                type="button"
                onClick={() => setShowPaperModal(false)}
                className="min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSavePaper} className="p-4 sm:p-5 space-y-3.5 overflow-y-auto flex-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-slate-800 mb-1">Exam Folder *</label>
                  <select
                    value={paperFolderId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setPaperFolderId(nextId);
                      if (!editingPaper) {
                        const fObj = allFolders.find((f) => f.id === nextId);
                        if (fObj) {
                          setPaperNameInput(buildSuggestedPaperName(fObj.name, paperYearInput, paperDateInput, paperTierInput, paperShiftInput));
                          if (fObj.default_duration) setPaperDurInput(fObj.default_duration);
                          if (fObj.default_pos_marks) setPaperPosInput(fObj.default_pos_marks);
                          if (fObj.default_neg_marks !== undefined) setPaperNegInput(fObj.default_neg_marks);
                        }
                      }
                    }}
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold bg-white"
                  >
                    {categories.map((cat) => (
                      <optgroup key={cat.id} label={cat.name}>
                        {(cat.subExams || []).map((sub) => (
                          <option key={sub.id} value={sub.id}>
                            {cat.name} &gt; {sub.name}
                          </option>
                        ))}
                        <option value={cat.id}>{cat.name} (General Category)</option>
                      </optgroup>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Exam Year *</label>
                  <input
                    type="text"
                    required
                    value={paperYearInput}
                    onChange={(e) => {
                      const v = e.target.value;
                      setPaperYearInput(v);
                      if (!editingPaper) {
                        const fObj = allFolders.find((f) => f.id === paperFolderId);
                        setPaperNameInput(buildSuggestedPaperName(fObj?.name || 'PYQ', v, paperDateInput, paperTierInput, paperShiftInput));
                      }
                    }}
                    placeholder="e.g. 2024"
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Exact Exam Date</label>
                  <input
                    type="date"
                    value={paperDateInput}
                    onChange={(e) => {
                      const v = e.target.value;
                      setPaperDateInput(v);
                      if (!editingPaper) {
                        const fObj = allFolders.find((f) => f.id === paperFolderId);
                        const lbl = formatExamDateLabel(v) || v;
                        setPaperNameInput(buildSuggestedPaperName(fObj?.name || 'PYQ', paperYearInput, lbl, paperTierInput, paperShiftInput));
                      }
                    }}
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Tier / Stage</label>
                  <input
                    type="text"
                    list="tier-presets"
                    value={paperTierInput}
                    onChange={(e) => {
                      const v = e.target.value;
                      setPaperTierInput(v);
                      if (!editingPaper) {
                        const fObj = allFolders.find((f) => f.id === paperFolderId);
                        const lbl = formatExamDateLabel(paperDateInput) || '';
                        setPaperNameInput(buildSuggestedPaperName(fObj?.name || 'PYQ', paperYearInput, lbl, v, paperShiftInput));
                      }
                    }}
                    placeholder="Tier-I, Prelims, CBT-1..."
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                  />
                  <datalist id="tier-presets">
                    {TIER_PRESETS.map((t) => (
                      <option key={t} value={t} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Shift / Timing</label>
                  <input
                    type="text"
                    list="shift-presets"
                    value={paperShiftInput}
                    onChange={(e) => {
                      const v = e.target.value;
                      setPaperShiftInput(v);
                      if (!editingPaper) {
                        const fObj = allFolders.find((f) => f.id === paperFolderId);
                        const lbl = formatExamDateLabel(paperDateInput) || '';
                        setPaperNameInput(buildSuggestedPaperName(fObj?.name || 'PYQ', paperYearInput, lbl, paperTierInput, v));
                      }
                    }}
                    placeholder="Shift 1 (Morning)"
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                  />
                  <datalist id="shift-presets">
                    {SHIFT_PRESETS.map((s) => (
                      <option key={s} value={s} />
                    ))}
                  </datalist>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-slate-800 mb-1">Paper Display Title *</label>
                  <input
                    type="text"
                    required
                    value={paperNameInput}
                    onChange={(e) => setPaperNameInput(e.target.value)}
                    placeholder="e.g. SSC CGL · Tier-I · 09 Sep 2024 · Shift 1"
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Duration (mins)</label>
                  <input
                    type="number"
                    min={5}
                    value={paperDurInput}
                    onChange={(e) => setPaperDurInput(Number(e.target.value) || 60)}
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold"
                  />
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-slate-800 mb-1">Total Marks</label>
                    <input
                      type="number"
                      step="0.5"
                      min={1}
                      value={paperTotalMarksInput}
                      onChange={(e) => setPaperTotalMarksInput(e.target.value)}
                      placeholder="Auto"
                      className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-800 mb-1">+Marks</label>
                    <input
                      type="number"
                      step="0.25"
                      min={0.5}
                      value={paperPosInput}
                      onChange={(e) => setPaperPosInput(Number(e.target.value) || 2)}
                      className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-800 mb-1">-Neg Marks</label>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      value={paperNegInput}
                      onChange={(e) => setPaperNegInput(Number(e.target.value) || 0)}
                      className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Portal Publish Mode</label>
                  <select
                    value={paperPublishStatusInput}
                    onChange={(e) => setPaperPublishStatusInput(e.target.value as 'draft' | 'scheduled' | 'live')}
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold bg-white"
                  >
                    <option value="draft">Draft (Hidden from Students)</option>
                    <option value="scheduled">Scheduled (Choose Date &amp; Time)</option>
                    <option value="live">Live on Student Portal</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Language Mode</label>
                  <select
                    value={paperLangInput}
                    onChange={(e) => setPaperLangInput(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold bg-white"
                  >
                    <option value="bilingual">Bilingual (English + Hindi)</option>
                    <option value="en">English Only</option>
                    <option value="hi">Hindi Only</option>
                  </select>
                </div>

                {paperPublishStatusInput === 'scheduled' && (
                  <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-xl bg-amber-50/70 border border-amber-200">
                    <div>
                      <label className="block text-xs font-bold text-amber-900 mb-1">Publish Date &amp; Time *</label>
                      <input
                        type="datetime-local"
                        value={paperStartDatetimeInput}
                        onChange={(e) => setPaperStartDatetimeInput(e.target.value)}
                        className="w-full min-h-[42px] px-3 py-1.5 border border-amber-300 rounded-xl text-xs font-semibold bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">End Date &amp; Time (Optional)</label>
                      <input
                        type="datetime-local"
                        value={paperEndDatetimeInput}
                        onChange={(e) => setPaperEndDatetimeInput(e.target.value)}
                        className="w-full min-h-[42px] px-3 py-1.5 border border-slate-300 rounded-xl text-xs bg-white"
                      />
                    </div>
                    {!editingPaper && (
                      <p className="sm:col-span-2 text-[11px] text-amber-800">
                        This schedule will activate automatically right after you upload at least 1 question on the next screen.
                      </p>
                    )}
                  </div>
                )}

                {paperPublishStatusInput === 'live' && !editingPaper && (
                  <p className="sm:col-span-2 text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl p-2.5 font-medium">
                    Paper starts safely as Draft until you upload questions on the next screen, then goes Live cleanly.
                  </p>
                )}

                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-slate-800 mb-1">Notes / Instructions</label>
                  <textarea
                    rows={2}
                    value={paperDescInput}
                    onChange={(e) => setPaperDescInput(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowPaperModal(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingPaper}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {savingPaper ? 'Saving...' : editingPaper ? 'Save Changes' : 'Create Paper'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}



      {/* ==================== MODAL: MOVE DIRECT CATEGORY FILE TO SUB-EXAM ==================== */}
      {paperToReassign && selectedCategory && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl p-5 space-y-4">
            <h3 className="font-extrabold text-sm text-slate-900">Move "{paperToReassign.name}" into Sub-Exam</h3>
            <select
              value={reassignTargetFolderId}
              onChange={(e) => setReassignTargetFolderId(e.target.value)}
              className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold bg-white"
            >
              {(selectedCategory.subExams || []).map((sub) => (
                <option key={sub.id} value={sub.id}>{sub.name}</option>
              ))}
            </select>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPaperToReassign(null)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!reassignTargetFolderId || reassigning}
                onClick={handleReassignPaper}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {reassigning ? 'Moving...' : 'Move Paper'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: MOVE / COPY SELECTED QUESTIONS ==================== */}
      {transferMode && activeFile && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold text-sm text-slate-900">
                {transferMode === 'move' ? 'Move' : 'Copy'} {selectedQuestionIds.length} Question(s)
              </h3>
              <button type="button" onClick={() => setTransferMode(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <select
              value={targetTransferFileId}
              onChange={(e) => setTargetTransferFileId(e.target.value)}
              className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold bg-white"
            >
              <option value="">-- Select destination PYQ paper --</option>
              {allFiles
                .filter((f) => f.id !== activeFile.id)
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.parent_folder_name ? `${f.parent_folder_name} > ` : ''}{f.folder_name} / {f.name} ({f.question_count || 0} Qs)
                  </option>
                ))}
            </select>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTransferMode(null)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!targetTransferFileId || transferring}
                onClick={handleTransferQuestions}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {transferring ? 'Processing...' : transferMode === 'move' ? 'Move Questions' : 'Copy Questions'}
              </button>
            </div>
          </div>
        </div>
      )}



      {/* ==================== MODAL: DELETE FOLDER CONFIRMATION ==================== */}
      {folderToDelete && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl p-5 space-y-4">
            <h3 className="font-extrabold text-sm text-slate-900">Delete "{folderToDelete.name}"?</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              No papers or questions will be lost. Existing papers will safely move to the parent category or General Uploads.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFolderToDelete(null)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteFolder}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
              >
                Delete Folder
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: IN-PLACE EDIT QUESTION ==================== */}
      {editingQuestion && activeFile && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-3xl w-full border border-slate-200 shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col">
            <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div>
                <h3 className="font-extrabold text-sm text-slate-900">
                  Edit Question {editingQuestion.question_id_code || ''}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Inside "{activeFile.name}" — edits update Question Bank &amp; Firebase automatically.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg text-[11px] font-bold">
                  {(['bilingual', 'en', 'hi'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setEqLangMode(m)}
                      className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                        eqLangMode === m ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {m === 'bilingual' ? 'En + Hi' : m === 'en' ? 'English' : 'Hindi'}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setEditingQuestion(null)}
                  className="min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <form onSubmit={handleSaveEditedQuestion} className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1 text-xs">
              <div className={eqLangMode === 'bilingual' ? 'grid grid-cols-1 md:grid-cols-2 gap-3' : 'space-y-3'}>
                {(eqLangMode === 'bilingual' || eqLangMode === 'en') && (
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Question (English)</label>
                    <textarea
                      rows={3}
                      value={eqQuestionEn}
                      onChange={(e) => setEqQuestionEn(e.target.value)}
                      className="w-full p-2.5 border border-slate-300 rounded-xl text-xs bg-white"
                    />
                  </div>
                )}
                {(eqLangMode === 'bilingual' || eqLangMode === 'hi') && (
                  <div>
                    <label className="block font-bold text-amber-800 mb-1">Question (Hindi)</label>
                    <textarea
                      rows={3}
                      value={eqQuestionHi}
                      onChange={(e) => setEqQuestionHi(e.target.value)}
                      className="w-full p-2.5 border border-amber-300 rounded-xl text-xs bg-amber-50/20"
                    />
                  </div>
                )}
              </div>

              <div className="space-y-2">
                {(['A', 'B', 'C', 'D'] as const).map((letter) => {
                  const enVal = letter === 'A' ? eqOptAEn : letter === 'B' ? eqOptBEn : letter === 'C' ? eqOptCEn : eqOptDEn;
                  const setEnVal = letter === 'A' ? setEqOptAEn : letter === 'B' ? setEqOptBEn : letter === 'C' ? setEqOptCEn : setEqOptDEn;
                  const hiVal = letter === 'A' ? eqOptAHi : letter === 'B' ? eqOptBHi : letter === 'C' ? eqOptCHi : eqOptDHi;
                  const setHiVal = letter === 'A' ? setEqOptAHi : letter === 'B' ? setEqOptBHi : letter === 'C' ? setEqOptCHi : setEqOptDHi;
                  const imgVal = letter === 'A' ? eqOptAImg : letter === 'B' ? eqOptBImg : letter === 'C' ? eqOptCImg : eqOptDImg;
                  const setImgVal = letter === 'A' ? setEqOptAImg : letter === 'B' ? setEqOptBImg : letter === 'C' ? setEqOptCImg : setEqOptDImg;
                  const isCorrect = eqCorrectAns === letter;
                  const isImgOpen = eqInlineOptImgLetter === letter || Boolean(imgVal);

                  return (
                    <div
                      key={letter}
                      className={`p-2.5 rounded-xl border space-y-2 ${
                        isCorrect ? 'bg-emerald-50/60 border-emerald-300' : 'bg-slate-50 border-slate-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-slate-800">Option {letter}</span>
                          <button
                            type="button"
                            onClick={() => setEqInlineOptImgLetter(eqInlineOptImgLetter === letter ? null : letter)}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold cursor-pointer ${
                              imgVal
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                : 'bg-white border-indigo-200 text-indigo-700 hover:bg-indigo-50'
                            }`}
                          >
                            <ImageIcon className="w-3 h-3" />
                            <span>{imgVal ? 'Image Added' : isImgOpen ? 'Hide Image' : '+ Option Image'}</span>
                          </button>
                        </div>
                        <label className="flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="radio"
                            name="pyqEditCorrectAns"
                            checked={isCorrect}
                            onChange={() => setEqCorrectAns(letter)}
                            className="w-3.5 h-3.5 text-emerald-600 cursor-pointer"
                          />
                          <span className={`text-[11px] font-bold ${isCorrect ? 'text-emerald-700' : 'text-slate-600'}`}>
                            Correct Answer
                          </span>
                        </label>
                      </div>
                      <div className={eqLangMode === 'bilingual' ? 'grid grid-cols-1 sm:grid-cols-2 gap-2' : ''}>
                        {(eqLangMode === 'bilingual' || eqLangMode === 'en') && (
                          <input
                            type="text"
                            value={enVal}
                            onChange={(e) => setEnVal(e.target.value)}
                            placeholder={`Option ${letter} English (optional if image uploaded)`}
                            className="w-full min-h-[38px] px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
                          />
                        )}
                        {(eqLangMode === 'bilingual' || eqLangMode === 'hi') && (
                          <input
                            type="text"
                            value={hiVal}
                            onChange={(e) => setHiVal(e.target.value)}
                            placeholder={`विकल्प ${letter} (हिंदी)`}
                            className="w-full min-h-[38px] px-3 py-1.5 border border-amber-300 rounded-lg text-xs bg-white"
                          />
                        )}
                      </div>
                      {isImgOpen && (
                        <DriveImageUploader
                          compact
                          label={`Option ${letter} Image (Image-only option supported)`}
                          value={imgVal}
                          onChange={setImgVal}
                          examName={activeFile.exam_name || activeFile.folder_name || undefined}
                          subjectName={subjects.find((s) => s.id === eqSubjectId)?.name || 'General Studies'}
                        />
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <label className="block font-bold text-slate-700 text-[11px] mb-1">Subject</label>
                  <select
                    value={eqSubjectId}
                    onChange={(e) => setEqSubjectId(e.target.value)}
                    className="w-full min-h-[38px] px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs"
                  >
                    {subjects.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 text-[11px] mb-1">Difficulty</label>
                  <select
                    value={eqDifficulty}
                    onChange={(e) => setEqDifficulty(e.target.value as any)}
                    className="w-full min-h-[38px] px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs"
                  >
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 text-[11px] mb-1">Marks (+)</label>
                  <input
                    type="number"
                    step="0.25"
                    value={eqMarks}
                    onChange={(e) => setEqMarks(Number(e.target.value) || 1)}
                    className="w-full min-h-[38px] px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 text-[11px] mb-1">Negative (-)</label>
                  <input
                    type="number"
                    step="0.05"
                    min={0}
                    value={eqNegMarks}
                    onChange={(e) => setEqNegMarks(Number(e.target.value) || 0)}
                    className="w-full min-h-[38px] px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="text"
                  value={eqExpEn}
                  onChange={(e) => setEqExpEn(e.target.value)}
                  placeholder="Explanation (English)..."
                  className="w-full min-h-[38px] px-3 py-1.5 border border-slate-300 rounded-lg text-xs"
                />
                <input
                  type="text"
                  value={eqExpHi}
                  onChange={(e) => setEqExpHi(e.target.value)}
                  placeholder="व्याख्या (हिंदी)..."
                  className="w-full min-h-[38px] px-3 py-1.5 border border-amber-300 rounded-lg text-xs"
                />
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-3">
                <DriveImageUploader
                  label="Question Diagram (Gmail Drive Exam/Subject Folder)"
                  value={eqImageUrl}
                  onChange={setEqImageUrl}
                  examName={activeFile.exam_name || activeFile.folder_name || undefined}
                  subjectName={subjects.find((s) => s.id === eqSubjectId)?.name || 'General Studies'}
                />
                <button
                  type="button"
                  onClick={() => setEqShowOptionImgs((v) => !v)}
                  className="text-xs font-bold text-indigo-700 hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>{eqShowOptionImgs ? 'Hide Option & Solution Diagrams' : 'Option A–D & Solution Diagrams'}</span>
                </button>
                {eqShowOptionImgs && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <DriveImageUploader
                      label="Option A Diagram"
                      value={eqOptAImg}
                      onChange={setEqOptAImg}
                      compact
                      examName={activeFile.exam_name || activeFile.folder_name || undefined}
                      subjectName={subjects.find((s) => s.id === eqSubjectId)?.name || 'General Studies'}
                    />
                    <DriveImageUploader
                      label="Option B Diagram"
                      value={eqOptBImg}
                      onChange={setEqOptBImg}
                      compact
                      examName={activeFile.exam_name || activeFile.folder_name || undefined}
                      subjectName={subjects.find((s) => s.id === eqSubjectId)?.name || 'General Studies'}
                    />
                    <DriveImageUploader
                      label="Option C Diagram"
                      value={eqOptCImg}
                      onChange={setEqOptCImg}
                      compact
                      examName={activeFile.exam_name || activeFile.folder_name || undefined}
                      subjectName={subjects.find((s) => s.id === eqSubjectId)?.name || 'General Studies'}
                    />
                    <DriveImageUploader
                      label="Option D Diagram"
                      value={eqOptDImg}
                      onChange={setEqOptDImg}
                      compact
                      examName={activeFile.exam_name || activeFile.folder_name || undefined}
                      subjectName={subjects.find((s) => s.id === eqSubjectId)?.name || 'General Studies'}
                    />
                    <div className="sm:col-span-2">
                      <DriveImageUploader
                        label="Solution Diagram"
                        value={eqSolImg}
                        onChange={setEqSolImg}
                        compact
                        examName={activeFile.exam_name || activeFile.folder_name || undefined}
                        subjectName={subjects.find((s) => s.id === eqSubjectId)?.name || 'General Studies'}
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingQuestion(null)}
                  className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEditedQuestion}
                  className="min-h-[42px] px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {savingEditedQuestion ? 'Saving...' : 'Save Question Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: DELETE PAPER CONFIRMATION ==================== */}
      {fileToDelete && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl p-5 space-y-4">
            <h3 className="font-extrabold text-sm text-slate-900">Delete Paper "{fileToDelete.name}"?</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              This removes the paper from PYQ Explorer and hides any linked student test.
            </p>
            <label className="flex items-start gap-2.5 text-xs text-slate-700 bg-slate-50 p-3 rounded-xl border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={deleteOrphanQuestions}
                onChange={(e) => setDeleteOrphanQuestions(e.target.checked)}
                className="w-4 h-4 mt-0.5 rounded text-rose-600 shrink-0"
              />
              <span>Also delete questions not used in any other paper or exam</span>
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFileToDelete(null)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteFile}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
              >
                Delete Paper
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: PUBLISH / SCHEDULE PAPER & TOTAL MARKS ==================== */}
      {scheduleModalFile && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex items-center justify-between">
              <div className="min-w-0 pr-2">
                <h3 className="font-extrabold text-sm text-slate-900 truncate">
                  Publish / Schedule Paper
                </h3>
                <p className="text-[11px] text-slate-500 truncate mt-0.5">{scheduleModalFile.name}</p>
              </div>
              <button
                type="button"
                onClick={() => setScheduleModalFile(null)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitScheduleModal} className="p-4 sm:p-5 space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1.5">Total Marks Override</label>
                <input
                  type="number"
                  step="0.5"
                  min={1}
                  value={scheduleModalTotalMarks}
                  onChange={(e) => setScheduleModalTotalMarks(e.target.value)}
                  placeholder={`Auto (${(scheduleModalFile.question_count || 0) * Number(scheduleModalFile.positive_marks || 2)} Marks)`}
                  className="w-full min-h-[42px] px-3 py-2 border border-slate-300 rounded-xl text-xs font-bold bg-white"
                />
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-bold text-slate-800">Release Mode</label>
                <div className="grid grid-cols-1 gap-2">
                  {[
                    {
                      id: 'draft' as const,
                      title: 'Draft (Hidden from Students)',
                      desc: 'Save questions privately; edit anytime before publishing.',
                    },
                    {
                      id: 'scheduled' as const,
                      title: 'Schedule Upload Date & Time',
                      desc: 'Shows in Student Upcoming tab and goes Live automatically on chosen date & time.',
                    },
                    {
                      id: 'live' as const,
                      title: 'Publish Live Immediately',
                      desc: 'Available on Student Portal right away.',
                    },
                  ].map((opt) => (
                    <label
                      key={opt.id}
                      className={`p-3 rounded-xl border-2 flex items-start gap-2.5 cursor-pointer transition ${
                        scheduleModalStatus === opt.id
                          ? 'border-blue-600 bg-blue-50/50'
                          : 'border-slate-200 hover:border-slate-300 bg-white'
                      }`}
                    >
                      <input
                        type="radio"
                        name="scheduleModalStatus"
                        checked={scheduleModalStatus === opt.id}
                        onChange={() => setScheduleModalStatus(opt.id)}
                        className="mt-0.5 text-blue-600 cursor-pointer"
                      />
                      <div>
                        <div className="text-xs font-bold text-slate-900">{opt.title}</div>
                        <div className="text-[11px] text-slate-500">{opt.desc}</div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              {scheduleModalStatus === 'scheduled' && (
                <div className="space-y-2.5 p-3 rounded-xl bg-amber-50/80 border border-amber-200">
                  <div>
                    <label className="block text-xs font-bold text-amber-900 mb-1">
                      Publish Date &amp; Time *
                    </label>
                    <input
                      type="datetime-local"
                      required
                      value={scheduleModalStart}
                      onChange={(e) => setScheduleModalStart(e.target.value)}
                      className="w-full min-h-[42px] px-3 py-1.5 border border-amber-300 rounded-xl text-xs font-semibold bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      End Date &amp; Time (Optional)
                    </label>
                    <input
                      type="datetime-local"
                      value={scheduleModalEnd}
                      onChange={(e) => setScheduleModalEnd(e.target.value)}
                      className="w-full min-h-[42px] px-3 py-1.5 border border-slate-300 rounded-xl text-xs bg-white"
                    />
                  </div>
                </div>
              )}

              {scheduleModalStatus === 'live' && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    End Date &amp; Time (Optional)
                  </label>
                  <input
                    type="datetime-local"
                    value={scheduleModalEnd}
                    onChange={(e) => setScheduleModalEnd(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-1.5 border border-slate-300 rounded-xl text-xs bg-white"
                  />
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setScheduleModalFile(null)}
                  className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={togglingFileId === scheduleModalFile.id}
                  className="min-h-[42px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {togglingFileId === scheduleModalFile.id ? 'Saving...' : 'Save Release Settings'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
