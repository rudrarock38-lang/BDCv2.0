import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Exam, Question, SavedAnswer, ExamResult } from '../../types';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../api/client';
import { SafeImage } from '../common/SafeImage';
import {
  Clock,
  ChevronLeft,
  ChevronRight,
  Bookmark,
  RotateCcw,
  Send,
  AlertTriangle,
  ShieldAlert,
  User as UserIcon,
  HelpCircle,
  Eye,
  Check,
  X,
  Layers,
  LayoutGrid,
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  Calculator as CalculatorIcon,
} from 'lucide-react';
import { StudentCalculator } from './StudentCalculator';
import { detectMathOrReasoningQuestion } from '../../lib/safeCalculator';
import { syncStudentAttemptToFirestore } from '../../lib/firestoreSync';

interface CBTExamScreenProps {
  exam: Exam;
  onExamSubmitted: (result: ExamResult) => void;
  onExitExam: () => void;
}

const groupQuestionsBySubject = (qs: Question[]): Question[] => {
  if (!qs || qs.length === 0) return [];
  const subjectGroups = new Map<string, Question[]>();
  qs.forEach((q) => {
    const key = q.subject_id || 'general';
    if (!subjectGroups.has(key)) {
      subjectGroups.set(key, []);
    }
    subjectGroups.get(key)!.push(q);
  });
  const sorted: Question[] = [];
  subjectGroups.forEach((group) => {
    sorted.push(...group);
  });
  return sorted;
};

