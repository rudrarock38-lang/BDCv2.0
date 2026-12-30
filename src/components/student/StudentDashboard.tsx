import React, { useState, useEffect, useMemo } from 'react';
import { useAuth } from '../../context/AuthContext';
import { Exam, ExamResult } from '../../types';
import { api } from '../../api/client';
import {
  hydratePublishedExamsForStudent,
  hydrateStudentHistoryFromFirestore,
} from '../../lib/firestoreSync';
import { firebaseAuth } from '../../lib/firebase';
import {
  Clock,
  HelpCircle,
  Award,
  AlertCircle,
  CheckCircle2,
  Calendar,
  Play,
  RotateCcw,
  FileText,
  BookOpen,
  Lock,
  ShieldCheck,
  Mail,
  RefreshCw,
  Calculator,
  ArrowRight,
  Search,
  TrendingUp,
  X,
} from 'lucide-react';

interface StudentDashboardProps {
  onStartExam: (exam: Exam) => void;
  onViewResult: (attemptId: string) => void;
}

export const StudentDashboard: React.FC<StudentDashboardProps> = ({
  onStartExam,
  onViewResult,
}) => {
  const { user, resendVerificationEmail, checkEmailVerified } = useAuth();
  const [exams, setExams] = useState<Exam[]>([]);
  const [results, setResults] = useState<ExamResult[]>([]);
  const [activeTab, setActiveTab] = useState<'available' | 'pyq' | 'upcoming' | 'completed'>('available');
  const [pyqFolderFilter, setPyqFolderFilter] = useState<string>('all');
  const [pyqSubExamFilter, setPyqSubExamFilter] = useState<string>('all');
  const [pyqYearFilter, setPyqYearFilter] = useState<string>('all');
  const [pyqSearch, setPyqSearch] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [withheldNotice, setWithheldNotice] = useState<ExamResult | null>(null);
  const [cloudPendingNotice, setCloudPendingNotice] = useState<string | null>(null);

  // Email verification state
  const isEmailVerified =
    user?.role !== 'student' ||
    (user?.email_verified !== false && user?.email_verified !== 0);
  const [checkingVerif, setCheckingVerif] = useState(false);
  const [resendingVerif, setResendingVerif] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [verifFeedback, setVerifFeedback] = useState<{ text: string; type: 'info' | 'error' } | null>(null);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    if (resendCooldown > 0) {
      interval = setInterval(() => {
        setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [resendCooldown]);

  const handleCheckVerif = async () => {
    setCheckingVerif(true);
    setVerifFeedback(null);
    try {
      const res = await checkEmailVerified();
      if (res.verified) {
        setVerifFeedback({
          text: 'Email verified successfully! You have full access to examinations.',
          type: 'info',
        });
        setTimeout(() => setVerifFeedback(null), 4000);
        loadDashboardData();
      } else {
        setVerifFeedback({
          text: 'Your email is not verified yet. Please check your inbox and spam folder, and click the verification link first.',
          type: 'error',
        });
        setTimeout(() => setVerifFeedback(null), 5000);
      }
    } catch (e: any) {
      setVerifFeedback({ text: e.message || 'Error checking verification status', type: 'error' });
    } finally {
      setCheckingVerif(false);
    }
  };

  const handleResendVerif = async () => {
    if (resendCooldown > 0 || resendingVerif) return;
    setResendingVerif(true);
    setVerifFeedback(null);
    try {
      await resendVerificationEmail();
      setResendCooldown(60);
      setVerifFeedback({
        text: 'Verification email sent. Please check your inbox and spam folder.',
        type: 'info',
      });
      setTimeout(() => setVerifFeedback(null), 5000);
    } catch (e: any) {
      setVerifFeedback({
        text: e.message || 'Failed to resend verification email.',
        type: 'error',
      });
    } finally {
      setResendingVerif(false);
    }
  };

  const handleStartExamAttempt = (exam: Exam) => {
    if (exam.is_locked === 1 || exam.is_locked === true) {
      setVerifFeedback({
        text: 'This examination is currently locked by the administrator. Please wait until it is unlocked.',
        type: 'error',
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (!isEmailVerified) {
      setVerifFeedback({
        text: 'Email verification required! Please check your inbox and verify your email before starting an examination.',
        type: 'error',
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    onStartExam(exam);
  };

  useEffect(() => {
    if (!user) return;
    loadDashboardData();
    const onCloudHydrated = () => {
      void loadDashboardData();
    };
    window.addEventListener('pariksha:cloud-hydrated', onCloudHydrated);
    return () => {
      window.removeEventListener('pariksha:cloud-hydrated', onCloudHydrated);
    };
  }, [user]);

  const loadDashboardData = async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    setCloudPendingNotice(null);
    try {
      const [allExams, studentResults] = await Promise.all([
        api.getExams({ role: 'student', student_id: user.id }),
        api.getStudentResults(user.id),
      ]);
      setExams(allExams);
      setResults(studentResults);

      if (user.role !== 'admin') {
        const localIds = new Set<string>((allExams || []).map((e: any) => String(e.id || '')).filter(Boolean));
        hydratePublishedExamsForStudent(Array.from(localIds))
          .then(async ({ restored, examsCount, questionsCount, disabledByAdmin }) => {
            if (disabledByAdmin) return;
            if (restored && (examsCount > 0 || questionsCount > 0)) {
              const refreshed = await api.getExams({ role: 'student', student_id: user.id });
              setExams(refreshed);
            }
          })
          .catch(() => {});

        if (firebaseAuth.currentUser?.uid === user.id) {
          hydrateStudentHistoryFromFirestore(user.id)
            .then(async ({ restored }) => {
              if (restored) {
                const [refreshedExams, refreshedResults] = await Promise.all([
                  api.getExams({ role: 'student', student_id: user.id }),
                  api.getStudentResults(user.id),
                ]);
                setExams(refreshedExams);
                setResults(refreshedResults);
              }
            })
            .catch(() => {});
        }
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load dashboard data');
    } finally {
      setLoading(false);
    }
  };

  const availableExams = exams.filter(
    (e) => e.status === 'live' && (e.student_attempt_status !== 'completed' || e.can_reattempt)
  );

  const inProgressExam =
    exams.find((e) => e.status === 'live' && e.student_attempt_status === 'in_progress') || null;

  const pyqExams = exams.filter((e) => e.status === 'live' && e.exam_type === 'PYQ Test');
  const pyqCategories = Array.from(
    new Set(pyqExams.map((e) => e.exam_category || 'General PYQ'))
  ).sort();
  const pyqSubExams = Array.from(
    new Set(
      pyqExams
        .filter((e) => pyqFolderFilter === 'all' || (e.exam_category || 'General PYQ') === pyqFolderFilter)
        .map((e) => (e.sub_exam || '').trim())
        .filter(Boolean)
    )
  ).sort();
  const pyqYears = Array.from(
    new Set(
      pyqExams
        .filter((e) => {
          const cat = e.exam_category || 'General PYQ';
          if (pyqFolderFilter !== 'all' && cat !== pyqFolderFilter) return false;
          if (pyqSubExamFilter !== 'all' && (e.sub_exam || '').trim() !== pyqSubExamFilter) return false;
          return true;
        })
        .map((e) => (e.pyq_year || '').trim())
        .filter(Boolean)
    )
  ).sort((a, b) => b.localeCompare(a));

  const filteredPyqExams = pyqExams.filter((e) => {
    const cat = e.exam_category || 'General PYQ';
    if (pyqFolderFilter !== 'all' && cat !== pyqFolderFilter) return false;
    if (pyqSubExamFilter !== 'all' && (e.sub_exam || '').trim() !== pyqSubExamFilter) return false;
    if (pyqYearFilter !== 'all' && (e.pyq_year || '').trim() !== pyqYearFilter) return false;
    if (pyqSearch.trim()) {
      const hay = `${e.name} ${cat} ${e.sub_exam || ''} ${e.pyq_year || ''} ${e.exam_date || ''} ${e.tier || ''} ${e.shift || ''} ${e.description || ''}`.toLowerCase();
      if (!hay.includes(pyqSearch.trim().toLowerCase())) return false;
    }
    return true;
  });
  const upcomingExams = exams.filter((e) => e.status === 'scheduled');

  const publishedResults = results.filter(
    (r) => r.is_published !== 0 && (r as any).results_published !== 0
  );
  const avgScore =
    results.length > 0
      ? (results.reduce((acc, r) => acc + Number(r.percentage || 0), 0) / results.length).toFixed(1)
      : '0';
  const bestScore =
    publishedResults.length > 0
      ? Math.max(...publishedResults.map((r) => Number(r.percentage || 0))).toFixed(1)
      : null;
  const avgAccuracy =
    publishedResults.length > 0
      ? (publishedResults.reduce((acc, r) => acc + Number(r.accuracy || 0), 0) / publishedResults.length).toFixed(1)
      : null;

  const { latestResultByExamId, attemptCountByExamId } = useMemo(() => {
    const latestMap = new Map<string, ExamResult>();
    const countMap = new Map<string, number>();
    for (const r of results) {
      if (!r?.exam_id) continue;
      countMap.set(r.exam_id, (countMap.get(r.exam_id) || 0) + 1);
      const prev = latestMap.get(r.exam_id);
      if (!prev) {
        latestMap.set(r.exam_id, r);
      } else {
        const prevTs = new Date(prev.created_at || 0).getTime();
        const curTs = new Date(r.created_at || 0).getTime();
        if (curTs > prevTs) latestMap.set(r.exam_id, r);
      }
    }
    return { latestResultByExamId: latestMap, attemptCountByExamId: countMap };
  }, [results]);

  const currentHour = new Date().getHours();
  const timeGreeting =
    currentHour < 12 ? 'Good morning' : currentHour < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <div className="max-w-7xl mx-auto w-full px-3.5 sm:px-6 lg:px-8 py-5 sm:py-8 space-y-6">
      {/* Executive Candidate Desk Hero */}
      <section className="relative bg-gradient-to-br from-[#0A1F58] via-[#133C9D] to-[#1D4ED8] rounded-2xl border border-blue-600/60 text-white shadow-[0_18px_42px_-18px_rgba(29,78,216,0.52)] overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-arch-grid opacity-55"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'radial-gradient(640px circle at 96% 0%, rgba(125, 211, 252, 0.28), transparent 62%)',
          }}
        />

        <div className="relative z-10 p-5 sm:p-7 md:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-2.5 max-w-2xl">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-mono font-semibold uppercase tracking-wider text-sky-200">
              <span className="text-white font-bold">Candidate Desk</span>
              <span className="text-blue-300/60">·</span>
              <span>Roll: {user?.roll_number}</span>
              {user?.seat_number && (
                <>
                  <span className="text-blue-300/60">·</span>
                  <span className="text-sky-100">Seat: {user.seat_number}</span>
                </>
              )}
              {user?.target_exam && (
                <>
                  <span className="text-blue-300/60">·</span>
                  <span className="text-blue-100">{user.target_exam}</span>
                </>
              )}
            </div>

            <h1 className="text-2xl sm:text-3xl md:text-[34px] font-display font-extrabold tracking-tight text-white text-balance leading-[1.15]">
              {timeGreeting}, {user?.name}
            </h1>

            <p className="text-xs sm:text-sm text-blue-100/90 leading-relaxed max-w-xl">
              Launch live CBT examinations, practice organized previous year papers under real center timing, and track verified accuracy.
            </p>

            {/* Quick factual summary strip derived purely from live session data */}
            <div className="pt-1 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-sky-100 tabular-nums">
              {inProgressExam ? (
                <span className="inline-flex items-center gap-1.5 text-white font-semibold">
                  <Clock className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                  <span>Unfinished attempt in {inProgressExam.name}</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-blue-100">
                  <ShieldCheck className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                  <span>Examination terminal synced &amp; ready</span>
                </span>
              )}

              {bestScore !== null && (
                <>
                  <span className="text-blue-300/50 hidden sm:inline">|</span>
                  <span className="inline-flex items-center gap-1.5 text-sky-100">
                    <TrendingUp className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                    <span>
                      Personal Best: <strong className="text-white font-semibold">{bestScore}%</strong>
                    </span>
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center lg:items-end gap-3 shrink-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={loadDashboardData}
                aria-label="Refresh dashboard data"
                className="min-h-[44px] px-4 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white border border-white/25 backdrop-blur-xs text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer whitespace-nowrap shrink-0 shadow-xs"
              >
                <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh Terminal</span>
              </button>
            </div>

            {/* Compact Candidate Gate & Verification Strip */}
            <div className="flex flex-wrap items-center justify-between lg:justify-end gap-x-4 gap-y-1 text-[11px] font-mono text-blue-200 px-1">
              <span>
                Gate Token:{' '}
                <strong className="text-white">
                  {(user as any)?.entry_token ||
                    `GATE-${(user?.roll_number?.replace(/[^0-9]/g, '') || '851218').slice(-6)}`}
                </strong>
              </span>
              <span>
                Status:{' '}
                <strong className={isEmailVerified ? 'text-emerald-300' : 'text-amber-300'}>
                  {isEmailVerified ? 'Verified Access' : 'Verification Pending'}
                </strong>
              </span>
            </div>
          </div>
        </div>

        {/* Hairline-divided Interactive Metric Strip */}
        <div className="relative z-10 grid grid-cols-2 sm:grid-cols-4 gap-px bg-blue-200/80 border-t border-blue-500/40">
          <button
            type="button"
            onClick={() => setActiveTab('available')}
            className={`text-left px-4 py-3.5 sm:px-6 sm:py-4 transition cursor-pointer group ${
              activeTab === 'available'
                ? 'bg-gradient-to-b from-blue-50 to-blue-100/90'
                : 'bg-white hover:bg-blue-50/75'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className={`text-[10px] sm:text-[11px] font-bold uppercase tracking-wider ${
                  activeTab === 'available' ? 'text-blue-700' : 'text-slate-500 group-hover:text-blue-700'
                }`}
              >
                Available Exams
              </span>
              <ArrowRight
                className={`w-3.5 h-3.5 transition-all ${
                  activeTab === 'available'
                    ? 'text-blue-700'
                    : 'text-blue-400 group-hover:text-blue-700 group-hover:translate-x-0.5'
                }`}
              />
            </div>
            <div className="text-xl sm:text-2xl font-display font-extrabold text-blue-950 tabular-nums mt-0.5 flex items-baseline gap-2">
              <span>{availableExams.length}</span>
              <span className="text-[11px] font-sans font-semibold text-blue-700/80">live now</span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('completed')}
            className={`text-left px-4 py-3.5 sm:px-6 sm:py-4 transition cursor-pointer group ${
              activeTab === 'completed'
                ? 'bg-gradient-to-b from-blue-50 to-blue-100/90'
                : 'bg-white hover:bg-blue-50/75'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className={`text-[10px] sm:text-[11px] font-bold uppercase tracking-wider ${
                  activeTab === 'completed' ? 'text-blue-700' : 'text-slate-500 group-hover:text-blue-700'
                }`}
              >
                Completed Tests
              </span>
              <ArrowRight
                className={`w-3.5 h-3.5 transition-all ${
                  activeTab === 'completed'
                    ? 'text-blue-700'
                    : 'text-blue-400 group-hover:text-blue-700 group-hover:translate-x-0.5'
                }`}
              />
            </div>
            <div className="text-xl sm:text-2xl font-display font-extrabold text-blue-950 tabular-nums mt-0.5 flex items-baseline gap-2">
              <span>{results.length}</span>
              <span className="text-[11px] font-sans font-semibold text-blue-700/80">
                {avgAccuracy !== null ? `${avgAccuracy}% acc.` : 'submitted'}
              </span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('completed')}
            className="text-left px-4 py-3.5 sm:px-6 sm:py-4 bg-white hover:bg-blue-50/75 transition cursor-pointer group"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500 group-hover:text-blue-700">
                Average Score
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-blue-400 group-hover:text-blue-700 group-hover:translate-x-0.5 transition-all" />
            </div>
            <div className="text-xl sm:text-2xl font-display font-extrabold text-blue-700 tabular-nums mt-0.5 flex items-baseline gap-2">
              <span>{avgScore}%</span>
              {bestScore !== null && (
                <span className="text-[11px] font-sans font-semibold text-blue-700/80">best {bestScore}%</span>
              )}
            </div>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('upcoming')}
            className={`text-left px-4 py-3.5 sm:px-6 sm:py-4 transition cursor-pointer group ${
              activeTab === 'upcoming'
                ? 'bg-gradient-to-b from-blue-50 to-blue-100/90'
                : 'bg-white hover:bg-blue-50/75'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className={`text-[10px] sm:text-[11px] font-bold uppercase tracking-wider ${
                  activeTab === 'upcoming' ? 'text-blue-700' : 'text-slate-500 group-hover:text-blue-700'
                }`}
              >
                Upcoming Scheduled
              </span>
              <ArrowRight
                className={`w-3.5 h-3.5 transition-all ${
                  activeTab === 'upcoming'
                    ? 'text-blue-700'
                    : 'text-blue-400 group-hover:text-blue-700 group-hover:translate-x-0.5'
                }`}
              />
            </div>
            <div className="text-xl sm:text-2xl font-display font-extrabold text-blue-950 tabular-nums mt-0.5 flex items-baseline gap-2">
              <span>{upcomingExams.length}</span>
              <span className="text-[11px] font-sans font-semibold text-blue-700/80">
                {pyqExams.length} PYQ live
              </span>
            </div>
          </button>
        </div>
      </section>

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs sm:text-sm flex items-center space-x-3">
          <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
          <span className="font-semibold">{error}</span>
        </div>
      )}

      {cloudPendingNotice && (
        <div className="p-4 rounded-xl bg-blue-50 border border-blue-300 text-blue-950 text-xs sm:text-sm flex items-center space-x-3">
          <AlertCircle className="w-5 h-5 text-blue-600 shrink-0" />
          <span className="font-semibold">{cloudPendingNotice}</span>
        </div>
      )}

      {verifFeedback && (
        <div
          className={`p-4 rounded-xl text-xs sm:text-sm flex items-center space-x-3 animate-in fade-in border ${
            verifFeedback.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-900'
              : 'bg-blue-50 border-blue-300 text-blue-900'
          }`}
        >
          {verifFeedback.type === 'error' ? (
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
          ) : (
            <CheckCircle2 className="w-5 h-5 text-blue-600 shrink-0" />
          )}
          <span className="font-semibold">{verifFeedback.text}</span>
        </div>
      )}

      {!isEmailVerified && (
        <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-blue-50 via-white to-sky-50/70 border border-blue-200 text-slate-900 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 shadow-2xs">
          <div className="flex items-start space-x-3.5">
            <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0 mt-0.5 shadow-xs shadow-blue-600/20">
              <Mail className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-sm sm:text-base text-blue-950">Email Verification Required</span>
                <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700">· Pending</span>
              </div>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed break-words">
                Verification email sent to <strong className="text-blue-950 break-all">{user?.email}</strong>. Please check your inbox and spam folder, click the verification link, and click <strong>"Check Verification Status"</strong> to activate your test access.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 w-full md:w-auto">
            <button
              type="button"
              disabled={checkingVerif}
              onClick={handleCheckVerif}
              className="flex-1 md:flex-initial min-h-[42px] px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl transition flex items-center justify-center space-x-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap shadow-xs"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingVerif ? 'animate-spin' : ''}`} />
              <span>{checkingVerif ? 'Checking...' : 'Check Verification Status'}</span>
            </button>

            <button
              type="button"
              disabled={resendCooldown > 0 || resendingVerif}
              onClick={handleResendVerif}
              className="flex-1 md:flex-initial min-h-[42px] px-3.5 py-2 bg-white hover:bg-blue-50 text-blue-800 border border-blue-200 font-bold text-xs rounded-xl transition flex items-center justify-center space-x-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <span>{resendingVerif ? 'Sending...' : resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend Verification Email'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Active In-Progress Spotlight Bar */}
      {inProgressExam && (
        <div className="rounded-2xl bg-gradient-to-r from-[#0F2C7A] to-[#1D4ED8] border border-blue-500/60 px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-white shadow-[0_12px_28px_-16px_rgba(29,78,216,0.5)] animate-in fade-in">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/15 border border-white/25 text-sky-200 flex items-center justify-center shrink-0">
              <Clock className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-bold uppercase tracking-wider text-sky-200">
                Session In Progress · Saved Automatically
              </div>
              <div className="font-display font-bold text-sm sm:text-base text-white truncate">
                {inProgressExam.name}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => handleStartExamAttempt(inProgressExam)}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-white hover:bg-blue-50 text-blue-800 text-xs font-extrabold inline-flex items-center justify-center gap-2 transition cursor-pointer whitespace-nowrap shrink-0 shadow-xs"
          >
            <Play className="w-3.5 h-3.5 fill-blue-700 shrink-0" />
            <span>Continue Test Now</span>
          </button>
        </div>
      )}

      {/* Stylish Blue Underline Tab Navigation Bar */}
      <div className="bg-white/95 rounded-2xl border border-blue-200/85 px-4 sm:px-6 shadow-[0_4px_18px_-14px_rgba(29,78,216,0.22)]">
        <nav className="flex space-x-5 sm:space-x-8 overflow-x-auto scrollbar-none flex-nowrap">
          <button
            type="button"
            onClick={() => setActiveTab('available')}
            className={`min-h-[48px] py-3 px-1 font-bold text-xs sm:text-sm flex items-center space-x-2 border-b-[3px] transition shrink-0 whitespace-nowrap cursor-pointer ${
              activeTab === 'available'
                ? 'border-blue-600 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-blue-700'
            }`}
          >
            <span>Available Exams</span>
            <span className={`font-mono text-xs tabular-nums ${activeTab === 'available' ? 'text-blue-600' : 'text-slate-400'}`}>
              ({availableExams.length})
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('pyq')}
            className={`min-h-[48px] py-3 px-1 font-bold text-xs sm:text-sm flex items-center space-x-2 border-b-[3px] transition shrink-0 whitespace-nowrap cursor-pointer ${
              activeTab === 'pyq'
                ? 'border-blue-600 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-blue-700'
            }`}
          >
            <span>PYQ Practice Tests</span>
            <span className={`font-mono text-xs tabular-nums ${activeTab === 'pyq' ? 'text-blue-600' : 'text-slate-400'}`}>
              ({pyqExams.length})
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('upcoming')}
            className={`min-h-[48px] py-3 px-1 font-bold text-xs sm:text-sm flex items-center space-x-2 border-b-[3px] transition shrink-0 whitespace-nowrap cursor-pointer ${
              activeTab === 'upcoming'
                ? 'border-blue-600 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-blue-700'
            }`}
          >
            <span>Upcoming Schedule</span>
            <span className={`font-mono text-xs tabular-nums ${activeTab === 'upcoming' ? 'text-blue-600' : 'text-slate-400'}`}>
              ({upcomingExams.length})
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('completed')}
            className={`min-h-[48px] py-3 px-1 font-bold text-xs sm:text-sm flex items-center space-x-2 border-b-[3px] transition shrink-0 whitespace-nowrap cursor-pointer ${
              activeTab === 'completed'
                ? 'border-blue-600 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-blue-700'
            }`}
          >
            <span>Given Exams &amp; Results</span>
            <span className={`font-mono text-xs tabular-nums ${activeTab === 'completed' ? 'text-blue-600' : 'text-slate-400'}`}>
              ({results.length})
            </span>
          </button>
        </nav>
      </div>

      {loading ? (
        <div className="py-16 text-center text-slate-500">
          <div className="inline-block animate-spin rounded-full h-8 w-8 border-2 border-blue-600 border-t-transparent mb-3"></div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-600">Loading examination schedule...</p>
        </div>
      ) : (
        <div>
          {activeTab === 'available' && (
            <div className="space-y-5">
              {exams.some((e) => e.is_assigned_to_student) && (
                <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-blue-50 via-white to-sky-50/70 border border-blue-300 text-slate-900 flex flex-wrap items-center justify-between gap-3 animate-in fade-in duration-300">
                  <div className="flex items-center space-x-3.5">
                    <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-xs shadow-blue-600/20">
                      <Lock className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                        <span className="text-sm sm:text-base font-display text-blue-950">
                          Center Allocated Examination
                        </span>
                        <span className="text-blue-700 uppercase tracking-wider">· Customized Desk Test</span>
                        {(exams.find((e) => (e as any).student_seat_number) as any)?.student_seat_number && (
                          <span className="font-mono text-blue-900">
                            · Seat {(exams.find((e) => (e as any).student_seat_number) as any)?.student_seat_number}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                        Your terminal has been configured by the center administrator for your assigned examination paper.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {availableExams.length === 0 ? (
                <div className="bg-white rounded-2xl border border-blue-200/85 p-8 sm:p-12 text-center max-w-lg mx-auto shadow-[0_8px_24px_-16px_rgba(29,78,216,0.22)]">
                  <div className="w-12 h-12 rounded-xl bg-blue-50 border border-blue-200 text-blue-600 flex items-center justify-center mx-auto mb-3">
                    <Clock className="w-6 h-6" />
                  </div>
                  <h3 className="text-base font-display font-bold text-blue-950">Exam Allocation Pending</h3>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    Welcome candidate <strong>{user?.name}</strong> (Roll: <span className="font-mono text-blue-800">{user?.roll_number}</span>). Your exam paper is being assigned by the center administrator at the desk.
                  </p>
                  <p className="text-[11px] text-blue-700 font-semibold mt-2">
                    Please contact the center invigilator at the verification desk to assign your test, or explore the PYQ Practice Tests tab.
                  </p>
                  <button
                    type="button"
                    onClick={loadDashboardData}
                    className="mt-4 min-h-[44px] px-5 py-2 bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap shadow-xs shadow-blue-600/25"
                  >
                    Refresh Terminal
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 items-stretch">
                  {availableExams.map((exam) => {
                    const hasCalc = Boolean(exam.calculator_enabled || exam.global_calculator_enabled);
                    const isLocked = exam.is_locked === 1 || exam.is_locked === true;
                    const lastResult = latestResultByExamId.get(exam.id);
                    const attemptCount = attemptCountByExamId.get(exam.id) || 0;
                    const isAlreadyGiven =
                      exam.student_attempt_status === 'completed' || Boolean(lastResult);
                    const isLastScorePublished =
                      lastResult &&
                      lastResult.is_published !== 0 &&
                      (lastResult as any).results_published !== 0;
                    const scorecardAttemptId = lastResult?.attempt_id || exam.student_attempt_id;

                    return (
                      <div
                        key={exam.id}
                        className={`bg-white rounded-2xl border transition-all duration-200 flex flex-col justify-between overflow-hidden hover:shadow-[0_14px_30px_-14px_rgba(29,78,216,0.28)] ${
                          isLocked
                            ? 'border-rose-200 opacity-95'
                            : exam.is_assigned_to_student
                            ? 'border-blue-500 ring-1 ring-blue-500/25'
                            : isAlreadyGiven
                            ? 'border-emerald-300/90 hover:border-emerald-500'
                            : 'border-blue-200/85 hover:border-blue-400'
                        }`}
                      >
                        <div className={`h-1.5 bg-gradient-to-r ${isLocked ? 'from-rose-500 via-rose-400 to-amber-300' : isAlreadyGiven ? 'from-emerald-600 via-emerald-500 to-teal-400' : 'from-[#10348F] via-blue-600 to-sky-400'}`} />
                        <div className="p-5 sm:p-6 flex-1 flex flex-col bg-gradient-to-b from-blue-50/45 via-white to-white">
                          <div className="flex flex-wrap items-center justify-between gap-2 mb-3 text-[11px] font-bold uppercase tracking-wider">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {isLocked ? (
                                <span className="text-rose-700 inline-flex items-center gap-1">
                                  <Lock className="w-3 h-3 shrink-0" />
                                  Locked by Admin
                                </span>
                              ) : isAlreadyGiven ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-bold uppercase tracking-wider">
                                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                                  Already Given{attemptCount > 1 ? ` (${attemptCount}x)` : ''}
                                </span>
                              ) : (
                                <span className="text-emerald-700">Live Now</span>
                              )}
                              {exam.is_assigned_to_student && (
                                <>
                                  <span className="text-blue-300">·</span>
                                  <span className="text-blue-700">Assigned Desk</span>
                                </>
                              )}
                            </div>
                            <span className="text-blue-700 font-semibold truncate max-w-[140px]">
                              {exam.subject_name || 'General'}
                            </span>
                          </div>

                          <h3 className="font-display font-bold text-[17px] text-slate-900 leading-snug">
                            {exam.name}
                          </h3>

                          <p className="text-xs text-slate-600 mt-2 line-clamp-2 leading-relaxed">
                            {exam.description || 'Standard Computer Based Test mock examination.'}
                          </p>

                          <div className="mt-auto pt-5">
                            {isAlreadyGiven && lastResult && (
                              <div className="mb-3 px-3 py-2 rounded-lg bg-emerald-50/80 border border-emerald-200/90 text-[11px] text-emerald-900 flex flex-wrap items-center justify-between gap-2 tabular-nums">
                                <span className="font-semibold">
                                  {isLastScorePublished
                                    ? `Last Score: ${Number(lastResult.final_score || 0).toFixed(2)}/${lastResult.total_marks || exam.total_marks} (${lastResult.percentage}%)`
                                    : 'Submitted · Score pending release'}
                                </span>
                                {lastResult.created_at && !Number.isNaN(new Date(lastResult.created_at).getTime()) && (
                                  <span className="text-[10px] text-emerald-700 font-medium">
                                    {new Date(lastResult.created_at).toLocaleDateString([], { dateStyle: 'medium' })}
                                  </span>
                                )}
                              </div>
                            )}

                            {hasCalc && (
                              <div className="mb-3 inline-flex items-center gap-1.5 text-[11px] font-semibold text-blue-700">
                                <Calculator className="w-3.5 h-3.5 shrink-0" />
                                <span>On-screen calculator available</span>
                              </div>
                            )}

                            <div className="grid grid-cols-2 gap-3 pt-4 border-t border-blue-100 text-xs tabular-nums">
                              <div className="flex items-center space-x-2 text-slate-600">
                                <Clock className="w-4 h-4 text-blue-600 shrink-0" />
                                <span><strong className="text-slate-900">{exam.duration_minutes}</strong> mins</span>
                              </div>
                              <div className="flex items-center space-x-2 text-slate-600">
                                <HelpCircle className="w-4 h-4 text-blue-600 shrink-0" />
                                <span><strong className="text-slate-900">{exam.question_count || exam.total_questions}</strong> Qs</span>
                              </div>
                              <div className="flex items-center space-x-2 text-slate-600">
                                <Award className="w-4 h-4 text-blue-600 shrink-0" />
                                <span><strong className="text-slate-900">{exam.total_marks}</strong> Marks</span>
                              </div>
                              <div className="flex items-center space-x-2 text-slate-600">
                                <AlertCircle className="w-4 h-4 text-blue-600 shrink-0" />
                                <span>Neg <strong className="text-slate-900">-{exam.negative_marks}</strong></span>
                              </div>
                            </div>
                          </div>
                        </div>

                        <div className="p-4 bg-gradient-to-r from-blue-50/85 to-sky-50/70 border-t border-blue-100">
                          {exam.student_attempt_status === 'in_progress' ? (
                            <button
                              type="button"
                              onClick={() => handleStartExamAttempt(exam)}
                              className="w-full min-h-[44px] py-2.5 px-4 rounded-xl bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white text-xs font-bold flex items-center justify-center space-x-2 transition cursor-pointer whitespace-nowrap shadow-xs shadow-blue-600/25"
                            >
                              <Play className="w-4 h-4 fill-white shrink-0" />
                              <span>Resume In-Progress Test</span>
                            </button>
                          ) : exam.student_attempt_status === 'completed' && exam.can_reattempt ? (
                            <div className="flex flex-col sm:flex-row gap-2">
                              {scorecardAttemptId && isLastScorePublished && (
                                <button
                                  type="button"
                                  onClick={() => onViewResult(scorecardAttemptId)}
                                  className="flex-1 min-h-[44px] py-2.5 px-3 rounded-xl bg-white hover:bg-blue-50 text-blue-800 border border-blue-200 text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer whitespace-nowrap"
                                >
                                  <FileText className="w-4 h-4 shrink-0" />
                                  <span>View Scorecard</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleStartExamAttempt(exam)}
                                className="flex-1 min-h-[44px] py-2.5 px-3 rounded-xl bg-gradient-to-r from-[#10348F] to-blue-700 hover:from-[#0C276D] hover:to-blue-800 text-white text-xs font-bold flex items-center justify-center space-x-1.5 transition cursor-pointer whitespace-nowrap shadow-xs shadow-blue-800/20"
                              >
                                <RotateCcw className="w-4 h-4 shrink-0" />
                                <span>Re-attempt</span>
                              </button>
                            </div>
                          ) : isLocked ? (
                            <button
                              type="button"
                              disabled
                              className="w-full min-h-[44px] py-2.5 px-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold flex items-center justify-center space-x-2 cursor-not-allowed whitespace-nowrap"
                            >
                              <Lock className="w-4 h-4 shrink-0" />
                              <span>Locked by Admin</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleStartExamAttempt(exam)}
                              className="w-full min-h-[44px] py-2.5 px-4 rounded-xl bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white text-xs font-bold flex items-center justify-center space-x-2 transition cursor-pointer whitespace-nowrap shadow-xs shadow-blue-600/25"
                            >
                              <Play className="w-4 h-4 fill-white shrink-0" />
                              <span>Start Examination</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {results.length > 0 && (
                <div className="p-4 rounded-2xl bg-emerald-50/80 border border-emerald-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 text-xs text-emerald-950 font-semibold">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>
                      You have already given <strong>{results.length}</strong> {results.length === 1 ? 'exam' : 'exams'}. All your submitted papers and scorecards are saved.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('completed')}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 hover:text-emerald-950 underline underline-offset-4 cursor-pointer whitespace-nowrap"
                  >
                    <span>View Given Exams &amp; Scorecards</span>
                    <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                  </button>
                </div>
              )}
            </div>
          )}

          {activeTab === 'pyq' && (
            <div className="space-y-5">
              <div className="bg-white/95 rounded-2xl border border-blue-200/85 p-3.5 sm:p-4 space-y-3 shadow-[0_4px_18px_-14px_rgba(29,78,216,0.22)]">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex items-center gap-2 overflow-x-auto sm:flex-wrap scrollbar-none pb-1 sm:pb-0 flex-nowrap">
                    <button
                      type="button"
                      onClick={() => {
                        setPyqFolderFilter('all');
                        setPyqSubExamFilter('all');
                        setPyqYearFilter('all');
                      }}
                      className={`min-h-[42px] px-3.5 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer shrink-0 whitespace-nowrap ${
                        pyqFolderFilter === 'all'
                          ? 'bg-blue-600 text-white border-blue-600 shadow-xs shadow-blue-600/20'
                          : 'bg-blue-50/75 text-blue-900 border-blue-200 hover:bg-blue-100/80'
                      }`}
                    >
                      All Categories ({pyqExams.length})
                    </button>
                    {pyqCategories.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => {
                          setPyqFolderFilter(cat);
                          setPyqSubExamFilter('all');
                          setPyqYearFilter('all');
                        }}
                        className={`min-h-[42px] px-3.5 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer shrink-0 whitespace-nowrap ${
                          pyqFolderFilter === cat
                            ? 'bg-blue-600 text-white border-blue-600 shadow-xs shadow-blue-600/20'
                            : 'bg-blue-50/75 text-blue-900 border-blue-200 hover:bg-blue-100/80'
                        }`}
                      >
                        {cat} ({pyqExams.filter((e) => (e.exam_category || 'General PYQ') === cat).length})
                      </button>
                    ))}
                  </div>

                  <div className="relative w-full md:w-72">
                    <Search className="w-4 h-4 text-blue-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={pyqSearch}
                      onChange={(e) => setPyqSearch(e.target.value)}
                      placeholder="Search paper, date, year, shift..."
                      className="min-h-[44px] pl-10 pr-9 py-2 border border-blue-200 rounded-xl text-sm sm:text-xs bg-blue-50/50 focus:bg-white focus:border-blue-500 w-full"
                    />
                    {pyqSearch && (
                      <button
                        type="button"
                        onClick={() => setPyqSearch('')}
                        aria-label="Clear PYQ search"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-blue-400 hover:text-blue-700 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {(pyqSubExams.length > 0 || pyqYears.length > 0) && (
                  <div className="pt-2.5 border-t border-blue-100 flex flex-wrap items-center gap-2">
                    {pyqSubExams.length > 0 && (
                      <div className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap scrollbar-none pb-0.5 flex-nowrap">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-blue-700 mr-1 shrink-0">
                          Exam:
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setPyqSubExamFilter('all');
                            setPyqYearFilter('all');
                          }}
                          className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer whitespace-nowrap shrink-0 ${
                            pyqSubExamFilter === 'all'
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-blue-50/75 text-blue-900 border-blue-200 hover:bg-blue-100'
                          }`}
                        >
                          All Exams
                        </button>
                        {pyqSubExams.map((sub) => (
                          <button
                            key={sub}
                            type="button"
                            onClick={() => {
                              setPyqSubExamFilter(sub);
                              setPyqYearFilter('all');
                            }}
                            className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer whitespace-nowrap shrink-0 ${
                              pyqSubExamFilter === sub
                                ? 'bg-blue-600 text-white border-blue-600'
                                : 'bg-blue-50/75 text-blue-900 border-blue-200 hover:bg-blue-100'
                            }`}
                          >
                            {sub}
                          </button>
                        ))}
                      </div>
                    )}

                    {pyqYears.length > 0 && (
                      <div className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap scrollbar-none pb-0.5 flex-nowrap sm:ml-auto">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-blue-700 mr-1 shrink-0">
                          Year:
                        </span>
                        <button
                          type="button"
                          onClick={() => setPyqYearFilter('all')}
                          className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer whitespace-nowrap shrink-0 ${
                            pyqYearFilter === 'all'
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-blue-50/75 text-blue-900 border-blue-200 hover:bg-blue-100'
                          }`}
                        >
                          All
                        </button>
                        {pyqYears.map((yr) => (
                          <button
                            key={yr}
                            type="button"
                            onClick={() => setPyqYearFilter(yr)}
                            className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-bold tabular-nums border transition cursor-pointer whitespace-nowrap shrink-0 ${
                              pyqYearFilter === yr
                                ? 'bg-blue-600 text-white border-blue-600'
                                : 'bg-blue-50/75 text-blue-900 border-blue-200 hover:bg-blue-100'
                            }`}
                          >
                            {yr}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {filteredPyqExams.length === 0 ? (
                <div className="bg-white rounded-2xl border border-blue-200/85 p-10 text-center max-w-lg mx-auto shadow-2xs">
                  <BookOpen className="w-10 h-10 text-blue-300 mx-auto mb-3" />
                  <h3 className="text-base font-display font-bold text-blue-950">No PYQ Practice Tests Published Yet</h3>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    When your administrator releases previous year papers from the PYQ Exam Explorer or Question Vault, they will appear here organized by exam, year, and shift.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 items-stretch">
                  {filteredPyqExams.map((exam) => {
                    const hasCalc = Boolean(exam.calculator_enabled || exam.global_calculator_enabled);
                    const lastResult = latestResultByExamId.get(exam.id);
                    const attemptCount = attemptCountByExamId.get(exam.id) || 0;
                    const isAlreadyGiven =
                      exam.student_attempt_status === 'completed' || Boolean(lastResult);
                    const isLastScorePublished =
                      lastResult &&
                      lastResult.is_published !== 0 &&
                      (lastResult as any).results_published !== 0;

                    return (
                      <div
                        key={exam.id}
                        className={`bg-white rounded-2xl border hover:shadow-[0_14px_30px_-14px_rgba(29,78,216,0.28)] transition-all duration-200 flex flex-col justify-between overflow-hidden ${
                          isAlreadyGiven
                            ? 'border-emerald-300/90 hover:border-emerald-500'
                            : 'border-blue-200/85 hover:border-blue-400'
                        }`}
                      >
                        <div className={`h-1.5 bg-gradient-to-r ${isAlreadyGiven ? 'from-emerald-600 via-emerald-500 to-teal-400' : 'from-[#10348F] via-blue-600 to-sky-400'}`} />
                        <div className="p-5 sm:p-6 flex-1 flex flex-col bg-gradient-to-b from-blue-50/45 via-white to-white">
                          <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5 text-[11px] font-bold uppercase tracking-wider">
                            {isAlreadyGiven ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-bold uppercase tracking-wider">
                                <CheckCircle2 className="w-3 h-3 shrink-0" />
                                Already Given{attemptCount > 1 ? ` (${attemptCount}x)` : ''}
                              </span>
                            ) : (
                              <span className="text-emerald-700">Live PYQ Test</span>
                            )}
                            <span className="text-blue-700 font-semibold truncate">
                              {exam.sub_exam
                                ? `${exam.exam_category || 'PYQ'} › ${exam.sub_exam}`
                                : exam.exam_category || 'PYQ Paper'}
                            </span>
                          </div>

                          <h3 className="font-display font-bold text-[17px] text-slate-900 leading-snug">{exam.name}</h3>

                          {(exam.pyq_year || exam.exam_date || exam.tier || exam.shift) && (
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1.5 text-[11px] font-semibold text-blue-800/80 tabular-nums">
                              {exam.pyq_year && <span>Year {exam.pyq_year}</span>}
                              {exam.exam_date && (
                                <>
                                  {exam.pyq_year && <span className="text-blue-300">·</span>}
                                  <span>{exam.exam_date}</span>
                                </>
                              )}
                              {exam.tier && (
                                <>
                                  {(exam.pyq_year || exam.exam_date) && <span className="text-blue-300">·</span>}
                                  <span>{exam.tier}</span>
                                </>
                              )}
                              {exam.shift && (
                                <>
                                  {(exam.pyq_year || exam.exam_date || exam.tier) && <span className="text-blue-300">·</span>}
                                  <span>{exam.shift}</span>
                                </>
                              )}
                            </div>
                          )}

                          <p className="text-xs text-slate-600 mt-2 line-clamp-2 leading-relaxed">
                            {exam.description || 'Previous year official CBT practice paper.'}
                          </p>

                          <div className="mt-auto pt-4">
                            {isAlreadyGiven && lastResult && (
                              <div className="mb-3 px-3 py-2 rounded-lg bg-emerald-50/80 border border-emerald-200/90 text-[11px] text-emerald-900 flex flex-wrap items-center justify-between gap-2 tabular-nums">
                                <span className="font-semibold">
                                  {isLastScorePublished
                                    ? `Last Score: ${Number(lastResult.final_score || 0).toFixed(2)}/${lastResult.total_marks || exam.total_marks} (${lastResult.percentage}%)`
                                    : 'Submitted · Score pending release'}
                                </span>
                                {lastResult.created_at && !Number.isNaN(new Date(lastResult.created_at).getTime()) && (
                                  <span className="text-[10px] text-emerald-700 font-medium">
                                    {new Date(lastResult.created_at).toLocaleDateString([], { dateStyle: 'medium' })}
                                  </span>
                                )}
                              </div>
                            )}

                            {hasCalc && (
                              <div className="mb-3 inline-flex items-center gap-1.5 text-[11px] font-semibold text-blue-700">
                                <Calculator className="w-3.5 h-3.5 shrink-0" />
                                <span>On-screen calculator available</span>
                              </div>
                            )}

                            <div className="grid grid-cols-2 gap-3 pt-4 border-t border-blue-100 text-xs tabular-nums">
                              <div className="flex items-center gap-2 text-slate-600">
                                <Clock className="w-4 h-4 text-blue-600 shrink-0" />
                                <span><strong className="text-slate-900">{exam.duration_minutes}</strong> mins</span>
                              </div>
                              <div className="flex items-center gap-2 text-slate-600">
                                <HelpCircle className="w-4 h-4 text-blue-600 shrink-0" />
                                <span><strong className="text-slate-900">{exam.question_count || exam.total_questions}</strong> Qs</span>
                              </div>
                              <div className="flex items-center gap-2 text-slate-600">
                                <Award className="w-4 h-4 text-blue-600 shrink-0" />
                                <span><strong className="text-slate-900">{exam.total_marks}</strong> Marks</span>
                              </div>
                              <div className="flex items-center gap-2 text-slate-600">
                                <AlertCircle className="w-4 h-4 text-blue-600 shrink-0" />
                                <span>Neg <strong className="text-slate-900">-{exam.negative_marks}</strong></span>
                              </div>
                            </div>
                          </div>
                        </div>

                        <div className="p-4 bg-gradient-to-r from-blue-50/85 to-sky-50/70 border-t border-blue-100">
                          {exam.student_attempt_status === 'in_progress' ? (
                            <button
                              type="button"
                              onClick={() => handleStartExamAttempt(exam)}
                              className="w-full min-h-[44px] py-2.5 px-4 rounded-xl bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer whitespace-nowrap shadow-xs shadow-blue-600/25"
                            >
                              <Play className="w-4 h-4 fill-white shrink-0" />
                              <span>Resume PYQ Test</span>
                            </button>
                          ) : exam.student_attempt_status === 'completed' ? (
                            <div className="flex flex-col sm:flex-row gap-2">
                              {exam.student_attempt_id && (
                                <button
                                  type="button"
                                  onClick={() => onViewResult(exam.student_attempt_id!)}
                                  className="flex-1 min-h-[44px] py-2.5 px-3 rounded-xl bg-gradient-to-r from-[#10348F] to-blue-800 hover:from-[#0C276D] hover:to-blue-900 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer whitespace-nowrap shadow-xs"
                                >
                                  <FileText className="w-4 h-4 shrink-0" />
                                  <span>View Result</span>
                                </button>
                              )}
                              {exam.can_reattempt && (
                                <button
                                  type="button"
                                  onClick={() => handleStartExamAttempt(exam)}
                                  className="flex-1 min-h-[44px] py-2.5 px-3 rounded-xl bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer whitespace-nowrap shadow-xs shadow-blue-600/25"
                                >
                                  <RotateCcw className="w-4 h-4 shrink-0" />
                                  <span>Re-attempt</span>
                                </button>
                              )}
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleStartExamAttempt(exam)}
                              className="w-full min-h-[44px] py-2.5 px-4 rounded-xl bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer whitespace-nowrap shadow-xs shadow-blue-600/25"
                            >
                              <Play className="w-4 h-4 fill-white shrink-0" />
                              <span>Start PYQ Practice Test</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {activeTab === 'upcoming' && (
            <div>
              {upcomingExams.length === 0 ? (
                <div className="bg-white rounded-2xl border border-blue-200/85 p-8 sm:p-12 text-center shadow-2xs">
                  <Calendar className="w-11 h-11 text-blue-300 mx-auto mb-3" />
                  <h3 className="text-base font-display font-bold text-blue-950">No Upcoming Exams Scheduled</h3>
                  <p className="text-xs text-slate-500 max-w-md mx-auto mt-1">
                    Future scheduled examination sessions will appear here with scheduled dates and times.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 items-stretch">
                  {upcomingExams.map((exam) => (
                    <div
                      key={exam.id}
                      className="bg-white rounded-2xl border border-blue-200/85 hover:border-blue-400 hover:shadow-[0_12px_28px_-14px_rgba(29,78,216,0.25)] overflow-hidden flex flex-col justify-between transition"
                    >
                      <div className="h-1.5 bg-gradient-to-r from-blue-600 to-sky-400" />
                      <div className="p-5 sm:p-6 flex-1 flex flex-col justify-between">
                        <div>
                          <div className="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider">
                            <span className="text-blue-700">Scheduled Session</span>
                            <span className="text-blue-600 font-semibold">{exam.subject_name || 'General'}</span>
                          </div>
                          <h3 className="font-display font-bold text-[17px] text-slate-900 mt-2 leading-snug">{exam.name}</h3>
                          <p className="text-xs text-slate-500 mt-1.5 leading-relaxed line-clamp-2">{exam.description}</p>
                        </div>
                        <div className="mt-5 pt-4 border-t border-blue-100 text-xs text-slate-600 space-y-2 tabular-nums">
                          <div className="flex items-center justify-between">
                            <span>Duration</span>
                            <strong className="text-blue-950">{exam.duration_minutes} minutes</strong>
                          </div>
                          <div className="flex items-center justify-between">
                            <span>Total Questions</span>
                            <strong className="text-blue-950">{exam.total_questions}</strong>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span>Starts</span>
                            <strong className="text-blue-700 text-right">
                              {exam.start_datetime && !Number.isNaN(new Date(exam.start_datetime).getTime())
                                ? new Date(exam.start_datetime).toLocaleString()
                                : 'Schedule TBA'}
                            </strong>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'completed' && (
            <div className="space-y-4">
              {results.length === 0 ? (
                <div className="bg-white rounded-2xl border border-blue-200/85 p-8 sm:p-12 text-center shadow-2xs">
                  <CheckCircle2 className="w-11 h-11 text-blue-300 mx-auto mb-3" />
                  <h3 className="text-base font-display font-bold text-blue-950">No Tests Attempted Yet</h3>
                  <p className="text-xs text-slate-500 max-w-md mx-auto mt-1">
                    Once you submit a test, your scorecard and answer key analysis will appear here.
                  </p>
                </div>
              ) : (
                <>
                  {publishedResults.length > 0 && (
                    <div className="bg-gradient-to-r from-[#0B2361] via-[#133A98] to-[#1D4ED8] rounded-2xl border border-blue-600/50 p-4 sm:p-5 grid grid-cols-2 sm:grid-cols-4 gap-4 tabular-nums text-white shadow-[0_12px_28px_-16px_rgba(29,78,216,0.45)]">
                      <div>
                        <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-sky-200 block">
                          Published Scorecards
                        </span>
                        <span className="text-lg sm:text-xl font-display font-extrabold text-white">
                          {publishedResults.length} / {results.length}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-sky-200 block">
                          Average Score
                        </span>
                        <span className="text-lg sm:text-xl font-display font-extrabold text-sky-200">
                          {avgScore}%
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-sky-200 block">
                          Personal Best
                        </span>
                        <span className="text-lg sm:text-xl font-display font-extrabold text-white">
                          {bestScore ?? '0'}%
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-sky-200 block">
                          Mean Accuracy
                        </span>
                        <span className="text-lg sm:text-xl font-display font-extrabold text-white">
                          {avgAccuracy ?? '0'}%
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="space-y-3.5">
                    {results.map((res) => {
                      const isScoreVisible = res.is_published !== 0 && (res as any).results_published !== 0;
                      const pctNum = Math.min(100, Math.max(0, Number(res.percentage || 0)));
                      const accNum = Math.min(100, Math.max(0, Number(res.accuracy || 0)));

                      return (
                        <div
                          key={res.id}
                          className="bg-white rounded-2xl border border-blue-200/85 hover:border-blue-400 hover:shadow-[0_12px_28px_-16px_rgba(29,78,216,0.24)] p-4 sm:p-5 transition-all flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                        >
                          <div className="space-y-1 min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="font-display font-bold text-base text-slate-900">{res.exam_name}</h3>
                              {isScoreVisible ? (
                                <span className="text-xs font-mono font-bold text-blue-700 whitespace-nowrap">
                                  · Rank #{res.rank || 1}
                                </span>
                              ) : (
                                <span className="text-[11px] font-bold text-blue-800 inline-flex items-center gap-1 whitespace-nowrap">
                                  <Lock className="w-3 h-3 shrink-0" />
                                  <span>Pending Release</span>
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-500">
                              Submitted on{' '}
                              {res.created_at && !Number.isNaN(new Date(res.created_at).getTime())
                                ? new Date(res.created_at).toLocaleString([], {
                                    dateStyle: 'medium',
                                    timeStyle: 'short',
                                  })
                                : 'Recently'}
                            </p>
                          </div>

                          {isScoreVisible ? (
                            <div className="grid grid-cols-3 gap-3 sm:gap-6 text-center w-full lg:w-auto py-3 lg:py-0 border-y lg:border-y-0 border-blue-100 tabular-nums shrink-0">
                              <div>
                                <span className="text-[10px] sm:text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Score</span>
                                <span className="text-sm sm:text-base font-display font-extrabold text-slate-900 whitespace-nowrap">
                                  {Number(res.final_score || 0).toFixed(2)}{' '}
                                  <span className="text-[11px] sm:text-xs text-slate-400 font-normal">
                                    / {res.total_marks || res.total_questions}
                                  </span>
                                </span>
                              </div>
                              <div>
                                <span className="text-[10px] sm:text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Percentage</span>
                                <span className="text-sm sm:text-base font-display font-extrabold text-blue-700 whitespace-nowrap">{res.percentage}%</span>
                                <div className="h-1.5 w-full bg-blue-100 rounded-full overflow-hidden mt-1">
                                  <div className="h-full bg-blue-600 rounded-full" style={{ width: `${pctNum}%` }} />
                                </div>
                              </div>
                              <div>
                                <span className="text-[10px] sm:text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Accuracy</span>
                                <span className="text-sm sm:text-base font-display font-extrabold text-blue-950 whitespace-nowrap">{res.accuracy}%</span>
                                <div className="h-1.5 w-full bg-blue-100 rounded-full overflow-hidden mt-1">
                                  <div className="h-full bg-[#10348F] rounded-full" style={{ width: `${accNum}%` }} />
                                </div>
                              </div>
                            </div>
                          ) : (
                            <div className="px-3.5 py-2.5 rounded-xl bg-blue-50/75 border border-blue-200 text-blue-950 text-xs flex items-center gap-2 lg:max-w-sm shrink-0">
                              <Lock className="w-4 h-4 text-blue-600 shrink-0" />
                              <span>
                                <strong>Score withheld:</strong> Results not published yet.
                              </span>
                            </div>
                          )}

                          <div className="w-full lg:w-auto flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                            {isScoreVisible ? (
                              <button
                                type="button"
                                onClick={() => onViewResult(res.attempt_id)}
                                className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer whitespace-nowrap shadow-xs shadow-blue-600/20"
                              >
                                <FileText className="w-4 h-4 shrink-0" />
                                <span>View Scorecard</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setWithheldNotice(res)}
                                className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-900 text-xs font-bold flex items-center justify-center gap-1.5 transition border border-blue-200 cursor-pointer whitespace-nowrap"
                              >
                                <Lock className="w-4 h-4 text-blue-600 shrink-0" />
                                <span>Check Status</span>
                              </button>
                            )}

                            {(() => {
                              const targetExam = exams.find((e) => e.id === res.exam_id);
                              const canReattempt = targetExam
                                ? targetExam.allow_reattempt !== 0 &&
                                  targetExam.allow_reattempt !== false &&
                                  targetExam.can_reattempt !== false &&
                                  targetExam.status === 'live'
                                : false;

                              if (canReattempt && targetExam) {
                                return (
                                  <button
                                    type="button"
                                    onClick={() => handleStartExamAttempt(targetExam)}
                                    className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl bg-gradient-to-r from-[#10348F] to-blue-800 hover:from-[#0C276D] hover:to-blue-900 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer whitespace-nowrap shadow-xs"
                                    title="Re-attempt this examination with fresh questions and timer"
                                  >
                                    <RotateCcw className="w-4 h-4 shrink-0" />
                                    <span>Re-attempt</span>
                                  </button>
                                );
                              }

                              if (
                                targetExam &&
                                (targetExam.allow_reattempt === 0 || targetExam.allow_reattempt === false)
                              ) {
                                return (
                                  <span className="text-[11px] font-semibold text-slate-500 inline-flex items-center justify-center gap-1 px-2.5 py-2 whitespace-nowrap">
                                    <Lock className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                                    <span>Locked</span>
                                  </span>
                                );
                              }

                              return null;
                            })()}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {withheldNotice && (
        <div className="fixed inset-0 z-50 bg-blue-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-blue-200 shadow-2xl p-6 text-center space-y-4">
            <div className="w-14 h-14 rounded-full bg-blue-50 text-blue-700 flex items-center justify-center mx-auto border border-blue-200">
              <Lock className="w-7 h-7" />
            </div>

            <div>
              <h3 className="font-bold text-lg text-slate-900">Score Pending Administrative Release</h3>
              <p className="text-xs text-slate-500 mt-1">
                Examination: <strong className="text-blue-900">{withheldNotice.exam_name}</strong>
              </p>
            </div>

            <div className="p-4 bg-blue-50/60 rounded-xl border border-blue-200 text-left text-xs text-slate-700 space-y-2">
              <div className="flex items-center justify-between border-b border-blue-200/70 pb-2">
                <span className="text-slate-600">Submission Status:</span>
                <span className="font-bold text-emerald-700 flex items-center space-x-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Securely Recorded</span>
                </span>
              </div>
              <div className="flex items-center justify-between border-b border-blue-200/70 pb-2">
                <span className="text-slate-600">Total Questions:</span>
                <span className="font-bold text-slate-900">{withheldNotice.total_questions} Questions</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-600">Result Publication:</span>
                <span className="font-bold text-blue-700">Under Admin Evaluation</span>
              </div>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              The Examination Controller has withheld scorecards for this test session. Your marks, percentage, and question solutions will become visible here as soon as the center publishes the official results.
            </p>

            <button
              onClick={() => setWithheldNotice(null)}
              className="w-full min-h-[44px] py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
