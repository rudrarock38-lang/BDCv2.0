import { useState, useEffect } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { Navbar } from './components/common/Navbar';
import { AdminLoginModal } from './components/common/AdminLoginModal';
import { StudentDashboard } from './components/student/StudentDashboard';
import { CBTExamScreen } from './components/student/CBTExamScreen';
import { ExamInstructions } from './components/student/ExamInstructions';
import { ExamResultView } from './components/student/ExamResultView';
import { StudentAuthPage } from './components/student/StudentAuthPage';
import { StudentProfileView } from './components/student/StudentProfileView';
import { AdminPanel } from './components/admin/AdminPanel';
import { Exam, ExamResult } from './types';
import { onAuthStateChanged } from 'firebase/auth';
import { firebaseAuth } from './lib/firebase';
import { api } from './api/client';
import {
  getDataStorageMode,
  hydrateLocalDbFromFirestore,
  setDataStorageMode,
} from './lib/firestoreSync';
import { Lock } from 'lucide-react';

function AppContent() {
  const { user, loading, activePanel, setActivePanel, sessionNotice, expiredRoleHint, clearSessionNotice } = useAuth();
  const [activeView, setActiveView] = useState<'dashboard' | 'instructions' | 'exam' | 'result' | 'profile'>('dashboard');
  const [currentExam, setCurrentExam] = useState<Exam | null>(null);
  const [currentAttemptId, setCurrentAttemptId] = useState<string | null>(null);
  const [adminModalOpen, setAdminModalOpen] = useState(false);

  // Reset transient exam view state on logout or session expiry
  useEffect(() => {
    if (!user) {
      setActiveView('dashboard');
      setCurrentExam(null);
      setCurrentAttemptId(null);
      if (expiredRoleHint === 'admin' && sessionNotice) {
        setAdminModalOpen(true);
      }
    }
  }, [user, expiredRoleHint, sessionNotice]);

  // Keep non-admin users on the student portal
  useEffect(() => {
    if (user && user.role !== 'admin' && activePanel !== 'student') {
      setActivePanel('student');
    }
  }, [user, activePanel, setActivePanel]);

  // Auto-hydrate cloud data for admins when permanent storage mode is ON
  useEffect(() => {
    if (!user || user.role !== 'admin') return;
    let active = true;
    const syncModeAndHydrate = async () => {
      try {
        const s = await api.getSettings();
        if (active && s && (s.storage_mode === 'local' || s.storage_mode === 'permanent')) {
          if (getDataStorageMode() !== s.storage_mode) {
            setDataStorageMode(s.storage_mode);
          }
        }
      } catch {
        // keep cached mode
      }
      if (active && getDataStorageMode() === 'permanent') {
        void hydrateLocalDbFromFirestore();
      }
    };
    void syncModeAndHydrate();
    const unsub = onAuthStateChanged(firebaseAuth, (fbUser) => {
      if (active && fbUser && fbUser.emailVerified && getDataStorageMode() === 'permanent') {
        void hydrateLocalDbFromFirestore();
      }
    });
    return () => {
      active = false;
      unsub();
    };
  }, [user?.id, user?.role]);

  if (loading) {
    return (
      <div className="min-h-dvh bg-[#F1F5F9] flex items-center justify-center px-4">
        <div className="text-center space-y-3.5">
          <div className="w-11 h-11 border-[3px] border-blue-600 border-t-transparent rounded-full animate-spin mx-auto"></div>
          <p className="text-xs font-display font-bold text-slate-700 tracking-wider uppercase">
            Loading Examination Portal
          </p>
        </div>
      </div>
    );
  }

  // 1. CBT Active Exam Screen (Exclusive Full-Screen Interface)
  if (activeView === 'exam' && currentExam) {
    return (
      <ErrorBoundary
        scopeTitle="Examination Hall"
        onReset={() => {
          setActiveView('dashboard');
          setCurrentExam(null);
        }}
      >
        <CBTExamScreen
          exam={currentExam}
          onExamSubmitted={(payload: ExamResult | { result?: ExamResult }) => {
            const resolved = (payload as any)?.result || payload;
            const nextAttemptId = resolved?.attempt_id || null;
            if (nextAttemptId) {
              setCurrentAttemptId(nextAttemptId);
              setActiveView('result');
            } else {
              setActiveView('dashboard');
              setCurrentExam(null);
            }
          }}
          onExitExam={() => {
            setActiveView('dashboard');
            setCurrentExam(null);
          }}
        />
      </ErrorBoundary>
    );
  }

  const isUserAdmin = user?.role === 'admin';
  const showAdminPanel = isUserAdmin && activePanel === 'admin';

  return (
    <div
      className={`min-h-dvh flex flex-col font-sans overflow-x-clip ${
        showAdminPanel
          ? 'bg-[#F1F5F9]'
          : 'bg-gradient-to-b from-[#E6EEFF] via-[#EFF4FF] to-[#F5F8FF]'
      }`}
    >
      <Navbar
        activePanel={activePanel}
        isProfileActive={activeView === 'profile'}
        onOpenStudentProfile={() => setActiveView(activeView === 'profile' ? 'dashboard' : 'profile')}
        onLogoClick={() => setActiveView('dashboard')}
      />

      <main className="flex-1 flex flex-col min-h-0">
        {!user ? (
          <ErrorBoundary scopeTitle="Portal Login">
            <StudentAuthPage
              onSuccess={() => {
                setActivePanel('student');
                setActiveView('dashboard');
              }}
            />
          </ErrorBoundary>
        ) : showAdminPanel ? (
          <ErrorBoundary
            scopeTitle="Admin Console"
            onReset={() => {
              setActiveView('dashboard');
            }}
          >
            <AdminPanel />
          </ErrorBoundary>
        ) : (
          <ErrorBoundary
            key={`${activeView}-${currentAttemptId || currentExam?.id || 'home'}`}
            scopeTitle="Student Portal"
            onReset={() => {
              setActiveView('dashboard');
              setCurrentExam(null);
              setCurrentAttemptId(null);
            }}
          >
            <div className="flex-1 flex flex-col min-h-0">
              {activeView === 'dashboard' && (
                <StudentDashboard
                  onStartExam={(exam) => {
                    setCurrentExam(exam);
                    setActiveView('instructions');
                  }}
                  onViewResult={(attemptId) => {
                    setCurrentAttemptId(attemptId);
                    setActiveView('result');
                  }}
                />
              )}

              {activeView === 'profile' && (
                <StudentProfileView
                  onBackToDashboard={() => setActiveView('dashboard')}
                />
              )}

              {activeView === 'instructions' && currentExam && (
                <ExamInstructions
                  exam={currentExam}
                  onBack={() => {
                    setActiveView('dashboard');
                    setCurrentExam(null);
                  }}
                  onProceed={() => {
                    setActiveView('exam');
                  }}
                />
              )}

              {activeView === 'result' && currentAttemptId && (
                <ExamResultView
                  attemptId={currentAttemptId}
                  onBackToDashboard={() => {
                    setActiveView('dashboard');
                    setCurrentExam(null);
                    setCurrentAttemptId(null);
                  }}
                  onReattemptExam={(exam) => {
                    setCurrentExam(exam);
                    setActiveView('instructions');
                  }}
                />
              )}

              {activeView === 'result' && !currentAttemptId && (
                <div className="max-w-md mx-auto px-4 py-16 text-center space-y-4">
                  <h3 className="text-lg font-bold text-slate-900">Result Reference Missing</h3>
                  <p className="text-xs text-slate-500">
                    Unable to locate the submitted attempt scorecard directly. You can view your result from the dashboard.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveView('dashboard');
                      setCurrentExam(null);
                    }}
                    className="min-h-[44px] px-5 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 transition cursor-pointer whitespace-nowrap"
                  >
                    Return to Dashboard
                  </button>
                </div>
              )}
            </div>
          </ErrorBoundary>
        )}
      </main>

      <footer className="mt-auto py-3.5 sm:py-4 bg-white/95 backdrop-blur-xs border-t border-blue-200/80 text-slate-500">
        <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-center sm:text-left">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-x-2 gap-y-0.5">
            <span className="font-semibold text-blue-950">© 2026 Begusarai Digital Center (BDC)</span>
            <span className="hidden md:inline text-blue-300" aria-hidden="true">·</span>
            <span className="hidden md:inline text-blue-700/80 font-medium">Online Assessment Portal</span>
          </div>

          <div className="flex items-center justify-center gap-3 shrink-0">
            <span className="text-[11px] text-slate-500 font-medium whitespace-nowrap">
              Exam Hall Mode · Anti-Tamper Active
            </span>
            {!user && (
              <button
                type="button"
                onClick={() => setAdminModalOpen(true)}
                className="min-h-[36px] text-slate-500 hover:text-slate-900 transition flex items-center space-x-1 cursor-pointer px-2.5 py-1 rounded-lg hover:bg-slate-100 text-[11px] font-semibold whitespace-nowrap shrink-0"
                aria-label="Admin Access"
                title="Examiner & Admin Sign In"
              >
                <Lock className="w-3 h-3 shrink-0" />
                <span>Staff</span>
              </button>
            )}
          </div>
        </div>
      </footer>

      <AdminLoginModal
        isOpen={adminModalOpen}
        onClose={() => {
          setAdminModalOpen(false);
          clearSessionNotice();
        }}
        onSuccess={() => {
          setActivePanel('admin');
          setActiveView('dashboard');
          setAdminModalOpen(false);
          clearSessionNotice();
        }}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <AppContent />
      </AuthProvider>
    </ErrorBoundary>
  );
}