export const CBTExamScreen: React.FC<CBTExamScreenProps> = ({
  exam,
  onExamSubmitted,
  onExitExam,
}) => {
  const { user } = useAuth();

  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, SavedAnswer>>({});
  const [language, setLanguage] = useState<'en' | 'hi'>('en');

  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('all');
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [questionViewMode, setQuestionViewMode] = useState<'split' | 'grid'>('split');
  const [paletteDrawerOpen, setPaletteDrawerOpen] = useState(false);
  const [isPaletteCollapsed, setIsPaletteCollapsed] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [sectionNotice, setSectionNotice] = useState<string | null>(null);
  const sectionNoticeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [remainingSeconds, setRemainingSeconds] = useState<number>(exam.duration_minutes * 60);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [initError, setInitError] = useState<string | null>(null);

  const [tabViolations, setTabViolations] = useState(0);
  const [showSecurityWarning, setShowSecurityWarning] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');

  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [submitReason, setSubmitReason] = useState<'user' | 'time_up'>('user');

  const [calculatorAllowed, setCalculatorAllowed] = useState<boolean>(
    exam.calculator_enabled !== 0 && exam.calculator_enabled !== false
  );
  const [calcOpen, setCalcOpen] = useState(false);
  const [calcPinned, setCalcPinned] = useState(false);
  const [calcUserDismissed, setCalcUserDismissed] = useState(false);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const attemptIdRef = useRef<string | null>(null);
  attemptIdRef.current = attemptId;
  const isSubmittingRef = useRef<boolean>(false);

  const toggleFullscreen = () => {
    try {
      if (!document.fullscreenElement) {
        document.documentElement
          .requestFullscreen()
          .then(() => setIsFullscreen(true))
          .catch(() => {});
      } else if (document.exitFullscreen) {
        document
          .exitFullscreen()
          .then(() => setIsFullscreen(false))
          .catch(() => {});
      }
    } catch {
      // ignore fullscreen restrictions in iframe
    }
  };

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const showSectionNotice = (msg: string) => {
    if (sectionNoticeTimeoutRef.current) clearTimeout(sectionNoticeTimeoutRef.current);
    setSectionNotice(msg);
    sectionNoticeTimeoutRef.current = setTimeout(() => {
      setSectionNotice(null);
    }, 2800);
  };

  useEffect(() => {
    if (questions.length === 0) return;
    const curQuestion = questions[currentIndex];
    if (curQuestion && selectedSubjectId !== 'all') {
      const curSubId = curQuestion.subject_id || 'general';
      if (curSubId !== selectedSubjectId) {
        setSelectedSubjectId(curSubId);
      }
    }
  }, [currentIndex, questions, selectedSubjectId]);

  useEffect(() => {
    if (!user) return;
    initSession();

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (sectionNoticeTimeoutRef.current) clearTimeout(sectionNoticeTimeoutRef.current);
    };
  }, [user]);

  const getBackupKey = () => (user?.id && exam?.id ? `pariksha_cbt_backup_${exam.id}_${user.id}` : '');

  const initSession = async () => {
    try {
      setLoading(true);
      const res = await api.startExamAttempt(exam.id, user!.id);

      if (res.already_completed && res.attempt_id) {
        const key = getBackupKey();
        if (key) {
          try { localStorage.removeItem(key); } catch { /* ignore */ }
        }
        const existingRes = await api.getAttemptResult(res.attempt_id);
        onExamSubmitted(existingRes.result);
        return;
      }

      attemptIdRef.current = res.attempt_id;
      setAttemptId(res.attempt_id);
      if (user?.id) {
        void syncStudentAttemptToFirestore({
          id: res.attempt_id,
          exam_id: exam.id,
          student_id: user.id,
          status: 'in_progress',
          start_time: new Date().toISOString(),
        });
      }
      if (res.calculator_enabled !== undefined) {
        setCalculatorAllowed(Boolean(res.calculator_enabled));
      }
      const organizedQuestions = groupQuestionsBySubject(res.questions || []);
      setQuestions(organizedQuestions);
      setRemainingSeconds(res.remaining_seconds);

      let localBackup: Record<string, SavedAnswer> = {};
      const key = getBackupKey();
      if (key) {
        try {
          const raw = localStorage.getItem(key);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
              localBackup = parsed.answers && typeof parsed.answers === 'object' ? parsed.answers : parsed;
            }
          }
        } catch {
          localBackup = {};
        }
      }

      const initialAnswers: Record<string, SavedAnswer> = {};
      organizedQuestions.forEach((q, idx) => {
        const saved = res.saved_answers?.[q.id];
        const backed = localBackup?.[q.id];
        initialAnswers[q.id] = {
          question_id: q.id,
          selected_option: saved?.selected_option || backed?.selected_option || null,
          is_marked_for_review: saved
            ? Boolean(saved.is_marked_for_review)
            : backed
            ? Boolean(backed.is_marked_for_review)
            : false,
          is_visited:
            idx === 0
              ? true
              : saved
              ? Boolean(saved.is_visited)
              : backed
              ? Boolean(backed.is_visited)
              : false,
        };
      });
      setAnswers(initialAnswers);
      if (organizedQuestions.length > 0) {
        setSelectedSubjectId(organizedQuestions[0].subject_id || 'general');
      }
    } catch (err: any) {
      setInitError(err.message || 'Failed to initialize exam session');
    } finally {
      setLoading(false);
    }
  };

  // Mirror every answer change to localStorage so 5-hour+ exams survive refresh/Wi-Fi drops
  useEffect(() => {
    const key = getBackupKey();
    if (!key || loading || Object.keys(answers).length === 0) return;
    try {
      localStorage.setItem(
        key,
        JSON.stringify({
          exam_id: exam.id,
          attempt_id: attemptIdRef.current || attemptId,
          updated_at: Date.now(),
          answers,
        })
      );
    } catch {
      // ignore storage quota errors
    }
  }, [answers, loading, exam.id, attemptId]);

  // Silent session keep-alive every 5 minutes during long exams (2h-5h+)
  useEffect(() => {
    if (loading || isSubmitting) return;
    const keepAlive = setInterval(() => {
      void api.checkSession().catch(() => {});
    }, 5 * 60 * 1000);
    return () => clearInterval(keepAlive);
  }, [loading, isSubmitting]);

  useEffect(() => {
    if (loading || remainingSeconds <= 0 || isSubmitting) return;

    timerRef.current = setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          if (timerRef.current) clearInterval(timerRef.current);
          handleAutoSubmitTimeUp();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [loading, isSubmitting]);

  useEffect(() => {
    const handleVisibilityChange = async () => {
      if (document.hidden && attemptIdRef.current && !isSubmitting) {
        try {
          const res = await api.recordTabSwitch(attemptIdRef.current);
          setTabViolations(res.tab_switches);
          setShowSecurityWarning(true);
        } catch {
          // silent
        }
      }
    };

    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!isSubmitting) {
        e.preventDefault();
        e.returnValue = '';
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    document.addEventListener('contextmenu', handleContextMenu);
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      document.removeEventListener('contextmenu', handleContextMenu);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [isSubmitting]);

  const currentQuestion = questions[currentIndex];
  const currentAnswer = currentQuestion ? answers[currentQuestion.id] : null;

  const calcDetection = useMemo(
    () => detectMathOrReasoningQuestion(currentQuestion),
    [currentQuestion]
  );

  useEffect(() => {
    if (!calculatorAllowed) {
      setCalcOpen(false);
      return;
    }
    if (calcPinned) {
      setCalcOpen(true);
      return;
    }
    if (calcDetection.isMathOrReasoning) {
      if (!calcUserDismissed && typeof window !== 'undefined' && window.innerWidth >= 768) {
        setCalcOpen(true);
      }
    } else {
      setCalcOpen(false);
    }
  }, [calculatorAllowed, currentQuestion?.id, calcDetection.isMathOrReasoning, calcPinned, calcUserDismissed]);

  const handleToggleCalculator = () => {
    if (calcOpen) {
      setCalcOpen(false);
      if (calcDetection.isMathOrReasoning) {
        setCalcUserDismissed(true);
      }
    } else {
      setCalcUserDismissed(false);
      setCalcOpen(true);
    }
  };

  const handleCloseCalculator = () => {
    setCalcOpen(false);
    if (calcDetection.isMathOrReasoning) {
      setCalcUserDismissed(true);
    }
  };

  const pendingRetryRef = useRef<{
    qId: string;
    option: string | null;
    markedForReview: boolean;
    visited: boolean;
  } | null>(null);

  const saveAnswerToServer = async (
    qId: string,
    option: string | null,
    markedForReview: boolean,
    visited: boolean,
    isRetry = false
  ) => {
    const activeAttemptId = attemptIdRef.current || attemptId;
    if (!activeAttemptId) return;
    if (!isRetry) setSaveStatus('saving');
    const payload = {
      attempt_id: activeAttemptId,
      exam_id: exam.id,
      question_id: qId,
      selected_option: option,
      is_marked_for_review: markedForReview,
      is_visited: visited,
    };
    try {
      await api.saveAnswer(payload);
      pendingRetryRef.current = null;
      setSaveStatus('saved');
    } catch {
      pendingRetryRef.current = { qId, option, markedForReview, visited };
      if (!isRetry) {
        try {
          await new Promise((r) => setTimeout(r, 800));
          await api.saveAnswer(payload);
          pendingRetryRef.current = null;
          setSaveStatus('saved');
          return;
        } catch {
          // fall through to error state; background auto-retry will recover it
        }
      }
      setSaveStatus('error');
    }
  };

  // Auto-retry failed live saves in the background even with zero mouse/user interaction
  useEffect(() => {
    if (saveStatus !== 'error') return;
    const timer = window.setInterval(() => {
      const pending = pendingRetryRef.current;
      if (!pending) {
        setSaveStatus('saved');
        return;
      }
      void saveAnswerToServer(
        pending.qId,
        pending.option,
        pending.markedForReview,
        pending.visited,
        true
      );
    }, 5000);
    return () => window.clearInterval(timer);
  }, [saveStatus, exam.id]);

  const handleSelectOption = (optionLetter: 'A' | 'B' | 'C' | 'D') => {
    if (!currentQuestion) return;

    const updatedAnswer: SavedAnswer = {
      question_id: currentQuestion.id,
      selected_option: optionLetter,
      is_marked_for_review: currentAnswer?.is_marked_for_review || false,
      is_visited: true,
    };

    setAnswers((prev) => ({
      ...prev,
      [currentQuestion.id]: updatedAnswer,
    }));

    saveAnswerToServer(
      currentQuestion.id,
      optionLetter,
      updatedAnswer.is_marked_for_review,
      true
    );
  };

  const handleClearResponse = () => {
    if (!currentQuestion) return;

    const updatedAnswer: SavedAnswer = {
      question_id: currentQuestion.id,
      selected_option: null,
      is_marked_for_review: false,
      is_visited: true,
    };

    setAnswers((prev) => ({
      ...prev,
      [currentQuestion.id]: updatedAnswer,
    }));

    saveAnswerToServer(currentQuestion.id, null, false, true);
  };

  const handleMarkForReviewAndNext = () => {
    if (!currentQuestion) return;

    const updatedAnswer: SavedAnswer = {
      question_id: currentQuestion.id,
      selected_option: currentAnswer?.selected_option || null,
      is_marked_for_review: true,
      is_visited: true,
    };

    setAnswers((prev) => ({
      ...prev,
      [currentQuestion.id]: updatedAnswer,
    }));

    saveAnswerToServer(currentQuestion.id, updatedAnswer.selected_option, true, true);
    goToNextQuestion();
  };

  const handleSaveAndNext = () => {
    if (!currentQuestion) return;

    const updatedAnswer: SavedAnswer = {
      question_id: currentQuestion.id,
      selected_option: currentAnswer?.selected_option || null,
      is_marked_for_review: false,
      is_visited: true,
    };

    setAnswers((prev) => ({
      ...prev,
      [currentQuestion.id]: updatedAnswer,
    }));

    saveAnswerToServer(currentQuestion.id, updatedAnswer.selected_option, false, true);
    goToNextQuestion();
  };

  const sections = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number; firstIndex: number }>();
    questions.forEach((q, idx) => {
      const subId = q.subject_id || 'general';
      const subName = q.subject_name || 'General Section';
      if (!map.has(subId)) {
        map.set(subId, { id: subId, name: subName, count: 0, firstIndex: idx });
      }
      map.get(subId)!.count += 1;
    });
    return Array.from(map.values());
  }, [questions]);

  const currentSecQuestions = useMemo(() => {
    if (!currentQuestion) return [];
    const curSub = currentQuestion.subject_id || 'general';
    return questions.filter((q) => (q.subject_id || 'general') === curSub);
  }, [questions, currentQuestion]);

  const secQuestionNumber = useMemo(() => {
    if (!currentQuestion) return 1;
    const idx = currentSecQuestions.findIndex((q) => q.id === currentQuestion.id);
    return idx >= 0 ? idx + 1 : 1;
  }, [currentSecQuestions, currentQuestion]);

  const paletteQuestions = useMemo(() => {
    if (selectedSubjectId === 'all') {
      return questions;
    }
    return questions.filter((q) => (q.subject_id || 'general') === selectedSubjectId);
  }, [questions, selectedSubjectId]);

  const goToNextQuestion = () => {
    if (questions.length === 0) return;

    if (selectedSubjectId !== 'all') {
      const secQs = paletteQuestions;
      const currentPosInSec = secQs.findIndex((q) => q.id === currentQuestion?.id);

      if (currentPosInSec >= 0 && currentPosInSec < secQs.length - 1) {
        const nextQ = secQs[currentPosInSec + 1];
        const nextGlobalIdx = questions.findIndex((q) => q.id === nextQ.id);
        if (nextGlobalIdx >= 0) {
          setCurrentIndex(nextGlobalIdx);
          markAsVisited(nextQ.id);
          return;
        }
      }

      const currentSecIdx = sections.findIndex((s) => s.id === selectedSubjectId);
      if (currentSecIdx >= 0 && currentSecIdx < sections.length - 1) {
        const nextSec = sections[currentSecIdx + 1];
        setSelectedSubjectId(nextSec.id);
        const nextQ = questions[nextSec.firstIndex];
        if (nextQ) {
          setCurrentIndex(nextSec.firstIndex);
          markAsVisited(nextQ.id);
          showSectionNotice(`Section completed. Moved to next section: ${nextSec.name}`);
          return;
        }
      } else {
        showSectionNotice('You are at the last question of this examination.');
        return;
      }
    }

    if (currentIndex < questions.length - 1) {
      const nextIdx = currentIndex + 1;
      const nextQ = questions[nextIdx];
      if (
        nextQ &&
        currentQuestion &&
        (nextQ.subject_id || 'general') !== (currentQuestion.subject_id || 'general')
      ) {
        showSectionNotice(`Moved to section: ${nextQ.subject_name || 'Next Section'}`);
      }
      setCurrentIndex(nextIdx);
      markAsVisited(nextQ.id);
    } else {
      showSectionNotice('You are at the last question of this examination.');
    }
  };

  const goToPrevQuestion = () => {
    if (questions.length === 0) return;

    if (selectedSubjectId !== 'all') {
      const secQs = paletteQuestions;
      const currentPosInSec = secQs.findIndex((q) => q.id === currentQuestion?.id);

      if (currentPosInSec > 0) {
        const prevQ = secQs[currentPosInSec - 1];
        const prevGlobalIdx = questions.findIndex((q) => q.id === prevQ.id);
        if (prevGlobalIdx >= 0) {
          setCurrentIndex(prevGlobalIdx);
          markAsVisited(prevQ.id);
          return;
        }
      }

      const currentSecIdx = sections.findIndex((s) => s.id === selectedSubjectId);
      if (currentSecIdx > 0) {
        const prevSec = sections[currentSecIdx - 1];
        const prevSecQs = questions.filter((q) => (q.subject_id || 'general') === prevSec.id);
        const lastQInPrevSec = prevSecQs[prevSecQs.length - 1];
        if (lastQInPrevSec) {
          const prevGlobalIdx = questions.findIndex((q) => q.id === lastQInPrevSec.id);
          setSelectedSubjectId(prevSec.id);
          if (prevGlobalIdx >= 0) {
            setCurrentIndex(prevGlobalIdx);
            markAsVisited(lastQInPrevSec.id);
            showSectionNotice(`Moved to previous section: ${prevSec.name}`);
            return;
          }
        }
      }
      return;
    }

    if (currentIndex > 0) {
      const prevIdx = currentIndex - 1;
      setCurrentIndex(prevIdx);
      markAsVisited(questions[prevIdx].id);
    }
  };

  const touchStartXRef = useRef<number | null>(null);
  const touchStartYRef = useRef<number | null>(null);

  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartXRef.current = e.touches[0].clientX;
    touchStartYRef.current = e.touches[0].clientY;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartXRef.current === null || touchStartYRef.current === null) return;
    const deltaX = e.changedTouches[0].clientX - touchStartXRef.current;
    const deltaY = e.changedTouches[0].clientY - touchStartYRef.current;

    if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > 45) {
      if (deltaX < 0) {
        goToNextQuestion();
      } else {
        goToPrevQuestion();
      }
    }
    touchStartXRef.current = null;
    touchStartYRef.current = null;
  };

  const jumpToQuestion = (index: number) => {
    if (index >= 0 && index < questions.length) {
      setCurrentIndex(index);
      const targetQ = questions[index];
      if (targetQ) {
        markAsVisited(targetQ.id);
      }
    }
  };

  const markAsVisited = (qId: string) => {
    if (!qId) return;
    const existing = answers[qId];
    if (existing?.is_visited) return;

    setAnswers((prev) => {
      const cur = prev[qId] || {
        question_id: qId,
        selected_option: null,
        is_marked_for_review: false,
        is_visited: false,
      };
      if (cur.is_visited) return prev;
      return { ...prev, [qId]: { ...cur, is_visited: true } };
    });

    saveAnswerToServer(
      qId,
      existing?.selected_option || null,
      existing?.is_marked_for_review || false,
      true
    );
  };

  const stats = useMemo(
    () => ({
      total: questions.length,
      answered: Object.values(answers).filter((a) => a.selected_option && !a.is_marked_for_review).length,
      answeredAndMarked: Object.values(answers).filter((a) => a.selected_option && a.is_marked_for_review).length,
      markedForReview: Object.values(answers).filter((a) => !a.selected_option && a.is_marked_for_review).length,
      notAnswered: Object.values(answers).filter((a) => !a.selected_option && !a.is_marked_for_review && a.is_visited).length,
      notVisited: Object.values(answers).filter((a) => !a.is_visited).length,
    }),
    [questions, answers]
  );

  const paletteStats = useMemo(
    () => ({
      total: paletteQuestions.length,
      answered: paletteQuestions.filter(
        (q) => answers[q.id]?.selected_option && !answers[q.id]?.is_marked_for_review
      ).length,
      answeredAndMarked: paletteQuestions.filter(
        (q) => answers[q.id]?.selected_option && answers[q.id]?.is_marked_for_review
      ).length,
      markedForReview: paletteQuestions.filter(
        (q) => !answers[q.id]?.selected_option && answers[q.id]?.is_marked_for_review
      ).length,
      notAnswered: paletteQuestions.filter(
        (q) =>
          !answers[q.id]?.selected_option &&
          !answers[q.id]?.is_marked_for_review &&
          answers[q.id]?.is_visited
      ).length,
      notVisited: paletteQuestions.filter((q) => !answers[q.id]?.is_visited).length,
    }),
    [paletteQuestions, answers]
  );

  const formatTime = (totalSec: number) => {
    const hours = Math.floor(totalSec / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;
    if (hours > 0) {
      return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    }
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  };

  const handleAutoSubmitTimeUp = async () => {
    setSubmitReason('time_up');
    await submitFinalExam('time_up');
  };

  const submitFinalExam = async (reason: 'user' | 'time_up' = 'user') => {
    const targetAttemptId = attemptIdRef.current || attemptId;
    if (isSubmittingRef.current) return;
    if (!targetAttemptId) {
      setShowSubmitModal(false);
      setSubmitError('Active exam session missing. Please exit and start a fresh attempt.');
      return;
    }
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);
    setShowSubmitModal(false);

    const submitPayload = {
      exam_id: exam.id,
      answers: Object.values(answers).map((a) => ({
        question_id: a.question_id,
        selected_option: a.selected_option || null,
        is_marked_for_review: Boolean(a.is_marked_for_review),
        is_visited: Boolean(a.is_visited),
      })),
    };

    const clearBackup = () => {
      const key = getBackupKey();
      if (key) {
        try { localStorage.removeItem(key); } catch { /* ignore */ }
      }
    };

    const maxAttempts = reason === 'time_up' ? 3 : 2;
    let lastErr: any = null;
    for (let attemptNo = 1; attemptNo <= maxAttempts; attemptNo++) {
      try {
        const response = await api.submitExamAttempt(targetAttemptId, submitPayload);
        const unwrapped = response?.result || response;
        if (user?.id) {
          void syncStudentAttemptToFirestore({
            id: targetAttemptId,
            exam_id: exam.id,
            student_id: user.id,
            status: 'completed',
            end_time: new Date().toISOString(),
          });
        }
        clearBackup();
        onExamSubmitted({
          ...unwrapped,
          attempt_id: unwrapped?.attempt_id || targetAttemptId,
        });
        return;
      } catch (err: any) {
        lastErr = err;
        if (attemptNo < maxAttempts) {
          await new Promise((r) => setTimeout(r, 900 * attemptNo));
        }
      }
    }

    const msg = String(lastErr?.message || 'Network error');
    setSubmitError(`Submission failed: ${msg}. Aapke answers locally safe hain — please Submit Test par dobara click karein.`);
    isSubmittingRef.current = false;
    setIsSubmitting(false);
  };

  const getQuestionPaletteStyle = (q: Question, idx: number) => {
    const isCurrent = idx === currentIndex;
    const ans = answers[q.id];

    let baseBg = 'bg-slate-200 text-slate-700 hover:bg-slate-300';

    if (ans?.is_visited) {
      if (ans.selected_option && ans.is_marked_for_review) {
        baseBg = 'bg-purple-700 text-white hover:bg-purple-800';
      } else if (ans.is_marked_for_review) {
        baseBg = 'bg-purple-600 text-white hover:bg-purple-700';
      } else if (ans.selected_option) {
        baseBg = 'bg-emerald-600 text-white hover:bg-emerald-700';
      } else {
        baseBg = 'bg-rose-600 text-white hover:bg-rose-700';
      }
    }

    const activeRing = isCurrent
      ? 'ring-2 ring-blue-600 ring-offset-1 scale-105 font-black shadow-xs z-10 border-2 border-white'
      : 'border border-transparent';

    return `${baseBg} ${activeRing}`;
  };

  if (loading) {
    return (
      <div className="min-h-dvh bg-slate-900 flex flex-col items-center justify-center text-white p-4">
        <div className="w-14 h-14 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin mb-4" />
        <h2 className="text-lg font-bold">Initializing Secure CBT Terminal...</h2>
        <p className="text-xs text-slate-400 mt-1">Connecting to server database and loading question paper...</p>
      </div>
    );
  }

  if (initError) {
    const isGateVerificationError =
      initError.toLowerCase().includes('verification') || initError.toLowerCase().includes('gate');

    return (
      <div className="min-h-dvh bg-slate-100 flex flex-col items-center justify-center p-4">
        {isGateVerificationError ? (
          <div className="bg-white p-8 rounded-3xl border border-amber-200 shadow-2xl max-w-lg w-full text-center space-y-5 animate-in fade-in">
            <div className="w-16 h-16 rounded-2xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center mx-auto shadow-inner">
              <ShieldAlert className="w-8 h-8" />
            </div>

            <div>
              <div className="inline-block px-3 py-1 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 uppercase tracking-wider mb-2">
                Center Gate Verification Required
              </div>
              <h2 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                Exam Hall Entry Awaiting Approval
              </h2>
              <p className="text-xs text-slate-600 mt-2 leading-relaxed">
                Strict center verification is active for this examination. Please report to the invigilator verification desk at the hall gate to confirm your registration.
              </p>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 text-left grid grid-cols-2 gap-3 text-xs">
              <div>
                <span className="text-[10px] text-slate-400 font-bold uppercase block">Candidate</span>
                <strong className="text-slate-800">{user?.name}</strong>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 font-bold uppercase block">Roll Number</span>
                <strong className="font-mono text-indigo-700">{user?.roll_number}</strong>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 font-bold uppercase block">Examination</span>
                <strong className="text-slate-800 truncate block">{exam.name}</strong>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 font-bold uppercase block">Verification Desk</span>
                <span className="text-amber-700 font-bold">Gate Desk 1 (Pending)</span>
              </div>
            </div>

            <div className="space-y-2 pt-2">
              <button
                onClick={() => {
                  setInitError(null);
                  initSession();
                }}
                className="w-full py-3 px-4 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center justify-center space-x-2 cursor-pointer"
              >
                <Check className="w-4 h-4 stroke-[3]" />
                <span>Check Verification Status</span>
              </button>

              <button
                onClick={onExitExam}
                className="w-full py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition cursor-pointer"
              >
                Return to Dashboard
              </button>
            </div>
          </div>
        ) : (
          <div className="bg-white p-8 rounded-2xl border border-rose-200 shadow-xl max-w-md w-full text-center">
            <AlertTriangle className="w-12 h-12 text-rose-600 mx-auto mb-3" />
            <h2 className="text-xl font-black text-slate-900">Exam Access Notice</h2>
            <p className="text-xs text-slate-600 mt-2 mb-6 leading-relaxed">{initError}</p>
            <button
              onClick={onExitExam}
              className="w-full py-2.5 px-4 bg-slate-800 text-white text-xs font-bold rounded-xl hover:bg-slate-900 transition cursor-pointer"
            >
              Return to Dashboard
            </button>
          </div>
        )}
      </div>
    );
  }

  const qText =
    language === 'hi'
      ? currentQuestion?.question_hi?.trim() || currentQuestion?.question_en
      : currentQuestion?.question_en?.trim() || currentQuestion?.question_hi;

  const getOptionText = (key: 'a' | 'b' | 'c' | 'd') => {
    if (!currentQuestion) return '';
    if (language === 'hi') {
      const hi = (currentQuestion as any)[`option_${key}_hi`];
      if (hi && hi.trim()) return hi;
      return (currentQuestion as any)[`option_${key}_en`] || '';
    }
    const en = (currentQuestion as any)[`option_${key}_en`];
    if (en && en.trim()) return en;
    return (currentQuestion as any)[`option_${key}_hi`] || '';
  };

  const isTimeCritical = remainingSeconds <= 300;
  const candidateInitials = user?.name?.slice(0, 2).toUpperCase() || 'ST';
  const candidateRoll = user?.roll_number || 'N/A';

  return (
    <div className="h-[100dvh] max-h-[100dvh] w-full overflow-hidden bg-slate-100 flex flex-col select-none text-slate-900 font-sans touch-manipulation">
      {/* 1. TOP PORTAL HEADER */}
      <header className="bg-[#070d1e] text-white border-b border-slate-800 shrink-0 z-30 shadow-sm">
        <div className="px-2.5 sm:px-4 md:px-6 h-14 flex items-center justify-between gap-1.5 sm:gap-3 overflow-hidden">
          <div className="flex items-center space-x-2 sm:space-x-3 min-w-0 flex-1">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl bg-blue-600 text-white font-black flex items-center justify-center text-xs sm:text-sm shadow-xs shrink-0 tracking-wider border border-blue-400">
              BDC
            </div>
            <div className="min-w-0 flex-1">
              <h1
                className="font-bold text-xs sm:text-sm text-white truncate max-w-full"
                title={exam.name}
              >
                {exam.name}
              </h1>
              <button
                type="button"
                onClick={() => {
                  if (saveStatus === 'error' && pendingRetryRef.current) {
                    const p = pendingRetryRef.current;
                    void saveAnswerToServer(p.qId, p.option, p.markedForReview, p.visited);
                  }
                }}
                title={saveStatus === 'error' ? 'Click to retry syncing answer now' : 'Live sync status'}
                className={`flex items-center space-x-1 text-[10px] font-medium leading-none mt-0.5 ${
                  saveStatus === 'error'
                    ? 'text-rose-400 cursor-pointer hover:underline'
                    : saveStatus === 'saving'
                    ? 'text-amber-300 cursor-default'
                    : 'text-emerald-400 cursor-default'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full inline-block ${
                    saveStatus === 'error'
                      ? 'bg-rose-400'
                      : saveStatus === 'saving'
                      ? 'bg-amber-400'
                      : 'bg-emerald-400'
                  }`}
                />
                <span>
                  {saveStatus === 'saving'
                    ? 'Saving...'
                    : saveStatus === 'error'
                    ? 'Sync Retry'
                    : 'Saved Live'}
                </span>
              </button>
            </div>
          </div>

          <div className="flex items-center space-x-1 sm:space-x-2 shrink-0">
            <button
              type="button"
              onClick={toggleFullscreen}
              className="hidden sm:flex items-center space-x-1 bg-slate-900 border border-slate-700/80 hover:bg-slate-800 active:bg-slate-700 text-slate-300 hover:text-white px-2 sm:px-2.5 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer shadow-2xs"
              title={isFullscreen ? 'Exit Fullscreen' : 'Fit Fullscreen to Monitor'}
            >
              {isFullscreen ? (
                <Minimize2 className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              )}
              <span className="hidden xl:inline">{isFullscreen ? 'Exit Full' : 'Fullscreen'}</span>
            </button>

            <button
              type="button"
              onClick={() => setIsPaletteCollapsed((prev) => !prev)}
              className="hidden md:flex items-center space-x-1.5 bg-slate-900 border border-slate-700/80 hover:bg-slate-800 active:bg-slate-700 text-slate-300 hover:text-white px-2.5 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer shadow-2xs"
              title={isPaletteCollapsed ? 'Show Question Palette' : 'Hide Question Palette'}
            >
              {isPaletteCollapsed ? (
                <>
                  <PanelRightOpen className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="hidden lg:inline">Show Palette</span>
                </>
              ) : (
                <>
                  <PanelRightClose className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="hidden lg:inline">Hide Palette</span>
                </>
              )}
            </button>

            <div className="flex items-center bg-slate-900 border border-slate-700/80 rounded-lg p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setLanguage('en')}
                className={`px-2 sm:px-2.5 py-1 rounded-md text-xs font-bold transition cursor-pointer ${
                  language === 'en' ? 'bg-blue-600 text-white shadow-xs' : 'text-slate-400 hover:text-white'
                }`}
              >
                <span className="hidden xs:inline">English</span>
                <span className="xs:hidden">EN</span>
              </button>
              <button
                type="button"
                onClick={() => setLanguage('hi')}
                className={`px-1.5 sm:px-2 py-1 rounded-md text-xs font-bold transition cursor-pointer ${
                  language === 'hi' ? 'bg-blue-600 text-white shadow-xs' : 'text-slate-400 hover:text-white'
                }`}
              >
                <span className="hidden xs:inline">Hindi</span>
                <span className="xs:hidden">HI</span>
              </button>
            </div>

            <div className="hidden lg:flex items-center space-x-2 bg-slate-900 border border-slate-700/80 px-2.5 py-1 rounded-lg text-xs">
              <UserIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <div className="leading-tight text-left">
                <div className="text-white font-bold text-xs truncate max-w-[100px]">{user?.name || 'Candidate'}</div>
                <div className="text-[9px] text-slate-400 font-mono">{candidateRoll}</div>
              </div>
            </div>

            <div
              className={`bg-slate-900 border border-slate-700/80 px-2 sm:px-3 py-1 rounded-lg flex items-center space-x-1 sm:space-x-2 text-xs transition ${
                isTimeCritical ? 'border-rose-500/80 bg-rose-950/60' : ''
              }`}
            >
              <Clock className={`w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 ${isTimeCritical ? 'text-rose-400' : 'text-blue-400'}`} />
              <div className="leading-tight text-left">
                <div className="text-[8px] uppercase tracking-wider text-slate-400 font-bold hidden sm:block">TIME LEFT</div>
                <div className="font-mono text-white font-bold text-xs sm:text-sm tracking-wider tabular-nums">
                  {formatTime(remainingSeconds)}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setPaletteDrawerOpen(true)}
              className="md:hidden min-h-[38px] flex items-center space-x-1 sm:space-x-1.5 px-2.5 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 border border-blue-500/40 text-xs font-bold transition active:bg-blue-600/40 cursor-pointer tabular-nums"
            >
              <LayoutGrid className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              <span className="font-mono text-[11px] sm:text-xs">Q{currentIndex + 1}/{questions.length}</span>
            </button>
          </div>
        </div>
      </header>

      {/* 2. SECTION SUB-BAR */}
      {sections.length > 0 && (
        <div className="bg-[#f1f5f9] border-b border-slate-200 px-2.5 sm:px-6 py-1.5 sm:py-2 shrink-0 flex items-center justify-between gap-2 overflow-hidden">
          <div className="flex items-center space-x-1.5 sm:space-x-2 min-w-0 flex-1 overflow-x-auto scrollbar-none py-0.5">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider shrink-0 mr-1 hidden md:flex items-center gap-1">
              <Layers className="w-3.5 h-3.5" />
              <span>CHOOSE SUBJECT:</span>
            </span>
            {sections.length > 1 && (
              <button
                type="button"
                onClick={() => setSelectedSubjectId('all')}
                className={`min-h-[36px] px-2.5 sm:px-3.5 py-1 sm:py-1.5 rounded-lg text-xs font-bold transition shrink-0 whitespace-nowrap cursor-pointer shadow-2xs flex items-center gap-1.5 ${
                  selectedSubjectId === 'all'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>All Subjects</span>
                <span className={`text-[11px] font-mono tabular-nums ${selectedSubjectId === 'all' ? 'text-blue-100' : 'text-slate-500'}`}>
                  ({questions.length})
                </span>
              </button>
            )}
            {sections.map((sec) => {
              const isSelected = selectedSubjectId === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => {
                    setSelectedSubjectId(sec.id);
                    jumpToQuestion(sec.firstIndex);
                  }}
                  className={`min-h-[36px] px-2.5 sm:px-4 py-1 sm:py-1.5 rounded-lg text-xs font-bold transition shrink-0 whitespace-nowrap cursor-pointer shadow-2xs flex items-center gap-1.5 ${
                    isSelected
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span>{sec.name}</span>
                  <span className={`text-[11px] font-mono tabular-nums ${isSelected ? 'text-blue-100' : 'text-slate-500'}`}>
                    ({sec.count})
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 text-xs font-mono font-bold shrink-0 tabular-nums">
            <span className="text-emerald-700">+{currentQuestion?.marks || 1}</span>
            <span className="text-slate-300">/</span>
            <span className="text-rose-700">-{currentQuestion?.negative_marks ?? exam.negative_marks ?? 0.25}</span>
          </div>
        </div>
      )}

      {/* 3. MAIN BODY AREA */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden bg-white relative">
        <main className="flex-1 min-w-0 flex flex-col h-full bg-white md:border-r border-slate-200 overflow-hidden relative">
          {submitError && (
            <div className="mx-3.5 mt-3 p-3 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-xs flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center space-x-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                <span className="font-bold">{submitError}</span>
              </div>
              <button
                type="button"
                onClick={() => setSubmitError(null)}
                className="p-1 rounded hover:bg-rose-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5 text-rose-700" />
              </button>
            </div>
          )}

          {sectionNotice && (
            <div className="mx-3.5 mt-3 px-3.5 py-2 rounded-xl bg-blue-50 border border-blue-200 text-blue-900 text-xs font-bold shrink-0 animate-in fade-in">
              {sectionNotice}
            </div>
          )}

          <div
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
            className={`flex-1 min-h-0 overflow-y-auto p-3.5 sm:p-5 md:p-6 lg:p-7 w-full flex flex-col touch-pan-y overscroll-contain ${
              calcOpen ? 'pb-28 sm:pb-24' : ''
            }`}
          >
            <div>
              <div className="flex items-center justify-between pb-2.5 sm:pb-3 mb-3.5 sm:mb-5 border-b border-slate-200 gap-2">
                <div className="flex items-center space-x-1.5 sm:space-x-2 min-w-0">
                  <span className="text-xs sm:text-base font-extrabold text-blue-700 whitespace-nowrap">
                    QUESTION {currentIndex + 1} OF {questions.length}
                  </span>
                  <span className="text-[11px] sm:text-xs font-semibold text-slate-500 hidden sm:inline">
                    (SECTION #{secQuestionNumber}/{currentSecQuestions.length})
                  </span>
                </div>

                <div className="flex items-center space-x-2 sm:space-x-3 shrink-0">
                  <div className="text-[10px] sm:text-[11px] text-slate-400 font-medium tracking-tight truncate max-w-[100px] sm:max-w-[180px]">
                    Topic:{' '}
                    <span className="text-slate-600 font-semibold">
                      {currentQuestion?.topic_name || currentQuestion?.subject_name || 'General'}
                    </span>
                  </div>

                  {calculatorAllowed && (
                    <button
                      type="button"
                      onClick={handleToggleCalculator}
                      className={`px-2.5 py-1 text-xs font-bold rounded-lg border transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0 shadow-2xs ${
                        calcOpen
                          ? 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700'
                          : calcDetection.isMathOrReasoning
                          ? 'bg-blue-50 text-blue-700 border-blue-300 hover:bg-blue-100'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-800'
                      }`}
                      title={
                        calcDetection.isMathOrReasoning
                          ? `${calcDetection.category} Calculator (${calcOpen ? 'Hide' : 'Open'})`
                          : `Calculator (${calcOpen ? 'Hide' : 'Open'})`
                      }
                    >
                      <CalculatorIcon className="w-3.5 h-3.5 shrink-0" />
                      <span className="sm:hidden">Calc</span>
                      <span className="hidden sm:inline">
                        Calculator{calcDetection.category ? ` · ${calcDetection.category}` : ''}
                      </span>
                    </button>
                  )}

                  {(currentQuestion?.image_url || (currentQuestion?.supporting_images && currentQuestion.supporting_images.length > 0)) && (
                    <button
                      type="button"
                      onClick={() => setQuestionViewMode((prev) => (prev === 'split' ? 'grid' : 'split'))}
                      className="px-2.5 py-1 text-xs font-bold text-slate-700 hover:text-blue-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg transition cursor-pointer hidden md:flex items-center space-x-1.5 shadow-2xs whitespace-nowrap shrink-0"
                    >
                      <LayoutGrid className="w-3.5 h-3.5 text-blue-600" />
                      <span>{questionViewMode === 'split' ? 'Side-by-Side Mode' : 'Full Width Mode'}</span>
                    </button>
                  )}
                </div>
              </div>

              {(currentQuestion?.image_url || (currentQuestion?.supporting_images && currentQuestion.supporting_images.length > 0)) && questionViewMode === 'split' ? (
                <div className="grid grid-cols-1 md:grid-cols-12 gap-5 lg:gap-8 items-start mb-4 sm:mb-6">
                  <div className="md:col-span-7 space-y-3 sm:space-y-4 mb-4 md:mb-0">
                    <div className="text-sm sm:text-base md:text-[17px] font-semibold text-slate-900 leading-relaxed select-text">
                      <span className="text-blue-700 font-bold mr-2">Q{currentIndex + 1}.</span>
                      {qText}
                    </div>

                    {currentQuestion?.image_url && (
                      <div
                        onClick={() => setImagePreviewUrl(currentQuestion.image_url || null)}
                        className="p-3 sm:p-4 bg-slate-50 border border-slate-200 hover:border-blue-500 rounded-2xl cursor-pointer hover:shadow-md transition w-full flex flex-col items-center justify-center group"
                      >
                        <SafeImage
                          src={currentQuestion.image_url}
                          alt="Question Diagram"
                          className="rounded-xl max-h-52 sm:max-h-64 md:max-h-72 lg:max-h-[380px] w-auto max-w-full object-contain mx-auto shadow-2xs group-hover:scale-[1.01] transition-transform"
                          fallbackLabel="Question diagram not loading from link"
                        />
                        <div className="mt-2.5 flex items-center justify-center gap-1.5 text-xs text-blue-700 font-bold bg-white border border-blue-200 px-3.5 py-1 rounded-full shadow-2xs">
                          <Eye className="w-3.5 h-3.5" /> Tap to zoom diagram
                        </div>
                      </div>
                    )}

                    {currentQuestion?.supporting_images && currentQuestion.supporting_images.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {currentQuestion.supporting_images.map((supUrl, sIdx) => (
                          <div
                            key={`${supUrl}-${sIdx}`}
                            onClick={() => setImagePreviewUrl(supUrl)}
                            className="p-2.5 bg-slate-50 border border-slate-200 hover:border-blue-500 rounded-xl cursor-pointer transition flex flex-col items-center justify-center"
                          >
                            <SafeImage
                              src={supUrl}
                              alt={`Supporting Figure ${sIdx + 1}`}
                              className="rounded-lg max-h-44 w-auto max-w-full object-contain mx-auto"
                              fallbackLabel={`Figure ${sIdx + 1} unavailable`}
                            />
                            <span className="mt-1.5 text-[11px] font-semibold text-blue-700 flex items-center gap-1">
                              <Eye className="w-3 h-3" /> Figure {sIdx + 1} · Tap to zoom
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="md:col-span-5 space-y-2.5 sm:space-y-3">
                    <div className="text-xs font-bold text-slate-700 uppercase tracking-wider pb-1 flex items-center justify-between border-b border-slate-100">
                      <span>Select Answer Choice:</span>
                      <span className="text-[11px] text-slate-500 font-medium">Click option to select</span>
                    </div>

                    {(['A', 'B', 'C', 'D'] as const).map((letter) => {
                      const optKey = letter.toLowerCase() as 'a' | 'b' | 'c' | 'd';
                      const isSelected = currentAnswer?.selected_option === letter;
                      const optionText = getOptionText(optKey);
                      const optImg = (currentQuestion as any)?.[`option_${optKey}_image_url`];

                      return (
                        <button
                          key={letter}
                          type="button"
                          onClick={() => handleSelectOption(letter)}
                          className={`w-full text-left flex items-start p-3.5 rounded-xl border transition-all cursor-pointer min-h-[50px] active:scale-[0.99] ${
                            isSelected
                              ? 'border-blue-600 bg-blue-50/80 shadow-xs ring-2 ring-blue-500/40'
                              : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/60 shadow-2xs'
                          }`}
                        >
                          <div
                            className={`w-4 h-4 rounded-full border flex items-center justify-center mr-2.5 shrink-0 mt-0.5 ${
                              isSelected ? 'border-blue-600 bg-blue-600' : 'border-slate-400 bg-white'
                            }`}
                          >
                            {isSelected && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                          </div>

                          <div
                            className={`w-6 h-6 rounded flex items-center justify-center font-bold text-xs shrink-0 mr-2.5 mt-0.5 ${
                              isSelected ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {letter}
                          </div>

                          <div className="flex-1 min-w-0">
                            {optionText && (
                              <div className={`text-sm select-text break-words ${isSelected ? 'text-slate-950 font-semibold' : 'text-slate-800'}`}>
                                {optionText}
                              </div>
                            )}
                            {optImg && (
                              <div
                                className={`${optionText ? 'mt-2 ' : ''}inline-block`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setImagePreviewUrl(optImg);
                                }}
                              >
                                <SafeImage
                                  src={optImg}
                                  alt={`Option ${letter} Diagram`}
                                  className="max-h-24 object-contain rounded-lg border border-slate-200 bg-white p-1"
                                  fallbackLabel={`Option ${letter} image`}
                                />
                              </div>
                            )}
                          </div>

                          {isSelected && (
                            <span className="ml-2 px-2 py-0.5 bg-blue-600 text-white text-[10px] font-bold rounded-md flex items-center space-x-1 shrink-0 mt-0.5">
                              <Check className="w-3 h-3 stroke-[3]" />
                              <span className="hidden xs:inline">SELECTED</span>
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="space-y-4 mb-4 sm:mb-6 w-full">
                  <div className="p-4 sm:p-5 rounded-2xl bg-slate-50/80 border border-slate-200/90 shadow-2xs">
                    <div className="text-sm sm:text-base md:text-[17px] font-semibold text-slate-900 leading-relaxed select-text">
                      <span className="text-blue-700 font-bold mr-2">Q{currentIndex + 1}.</span>
                      {qText}
                    </div>
                  </div>

                  {currentQuestion?.image_url && (
                    <div className="w-full flex justify-center">
                      <div
                        onClick={() => setImagePreviewUrl(currentQuestion.image_url || null)}
                        className="p-3 sm:p-4 bg-slate-50 border border-slate-200 hover:border-blue-500 rounded-2xl cursor-pointer hover:shadow-md transition max-w-2xl w-full flex flex-col items-center justify-center group"
                      >
                        <SafeImage
                          src={currentQuestion.image_url}
                          alt="Question Diagram"
                          className="rounded-xl max-h-56 sm:max-h-64 md:max-h-72 lg:max-h-[360px] w-auto max-w-full object-contain mx-auto shadow-2xs group-hover:scale-[1.01] transition-transform"
                          fallbackLabel="Question diagram not loading from link"
                        />
                        <div className="mt-2.5 flex items-center justify-center gap-1.5 text-xs text-blue-700 font-bold bg-white border border-blue-200 px-3.5 py-1 rounded-full shadow-2xs">
                          <Eye className="w-3.5 h-3.5" /> Tap to zoom diagram
                        </div>
                      </div>
                    </div>
                  )}

                  {currentQuestion?.supporting_images && currentQuestion.supporting_images.length > 0 && (
                    <div className="w-full max-w-3xl mx-auto grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {currentQuestion.supporting_images.map((supUrl, sIdx) => (
                        <div
                          key={`${supUrl}-${sIdx}`}
                          onClick={() => setImagePreviewUrl(supUrl)}
                          className="p-3 bg-slate-50 border border-slate-200 hover:border-blue-500 rounded-xl cursor-pointer transition flex flex-col items-center justify-center"
                        >
                          <SafeImage
                            src={supUrl}
                            alt={`Supporting Figure ${sIdx + 1}`}
                            className="rounded-lg max-h-48 w-auto max-w-full object-contain mx-auto"
                            fallbackLabel={`Figure ${sIdx + 1} unavailable`}
                          />
                          <span className="mt-1.5 text-[11px] font-semibold text-blue-700 flex items-center gap-1">
                            <Eye className="w-3 h-3" /> Figure {sIdx + 1} · Tap to zoom
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center justify-between border-b border-slate-200 pb-2 pt-1">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Select Answer Choice:
                    </span>
                    <span className="text-xs text-slate-400 font-medium hidden sm:inline">
                      {currentAnswer?.selected_option ? `Option ${currentAnswer.selected_option} Selected` : 'Not Answered Yet'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
                    {(['A', 'B', 'C', 'D'] as const).map((letter) => {
                      const optKey = letter.toLowerCase() as 'a' | 'b' | 'c' | 'd';
                      const isSelected = currentAnswer?.selected_option === letter;
                      const optionText = getOptionText(optKey);
                      const optImg = (currentQuestion as any)?.[`option_${optKey}_image_url`];

                      return (
                        <button
                          key={letter}
                          type="button"
                          onClick={() => handleSelectOption(letter)}
                          className={`w-full text-left flex items-start p-3.5 sm:p-4 rounded-xl border transition-all cursor-pointer min-h-[50px] active:scale-[0.99] ${
                            isSelected
                              ? 'border-blue-600 bg-blue-50/80 shadow-xs ring-2 ring-blue-500/40'
                              : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/60 shadow-2xs'
                          }`}
                        >
                          <div
                            className={`w-4 h-4 rounded-full border flex items-center justify-center mr-3 shrink-0 mt-0.5 ${
                              isSelected ? 'border-blue-600 bg-blue-600' : 'border-slate-400 bg-white'
                            }`}
                          >
                            {isSelected && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                          </div>

                          <div
                            className={`w-6 h-6 rounded flex items-center justify-center font-bold text-xs shrink-0 mr-3 mt-0.5 ${
                              isSelected ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {letter}
                          </div>

                          <div className="flex-1 min-w-0">
                            {optionText && (
                              <div className={`text-sm sm:text-[15px] select-text break-words ${isSelected ? 'text-slate-950 font-semibold' : 'text-slate-800'}`}>
                                {optionText}
                              </div>
                            )}
                            {optImg && (
                              <div
                                className={`${optionText ? 'mt-2 ' : ''}inline-block`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setImagePreviewUrl(optImg);
                                }}
                              >
                                <SafeImage
                                  src={optImg}
                                  alt={`Option ${letter} Diagram`}
                                  className="max-h-24 sm:max-h-28 object-contain rounded-lg border border-slate-200 bg-white p-1"
                                  fallbackLabel={`Option ${letter} image`}
                                />
                                <span className="block text-[10px] text-blue-600 font-semibold mt-0.5">
                                  Tap to zoom
                                </span>
                              </div>
                            )}
                          </div>

                          {isSelected && (
                            <span className="ml-2 px-2 py-0.5 bg-blue-600 text-white text-[10px] font-bold rounded-md flex items-center space-x-1 shrink-0 mt-0.5">
                              <Check className="w-3 h-3 stroke-[3]" />
                              <span className="hidden xs:inline">SELECTED</span>
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Mobile Toolbar */}
          <div className="sm:hidden shrink-0 px-2.5 pt-2 pb-safe bg-white border-t border-slate-200 z-20 space-y-2">
            <div className="grid grid-cols-4 gap-1.5">
              <button
                type="button"
                onClick={goToPrevQuestion}
                disabled={currentIndex === 0}
                className="min-h-[44px] min-w-0 border border-slate-300 text-slate-700 active:bg-slate-100 disabled:opacity-40 disabled:pointer-events-none font-bold text-xs px-1.5 py-2 rounded-lg transition flex items-center justify-center gap-1 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Prev</span>
              </button>
              <button
                type="button"
                onClick={handleClearResponse}
                className="min-h-[44px] min-w-0 border border-slate-300 text-slate-700 active:bg-slate-100 font-bold text-xs px-1.5 py-2 rounded-lg transition flex items-center justify-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Clear</span>
              </button>
              <button
                type="button"
                onClick={handleMarkForReviewAndNext}
                className="min-h-[44px] min-w-0 border border-purple-300 text-purple-700 bg-purple-50/50 active:bg-purple-100 font-bold text-xs px-1.5 py-2 rounded-lg transition flex items-center justify-center gap-1 cursor-pointer"
              >
                <Bookmark className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Review</span>
              </button>
              <button
                type="button"
                onClick={() => setPaletteDrawerOpen(true)}
                className="min-h-[44px] min-w-0 border border-blue-300 text-blue-700 bg-blue-50/50 active:bg-blue-100 font-bold text-xs px-1.5 py-2 rounded-lg transition flex items-center justify-center gap-1 cursor-pointer"
              >
                <LayoutGrid className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Grid</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setSubmitReason('user');
                  setShowSubmitModal(true);
                }}
                className="min-h-[46px] bg-emerald-600 active:bg-emerald-700 text-white font-bold text-xs px-4 py-2.5 rounded-xl shadow-2xs flex items-center justify-center gap-1.5 shrink-0 cursor-pointer whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5 shrink-0" />
                <span>Submit</span>
              </button>
              <button
                type="button"
                onClick={handleSaveAndNext}
                className="min-h-[46px] bg-blue-600 active:bg-blue-700 text-white font-bold text-xs sm:text-sm py-2.5 px-3 rounded-xl shadow-2xs flex-1 flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <span>Save & Next</span>
                <ChevronRight className="w-4 h-4 shrink-0" />
              </button>
            </div>
          </div>

          {/* Tablet & Desktop Toolbar */}
          <div className="hidden sm:flex shrink-0 px-4 sm:px-6 py-2.5 sm:py-3 bg-white border-t border-slate-200 z-20 items-center justify-between">
            <div className="flex items-center space-x-2 sm:space-x-3">
              <button
                type="button"
                onClick={goToPrevQuestion}
                disabled={currentIndex === 0}
                className="border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none font-bold text-xs px-3 sm:px-3.5 py-2.5 rounded-lg transition cursor-pointer flex items-center space-x-1"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Previous</span>
              </button>
              <button
                type="button"
                onClick={handleClearResponse}
                className="border border-slate-300 text-slate-700 hover:bg-slate-50 font-bold text-xs px-3 sm:px-3.5 py-2.5 rounded-lg transition cursor-pointer flex items-center space-x-1"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
              <button
                type="button"
                onClick={handleMarkForReviewAndNext}
                className="border border-purple-400 text-purple-700 hover:bg-purple-50 font-bold text-xs px-3.5 sm:px-4 py-2.5 rounded-lg transition cursor-pointer flex items-center space-x-1.5"
              >
                <Bookmark className="w-3.5 h-3.5" />
                <span>Mark for Review & Next</span>
              </button>
            </div>

            <div className="flex items-center space-x-2 sm:space-x-3">
              <button
                type="button"
                onClick={() => {
                  setSubmitReason('user');
                  setShowSubmitModal(true);
                }}
                className={`${
                  isPaletteCollapsed ? 'flex' : 'md:hidden flex'
                } bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold text-xs sm:text-sm px-4 py-2.5 rounded-lg shadow-xs items-center space-x-1.5 transition cursor-pointer`}
              >
                <Send className="w-3.5 h-3.5" />
                <span>Submit Test</span>
              </button>

              <button
                type="button"
                onClick={handleSaveAndNext}
                className="bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs sm:text-sm px-5 sm:px-6 py-2.5 rounded-lg shadow-xs flex items-center space-x-1.5 transition cursor-pointer"
              >
                <span>Save & Next</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {calculatorAllowed && (
            <StudentCalculator
              isOpen={calcOpen}
              onClose={handleCloseCalculator}
              isPinned={calcPinned}
              onTogglePin={() => setCalcPinned((prev) => !prev)}
              category={calcDetection.category}
            />
          )}
        </main>

        {/* RIGHT SIDEBAR: QUESTION PALETTE */}
        {!isPaletteCollapsed && (
          <aside className="hidden md:flex md:w-64 lg:w-72 xl:w-80 shrink-0 flex-col h-full bg-[#f8fafc] border-l border-slate-200 overflow-hidden p-3 sm:p-4 justify-between">
            <div className="flex-1 min-h-0 flex flex-col space-y-3 overflow-hidden">
              <div className="flex items-center space-x-3 p-2.5 bg-white border border-slate-200 rounded-xl shadow-2xs shrink-0">
                <div className="w-9 h-9 rounded-lg bg-blue-600 text-white font-black text-xs flex items-center justify-center shrink-0">
                  {candidateInitials}
                </div>
                <div className="min-w-0">
                  <div className="text-slate-900 font-extrabold text-xs truncate">{user?.name || 'Candidate'}</div>
                  <div className="text-[10px] text-slate-500 font-mono font-medium">Roll: {candidateRoll}</div>
                </div>
              </div>

              <div className="shrink-0 bg-white border border-slate-200 rounded-xl p-2.5 shadow-2xs">
                <div className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-2">
                  STATUS ({selectedSubjectId === 'all' ? 'ALL SUBJECTS' : sections.find((s) => s.id === selectedSubjectId)?.name || 'ALL SUBJECTS'}):
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-xs">
                  <div className="flex items-center space-x-2">
                    <span className="w-5 h-5 rounded bg-emerald-600 text-white font-bold text-xs flex items-center justify-center shrink-0">
                      {paletteStats.answered}
                    </span>
                    <span className="text-slate-700 font-medium text-[11px]">Answered</span>
                  </div>
                  <div className="flex items-center space-x-2">
                    <span className="w-5 h-5 rounded bg-rose-600 text-white font-bold text-xs flex items-center justify-center shrink-0">
                      {paletteStats.notAnswered}
                    </span>
                    <span className="text-slate-700 font-medium text-[11px]">Not Answered</span>
                  </div>
                  <div className="flex items-center space-x-2">
                    <span className="w-5 h-5 rounded bg-purple-600 text-white font-bold text-xs flex items-center justify-center shrink-0">
                      {paletteStats.markedForReview + paletteStats.answeredAndMarked}
                    </span>
                    <span className="text-slate-700 font-medium text-[11px]">Marked Review</span>
                  </div>
                  <div className="flex items-center space-x-2">
                    <span className="w-5 h-5 rounded bg-slate-200 text-slate-700 font-bold text-xs flex items-center justify-center shrink-0">
                      {paletteStats.notVisited}
                    </span>
                    <span className="text-slate-700 font-medium text-[11px]">Not Visited</span>
                  </div>
                </div>
              </div>

              <div className="text-xs font-bold text-slate-700 uppercase tracking-wider pt-1 flex items-center justify-between shrink-0">
                <span>QUESTION PALETTE:</span>
                <span className="text-blue-600 font-bold font-mono text-[11px]">{paletteQuestions.length} Questions</span>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto grid grid-cols-4 lg:grid-cols-4 xl:grid-cols-5 gap-2 p-1 content-start scrollbar-thin">
                {paletteQuestions.map((q) => {
                  const actualIdx = questions.findIndex((item) => item.id === q.id);
                  const isCurrent = actualIdx === currentIndex;
                  const ans = answers[q.id];

                  let tileStyle = 'bg-slate-200 text-slate-700 hover:bg-slate-300';
                  if (ans?.is_visited) {
                    if (ans.selected_option && ans.is_marked_for_review) {
                      tileStyle = 'bg-purple-700 text-white';
                    } else if (ans.is_marked_for_review) {
                      tileStyle = 'bg-purple-600 text-white';
                    } else if (ans.selected_option) {
                      tileStyle = 'bg-emerald-600 text-white';
                    } else {
                      tileStyle = 'bg-rose-600 text-white';
                    }
                  }

                  if (isCurrent) {
                    tileStyle = 'border-2 border-blue-600 bg-blue-50 text-blue-700 font-black shadow-xs ring-2 ring-blue-400/50';
                  }

                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => jumpToQuestion(actualIdx)}
                      className={`h-10 w-full rounded-xl text-xs font-bold flex items-center justify-center transition cursor-pointer active:scale-95 ${tileStyle}`}
                      title={`Question ${actualIdx + 1}`}
                    >
                      {actualIdx + 1}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="shrink-0 pt-3 border-t border-slate-200 space-y-2">
              <button
                type="button"
                onClick={() => {
                  setSubmitReason('user');
                  setShowSubmitModal(true);
                }}
                className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold text-xs sm:text-sm rounded-xl shadow-md transition cursor-pointer text-center flex items-center justify-center space-x-2"
              >
                <Send className="w-4 h-4" />
                <span>SUBMIT TEST</span>
              </button>
              <button
                type="button"
                onClick={onExitExam}
                className="text-slate-500 hover:text-slate-800 text-xs font-semibold block text-center w-full cursor-pointer transition py-1"
              >
                Exit Test
              </button>
            </div>
          </aside>
        )}

        {isPaletteCollapsed && (
          <button
            type="button"
            onClick={() => setIsPaletteCollapsed(false)}
            className="hidden md:flex absolute right-0 top-1/2 -translate-y-1/2 z-30 bg-blue-600 hover:bg-blue-700 text-white py-3 px-2 rounded-l-xl shadow-lg border-l-2 border-y-2 border-blue-400 items-center justify-center cursor-pointer transition-transform hover:scale-105"
            title="Expand Question Palette"
          >
            <PanelRightOpen className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* MOBILE QUESTION PALETTE SLIDE-OVER DRAWER */}
      {paletteDrawerOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex justify-end">
          <div
            onClick={() => setPaletteDrawerOpen(false)}
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs transition-opacity"
          />

          <div className="relative w-full max-w-xs xs:max-w-sm sm:max-w-md bg-white h-full shadow-2xl flex flex-col z-10 animate-in slide-in-from-right duration-200">
            <div className="p-3.5 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800 shrink-0">
              <div className="flex items-center space-x-2">
                <LayoutGrid className="w-4 h-4 text-blue-400 shrink-0" />
                <span className="font-extrabold text-sm sm:text-base">Question Palette</span>
                <span className="text-xs text-blue-400 font-mono">({paletteQuestions.length} Qs)</span>
              </div>
              <button
                type="button"
                onClick={() => setPaletteDrawerOpen(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 active:bg-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center space-x-2.5 shrink-0">
              <div className="w-8 h-8 rounded-lg bg-blue-700 text-white font-black flex items-center justify-center text-xs shrink-0">
                {candidateInitials}
              </div>
              <div className="truncate flex-1 min-w-0">
                <div className="font-extrabold text-xs text-slate-900 truncate">{user?.name}</div>
                <div className="text-[10px] text-slate-500 font-mono truncate">Roll: {candidateRoll}</div>
              </div>
              <div className="text-right shrink-0">
                <span className="text-[10px] uppercase font-bold text-slate-400 block leading-none">Time Left</span>
                <span className={`text-xs font-mono font-bold ${isTimeCritical ? 'text-rose-600' : 'text-slate-800'}`}>
                  {formatTime(remainingSeconds)}
                </span>
              </div>
            </div>

            {sections.length > 0 && (
              <div className="px-3 py-2 bg-slate-100 border-b border-slate-200 shrink-0 flex items-center space-x-1.5 overflow-x-auto scrollbar-none">
                <button
                  type="button"
                  onClick={() => setSelectedSubjectId('all')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition shrink-0 cursor-pointer ${
                    selectedSubjectId === 'all'
                      ? 'bg-blue-600 text-white shadow-2xs'
                      : 'bg-white text-slate-700 border border-slate-300'
                  }`}
                >
                  All ({questions.length})
                </button>
                {sections.map((sec) => (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => setSelectedSubjectId(sec.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition shrink-0 cursor-pointer ${
                      selectedSubjectId === sec.id
                        ? 'bg-blue-600 text-white shadow-2xs'
                        : 'bg-white text-slate-700 border border-slate-300'
                    }`}
                  >
                    <span>{sec.name}</span>
                    <span className="ml-1 opacity-75 font-mono">({sec.count})</span>
                  </button>
                ))}
              </div>
            )}

            <div className="p-3 bg-white border-b border-slate-200 shrink-0">
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="flex items-center space-x-2">
                  <span className="w-5 h-5 rounded bg-emerald-600 text-white font-bold flex items-center justify-center text-[10px] shrink-0">
                    {paletteStats.answered}
                  </span>
                  <span className="text-slate-700 font-medium text-[11px]">Answered</span>
                </div>
                <div className="flex items-center space-x-2">
                  <span className="w-5 h-5 rounded bg-rose-600 text-white font-bold flex items-center justify-center text-[10px] shrink-0">
                    {paletteStats.notAnswered}
                  </span>
                  <span className="text-slate-700 font-medium text-[11px]">Not Answered</span>
                </div>
                <div className="flex items-center space-x-2">
                  <span className="w-5 h-5 rounded bg-purple-600 text-white font-bold flex items-center justify-center text-[10px] shrink-0">
                    {paletteStats.markedForReview + paletteStats.answeredAndMarked}
                  </span>
                  <span className="text-slate-700 font-medium text-[11px]">Marked Review</span>
                </div>
                <div className="flex items-center space-x-2">
                  <span className="w-5 h-5 rounded bg-slate-200 text-slate-700 font-bold flex items-center justify-center text-[10px] shrink-0">
                    {paletteStats.notVisited}
                  </span>
                  <span className="text-slate-600 font-medium text-[11px]">Not Visited</span>
                </div>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-3.5">
              <div className="text-xs font-bold text-slate-600 mb-2 flex items-center justify-between">
                <span>Tap Question to Jump:</span>
                <span className="text-[11px] text-blue-700 font-mono">
                  {selectedSubjectId === 'all'
                    ? 'All'
                    : sections.find((s) => s.id === selectedSubjectId)?.name || 'Subject'}{' '}
                  ({paletteQuestions.length})
                </span>
              </div>

              <div className="grid grid-cols-5 gap-2">
                {paletteQuestions.map((q) => {
                  const actualIdx = questions.findIndex((item) => item.id === q.id);
                  const isCurrent = actualIdx === currentIndex;
                  const style = getQuestionPaletteStyle(q, actualIdx);

                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => {
                        jumpToQuestion(actualIdx);
                        setPaletteDrawerOpen(false);
                      }}
                      className={`h-11 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center transition cursor-pointer relative shadow-2xs active:scale-[0.96] tabular-nums ${style}`}
                    >
                      {actualIdx + 1}
                      {isCurrent && (
                        <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-blue-600 rounded-full border-2 border-white" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="p-3.5 pb-safe bg-white border-t border-slate-200 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setPaletteDrawerOpen(false);
                  setSubmitReason('user');
                  setShowSubmitModal(true);
                }}
                className="w-full min-h-[48px] py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white text-xs sm:text-sm font-black flex items-center justify-center space-x-2 shadow-md transition cursor-pointer"
              >
                <Send className="w-4 h-4" />
                <span>SUBMIT TEST NOW</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SECURITY WARNING MODAL */}
      {showSecurityWarning && (
        <div className="fixed inset-0 z-50 bg-slate-900/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full border border-rose-200 shadow-2xl text-center">
            <div className="w-14 h-14 bg-rose-100 rounded-full flex items-center justify-center mx-auto mb-3 text-rose-600">
              <ShieldAlert className="w-8 h-8" />
            </div>
            <h3 className="text-lg font-black text-slate-900">Security Warning: Window Switch Detected</h3>
            <p className="text-xs text-slate-600 mt-2 leading-relaxed">
              You navigated away or minimized the examination window. This action has been logged on the server.
            </p>
            <div className="my-4 p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs font-bold text-rose-800">
              Violations Recorded: {tabViolations}
            </div>
            <p className="text-[11px] text-slate-500 mb-5">
              Continued violations may lead to automatic test termination.
            </p>
            <button
              type="button"
              onClick={() => setShowSecurityWarning(false)}
              className="w-full min-h-[44px] py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition cursor-pointer"
            >
              I Understand & Return to Exam
            </button>
          </div>
        </div>
      )}

      {/* SUBMIT CONFIRMATION MODAL */}
      {showSubmitModal && submitReason === 'user' && (
        <div className="fixed inset-0 z-50 bg-slate-900/80 backdrop-blur-xs flex items-center justify-center p-3.5 sm:p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl max-w-lg w-full max-h-[92dvh] overflow-y-auto p-4 sm:p-6 border border-slate-200 shadow-2xl animate-in zoom-in-95 duration-150">
            <div className="text-center mb-4 sm:mb-5">
              <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto mb-2">
                <HelpCircle className="w-5 h-5 sm:w-6 sm:h-6" />
              </div>
              <h3 className="text-lg sm:text-xl font-black text-slate-900">Submit Examination Confirmation</h3>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                Are you sure you want to finish and submit your exam? You cannot re-enter once submitted.
              </p>
            </div>

            <div className="bg-slate-50 rounded-xl border border-slate-200 p-3 sm:p-4 mb-4 sm:mb-6">
              <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-2.5 sm:mb-3">
                Attempt Summary
              </h4>
              <div className="grid grid-cols-2 gap-2 sm:gap-3 text-xs tabular-nums">
                <div className="bg-white p-2 sm:p-2.5 rounded-lg border border-slate-200 flex justify-between items-center">
                  <span className="text-slate-600">Total Questions:</span>
                  <strong className="text-slate-900 font-mono text-xs sm:text-sm">{stats.total}</strong>
                </div>

                <div className="bg-white p-2 sm:p-2.5 rounded-lg border border-emerald-200 flex justify-between items-center">
                  <span className="text-emerald-800 font-semibold">Answered:</span>
                  <strong className="text-emerald-700 font-mono text-xs sm:text-sm">
                    {stats.answered + stats.answeredAndMarked}
                  </strong>
                </div>

                <div className="bg-white p-2 sm:p-2.5 rounded-lg border border-rose-200 flex justify-between items-center">
                  <span className="text-rose-800 font-semibold">Not Answered:</span>
                  <strong className="text-rose-700 font-mono text-xs sm:text-sm">{stats.notAnswered}</strong>
                </div>

                <div className="bg-white p-2 sm:p-2.5 rounded-lg border border-purple-200 flex justify-between items-center">
                  <span className="text-purple-800 font-semibold">Marked Review:</span>
                  <strong className="text-purple-700 font-mono text-xs sm:text-sm">
                    {stats.markedForReview + stats.answeredAndMarked}
                  </strong>
                </div>
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center sm:justify-end gap-2 sm:gap-3">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setShowSubmitModal(false)}
                className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 text-xs font-bold hover:bg-slate-100 transition cursor-pointer text-center"
              >
                Resume Exam
              </button>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => submitFinalExam('user')}
                className="w-full sm:w-auto min-h-[46px] px-5 sm:px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-md hover:shadow-lg transition disabled:opacity-50 cursor-pointer flex items-center justify-center space-x-1.5 text-center"
              >
                <span>{isSubmitting ? 'Submitting & Grading on Server...' : 'Confirm & Final Submit'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {isSubmitting && (
        <div className="fixed inset-0 z-50 bg-slate-900/90 backdrop-blur-sm flex flex-col items-center justify-center p-4 text-white text-center animate-in fade-in duration-200">
          <div className="w-16 h-16 border-4 border-emerald-400 border-t-transparent rounded-full animate-spin mb-4" />
          <h3 className="text-xl sm:text-2xl font-black text-white">
            {submitReason === 'time_up' ? 'Time Expired! Submitting Automatically...' : 'Grading & Submitting Your Exam...'}
          </h3>
          <p className="text-xs sm:text-sm text-slate-300 mt-2 max-w-md leading-relaxed">
            {submitReason === 'time_up'
              ? 'Your allotted exam duration has ended. All your answers are being automatically saved and submitted to the server.'
              : 'Please wait while your answers are being safely graded and stored on the server.'}
          </p>
        </div>
      )}

      {imagePreviewUrl && (
        <div className="fixed inset-0 z-50 bg-slate-900/90 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-3xl w-full p-4 border border-slate-200 shadow-2xl relative">
            <button
              type="button"
              onClick={() => setImagePreviewUrl(null)}
              className="absolute top-3 right-3 p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
            <h4 className="text-xs font-bold text-slate-700 mb-3">Diagram High-Resolution View</h4>
            <div className="flex items-center justify-center max-h-[75vh] overflow-auto">
              <SafeImage
                src={imagePreviewUrl}
                alt="Enlarged Question Diagram"
                className="object-contain max-h-[70vh] rounded-lg"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
