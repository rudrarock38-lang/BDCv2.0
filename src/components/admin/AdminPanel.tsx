import React, { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../api/client';
import {
  getDataStorageMode,
  getStudentAutoRestore,
  isFirestoreAuthReady,
  setDataStorageMode,
  setStudentAutoRestore,
  STORAGE_MODE_EVENT,
  STUDENT_AUTO_RESTORE_EVENT,
  syncStudentAutoRestoreSettingToCloud,
  type DataStorageMode,
} from '../../lib/firestoreSync';
import { runFullVerifiedHybridSync } from '../../lib/hybridCloudSync';
import { hasGoogleDriveToken, subscribeGoogleAuth } from '../../lib/googleAuth';
import { firebaseAuth } from '../../lib/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { AdminDashboard } from './AdminDashboard';
import { StudentManagement } from './StudentManagement';
import { QuestionBank } from './QuestionBank';
import { BulkQuestionUpload } from './BulkQuestionUpload';
import { SubjectsTopics } from './SubjectsTopics';
import { ExamManagement } from './ExamManagement';
import { ExamMonitoring } from './ExamMonitoring';
import { AdminResults } from './AdminResults';
import { AdminSettings } from './AdminSettings';
import { GmailManager } from './GmailManager';
import { CandidateVerification } from './CandidateVerification';
import { FirebaseManager } from './FirebaseManager';
import { QuestionVault } from './QuestionVault';
import { PyqExamExplorer } from './PyqExamExplorer';
import { PdfVisualIntelligence } from './PdfVisualIntelligence';
import { FreeHybridPdfExtractor } from './FreeHybridPdfExtractor';
import { AdminAccessManager } from './AdminAccessManager';
import { ErrorBoundary } from '../common/ErrorBoundary';
import {
  LayoutDashboard,
  Users,
  HelpCircle,
  Upload,
  BookOpen,
  Calendar,
  Activity,
  Award,
  Settings,
  Shield,
  ChevronRight,
  LogOut,
  Menu,
  X,
  Mail,
  UserCheck,
  Database,
  Ticket,
  FolderKanban,
  Layers,
  ScanSearch,
  Cpu,
  Cloud,
  HardDrive,
  Loader2,
  ShieldCheck
} from 'lucide-react';

interface NavGroup {
  group: string;
  items: { id: string; label: string; icon: React.ComponentType<{ className?: string }> }[];
}

export const AdminPanel: React.FC = () => {
  const { user, logout } = useAuth();
  const [activeSection, setActiveSection] = useState<string>('dashboard');
  const [selectedUploadExamId, setSelectedUploadExamId] = useState<string | null>(null);
  const [selectedUploadFolderId, setSelectedUploadFolderId] = useState<string | null>(null);
  const [selectedUploadFileId, setSelectedUploadFileId] = useState<string | null>(null);
  const [uploadReturnSection, setUploadReturnSection] = useState<'pyq-hub' | 'vault'>('pyq-hub');
  const [visualStudioDocId, setVisualStudioDocId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [storageMode, setStorageModeState] = useState<DataStorageMode>(() => getDataStorageMode());
  const [togglingMode, setTogglingMode] = useState(false);
  const [modeNotice, setModeNotice] = useState<string | null>(null);
  const [driveConnected, setDriveConnected] = useState<boolean>(() => hasGoogleDriveToken());
  const [cloudAuthReady, setCloudAuthReady] = useState<boolean>(() => isFirestoreAuthReady());
  const [studentAutoRestore, setStudentAutoRestoreState] = useState<boolean>(() => getStudentAutoRestore());
  const [togglingAutoRestore, setTogglingAutoRestore] = useState(false);

  useEffect(() => {
    const onModeChanged = (e: Event) => {
      const next = (e as CustomEvent<{ mode?: DataStorageMode }>).detail?.mode;
      const resolved = next === 'local' || next === 'permanent' ? next : getDataStorageMode();
      setStorageModeState((prev) => (prev === resolved ? prev : resolved));
    };
    const onAutoRestoreChanged = (e: Event) => {
      const next = (e as CustomEvent<{ enabled?: boolean }>).detail?.enabled;
      const resolved = typeof next === 'boolean' ? next : getStudentAutoRestore();
      setStudentAutoRestoreState((prev) => (prev === resolved ? prev : resolved));
    };
    window.addEventListener(STORAGE_MODE_EVENT, onModeChanged);
    window.addEventListener(STUDENT_AUTO_RESTORE_EVENT, onAutoRestoreChanged);
    const unsubDrive = subscribeGoogleAuth((connected) => {
      setDriveConnected((prev) => (prev === connected ? prev : connected));
    });
    const unsubFb = onAuthStateChanged(firebaseAuth, () => {
      const ready = isFirestoreAuthReady();
      setCloudAuthReady((prev) => (prev === ready ? prev : ready));
    });
    api.getSettings()
      .then((s) => {
        if (s && s.student_auto_restore !== undefined) {
          const active = String(s.student_auto_restore) !== 'false' && String(s.student_auto_restore) !== 'inactive';
          setStudentAutoRestore(active);
          setStudentAutoRestoreState((prev) => (prev === active ? prev : active));
        }
      })
      .catch(() => {});
    return () => {
      window.removeEventListener(STORAGE_MODE_EVENT, onModeChanged);
      window.removeEventListener(STUDENT_AUTO_RESTORE_EVENT, onAutoRestoreChanged);
      unsubDrive();
      unsubFb();
    };
  }, []);

  const handleToggleStudentAutoRestore = async () => {
    if (togglingAutoRestore) return;
    const next = !studentAutoRestore;
    setTogglingAutoRestore(true);
    setStudentAutoRestore(next);
    setStudentAutoRestoreState(next);
    try {
      await api.updateSettings({ student_auto_restore: next ? 'true' : 'false' });
      const cloudSynced = await syncStudentAutoRestoreSettingToCloud(next);
      setModeNotice(
        next
          ? `Student Auto-Restore ACTIVE${cloudSynced ? ' (Cloud synced)' : ''}.`
          : `Student Auto-Restore INACTIVE${cloudSynced ? ' (SQLite only)' : ''}.`
      );
    } catch {
      setModeNotice(next ? 'Student Auto-Restore ACTIVE.' : 'Student Auto-Restore INACTIVE.');
    } finally {
      setTogglingAutoRestore(false);
    }
  };

  const handleToggleStorageMode = async () => {
    if (togglingMode) return;
    const nextMode: DataStorageMode = storageMode === 'permanent' ? 'local' : 'permanent';
    setTogglingMode(true);
    setModeNotice(null);
    setDataStorageMode(nextMode);
    setStorageModeState(nextMode);
    try {
      await api.updateSettings({ storage_mode: nextMode });
      if (nextMode === 'permanent') {
        const res = await runFullVerifiedHybridSync({ force: true });
        if (res.synced) {
          const imgTxt =
            res.imagesUploadedToDrive > 0
              ? ` + ${res.imagesUploadedToDrive} img→Drive`
              : res.imagesPendingDrive > 0 && !res.driveConnected
              ? ` (${res.imagesPendingDrive} img wait Drive)`
              : '';
          setModeNotice(`Synced ${res.firestoreDocs} docs${imgTxt}`);
        } else {
          setModeNotice(res.error || 'ON · Sign in Google in Firebase Sync.');
        }
      } else {
        setModeNotice('Local Only ON · Cloud & Drive paused.');
      }
    } catch {
      setModeNotice(nextMode === 'permanent' ? 'Permanent Cloud ON.' : 'Local Only ON.');
    } finally {
      setTogglingMode(false);
    }
  };

  const navGroups: NavGroup[] = [
    {
      group: 'Overview & Candidates',
      items: [
        { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
        { id: 'students', label: 'Students', icon: Users },
        { id: 'admit-cards', label: 'Admit Card Control', icon: Ticket },
        { id: 'verification', label: 'Gate Verification', icon: UserCheck },
      ],
    },
    {
      group: 'Papers & Question Vault',
      items: [
        { id: 'pyq-hub', label: 'PYQ Exam Explorer', icon: Layers },
        { id: 'vault', label: 'PYQ & Question Vault', icon: FolderKanban },
        { id: 'pdf-visual-intelligence', label: 'AI PDF Visual Extractor', icon: ScanSearch },
        { id: 'pdf-hybrid-free-extractor', label: 'Free Hybrid PDF Extractor', icon: Cpu },
        { id: 'bulk-upload', label: 'AI Bulk Upload', icon: Upload },
        { id: 'questions', label: 'Question Bank', icon: HelpCircle },
        { id: 'subjects', label: 'Subjects & Topics', icon: BookOpen },
      ],
    },
    {
      group: 'Examinations & Results',
      items: [
        { id: 'exams', label: 'Exams', icon: Calendar },
        { id: 'monitoring', label: 'Live Monitoring', icon: Activity },
        { id: 'results', label: 'Scores & Result Control', icon: Award },
      ],
    },
    {
      group: 'System & Cloud',
      items: [
        { id: 'firebase', label: 'Firebase Cloud Sync', icon: Database },
        { id: 'gmail', label: 'Gmail & Drive Sync', icon: Mail },
        { id: 'admin-access', label: 'Admin Access Control', icon: ShieldCheck },
        { id: 'settings', label: 'Settings', icon: Settings },
      ],
    },
  ];

  const allNavItems = navGroups.flatMap((g) => g.items);
  const currentNavItem = allNavItems.find((item) => item.id === activeSection) || allNavItems[0];
  const CurrentIcon = currentNavItem.icon;

  return (
    <div className="flex-1 flex flex-col lg:flex-row bg-[#F5F7FB] relative">
      {/* Compact Mobile Header (stays within 15% aggregate sticky budget) */}
      <div className="lg:hidden sticky top-14 sm:top-16 z-30 h-11 bg-[#0B1120] text-white px-3 flex items-center justify-between gap-2 border-b border-slate-800">
        <div className="flex items-center space-x-2 min-w-0">
          <button
            type="button"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            className="min-h-[44px] min-w-[44px] -ml-1 flex items-center justify-center rounded-lg text-slate-200 hover:bg-slate-800 active:bg-slate-700 cursor-pointer shrink-0"
            aria-label="Toggle Navigation Menu"
          >
            {sidebarOpen ? <X className="w-4 h-4 text-blue-400" /> : <Menu className="w-4 h-4 text-blue-400" />}
          </button>
          <div className="flex items-center space-x-2 min-w-0">
            <CurrentIcon className="w-4 h-4 text-blue-400 shrink-0" />
            <span className="font-display font-bold text-sm text-white truncate">{currentNavItem.label}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setSidebarOpen(true)}
          className="min-h-[36px] text-[11px] font-mono font-bold text-blue-400 hover:text-blue-300 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 shrink-0 whitespace-nowrap cursor-pointer"
        >
          Sections
        </button>
      </div>

      {sidebarOpen && (
        <div
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs z-[35] lg:hidden transition-opacity"
        />
      )}

      {/* Refined Obsidian Sidebar */}
      <aside
        className={`fixed lg:sticky top-14 sm:top-16 lg:top-16 left-0 z-40 lg:z-20 w-[84vw] max-w-xs sm:w-80 lg:w-64 lg:shrink-0 lg:self-start h-[calc(100dvh-56px)] sm:h-[calc(100dvh-64px)] lg:h-[calc(100vh-64px)] overflow-hidden bg-[#0B1120] text-slate-300 flex flex-col justify-between border-r border-slate-800/90 transition-transform duration-200 lg:translate-x-0 shadow-2xl lg:shadow-none ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex-1 min-h-0 p-3.5 overflow-y-auto overscroll-contain scrollbar-thin space-y-5">
          {/* Controller Identity Card */}
          <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 flex items-center justify-between">
            <div className="flex items-center space-x-2.5 truncate">
              <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center font-bold shrink-0">
                <Shield className="w-4 h-4" />
              </div>
              <div className="truncate">
                <div className="text-xs font-bold text-white truncate">{user?.name || 'Administrator'}</div>
                <span className="text-[10px] text-blue-400 uppercase tracking-wider font-semibold block">
                  Head Examiner
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              className="lg:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              aria-label="Close Menu"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <nav className="space-y-4">
            {navGroups.map((group) => (
              <div key={group.group} className="space-y-1">
                <div className="px-3 text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">
                  {group.group}
                </div>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const isActive = activeSection === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setActiveSection(item.id);
                          setSidebarOpen(false);
                        }}
                        className={`w-full min-h-[44px] lg:min-h-[40px] flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                          isActive
                            ? 'bg-blue-600 text-white shadow-xs'
                            : 'text-slate-400 hover:text-white hover:bg-slate-800/70'
                        }`}
                      >
                        <div className="flex items-center space-x-2.5 truncate">
                          <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-slate-400'}`} />
                          <span className="truncate">{item.label}</span>
                        </div>
                        {isActive && <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-80" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </div>

        <div className="shrink-0 p-3.5 pb-safe border-t border-slate-800/90 space-y-2.5 bg-slate-950/40">
          {/* Central ON/OFF Switch: Permanent Cloud vs Local Only */}
          <div className="p-2.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                {storageMode === 'permanent' ? (
                  <Cloud className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                ) : (
                  <HardDrive className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                )}
                <span className="text-[11px] font-bold text-white truncate">
                  {storageMode === 'permanent' ? 'Permanent Cloud' : 'Local Only'}
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={storageMode === 'permanent'}
                aria-label="Toggle Permanent Cloud or Local Only storage mode"
                disabled={togglingMode}
                onClick={handleToggleStorageMode}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-60 ${
                  storageMode === 'permanent' ? 'bg-emerald-500' : 'bg-slate-700'
                }`}
              >
                {togglingMode ? (
                  <Loader2 className="w-3 h-3 animate-spin text-white mx-auto" />
                ) : (
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                      storageMode === 'permanent' ? 'translate-x-4.5' : 'translate-x-1'
                    }`}
                  />
                )}
              </button>
            </div>
            <div className="flex items-center justify-between gap-2 text-[10px] pt-0.5">
              <span className={driveConnected ? 'text-emerald-400 font-semibold' : 'text-amber-400'}>
                Drive (Img): {driveConnected ? 'Ready' : 'Off'}
              </span>
              <span className={cloudAuthReady ? 'text-emerald-400 font-semibold' : 'text-amber-400'}>
                Cloud (Text): {cloudAuthReady ? 'Ready' : 'Off'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 pt-1 mt-1 border-t border-slate-800/80">
              <span className="text-[10px] font-semibold text-slate-300 truncate">
                Student Auto-Restore
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={studentAutoRestore}
                aria-label="Toggle Student Auto-Restore from Firebase"
                disabled={togglingAutoRestore || storageMode !== 'permanent'}
                onClick={handleToggleStudentAutoRestore}
                className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider transition cursor-pointer disabled:opacity-40 ${
                  studentAutoRestore && storageMode === 'permanent'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'bg-slate-800 text-slate-400 border border-slate-700'
                }`}
              >
                {togglingAutoRestore
                  ? '...'
                  : studentAutoRestore && storageMode === 'permanent'
                  ? 'Active'
                  : 'Inactive'}
              </button>
            </div>
            <div className="text-[10px] leading-snug text-slate-400">
              {modeNotice ||
                (storageMode === 'permanent'
                  ? 'ON: Images → Drive, Text → Firebase.'
                  : 'OFF: Temp local SQLite only.')}
            </div>
          </div>

          <div className="px-2 py-0.5 text-[11px] text-slate-500 font-medium truncate">
            Session: <span className="font-mono text-slate-400">{user?.email}</span>
          </div>

          <button
            type="button"
            onClick={logout}
            className="w-full min-h-[44px] py-2 px-3 rounded-lg hover:bg-rose-950/50 text-slate-400 hover:text-rose-300 text-xs font-semibold flex items-center justify-center space-x-2 transition cursor-pointer border border-slate-800 hover:border-rose-900/50"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      <main className="flex-1 min-w-0 overflow-x-clip">
        <ErrorBoundary
          key={activeSection}
          scopeTitle={currentNavItem.label}
          onReset={() => setActiveSection('dashboard')}
        >
          {activeSection === 'dashboard' && <AdminDashboard onNavigate={(sec) => setActiveSection(sec)} />}
          {activeSection === 'students' && <StudentManagement />}
          {activeSection === 'admit-cards' && <StudentManagement initialAdmitCardFocus={true} />}
          {activeSection === 'questions' && (
            <QuestionBank onNavigateToAIUpload={() => setActiveSection('bulk-upload')} />
          )}
          {activeSection === 'bulk-upload' && (
            <BulkQuestionUpload
              initialExamId={selectedUploadExamId || undefined}
              initialFolderId={selectedUploadFolderId || undefined}
              initialFileId={selectedUploadFileId || undefined}
              onOpenVault={() => {
                setSelectedUploadFolderId(null);
                setSelectedUploadFileId(null);
                setActiveSection(uploadReturnSection);
              }}
              onUploadComplete={() => {
                setSelectedUploadExamId(null);
                setSelectedUploadFolderId(null);
                setSelectedUploadFileId(null);
              }}
            />
          )}
          {activeSection === 'pyq-hub' && (
            <PyqExamExplorer
              onNavigateToUpload={(folderId, fileId) => {
                setSelectedUploadExamId(null);
                setSelectedUploadFolderId(folderId || null);
                setSelectedUploadFileId(fileId || null);
                setUploadReturnSection('pyq-hub');
                setActiveSection('bulk-upload');
              }}
            />
          )}
          {activeSection === 'vault' && (
            <QuestionVault
              onNavigateToUpload={(folderId, fileId) => {
                setSelectedUploadExamId(null);
                setSelectedUploadFolderId(folderId || null);
                setSelectedUploadFileId(fileId || null);
                setUploadReturnSection('vault');
                setActiveSection('bulk-upload');
              }}
            />
          )}
          {activeSection === 'pdf-visual-intelligence' && (
            <PdfVisualIntelligence initialDocId={visualStudioDocId} />
          )}
          {activeSection === 'pdf-hybrid-free-extractor' && (
            <FreeHybridPdfExtractor
              onOpenInStudio={(docId) => {
                setVisualStudioDocId(docId);
                setActiveSection('pdf-visual-intelligence');
              }}
            />
          )}
          {activeSection === 'subjects' && <SubjectsTopics />}
          {activeSection === 'exams' && (
            <ExamManagement
              onMonitorExam={() => setActiveSection('monitoring')}
              onBulkUploadExam={(examId) => {
                setSelectedUploadExamId(examId);
                setActiveSection('bulk-upload');
              }}
            />
          )}
          {activeSection === 'verification' && <CandidateVerification />}
          {activeSection === 'monitoring' && <ExamMonitoring />}
          {activeSection === 'results' && <AdminResults />}
          {activeSection === 'firebase' && <FirebaseManager />}
          {activeSection === 'gmail' && <GmailManager />}
          {activeSection === 'admin-access' && <AdminAccessManager />}
          {activeSection === 'settings' && <AdminSettings />}
        </ErrorBoundary>
      </main>
    </div>
  );
};
