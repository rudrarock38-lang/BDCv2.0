import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import {
  Users,
  HelpCircle,
  BookOpen,
  CheckCircle2,
  Clock,
  PlusCircle,
  Upload,
  ArrowRight,
  RotateCcw,
  AlertCircle,
  Eye,
  Lock,
  Award,
  Database,
  Cloud,
  FolderKanban
} from 'lucide-react';
import { firebaseConfig } from '../../lib/firebase';

interface AdminDashboardProps {
  onNavigate: (section: string) => void;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({ onNavigate }) => {
  const [stats, setStats] = useState<{
    totalStudents: number;
    totalQuestions: number;
    totalExams: number;
    activeExams: number;
    completedAttempts: number;
    totalPublishedResults?: number;
    totalWithheldResults?: number;
    recentExams: any[];
    recentResults: any[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [togglingResultId, setTogglingResultId] = useState<string | null>(null);

  useEffect(() => {
    loadStats();
    const onCloudHydrated = () => {
      void loadStats();
    };
    window.addEventListener('pariksha:cloud-hydrated', onCloudHydrated);
    return () => {
      window.removeEventListener('pariksha:cloud-hydrated', onCloudHydrated);
    };
  }, []);

  const loadStats = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getAdminStats();
      setStats(data);
    } catch (err: any) {
      setError(err.message || 'Failed to load administrator statistics');
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="p-10 text-center text-slate-500">
        <div className="inline-block animate-spin rounded-full h-8 w-8 border-2 border-blue-600 border-t-transparent mb-2"></div>
        <p className="text-xs font-semibold uppercase tracking-wider text-slate-600">Loading dashboard metrics...</p>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Executive Header & Action Strip */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="text-[11px] font-mono font-bold uppercase tracking-wider text-blue-700">
            Examination Controller Overview
          </div>
          <h1 className="text-2xl sm:text-[28px] font-display font-extrabold text-slate-900 tracking-tight mt-0.5">
            Center Operations Dashboard
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Live candidate participation, question vault health, and examination control.
          </p>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full md:w-auto">
          <button
            type="button"
            onClick={() => onNavigate('exams')}
            className="min-h-[44px] px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl flex items-center justify-center space-x-1.5 transition cursor-pointer shadow-xs whitespace-nowrap shrink-0"
          >
            <PlusCircle className="w-4 h-4 shrink-0" />
            <span>Create Exam</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('vault')}
            className="min-h-[44px] px-3.5 py-2 bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-bold rounded-xl flex items-center justify-center space-x-1.5 transition cursor-pointer shadow-xs whitespace-nowrap shrink-0"
          >
            <FolderKanban className="w-4 h-4 text-blue-400 shrink-0" />
            <span>PYQ Vault</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('bulk-upload')}
            className="min-h-[44px] px-3.5 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold rounded-xl flex items-center justify-center space-x-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <Upload className="w-4 h-4 text-slate-500 shrink-0" />
            <span>Bulk Upload</span>
          </button>
          <button
            type="button"
            onClick={loadStats}
            className="min-h-[44px] min-w-[44px] px-3.5 py-2 rounded-xl bg-white border border-slate-300 text-slate-600 hover:bg-slate-50 flex items-center justify-center space-x-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
            title="Refresh"
          >
            <RotateCcw className="w-4 h-4 shrink-0" />
            <span className="text-xs font-bold sm:hidden">Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center space-x-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Clean Symmetric Tabular KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 sm:gap-4 items-stretch">
        <button
          type="button"
          onClick={() => onNavigate('students')}
          className="text-left bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 hover:border-blue-300 hover:shadow-xs transition cursor-pointer group flex flex-col justify-between"
        >
          <div className="flex items-center justify-between gap-2 mb-3">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Students</span>
            <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center group-hover:bg-blue-600 group-hover:text-white transition-colors shrink-0">
              <Users className="w-4 h-4" />
            </div>
          </div>
          <div>
            <div className="text-2xl sm:text-3xl font-display font-extrabold text-slate-900 tabular-nums">
              {stats?.totalStudents || 0}
            </div>
            <span className="text-[11px] text-slate-500 mt-1 block">Registered Candidates</span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('questions')}
          className="text-left bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 hover:border-blue-300 hover:shadow-xs transition cursor-pointer group flex flex-col justify-between"
        >
          <div className="flex items-center justify-between gap-2 mb-3">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Question Bank</span>
            <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center group-hover:bg-indigo-600 group-hover:text-white transition-colors shrink-0">
              <HelpCircle className="w-4 h-4" />
            </div>
          </div>
          <div>
            <div className="text-2xl sm:text-3xl font-display font-extrabold text-slate-900 tabular-nums">
              {stats?.totalQuestions || 0}
            </div>
            <span className="text-[11px] text-slate-500 mt-1 block">Bilingual Questions</span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('exams')}
          className="text-left bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 hover:border-blue-300 hover:shadow-xs transition cursor-pointer group flex flex-col justify-between"
        >
          <div className="flex items-center justify-between gap-2 mb-3">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total Exams</span>
            <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center group-hover:bg-[#0F172A] group-hover:text-white transition-colors shrink-0">
              <BookOpen className="w-4 h-4" />
            </div>
          </div>
          <div>
            <div className="text-2xl sm:text-3xl font-display font-extrabold text-slate-900 tabular-nums">
              {stats?.totalExams || 0}
            </div>
            <span className="text-[11px] text-slate-500 mt-1 block">Mock & PYQ Papers</span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('monitoring')}
          className="text-left bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 hover:border-emerald-300 hover:shadow-xs transition cursor-pointer group flex flex-col justify-between"
        >
          <div className="flex items-center justify-between gap-2 mb-3">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">Live Exams</span>
            <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center group-hover:bg-emerald-600 group-hover:text-white transition-colors shrink-0">
              <Clock className="w-4 h-4" />
            </div>
          </div>
          <div>
            <div className="text-2xl sm:text-3xl font-display font-extrabold text-emerald-700 tabular-nums">
              {stats?.activeExams || 0}
            </div>
            <span className="text-[11px] text-emerald-700/80 mt-1 block">Active for Students</span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('results')}
          className="col-span-2 lg:col-span-1 text-left bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 hover:border-blue-300 hover:shadow-xs transition cursor-pointer group flex flex-col justify-between"
        >
          <div className="flex items-center justify-between gap-2 mb-3">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Submissions</span>
            <div className="w-8 h-8 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center group-hover:bg-amber-600 group-hover:text-white transition-colors shrink-0">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </div>
          <div>
            <div className="text-2xl sm:text-3xl font-display font-extrabold text-slate-900 tabular-nums">
              {stats?.completedAttempts || 0}
            </div>
            <span className="text-[11px] text-slate-500 mt-1 block">Completed Attempts</span>
          </div>
        </button>
      </div>

      {/* Firebase Cloud Strip */}
      <div className="bg-[#0F172A] bg-arch-grid rounded-2xl p-4 sm:p-5 text-white flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border border-slate-800">
        <div className="flex items-start space-x-3.5 min-w-0">
          <div className="p-2.5 bg-amber-500/15 border border-amber-500/30 rounded-xl text-amber-400 shrink-0">
            <Database className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-display font-bold text-white">Google Firebase Firestore Cloud</span>
              <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">
                · Synchronized
              </span>
            </div>
            <p className="text-xs text-slate-300 mt-0.5 break-words">
              Project <code className="text-amber-300 font-mono break-all">{firebaseConfig.projectId}</code> · Real-time candidate, vault, exam & scorecard sync.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('firebase')}
          className="w-full sm:w-auto justify-center min-h-[44px] px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold rounded-xl transition flex items-center space-x-2 shrink-0 cursor-pointer"
        >
          <Cloud className="w-3.5 h-3.5" />
          <span>Manage Cloud Sync</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Two-Column Activity Tables */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-100 flex items-center justify-between gap-2">
            <h2 className="text-sm font-display font-bold text-slate-900 flex items-center space-x-2 min-w-0">
              <BookOpen className="w-4 h-4 text-blue-600 shrink-0" />
              <span className="truncate">Recent Examinations</span>
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('exams')}
              className="text-xs font-bold text-blue-600 hover:text-blue-800 flex items-center space-x-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>View All</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="divide-y divide-slate-100">
            {stats?.recentExams && stats.recentExams.length > 0 ? (
              stats.recentExams.map((exam) => (
                <div key={exam.id} className="p-3.5 sm:p-4 hover:bg-slate-50/80 transition flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <h3 className="font-bold text-xs text-slate-900 truncate">{exam.name}</h3>
                    <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                      <span>{exam.duration_minutes} mins</span>
                      <span className="text-slate-300">·</span>
                      <span>{exam.question_count || exam.total_questions} Qs</span>
                      <span className="text-slate-300">·</span>
                      <span>{exam.attempt_count || 0} Attempts</span>
                    </div>
                  </div>
                  <div className="shrink-0">
                    <span
                      className={`text-[11px] font-bold uppercase tracking-wider ${
                        exam.status === 'live'
                          ? 'text-emerald-700'
                          : exam.status === 'scheduled'
                          ? 'text-blue-700'
                          : 'text-slate-500'
                      }`}
                    >
                      {exam.status}
                    </span>
                  </div>
                </div>
              ))
            ) : (
              <div className="p-6 text-center text-xs text-slate-400">No exams created yet</div>
            )}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-100 flex items-start sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-display font-bold text-slate-900 flex items-center space-x-2">
                <Award className="w-4 h-4 text-blue-600 shrink-0" />
                <span className="truncate">Candidate Submissions & Visibility</span>
              </h2>
              <span className="text-[11px] text-slate-400 block mt-0.5">
                Latest attempts & scorecard release toggles
              </span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('results')}
              className="text-xs font-bold text-blue-600 hover:text-blue-800 flex items-center space-x-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>Manage Scores</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="divide-y divide-slate-100">
            {stats?.recentResults && stats.recentResults.length > 0 ? (
              stats.recentResults.map((r) => {
                const isPublished = r.is_published !== 0;
                const isToggling = togglingResultId === r.id;

                return (
                  <div key={r.id} className="p-3.5 sm:p-4 hover:bg-slate-50/80 transition flex items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <h3 className="font-bold text-xs text-slate-900 truncate">{r.student_name}</h3>
                        <span className="text-[11px] font-mono text-slate-500 font-semibold">
                          · {r.roll_number}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                        <span>{r.exam_name}</span>
                      </div>
                    </div>

                    <div className="flex items-center space-x-2.5 sm:space-x-3 shrink-0 tabular-nums">
                      <div className="text-right">
                        <span className="text-xs font-bold text-slate-900 block">
                          {r.final_score} / {r.total_marks || r.total_questions}
                        </span>
                        <span className="text-[10px] font-semibold text-emerald-700 block">
                          {r.percentage}%
                        </span>
                      </div>

                      <button
                        type="button"
                        disabled={isToggling}
                        onClick={async () => {
                          setTogglingResultId(r.id);
                          try {
                            const res = await api.togglePublishResult(r.id);
                            setStats((prev) => {
                              if (!prev) return prev;
                              return {
                                ...prev,
                                recentResults: prev.recentResults.map((item) =>
                                  item.id === r.id ? { ...item, is_published: res.is_published } : item
                                )
                              };
                            });
                          } catch (e) {
                            console.error(e);
                          } finally {
                            setTogglingResultId(null);
                          }
                        }}
                        className={`min-h-[44px] sm:min-h-[38px] px-3 py-1.5 rounded-lg text-[11px] font-bold border transition flex items-center space-x-1 cursor-pointer whitespace-nowrap shrink-0 ${
                          isPublished
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                            : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                        }`}
                        title={isPublished ? 'Score visible to student. Click to hide.' : 'Score withheld. Click to show.'}
                      >
                        {isToggling ? (
                          <div className="w-2.5 h-2.5 border-2 border-current border-t-transparent rounded-full animate-spin"></div>
                        ) : isPublished ? (
                          <>
                            <Eye className="w-3 h-3 text-emerald-600" />
                            <span>Visible</span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-3 h-3 text-amber-600" />
                            <span>Hidden</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="p-6 text-center text-xs text-slate-400">No completed submissions yet</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
