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
    } else if (user.role !== 'admin' && activePanel !== 'student') {
      setActivePanel('student');
    }
  }, [user?.id, user?.role, activePanel, expiredRoleHint, sessionNotice]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="w-12 h-12 border-4 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto"></div>
          <p className="text-xs font-bold text-slate-600 tracking-wider uppercase">Loading Examination Portal...</p>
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
    <div className="min-h-screen bg-slate-100 flex flex-col font-sans overflow-x-clip">
      <Navbar
        activePanel={activePanel}
        isProfileActive={activeView === 'profile'}
        onOpenStudentProfile={() => setActiveView(activeView === 'profile' ? 'dashboard' : 'profile')}
        onLogoClick={() => setActiveView('dashboard')}
      />

      <div className="flex-1">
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
            <div>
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
                    className="px-5 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 transition cursor-pointer"
                  >
                    Return to Dashboard
                  </button>
                </div>
              )}
            </div>
          </ErrorBoundary>
        )}
      </div>

      <footer className="mt-auto py-5 bg-white border-t border-slate-200 text-slate-400">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-2.5 sm:gap-3 text-xs text-center sm:text-left">
          <div className="flex items-center space-x-2">
            <span>© 2026 Begusarai Digital Center (BDC). All rights reserved.</span>
            <span className="hidden md:inline text-slate-300">|</span>
            <span className="hidden md:inline text-slate-400 font-mono text-[11px]">CBT Examination Portal v3.0</span>
          </div>

          <div className="flex items-center space-x-4">
            <span className="text-[11px] text-slate-400">
              Exam Hall Mode: Anti-Tamper Enabled
            </span>
            {!user && (
              <button
                type="button"
                onClick={() => setAdminModalOpen(true)}
                className="text-slate-400 hover:text-purple-700 transition flex items-center cursor-pointer p-1 rounded-md hover:bg-slate-100"
                aria-label="Admin Access"
              >
                <Lock className="w-3 h-3 text-slate-400" />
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
