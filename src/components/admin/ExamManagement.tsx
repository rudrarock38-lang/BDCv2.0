import React, { useState, useEffect, useRef } from 'react';
import { api } from '../../api/client';
import { Exam, Subject, Question } from '../../types';
import { ConfirmModal } from '../common/ConfirmModal';
import { DriveImageUploader } from '../common/DriveImageUploader';
import { ManualExamBuilder } from './ManualExamBuilder';
import { useAuth } from '../../context/AuthContext';
import {
  syncQuestionsAndExamToFirestore,
  syncSingleQuestionToFirestore,
  syncExamToFirestore,
  deleteExamFromFirestore,
  syncVaultFolderToFirestore,
  syncVaultFileToFirestore,
  syncSettingsToFirestore,
  hydrateLocalDbFromFirestore,
  syncAllLocalDataToFirestore,
} from '../../lib/firestoreSync';
import { parseSpreadsheetFile, fileToCleanBase64 } from '../../lib/spreadsheetParser';
import { resolveDiagramUrlsForBulkRows, hasEmbeddedDiagramsInRows } from '../../lib/googleDrive';
import { hasGoogleDriveToken } from '../../lib/googleAuth';
import * as XLSX from 'xlsx';
import {
  BookOpen,
  Plus,
  Edit2,
  Trash2,
  Clock,
  Award,
  AlertTriangle,
  CheckCircle2,
  X,
  ListPlus,
  Search,
  Play,
  Upload,
  Download,
  FileSpreadsheet,
  Layers,
  HelpCircle,
  Check,
  ChevronRight,
  ChevronLeft,
  Sparkles,
  PlusCircle,
  AlertCircle,
  RotateCcw,
  Tag,
  Lock,
  Eye,
  EyeOff,
  Unlock,
  CalendarClock,
  Globe,
  Languages,
  Image as ImageIcon,
  ChevronDown,
  ChevronUp,
  Ticket,
  ArrowUp,
  ArrowDown,
  ArrowRight,
  Calculator as CalculatorIcon
} from 'lucide-react';

interface ExamManagementProps {
  onMonitorExam?: (examId: string) => void;
  onBulkUploadExam?: (examId: string) => void;
}

type WizardStep = 'settings' | 'questions' | 'review';
type QuestionSourceTab = 'bank' | 'upload' | 'create';

