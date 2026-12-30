import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import { Exam, Subject, Topic, Question } from '../../types';
import { DriveImageUploader } from '../common/DriveImageUploader';
import { SafeImage } from '../common/SafeImage';
import { ConfirmModal } from '../common/ConfirmModal';
import { syncQuestionsAndExamToFirestore } from '../../lib/firestoreSync';
import {
  googleSignIn,
  connectGoogleDrive,
  switchGoogleDriveAccount,
  hasGoogleDriveToken,
  getGoogleDriveUserEmail,
  subscribeGoogleAuth,
} from '../../lib/googleAuth';
import { onAuthStateChanged } from 'firebase/auth';
import { firebaseAuth, formatFirebaseError } from '../../lib/firebase';
import {
  Plus,
  Trash2,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Save,
  Eye,
  Copy,
  Image as ImageIcon,
  HelpCircle,
  ChevronUp,
  ChevronDown,
  Monitor,
  Clock,
  Award,
  Shield,
  FileText,
  BookOpen,
  X,
  CheckSquare,
  Send,
  Sliders,
  HardDrive,
  RefreshCw,
  Calculator as CalculatorIcon,
} from 'lucide-react';

export interface ManualExamBuilderProps {
  initialExam?: Exam | null;
  onClose: () => void;
  onSaved: (exam: Exam, status: string) => void;
}

export interface DraftQuestion {
  id: string;
  question_id_code: string;
  subject_id: string;
  topic_id?: string;
  subtopic?: string;
  difficulty: 'easy' | 'medium' | 'hard';
  question_type: 'mcq' | 'multiple' | 'true_false';
  language_mode: 'bilingual' | 'en' | 'hi';
  question_en: string;
  question_hi: string;
  option_a_en: string;
  option_a_hi: string;
  option_b_en: string;
  option_b_hi: string;
  option_c_en: string;
  option_c_hi: string;
  option_d_en: string;
  option_d_hi: string;
  option_a_image_url?: string;
  option_b_image_url?: string;
  option_c_image_url?: string;
  option_d_image_url?: string;
  correct_answer: 'A' | 'B' | 'C' | 'D' | '';
  marks: number;
  negative_marks: number;
  explanation: string;
  explanation_hi: string;
  solution_image_url?: string;
  reference_source?: string;
  image_url?: string;
  status?: 'completed' | 'incomplete' | 'missing_answer' | 'draft';
}

export const ManualExamBuilder: React.FC<ManualExamBuilderProps> = ({
  initialExam,
  onClose,
  onSaved
}) => {
  const [activeTab, setActiveTab] = useState<'details' | 'builder' | 'review'>('details');

  // Subjects & Topics
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [loadingData, setLoadingData] = useState(true);

  // Exam Details State
  const [examId, setExamId] = useState<string>(initialExam?.id || '');
  const [examName, setExamName] = useState(initialExam?.name || '');
  const [examCode, setExamCode] = useState(initialExam?.exam_code || `SSC-CGL-${Math.floor(1000 + Math.random() * 9000)}`);
  const [examCategory, setExamCategory] = useState(initialExam?.exam_category || 'SSC CGL');
  const [customCategory, setCustomCategory] = useState('');
  const [examType, setExamType] = useState(initialExam?.exam_type || 'Mock Test');
  const [examDescription, setExamDescription] = useState(
    initialExam?.description || 'Official Computer Based Test (CBT) Mock Examination with negative marking.'
  );
  const [durationMinutes, setDurationMinutes] = useState(initialExam?.duration_minutes ? String(initialExam.duration_minutes) : '60');
  const [passingMarks, setPassingMarks] = useState(initialExam?.passing_marks !== undefined ? String(initialExam.passing_marks) : '33');
  const [languageMode, setLanguageMode] = useState<'bilingual' | 'en' | 'hi'>((initialExam?.language_mode as any) || 'bilingual');
  const [difficultyLevel, setDifficultyLevel] = useState(initialExam?.difficulty_level || 'Mixed');
  const [examMode, setExamMode] = useState(initialExam?.exam_mode || 'Full Test');
  const [negativeMarkingEnabled, setNegativeMarkingEnabled] = useState(
    initialExam ? (initialExam.negative_marks > 0) : true
  );
  const [calculatorEnabled, setCalculatorEnabled] = useState(
    initialExam ? (initialExam.calculator_enabled !== 0 && initialExam.calculator_enabled !== false) : true
  );
  const [defaultMarks, setDefaultMarks] = useState('2.0');
  const [negativeMarksVal, setNegativeMarksVal] = useState(
    initialExam ? String(initialExam.negative_marks) : '0.5'
  );
  const [startDatetime, setStartDatetime] = useState(
    typeof initialExam?.start_datetime === 'string' && initialExam.start_datetime.length >= 16
      ? initialExam.start_datetime.slice(0, 16)
      : new Date(Date.now() - 60000).toISOString().slice(0, 16)
  );
  const [endDatetime, setEndDatetime] = useState(
    typeof initialExam?.end_datetime === 'string' && initialExam.end_datetime.length >= 16
      ? initialExam.end_datetime.slice(0, 16)
      : new Date(Date.now() + 30 * 24 * 3600000).toISOString().slice(0, 16)
  );
  const [examStatus, setExamStatus] = useState<'draft' | 'scheduled' | 'live' | 'completed'>(
    initialExam?.status || 'draft'
  );
  const [instructions, setInstructions] = useState(
    initialExam?.instructions ||
      '1. All questions are compulsory.\n2. In bilingual mode, you can toggle between Hindi and English at any time.\n3. Negative marking applies for wrong answers.'
  );

  // Questions List State
  const [questions, setQuestions] = useState<DraftQuestion[]>([]);
  const [currentQIndex, setCurrentQIndex] = useState<number>(0);

  // Active Question Edit Form State
  const [qCode, setQCode] = useState('');
  const [qSubjectId, setQSubjectId] = useState('');
  const [qTopicId, setQTopicId] = useState('');
  const [qSubtopic, setQSubtopic] = useState('');
  const [qDifficulty, setQDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [qType, setQType] = useState<'mcq' | 'multiple' | 'true_false'>('mcq');
  const [qLangMode, setQLangMode] = useState<'bilingual' | 'en' | 'hi'>('bilingual');
  const [qTextEn, setQTextEn] = useState('');
  const [qTextHi, setQTextHi] = useState('');
  const [qImageUrl, setQImageUrl] = useState('');

  // Options
  const [optAEn, setOptAEn] = useState('');
  const [optAHi, setOptAHi] = useState('');
  const [optAImg, setOptAImg] = useState('');

  const [optBEn, setOptBEn] = useState('');
  const [optBHi, setOptBHi] = useState('');
  const [optBImg, setOptBImg] = useState('');

  const [optCEn, setOptCEn] = useState('');
  const [optCHi, setOptCHi] = useState('');
  const [optCImg, setOptCImg] = useState('');

  const [optDEn, setOptDEn] = useState('');
  const [optDHi, setOptDHi] = useState('');
  const [optDImg, setOptDImg] = useState('');

  const [correctAnswer, setCorrectAnswer] = useState<'A' | 'B' | 'C' | 'D' | ''>('');
  const [showOptionImages, setShowOptionImages] = useState(false);

  // Explanation & Solution
  const [explanationEn, setExplanationEn] = useState('');
  const [explanationHi, setExplanationHi] = useState('');
  const [solutionImageUrl, setSolutionImageUrl] = useState('');
  const [referenceSource, setReferenceSource] = useState('');

  // Marks
  const [qMarks, setQMarks] = useState('2.0');
  const [qNegMarks, setQNegMarks] = useState('0.5');

  // Inline Quick Add Topic & Subject Modals
  const [showNewTopicModal, setShowNewTopicModal] = useState(false);
  const [newTopicName, setNewTopicName] = useState('');
  const [newTopicError, setNewTopicError] = useState<string | null>(null);
  const [showNewSubjectModal, setShowNewSubjectModal] = useState(false);
  const [newSubjectName, setNewSubjectName] = useState('');
  const [newSubjectError, setNewSubjectError] = useState<string | null>(null);

  // Question Bank Picker Modal
  const [showBankPickerModal, setShowBankPickerModal] = useState(false);
  const [bankQuestions, setBankQuestions] = useState<Question[]>([]);
  const [bankSearch, setBankSearch] = useState('');
  const [bankSubFilter, setBankSubFilter] = useState('all');

  // Single Question Card Preview Modal
  const [previewCardQuestion, setPreviewCardQuestion] = useState<DraftQuestion | null>(null);

  // Full Realistic CBT Hall Simulation Preview Modal
  const [showCbtHallPreview, setShowCbtHallPreview] = useState(false);
  const [cbtPreviewQIndex, setCbtPreviewQIndex] = useState(0);
  const [cbtLanguage, setCbtLanguage] = useState<'en' | 'hi'>('hi');
  const [cbtAnswers, setCbtAnswers] = useState<Record<number, string>>({});
  const [cbtReviewMarks, setCbtReviewMarks] = useState<Record<number, boolean>>({});

  // Confirmations & Saving states
  const [showDeleteQuestionConfirm, setShowDeleteQuestionConfirm] = useState(false);
  const [publishConfirmInfo, setPublishConfirmInfo] = useState<{
    missingAnswerCount: number;
    incompleteCount: number;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveSuccessMsg, setSaveSuccessMsg] = useState<string | null>(null);
  const [saveErrorMsg, setSaveErrorMsg] = useState<string | null>(null);
  const [driveConnected, setDriveConnected] = useState<boolean>(hasGoogleDriveToken());
  const [driveEmail, setDriveEmail] = useState<string | null>(getGoogleDriveUserEmail());
  const [firebaseVerified, setFirebaseVerified] = useState<boolean>(
    Boolean(firebaseAuth.currentUser?.emailVerified)
  );
  const [connectingGoogle, setConnectingGoogle] = useState(false);
  const [switchingGmail, setSwitchingGmail] = useState(false);
  const [pendingFirebaseSync, setPendingFirebaseSync] = useState<{
    exam: any;
    questions: any[];
    questionIds?: string[];
  } | null>(null);

  useEffect(() => {
    loadSubjectsAndTopics();
    const unsubDrive = subscribeGoogleAuth((connected, email) => {
      setDriveConnected(connected);
      setDriveEmail(email);
    });
    const unsubFb = onAuthStateChanged(firebaseAuth, (u) => {
      setFirebaseVerified(Boolean(u?.emailVerified));
    });
    return () => {
      unsubDrive();
      unsubFb();
    };
  }, []);

  const loadSubjectsAndTopics = async () => {
    setLoadingData(true);
    try {
      const [subs, tops] = await Promise.all([api.getSubjects(), api.getTopics()]);
      setSubjects(subs);
      setTopics(tops);

      if (initialExam?.id) {
        const fullExam = await api.getExam(initialExam.id);
        if (fullExam.questions && fullExam.questions.length > 0) {
          const loadedDrafts: DraftQuestion[] = fullExam.questions.map((q: any, idx: number) => ({
            id: q.id,
            question_id_code: q.question_id_code || `Q${idx + 1}`,
            subject_id: q.subject_id,
            topic_id: q.topic_id || undefined,
            subtopic: (q as any).subtopic || '',
            difficulty: q.difficulty || 'medium',
            question_type: (q.question_type as any) || 'mcq',
            language_mode: (q.language_mode as any) || 'bilingual',
            question_en: q.question_en || '',
            question_hi: q.question_hi || '',
            option_a_en: q.option_a_en || '',
            option_a_hi: q.option_a_hi || '',
            option_b_en: q.option_b_en || '',
            option_b_hi: q.option_b_hi || '',
            option_c_en: q.option_c_en || '',
            option_c_hi: q.option_c_hi || '',
            option_d_en: q.option_d_en || '',
            option_d_hi: q.option_d_hi || '',
            option_a_image_url: q.option_a_image_url || undefined,
            option_b_image_url: q.option_b_image_url || undefined,
            option_c_image_url: q.option_c_image_url || undefined,
            option_d_image_url: q.option_d_image_url || undefined,
            correct_answer: (q.correct_answer as any) || '',
            marks: q.marks || 2.0,
            negative_marks: q.negative_marks ?? 0.5,
            explanation: q.explanation || '',
            explanation_hi: q.explanation_hi || '',
            solution_image_url: (q as any).solution_image_url || undefined,
            reference_source: (q as any).reference_source || undefined,
            image_url: q.image_url || undefined,
            status: evaluateQuestionStatus(q as any)
          }));
          setQuestions(loadedDrafts);
          loadQuestionIntoForm(loadedDrafts[0], 0, subs, tops);
        } else {
          initFirstBlankQuestion(subs, tops);
        }
      } else {
        initFirstBlankQuestion(subs, tops);
      }
    } catch (err: any) {
      console.error('Failed to load subjects/topics:', err);
      setSaveErrorMsg(err.message || 'Failed to load subjects and topics.');
    } finally {
      setLoadingData(false);
    }
  };

  const evaluateQuestionStatus = (q: Partial<DraftQuestion>): 'completed' | 'incomplete' | 'missing_answer' | 'draft' => {
    const hasText = !!(q.question_en?.trim() || q.question_hi?.trim());
    const hasOptions = !!(
      (q.option_a_en?.trim() || q.option_a_hi?.trim() || q.option_a_image_url) &&
      (q.option_b_en?.trim() || q.option_b_hi?.trim() || q.option_b_image_url) &&
      (q.option_c_en?.trim() || q.option_c_hi?.trim() || q.option_c_image_url) &&
      (q.option_d_en?.trim() || q.option_d_hi?.trim() || q.option_d_image_url)
    );
    const hasAnswer = !!q.correct_answer && ['A', 'B', 'C', 'D'].includes(q.correct_answer);

    if (hasText && hasOptions && hasAnswer) return 'completed';
    if (hasText && hasOptions && !hasAnswer) return 'missing_answer';
    if (!hasText && !hasOptions) return 'draft';
    return 'incomplete';
  };

  const initFirstBlankQuestion = (subList: Subject[], topList: Topic[]) => {
    const defaultSub = subList.find(s => (s.name || '').toLowerCase().includes('quant')) || subList[0];
    const defaultTop = topList.find(t => t.subject_id === defaultSub?.id) || topList[0];

    const initialQ: DraftQuestion = {
      id: `temp-${Date.now()}-1`,
      question_id_code: 'Q1',
      subject_id: defaultSub?.id || 'sub-03',
      topic_id: defaultTop?.id || undefined,
      subtopic: '',
      difficulty: 'medium',
      question_type: 'mcq',
      language_mode: 'bilingual',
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
      correct_answer: '',
      marks: parseFloat(defaultMarks) || 2.0,
      negative_marks: negativeMarkingEnabled ? (parseFloat(negativeMarksVal) || 0.5) : 0,
      explanation: '',
      explanation_hi: '',
      status: 'draft'
    };

    setQuestions([initialQ]);
    loadQuestionIntoForm(initialQ, 0, subList, topList);
  };

  const loadQuestionIntoForm = (q: DraftQuestion, index: number, subList = subjects, _topList = topics) => {
    setCurrentQIndex(index);
    setQCode(q.question_id_code || `Q${index + 1}`);
    setQSubjectId(q.subject_id || subList[0]?.id || '');
    setQTopicId(q.topic_id || '');
    setQSubtopic(q.subtopic || '');
    setQDifficulty(q.difficulty || 'medium');
    setQType(q.question_type || 'mcq');
    setQLangMode(q.language_mode || 'bilingual');
    setQTextEn(q.question_en || '');
    setQTextHi(q.question_hi || '');
    setQImageUrl(q.image_url || '');

    setOptAEn(q.option_a_en || '');
    setOptAHi(q.option_a_hi || '');
    setOptAImg(q.option_a_image_url || '');

    setOptBEn(q.option_b_en || '');
    setOptBHi(q.option_b_hi || '');
    setOptBImg(q.option_b_image_url || '');

    setOptCEn(q.option_c_en || '');
    setOptCHi(q.option_c_hi || '');
    setOptCImg(q.option_c_image_url || '');

    setOptDEn(q.option_d_en || '');
    setOptDHi(q.option_d_hi || '');
    setOptDImg(q.option_d_image_url || '');

    setCorrectAnswer((q.correct_answer as any) || '');
    setShowOptionImages(!!(q.option_a_image_url || q.option_b_image_url || q.option_c_image_url || q.option_d_image_url));

    setExplanationEn(q.explanation || '');
    setExplanationHi(q.explanation_hi || '');
    setSolutionImageUrl(q.solution_image_url || '');
    setReferenceSource(q.reference_source || '');

    setQMarks(String(q.marks || defaultMarks));
    setQNegMarks(String(q.negative_marks !== undefined ? q.negative_marks : negativeMarksVal));
  };

  const getCurrentQuestionSnapshot = (): DraftQuestion => {
    const existing = questions[currentQIndex];
    return {
      id: existing?.id || `temp-${Date.now()}-${currentQIndex + 1}`,
      question_id_code: qCode || `Q${currentQIndex + 1}`,
      subject_id: qSubjectId || subjects[0]?.id || 'sub-01',
      topic_id: qTopicId || undefined,
      subtopic: qSubtopic,
      difficulty: qDifficulty,
      question_type: qType,
      language_mode: qLangMode,
      question_en: qTextEn,
      question_hi: qTextHi,
      image_url: qImageUrl || undefined,
      option_a_en: optAEn,
      option_a_hi: optAHi,
      option_a_image_url: optAImg || undefined,
      option_b_en: optBEn,
      option_b_hi: optBHi,
      option_b_image_url: optBImg || undefined,
      option_c_en: optCEn,
      option_c_hi: optCHi,
      option_c_image_url: optCImg || undefined,
      option_d_en: optDEn,
      option_d_hi: optDHi,
      option_d_image_url: optDImg || undefined,
      correct_answer: correctAnswer,
      marks: parseFloat(qMarks) || 2.0,
      negative_marks: negativeMarkingEnabled ? (parseFloat(qNegMarks) || 0.5) : 0,
      explanation: explanationEn,
      explanation_hi: explanationHi,
      solution_image_url: solutionImageUrl || undefined,
      reference_source: referenceSource || undefined,
      status: evaluateQuestionStatus({
        question_en: qTextEn,
        question_hi: qTextHi,
        option_a_en: optAEn,
        option_a_hi: optAHi,
        option_a_image_url: optAImg,
        option_b_en: optBEn,
        option_b_hi: optBHi,
        option_b_image_url: optBImg,
        option_c_en: optCEn,
        option_c_hi: optCHi,
        option_c_image_url: optCImg,
        option_d_en: optDEn,
        option_d_hi: optDHi,
        option_d_image_url: optDImg,
        correct_answer: correctAnswer
      })
    };
  };

  const persistCurrentFormToQuestions = (overrideIndex?: number): DraftQuestion[] => {
    const targetIdx = overrideIndex !== undefined ? overrideIndex : currentQIndex;
    const snap = getCurrentQuestionSnapshot();
    const updated = [...questions];
    if (targetIdx >= 0 && targetIdx < updated.length) {
      updated[targetIdx] = snap;
    } else {
      updated.push(snap);
    }
    setQuestions(updated);
    return updated;
  };

  const handleSaveQuestion = () => {
    persistCurrentFormToQuestions();
    setSaveErrorMsg(null);
    setSaveSuccessMsg(`Question ${currentQIndex + 1} saved to draft!`);
    setTimeout(() => setSaveSuccessMsg(null), 2500);
  };

  const handleSaveAndAddNextQuestion = () => {
    const updated = persistCurrentFormToQuestions();
    const nextIdx = updated.length;

    const newQ: DraftQuestion = {
      id: `temp-${Date.now()}-${nextIdx + 1}`,
      question_id_code: `Q${nextIdx + 1}`,
      subject_id: qSubjectId || subjects[0]?.id || 'sub-01',
      topic_id: qTopicId || undefined,
      subtopic: qSubtopic || '',
      difficulty: qDifficulty,
      question_type: 'mcq',
      language_mode: qLangMode,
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
      correct_answer: '',
      marks: parseFloat(defaultMarks) || 2.0,
      negative_marks: negativeMarkingEnabled ? (parseFloat(negativeMarksVal) || 0.5) : 0,
      explanation: '',
      explanation_hi: '',
      status: 'draft'
    };

    const nextList = [...updated, newQ];
    setQuestions(nextList);
    loadQuestionIntoForm(newQ, nextIdx);

    setSaveErrorMsg(null);
    setSaveSuccessMsg(`Question ${currentQIndex + 1} saved! Ready to create Question ${nextIdx + 1}.`);
    setTimeout(() => setSaveSuccessMsg(null), 3000);
  };

  const handlePreviousQuestion = () => {
    if (currentQIndex > 0) {
      const updated = persistCurrentFormToQuestions();
      const prevIdx = currentQIndex - 1;
      loadQuestionIntoForm(updated[prevIdx], prevIdx);
    }
  };

  const handleNextQuestion = () => {
    if (currentQIndex < questions.length - 1) {
      const updated = persistCurrentFormToQuestions();
      const nextIdx = currentQIndex + 1;
      loadQuestionIntoForm(updated[nextIdx], nextIdx);
    } else {
      handleSaveAndAddNextQuestion();
    }
  };

  const handleDuplicateQuestion = () => {
    const currentSnap = getCurrentQuestionSnapshot();
    const dupIdx = questions.length;
    const duplicated: DraftQuestion = {
      ...currentSnap,
      id: `temp-${Date.now()}-${dupIdx + 1}`,
      question_id_code: `Q${dupIdx + 1}`,
      question_en: currentSnap.question_en ? `${currentSnap.question_en} (Copy)` : '',
      question_hi: currentSnap.question_hi ? `${currentSnap.question_hi} (Copy)` : '',
      status: 'incomplete'
    };

    const updated = [...questions, duplicated];
    setQuestions(updated);
    loadQuestionIntoForm(duplicated, dupIdx);
    setSaveSuccessMsg(`Question duplicated into Q${dupIdx + 1}!`);
    setTimeout(() => setSaveSuccessMsg(null), 2500);
  };

  const handleRequestDeleteQuestion = () => {
    if (questions.length <= 1) {
      setSaveErrorMsg('An exam requires at least 1 question.');
      return;
    }
    setShowDeleteQuestionConfirm(true);
  };

  const confirmDeleteQuestion = () => {
    const remaining = questions.filter((_, idx) => idx !== currentQIndex);
    const renumbered = remaining.map((q, idx) => ({
      ...q,
      question_id_code: q.question_id_code.startsWith('Q') ? `Q${idx + 1}` : q.question_id_code
    }));

    setQuestions(renumbered);
    const newIdx = Math.min(currentQIndex, renumbered.length - 1);
    loadQuestionIntoForm(renumbered[newIdx], newIdx);
    setShowDeleteQuestionConfirm(false);
    setSaveSuccessMsg('Question deleted.');
    setTimeout(() => setSaveSuccessMsg(null), 2500);
  };

  const handleJumpToQuestion = (targetIdx: number) => {
    if (targetIdx === currentQIndex) return;
    const updated = persistCurrentFormToQuestions();
    loadQuestionIntoForm(updated[targetIdx], targetIdx);
  };

  const handleMoveQuestion = (fromIdx: number, direction: 'up' | 'down') => {
    const toIdx = direction === 'up' ? fromIdx - 1 : fromIdx + 1;
    if (toIdx < 0 || toIdx >= questions.length) return;

    const currentList = persistCurrentFormToQuestions();
    const reordered = [...currentList];
    const temp = reordered[fromIdx];
    reordered[fromIdx] = reordered[toIdx];
    reordered[toIdx] = temp;

    setQuestions(reordered);
    if (currentQIndex === fromIdx) {
      setCurrentQIndex(toIdx);
    } else if (currentQIndex === toIdx) {
      setCurrentQIndex(fromIdx);
    }
  };

  const handleCreateTopic = async () => {
    if (!newTopicName.trim() || !qSubjectId) {
      setNewTopicError('Please select a subject and enter a topic name.');
      return;
    }
    setNewTopicError(null);
    try {
      const created = await api.createTopic({
        subject_id: qSubjectId,
        name: newTopicName.trim()
      });
      setTopics(prev => [...prev, created]);
      setQTopicId(created.id);
      setNewTopicName('');
      setShowNewTopicModal(false);
    } catch (err: any) {
      setNewTopicError(err.message || 'Failed to create topic');
    }
  };

  const handleCreateSubject = async () => {
    if (!newSubjectName.trim()) {
      setNewSubjectError('Please enter a subject name.');
      return;
    }
    setNewSubjectError(null);
    try {
      const created = await api.createSubject({
        name: newSubjectName.trim(),
        description: 'Custom subject for exam'
      });
      setSubjects(prev => [...prev, created]);
      setQSubjectId(created.id);
      setNewSubjectName('');
      setShowNewSubjectModal(false);
    } catch (err: any) {
      setNewSubjectError(err.message || 'Failed to create subject');
    }
  };

  const handleOpenBankPicker = async () => {
    setShowBankPickerModal(true);
    try {
      const allQ = await api.getQuestions();
      setBankQuestions(allQ);
    } catch (e: any) {
      setSaveErrorMsg(e.message || 'Failed to load question bank');
    }
  };

  const handleSelectBankQuestion = (bankQ: Question) => {
    const nextIdx = questions.length;
    const converted: DraftQuestion = {
      id: `temp-${Date.now()}-${nextIdx + 1}`,
      question_id_code: `Q${nextIdx + 1}`,
      subject_id: bankQ.subject_id,
      topic_id: bankQ.topic_id || undefined,
      difficulty: bankQ.difficulty || 'medium',
      question_type: 'mcq',
      language_mode: 'bilingual',
      question_en: bankQ.question_en || '',
      question_hi: bankQ.question_hi || '',
      option_a_en: bankQ.option_a_en || '',
      option_a_hi: bankQ.option_a_hi || '',
      option_b_en: bankQ.option_b_en || '',
      option_b_hi: bankQ.option_b_hi || '',
      option_c_en: bankQ.option_c_en || '',
      option_c_hi: bankQ.option_c_hi || '',
      option_d_en: bankQ.option_d_en || '',
      option_d_hi: bankQ.option_d_hi || '',
      option_a_image_url: bankQ.option_a_image_url || undefined,
      option_b_image_url: bankQ.option_b_image_url || undefined,
      option_c_image_url: bankQ.option_c_image_url || undefined,
      option_d_image_url: bankQ.option_d_image_url || undefined,
      correct_answer: (bankQ.correct_answer as any) || '',
      marks: bankQ.marks || 2.0,
      negative_marks: bankQ.negative_marks ?? 0.5,
      explanation: bankQ.explanation || '',
      explanation_hi: bankQ.explanation_hi || '',
      image_url: bankQ.image_url || undefined,
      status: evaluateQuestionStatus(bankQ as any)
    };

    const updated = [...questions, converted];
    setQuestions(updated);
    setShowBankPickerModal(false);
    loadQuestionIntoForm(converted, nextIdx);
    setSaveSuccessMsg(`Imported question from bank into Q${nextIdx + 1}!`);
    setTimeout(() => setSaveSuccessMsg(null), 2500);
  };

  const getAuditResults = () => {
    const list = persistCurrentFormToQuestions();
    const completedCount = list.filter(q => q.status === 'completed').length;
    const missingAnswerCount = list.filter(q => q.status === 'missing_answer').length;
    const incompleteCount = list.filter(q => q.status === 'incomplete' || q.status === 'draft').length;

    let computedMarks = 0;
    list.forEach(q => { computedMarks += q.marks || 1; });

    const subMap: Record<string, number> = {};
    list.forEach(q => {
      const s = subjects.find(sub => sub.id === q.subject_id)?.name || 'General';
      subMap[s] = (subMap[s] || 0) + 1;
    });

    return {
      total: list.length,
      completedCount,
      missingAnswerCount,
      incompleteCount,
      computedMarks,
      subMap,
      isValid: missingAnswerCount === 0 && incompleteCount === 0 && list.length > 0
    };
  };

  const handleSaveAsDraft = async () => {
    if (!examName.trim()) {
      setSaveErrorMsg('Exam Name is required to save.');
      return;
    }

    const currentList = persistCurrentFormToQuestions();
    const invalidDrafts = currentList.filter(
      (q) => !q.correct_answer || !['A', 'B', 'C', 'D'].includes(q.correct_answer)
    );
    if (invalidDrafts.length > 0) {
      setSaveErrorMsg(
        `${invalidDrafts.length} question(s) are missing a valid Correct Answer (A, B, C, or D). Please select answers before saving.`
      );
      return;
    }

    const sumTotalMarks = currentList.reduce((sum, q) => sum + (q.marks || 1), 0);
    setSaving(true);
    setSaveErrorMsg(null);
    setSaveSuccessMsg(null);

    try {
      const payload = {
        exam: {
          id: examId || undefined,
          name: examName.trim(),
          exam_code: examCode.trim(),
          exam_category: examCategory === 'Other' && customCategory ? customCategory : examCategory,
          exam_type: examType,
          description: examDescription,
          duration_minutes: parseInt(durationMinutes, 10) || 60,
          total_questions: currentList.length,
          total_marks: sumTotalMarks,
          passing_marks: parseFloat(passingMarks) || 33,
          language_mode: languageMode,
          difficulty_level: difficultyLevel,
          exam_mode: examMode,
          negative_marks: negativeMarkingEnabled ? (parseFloat(negativeMarksVal) || 0.5) : 0,
          start_datetime: startDatetime,
          end_datetime: endDatetime,
          status: 'draft',
          instructions,
          calculator_enabled: calculatorEnabled ? 1 : 0,
        },
        questions: currentList.map((q) => ({ ...q, source_type: 'manual' })),
        publish_now: false
      };

      const res = await api.saveManualExam(payload);
      setExamId(res.exam_id);
      setExamStatus('draft');

      // Update local draft question IDs with persisted DB IDs so subsequent saves update cleanly
      if (Array.isArray(res.questions) && res.questions.length > 0) {
        const updatedDrafts: DraftQuestion[] = res.questions.map((q: any, idx: number) => ({
          ...currentList[idx],
          id: q.id,
          question_id_code: q.question_id_code || currentList[idx]?.question_id_code || `Q${idx + 1}`,
        }));
        setQuestions(updatedDrafts);
      }

      const fbSync = await syncQuestionsAndExamToFirestore({
        exam: res.exam,
        questions: res.questions || [],
        questionIds: res.question_ids,
        subjects,
        topics,
      });

      if (fbSync.synced) {
        setPendingFirebaseSync(null);
        setSaveSuccessMsg(
          `Exam "${examName}" saved as DRAFT & ${fbSync.questionCount} question(s) synced to Firebase Firestore (diagrams in Google Drive).`
        );
      } else if (fbSync.skippedAuth) {
        setPendingFirebaseSync({
          exam: res.exam,
          questions: res.questions || [],
          questionIds: res.question_ids,
        });
        setSaveSuccessMsg(
          `Exam "${examName}" saved locally as DRAFT. Connect Google Admin to auto-push questions & exam to Firebase Firestore.`
        );
      } else {
        setSaveSuccessMsg(
          `Exam "${examName}" saved as DRAFT locally (Firebase sync note: ${fbSync.error || 'check admin verification'}).`
        );
      }
      onSaved(res.exam, 'draft');
    } catch (err: any) {
      setSaveErrorMsg(err.message || 'Failed to save exam draft.');
    } finally {
      setSaving(false);
    }
  };

  const performFinalizeAndPublish = async () => {
    const currentList = persistCurrentFormToQuestions();
    const computedMarks = currentList.reduce((sum, q) => sum + (q.marks || 1), 0);
    setSaving(true);
    setSaveErrorMsg(null);
    setSaveSuccessMsg(null);
    setPublishConfirmInfo(null);

    try {
      const payload = {
        exam: {
          id: examId || undefined,
          name: examName.trim(),
          exam_code: examCode.trim(),
          exam_category: examCategory === 'Other' && customCategory ? customCategory : examCategory,
          exam_type: examType,
          description: examDescription,
          duration_minutes: parseInt(durationMinutes, 10) || 60,
          total_questions: currentList.length,
          total_marks: computedMarks,
          passing_marks: parseFloat(passingMarks) || 33,
          language_mode: languageMode,
          difficulty_level: difficultyLevel,
          exam_mode: examMode,
          negative_marks: negativeMarkingEnabled ? (parseFloat(negativeMarksVal) || 0.5) : 0,
          start_datetime: startDatetime,
          end_datetime: endDatetime,
          status: 'live',
          instructions,
          calculator_enabled: calculatorEnabled ? 1 : 0,
        },
        questions: currentList.map((q) => ({ ...q, source_type: 'manual' })),
        publish_now: true
      };

      const res = await api.saveManualExam(payload);
      setExamId(res.exam_id);
      setExamStatus(res.status);

      const fbSync = await syncQuestionsAndExamToFirestore({
        exam: res.exam,
        questions: res.questions || [],
        questionIds: res.question_ids,
        subjects,
        topics,
      });

      if (fbSync.synced) {
        setPendingFirebaseSync(null);
        setSaveSuccessMsg(
          `Exam "${examName}" published LIVE & ${fbSync.questionCount} question(s) automatically synced to Firebase Firestore (diagrams in Google Drive)!`
        );
        onSaved(res.exam, res.status);
        setTimeout(() => {
          onClose();
        }, 1500);
      } else if (fbSync.skippedAuth) {
        setPendingFirebaseSync({
          exam: res.exam,
          questions: res.questions || [],
          questionIds: res.question_ids,
        });
        setSaveSuccessMsg(
          `Exam "${examName}" published LIVE! Click "Connect Google & Sync Firebase" above to also push these ${res.questions?.length || currentList.length} questions to Cloud Firestore.`
        );
        onSaved(res.exam, res.status);
      } else {
        setSaveSuccessMsg(
          `Exam "${examName}" published LIVE locally (Firebase sync note: ${fbSync.error || 'check admin auth'}).`
        );
        onSaved(res.exam, res.status);
        setTimeout(() => {
          onClose();
        }, 1800);
      }
    } catch (err: any) {
      setSaveErrorMsg(err.message || 'Failed to finalize exam.');
    } finally {
      setSaving(false);
    }
  };

  const handleConnectGoogleAndSync = async () => {
    setConnectingGoogle(true);
    setSaveErrorMsg(null);
    try {
      if (!firebaseAuth.currentUser?.emailVerified) {
        await googleSignIn({ includeWorkspaceScopes: true });
        setFirebaseVerified(Boolean(firebaseAuth.currentUser?.emailVerified));
      }
      if (!hasGoogleDriveToken()) {
        await connectGoogleDrive();
      }
      if (pendingFirebaseSync) {
        const fbSync = await syncQuestionsAndExamToFirestore({
          exam: pendingFirebaseSync.exam,
          questions: pendingFirebaseSync.questions,
          questionIds: pendingFirebaseSync.questionIds,
          subjects,
          topics,
        });
        if (fbSync.synced) {
          setPendingFirebaseSync(null);
          setSaveSuccessMsg(
            `Google Drive connected & ${fbSync.questionCount} question(s) synced to Firebase Firestore!`
          );
          return;
        }
      }
      setSaveSuccessMsg('Google Drive & Firebase Admin connected! All new diagrams will upload to Google Drive and questions to Firebase.');
    } catch (err: any) {
      setSaveErrorMsg(formatFirebaseError(err));
    } finally {
      setConnectingGoogle(false);
    }
  };

  const handleSwitchDriveGmail = async () => {
    setSwitchingGmail(true);
    setSaveErrorMsg(null);
    try {
      const res = await switchGoogleDriveAccount();
      setSaveSuccessMsg(
        `Switched Diagram Drive account to ${res.email || 'selected Gmail'} (Exam & Subject folders auto-organized).`
      );
    } catch (err: any) {
      setSaveErrorMsg(formatFirebaseError(err));
    } finally {
      setSwitchingGmail(false);
    }
  };

  const handleFinalizeAndPublish = async () => {
    if (!examName.trim()) {
      setSaveErrorMsg('Exam Name is required.');
      return;
    }

    const audit = getAuditResults();
    if (audit.total === 0) {
      setSaveErrorMsg('Please add at least 1 question to finalize this exam.');
      return;
    }

    if (audit.missingAnswerCount > 0) {
      setSaveErrorMsg(
        `Cannot publish: ${audit.missingAnswerCount} question(s) are missing a valid Correct Answer (A, B, C, or D).`
      );
      return;
    }

    if (audit.incompleteCount > 0) {
      setPublishConfirmInfo({
        missingAnswerCount: audit.missingAnswerCount,
        incompleteCount: audit.incompleteCount
      });
      return;
    }

    await performFinalizeAndPublish();
  };

  const filteredTopics = topics.filter(t => t.subject_id === qSubjectId);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/80 backdrop-blur-sm p-1.5 sm:p-4 overflow-y-auto">
      <div className="bg-white w-full max-w-7xl h-[96vh] sm:h-[94vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden border border-slate-200">
        
        {/* Top Header Bar */}
        <div className="bg-[#0F172A] text-white px-3.5 sm:px-5 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 border-b border-slate-800 shrink-0">
          <div className="flex items-center space-x-2.5 sm:space-x-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-600/25 border border-blue-400/30 flex items-center justify-center text-blue-300 font-bold shrink-0">
              <Sliders className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="font-display font-bold text-sm sm:text-base text-white tracking-tight truncate">
                {initialExam ? 'Edit Exam & Question Builder' : 'Manual Exam Creation System'}
              </h2>
              <p className="text-[11px] sm:text-xs text-slate-400 font-medium truncate tabular-nums">
                {examName || 'Untitled Exam'} · {questions.length} Qs ·{' '}
                <span className={examStatus === 'live' ? 'text-emerald-300 font-semibold' : 'text-amber-300 font-semibold'}>
                  {examStatus === 'live' ? 'Published' : 'Draft'}
                </span>{' '}
                · {loadingData
                  ? 'Loading...'
                  : driveConnected && firebaseVerified
                  ? 'Drive + Firebase Sync Active'
                  : 'Connect Google for Sync'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto justify-between lg:justify-end">
            <div className="bg-slate-800 p-1 rounded-xl flex items-center space-x-1 border border-slate-700 text-xs overflow-x-auto scrollbar-none max-w-full flex-nowrap">
              <button
                onClick={() => setActiveTab('details')}
                className={`min-h-[38px] px-3 py-1.5 rounded-lg font-bold transition flex items-center space-x-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                  activeTab === 'details'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-300 hover:text-white hover:bg-slate-700/50'
                }`}
              >
                <span>1. Details</span>
              </button>
              <button
                onClick={() => setActiveTab('builder')}
                className={`min-h-[38px] px-3 py-1.5 rounded-lg font-bold transition flex items-center space-x-1.5 cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
                  activeTab === 'builder'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-300 hover:text-white hover:bg-slate-700/50'
                }`}
              >
                <span>2. Builder ({questions.length})</span>
              </button>
              <button
                onClick={() => setActiveTab('review')}
                className={`min-h-[38px] px-3 py-1.5 rounded-lg font-bold transition flex items-center space-x-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                  activeTab === 'review'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-300 hover:text-white hover:bg-slate-700/50'
                }`}
              >
                <span>3. Review</span>
              </button>
            </div>

            <div className="flex items-center space-x-1.5 shrink-0 ml-auto lg:ml-0">
              {driveConnected ? (
                <button
                  type="button"
                  onClick={handleSwitchDriveGmail}
                  disabled={switchingGmail}
                  className="min-h-[38px] bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 px-2.5 py-1.5 rounded-xl font-bold text-[11px] flex items-center space-x-1.5 transition cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
                  title={driveEmail ? `Diagrams saving to ${driveEmail} — Click to Switch Gmail` : 'Switch Drive Gmail'}
                >
                  <HardDrive className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="hidden xl:inline max-w-[140px] truncate">{driveEmail || 'Drive Active'}</span>
                  <span className="inline-flex items-center space-x-1 text-indigo-300 border-l border-slate-700 pl-1.5">
                    <RefreshCw className={`w-3 h-3 ${switchingGmail ? 'animate-spin' : ''}`} />
                    <span>Switch Gmail</span>
                  </span>
                </button>
              ) : null}

              {(!driveConnected || !firebaseVerified) && (
                <button
                  type="button"
                  onClick={handleConnectGoogleAndSync}
                  disabled={connectingGoogle}
                  className="min-h-[38px] bg-white text-slate-800 hover:bg-slate-100 px-3 py-1.5 rounded-xl font-bold text-xs flex items-center space-x-1.5 transition cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  <span>{connectingGoogle ? 'Connecting...' : 'Connect Google'}</span>
                </button>
              )}

              <button
                onClick={() => {
                  persistCurrentFormToQuestions();
                  setShowCbtHallPreview(true);
                }}
                className="min-h-[38px] bg-slate-800 hover:bg-slate-700 text-blue-300 border border-slate-700 px-3 py-1.5 rounded-xl font-bold text-xs flex items-center space-x-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
                title="Preview CBT Student Hall Interface"
              >
                <Monitor className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                <span>CBT Preview</span>
              </button>

              <button
                onClick={onClose}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer shrink-0"
                title="Close Builder"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>
        </div>

        {/* Global Notifications Bar */}
        {saveSuccessMsg && (
          <div className="bg-emerald-600 text-white px-4 py-2 text-xs font-bold flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center space-x-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-200 shrink-0" />
              <span>{saveSuccessMsg}</span>
            </div>
            <div className="flex items-center space-x-2">
              {pendingFirebaseSync && (
                <button
                  type="button"
                  onClick={handleConnectGoogleAndSync}
                  disabled={connectingGoogle}
                  className="px-2.5 py-1 bg-white text-emerald-800 hover:bg-emerald-50 rounded-lg font-bold text-[11px] cursor-pointer"
                >
                  {connectingGoogle ? 'Syncing...' : 'Connect Google & Sync Firebase'}
                </button>
              )}
              <button onClick={() => setSaveSuccessMsg(null)} className="cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {saveErrorMsg && (
          <div className="bg-rose-600 text-white px-4 py-2 text-xs font-bold flex items-center justify-between shrink-0">
            <div className="flex items-center space-x-2">
              <AlertCircle className="w-4 h-4 text-rose-200 shrink-0" />
              <span>{saveErrorMsg}</span>
            </div>
            <button onClick={() => setSaveErrorMsg(null)} className="cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Body Content by Tab */}
        <div className="flex-1 overflow-hidden flex flex-col bg-slate-50">
          
          {/* TAB 1: EXAM BASIC INFORMATION */}
          {activeTab === 'details' && (
            <div className="flex-1 overflow-y-auto p-3.5 sm:p-6 max-w-5xl mx-auto w-full space-y-5 sm:space-y-6">
              <div className="bg-white rounded-2xl p-4 sm:p-6 border border-slate-200 shadow-sm space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-100 pb-3">
                  <div>
                    <h3 className="text-base font-bold text-slate-900 flex items-center space-x-2">
                      <BookOpen className="w-5 h-5 text-indigo-600" />
                      <span>Exam Basic Information</span>
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Configure exam title, category, timings, marking scheme, and passing criteria.
                    </p>
                  </div>
                  <button
                    onClick={() => setActiveTab('builder')}
                    className="min-h-[44px] bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition shadow-xs cursor-pointer whitespace-nowrap w-full sm:w-auto justify-center"
                  >
                    <span>Proceed to Builder</span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="md:col-span-2">
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Exam Name <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={examName}
                      onChange={(e) => setExamName(e.target.value)}
                      placeholder="e.g. SSC CGL Tier-1 Mathematics & Reasoning Mock Test 2024"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs font-bold text-slate-700">
                        Exam Code / Unique ID
                      </label>
                      <button
                        type="button"
                        onClick={() => setExamCode(`EXAM-${Date.now().toString().slice(-6)}`)}
                        className="text-[11px] text-indigo-600 hover:underline font-semibold cursor-pointer"
                      >
                        Auto-Generate
                      </button>
                    </div>
                    <input
                      type="text"
                      value={examCode}
                      onChange={(e) => setExamCode(e.target.value)}
                      placeholder="SSC-CGL-MOCK-01"
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 text-sm sm:text-xs font-mono font-bold focus:ring-2 focus:ring-blue-500 focus:outline-none uppercase"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Exam Category
                    </label>
                    <select
                      value={examCategory}
                      onChange={(e) => setExamCategory(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 text-sm sm:text-xs font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none bg-white"
                    >
                      <option value="SSC CGL">SSC CGL</option>
                      <option value="SSC CHSL">SSC CHSL</option>
                      <option value="SSC MTS / GD">SSC MTS / GD</option>
                      <option value="Railway RRB NTPC">Railway RRB NTPC</option>
                      <option value="Railway Group D">Railway Group D</option>
                      <option value="Banking IBPS PO">Banking IBPS PO</option>
                      <option value="Banking IBPS Clerk">Banking IBPS Clerk</option>
                      <option value="Banking SBI PO / Clerk">Banking SBI PO / Clerk</option>
                      <option value="BPSC / BSSC">BPSC / BSSC</option>
                      <option value="State Police & SI">State Police & SI</option>
                      <option value="CTET & STET">Teaching CTET & STET</option>
                      <option value="Other">Custom Category...</option>
                    </select>
                    {examCategory === 'Other' && (
                      <input
                        type="text"
                        value={customCategory}
                        onChange={(e) => setCustomCategory(e.target.value)}
                        placeholder="Enter custom category name"
                        className="w-full min-h-[44px] mt-2 px-3 py-2 rounded-xl border border-slate-300 text-sm sm:text-xs focus:ring-2 focus:ring-blue-500 focus:outline-none"
                      />
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Exam Type
                    </label>
                    <select
                      value={examType}
                      onChange={(e) => setExamType(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 text-sm sm:text-xs font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none bg-white"
                    >
                      <option value="Mock Test">Mock Test</option>
                      <option value="PYQ">PYQ (Previous Year Questions)</option>
                      <option value="Practice Test">Practice Test</option>
                      <option value="Sectional Test">Sectional / Subject-wise Test</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Total Duration (Minutes)
                    </label>
                    <div className="relative">
                      <input
                        type="number"
                        min="5"
                        max="360"
                        value={durationMinutes}
                        onChange={(e) => setDurationMinutes(e.target.value)}
                        className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 text-sm sm:text-xs font-bold focus:ring-2 focus:ring-blue-500 focus:outline-none pr-16 tabular-nums"
                      />
                      <span className="absolute right-3 top-3 text-xs font-bold text-slate-400">
                        Minutes
                      </span>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Passing Marks / Percentage (%)
                    </label>
                    <div className="relative">
                      <input
                        type="number"
                        step="0.5"
                        value={passingMarks}
                        onChange={(e) => setPassingMarks(e.target.value)}
                        className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 text-sm sm:text-xs font-bold focus:ring-2 focus:ring-blue-500 focus:outline-none pr-10 tabular-nums"
                      />
                      <span className="absolute right-3 top-3 text-xs font-bold text-slate-400">
                        %
                      </span>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Default Language
                    </label>
                    <select
                      value={languageMode}
                      onChange={(e) => setLanguageMode(e.target.value as any)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 text-sm sm:text-xs font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none bg-white"
                    >
                      <option value="bilingual">Bilingual (English & Hindi)</option>
                      <option value="hi">Hindi Only</option>
                      <option value="en">English Only</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Difficulty Level
                    </label>
                    <select
                      value={difficultyLevel}
                      onChange={(e) => setDifficultyLevel(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 text-sm sm:text-xs font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none bg-white"
                    >
                      <option value="Mixed">Mixed (Easy, Medium, Hard)</option>
                      <option value="Easy">Easy</option>
                      <option value="Medium">Medium</option>
                      <option value="Hard">Hard</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Exam Mode
                    </label>
                    <select
                      value={examMode}
                      onChange={(e) => setExamMode(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 text-sm sm:text-xs font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none bg-white"
                    >
                      <option value="Full Test">Full Comprehensive Test</option>
                      <option value="Subject-wise">Subject-wise Sectional</option>
                      <option value="Topic-wise">Topic-wise Drill</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Start Date &amp; Time
                    </label>
                    <input
                      type="datetime-local"
                      value={startDatetime}
                      onChange={(e) => setStartDatetime(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 text-sm sm:text-xs font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      End Date &amp; Time
                    </label>
                    <input
                      type="datetime-local"
                      value={endDatetime}
                      onChange={(e) => setEndDatetime(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 text-sm sm:text-xs font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Exam Description
                  </label>
                  <textarea
                    rows={2}
                    value={examDescription}
                    onChange={(e) => setExamDescription(e.target.value)}
                    placeholder="Provide details about exam coverage, syllabus, or instructions for students..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Candidate Instructions
                  </label>
                  <textarea
                    rows={3}
                    value={instructions}
                    onChange={(e) => setInstructions(e.target.value)}
                    placeholder="Instructions displayed on exam briefing screen..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  />
                </div>

                <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
                  <h4 className="text-xs font-bold text-slate-900 mb-3 flex items-center space-x-1.5">
                    <Award className="w-4 h-4 text-amber-600" />
                    <span>Marking Scheme & Negative Penalty Configuration</span>
                  </h4>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        Default Marks per Question
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        value={defaultMarks}
                        onChange={(e) => setDefaultMarks(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-bold focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        Negative Marking
                      </label>
                      <div className="flex items-center space-x-3 h-9">
                        <label className="flex items-center space-x-1.5 cursor-pointer text-xs font-bold text-slate-700">
                          <input
                            type="checkbox"
                            checked={negativeMarkingEnabled}
                            onChange={(e) => setNegativeMarkingEnabled(e.target.checked)}
                            className="rounded text-indigo-600 focus:ring-indigo-500 w-4 h-4"
                          />
                          <span>Enable Negative Marking</span>
                        </label>
                      </div>
                    </div>

                    {negativeMarkingEnabled && (
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">
                          Negative Penalty per Wrong Answer
                        </label>
                        <input
                          type="number"
                          step="0.05"
                          value={negativeMarksVal}
                          onChange={(e) => setNegativeMarksVal(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-bold text-rose-600 focus:ring-2 focus:ring-rose-500 focus:outline-none"
                          placeholder="0.50 or 0.25"
                        />
                      </div>
                    )}
                  </div>

                  <div className="mt-3 pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center space-x-2 cursor-pointer text-xs font-bold text-slate-800">
                      <input
                        type="checkbox"
                        checked={calculatorEnabled}
                        onChange={(e) => setCalculatorEnabled(e.target.checked)}
                        className="rounded text-blue-600 focus:ring-blue-500 w-4 h-4"
                      />
                      <CalculatorIcon className="w-4 h-4 text-blue-600" />
                      <span>Allow Student Calculator (Math &amp; Reasoning Questions)</span>
                    </label>
                    <span className={`text-[11px] font-bold uppercase ${calculatorEnabled ? 'text-emerald-700' : 'text-rose-600'}`}>
                      {calculatorEnabled ? 'ON' : 'OFF'}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2.5 pt-3 border-t border-slate-100">
                  <span className="text-xs text-slate-500 font-medium">
                    Initial Exam Draft Status: <strong className="text-amber-600 uppercase font-bold">{examStatus}</strong> (Not live until finalized)
                  </span>
                  <button
                    onClick={() => setActiveTab('builder')}
                    className="min-h-[44px] bg-blue-600 hover:bg-blue-700 text-white px-5 py-2.5 rounded-xl font-bold text-xs flex items-center justify-center space-x-2 shadow-sm transition cursor-pointer whitespace-nowrap w-full sm:w-auto"
                  >
                    <span>Proceed to Continuous Builder</span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: CONTINUOUS QUESTION BUILDER */}
          {activeTab === 'builder' && (
            <div className="flex-1 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
              
              {/* LEFT SIDEBAR: QUESTION NAVIGATION PALETTE */}
              <div className="w-full lg:w-72 xl:w-80 max-h-60 lg:max-h-none bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col shrink-0">
                <div className="p-3.5 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
                  <div>
                    <span className="text-xs font-black text-slate-800 uppercase tracking-wider">
                      Questions ({questions.length})
                    </span>
                    <p className="text-[11px] text-slate-500">
                      Click to edit • Reorder freely
                    </p>
                  </div>
                  <button
                    onClick={handleSaveAndAddNextQuestion}
                    className="bg-indigo-600 hover:bg-indigo-700 text-white px-2.5 py-1 rounded-lg text-xs font-bold flex items-center space-x-1 shadow-xs transition cursor-pointer"
                    title="Add Next Blank Question"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>New Q</span>
                  </button>
                </div>

                <div className="px-3 py-2 bg-slate-100/60 border-b border-slate-200 flex items-center justify-between text-[11px]">
                  <span className="text-slate-600 font-semibold">Alternate Source:</span>
                  <button
                    onClick={handleOpenBankPicker}
                    className="text-indigo-600 hover:text-indigo-800 font-bold hover:underline flex items-center space-x-1 cursor-pointer"
                  >
                    <BookOpen className="w-3 h-3" />
                    <span>Question Bank</span>
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
                  {questions.map((q, idx) => {
                    const isSelected = idx === currentQIndex;
                    const subName = subjects.find(s => s.id === q.subject_id)?.name || 'General';
                    const topName = topics.find(t => t.id === q.topic_id)?.name || q.subtopic || 'General Topic';
                    const previewText = q.question_hi || q.question_en || 'Empty question text...';

                    return (
                      <div
                        key={q.id || idx}
                        onClick={() => handleJumpToQuestion(idx)}
                        className={`p-2.5 rounded-xl border text-left cursor-pointer transition relative group ${
                          isSelected
                            ? 'bg-indigo-50/90 border-indigo-500 shadow-sm'
                            : 'bg-white hover:bg-slate-50 border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <div className="flex items-center space-x-1.5">
                            <span
                              className={`w-6 h-6 rounded-lg text-xs font-black flex items-center justify-center shrink-0 ${
                                isSelected
                                  ? 'bg-indigo-600 text-white'
                                  : 'bg-slate-200 text-slate-700'
                              }`}
                            >
                              {idx + 1}
                            </span>
                            <span className="text-xs font-bold text-slate-800 truncate max-w-[130px]" title={topName}>
                              {topName}
                            </span>
                          </div>

                          <div>
                            {q.status === 'completed' ? (
                              <span className="text-[10px] font-bold text-emerald-700">
                                Complete
                              </span>
                            ) : q.status === 'missing_answer' ? (
                              <span className="text-[10px] font-bold text-amber-700">
                                No Ans
                              </span>
                            ) : (
                              <span className="text-[10px] font-bold text-rose-700">
                                Draft
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center space-x-1.5 text-[10px] text-slate-500 mb-1">
                          <span className="font-semibold text-blue-700 truncate max-w-[110px]">
                            {subName}
                          </span>
                          <span>·</span>
                          <span className="capitalize">{q.difficulty}</span>
                          {q.image_url && <span>· Diagram</span>}
                        </div>

                        <p className="text-[11px] text-slate-600 line-clamp-1 italic font-serif">
                          {previewText}
                        </p>

                        <div className="absolute right-2 bottom-2 flex lg:hidden lg:group-hover:flex items-center space-x-1 bg-white/90 backdrop-blur-xs p-0.5 rounded border border-slate-200 shadow-xs">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleMoveQuestion(idx, 'up');
                            }}
                            className="p-1 text-slate-500 hover:text-indigo-600 disabled:opacity-30 cursor-pointer"
                            title="Move Up"
                          >
                            <ChevronUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === questions.length - 1}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleMoveQuestion(idx, 'down');
                            }}
                            className="p-1 text-slate-500 hover:text-indigo-600 disabled:opacity-30 cursor-pointer"
                            title="Move Down"
                          >
                            <ChevronDown className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="p-3 border-t border-slate-200 bg-slate-50 text-[11px] text-slate-600 flex items-center justify-between font-semibold">
                  <span>Completed: {questions.filter(q => q.status === 'completed').length}/{questions.length}</span>
                  <span className="text-indigo-700 font-bold">
                    Total Marks: {questions.reduce((sum, q) => sum + (q.marks || 0), 0)}
                  </span>
                </div>
              </div>

              {/* RIGHT MAIN AREA: ACTIVE QUESTION FORM */}
              <div className="flex-1 flex flex-col min-h-0 lg:overflow-hidden bg-white">
                <div className="px-3.5 sm:px-6 py-2.5 sm:py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 shrink-0">
                  <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                    <span className="text-xs sm:text-sm font-black text-indigo-900 bg-indigo-100 px-2.5 sm:px-3 py-1 rounded-xl border border-indigo-200">
                      Question {currentQIndex + 1} of {questions.length}
                    </span>
                    <span className="text-xs font-mono font-bold text-slate-500">
                      Code: {qCode || `Q${currentQIndex + 1}`}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center bg-white border border-slate-300 rounded-lg p-0.5 text-xs font-bold">
                      <button
                        type="button"
                        onClick={() => setQLangMode('bilingual')}
                        className={`px-2 py-1 rounded cursor-pointer ${
                          qLangMode === 'bilingual' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        Bilingual
                      </button>
                      <button
                        type="button"
                        onClick={() => setQLangMode('hi')}
                        className={`px-2 py-1 rounded cursor-pointer ${
                          qLangMode === 'hi' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        Hindi
                      </button>
                      <button
                        type="button"
                        onClick={() => setQLangMode('en')}
                        className={`px-2 py-1 rounded cursor-pointer ${
                          qLangMode === 'en' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        English
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => setPreviewCardQuestion(getCurrentQuestionSnapshot())}
                      className="text-xs font-bold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 px-2.5 py-1.5 rounded-lg flex items-center space-x-1 shadow-2xs cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5 text-slate-500" />
                      <span>Card Preview</span>
                    </button>
                  </div>
                </div>

                <div className="flex-1 lg:overflow-y-auto p-3.5 sm:p-6 space-y-5">
                  <div className="bg-slate-50/80 p-4 rounded-xl border border-slate-200/80 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-xs font-bold text-slate-700">
                            Subject <span className="text-rose-500">*</span>
                          </label>
                          <button
                            type="button"
                            onClick={() => { setNewSubjectError(null); setShowNewSubjectModal(true); }}
                            className="text-[10px] text-indigo-600 hover:underline font-bold cursor-pointer"
                          >
                            + New
                          </button>
                        </div>
                        <select
                          value={qSubjectId}
                          onChange={(e) => {
                            setQSubjectId(e.target.value);
                            const firstTop = topics.find(t => t.subject_id === e.target.value);
                            setQTopicId(firstTop ? firstTop.id : '');
                          }}
                          className="w-full min-h-[42px] px-2.5 py-1.5 rounded-lg border border-slate-300 text-sm sm:text-xs font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none bg-white"
                        >
                          {subjects.map(s => (
                            <option key={s.id} value={s.id}>{s.name}</option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-xs font-bold text-slate-700">
                            Topic <span className="text-rose-500">*</span>
                          </label>
                          <button
                            type="button"
                            onClick={() => { setNewTopicError(null); setShowNewTopicModal(true); }}
                            className="text-[11px] text-blue-600 hover:underline font-bold cursor-pointer"
                          >
                            + New Topic
                          </button>
                        </div>
                        <select
                          value={qTopicId}
                          onChange={(e) => setQTopicId(e.target.value)}
                          className="w-full min-h-[42px] px-2.5 py-1.5 rounded-lg border border-slate-300 text-sm sm:text-xs font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none bg-white"
                        >
                          <option value="">-- Select Topic --</option>
                          {filteredTopics.map(t => (
                            <option key={t.id} value={t.id}>{t.name}</option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">
                          Subtopic
                        </label>
                        <input
                          type="text"
                          value={qSubtopic}
                          onChange={(e) => setQSubtopic(e.target.value)}
                          placeholder="e.g. Discount & Marked Price"
                          className="w-full min-h-[42px] px-2.5 py-1.5 rounded-lg border border-slate-300 text-sm sm:text-xs focus:ring-2 focus:ring-blue-500 focus:outline-none bg-white"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">
                          Difficulty
                        </label>
                        <select
                          value={qDifficulty}
                          onChange={(e) => setQDifficulty(e.target.value as any)}
                          className="w-full min-h-[42px] px-2.5 py-1.5 rounded-lg border border-slate-300 text-sm sm:text-xs font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none bg-white"
                        >
                          <option value="easy">Easy</option>
                          <option value="medium">Medium</option>
                          <option value="hard">Hard</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* Question Text Inputs */}
                  <div className="space-y-3">
                    <label className="text-xs font-bold text-slate-800 flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center space-x-1.5">
                        <FileText className="w-4 h-4 text-indigo-600" />
                        <span>Question Text <span className="text-rose-500">*</span></span>
                      </span>
                      <span className="text-[11px] font-normal text-slate-400">
                        Both English and Hindi can be entered
                      </span>
                    </label>

                    {(qLangMode === 'bilingual' || qLangMode === 'hi') && (
                      <div>
                        <div className="flex items-center justify-between text-xs font-semibold text-slate-600 mb-1">
                          <span>Question Statement (in Hindi):</span>
                        </div>
                        <textarea
                          rows={3}
                          value={qTextHi}
                          onChange={(e) => setQTextHi(e.target.value)}
                          placeholder="Write question statement in Hindi..."
                          className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none leading-relaxed font-sans"
                        />
                      </div>
                    )}

                    {(qLangMode === 'bilingual' || qLangMode === 'en') && (
                      <div>
                        <div className="flex items-center justify-between text-xs font-semibold text-slate-600 mb-1">
                          <span>Question Statement (in English):</span>
                        </div>
                        <textarea
                          rows={3}
                          value={qTextEn}
                          onChange={(e) => setQTextEn(e.target.value)}
                          placeholder="Write question statement in English..."
                          className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none leading-relaxed font-sans"
                        />
                      </div>
                    )}
                  </div>

                  {/* Question Diagram Upload */}
                  <div className="bg-slate-50/70 p-4 rounded-xl border border-slate-200">
                    <DriveImageUploader
                      label="Question Diagram / Image"
                      value={qImageUrl}
                      onChange={(url) => setQImageUrl(url)}
                      examName={examName.trim() || examCategory || undefined}
                      subjectName={subjects.find((s) => s.id === qSubjectId)?.name}
                    />
                  </div>

                  {/* Answer Options A, B, C, D */}
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="text-xs font-bold text-slate-800 flex items-center space-x-1.5">
                        <CheckSquare className="w-4 h-4 text-emerald-600" />
                        <span>Answer Options (A, B, C, D) - Select the correct answer via radio button:</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => setShowOptionImages(!showOptionImages)}
                        className="text-xs text-indigo-600 hover:underline font-bold flex items-center space-x-1 cursor-pointer"
                      >
                        <ImageIcon className="w-3.5 h-3.5" />
                        <span>{showOptionImages ? 'Hide Option Images' : '+ Add Option Images'}</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {[
                        {
                          key: 'A' as const,
                          en: optAEn,
                          setEn: setOptAEn,
                          hi: optAHi,
                          setHi: setOptAHi,
                          img: optAImg,
                          setImg: setOptAImg
                        },
                        {
                          key: 'B' as const,
                          en: optBEn,
                          setEn: setOptBEn,
                          hi: optBHi,
                          setHi: setOptBHi,
                          img: optBImg,
                          setImg: setOptBImg
                        },
                        {
                          key: 'C' as const,
                          en: optCEn,
                          setEn: setOptCEn,
                          hi: optCHi,
                          setHi: setOptCHi,
                          img: optCImg,
                          setImg: setOptCImg
                        },
                        {
                          key: 'D' as const,
                          en: optDEn,
                          setEn: setOptDEn,
                          hi: optDHi,
                          setHi: setOptDHi,
                          img: optDImg,
                          setImg: setOptDImg
                        }
                      ].map((opt) => (
                        <div
                          key={opt.key}
                          className={`p-3 rounded-xl border transition ${
                            correctAnswer === opt.key
                              ? 'bg-emerald-50/60 border-emerald-400 shadow-2xs'
                              : 'bg-white border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-2">
                            <label className="flex items-center space-x-2 cursor-pointer">
                              <input
                                type="radio"
                                name="correct_answer"
                                checked={correctAnswer === opt.key}
                                onChange={() => setCorrectAnswer(opt.key)}
                                className="text-emerald-600 focus:ring-emerald-500 w-4 h-4 cursor-pointer"
                              />
                              <span className="text-xs font-black text-slate-800">
                                Option {opt.key}{' '}
                                {correctAnswer === opt.key && (
                                  <span className="text-emerald-700 font-bold ml-1">✓ Correct Answer</span>
                                )}
                              </span>
                            </label>
                          </div>
                          <div className="space-y-1.5">
                            {(qLangMode === 'bilingual' || qLangMode === 'hi') && (
                              <input
                                type="text"
                                value={opt.hi}
                                onChange={(e) => opt.setHi(e.target.value)}
                                placeholder={`Option ${opt.key} (Hindi)`}
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                              />
                            )}
                            {(qLangMode === 'bilingual' || qLangMode === 'en') && (
                              <input
                                type="text"
                                value={opt.en}
                                onChange={(e) => opt.setEn(e.target.value)}
                                placeholder={`Option ${opt.key} (English)`}
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                              />
                            )}
                            {showOptionImages && (
                              <DriveImageUploader
                                label={`Option ${opt.key} Image`}
                                value={opt.img}
                                onChange={(url) => opt.setImg(url)}
                                compact={true}
                                examName={examName.trim() || examCategory || undefined}
                                subjectName={subjects.find((s) => s.id === qSubjectId)?.name}
                              />
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Solution & Detailed Explanation */}
                  <div className="bg-slate-50/80 p-4 rounded-xl border border-slate-200 space-y-3">
                    <label className="text-xs font-bold text-slate-800 flex items-center space-x-1.5">
                      <HelpCircle className="w-4 h-4 text-indigo-600" />
                      <span>Solution & Step-by-Step Explanation</span>
                    </label>

                    {(qLangMode === 'bilingual' || qLangMode === 'hi') && (
                      <div>
                        <span className="text-[11px] font-semibold text-slate-600 mb-1 block">
                          Explanation (Hindi):
                        </span>
                        <textarea
                          rows={2}
                          value={explanationHi}
                          onChange={(e) => setExplanationHi(e.target.value)}
                          placeholder="Write detailed step-by-step solution in Hindi..."
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        />
                      </div>
                    )}

                    {(qLangMode === 'bilingual' || qLangMode === 'en') && (
                      <div>
                        <span className="text-[11px] font-semibold text-slate-600 mb-1 block">
                          Explanation (English):
                        </span>
                        <textarea
                          rows={2}
                          value={explanationEn}
                          onChange={(e) => setExplanationEn(e.target.value)}
                          placeholder="Write detailed step-by-step solution..."
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 mb-1">
                          Reference / Source / PDF Page (Optional)
                        </label>
                        <input
                          type="text"
                          value={referenceSource}
                          onChange={(e) => setReferenceSource(e.target.value)}
                          placeholder="e.g. SSC CGL 2023 Tier-1 Shift 2, Page 14"
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 mb-1">
                          Question Marks & Penalty
                        </label>
                        <div className="flex items-center space-x-2">
                          <div className="flex-1">
                            <input
                              type="number"
                              step="0.5"
                              value={qMarks}
                              onChange={(e) => setQMarks(e.target.value)}
                              placeholder="Marks"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-bold focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                          </div>
                          <span className="text-xs text-slate-400">/</span>
                          <div className="flex-1">
                            <input
                              type="number"
                              step="0.05"
                              value={qNegMarks}
                              onChange={(e) => setQNegMarks(e.target.value)}
                              placeholder="Neg penalty"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-rose-600 focus:ring-2 focus:ring-rose-500 focus:outline-none"
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* BOTTOM FLOATING ACTION BAR */}
                <div className="px-3.5 sm:px-6 py-2.5 sm:py-3 bg-[#0F172A] text-white border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0 pb-safe">
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <button
                      type="button"
                      disabled={currentQIndex === 0}
                      onClick={handlePreviousQuestion}
                      className="px-3 py-2 min-h-[44px] sm:min-h-[40px] rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-white text-xs font-bold flex items-center space-x-1.5 transition border border-slate-700 cursor-pointer whitespace-nowrap"
                    >
                      <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                      <span>Previous</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleDuplicateQuestion}
                      className="px-3 py-2 min-h-[44px] sm:min-h-[40px] rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-bold flex items-center space-x-1.5 transition border border-slate-700 cursor-pointer whitespace-nowrap"
                      title="Duplicate Question"
                    >
                      <Copy className="w-3.5 h-3.5 shrink-0" />
                      <span>Duplicate</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleRequestDeleteQuestion}
                      className="px-3 py-2 min-h-[44px] sm:min-h-[40px] rounded-xl bg-rose-950/60 hover:bg-rose-900 text-rose-300 text-xs font-bold flex items-center space-x-1.5 transition border border-rose-800/60 cursor-pointer whitespace-nowrap"
                      title="Delete Question"
                    >
                      <Trash2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Delete</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 ml-auto">
                    <button
                      type="button"
                      onClick={handleSaveQuestion}
                      className="px-3.5 sm:px-4 py-2 min-h-[44px] sm:min-h-[40px] rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold flex items-center space-x-1.5 transition border border-slate-600 shadow-xs cursor-pointer whitespace-nowrap"
                    >
                      <Save className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                      <span>Save</span>
                    </button>

                    {currentQIndex < questions.length - 1 && (
                      <button
                        type="button"
                        onClick={handleNextQuestion}
                        className="px-3 py-2 min-h-[44px] sm:min-h-[40px] rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold flex items-center space-x-1.5 transition border border-slate-700 cursor-pointer whitespace-nowrap"
                      >
                        <span>Next Q</span>
                        <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleSaveAndAddNextQuestion}
                      className="px-4 sm:px-5 py-2 min-h-[44px] sm:min-h-[40px] rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center space-x-1.5 shadow-sm transition cursor-pointer whitespace-nowrap"
                    >
                      <span>Save &amp; Add Next</span>
                      <ArrowRight className="w-4 h-4 shrink-0" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: REVIEW, VALIDATION & FINALIZE */}
          {activeTab === 'review' && (
            <div className="flex-1 overflow-y-auto p-3.5 sm:p-6 max-w-5xl mx-auto w-full space-y-5 sm:space-y-6">
              {(() => {
                const audit = getAuditResults();
                return (
                  <div className="space-y-5 sm:space-y-6">
                    <div className="bg-white rounded-2xl p-4 sm:p-6 border border-slate-200 shadow-sm space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-100 pb-3">
                        <div>
                          <h3 className="text-base font-bold text-slate-900 flex items-center space-x-2">
                            <Shield className="w-5 h-5 text-indigo-600" />
                            <span>Exam Verification & Audit Report</span>
                          </h3>
                          <p className="text-xs text-slate-500 mt-0.5">
                            Verify question integrity before saving as draft or publishing live.
                          </p>
                        </div>
                        <button
                          onClick={() => setShowCbtHallPreview(true)}
                          className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 px-3 py-1.5 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition cursor-pointer w-full sm:w-auto justify-center"
                        >
                          <Monitor className="w-3.5 h-3.5 text-indigo-600" />
                          <span>Full CBT Hall Simulation</span>
                        </button>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
                        <div className="p-3 bg-white rounded-xl border border-slate-200">
                          <span className="text-[11px] font-bold text-slate-500 block">Total Questions</span>
                          <span className="font-display text-xl font-extrabold text-slate-900">{audit.total}</span>
                        </div>
                        <div className="p-3 bg-white rounded-xl border border-emerald-200">
                          <span className="text-[11px] font-bold text-emerald-700 block">Completed</span>
                          <span className="font-display text-xl font-extrabold text-emerald-700">{audit.completedCount}</span>
                        </div>
                        <div className="p-3 bg-white rounded-xl border border-amber-200">
                          <span className="text-[11px] font-bold text-amber-700 block">Missing Answer</span>
                          <span className="font-display text-xl font-extrabold text-amber-700">{audit.missingAnswerCount}</span>
                        </div>
                        <div className="p-3 bg-white rounded-xl border border-slate-200">
                          <span className="text-[11px] font-bold text-slate-500 block">Total Marks</span>
                          <span className="font-display text-xl font-extrabold text-blue-700">{audit.computedMarks}</span>
                        </div>
                      </div>

                      {audit.missingAnswerCount > 0 && (
                        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-center space-x-2">
                          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                          <span>
                            <strong>{audit.missingAnswerCount} questions</strong> do not have a correct answer selected. Please review before publishing.
                          </span>
                        </div>
                      )}

                      <div>
                        <h4 className="text-xs font-bold text-slate-700 mb-2">Subject Distribution:</h4>
                        <div className="flex flex-wrap gap-2">
                          {Object.entries(audit.subMap).map(([sName, count]) => (
                            <span key={sName} className="px-3 py-1 rounded-lg bg-indigo-50 border border-indigo-200 text-xs font-bold text-indigo-800">
                              {sName}: {count} Qs
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="border border-slate-200 rounded-xl overflow-x-auto">
                        <table className="w-full min-w-[540px] text-left text-xs">
                          <thead className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                            <tr>
                              <th className="py-2.5 px-3">#</th>
                              <th className="py-2.5 px-3">Subject & Topic</th>
                              <th className="py-2.5 px-3">Question Statement</th>
                              <th className="py-2.5 px-3">Answer</th>
                              <th className="py-2.5 px-3">Status</th>
                              <th className="py-2.5 px-3 text-right">Action</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 font-medium">
                            {questions.map((q, idx) => {
                              const subName = subjects.find(s => s.id === q.subject_id)?.name || 'General';
                              const topName = topics.find(t => t.id === q.topic_id)?.name || q.subtopic || 'General';
                              return (
                                <tr key={q.id || idx} className="hover:bg-slate-50/80">
                                  <td className="py-2 px-3 font-bold text-slate-800">{idx + 1}</td>
                                  <td className="py-2 px-3">
                                    <span className="font-semibold text-slate-800">{subName}</span>
                                    <span className="text-slate-400 block text-[11px]">{topName}</span>
                                  </td>
                                  <td className="py-2 px-3 max-w-xs truncate text-slate-600">
                                    {q.question_hi || q.question_en || '—'}
                                  </td>
                                  <td className="py-2 px-3 font-bold">
                                    {q.correct_answer ? (
                                      <span className="text-emerald-700">Option {q.correct_answer}</span>
                                    ) : (
                                      <span className="text-rose-600">Not Selected</span>
                                    )}
                                  </td>
                                  <td className="py-2 px-3">
                                    {q.status === 'completed' ? (
                                      <span className="text-[10px] text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded font-bold">
                                        Complete
                                      </span>
                                    ) : (
                                      <span className="text-[10px] text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded font-bold">
                                        Check
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-2 px-3 text-right">
                                    <button
                                      onClick={() => {
                                        loadQuestionIntoForm(q, idx);
                                        setActiveTab('builder');
                                      }}
                                      className="text-indigo-600 hover:text-indigo-800 font-bold hover:underline cursor-pointer"
                                    >
                                      Edit
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <div className="bg-white rounded-2xl p-4 sm:p-6 border border-slate-200 shadow-sm space-y-4">
                      <h4 className="text-sm font-black text-slate-900">
                        Choose Finalization Action:
                      </h4>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="p-4 rounded-xl border border-slate-300 bg-slate-50/60 hover:bg-slate-100/60 transition flex flex-col justify-between space-y-3">
                          <div>
                            <div className="flex items-center space-x-2 text-slate-800 font-bold text-sm mb-1">
                              <Save className="w-4 h-4 text-slate-600" />
                              <span>SAVE AS DRAFT</span>
                            </div>
                            <p className="text-xs text-slate-500 leading-relaxed">
                              Saves all exam details and questions safely to the database. The exam remains in <strong>Draft Status</strong> and will <strong>NOT</strong> appear in students&apos; live examination lists until you explicitly publish it.
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={saving}
                            onClick={handleSaveAsDraft}
                            className="w-full bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs py-2.5 rounded-xl transition shadow-xs disabled:opacity-50 flex items-center justify-center space-x-1.5 cursor-pointer"
                          >
                            <Save className="w-3.5 h-3.5" />
                            <span>{saving ? 'Saving Draft...' : 'Save As Draft (Unpublished)'}</span>
                          </button>
                        </div>

                        <div className="p-4 rounded-xl border border-indigo-300 bg-indigo-50/50 hover:bg-indigo-50 transition flex flex-col justify-between space-y-3">
                          <div>
                            <div className="flex items-center space-x-2 text-indigo-950 font-bold text-sm mb-1">
                              <Send className="w-4 h-4 text-indigo-600" />
                              <span>FINALIZE &amp; PUBLISH EXAM</span>
                            </div>
                            <p className="text-xs text-indigo-900/80 leading-relaxed">
                              Locks the question set and publishes the exam immediately to candidates as a <strong>Live CBT Test</strong> (or Scheduled if start date is in the future).
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={saving}
                            onClick={handleFinalizeAndPublish}
                            className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs py-2.5 rounded-xl transition shadow-md shadow-indigo-600/30 disabled:opacity-50 flex items-center justify-center space-x-1.5 cursor-pointer"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>{saving ? 'Publishing...' : 'Finalize & Publish Now'}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}
        </div>
      </div>

      {/* MODAL: INLINE NEW TOPIC CREATION */}
      {showNewTopicModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl p-5 max-w-sm w-full border border-slate-200 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b pb-2">
              <h4 className="font-bold text-sm text-slate-800">Add New Topic</h4>
              <button onClick={() => setShowNewTopicModal(false)} className="cursor-pointer">
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>
            {newTopicError && (
              <div className="p-2 rounded-lg bg-rose-50 text-rose-700 text-xs font-semibold">
                {newTopicError}
              </div>
            )}
            <div>
              <label className="text-xs font-semibold text-slate-600 mb-1 block">Topic Name</label>
              <input
                type="text"
                autoFocus
                value={newTopicName}
                onChange={(e) => setNewTopicName(e.target.value)}
                placeholder="e.g. Compound Interest & Installments"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-end space-x-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewTopicModal(false)}
                className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreateTopic}
                className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold cursor-pointer"
              >
                Create Topic
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: INLINE NEW SUBJECT CREATION */}
      {showNewSubjectModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl p-5 max-w-sm w-full border border-slate-200 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b pb-2">
              <h4 className="font-bold text-sm text-slate-800">Add New Subject</h4>
              <button onClick={() => setShowNewSubjectModal(false)} className="cursor-pointer">
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>
            {newSubjectError && (
              <div className="p-2 rounded-lg bg-rose-50 text-rose-700 text-xs font-semibold">
                {newSubjectError}
              </div>
            )}
            <div>
              <label className="text-xs font-semibold text-slate-600 mb-1 block">Subject Name</label>
              <input
                type="text"
                autoFocus
                value={newSubjectName}
                onChange={(e) => setNewSubjectName(e.target.value)}
                placeholder="e.g. Computer Aptitude & General Science"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-end space-x-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewSubjectModal(false)}
                className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreateSubject}
                className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold cursor-pointer"
              >
                Create Subject
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: QUESTION BANK PICKER */}
      {showBankPickerModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-2.5 sm:p-4">
          <div className="bg-white rounded-2xl max-w-3xl w-full h-[88vh] sm:h-[80vh] border border-slate-200 shadow-2xl flex flex-col overflow-hidden">
            <div className="p-3.5 sm:p-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <h4 className="font-bold text-sm text-slate-800 flex items-center space-x-2">
                <BookOpen className="w-4 h-4 text-indigo-600" />
                <span>Import Question from Question Bank</span>
              </h4>
              <button onClick={() => setShowBankPickerModal(false)} className="cursor-pointer">
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <div className="p-3 border-b border-slate-200 flex flex-wrap sm:flex-nowrap items-center gap-2 sm:gap-3 bg-white">
              <input
                type="text"
                value={bankSearch}
                onChange={(e) => setBankSearch(e.target.value)}
                placeholder="Search question bank by keyword..."
                className="w-full sm:flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
              />
              <select
                value={bankSubFilter}
                onChange={(e) => setBankSubFilter(e.target.value)}
                className="w-full sm:w-auto min-w-0 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold bg-white"
              >
                <option value="all">All Subjects</option>
                {subjects.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {bankQuestions
                .filter(q => {
                  if (bankSubFilter !== 'all' && q.subject_id !== bankSubFilter) return false;
                  if (bankSearch) {
                    const text = `${q.question_en} ${q.question_hi}`.toLowerCase();
                    if (!text.includes(bankSearch.toLowerCase())) return false;
                  }
                  return true;
                })
                .map((q) => (
                  <div
                    key={q.id}
                    className="p-3 rounded-xl border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/30 transition flex items-start justify-between space-x-3"
                  >
                    <div className="flex-1">
                      <div className="flex items-center space-x-2 text-[10px] text-slate-500 mb-1">
                        <span className="font-bold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded">
                          {q.subject_name || 'Subject'}
                        </span>
                        <span>•</span>
                        <span>{q.difficulty}</span>
                      </div>
                      <p className="text-xs text-slate-800 font-medium">
                        {q.question_hi || q.question_en}
                      </p>
                    </div>
                    <button
                      onClick={() => handleSelectBankQuestion(q)}
                      className="px-3 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold shrink-0 cursor-pointer"
                    >
                      + Import
                    </button>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}

      {/* MODAL: SINGLE QUESTION CARD PREVIEW */}
      {previewCardQuestion && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-3 sm:p-4">
          <div className="bg-white rounded-2xl p-4 sm:p-6 max-w-xl w-full max-h-[90vh] overflow-y-auto border border-slate-200 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b pb-2">
              <span className="text-xs font-black uppercase text-indigo-700">
                Question Preview ({previewCardQuestion.question_id_code})
              </span>
              <button onClick={() => setPreviewCardQuestion(null)} className="cursor-pointer">
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <div className="space-y-3">
              <div className="text-sm font-semibold text-slate-900 leading-relaxed font-sans">
                {previewCardQuestion.question_hi && (
                  <p className="mb-2">{previewCardQuestion.question_hi}</p>
                )}
                {previewCardQuestion.question_en && (
                  <p className="text-slate-700 font-normal">{previewCardQuestion.question_en}</p>
                )}
              </div>
              {previewCardQuestion.image_url && (
                <div className="max-w-md mx-auto p-2 bg-slate-100 rounded-xl">
                  <SafeImage
                    src={previewCardQuestion.image_url}
                    alt="Question Diagram"
                    className="max-h-56 mx-auto object-contain rounded"
                    fallbackLabel="Diagram unavailable"
                    showEnlargeIcon
                  />
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2">
                {[
                  { key: 'A', en: previewCardQuestion.option_a_en, hi: previewCardQuestion.option_a_hi, img: previewCardQuestion.option_a_image_url },
                  { key: 'B', en: previewCardQuestion.option_b_en, hi: previewCardQuestion.option_b_hi, img: previewCardQuestion.option_b_image_url },
                  { key: 'C', en: previewCardQuestion.option_c_en, hi: previewCardQuestion.option_c_hi, img: previewCardQuestion.option_c_image_url },
                  { key: 'D', en: previewCardQuestion.option_d_en, hi: previewCardQuestion.option_d_hi, img: previewCardQuestion.option_d_image_url }
                ].map((opt) => (
                  <div
                    key={opt.key}
                    className={`p-2.5 rounded-xl border text-xs ${
                      previewCardQuestion.correct_answer === opt.key
                        ? 'bg-emerald-50 border-emerald-400 font-bold text-emerald-900'
                        : 'bg-slate-50 border-slate-200 text-slate-700'
                    }`}
                  >
                    <span className="font-black mr-1">({opt.key})</span>
                    <span>{opt.hi || opt.en || 'Empty'}</span>
                    {opt.img && (
                      <div className="mt-1">
                        <SafeImage
                          src={opt.img}
                          alt={`Option ${opt.key}`}
                          className="max-h-16 object-contain rounded border border-slate-200 bg-white"
                          fallbackLabel={`Option ${opt.key} image`}
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
            <div className="flex justify-end pt-2">
              <button
                onClick={() => setPreviewCardQuestion(null)}
                className="px-4 py-1.5 bg-slate-800 text-white rounded-lg text-xs font-bold cursor-pointer"
              >
                Close Preview
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: FULL REALISTIC CBT STUDENT TEST HALL SIMULATION */}
      {showCbtHallPreview && (
        <div className="fixed inset-0 z-70 flex flex-col bg-slate-900">
          <div className="bg-slate-800 text-white px-3.5 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-slate-700 shrink-0">
            <div className="flex items-center space-x-2.5 sm:space-x-3 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center font-black text-white text-xs shrink-0">
                CBT
              </div>
              <div className="min-w-0">
                <h3 className="font-bold text-xs sm:text-sm text-white truncate">
                  {examName || 'Pariksha CBT Examination'}
                </h3>
                <span className="text-[10px] text-emerald-400 font-mono block truncate">
                  SIMULATION PREVIEW (Admin Inspection Mode)
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-xs font-mono">
              <div className="bg-slate-900 px-2.5 sm:px-3 py-1.5 rounded-lg border border-slate-700 text-amber-300 flex items-center space-x-1.5">
                <Clock className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-amber-400" />
                <span>Time Left: {durationMinutes}:00</span>
              </div>

              <div className="flex items-center bg-slate-900 rounded-lg p-0.5 border border-slate-700 text-xs">
                <button
                  onClick={() => setCbtLanguage('hi')}
                  className={`px-2.5 py-1 rounded font-bold cursor-pointer ${cbtLanguage === 'hi' ? 'bg-indigo-600 text-white' : 'text-slate-400'}`}
                >
                  Hindi
                </button>
                <button
                  onClick={() => setCbtLanguage('en')}
                  className={`px-2.5 py-1 rounded font-bold cursor-pointer ${cbtLanguage === 'en' ? 'bg-indigo-600 text-white' : 'text-slate-400'}`}
                >
                  English
                </button>
              </div>

              <button
                onClick={() => setShowCbtHallPreview(false)}
                className="bg-rose-600 hover:bg-rose-700 text-white px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center space-x-1 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>Exit Simulation</span>
              </button>
            </div>
          </div>

          <div className="flex-1 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden bg-slate-100">
            <div className="flex-1 flex flex-col lg:overflow-y-auto p-3.5 sm:p-6">
              {(() => {
                const activeQ = questions[cbtPreviewQIndex];
                if (!activeQ) return null;
                const qStatement = cbtLanguage === 'hi' ? (activeQ.question_hi || activeQ.question_en) : (activeQ.question_en || activeQ.question_hi);

                return (
                  <div className="bg-white rounded-2xl p-4 sm:p-6 border border-slate-200 shadow-sm flex-1 flex flex-col justify-between space-y-5">
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 mb-4">
                        <span className="text-base font-black text-slate-800">
                          Question No. {cbtPreviewQIndex + 1}
                        </span>
                        <div className="flex items-center space-x-3 text-xs">
                          <span className="text-emerald-700 font-bold bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                            +{activeQ.marks || 2} Marks
                          </span>
                          <span className="text-rose-700 font-bold bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                            -{activeQ.negative_marks ?? 0.5} Negative
                          </span>
                        </div>
                      </div>

                      <p className="text-base font-semibold text-slate-900 leading-relaxed font-sans mb-4">
                        {qStatement || 'No text provided for this question.'}
                      </p>

                      {activeQ.image_url && (
                        <div className="my-4 p-3.5 bg-slate-50 border border-slate-200 rounded-2xl max-w-2xl mx-auto w-full flex flex-col items-center justify-center">
                          <SafeImage
                            src={activeQ.image_url}
                            alt="Question Diagram"
                            className="max-h-72 object-contain rounded-xl"
                            fallbackLabel="Question diagram unavailable"
                            showEnlargeIcon
                          />
                        </div>
                      )}

                      <div className="space-y-3 pt-2">
                        {[
                          { key: 'A', en: activeQ.option_a_en, hi: activeQ.option_a_hi, img: activeQ.option_a_image_url },
                          { key: 'B', en: activeQ.option_b_en, hi: activeQ.option_b_hi, img: activeQ.option_b_image_url },
                          { key: 'C', en: activeQ.option_c_en, hi: activeQ.option_c_hi, img: activeQ.option_c_image_url },
                          { key: 'D', en: activeQ.option_d_en, hi: activeQ.option_d_hi, img: activeQ.option_d_image_url }
                        ].map((opt) => {
                          const optText = cbtLanguage === 'hi' ? (opt.hi || opt.en) : (opt.en || opt.hi);
                          const isSelected = cbtAnswers[cbtPreviewQIndex] === opt.key;

                          return (
                            <label
                              key={opt.key}
                              className={`flex items-start space-x-3 p-3.5 rounded-xl border cursor-pointer transition ${
                                isSelected
                                  ? 'bg-indigo-50 border-indigo-500 shadow-2xs'
                                  : 'bg-white hover:bg-slate-50 border-slate-200'
                              }`}
                            >
                              <input
                                type="radio"
                                name="cbt_radio"
                                checked={isSelected}
                                onChange={() => setCbtAnswers({ ...cbtAnswers, [cbtPreviewQIndex]: opt.key })}
                                className="mt-1 text-indigo-600 focus:ring-indigo-500 w-4 h-4 cursor-pointer"
                              />
                              <div className="flex-1">
                                <span className="font-black text-slate-800 mr-2">({opt.key})</span>
                                <span className="text-sm font-medium text-slate-800">{optText || '—'}</span>
                                {opt.img && (
                                  <div className="mt-2">
                                    <SafeImage
                                      src={opt.img}
                                      alt={`Option ${opt.key}`}
                                      className="max-h-24 object-contain rounded border border-slate-200 bg-white"
                                      fallbackLabel={`Option ${opt.key} image`}
                                    />
                                  </div>
                                )}
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const newReviews = { ...cbtReviewMarks, [cbtPreviewQIndex]: !cbtReviewMarks[cbtPreviewQIndex] };
                            setCbtReviewMarks(newReviews);
                            if (cbtPreviewQIndex < questions.length - 1) setCbtPreviewQIndex(cbtPreviewQIndex + 1);
                          }}
                          className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 text-xs font-bold transition cursor-pointer whitespace-nowrap"
                        >
                          Mark Review &amp; Next
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const copy = { ...cbtAnswers };
                            delete copy[cbtPreviewQIndex];
                            setCbtAnswers(copy);
                          }}
                          className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200 text-xs font-bold transition cursor-pointer whitespace-nowrap"
                        >
                          Clear
                        </button>
                      </div>

                      <div className="flex items-center space-x-2 ml-auto">
                        <button
                          type="button"
                          disabled={cbtPreviewQIndex === 0}
                          onClick={() => setCbtPreviewQIndex(cbtPreviewQIndex - 1)}
                          className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-200 text-slate-700 disabled:opacity-40 text-xs font-bold transition cursor-pointer whitespace-nowrap"
                        >
                          Previous
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (cbtPreviewQIndex < questions.length - 1) {
                              setCbtPreviewQIndex(cbtPreviewQIndex + 1);
                            }
                          }}
                          className="min-h-[44px] px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition shadow-xs cursor-pointer whitespace-nowrap"
                        >
                          Save &amp; Next
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>

            <div className="w-full lg:w-80 bg-white border-t lg:border-t-0 lg:border-l border-slate-200 p-4 flex flex-col justify-between shrink-0">
              <div>
                <h4 className="font-bold text-xs text-slate-800 uppercase tracking-wider mb-3">
                  Question Palette ({questions.length})
                </h4>

                <div className="grid grid-cols-2 gap-2 text-[10px] text-slate-600 mb-4 bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                  <div className="flex items-center space-x-1.5">
                    <span className="w-3.5 h-3.5 rounded bg-emerald-500 shrink-0"></span>
                    <span>Answered</span>
                  </div>
                  <div className="flex items-center space-x-1.5">
                    <span className="w-3.5 h-3.5 rounded bg-rose-500 shrink-0"></span>
                    <span>Not Answered</span>
                  </div>
                  <div className="flex items-center space-x-1.5">
                    <span className="w-3.5 h-3.5 rounded bg-purple-500 shrink-0"></span>
                    <span>Marked Review</span>
                  </div>
                  <div className="flex items-center space-x-1.5">
                    <span className="w-3.5 h-3.5 rounded bg-slate-200 shrink-0"></span>
                    <span>Not Visited</span>
                  </div>
                </div>

                <div className="grid grid-cols-5 gap-2 max-h-[50vh] overflow-y-auto p-1">
                  {questions.map((_, idx) => {
                    const isAnswered = cbtAnswers[idx] !== undefined;
                    const isReviewed = cbtReviewMarks[idx] === true;
                    const isCurrent = idx === cbtPreviewQIndex;

                    let bgClass = 'bg-slate-200 text-slate-700 hover:bg-slate-300';
                    if (isReviewed) bgClass = 'bg-purple-600 text-white';
                    else if (isAnswered) bgClass = 'bg-emerald-600 text-white';

                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setCbtPreviewQIndex(idx)}
                        className={`h-9 rounded-lg font-black text-xs transition flex items-center justify-center relative cursor-pointer ${bgClass} ${
                          isCurrent ? 'ring-2 ring-indigo-600 ring-offset-2' : ''
                        }`}
                      >
                        {idx + 1}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowCbtHallPreview(false)}
                  className="w-full bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs py-2.5 rounded-xl transition shadow-xs cursor-pointer"
                >
                  Return to Builder Screen
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Delete Active Question */}
      <ConfirmModal
        isOpen={showDeleteQuestionConfirm}
        title="Delete Question"
        message={`Are you sure you want to remove Question ${currentQIndex + 1} from this exam draft?`}
        confirmText="Yes, Delete Question"
        onConfirm={confirmDeleteQuestion}
        onCancel={() => setShowDeleteQuestionConfirm(false)}
      />

      {/* Confirm Publish With Incomplete Questions */}
      <ConfirmModal
        isOpen={Boolean(publishConfirmInfo)}
        title="Publish Exam With Incomplete Questions?"
        message={`There are ${publishConfirmInfo?.missingAnswerCount || 0} question(s) missing a correct answer and ${publishConfirmInfo?.incompleteCount || 0} incomplete question(s). Do you still want to finalize and publish this exam?`}
        confirmText="Yes, Publish Anyway"
        loading={saving}
        onConfirm={performFinalizeAndPublish}
        onCancel={() => setPublishConfirmInfo(null)}
      />
    </div>
  );
};