export const ExamManagement: React.FC<ExamManagementProps> = ({
  onMonitorExam,
  onBulkUploadExam
}) => {
  const { loginWithGoogle } = useAuth();
  const [exams, setExams] = useState<Exam[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [bankQuestions, setBankQuestions] = useState<Question[]>([]);
  const [loading, setLoading] = useState(true);
  const [togglingPublishExamId, setTogglingPublishExamId] = useState<string | null>(null);
  const [togglingAdmitCardExamId, setTogglingAdmitCardExamId] = useState<string | null>(null);
  const [togglingReattemptExamId, setTogglingReattemptExamId] = useState<string | null>(null);
  const [togglingCalculatorExamId, setTogglingCalculatorExamId] = useState<string | null>(null);
  const [globalCalculatorEnabled, setGlobalCalculatorEnabled] = useState<boolean>(true);
  const [togglingGlobalCalc, setTogglingGlobalCalc] = useState<boolean>(false);

  // Page-level feedback banner (replaces browser alert)
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [pendingCloudExamSync, setPendingCloudExamSync] = useState<{
    exam: any;
    questions: Question[];
    questionIds: string[];
  } | null>(null);
  const [syncingCloudAuth, setSyncingCloudAuth] = useState(false);

  // Advanced Manual Exam Creation System (Continuous Question Builder)
  const [showManualBuilder, setShowManualBuilder] = useState(false);
  const [manualBuilderExam, setManualBuilderExam] = useState<Exam | null>(null);

  const openManualBuilder = (examToEdit?: Exam) => {
    setManualBuilderExam(examToEdit || null);
    setShowManualBuilder(true);
  };

  // Main Modal: Create / Edit Exam
  const [showModal, setShowModal] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editingExamId, setEditingExamId] = useState<string | null>(null);
  const [currentStep, setCurrentStep] = useState<WizardStep>('settings');
  const [modalError, setModalError] = useState<string | null>(null);

  // Step 1: Exam Settings Form States
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [duration, setDuration] = useState('30');
  const [totalQuestions, setTotalQuestions] = useState('10');
  const [totalMarks, setTotalMarks] = useState('10');
  const [negativeMarks, setNegativeMarks] = useState('0.25');
  const [startDatetime, setStartDatetime] = useState('');
  const [endDatetime, setEndDatetime] = useState('');
  const [status, setStatus] = useState<'draft' | 'scheduled' | 'live' | 'completed'>('live');
  const [instructions, setInstructions] = useState('Standard computer based examination rules apply.');
  const [showResultImmediately, setShowResultImmediately] = useState(true);
  const [allowReattempt, setAllowReattempt] = useState(true);
  const [maxAttempts, setMaxAttempts] = useState('0');
  const [calculatorEnabled, setCalculatorEnabled] = useState(true);

  // Step 2: Selected Questions for this exam
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<string[]>([]);
  const [questionSourceTab, setQuestionSourceTab] = useState<QuestionSourceTab>('bank');

  // Source Tab 1: Bank Search & Filter
  const [bankSearch, setBankSearch] = useState('');
  const [bankSubjectFilter, setBankSubjectFilter] = useState('all');
  const [bankDifficultyFilter, setBankDifficultyFilter] = useState('all');
  const [batchSelectCount, setBatchSelectCount] = useState<number>(25);
  const [reviewSubjectFilter, setReviewSubjectFilter] = useState<string>('all');

  // Source Tab 2: Upload CSV / Excel inside exam
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadValidating, setUploadValidating] = useState(false);
  const [uploadImporting, setUploadImporting] = useState(false);
  const [uploadPreview, setUploadPreview] = useState<any[] | null>(null);
  const [uploadSummary, setUploadSummary] = useState<{
    totalRows: number;
    validCount: number;
    existingMatchCount: number;
    mode: 'spreadsheet' | 'pdf';
    pdfQuestions?: any[];
  } | null>(null);
  const [uploadErrors, setUploadErrors] = useState<{ row: number; reason: string }[]>([]);
  const [uploadSuccessMsg, setUploadSuccessMsg] = useState<string | null>(null);
  const [driveSyncProgress, setDriveSyncProgress] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Source Tab 3: Quick Add Single Question inside exam
  const [quickLanguageMode, setQuickLanguageMode] = useState<'bilingual' | 'en' | 'hi'>('bilingual');
  const [quickQEn, setQuickQEn] = useState('');
  const [quickQHi, setQuickQHi] = useState('');
  const [quickOptAEn, setQuickOptAEn] = useState('');
  const [quickOptAHi, setQuickOptAHi] = useState('');
  const [quickOptBEn, setQuickOptBEn] = useState('');
  const [quickOptBHi, setQuickOptBHi] = useState('');
  const [quickOptCEn, setQuickOptCEn] = useState('');
  const [quickOptCHi, setQuickOptCHi] = useState('');
  const [quickOptDEn, setQuickOptDEn] = useState('');
  const [quickOptDHi, setQuickOptDHi] = useState('');
  const [quickCorrect, setQuickCorrect] = useState<'A' | 'B' | 'C' | 'D'>('A');
  const [quickSubjectId, setQuickSubjectId] = useState('');
  const [quickDifficulty, setQuickDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [quickMarks, setQuickMarks] = useState('1.0');
  const [quickNegMarks, setQuickNegMarks] = useState('0.25');
  const [quickExplanationEn, setQuickExplanationEn] = useState('');
  const [quickExplanationHi, setQuickExplanationHi] = useState('');
  const [quickImageUrl, setQuickImageUrl] = useState('');
  const [quickOptAImageUrl, setQuickOptAImageUrl] = useState('');
  const [quickOptBImageUrl, setQuickOptBImageUrl] = useState('');
  const [quickOptCImageUrl, setQuickOptCImageUrl] = useState('');
  const [quickOptDImageUrl, setQuickOptDImageUrl] = useState('');
  const [showQuickOptionImages, setShowQuickOptionImages] = useState(false);
  const [quickInlineOptImgLetter, setQuickInlineOptImgLetter] = useState<'A' | 'B' | 'C' | 'D' | null>(null);
  const [uploadPreviewOpenIdx, setUploadPreviewOpenIdx] = useState<number | null>(null);
  const [showUploadPreviewList, setShowUploadPreviewList] = useState(false);
  const [creatingQuickQ, setCreatingQuickQ] = useState(false);
  const [quickQSuccess, setQuickQSuccess] = useState<string | null>(null);

  // Inline Quick Add Subject Modal
  const [showNewSubjectModal, setShowNewSubjectModal] = useState(false);
  const [newSubName, setNewSubName] = useState('');
  const [newSubCode, setNewSubCode] = useState('');
  const [newSubDesc, setNewSubDesc] = useState('');
  const [creatingSub, setCreatingSub] = useState(false);
  const [newSubjectError, setNewSubjectError] = useState<string | null>(null);

  // Saving state
  const [isSaving, setIsSaving] = useState(false);

  // Per-exam Access Control (Hide/Show, Lock/Unlock, Schedule)
  const [togglingAccessExamId, setTogglingAccessExamId] = useState<string | null>(null);
  const [scheduleModalExam, setScheduleModalExam] = useState<Exam | null>(null);
  const [scheduleDate, setScheduleDate] = useState('');
  const [scheduleHour12, setScheduleHour12] = useState('09');
  const [scheduleMinute, setScheduleMinute] = useState('00');
  const [schedulePeriod, setSchedulePeriod] = useState<'AM' | 'PM'>('AM');
  const [savingSchedule, setSavingSchedule] = useState(false);

  const computeTotalMarks = (ids: string[], questions: Question[] = bankQuestions) => {
    const qMap = new Map(questions.map((q) => [q.id, q]));
    return ids.reduce((sum, id) => sum + (Number(qMap.get(id)?.marks) || 1), 0);
  };

  useEffect(() => {
    let active = true;
    const init = async () => {
      await hydrateLocalDbFromFirestore().catch(() => null);
      if (active) await loadInitialData();
    };
    void init();

    const onCloudHydrated = () => {
      if (active) void loadInitialData();
    };
    window.addEventListener('pariksha:cloud-hydrated', onCloudHydrated);
    return () => {
      active = false;
      window.removeEventListener('pariksha:cloud-hydrated', onCloudHydrated);
    };
  }, []);

  const loadInitialData = async () => {
    setLoading(true);
    try {
      const [allExams, allSubjects, allQuestions, settingsData] = await Promise.all([
        api.getExams({ role: 'admin' }),
        api.getSubjects(),
        api.getQuestions(),
        api.getSettings().catch(() => ({}))
      ]);
      setExams(allExams);
      setSubjects(allSubjects);
      setBankQuestions(allQuestions);
      if (settingsData && settingsData.student_calculator_enabled !== undefined) {
        setGlobalCalculatorEnabled(settingsData.student_calculator_enabled !== 'false');
      } else if (Array.isArray(allExams) && allExams.length > 0 && allExams[0].global_calculator_enabled !== undefined) {
        setGlobalCalculatorEnabled(Boolean(allExams[0].global_calculator_enabled));
      }
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err.message || 'Error loading examinations & subjects.' });
    } finally {
      setLoading(false);
    }
  };

  const handleToggleExamPublish = async (exam: Exam) => {
    setTogglingPublishExamId(exam.id);
    const target = exam.results_published === 0 ? true : false;
    try {
      await api.publishExamResults(exam.id, target);
      const updatedExam = { ...exam, results_published: target ? 1 : 0 };
      setExams((prev) =>
        prev.map((e) => (e.id === exam.id ? updatedExam : e))
      );
      void syncExamToFirestore(updatedExam);
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err.message || 'Failed to update result publication status' });
    } finally {
      setTogglingPublishExamId(null);
    }
  };

  const handleToggleExamAdmitCard = async (exam: Exam) => {
    setTogglingAdmitCardExamId(exam.id);
    const target = exam.admit_card_enabled === 0 ? true : false;
    try {
      await api.updateExamAdmitCard(exam.id, target);
      const updatedExam = { ...exam, admit_card_enabled: target ? 1 : 0 };
      setExams((prev) =>
        prev.map((e) => (e.id === exam.id ? updatedExam : e))
      );
      void syncExamToFirestore(updatedExam);
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err.message || 'Failed to update exam admit card status' });
    } finally {
      setTogglingAdmitCardExamId(null);
    }
  };

  const handleToggleExamReattempt = async (exam: Exam) => {
    setTogglingReattemptExamId(exam.id);
    const currentAllowed = exam.allow_reattempt !== 0 && exam.allow_reattempt !== false;
    const target = !currentAllowed;
    try {
      await api.updateExamReattempt(exam.id, target, exam.max_attempts || 0);
      const updatedExam = { ...exam, allow_reattempt: target ? 1 : 0 };
      setExams((prev) =>
        prev.map((e) => (e.id === exam.id ? updatedExam : e))
      );
      void syncExamToFirestore(updatedExam);
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err.message || 'Failed to update re-attempt permissions' });
    } finally {
      setTogglingReattemptExamId(null);
    }
  };

  const handleToggleExamCalculator = async (exam: Exam) => {
    setTogglingCalculatorExamId(exam.id);
    const currentEnabled = exam.calculator_enabled !== 0 && exam.calculator_enabled !== false;
    const target = !currentEnabled;
    try {
      await api.updateExamCalculator(exam.id, target);
      const updatedExam = { ...exam, calculator_enabled: target ? 1 : 0 };
      setExams((prev) =>
        prev.map((e) => (e.id === exam.id ? updatedExam : e))
      );
      void syncExamToFirestore(updatedExam);
      setStatusMessage({
        type: 'success',
        text: `Calculator ${target ? 'enabled' : 'disabled'} for "${exam.name}".`,
      });
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err.message || 'Failed to update exam calculator setting' });
    } finally {
      setTogglingCalculatorExamId(null);
    }
  };

  const handleToggleExamVisibility = async (exam: Exam) => {
    setTogglingAccessExamId(exam.id);
    const currentlyVisible = exam.is_active !== 0 && exam.is_active !== false;
    const nextVisible = !currentlyVisible;
    try {
      const updated = await api.updateExamAccessControl(exam.id, { is_active: nextVisible ? 1 : 0 });
      const merged = { ...exam, ...updated, is_active: nextVisible ? 1 : 0 };
      setExams((prev) => prev.map((e) => (e.id === exam.id ? merged : e)));
      void syncExamToFirestore(merged);
      setStatusMessage({
        type: 'success',
        text: nextVisible
          ? `"${exam.name}" is now visible on Student Panel.`
          : `"${exam.name}" is now hidden from Student Panel.`,
      });
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err.message || 'Failed to update exam visibility' });
    } finally {
      setTogglingAccessExamId(null);
    }
  };

  const handleToggleExamLock = async (exam: Exam) => {
    setTogglingAccessExamId(exam.id);
    const currentlyLocked = exam.is_locked === 1 || exam.is_locked === true;
    const nextLocked = !currentlyLocked;
    try {
      const updated = await api.updateExamAccessControl(exam.id, { is_locked: nextLocked ? 1 : 0 });
      const merged = { ...exam, ...updated, is_locked: nextLocked ? 1 : 0 };
      setExams((prev) => prev.map((e) => (e.id === exam.id ? merged : e)));
      void syncExamToFirestore(merged);
      setStatusMessage({
        type: 'success',
        text: nextLocked
          ? `"${exam.name}" is now locked for students.`
          : `"${exam.name}" is now unlocked for students.`,
      });
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err.message || 'Failed to update exam lock state' });
    } finally {
      setTogglingAccessExamId(null);
    }
  };

  const applyDateToScheduleState = (d: Date) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    setScheduleDate(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
    const h24 = d.getHours();
    setSchedulePeriod(h24 >= 12 ? 'PM' : 'AM');
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    setScheduleHour12(pad(h12));
    setScheduleMinute(pad(d.getMinutes()));
  };

  const getScheduledDateObject = (): Date | null => {
    if (!scheduleDate) return null;
    const [yr, mo, dy] = scheduleDate.split('-').map(Number);
    if (!yr || !mo || !dy) return null;
    let h24 = Number(scheduleHour12) % 12;
    if (schedulePeriod === 'PM') h24 += 12;
    const min = Math.max(0, Math.min(59, Number(scheduleMinute) || 0));
    const d = new Date(yr, mo - 1, dy, h24, min, 0, 0);
    return Number.isNaN(d.getTime()) ? null : d;
  };

  const openScheduleModal = (exam: Exam) => {
    setScheduleModalExam(exam);
    if (exam.start_datetime) {
      const d = new Date(exam.start_datetime);
      if (!Number.isNaN(d.getTime())) {
        applyDateToScheduleState(d);
        return;
      }
    }
    const nextHour = new Date(Date.now() + 60 * 60 * 1000);
    nextHour.setMinutes(0, 0, 0);
    applyDateToScheduleState(nextHour);
  };

  const handleSaveExamSchedule = async (mode: 'scheduled' | 'live') => {
    if (!scheduleModalExam) return;
    setSavingSchedule(true);
    try {
      const targetDate = mode === 'scheduled' ? getScheduledDateObject() : null;
      const payload =
        mode === 'scheduled' && targetDate
          ? {
              status: 'scheduled' as const,
              is_active: 1,
              is_locked: 0,
              start_datetime: targetDate.toISOString(),
            }
          : {
              status: 'live' as const,
              is_active: 1,
              start_datetime: new Date().toISOString(),
            };
      const updated = await api.updateExamAccessControl(scheduleModalExam.id, payload);
      const merged = { ...scheduleModalExam, ...updated };
      setExams((prev) => prev.map((e) => (e.id === scheduleModalExam.id ? merged : e)));
      void syncExamToFirestore(merged);
      setStatusMessage({
        type: 'success',
        text:
          mode === 'scheduled'
            ? `"${scheduleModalExam.name}" scheduled to open on ${new Date(payload.start_datetime).toLocaleString('en-IN', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                hour12: true,
              })}.`
            : `"${scheduleModalExam.name}" is now live immediately.`,
      });
      setScheduleModalExam(null);
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err.message || 'Failed to update exam schedule' });
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleToggleGlobalCalculator = async () => {
    setTogglingGlobalCalc(true);
    const target = !globalCalculatorEnabled;
    try {
      await api.toggleCalculatorSetting(target);
      setGlobalCalculatorEnabled(target);
      void syncSettingsToFirestore({ student_calculator_enabled: target ? 'true' : 'false' });
      setStatusMessage({
        type: 'success',
        text: target
          ? 'Student Exam Calculator turned ON globally.'
          : 'Student Exam Calculator turned OFF for all student exams.',
      });
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err.message || 'Failed to update global calculator switch' });
    } finally {
      setTogglingGlobalCalc(false);
    }
  };

  const openCreateModal = () => {
    setIsEditing(false);
    setEditingExamId(null);
    setCurrentStep('settings');
    setQuestionSourceTab('bank');
    setModalError(null);

    setName('');
    setDescription('');
    setSubjectId('');
    setDuration('30');
    setTotalQuestions('10');
    setTotalMarks('10');
    setNegativeMarks('0.25');

    const now = new Date();
    setStartDatetime(new Date(now.getTime() - 60000).toISOString().slice(0, 16));
    setEndDatetime(new Date(now.getTime() + 14 * 24 * 3600000).toISOString().slice(0, 16));
    setStatus('live');
    setInstructions('Read each question carefully. Unanswered questions carry zero penalty.');
    setShowResultImmediately(true);
    setAllowReattempt(true);
    setMaxAttempts('0');
    setCalculatorEnabled(true);

    setSelectedQuestionIds([]);
    setBankSearch('');
    setBankSubjectFilter('all');
    setBankDifficultyFilter('all');
    resetUploadState();
    resetQuickQState();

    setShowModal(true);
  };

  const openEditModal = async (exam: Exam) => {
    setIsEditing(true);
    setEditingExamId(exam.id);
    setCurrentStep('settings');
    setQuestionSourceTab('bank');
    setModalError(null);

    setName(exam.name);
    setDescription(exam.description || '');
    setSubjectId(exam.subject_id || '');
    setDuration(String(exam.duration_minutes));
    setTotalQuestions(String(exam.total_questions));
    setTotalMarks(String(exam.total_marks));
    setNegativeMarks(String(exam.negative_marks));
    const safeLocalIso = (val?: string | null) => {
      if (!val) return '';
      const d = new Date(val);
      return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 16);
    };
    setStartDatetime(safeLocalIso(exam.start_datetime));
    setEndDatetime(safeLocalIso(exam.end_datetime));
    setStatus(exam.status);
    setInstructions(exam.instructions || 'Standard computer based examination rules apply.');
    setShowResultImmediately(exam.show_result_immediately === 1);
    setAllowReattempt(exam.allow_reattempt !== 0 && exam.allow_reattempt !== false);
    setMaxAttempts(String(exam.max_attempts || '0'));
    setCalculatorEnabled(exam.calculator_enabled !== 0 && exam.calculator_enabled !== false);

    resetUploadState();
    resetQuickQState();
    setShowModal(true);

    try {
      const details = await api.getExamById(exam.id);
      const assigned = details.questions ? details.questions.map((q: any) => q.id) : [];
      setSelectedQuestionIds(assigned);
    } catch (err: any) {
      setModalError(err.message || 'Error fetching assigned exam questions.');
    }
  };

  const resetUploadState = () => {
    setUploadFile(null);
    setUploadPreview(null);
    setUploadSummary(null);
    setUploadErrors([]);
    setUploadSuccessMsg(null);
    setDriveSyncProgress(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const resetQuickQState = () => {
    setQuickQEn('');
    setQuickQHi('');
    setQuickOptAEn('');
    setQuickOptAHi('');
    setQuickOptBEn('');
    setQuickOptBHi('');
    setQuickOptCEn('');
    setQuickOptCHi('');
    setQuickOptDEn('');
    setQuickOptDHi('');
    setQuickCorrect('A');
    setQuickSubjectId(subjectId || subjects[0]?.id || '');
    setQuickDifficulty('medium');
    setQuickMarks('1.0');
    setQuickNegMarks('0.25');
    setQuickExplanationEn('');
    setQuickExplanationHi('');
    setQuickQSuccess(null);
  };

  const syncExamCounts = (nextIds: string[], latestQuestions: Question[] = bankQuestions) => {
    if (nextIds.length > 0) {
      setTotalQuestions(String(nextIds.length));
      setTotalMarks(String(computeTotalMarks(nextIds, latestQuestions)));
    } else {
      setTotalQuestions('0');
      setTotalMarks('0');
    }
  };

  const handleToggleQuestion = (qId: string) => {
    const next = selectedQuestionIds.includes(qId)
      ? selectedQuestionIds.filter((id) => id !== qId)
      : [...selectedQuestionIds, qId];
    setSelectedQuestionIds(next);
    if (next.length > 0) {
      setTotalQuestions(String(next.length));
      setTotalMarks(String(computeTotalMarks(next)));
    }
  };

  const handleSelectAllFiltered = (qIds: string[]) => {
    const merged = Array.from(new Set([...selectedQuestionIds, ...qIds]));
    setSelectedQuestionIds(merged);
    if (merged.length > 0) {
      setTotalQuestions(String(merged.length));
      setTotalMarks(String(computeTotalMarks(merged)));
    }
  };

  const handleDeselectFiltered = (qIds: string[]) => {
    const filtered = selectedQuestionIds.filter((id) => !qIds.includes(id));
    setSelectedQuestionIds(filtered);
    if (filtered.length > 0) {
      setTotalQuestions(String(filtered.length));
      setTotalMarks(String(computeTotalMarks(filtered)));
    }
  };

  const handleSelectFirstNOfSubject = (subId: string, count: number) => {
    const subjectQs = bankQuestions.filter(
      (q) => (subId === 'all' ? true : (q.subject_id || 'general') === subId)
    );
    const targetIds = subjectQs.slice(0, count).map((q) => q.id);
    const merged = Array.from(new Set([...selectedQuestionIds, ...targetIds]));
    setSelectedQuestionIds(merged);
    syncExamCounts(merged);
  };

  const handleDeselectSubject = (subId: string) => {
    const subjectQIds = new Set(
      bankQuestions
        .filter((q) => (subId === 'all' ? true : (q.subject_id || 'general') === subId))
        .map((q) => q.id)
    );
    const remaining = selectedQuestionIds.filter((id) => !subjectQIds.has(id));
    setSelectedQuestionIds(remaining);
    syncExamCounts(remaining);
  };

  const moveQuestionUp = (idx: number) => {
    if (idx <= 0) return;
    setSelectedQuestionIds((prev) => {
      const next = [...prev];
      const temp = next[idx - 1];
      next[idx - 1] = next[idx];
      next[idx] = temp;
      return next;
    });
  };

  const moveQuestionDown = (idx: number) => {
    setSelectedQuestionIds((prev) => {
      if (idx >= prev.length - 1) return prev;
      const next = [...prev];
      const temp = next[idx + 1];
      next[idx + 1] = next[idx];
      next[idx] = temp;
      return next;
    });
  };

  const moveQuestionToTop = (idx: number) => {
    if (idx <= 0) return;
    setSelectedQuestionIds((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.unshift(item);
      return next;
    });
  };

  const moveQuestionToBottom = (idx: number) => {
    setSelectedQuestionIds((prev) => {
      if (idx >= prev.length - 1) return prev;
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.push(item);
      return next;
    });
  };

  const handleAutoGroupBySubject = () => {
    const qMap = new Map<string, Question>();
    bankQuestions.forEach((q) => qMap.set(q.id, q));

    const subjectGroups = new Map<string, string[]>();
    selectedQuestionIds.forEach((id) => {
      const q = qMap.get(id);
      const subId = q?.subject_id || 'general';
      if (!subjectGroups.has(subId)) subjectGroups.set(subId, []);
      subjectGroups.get(subId)!.push(id);
    });

    const reordered: string[] = [];
    subjectGroups.forEach((ids) => reordered.push(...ids));
    setSelectedQuestionIds(reordered);
  };

  const handleMoveSubjectSection = (subId: string, direction: 'up' | 'down') => {
    const qMap = new Map<string, Question>();
    bankQuestions.forEach((q) => qMap.set(q.id, q));

    const subjectOrder: string[] = [];
    selectedQuestionIds.forEach((id) => {
      const q = qMap.get(id);
      const key = q?.subject_id || 'general';
      if (!subjectOrder.includes(key)) subjectOrder.push(key);
    });

    const currIdx = subjectOrder.indexOf(subId);
    if (currIdx < 0) return;
    const targetIdx = direction === 'up' ? currIdx - 1 : currIdx + 1;
    if (targetIdx < 0 || targetIdx >= subjectOrder.length) return;

    const newOrder = [...subjectOrder];
    const temp = newOrder[currIdx];
    newOrder[currIdx] = newOrder[targetIdx];
    newOrder[targetIdx] = temp;

    const subjectGroups = new Map<string, string[]>();
    selectedQuestionIds.forEach((id) => {
      const q = qMap.get(id);
      const key = q?.subject_id || 'general';
      if (!subjectGroups.has(key)) subjectGroups.set(key, []);
      subjectGroups.get(key)!.push(id);
    });

    const reordered: string[] = [];
    newOrder.forEach((key) => {
      const ids = subjectGroups.get(key) || [];
      reordered.push(...ids);
    });
    setSelectedQuestionIds(reordered);
  };

  const filteredBankQuestions = bankQuestions.filter((q) => {
    const matchesSearch =
      !bankSearch.trim() ||
      (q.question_en || '').toLowerCase().includes(bankSearch.toLowerCase()) ||
      (q.question_id_code || '').toLowerCase().includes(bankSearch.toLowerCase());

    const matchesSub = bankSubjectFilter === 'all' || q.subject_id === bankSubjectFilter;
    const matchesDiff = bankDifficultyFilter === 'all' || q.difficulty === bankDifficultyFilter;

    return matchesSearch && matchesSub && matchesDiff;
  });

  const handleCreateNewSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSubName.trim()) {
      setNewSubjectError('Please enter a subject name.');
      return;
    }
    setCreatingSub(true);
    setNewSubjectError(null);
    try {
      const created = await api.createSubject({
        name: newSubName.trim(),
        code: newSubCode.trim().toUpperCase() || undefined,
        description: newSubDesc.trim() || undefined
      });
      const updatedSubs = await api.getSubjects();
      setSubjects(updatedSubs);
      setSubjectId(created.id);
      setQuickSubjectId(created.id);
      setShowNewSubjectModal(false);
      setNewSubName('');
      setNewSubCode('');
      setNewSubDesc('');
    } catch (err: any) {
      setNewSubjectError(err.message || 'Failed to create subject');
    } finally {
      setCreatingSub(false);
    }
  };

  const processExamUploadFile = async (file: File) => {
    setUploadFile(file);
    setUploadPreview(null);
    setUploadSummary(null);
    setUploadErrors([]);
    setUploadSuccessMsg(null);
    setModalError(null);
    setUploadValidating(true);

    try {
      const lowerName = file.name.toLowerCase();
      const isPdf = file.type === 'application/pdf' || lowerName.endsWith('.pdf');

      if (isPdf) {
        if (file.size > 25 * 1024 * 1024) {
          setUploadErrors([{ row: 0, reason: 'PDF size exceeds 25 MB limit. Please compress or split the PDF.' }]);
          return;
        }
        const pdfBase64 = await fileToCleanBase64(file);
        const res = await api.uploadPdfQuestions({
          pdf_base64: pdfBase64,
          exam_hint: name || 'Exam Paper',
          language_mode: 'bilingual',
        });
        const extracted = Array.isArray(res.questions) ? res.questions : [];
        if (extracted.length === 0) {
          setUploadErrors([{ row: 0, reason: 'No questions could be extracted from this PDF. Ensure text/scans are legible.' }]);
          return;
        }
        setUploadPreview(extracted);
        setUploadSummary({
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
        setUploadErrors([{ row: 0, reason: 'The uploaded file contains no data rows.' }]);
        return;
      }

      const res = await api.bulkUploadQuestions(rows, false, {
        exam_id: editingExamId || undefined,
        subject_id: subjectId || undefined,
        attach_existing: true,
      });

      const validCount = Number(res.validCount || 0);
      const existingMatchCount = Number(res.existingMatchCount || 0);
      if (validCount + existingMatchCount > 0) {
        setUploadPreview(rows);
      }
      setUploadSummary({
        totalRows: res.totalRows ?? rows.length,
        validCount,
        existingMatchCount,
        mode: 'spreadsheet',
      });
      setUploadErrors(res.errors || []);
    } catch (err: any) {
      setUploadErrors([{ row: 0, reason: err.message || 'Failed to parse uploaded file.' }]);
    } finally {
      setUploadValidating(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleFileUploadChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processExamUploadFile(file);
  };

  const handleCommitUploadToExam = async () => {
    if (!uploadPreview || uploadPreview.length === 0) return;
    setUploadImporting(true);
    setModalError(null);
    try {
      let attachIds: string[] = [];
      let syncedExam: any = null;
      let syncedQuestions: any[] = [];
      let successText = '';

      let vaultFolder: any = null;
      let vaultFile: any = null;

      if (uploadSummary?.mode === 'pdf' && uploadSummary.pdfQuestions?.length) {
        const saveRes = await api.savePyqQuestions({
          questions: uploadSummary.pdfQuestions,
          exam_category: name || undefined,
          source_type: 'official_pyq',
          original_filename: uploadFile?.name || undefined,
        });
        attachIds = Array.isArray(saveRes.question_ids) ? saveRes.question_ids : [];
        syncedQuestions = Array.isArray(saveRes.questions) ? saveRes.questions : [];
        vaultFolder = saveRes.vault_folder || null;
        vaultFile = saveRes.vault_file || null;
        successText = `Success! ${attachIds.length} PDF questions extracted, saved, and attached to this exam.`;
      } else {
        let rowsToUpload = uploadPreview;
        if (hasGoogleDriveToken() || hasEmbeddedDiagramsInRows(uploadPreview)) {
          setDriveSyncProgress('Uploading question diagrams to Google Drive...');
          const defaultSubName = subjects.find((s) => s.id === subjectId)?.name;
          const driveRes = await resolveDiagramUrlsForBulkRows(uploadPreview, {
            examName: name.trim() || undefined,
            resolveSubjectName: (row) => row.subject_name || row.subject || defaultSubName,
            autoConnect: true,
            onProgress: (done, total) => {
              setDriveSyncProgress(`Uploading diagrams to Google Drive (${done}/${total})...`);
            },
          });
          rowsToUpload = driveRes.rows;
          setDriveSyncProgress(null);
        }
        const res = await api.bulkUploadQuestions(rowsToUpload, true, {
          exam_id: editingExamId || undefined,
          subject_id: subjectId || undefined,
          source_exam: name.trim() || undefined,
          original_filename: uploadFile?.name || undefined,
          attach_existing: true,
        });
        attachIds = Array.from(
          new Set([
            ...(Array.isArray(res.imported_question_ids) ? res.imported_question_ids : []),
            ...(Array.isArray(res.matched_existing_ids) ? res.matched_existing_ids : []),
          ])
        );
        syncedExam = res.exam || null;
        syncedQuestions = Array.isArray(res.questions) ? res.questions : [];
        vaultFolder = res.vault_folder || null;
        vaultFile = res.vault_file || null;
        successText = `Success! ${attachIds.length || res.importedCount || 0} questions attached to this exam (${res.validCount || 0} new, ${res.existingMatchCount || 0} linked from bank).`;
      }

      const fbSync = await syncQuestionsAndExamToFirestore({
        exam: syncedExam,
        questions: syncedQuestions,
        questionIds: syncedExam?.question_ids || Array.from(new Set([...selectedQuestionIds, ...attachIds])),
      });
      if (vaultFolder) await syncVaultFolderToFirestore(vaultFolder);
      if (vaultFile) await syncVaultFileToFirestore(vaultFile);
      if (fbSync.skippedAuth && syncedExam) {
        setPendingCloudExamSync({
          exam: syncedExam,
          questions: syncedQuestions,
          questionIds: syncedExam?.question_ids || Array.from(new Set([...selectedQuestionIds, ...attachIds])),
        });
      }

      const updatedQuestions = await api.getQuestions();
      setBankQuestions(updatedQuestions);

      if (attachIds.length > 0) {
        const merged = Array.from(new Set([...selectedQuestionIds, ...attachIds]));
        setSelectedQuestionIds(merged);
        syncExamCounts(merged, updatedQuestions);
      }

      setUploadSuccessMsg(successText);
      setUploadFile(null);
      setUploadPreview(null);
      setUploadSummary(null);
      setUploadErrors([]);
      setDriveSyncProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    } catch (err: any) {
      setModalError(err.message || 'Failed to upload questions');
    } finally {
      setDriveSyncProgress(null);
      setUploadImporting(false);
    }
  };

  const handleQuickAddQuestion = async (e: React.FormEvent, nextAction: 'next' | 'review' = 'next') => {
    e.preventDefault();
    setModalError(null);

    const hasEnQ = !!quickQEn.trim();
    const hasHiQ = !!quickQHi.trim();
    const hasImgQ = !!quickImageUrl.trim();

    if (!hasEnQ && !hasHiQ && !hasImgQ) {
      setModalError('Please fill question statement (English/Hindi) or upload a question diagram.');
      return;
    }

    const hasOptA = Boolean(quickOptAEn.trim() || quickOptAHi.trim() || quickOptAImageUrl.trim());
    const hasOptB = Boolean(quickOptBEn.trim() || quickOptBHi.trim() || quickOptBImageUrl.trim());
    const hasOptC = Boolean(quickOptCEn.trim() || quickOptCHi.trim() || quickOptCImageUrl.trim());
    const hasOptD = Boolean(quickOptDEn.trim() || quickOptDHi.trim() || quickOptDImageUrl.trim());

    if (!hasOptA || !hasOptB || !hasOptC || !hasOptD) {
      setModalError('Please enter text OR upload an image/diagram for all 4 options (A, B, C, D).');
      return;
    }

    const targetSubId = quickSubjectId || subjectId || subjects[0]?.id;
    if (!targetSubId) {
      setModalError('Please select or create a subject first.');
      return;
    }

    setCreatingQuickQ(true);
    setQuickQSuccess(null);
    try {
      const qEn = quickQEn.trim() || quickQHi.trim();
      const qHi = quickQHi.trim() || undefined;

      const optAEn = quickOptAEn.trim() || quickOptAHi.trim();
      const optAHi = quickOptAHi.trim() || undefined;

      const optBEn = quickOptBEn.trim() || quickOptBHi.trim();
      const optBHi = quickOptBHi.trim() || undefined;

      const optCEn = quickOptCEn.trim() || quickOptCHi.trim();
      const optCHi = quickOptCHi.trim() || undefined;

      const optDEn = quickOptDEn.trim() || quickOptDHi.trim();
      const optDHi = quickOptDHi.trim() || undefined;

      let explanationCombined = quickExplanationEn.trim();
      if (quickExplanationHi.trim()) {
        explanationCombined = explanationCombined
          ? `${explanationCombined}\n[Hindi]: ${quickExplanationHi.trim()}`
          : quickExplanationHi.trim();
      }

      const created = await api.createQuestion({
        question_en: qEn,
        question_hi: qHi,
        option_a_en: optAEn,
        option_a_hi: optAHi,
        option_b_en: optBEn,
        option_b_hi: optBHi,
        option_c_en: optCEn,
        option_c_hi: optCHi,
        option_d_en: optDEn,
        option_d_hi: optDHi,
        correct_answer: quickCorrect,
        subject_id: targetSubId,
        difficulty: quickDifficulty,
        marks: parseFloat(quickMarks) || 1.0,
        negative_marks: parseFloat(quickNegMarks) || 0.25,
        explanation: explanationCombined || undefined,
        image_url: quickImageUrl.trim() || undefined,
        option_a_image_url: quickOptAImageUrl.trim() || undefined,
        option_b_image_url: quickOptBImageUrl.trim() || undefined,
        option_c_image_url: quickOptCImageUrl.trim() || undefined,
        option_d_image_url: quickOptDImageUrl.trim() || undefined
      });

      const fbSync = await syncSingleQuestionToFirestore(created);

      const updatedQuestions = await api.getQuestions();
      setBankQuestions(updatedQuestions);

      const nextIds = [...selectedQuestionIds, created.id];
      const newQuestionTotal = nextIds.length;
      setSelectedQuestionIds(nextIds);
      syncExamCounts(nextIds, updatedQuestions);

      const langLabel = qHi && optAHi && qEn && optAEn ? 'Bilingual (Hindi + English)' : qHi ? 'Hindi' : 'English';

      setQuickQSuccess(
        `Question (${created.question_id_code}) created${fbSync.synced ? ' & synced to Firebase Firestore' : ''} in ${langLabel} (Total: ${newQuestionTotal} Qs). Form ready for Question #${newQuestionTotal + 1}.`
      );

      setQuickQEn('');
      setQuickQHi('');
      setQuickOptAEn('');
      setQuickOptAHi('');
      setQuickOptBEn('');
      setQuickOptBHi('');
      setQuickOptCEn('');
      setQuickOptCHi('');
      setQuickOptDEn('');
      setQuickOptDHi('');
      setQuickExplanationEn('');
      setQuickExplanationHi('');
      setQuickImageUrl('');
      setQuickOptAImageUrl('');
      setQuickOptBImageUrl('');
      setQuickOptCImageUrl('');
      setQuickOptDImageUrl('');

      if (nextAction === 'review') {
        setCurrentStep('review');
      }
    } catch (err: any) {
      setModalError(err.message || 'Failed to create question');
    } finally {
      setCreatingQuickQ(false);
    }
  };

  const downloadSampleTemplate = () => {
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
      'option_d_image_url'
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
      '1.0',
      '0.25',
      'Mars appears red due to iron oxide on its surface.',
      '',
      '',
      '',
      '',
      ''
    ];

    const csvContent = [headers.join(','), sampleRow.map((v) => `"${v}"`).join(',')].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', 'cbt_exam_bilingual_questions_template.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleFinalSaveExam = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    if (!name.trim()) {
      setModalError('Please enter an exam title.');
      setCurrentStep('settings');
      return;
    }

    const computedMarks =
      selectedQuestionIds.length > 0 ? computeTotalMarks(selectedQuestionIds) : parseFloat(totalMarks) || 10;

    const payload = {
      name: name.trim(),
      description: description.trim(),
      subject_id: subjectId || null,
      duration_minutes: parseInt(duration) || 30,
      total_questions: selectedQuestionIds.length > 0 ? selectedQuestionIds.length : parseInt(totalQuestions) || 10,
      total_marks: parseFloat(totalMarks) || computedMarks,
      negative_marks: parseFloat(negativeMarks) || 0.25,
      start_datetime: (() => {
        const d = startDatetime ? new Date(startDatetime) : new Date();
        return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
      })(),
      end_datetime: (() => {
        const fallback = new Date(Date.now() + 86400000 * 30).toISOString();
        if (!endDatetime) return fallback;
        const d = new Date(endDatetime);
        return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
      })(),
      status,
      instructions,
      show_result_immediately: showResultImmediately ? 1 : 0,
      results_published: showResultImmediately ? 1 : 0,
      allow_reattempt: allowReattempt ? 1 : 0,
      max_attempts: parseInt(maxAttempts) || 0,
      calculator_enabled: calculatorEnabled ? 1 : 0,
      question_ids: selectedQuestionIds
    };

    setIsSaving(true);
    try {
      const qMap = new Map<string, Question>();
      bankQuestions.forEach((q) => qMap.set(q.id, q));
      const matchedQuestions = selectedQuestionIds
        .map((id) => qMap.get(id))
        .filter(Boolean) as Question[];

      let savedExam: any;
      if (isEditing && editingExamId) {
        savedExam = await api.updateExam(editingExamId, payload);
      } else {
        savedExam = await api.createExam(payload);
      }

      const fbSync = await syncQuestionsAndExamToFirestore({
        exam: savedExam,
        questions: matchedQuestions,
        questionIds: selectedQuestionIds,
        subjects,
      });

      if (fbSync.synced) {
        setPendingCloudExamSync(null);
        setStatusMessage({
          type: 'success',
          text: isEditing
            ? `Exam "${payload.name}" updated & synced to Firebase Cloud (${fbSync.questionCount} questions backed up).`
            : `Exam "${payload.name}" created, published & synced to Firebase Cloud (${fbSync.questionCount} questions backed up).`,
        });
      } else if (fbSync.skippedAuth) {
        setPendingCloudExamSync({
          exam: savedExam,
          questions: matchedQuestions,
          questionIds: selectedQuestionIds,
        });
        setStatusMessage({
          type: 'success',
          text: `Exam "${payload.name}" saved locally. Connect Google Admin below to push it to Firebase Cloud so it persists across refreshes.`,
        });
      } else {
        setPendingCloudExamSync({
          exam: savedExam,
          questions: matchedQuestions,
          questionIds: selectedQuestionIds,
        });
        setStatusMessage({
          type: 'error',
          text: `Exam "${payload.name}" saved locally, but Firebase Cloud sync reported: ${fbSync.error || 'Sync failed'}`,
        });
      }
      setShowModal(false);
      loadInitialData();
    } catch (err: any) {
      setModalError(err.message || 'Failed to save exam');
    } finally {
      setIsSaving(false);
    }
  };

  const handleConnectGoogleAndSyncPending = async () => {
    setSyncingCloudAuth(true);
    try {
      await loginWithGoogle('admin');
      await hydrateLocalDbFromFirestore({ force: true }).catch(() => null);
      const fullRes = await syncAllLocalDataToFirestore();
      if (fullRes.synced) {
        setPendingCloudExamSync(null);
        setStatusMessage({
          type: 'success',
          text: `Google Admin verified & ${fullRes.totalDocs} local records backed up permanently to Cloud Firestore!`,
        });
        await loadInitialData();
        return;
      }
      if (pendingCloudExamSync) {
        const fbSync = await syncQuestionsAndExamToFirestore({
          exam: pendingCloudExamSync.exam,
          questions: pendingCloudExamSync.questions,
          questionIds: pendingCloudExamSync.questionIds,
          subjects,
        });
        if (fbSync.synced) {
          setPendingCloudExamSync(null);
          setStatusMessage({
            type: 'success',
            text: `Google Admin verified & "${pendingCloudExamSync.exam.name}" synced to Firebase Cloud!`,
          });
          return;
        }
        setStatusMessage({
          type: 'error',
          text: fbSync.error || fullRes.error || 'Could not push exam to Cloud Firestore.',
        });
      }
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Google Admin sign-in cancelled or failed.',
      });
    } finally {
      setSyncingCloudAuth(false);
    }
  };

  // In-app Delete Confirmation State
  const [examToDelete, setExamToDelete] = useState<Exam | null>(null);
  const [isDeletingExam, setIsDeletingExam] = useState(false);

  const confirmDeleteExam = async () => {
    if (!examToDelete) return;
    setIsDeletingExam(true);
    setStatusMessage(null);
    const targetId = examToDelete.id;
    const targetName = examToDelete.name;

    try {
      await api.deleteExam(targetId);
      await deleteExamFromFirestore(targetId);

      setExamToDelete(null);
      setStatusMessage({
        type: 'success',
        text: `Exam "${targetName}" and associated question mappings were successfully deleted.`
      });
      await loadInitialData();

      setTimeout(() => {
        setStatusMessage(null);
      }, 4000);
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err.message || 'Failed to delete exam from database. Please try again.'
      });
    } finally {
      setIsDeletingExam(false);
    }
  };

  const handleDeleteExam = (exam: Exam) => {
    setExamToDelete(exam);
  };

  const [autoAssigningId, setAutoAssigningId] = useState<string | null>(null);

  const handleAutoAssignQuestions = async (exam: Exam) => {
    setAutoAssigningId(exam.id);
    setStatusMessage(null);
    try {
      const res = await api.autoAssignExamQuestions(exam.id, {
        count: exam.total_questions || 10,
        subject_id: exam.subject_id || undefined
      });
      try {
        const details = await api.getExamById(exam.id);
        await syncQuestionsAndExamToFirestore({
          exam: details,
          questions: details?.questions || [],
          questionIds: Array.isArray(res?.question_ids) ? res.question_ids : undefined,
          subjects,
        });
      } catch {
        // non-blocking cloud sync
      }
      setStatusMessage({ type: 'success', text: res.message || `Questions auto-assigned to "${exam.name}".` });
      loadInitialData();
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err.message || 'Failed to auto-assign questions' });
    } finally {
      setAutoAssigningId(null);
    }
  };

  const selectedQuestionsList = React.useMemo(() => {
    const qMap = new Map<string, Question>();
    bankQuestions.forEach((q) => qMap.set(q.id, q));
    return selectedQuestionIds.map((id) => qMap.get(id)).filter(Boolean) as Question[];
  }, [selectedQuestionIds, bankQuestions]);

  const selectedTotalMarks = React.useMemo(() => {
    return selectedQuestionsList.reduce((sum, q) => sum + (Number(q.marks) || 1), 0);
  }, [selectedQuestionsList]);

  const selectedSubjectSummary = React.useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number; totalMarks: number }>();
    selectedQuestionsList.forEach((q) => {
      const subId = q.subject_id || 'general';
      const subName = q.subject_name || subjects.find((s) => s.id === subId)?.name || 'General Section';
      if (!map.has(subId)) {
        map.set(subId, { id: subId, name: subName, count: 0, totalMarks: 0 });
      }
      const entry = map.get(subId)!;
      entry.count += 1;
      entry.totalMarks += Number(q.marks) || 1;
    });
    return Array.from(map.values());
  }, [selectedQuestionsList, subjects]);

  const bankSubjectCounts = React.useMemo(() => {
    const counts: Record<string, { total: number; selected: number }> = {};
    const selectedSet = new Set(selectedQuestionIds);
    bankQuestions.forEach((q) => {
      const subId = q.subject_id || 'general';
      if (!counts[subId]) counts[subId] = { total: 0, selected: 0 };
      counts[subId].total += 1;
      if (selectedSet.has(q.id)) {
        counts[subId].selected += 1;
      }
    });
    return counts;
  }, [bankQuestions, selectedQuestionIds]);

  const filteredReviewQuestions = React.useMemo(() => {
    if (reviewSubjectFilter === 'all') return selectedQuestionsList;
    return selectedQuestionsList.filter(
      (q) => (q.subject_id || 'general') === reviewSubjectFilter
    );
  }, [selectedQuestionsList, reviewSubjectFilter]);

  return (
    <div className="p-3.5 sm:p-6 lg:p-8 space-y-5 sm:space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-blue-700 block">
            CBT Paper Controller
          </span>
          <h1 className="font-display text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight mt-0.5">
            Exam Management
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Create full mock examinations, assign subjects, upload questions, and set negative marking rules.
          </p>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2.5 w-full sm:w-auto">
          <button
            onClick={() => openManualBuilder()}
            className="min-h-[44px] justify-center px-3.5 sm:px-5 py-2.5 bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-bold rounded-xl shadow-xs flex items-center space-x-2 transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-4 h-4 text-amber-300 shrink-0" />
            <span className="sm:hidden">Manual Builder</span>
            <span className="hidden sm:inline">Manual Question &amp; Exam Builder</span>
          </button>

          <button
            onClick={openCreateModal}
            className="min-h-[44px] justify-center px-3.5 sm:px-4 py-2.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold rounded-xl shadow-2xs flex items-center space-x-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4 text-slate-500 shrink-0" />
            <span>Standard Wizard</span>
          </button>
        </div>
      </div>

      {/* Operation Status Banner */}
      {statusMessage && (
        <div
          className={`p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs font-bold transition-all ${
            statusMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center space-x-2 min-w-0">
            {statusMessage.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{statusMessage.text}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {pendingCloudExamSync && (
              <button
                type="button"
                disabled={syncingCloudAuth}
                onClick={handleConnectGoogleAndSyncPending}
                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
              >
                {syncingCloudAuth ? 'Connecting...' : 'Connect Google & Sync Cloud'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              className="p-1 hover:bg-black/5 rounded-lg text-slate-600 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Global Calculator Master Control Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
              globalCalculatorEnabled
                ? 'bg-blue-50 border-blue-200 text-blue-700'
                : 'bg-slate-100 border-slate-200 text-slate-500'
            }`}
          >
            <CalculatorIcon className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2">
              <span className="text-xs font-extrabold text-slate-900">
                Student Exam Calculator (Math &amp; Reasoning)
              </span>
              <span
                className={`text-[11px] font-bold uppercase tracking-wider ${
                  globalCalculatorEnabled ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                · {globalCalculatorEnabled ? 'Master ON' : 'Master OFF'}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 leading-snug">
              {globalCalculatorEnabled
                ? 'Calculator is enabled globally. You can still turn it ON/OFF individually per exam below.'
                : 'Master switch is OFF. Students will not see the calculator on any exam until turned ON.'}
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={togglingGlobalCalc}
          onClick={handleToggleGlobalCalculator}
          className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold border transition cursor-pointer whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 ${
            globalCalculatorEnabled
              ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600'
              : 'bg-slate-900 hover:bg-slate-800 text-white border-slate-900'
          }`}
        >
          <CalculatorIcon className="w-3.5 h-3.5 shrink-0" />
          <span>
            {togglingGlobalCalc
              ? 'Updating...'
              : globalCalculatorEnabled
              ? 'Global Calc: ON (Turn OFF)'
              : 'Global Calc: OFF (Turn ON)'}
          </span>
        </button>
      </div>

      {/* Exams Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {loading ? (
          <div className="col-span-full py-20 text-center text-slate-400">
            <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mb-2"></div>
            <p className="text-xs font-semibold">Loading examinations & subjects...</p>
          </div>
        ) : exams.length === 0 ? (
          <div className="col-span-full bg-white rounded-2xl border border-slate-200 p-12 text-center shadow-xs">
            <BookOpen className="w-14 h-14 text-slate-300 mx-auto mb-3" />
            <h3 className="text-base font-bold text-slate-800">No Exams Created Yet</h3>
            <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1 mb-5">
              Click the button below to create your first CBT examination with custom subjects and questions.
            </p>
            <button
              onClick={openCreateModal}
              className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 transition cursor-pointer"
            >
              + Create First Exam
            </button>
          </div>
        ) : (
          exams.map((exam) => {
            const hasQuestions = (exam.question_count || 0) > 0;
            return (
              <div
                key={exam.id}
                className="bg-white rounded-2xl border border-slate-200 hover:border-blue-300 shadow-2xs hover:shadow-md transition flex flex-col justify-between overflow-hidden"
              >
                <div className="p-4 sm:p-5 flex-1 flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-2.5">
                      <span
                        className={`text-[11px] font-bold uppercase tracking-wider ${
                          exam.status === 'live'
                            ? 'text-emerald-700'
                            : exam.status === 'scheduled'
                            ? 'text-blue-700'
                            : exam.status === 'completed'
                            ? 'text-slate-700'
                            : 'text-slate-500'
                        }`}
                      >
                        {exam.status}
                      </span>

                      <span className="text-[11px] font-semibold text-slate-500 truncate">
                        {exam.subject_name || 'Multi-Subject Mock'}
                      </span>
                    </div>

                    <h3 className="font-display font-bold text-base sm:text-lg text-slate-900 leading-snug">
                      {exam.name}
                    </h3>
                    <p className="text-xs text-slate-500 mt-1 line-clamp-2">
                      {exam.description || 'Comprehensive CBT mock test module.'}
                    </p>
                  </div>

                  <div className="mt-4 space-y-3">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-3 border-t border-slate-100 text-xs text-slate-600 tabular-nums">
                      <span className="font-semibold text-slate-900">{exam.duration_minutes}m</span>
                      <span className="text-slate-300">·</span>
                      <span className={hasQuestions ? 'font-bold text-slate-900' : 'text-amber-600 font-bold'}>
                        {exam.question_count || 0} Qs
                      </span>
                      <span className="text-slate-300">·</span>
                      <span>{exam.total_marks} Marks</span>
                      <span className="text-slate-300">·</span>
                      <span className="text-rose-600 font-semibold">-{exam.negative_marks} Neg</span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                      <button
                        type="button"
                        disabled={togglingPublishExamId === exam.id}
                        onClick={() => handleToggleExamPublish(exam)}
                        className={`min-h-[38px] px-2 py-1 rounded-lg text-[11px] font-bold border transition flex items-center justify-center space-x-1 cursor-pointer whitespace-nowrap ${
                          exam.results_published !== 0
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                            : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                        }`}
                        title={
                          exam.results_published !== 0
                            ? 'Scores visible to students. Click to withhold.'
                            : 'Scores withheld. Click to release.'
                        }
                      >
                        {togglingPublishExamId === exam.id ? (
                          <div className="w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin"></div>
                        ) : exam.results_published !== 0 ? (
                          <>
                            <Eye className="w-3 h-3 text-emerald-600 shrink-0" />
                            <span>Scores On</span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-3 h-3 text-amber-600 shrink-0" />
                            <span>Scores Off</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={togglingAdmitCardExamId === exam.id}
                        onClick={() => handleToggleExamAdmitCard(exam)}
                        className={`min-h-[38px] px-2 py-1 rounded-lg text-[11px] font-bold border transition flex items-center justify-center space-x-1 cursor-pointer whitespace-nowrap ${
                          exam.admit_card_enabled !== 0
                            ? 'bg-blue-50 text-blue-800 border-blue-200 hover:bg-blue-100'
                            : 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100'
                        }`}
                        title={
                          exam.admit_card_enabled !== 0
                            ? 'Admit cards active for this exam. Click to withhold.'
                            : 'Admit cards withheld. Click to release.'
                        }
                      >
                        {togglingAdmitCardExamId === exam.id ? (
                          <div className="w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin"></div>
                        ) : exam.admit_card_enabled !== 0 ? (
                          <>
                            <Ticket className="w-3 h-3 text-blue-600 shrink-0" />
                            <span>Cards On</span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-3 h-3 text-rose-600 shrink-0" />
                            <span>Cards Off</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={togglingReattemptExamId === exam.id}
                        onClick={() => handleToggleExamReattempt(exam)}
                        className={`min-h-[38px] px-2 py-1 rounded-lg text-[11px] font-bold border transition flex items-center justify-center space-x-1 cursor-pointer whitespace-nowrap ${
                          exam.allow_reattempt !== 0 && exam.allow_reattempt !== false
                            ? 'bg-slate-100 text-slate-800 border-slate-300 hover:bg-slate-200'
                            : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'
                        }`}
                        title={
                          exam.allow_reattempt !== 0 && exam.allow_reattempt !== false
                            ? 'Students can re-attempt this exam. Click to disable.'
                            : 'Re-attempts disabled. Click to allow.'
                        }
                      >
                        {togglingReattemptExamId === exam.id ? (
                          <div className="w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin"></div>
                        ) : exam.allow_reattempt !== 0 && exam.allow_reattempt !== false ? (
                          <>
                            <RotateCcw className="w-3 h-3 text-blue-600 shrink-0" />
                            <span>Retake On</span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-3 h-3 text-slate-500 shrink-0" />
                            <span>1 Attempt</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={togglingCalculatorExamId === exam.id}
                        onClick={() => handleToggleExamCalculator(exam)}
                        className={`min-h-[38px] px-2 py-1 rounded-lg text-[11px] font-bold border transition flex items-center justify-center space-x-1 cursor-pointer whitespace-nowrap ${
                          !globalCalculatorEnabled
                            ? 'bg-slate-100 text-slate-400 border-slate-200 hover:bg-slate-200'
                            : exam.calculator_enabled !== 0 && exam.calculator_enabled !== false
                            ? 'bg-blue-50 text-blue-800 border-blue-200 hover:bg-blue-100'
                            : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                        }`}
                        title={
                          !globalCalculatorEnabled
                            ? 'Global Calculator is OFF above (exam setting saved separately)'
                            : exam.calculator_enabled !== 0 && exam.calculator_enabled !== false
                            ? 'Calculator ON for Math/Reasoning in this exam. Click to turn OFF.'
                            : 'Calculator OFF for this exam. Click to turn ON.'
                        }
                      >
                        {togglingCalculatorExamId === exam.id ? (
                          <div className="w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin"></div>
                        ) : exam.calculator_enabled !== 0 && exam.calculator_enabled !== false ? (
                          <>
                            <CalculatorIcon className={`w-3 h-3 shrink-0 ${globalCalculatorEnabled ? 'text-blue-600' : 'text-slate-400'}`} />
                            <span>{globalCalculatorEnabled ? 'Calc On' : 'Calc (Off)'}</span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-3 h-3 text-rose-600 shrink-0" />
                            <span>Calc Off</span>
                          </>
                        )}
                      </button>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 mt-1.5">
                      <button
                        type="button"
                        disabled={togglingAccessExamId === exam.id}
                        onClick={() => handleToggleExamVisibility(exam)}
                        className={`min-h-[36px] px-2 py-1 rounded-lg text-[11px] font-bold border transition flex items-center justify-center space-x-1 cursor-pointer whitespace-nowrap ${
                          exam.is_active !== 0 && exam.is_active !== false
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                            : 'bg-slate-200 text-slate-700 border-slate-300 hover:bg-slate-300'
                        }`}
                        title={
                          exam.is_active !== 0 && exam.is_active !== false
                            ? 'Visible on Student Panel. Click to Hide.'
                            : 'Hidden from Student Panel. Click to Show.'
                        }
                      >
                        {exam.is_active !== 0 && exam.is_active !== false ? (
                          <>
                            <Eye className="w-3 h-3 text-emerald-600 shrink-0" />
                            <span>Visible</span>
                          </>
                        ) : (
                          <>
                            <EyeOff className="w-3 h-3 text-slate-600 shrink-0" />
                            <span>Hidden</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={togglingAccessExamId === exam.id}
                        onClick={() => handleToggleExamLock(exam)}
                        className={`min-h-[36px] px-2 py-1 rounded-lg text-[11px] font-bold border transition flex items-center justify-center space-x-1 cursor-pointer whitespace-nowrap ${
                          exam.is_locked === 1 || exam.is_locked === true
                            ? 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                        title={
                          exam.is_locked === 1 || exam.is_locked === true
                            ? 'Locked: students see it but cannot start. Click to Unlock.'
                            : 'Unlocked: students can start this exam. Click to Lock.'
                        }
                      >
                        {exam.is_locked === 1 || exam.is_locked === true ? (
                          <>
                            <Lock className="w-3 h-3 text-rose-600 shrink-0" />
                            <span>Locked</span>
                          </>
                        ) : (
                          <>
                            <Unlock className="w-3 h-3 text-slate-500 shrink-0" />
                            <span>Unlocked</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => openScheduleModal(exam)}
                        className={`min-h-[36px] px-2 py-1 rounded-lg text-[11px] font-bold border transition flex items-center justify-center space-x-1 cursor-pointer whitespace-nowrap ${
                          exam.status === 'scheduled'
                            ? 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                        title="Schedule exact date and time for this exam to open"
                      >
                        <CalendarClock
                          className={`w-3 h-3 shrink-0 ${exam.status === 'scheduled' ? 'text-amber-600' : 'text-slate-500'}`}
                        />
                        <span>{exam.status === 'scheduled' ? 'Scheduled' : 'Schedule'}</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="p-3.5 bg-slate-50 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      onClick={() => openManualBuilder(exam)}
                      className="min-h-[40px] px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg flex items-center space-x-1.5 transition shadow-2xs cursor-pointer whitespace-nowrap"
                      title="Open in Advanced Continuous Question Builder"
                    >
                      <Sparkles className="w-3.5 h-3.5 shrink-0" />
                      <span className="tabular-nums">Builder ({exam.question_count || 0})</span>
                    </button>

                    <button
                      onClick={() => openEditModal(exam)}
                      className="min-h-[40px] px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 text-xs font-semibold rounded-lg flex items-center space-x-1 transition shadow-2xs cursor-pointer whitespace-nowrap"
                    >
                      <ListPlus className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      <span>Wizard</span>
                    </button>

                    {!hasQuestions && (
                      <button
                        type="button"
                        disabled={autoAssigningId === exam.id}
                        onClick={() => handleAutoAssignQuestions(exam)}
                        className="min-h-[40px] px-3 py-1.5 bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold rounded-lg flex items-center space-x-1 transition shadow-2xs cursor-pointer whitespace-nowrap"
                        title="Quickly fill this exam with questions from the question bank"
                      >
                        <Sparkles className="w-3.5 h-3.5 shrink-0" />
                        <span>{autoAssigningId === exam.id ? 'Assigning...' : 'Auto-Assign'}</span>
                      </button>
                    )}

                    {onBulkUploadExam && (
                      <button
                        onClick={() => onBulkUploadExam(exam.id)}
                        className="min-h-[40px] px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-bold rounded-lg flex items-center space-x-1 transition cursor-pointer whitespace-nowrap"
                        title="Bulk Upload Questions for this Exam & Subject"
                      >
                        <Upload className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        <span>Bulk</span>
                      </button>
                    )}

                    {onMonitorExam && (
                      <button
                        onClick={() => onMonitorExam(exam.id)}
                        className="min-h-[40px] px-3 py-1.5 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 text-emerald-700 text-xs font-bold rounded-lg flex items-center space-x-1 transition cursor-pointer whitespace-nowrap"
                        title="Monitor Live Exam Attempts"
                      >
                        <Play className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        <span>Monitor</span>
                      </button>
                    )}
                  </div>

                  <div className="flex items-center space-x-1 ml-auto">
                    <button
                      onClick={() => openEditModal(exam)}
                      className="p-2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-blue-600 rounded-lg hover:bg-blue-50 transition cursor-pointer"
                      title="Edit Exam & Questions"
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>

                    <button
                      onClick={() => handleDeleteExam(exam)}
                      className="p-2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-rose-600 rounded-lg hover:bg-rose-50 transition cursor-pointer"
                      title="Delete Exam"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* CREATE / EDIT EXAM WIZARD MODAL */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-4xl w-full border border-slate-200 shadow-2xl flex flex-col max-h-[92dvh] overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-200 bg-slate-900 text-white flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center space-x-2.5 sm:space-x-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-indigo-600 flex items-center justify-center font-black text-sm shrink-0">
                  {isEditing ? <Edit2 className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                </div>
                <div className="min-w-0">
                  <h3 className="font-black text-sm sm:text-base tracking-tight truncate">
                    {isEditing ? `Edit Exam: ${name || 'Exam Details'}` : 'Create Examination (With Questions & Subjects)'}
                  </h3>
                  <p className="text-[11px] sm:text-xs text-slate-300 line-clamp-1">
                    Set up parameters, assign subject disciplines, and attach questions in one unified workflow.
                  </p>
                </div>
              </div>

              <button
                onClick={() => setShowModal(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex border-b border-slate-200 bg-slate-100/70 p-1 shrink-0 text-xs font-bold overflow-x-auto scrollbar-none flex-nowrap">
              <button
                onClick={() => {
                  setModalError(null);
                  setCurrentStep('settings');
                }}
                className={`min-h-[44px] shrink-0 whitespace-nowrap min-w-[125px] flex-1 py-2.5 px-3 rounded-lg flex items-center justify-center space-x-1.5 transition cursor-pointer ${
                  currentStep === 'settings'
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 active:bg-slate-200/60'
                }`}
              >
                <span className="font-mono text-[11px] opacity-70">1.</span>
                <span>Exam Details</span>
              </button>

              <button
                onClick={() => {
                  setModalError(null);
                  setCurrentStep('questions');
                }}
                className={`min-h-[44px] shrink-0 whitespace-nowrap min-w-[140px] flex-1 py-2.5 px-3 rounded-lg flex items-center justify-center space-x-1.5 transition cursor-pointer tabular-nums ${
                  currentStep === 'questions'
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 active:bg-slate-200/60'
                }`}
              >
                <span className="font-mono text-[11px] opacity-70">2.</span>
                <span>Questions ({selectedQuestionIds.length})</span>
              </button>

              <button
                onClick={() => {
                  setModalError(null);
                  setCurrentStep('review');
                }}
                className={`min-h-[44px] shrink-0 whitespace-nowrap min-w-[125px] flex-1 py-2.5 px-3 rounded-lg flex items-center justify-center space-x-1.5 transition cursor-pointer ${
                  currentStep === 'review'
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 active:bg-slate-200/60'
                }`}
              >
                <span className="font-mono text-[11px] opacity-70">3.</span>
                <span>Review &amp; Save</span>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 sm:space-y-6">
              {modalError && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-bold flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>{modalError}</span>
                  </div>
                  <button type="button" onClick={() => setModalError(null)} className="text-rose-500 hover:text-rose-700 cursor-pointer">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {currentStep === 'settings' && (
                <div className="space-y-5">
                  <div className="space-y-3">
                    <div>
                      <label className="block font-bold text-slate-800 text-xs mb-1">
                        Exam Title *
                      </label>
                      <input
                        type="text"
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="e.g. CBT All-India General Mock Test 2026"
                        className="w-full min-h-[44px] px-3.5 py-2.5 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                      />
                    </div>

                    <div>
                      <label className="block font-bold text-slate-800 text-xs mb-1">
                        Exam Description & Instructions
                      </label>
                      <textarea
                        rows={2}
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="Brief overview of the examination topics, target competitive exam, or rules..."
                        className="w-full px-3.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                      />
                    </div>
                  </div>

                  <div className="bg-indigo-50/60 p-4 rounded-2xl border border-indigo-200 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="font-extrabold text-indigo-950 text-xs flex items-center space-x-1.5">
                        <Layers className="w-4 h-4 text-indigo-600" />
                        <span>Choose Exam Subject Discipline *</span>
                      </label>

                      <button
                        type="button"
                        onClick={() => {
                          setNewSubjectError(null);
                          setShowNewSubjectModal(true);
                        }}
                        className="min-h-[36px] text-[11px] font-bold text-indigo-700 hover:text-indigo-900 bg-white px-2.5 py-1 rounded-lg border border-indigo-300 flex items-center space-x-1 shadow-2xs cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add New Subject</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <select
                          value={subjectId}
                          onChange={(e) => {
                            setSubjectId(e.target.value);
                            setQuickSubjectId(e.target.value);
                          }}
                          className="w-full min-h-[44px] px-3 py-2 border border-indigo-300 rounded-xl bg-white text-sm sm:text-xs font-bold text-slate-800 focus:ring-2 focus:ring-indigo-500"
                        >
                          <option value="">Multi-Subject / Full Comprehensive Mock</option>
                          {subjects.map((sub) => (
                            <option key={sub.id} value={sub.id}>
                              {sub.name} {sub.code ? `(${sub.code})` : ''}
                            </option>
                          ))}
                        </select>
                        <p className="text-[11px] text-indigo-600/80 mt-1">
                          Select a specific subject or choose Multi-Subject for combined tests.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {subjects.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => {
                              setSubjectId(s.id);
                              setQuickSubjectId(s.id);
                            }}
                            className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                              subjectId === s.id
                                ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            {s.name}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-200">
                    <div>
                      <label className="block font-bold text-slate-700 text-xs mb-1">
                        Duration (Mins) *
                      </label>
                      <input
                        type="number"
                        min="1"
                        required
                        value={duration}
                        onChange={(e) => setDuration(e.target.value)}
                        className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl bg-white text-sm sm:text-xs font-bold"
                      />
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 text-xs mb-1">
                        Total Questions
                      </label>
                      <input
                        type="number"
                        min="1"
                        required
                        value={totalQuestions}
                        onChange={(e) => setTotalQuestions(e.target.value)}
                        className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl bg-white text-sm sm:text-xs font-bold"
                      />
                      <span className="text-[10px] text-slate-400">Auto-syncs with questions</span>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 text-xs mb-1">
                        Total Marks *
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        min="1"
                        required
                        value={totalMarks}
                        onChange={(e) => setTotalMarks(e.target.value)}
                        className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl bg-white text-sm sm:text-xs font-bold"
                      />
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 text-xs mb-1">
                        Neg Penalty (-Mark) *
                      </label>
                      <input
                        type="number"
                        step="0.05"
                        min="0"
                        required
                        value={negativeMarks}
                        onChange={(e) => setNegativeMarks(e.target.value)}
                        className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl bg-white text-sm sm:text-xs font-bold text-rose-600"
                      />
                      <span className="text-[10px] text-slate-400">e.g. 0.25 for 1/4th</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block font-bold text-slate-700 text-xs mb-1">Exam Status</label>
                      <select
                        value={status}
                        onChange={(e) => setStatus(e.target.value as 'draft' | 'scheduled' | 'live' | 'completed')}
                        className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl bg-white text-sm sm:text-xs font-bold"
                      >
                        <option value="live">Live (Active - Students Can Attempt)</option>
                        <option value="scheduled">Scheduled (Future Test)</option>
                        <option value="draft">Draft (Admin Only / Hidden)</option>
                        <option value="completed">Completed (Closed)</option>
                      </select>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 text-xs mb-1">Start Date & Time</label>
                      <input
                        type="datetime-local"
                        value={startDatetime}
                        onChange={(e) => setStartDatetime(e.target.value)}
                        className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                      />
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 text-xs mb-1">End Date & Time</label>
                      <input
                        type="datetime-local"
                        value={endDatetime}
                        onChange={(e) => setEndDatetime(e.target.value)}
                        className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                      />
                    </div>
                  </div>

                  <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3">
                    <div>
                      <span className="font-bold text-slate-900 text-xs flex items-center space-x-1.5">
                        <Award className="w-4 h-4 text-indigo-600" />
                        <span>Candidate Score & Result Visibility</span>
                      </span>
                      <span className="text-[11px] text-slate-500 block mt-0.5">
                        Control whether students can see their score and scorecard immediately or if it stays hidden until you release it.
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => setShowResultImmediately(true)}
                        className={`p-3 rounded-xl border text-left transition flex items-start space-x-2.5 cursor-pointer ${
                          showResultImmediately
                            ? 'bg-emerald-50/80 border-emerald-400 ring-2 ring-emerald-500/20'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <Eye className={`w-4 h-4 mt-0.5 shrink-0 ${showResultImmediately ? 'text-emerald-700 font-bold' : 'text-slate-400'}`} />
                        <div>
                          <span className={`text-xs font-bold block ${showResultImmediately ? 'text-emerald-900' : 'text-slate-700'}`}>
                            Publish Score Immediately
                          </span>
                          <span className="text-[10px] text-slate-500 block leading-tight mt-0.5">
                            Student sees marks, percentage, rank & answer keys right after submitting.
                          </span>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => setShowResultImmediately(false)}
                        className={`p-3 rounded-xl border text-left transition flex items-start space-x-2.5 cursor-pointer ${
                          !showResultImmediately
                            ? 'bg-amber-50/80 border-amber-400 ring-2 ring-amber-500/20'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <Lock className={`w-4 h-4 mt-0.5 shrink-0 ${!showResultImmediately ? 'text-amber-700 font-bold' : 'text-slate-400'}`} />
                        <div>
                          <span className={`text-xs font-bold block ${!showResultImmediately ? 'text-amber-900' : 'text-slate-700'}`}>
                            Hide / Withhold Score (Admin Release)
                          </span>
                          <span className="text-[10px] text-slate-500 block leading-tight mt-0.5">
                            Score is kept private to Admin until you click Release to Student.
                          </span>
                        </div>
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2 pt-2 border-t border-slate-100">
                    <div>
                      <span className="text-xs font-bold text-slate-800 flex items-center space-x-1.5">
                        <RotateCcw className="w-4 h-4 text-purple-600" />
                        <span>Student Re-attempt & Retake Control</span>
                      </span>
                      <span className="text-[11px] text-slate-500 block mt-0.5">
                        Choose whether candidates who complete this examination are allowed to re-attempt/retake it for practice.
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => setAllowReattempt(true)}
                        className={`p-3 rounded-xl border text-left transition flex items-start space-x-2.5 cursor-pointer ${
                          allowReattempt
                            ? 'bg-purple-50/80 border-purple-400 ring-2 ring-purple-500/20'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <RotateCcw className={`w-4 h-4 mt-0.5 shrink-0 ${allowReattempt ? 'text-purple-700 font-bold' : 'text-slate-400'}`} />
                        <div>
                          <span className={`text-xs font-bold block ${allowReattempt ? 'text-purple-900' : 'text-slate-700'}`}>
                            Allow Students to Re-attempt
                          </span>
                          <span className="text-[10px] text-slate-500 block leading-tight mt-0.5">
                            Students will see a Re-attempt Test button on their completed dashboard and scorecard.
                          </span>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => setAllowReattempt(false)}
                        className={`p-3 rounded-xl border text-left transition flex items-start space-x-2.5 cursor-pointer ${
                          !allowReattempt
                            ? 'bg-slate-100 border-slate-400 ring-2 ring-slate-500/20'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <Lock className={`w-4 h-4 mt-0.5 shrink-0 ${!allowReattempt ? 'text-slate-700 font-bold' : 'text-slate-400'}`} />
                        <div>
                          <span className={`text-xs font-bold block ${!allowReattempt ? 'text-slate-900' : 'text-slate-700'}`}>
                            Strict Single Attempt
                          </span>
                          <span className="text-[10px] text-slate-500 block leading-tight mt-0.5">
                            Once submitted, the candidate cannot retake this exam without admin permission.
                          </span>
                        </div>
                      </button>
                    </div>

                    {allowReattempt && (
                      <div className="p-3 bg-purple-50/40 border border-purple-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2.5 text-xs">
                        <span className="font-semibold text-purple-950">
                          Maximum Re-attempts Allowed:
                        </span>
                        <select
                          value={maxAttempts}
                          onChange={(e) => setMaxAttempts(e.target.value)}
                          className="w-full sm:w-auto min-w-0 bg-white border border-purple-300 rounded-lg px-2.5 py-1.5 text-xs font-bold text-purple-900 focus:outline-purple-500"
                        >
                          <option value="0">Unlimited Re-attempts (No Limit)</option>
                          <option value="2">Max 2 Attempts (1 Re-take)</option>
                          <option value="3">Max 3 Attempts (2 Re-takes)</option>
                          <option value="5">Max 5 Attempts</option>
                        </select>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2 pt-2 border-t border-slate-100">
                    <div>
                      <span className="text-xs font-bold text-slate-800 flex items-center space-x-1.5">
                        <CalculatorIcon className="w-4 h-4 text-blue-600" />
                        <span>Exam Calculator (Math &amp; Reasoning)</span>
                      </span>
                      <span className="text-[11px] text-slate-500 block mt-0.5">
                        Choose whether students can open the built-in calculator during this exam.
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => setCalculatorEnabled(true)}
                        className={`p-3 rounded-xl border text-left transition flex items-start space-x-2.5 cursor-pointer ${
                          calculatorEnabled
                            ? 'bg-blue-50/80 border-blue-400 ring-2 ring-blue-500/20'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <CalculatorIcon className={`w-4 h-4 mt-0.5 shrink-0 ${calculatorEnabled ? 'text-blue-700 font-bold' : 'text-slate-400'}`} />
                        <div>
                          <span className={`text-xs font-bold block ${calculatorEnabled ? 'text-blue-900' : 'text-slate-700'}`}>
                            Calculator ON (Allowed)
                          </span>
                          <span className="text-[10px] text-slate-500 block leading-tight mt-0.5">
                            Compact calculator appears automatically on Math &amp; Reasoning questions.
                          </span>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => setCalculatorEnabled(false)}
                        className={`p-3 rounded-xl border text-left transition flex items-start space-x-2.5 cursor-pointer ${
                          !calculatorEnabled
                            ? 'bg-rose-50/80 border-rose-400 ring-2 ring-rose-500/20'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <Lock className={`w-4 h-4 mt-0.5 shrink-0 ${!calculatorEnabled ? 'text-rose-700 font-bold' : 'text-slate-400'}`} />
                        <div>
                          <span className={`text-xs font-bold block ${!calculatorEnabled ? 'text-rose-900' : 'text-slate-700'}`}>
                            Calculator OFF (Strict Mode)
                          </span>
                          <span className="text-[10px] text-slate-500 block leading-tight mt-0.5">
                            Calculator is completely hidden for students taking this test.
                          </span>
                        </div>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {currentStep === 'questions' && (
                <div className="space-y-4">
                  <div className="flex overflow-x-auto scrollbar-none flex-nowrap gap-1 border-b border-slate-200 bg-slate-100 p-1 rounded-xl text-xs font-bold">
                    <button
                      type="button"
                      onClick={() => setQuestionSourceTab('bank')}
                      className={`min-h-[38px] shrink-0 whitespace-nowrap px-3 flex-1 py-2 rounded-lg flex items-center justify-center space-x-1.5 transition cursor-pointer ${
                        questionSourceTab === 'bank'
                          ? 'bg-white text-indigo-700 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Search className="w-3.5 h-3.5 shrink-0" />
                      <span>Select From Question Bank ({bankQuestions.length})</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setQuestionSourceTab('upload')}
                      className={`min-h-[38px] shrink-0 whitespace-nowrap px-3 flex-1 py-2 rounded-lg flex items-center justify-center space-x-1.5 transition cursor-pointer ${
                        questionSourceTab === 'upload'
                          ? 'bg-white text-indigo-700 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Upload className="w-3.5 h-3.5 shrink-0" />
                      <span>Upload Questions (CSV / Excel)</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setQuestionSourceTab('create')}
                      className={`min-h-[38px] shrink-0 whitespace-nowrap px-3 flex-1 py-2 rounded-lg flex items-center justify-center space-x-1.5 transition cursor-pointer ${
                        questionSourceTab === 'create'
                          ? 'bg-white text-indigo-700 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <PlusCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>Quick Add New Question</span>
                    </button>
                  </div>

                  {questionSourceTab === 'bank' && (
                    <div className="space-y-3">
                      <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                          <div className="flex items-center space-x-2">
                            <Layers className="w-4 h-4 text-blue-600 shrink-0" />
                            <span className="text-xs font-bold text-slate-900">
                              Exam Question Composition
                            </span>
                          </div>
                          <span className="text-xs font-bold text-blue-700 tabular-nums">
                            {selectedQuestionIds.length} Selected · {selectedTotalMarks} Marks
                          </span>
                        </div>

                        {selectedSubjectSummary.length === 0 ? (
                          <div className="text-[11px] text-slate-500">
                            No questions selected yet. Choose a subject below or use Quick Assign to attach questions.
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-700 tabular-nums">
                            {selectedSubjectSummary.map((sec, idx) => (
                              <React.Fragment key={sec.id}>
                                {idx > 0 && <span className="text-slate-300">·</span>}
                                <span>
                                  <strong className="text-slate-900">{sec.name}:</strong> {sec.count} Qs ({sec.totalMarks}m)
                                </span>
                              </React.Fragment>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none pb-1 pt-1 flex-nowrap">
                        <button
                          type="button"
                          onClick={() => setBankSubjectFilter('all')}
                          className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-bold transition shrink-0 whitespace-nowrap cursor-pointer flex items-center space-x-1.5 ${
                            bankSubjectFilter === 'all'
                              ? 'bg-indigo-600 text-white shadow-xs'
                              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                          }`}
                        >
                          <span>All Subjects</span>
                          <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                            bankSubjectFilter === 'all' ? 'bg-indigo-700 text-white' : 'bg-slate-200 text-slate-700'
                          }`}>
                            {bankQuestions.length}
                          </span>
                        </button>

                        {subjects.map((sub) => {
                          const info = bankSubjectCounts[sub.id] || { total: 0, selected: 0 };
                          const isSelected = bankSubjectFilter === sub.id;
                          return (
                            <button
                              key={sub.id}
                              type="button"
                              onClick={() => setBankSubjectFilter(sub.id)}
                              className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-bold transition shrink-0 whitespace-nowrap cursor-pointer flex items-center space-x-1.5 ${
                                isSelected
                                  ? 'bg-indigo-600 text-white shadow-xs'
                                  : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              <span>{sub.name}</span>
                              <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                                isSelected ? 'bg-indigo-700 text-white' : 'bg-slate-100 text-slate-600'
                              }`}>
                                {info.selected > 0 ? `${info.selected}/` : ''}{info.total}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="relative w-full sm:w-auto flex-1 sm:min-w-[200px] min-w-0">
                            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-3.5 sm:top-3" />
                            <input
                              type="text"
                              value={bankSearch}
                              onChange={(e) => setBankSearch(e.target.value)}
                              placeholder="Search questions by text or code..."
                              className="w-full min-h-[44px] pl-8 pr-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                            />
                          </div>

                          <select
                            value={bankDifficultyFilter}
                            onChange={(e) => setBankDifficultyFilter(e.target.value)}
                            className="min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white font-medium"
                          >
                            <option value="all">All Difficulties</option>
                            <option value="easy">Easy</option>
                            <option value="medium">Medium</option>
                            <option value="hard">Hard</option>
                          </select>

                          <button
                            type="button"
                            onClick={() => handleSelectAllFiltered(filteredBankQuestions.map((q) => q.id))}
                            className="min-h-[44px] px-3 py-2 rounded-xl bg-blue-50 text-blue-700 hover:bg-blue-100 text-xs font-bold transition border border-blue-200 cursor-pointer whitespace-nowrap"
                          >
                            Select All ({filteredBankQuestions.length})
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDeselectFiltered(filteredBankQuestions.map((q) => q.id))}
                            className="min-h-[44px] px-3 py-2 rounded-xl bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-bold transition cursor-pointer whitespace-nowrap"
                          >
                            Deselect Filtered
                          </button>
                        </div>

                        <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-slate-700 text-[11px] flex items-center space-x-1">
                              <Sparkles className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                              <span>Quick Assign ({bankSubjectFilter === 'all' ? 'All Subjects' : subjects.find((s) => s.id === bankSubjectFilter)?.name || 'Subject'}):</span>
                            </span>
                            <div className="flex items-center space-x-1.5">
                              <input
                                type="number"
                                min="1"
                                max="100"
                                value={batchSelectCount}
                                onChange={(e) => setBatchSelectCount(Math.max(1, parseInt(e.target.value) || 1))}
                                className="w-16 min-h-[40px] px-2 py-1 border border-slate-300 rounded-lg text-sm sm:text-xs font-bold text-center bg-white tabular-nums"
                              />
                              <button
                                type="button"
                                onClick={() => handleSelectFirstNOfSubject(bankSubjectFilter, batchSelectCount)}
                                className="min-h-[40px] px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition shadow-2xs cursor-pointer whitespace-nowrap"
                              >
                                + Select First {batchSelectCount}
                              </button>
                            </div>
                          </div>

                          {bankSubjectFilter !== 'all' && (
                            <button
                              type="button"
                              onClick={() => handleDeselectSubject(bankSubjectFilter)}
                              className="min-h-[36px] text-rose-600 hover:text-rose-800 font-bold text-xs cursor-pointer whitespace-nowrap"
                            >
                              Clear this Subject
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-[350px] overflow-y-auto">
                        {filteredBankQuestions.length === 0 ? (
                          <div className="p-8 text-center text-slate-400 text-xs">
                            No questions found matching your filter criteria.
                          </div>
                        ) : (
                          filteredBankQuestions.map((q) => {
                            const isSelected = selectedQuestionIds.includes(q.id);
                            return (
                              <div
                                key={q.id}
                                onClick={() => handleToggleQuestion(q.id)}
                                className={`p-3.5 flex items-start space-x-3 cursor-pointer transition ${
                                  isSelected ? 'bg-indigo-50/70' : 'hover:bg-slate-50'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  onChange={() => {}}
                                  className="w-4 h-4 text-indigo-600 rounded mt-0.5 pointer-events-none"
                                />

                                <div className="flex-1 min-w-0">
                                  <div className="flex flex-wrap items-center gap-2 mb-1">
                                    <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-200 text-slate-700">
                                      {q.question_id_code}
                                    </span>
                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-blue-100 text-blue-800">
                                      {q.subject_name || 'General'}
                                    </span>
                                    <span
                                      className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                        q.difficulty === 'easy'
                                          ? 'bg-emerald-100 text-emerald-800'
                                          : q.difficulty === 'medium'
                                          ? 'bg-amber-100 text-amber-800'
                                          : 'bg-rose-100 text-rose-800'
                                      }`}
                                    >
                                      {q.difficulty}
                                    </span>
                                    <span className="text-[10px] text-slate-500">
                                      Marks: {q.marks || 1.0} | Correct: Option {q.correct_answer}
                                    </span>
                                  </div>

                                  <p className="text-xs font-semibold text-slate-900 line-clamp-2">
                                    {q.question_en || q.question_hi || (q.image_url ? '[Diagram Question]' : '')}
                                  </p>

                                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 mt-1.5 text-[11px] text-slate-600">
                                    {(['A', 'B', 'C', 'D'] as const).map((ltr) => {
                                      const lw = ltr.toLowerCase();
                                      const optTxt = (q as any)[`option_${lw}_en`] || (q as any)[`option_${lw}_hi`] || '';
                                      const optImg = (q as any)[`option_${lw}_image_url`];
                                      return (
                                        <span key={ltr} className={`flex items-center gap-1 ${q.correct_answer === ltr ? 'font-bold text-emerald-700' : ''}`}>
                                          <span>{ltr}:</span>
                                          <span className="truncate">{optTxt || (optImg ? '[Image Option]' : '—')}</span>
                                        </span>
                                      );
                                    })}
                                  </div>
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}

                  {questionSourceTab === 'upload' && (
                    <div className="space-y-4 bg-slate-50 p-5 rounded-2xl border border-slate-200">
                      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
                        <div>
                          <h4 className="font-extrabold text-sm text-slate-900">
                            Upload Questions Directly to this Exam
                          </h4>
                          <p className="text-xs text-slate-500 mt-0.5">
                            Upload a spreadsheet containing questions. Valid rows will be saved to the database and attached to this exam.
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {onBulkUploadExam && editingExamId && (
                            <button
                              type="button"
                              onClick={() => onBulkUploadExam(editingExamId)}
                              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-bold flex items-center space-x-1.5 shadow-2xs cursor-pointer whitespace-nowrap"
                            >
                              <Sparkles className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                              <span>Open Intake Organizer</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={downloadSampleTemplate}
                            className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-bold flex items-center space-x-1.5 shadow-2xs cursor-pointer whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                            <span>Sample CSV Template</span>
                          </button>
                        </div>
                      </div>

                      <div
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={async (e) => {
                          e.preventDefault();
                          const dropped = e.dataTransfer.files?.[0];
                          if (dropped) await processExamUploadFile(dropped);
                        }}
                        className="border-2 border-dashed border-indigo-200 hover:border-indigo-400 bg-white rounded-2xl p-6 text-center transition"
                      >
                        <Upload className="w-10 h-10 text-indigo-500 mx-auto mb-2" />
                        <label className="block text-xs font-bold text-slate-800 cursor-pointer">
                          <span>
                            {uploadValidating
                              ? 'Reading & validating file (PDF AI scan may take a few seconds)...'
                              : 'Click to browse or drag & drop CSV, Excel (.xlsx/.xls), JSON, or PDF (.pdf) file'}
                          </span>
                          <input
                            ref={fileInputRef}
                            type="file"
                            accept=".csv, .xlsx, .xls, .pdf, .json, .txt, application/pdf"
                            onChange={handleFileUploadChange}
                            className="hidden"
                          />
                        </label>
                        <p className="text-[11px] text-slate-500 mt-1">
                          Supports CSV/Excel spreadsheets (question, options A-D, answer, subject, image_url) or Question Paper PDFs (up to 25 MB).
                        </p>
                        {uploadFile && (
                          <div className="mt-3 inline-flex items-center space-x-2 bg-indigo-50 text-indigo-800 px-3 py-1 rounded-lg text-xs font-bold border border-indigo-200">
                            <FileSpreadsheet className="w-4 h-4" />
                            <span>{uploadFile.name}</span>
                          </div>
                        )}
                      </div>

                      {uploadSuccessMsg && (
                        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-bold flex items-center space-x-2">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          <span>{uploadSuccessMsg}</span>
                        </div>
                      )}

                      {uploadErrors.length > 0 && (
                        <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs space-y-1">
                          <div className="flex items-center space-x-1.5 font-bold">
                            <AlertCircle className="w-4 h-4 text-rose-600" />
                            <span>Validation Issues Found ({uploadErrors.length}):</span>
                          </div>
                          <ul className="list-disc list-inside text-[11px] text-rose-700 max-h-36 overflow-y-auto space-y-0.5">
                            {uploadErrors.slice(0, 10).map((errItem, idx) => (
                              <li key={idx}>{errItem.row > 0 ? `Row ${errItem.row}: ` : ''}{errItem.reason}</li>
                            ))}
                            {uploadErrors.length > 10 && (
                              <li className="font-semibold">...and {uploadErrors.length - 10} more row issue(s).</li>
                            )}
                          </ul>
                        </div>
                      )}

                      {uploadPreview && uploadPreview.length > 0 && uploadSummary && (
                        <div className="space-y-3 pt-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-bold text-slate-700">
                                {driveSyncProgress
                                  ? driveSyncProgress
                                  : uploadSummary.mode === 'pdf'
                                  ? `Extracted ${uploadSummary.validCount} PDF questions ready to save & attach`
                                  : `Ready to attach: ${uploadSummary.validCount} new + ${uploadSummary.existingMatchCount} existing bank questions (of ${uploadSummary.totalRows} rows)`}
                              </span>
                              <button
                                type="button"
                                onClick={() => setShowUploadPreviewList((v) => !v)}
                                className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-[11px] font-bold text-indigo-700 flex items-center gap-1 cursor-pointer"
                              >
                                <ImageIcon className="w-3.5 h-3.5" />
                                <span>{showUploadPreviewList ? 'Hide Q & Option Images Editor' : 'Attach Q / Option A–D Images'}</span>
                              </button>
                            </div>
                            <button
                              type="button"
                              disabled={uploadImporting}
                              onClick={handleCommitUploadToExam}
                              className="min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold flex items-center space-x-1.5 shadow-xs transition cursor-pointer whitespace-nowrap"
                            >
                              {uploadImporting ? (
                                <span>{driveSyncProgress ? 'Uploading Diagrams...' : 'Importing...'}</span>
                              ) : (
                                <>
                                  <Check className="w-4 h-4 shrink-0" />
                                  <span>Upload &amp; Attach to Exam</span>
                                </>
                              )}
                            </button>
                          </div>

                          {showUploadPreviewList && (
                            <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100 max-h-96 overflow-y-auto">
                              {uploadPreview.map((row, rIdx) => {
                                const isOpen = uploadPreviewOpenIdx === rIdx;
                                const optImgCount = [
                                  row.option_a_image_url,
                                  row.option_b_image_url,
                                  row.option_c_image_url,
                                  row.option_d_image_url,
                                ].filter(Boolean).length;
                                const updateUploadRowField = (field: string, value: string) => {
                                  setUploadPreview((prev) =>
                                    prev ? prev.map((r, i) => (i === rIdx ? { ...r, [field]: value } : r)) : prev
                                  );
                                  if (uploadSummary.mode === 'pdf' && uploadSummary.pdfQuestions) {
                                    setUploadSummary((prev) =>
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
                                return (
                                  <div key={rIdx} className="p-3 space-y-2 text-xs">
                                    <div className="flex items-center justify-between gap-2">
                                      <p className="font-semibold text-slate-800 truncate flex-1">
                                        <span className="font-mono text-slate-400 mr-1.5">#{rIdx + 1}</span>
                                        {row.question_en || row.question || row.question_hi || 'Diagram Question'}
                                      </p>
                                      <button
                                        type="button"
                                        onClick={() => setUploadPreviewOpenIdx(isOpen ? null : rIdx)}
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
                                          onChange={(url) => updateUploadRowField('image_url', url)}
                                          examName={name.trim() || undefined}
                                          subjectName={subjects.find((s) => s.id === subjectId)?.name}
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
                                                    updateUploadRowField(imgKey, url);
                                                    if (url && row[txtKey] === `Option ${ltr}`) {
                                                      updateUploadRowField(txtKey, '');
                                                    }
                                                  }}
                                                  examName={name.trim() || undefined}
                                                  subjectName={subjects.find((s) => s.id === subjectId)?.name}
                                                />
                                                <input
                                                  type="text"
                                                  value={row[txtKey] ?? ''}
                                                  onChange={(e) => updateUploadRowField(txtKey, e.target.value)}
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

                  {questionSourceTab === 'create' && (
                    <div className="space-y-4">
                      <form onSubmit={handleQuickAddQuestion} className="bg-slate-50 p-3.5 sm:p-5 rounded-2xl border border-slate-200 space-y-4 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
                          <div>
                            <h4 className="font-extrabold text-slate-900 text-sm flex items-center space-x-2">
                              <Languages className="w-4 h-4 text-indigo-600" />
                              <span>Quick Add Question (Instant Creation)</span>
                            </h4>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              Create a question on the fly and immediately attach it to this CBT exam.
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-1 bg-white p-1 rounded-xl border border-slate-200 shadow-2xs max-w-full">
                            <button
                              type="button"
                              onClick={() => setQuickLanguageMode('bilingual')}
                              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center space-x-1.5 cursor-pointer ${
                                quickLanguageMode === 'bilingual'
                                  ? 'bg-indigo-600 text-white shadow-xs'
                                  : 'text-slate-600 hover:text-slate-900'
                              }`}
                            >
                              <Globe className="w-3.5 h-3.5" />
                              <span>Bilingual (English + Hindi)</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setQuickLanguageMode('en')}
                              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                                quickLanguageMode === 'en'
                                  ? 'bg-indigo-600 text-white shadow-xs'
                                  : 'text-slate-600 hover:text-slate-900'
                              }`}
                            >
                              <span>English Only</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setQuickLanguageMode('hi')}
                              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                                quickLanguageMode === 'hi'
                                  ? 'bg-indigo-600 text-white shadow-xs'
                                  : 'text-slate-600 hover:text-slate-900'
                              }`}
                            >
                              <span>Hindi Only</span>
                            </button>
                          </div>
                        </div>

                        {quickQSuccess && (
                          <div className="p-4 bg-emerald-50 border border-emerald-300 text-emerald-900 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs">
                            <div className="flex items-center space-x-2.5">
                              <div className="w-8 h-8 rounded-full bg-emerald-200 flex items-center justify-center shrink-0">
                                <CheckCircle2 className="w-5 h-5 text-emerald-700" />
                              </div>
                              <div>
                                <span className="font-black text-xs text-emerald-950 block">
                                  {quickQSuccess}
                                </span>
                                <span className="text-[11px] text-emerald-700">
                                  Total {selectedQuestionIds.length} questions attached to this exam. Continue adding below or finalize.
                                </span>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setCurrentStep('review')}
                              className="px-3.5 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold transition flex items-center space-x-1 cursor-pointer shrink-0"
                            >
                              <span>Review All ({selectedQuestionIds.length})</span>
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}

                        <div className="space-y-2">
                          {quickLanguageMode === 'bilingual' ? (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-2xs space-y-1">
                                <div className="flex items-center justify-between">
                                  <label className="block font-bold text-slate-800 text-[11px]">
                                    Question Statement (English)
                                  </label>
                                  <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-bold text-[9px] uppercase tracking-wider">
                                    English
                                  </span>
                                </div>
                                <textarea
                                  rows={3}
                                  value={quickQEn}
                                  onChange={(e) => setQuickQEn(e.target.value)}
                                  placeholder="Type English question statement here (optional if diagram-only)..."
                                  className="w-full p-2.5 border border-slate-200 rounded-lg text-xs focus:ring-2 focus:ring-indigo-500 outline-hidden bg-slate-50/50 focus:bg-white"
                                />
                              </div>

                              <div className="bg-white p-3 rounded-xl border border-amber-200 shadow-2xs space-y-1">
                                <div className="flex items-center justify-between">
                                  <label className="block font-bold text-slate-800 text-[11px]">
                                    Question Statement (Hindi Translation)
                                  </label>
                                  <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-bold text-[9px] uppercase tracking-wider">
                                    Hindi
                                  </span>
                                </div>
                                <textarea
                                  rows={3}
                                  value={quickQHi}
                                  onChange={(e) => setQuickQHi(e.target.value)}
                                  placeholder="Enter question in Hindi (optional)..."
                                  className="w-full p-2.5 border border-amber-200 rounded-lg text-xs focus:ring-2 focus:ring-amber-500 outline-hidden bg-amber-50/20 focus:bg-white"
                                />
                              </div>
                            </div>
                          ) : quickLanguageMode === 'en' ? (
                            <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs space-y-1">
                              <label className="block font-bold text-slate-800 text-xs">
                                Question Statement (English)
                              </label>
                              <textarea
                                rows={3}
                                value={quickQEn}
                                onChange={(e) => setQuickQEn(e.target.value)}
                                placeholder="Type English question statement here (optional if diagram-only)..."
                                className="w-full p-2.5 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-indigo-500 outline-hidden"
                              />
                            </div>
                          ) : (
                            <div className="bg-white p-3.5 rounded-xl border border-amber-200 shadow-2xs space-y-1">
                              <label className="block font-bold text-slate-800 text-xs">
                                Question Statement (Hindi)
                              </label>
                              <textarea
                                rows={3}
                                value={quickQHi}
                                onChange={(e) => setQuickQHi(e.target.value)}
                                placeholder="Enter question in Hindi (optional if diagram-only)..."
                                className="w-full p-2.5 border border-amber-300 rounded-lg text-xs focus:ring-2 focus:ring-amber-500 outline-hidden"
                              />
                            </div>
                          )}
                        </div>

                        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                            <span className="font-bold text-slate-800 text-xs uppercase tracking-wider">
                              Answer Options (A, B, C, D) &amp; Correct Key
                            </span>
                            <span className="text-[11px] text-slate-500 font-medium">
                              Enter text, upload an image (image-only allowed), or both
                            </span>
                          </div>

                          {(['A', 'B', 'C', 'D'] as const).map((letter) => {
                            const enVal =
                              letter === 'A' ? quickOptAEn : letter === 'B' ? quickOptBEn : letter === 'C' ? quickOptCEn : quickOptDEn;
                            const setEnVal =
                              letter === 'A' ? setQuickOptAEn : letter === 'B' ? setQuickOptBEn : letter === 'C' ? setQuickOptCEn : setQuickOptDEn;
                            const hiVal =
                              letter === 'A' ? quickOptAHi : letter === 'B' ? quickOptBHi : letter === 'C' ? quickOptCHi : quickOptDHi;
                            const setHiVal =
                              letter === 'A' ? setQuickOptAHi : letter === 'B' ? setQuickOptBHi : letter === 'C' ? setQuickOptCHi : setQuickOptDHi;
                            const optImgVal =
                              letter === 'A' ? quickOptAImageUrl : letter === 'B' ? quickOptBImageUrl : letter === 'C' ? quickOptCImageUrl : quickOptDImageUrl;
                            const setOptImgVal =
                              letter === 'A' ? setQuickOptAImageUrl : letter === 'B' ? setQuickOptBImageUrl : letter === 'C' ? setQuickOptCImageUrl : setQuickOptDImageUrl;
                            const isCorrect = quickCorrect === letter;
                            const isImgOpen = quickInlineOptImgLetter === letter || Boolean(optImgVal);
                            const quickExamName = name.trim() || undefined;
                            const quickSubName = subjects.find((s) => s.id === (quickSubjectId || subjectId))?.name;

                            return (
                              <div
                                key={letter}
                                className={`p-3 rounded-xl border transition space-y-2.5 ${
                                  isCorrect
                                    ? 'bg-emerald-50/60 border-emerald-300 ring-1 ring-emerald-300'
                                    : 'bg-slate-50/50 border-slate-200 hover:border-slate-300'
                                }`}
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center space-x-2">
                                    <span className={`w-6 h-6 rounded-lg flex items-center justify-center font-black text-xs ${
                                      isCorrect ? 'bg-emerald-600 text-white shadow-xs' : 'bg-slate-200 text-slate-700'
                                    }`}>
                                      {letter}
                                    </span>
                                    <span className="font-bold text-slate-800 text-xs">Option {letter}</span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setQuickInlineOptImgLetter(quickInlineOptImgLetter === letter ? null : letter)
                                      }
                                      className={`inline-flex items-center space-x-1 px-2 py-0.5 rounded-md border text-[10px] font-bold cursor-pointer ${
                                        optImgVal
                                          ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                          : 'bg-white border-indigo-200 text-indigo-700 hover:bg-indigo-50'
                                      }`}
                                    >
                                      <ImageIcon className="w-3 h-3" />
                                      <span>{optImgVal ? 'Image Added' : isImgOpen ? 'Hide Image' : '+ Option Image'}</span>
                                    </button>
                                  </div>

                                  <label className="flex items-center space-x-1.5 cursor-pointer bg-white px-2.5 py-1 rounded-lg border border-slate-200 shadow-2xs hover:bg-slate-50">
                                    <input
                                      type="radio"
                                      name="quickCorrectAnswer"
                                      checked={isCorrect}
                                      onChange={() => setQuickCorrect(letter)}
                                      className="w-3.5 h-3.5 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                                    />
                                    <span className={`text-[11px] font-bold ${isCorrect ? 'text-emerald-700' : 'text-slate-600'}`}>
                                      {isCorrect ? 'Correct Answer' : 'Mark as Correct'}
                                    </span>
                                  </label>
                                </div>

                                {quickLanguageMode === 'bilingual' ? (
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                    <input
                                      type="text"
                                      value={enVal}
                                      onChange={(e) => setEnVal(e.target.value)}
                                      placeholder={`Option ${letter} English (optional if image uploaded)`}
                                      className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white focus:ring-2 focus:ring-indigo-500 outline-hidden"
                                    />
                                    <input
                                      type="text"
                                      value={hiVal}
                                      onChange={(e) => setHiVal(e.target.value)}
                                      placeholder={`Option ${letter} Hindi (optional)`}
                                      className="w-full px-3 py-1.5 border border-amber-300 rounded-lg text-xs bg-white focus:ring-2 focus:ring-amber-500 outline-hidden"
                                    />
                                  </div>
                                ) : quickLanguageMode === 'en' ? (
                                  <input
                                    type="text"
                                    value={enVal}
                                    onChange={(e) => setEnVal(e.target.value)}
                                    placeholder={`Option ${letter} English (optional if image uploaded)`}
                                    className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white focus:ring-2 focus:ring-indigo-500 outline-hidden"
                                  />
                                ) : (
                                  <input
                                    type="text"
                                    value={hiVal}
                                    onChange={(e) => setHiVal(e.target.value)}
                                    placeholder={`Option ${letter} Hindi (optional if image uploaded)`}
                                    className="w-full px-3 py-1.5 border border-amber-300 rounded-lg text-xs bg-white focus:ring-2 focus:ring-amber-500 outline-hidden"
                                  />
                                )}

                                {isImgOpen && (
                                  <div className="pt-1">
                                    <DriveImageUploader
                                      compact
                                      label={`Option ${letter} Image / Diagram (Image-only option supported)`}
                                      value={optImgVal}
                                      onChange={setOptImgVal}
                                      examName={quickExamName}
                                      subjectName={quickSubName}
                                    />
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 bg-white p-3.5 rounded-xl border border-slate-200">
                          <div>
                            <label className="block font-bold text-slate-700 text-[11px] mb-1">Subject *</label>
                            <select
                              value={quickSubjectId || subjectId || subjects[0]?.id}
                              onChange={(e) => setQuickSubjectId(e.target.value)}
                              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-medium text-xs"
                            >
                              {subjects.map((s) => (
                                <option key={s.id} value={s.id}>{s.name}</option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label className="block font-bold text-slate-700 text-[11px] mb-1">Difficulty</label>
                            <select
                              value={quickDifficulty}
                              onChange={(e) => setQuickDifficulty(e.target.value as 'easy' | 'medium' | 'hard')}
                              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-medium text-xs"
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
                              value={quickMarks}
                              onChange={(e) => setQuickMarks(e.target.value)}
                              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-medium text-xs"
                            />
                          </div>

                          <div>
                            <label className="block font-bold text-slate-700 text-[11px] mb-1">Negative Marks (-)</label>
                            <input
                              type="number"
                              step="0.05"
                              value={quickNegMarks}
                              onChange={(e) => setQuickNegMarks(e.target.value)}
                              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-medium text-xs"
                            />
                          </div>
                        </div>

                        <div className="bg-white p-3.5 rounded-xl border border-slate-200 space-y-2">
                          <label className="block font-bold text-slate-800 text-xs">
                            Explanation & Solution <span className="text-slate-400 font-normal">(Optional)</span>
                          </label>
                          {quickLanguageMode === 'bilingual' ? (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <input
                                type="text"
                                value={quickExplanationEn}
                                onChange={(e) => setQuickExplanationEn(e.target.value)}
                                placeholder="Explanation in English..."
                                className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
                              />
                              <input
                                type="text"
                                value={quickExplanationHi}
                                onChange={(e) => setQuickExplanationHi(e.target.value)}
                                placeholder="Explanation in Hindi..."
                                className="w-full px-3 py-1.5 border border-amber-300 rounded-lg text-xs bg-white"
                              />
                            </div>
                          ) : quickLanguageMode === 'en' ? (
                            <input
                              type="text"
                              value={quickExplanationEn}
                              onChange={(e) => setQuickExplanationEn(e.target.value)}
                              placeholder="Explanation in English..."
                              className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
                            />
                          ) : (
                            <input
                              type="text"
                              value={quickExplanationHi}
                              onChange={(e) => setQuickExplanationHi(e.target.value)}
                              placeholder="Explanation in Hindi..."
                              className="w-full px-3 py-1.5 border border-amber-300 rounded-lg text-xs bg-white"
                            />
                          )}
                        </div>

                        <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-4 shadow-2xs">
                          {(() => {
                            const quickExamName = name.trim() || undefined;
                            const quickSubName = subjects.find((s) => s.id === (quickSubjectId || subjectId))?.name;
                            return (
                              <>
                                <DriveImageUploader
                                  label="Question Diagram / Image (Auto-Save to Gmail Drive)"
                                  value={quickImageUrl}
                                  onChange={setQuickImageUrl}
                                  examName={quickExamName}
                                  subjectName={quickSubName}
                                />

                                <div className="pt-2 border-t border-slate-100">
                                  <button
                                    type="button"
                                    onClick={() => setShowQuickOptionImages(!showQuickOptionImages)}
                                    className="w-full py-2.5 px-3 rounded-xl bg-slate-50 border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold flex items-center justify-between transition cursor-pointer"
                                  >
                                    <span className="flex items-center space-x-2">
                                      <ImageIcon className="w-4 h-4 text-indigo-600" />
                                      <span>Option Choice Diagrams (A, B, C, D)</span>
                                    </span>
                                    {showQuickOptionImages ? (
                                      <ChevronUp className="w-4 h-4 text-slate-500" />
                                    ) : (
                                      <ChevronDown className="w-4 h-4 text-slate-500" />
                                    )}
                                  </button>

                                  {showQuickOptionImages && (
                                    <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-4 p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                                      <DriveImageUploader
                                        label="Option A Diagram"
                                        value={quickOptAImageUrl}
                                        onChange={setQuickOptAImageUrl}
                                        compact
                                        examName={quickExamName}
                                        subjectName={quickSubName}
                                      />
                                      <DriveImageUploader
                                        label="Option B Diagram"
                                        value={quickOptBImageUrl}
                                        onChange={setQuickOptBImageUrl}
                                        compact
                                        examName={quickExamName}
                                        subjectName={quickSubName}
                                      />
                                      <DriveImageUploader
                                        label="Option C Diagram"
                                        value={quickOptCImageUrl}
                                        onChange={setQuickOptCImageUrl}
                                        compact
                                        examName={quickExamName}
                                        subjectName={quickSubName}
                                      />
                                      <DriveImageUploader
                                        label="Option D Diagram"
                                        value={quickOptDImageUrl}
                                        onChange={setQuickOptDImageUrl}
                                        compact
                                        examName={quickExamName}
                                        subjectName={quickSubName}
                                      />
                                    </div>
                                  )}
                                </div>
                              </>
                            );
                          })()}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200">
                          <span className="text-[11px] text-slate-500 font-medium">
                            {quickLanguageMode === 'bilingual'
                              ? 'Questions will be stored with English & Hindi translations.'
                              : quickLanguageMode === 'hi'
                              ? 'Question will be stored with Hindi content.'
                              : 'Question will be stored with English content.'}
                          </span>

                          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                            <button
                              type="button"
                              disabled={creatingQuickQ}
                              onClick={(e) => handleQuickAddQuestion(e, 'review')}
                              className="w-full sm:w-auto justify-center min-h-[44px] px-4 py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold text-xs flex items-center space-x-1.5 transition cursor-pointer whitespace-nowrap disabled:opacity-50 shadow-2xs"
                            >
                              <span>Save &amp; Review</span>
                              <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                            </button>

                            <button
                              type="submit"
                              disabled={creatingQuickQ}
                              onClick={(e) => handleQuickAddQuestion(e, 'next')}
                              className="w-full sm:w-auto justify-center min-h-[44px] px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center space-x-2 shadow-xs transition cursor-pointer whitespace-nowrap disabled:opacity-50"
                            >
                              <Plus className="w-4 h-4 shrink-0" />
                              <span>{creatingQuickQ ? 'Saving Question...' : 'Save & Add Next'}</span>
                            </button>
                          </div>
                        </div>
                      </form>

                      {selectedQuestionsList.length > 0 && (
                        <div className="mt-6 bg-slate-50/90 border border-slate-200 rounded-2xl p-4 space-y-3">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center space-x-2">
                              <span className="w-6 h-6 rounded-lg bg-indigo-600 text-white text-xs font-black flex items-center justify-center">
                                {selectedQuestionsList.length}
                              </span>
                              <h4 className="text-xs font-black text-slate-800 uppercase tracking-wide">
                                Questions Added to this Exam ({selectedQuestionsList.length})
                              </h4>
                            </div>
                            <button
                              type="button"
                              onClick={() => setCurrentStep('review')}
                              className="text-xs text-indigo-600 hover:text-indigo-800 font-bold hover:underline flex items-center space-x-1 cursor-pointer"
                            >
                              <span>Proceed to Review & Finalize Exam</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <div className="max-h-64 overflow-y-auto space-y-2 pr-1">
                            {selectedQuestionsList.map((q, idx) => (
                              <div
                                key={q.id}
                                className="p-3 bg-white border border-slate-200 rounded-xl flex items-start justify-between space-x-3 text-xs shadow-2xs hover:border-slate-300 transition"
                              >
                                <div className="flex items-start space-x-2.5 flex-1 min-w-0">
                                  <span className="font-black text-slate-700 bg-slate-100 px-2 py-0.5 rounded text-[11px] shrink-0">
                                    Q{idx + 1}
                                  </span>
                                  <div className="flex-1 min-w-0">
                                    <p className="font-semibold text-slate-800 truncate">
                                      {q.question_hi || q.question_en}
                                    </p>
                                    <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500 mt-1">
                                      <span className="text-indigo-700 font-bold bg-indigo-50 px-1.5 py-0.2 rounded border border-indigo-100">
                                        {q.subject_name || 'Subject'}
                                      </span>
                                      <span>• Correct: <strong className="text-emerald-700 font-bold">Option {q.correct_answer}</strong></span>
                                      <span>• +{q.marks} Marks</span>
                                      {q.image_url && <span>• Has Diagram</span>}
                                    </div>
                                  </div>
                                </div>

                                <button
                                  type="button"
                                  onClick={() => handleToggleQuestion(q.id)}
                                  className="text-rose-500 hover:text-rose-700 p-1.5 rounded-lg hover:bg-rose-50 transition shrink-0 cursor-pointer"
                                  title="Remove question from this exam"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {currentStep === 'review' && (
                <div className="space-y-4">
                  <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
                    <div>
                      <span className="text-slate-500 block text-[11px]">Exam Title</span>
                      <span className="font-bold text-slate-900">{name || 'Untitled Exam'}</span>
                    </div>

                    <div>
                      <span className="text-slate-500 block text-[11px]">Discipline</span>
                      <span className="font-bold text-blue-700">
                        {subjects.find((s) => s.id === subjectId)?.name || 'Multi-Subject Mock'}
                      </span>
                    </div>

                    <div>
                      <span className="text-slate-500 block text-[11px]">Duration &amp; Penalty</span>
                      <span className="font-bold text-slate-900">
                        {duration} Mins · -{negativeMarks} Neg
                      </span>
                    </div>

                    <div>
                      <span className="text-slate-500 block text-[11px]">Attached Questions</span>
                      <span className="font-bold text-emerald-700 text-sm">
                        {selectedQuestionsList.length} Qs ({selectedTotalMarks} Marks)
                      </span>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
                      <div>
                        <h4 className="font-display font-bold text-sm text-slate-900 flex items-center space-x-2">
                          <Layers className="w-4 h-4 text-blue-600" />
                          <span>Review &amp; Arrange Questions ({selectedQuestionsList.length})</span>
                        </h4>
                        <p className="text-[11px] text-slate-500">
                          Reorder questions and subject sections to control the exact sequence students see in the exam.
                        </p>
                      </div>

                      {selectedQuestionsList.length > 0 && (
                        <button
                          type="button"
                          onClick={handleAutoGroupBySubject}
                          className="min-h-[40px] px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-bold transition flex items-center space-x-1.5 shadow-2xs cursor-pointer whitespace-nowrap"
                          title="Group all questions by subject contiguously"
                        >
                          <Sparkles className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                          <span>Auto-Group by Subject</span>
                        </button>
                      )}
                    </div>

                    {selectedQuestionsList.length === 0 ? (
                      <div className="bg-slate-50 p-8 rounded-2xl border border-slate-200 text-center space-y-2">
                        <AlertTriangle className="w-8 h-8 text-amber-500 mx-auto" />
                        <p className="text-xs font-bold text-slate-700">No questions selected yet!</p>
                        <p className="text-[11px] text-slate-500">
                          Go back to Step 2 to select questions from the bank, upload CSV, or create questions.
                        </p>
                        <button
                          type="button"
                          onClick={() => setCurrentStep('questions')}
                          className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-bold mt-2 cursor-pointer"
                        >
                          Go to Step 2: Add Questions
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none pb-1 flex-nowrap">
                          <button
                            type="button"
                            onClick={() => setReviewSubjectFilter('all')}
                            className={`min-h-[32px] px-3 py-1 rounded-lg text-xs font-bold transition shrink-0 whitespace-nowrap cursor-pointer flex items-center space-x-1.5 ${
                              reviewSubjectFilter === 'all'
                                ? 'bg-slate-900 text-white shadow-xs'
                                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                            }`}
                          >
                            <span>All Questions ({selectedQuestionsList.length})</span>
                          </button>

                          {selectedSubjectSummary.map((sec, secIdx) => {
                            const isSelected = reviewSubjectFilter === sec.id;
                            return (
                              <div key={sec.id} className="flex items-center shrink-0">
                                <button
                                  type="button"
                                  onClick={() => setReviewSubjectFilter(sec.id)}
                                  className={`min-h-[32px] px-3 py-1 rounded-lg text-xs font-bold transition shrink-0 whitespace-nowrap cursor-pointer flex items-center space-x-1.5 ${
                                    isSelected
                                      ? 'bg-indigo-600 text-white shadow-xs'
                                      : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  <span>{sec.name}</span>
                                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                                    isSelected ? 'bg-indigo-700 text-white' : 'bg-slate-100 text-slate-600'
                                  }`}>
                                    {sec.count} Qs
                                  </span>
                                </button>

                                <div className="flex items-center ml-1 space-x-0.5">
                                  <button
                                    type="button"
                                    disabled={secIdx === 0}
                                    onClick={() => handleMoveSubjectSection(sec.id, 'up')}
                                    className="p-1 text-slate-400 hover:text-slate-800 disabled:opacity-20 hover:bg-slate-100 rounded cursor-pointer"
                                    title={`Move ${sec.name} section earlier in exam`}
                                  >
                                    <ChevronLeft className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={secIdx === selectedSubjectSummary.length - 1}
                                    onClick={() => handleMoveSubjectSection(sec.id, 'down')}
                                    className="p-1 text-slate-400 hover:text-slate-800 disabled:opacity-20 hover:bg-slate-100 rounded cursor-pointer"
                                    title={`Move ${sec.name} section later in exam`}
                                  >
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-[360px] overflow-y-auto bg-slate-50/30">
                          {filteredReviewQuestions.map((q) => {
                            const globalIndex = selectedQuestionIds.indexOf(q.id);
                            const qSubject = q.subject_id || 'general';
                            const sameSubjectQs = selectedQuestionsList.filter((item) => (item.subject_id || 'general') === qSubject);
                            const subjectPos = sameSubjectQs.findIndex((item) => item.id === q.id) + 1;

                            return (
                              <div
                                key={q.id}
                                className="p-3 bg-white hover:bg-slate-50/70 transition flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 sm:gap-3 text-xs"
                              >
                                <div className="flex items-center space-x-2.5 min-w-0 flex-1">
                                  <div className="flex flex-col items-center shrink-0">
                                    <span className="w-6 h-6 rounded-lg bg-slate-900 text-white flex items-center justify-center text-[10px] font-black">
                                      {globalIndex + 1}
                                    </span>
                                  </div>

                                  <div className="min-w-0 flex-1 space-y-0.5">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="font-mono text-[10px] text-slate-400 font-bold">
                                        #{q.question_id_code}
                                      </span>
                                      <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200 text-[10px] font-bold">
                                        {q.subject_name || subjects.find((s) => s.id === q.subject_id)?.name || 'General'}
                                      </span>
                                      <span className="text-[10px] text-slate-400 font-semibold">
                                        (Section #{subjectPos} of {sameSubjectQs.length})
                                      </span>
                                      <span className="px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                                        Ans: {q.correct_answer}
                                      </span>
                                      {q.image_url && (
                                        <span className="px-1.5 py-0.2 rounded bg-amber-50 text-amber-800 border border-amber-200 font-bold text-[10px] flex items-center space-x-1">
                                          <ImageIcon className="w-2.5 h-2.5" />
                                          <span>Diagram</span>
                                        </span>
                                      )}
                                    </div>
                                    <p className="font-semibold text-slate-900 truncate max-w-xl">
                                      {q.question_en || q.question_hi}
                                    </p>
                                  </div>
                                </div>

                                <div className="flex items-center space-x-1 shrink-0">
                                  <button
                                    type="button"
                                    disabled={globalIndex === 0}
                                    onClick={() => moveQuestionToTop(globalIndex)}
                                    className="p-1.5 text-slate-500 hover:text-indigo-700 hover:bg-indigo-50 rounded-lg disabled:opacity-20 cursor-pointer text-[10px] font-bold"
                                    title="Move to Very Top"
                                  >
                                    Top
                                  </button>

                                  <button
                                    type="button"
                                    disabled={globalIndex === 0}
                                    onClick={() => moveQuestionUp(globalIndex)}
                                    className="p-1.5 text-slate-600 hover:text-indigo-700 hover:bg-indigo-50 rounded-lg disabled:opacity-20 cursor-pointer"
                                    title="Move Question Up"
                                  >
                                    <ArrowUp className="w-3.5 h-3.5" />
                                  </button>

                                  <button
                                    type="button"
                                    disabled={globalIndex === selectedQuestionIds.length - 1}
                                    onClick={() => moveQuestionDown(globalIndex)}
                                    className="p-1.5 text-slate-600 hover:text-indigo-700 hover:bg-indigo-50 rounded-lg disabled:opacity-20 cursor-pointer"
                                    title="Move Question Down"
                                  >
                                    <ArrowDown className="w-3.5 h-3.5" />
                                  </button>

                                  <button
                                    type="button"
                                    disabled={globalIndex === selectedQuestionIds.length - 1}
                                    onClick={() => moveQuestionToBottom(globalIndex)}
                                    className="p-1.5 text-slate-500 hover:text-indigo-700 hover:bg-indigo-50 rounded-lg disabled:opacity-20 cursor-pointer text-[10px] font-bold"
                                    title="Move to Very Bottom"
                                  >
                                    End
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => handleToggleQuestion(q.id)}
                                    className="text-rose-500 hover:text-rose-700 p-1.5 rounded-lg hover:bg-rose-50 cursor-pointer"
                                    title="Remove from exam"
                                  >
                                    <X className="w-4 h-4" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="p-3 sm:p-4 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 shrink-0 pb-safe">
              <div>
                {currentStep === 'questions' && (
                  <button
                    type="button"
                    onClick={() => setCurrentStep('settings')}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-bold hover:bg-slate-100 flex items-center space-x-1 cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>Back to Settings</span>
                  </button>
                )}
                {currentStep === 'review' && (
                  <button
                    type="button"
                    onClick={() => setCurrentStep('questions')}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-bold hover:bg-slate-100 flex items-center space-x-1 cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>Back to Questions</span>
                  </button>
                )}
              </div>

              <div className="flex items-center space-x-2 ml-auto">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-xs font-bold hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>

                {currentStep === 'settings' && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!name.trim()) {
                        setModalError('Please enter an exam title first.');
                        return;
                      }
                      setModalError(null);
                      setCurrentStep('questions');
                    }}
                    className="min-h-[44px] px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center space-x-1 shadow-xs cursor-pointer"
                  >
                    <span>Next: Add Questions</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                )}

                {currentStep === 'questions' && (
                  <button
                    type="button"
                    onClick={() => setCurrentStep('review')}
                    className="min-h-[44px] px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center space-x-1 shadow-xs cursor-pointer"
                  >
                    <span>Next: Review & Finalize</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                )}

                {currentStep === 'review' && (
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={handleFinalSaveExam}
                    className="min-h-[44px] px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center space-x-1.5 shadow-md transition cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{isSaving ? 'Saving...' : isEditing ? 'Update & Save Exam' : 'Publish & Launch Exam'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* QUICK NEW SUBJECT MODAL */}
      {showNewSubjectModal && (
        <div className="fixed inset-0 z-60 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl p-4 sm:p-6">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 mb-4">
              <h4 className="font-bold text-sm text-slate-900 flex items-center space-x-2">
                <Tag className="w-4 h-4 text-indigo-600" />
                <span>Create New Exam Subject</span>
              </h4>
              <button
                type="button"
                onClick={() => setShowNewSubjectModal(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {newSubjectError && (
              <div className="mb-3 p-2.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-xs font-bold flex items-center space-x-1.5">
                <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                <span>{newSubjectError}</span>
              </div>
            )}

            <form onSubmit={handleCreateNewSubject} className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Subject Name *</label>
                <input
                  type="text"
                  required
                  value={newSubName}
                  onChange={(e) => setNewSubName(e.target.value)}
                  placeholder="e.g. Current Affairs & Economics"
                  className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Subject Code (Optional)</label>
                <input
                  type="text"
                  value={newSubCode}
                  onChange={(e) => setNewSubCode(e.target.value)}
                  placeholder="e.g. CA-2026"
                  className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs uppercase"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Description (Optional)</label>
                <textarea
                  rows={2}
                  value={newSubDesc}
                  onChange={(e) => setNewSubDesc(e.target.value)}
                  placeholder="Short syllabus overview..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                />
              </div>

              <div className="flex justify-end space-x-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewSubjectModal(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-xs font-bold hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingSub}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
                >
                  {creatingSub ? 'Creating...' : 'Create Subject'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showManualBuilder && (
        <ManualExamBuilder
          initialExam={manualBuilderExam}
          onClose={() => {
            setShowManualBuilder(false);
            setManualBuilderExam(null);
          }}
          onSaved={() => {
            loadInitialData();
          }}
        />
      )}

      {scheduleModalExam && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <div className="flex items-center space-x-2">
                <CalendarClock className="w-5 h-5 text-amber-600" />
                <h3 className="font-bold text-slate-900 text-sm">Schedule Exam Opening</h3>
              </div>
              <button
                type="button"
                onClick={() => setScheduleModalExam(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-600">
                Set the exact date &amp; time when <strong className="text-slate-900">{scheduleModalExam.name}</strong> will automatically open for students.
              </p>
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Opening Date
                  </label>
                  <input
                    type="date"
                    value={scheduleDate}
                    onChange={(e) => setScheduleDate(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-amber-500 focus:border-amber-500 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Opening Time (12-Hour Format)
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <span className="block text-[10px] font-semibold text-slate-500 mb-1 uppercase">Hour</span>
                      <select
                        value={scheduleHour12}
                        onChange={(e) => setScheduleHour12(e.target.value)}
                        className="w-full px-2.5 py-2.5 rounded-xl border border-slate-300 text-sm font-bold text-slate-900 bg-white focus:ring-2 focus:ring-amber-500 focus:border-amber-500 outline-none"
                      >
                        {Array.from({ length: 12 }, (_, idx) => {
                          const val = String(idx + 1).padStart(2, '0');
                          return (
                            <option key={val} value={val}>
                              {val}
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <div>
                      <span className="block text-[10px] font-semibold text-slate-500 mb-1 uppercase">Minute</span>
                      <select
                        value={scheduleMinute}
                        onChange={(e) => setScheduleMinute(e.target.value)}
                        className="w-full px-2.5 py-2.5 rounded-xl border border-slate-300 text-sm font-bold text-slate-900 bg-white focus:ring-2 focus:ring-amber-500 focus:border-amber-500 outline-none"
                      >
                        {Array.from({ length: 60 }, (_, idx) => {
                          const val = String(idx).padStart(2, '0');
                          return (
                            <option key={val} value={val}>
                              {val}
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <div>
                      <span className="block text-[10px] font-semibold text-slate-500 mb-1 uppercase">AM / PM</span>
                      <div className="grid grid-cols-2 rounded-xl border border-slate-300 overflow-hidden bg-slate-50 h-[42px]">
                        <button
                          type="button"
                          onClick={() => setSchedulePeriod('AM')}
                          className={`text-xs font-extrabold transition cursor-pointer ${
                            schedulePeriod === 'AM'
                              ? 'bg-amber-600 text-white'
                              : 'text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          AM
                        </button>
                        <button
                          type="button"
                          onClick={() => setSchedulePeriod('PM')}
                          className={`text-xs font-extrabold transition cursor-pointer ${
                            schedulePeriod === 'PM'
                              ? 'bg-amber-600 text-white'
                              : 'text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          PM
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                {getScheduledDateObject() && (
                  <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center justify-between">
                    <span className="font-semibold">Selected Opening Time:</span>
                    <span className="font-extrabold">
                      {getScheduledDateObject()!.toLocaleString('en-IN', {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                        hour12: true,
                      })}
                    </span>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  disabled={savingSchedule}
                  onClick={() => handleSaveExamSchedule('live')}
                  className="px-3.5 py-2.5 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold cursor-pointer"
                >
                  Open Live Now
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setScheduleModalExam(null)}
                    className="px-3.5 py-2.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 text-xs font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={savingSchedule || !getScheduledDateObject()}
                    onClick={() => handleSaveExamSchedule('scheduled')}
                    className="px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {savingSchedule ? 'Saving...' : 'Save Schedule'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={Boolean(examToDelete)}
        title="Delete Examination"
        message={`Are you sure you want to permanently delete "${examToDelete?.name}"? All assigned question links, student attempts, and results for this exam will also be removed.`}
        confirmText="Yes, Delete Exam"
        loading={isDeletingExam}
        onConfirm={confirmDeleteExam}
        onCancel={() => setExamToDelete(null)}
      />
    </div>
  );
};
