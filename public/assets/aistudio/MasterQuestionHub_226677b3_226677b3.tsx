import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import { Exam } from '../../types';
import { SafeImage } from '../common/SafeImage';
import {
  Sparkles,
  Wand2,
  Layers,
  BookOpen,
  HelpCircle,
  Clock,
  CheckCircle2,
  AlertCircle,
  Search,
  Filter,
  Play,
  RotateCcw,
  Check,
  Globe,
  Sliders,
  FolderTree,
  ChevronRight,
  ChevronDown,
  Plus,
  Minus,
  Upload,
  ArrowRight,
  FileText,
  Hash,
  Database,
  ExternalLink,
  ShieldCheck,
  Zap,
  Info,
  Folder,
  FolderOpen,
  Download,
  FileSpreadsheet,
  CheckSquare,
  Square,
  Copy
} from 'lucide-react';
import { uploadFileToDrive } from '../../lib/googleDrive';

interface MasterQuestionHubProps {
  onExamCreated?: (exam: Exam) => void;
  onNavigateToExam?: (examId: string) => void;
}

export const MasterQuestionHub: React.FC<MasterQuestionHubProps> = ({
  onExamCreated,
  onNavigateToExam
}) => {
  const [activeTab, setActiveTab] = useState<'prompt' | 'mixer' | 'vault' | 'ingest'>('prompt');

  // Master Hub Data State
  const [loadingHub, setLoadingHub] = useState<boolean>(true);
  const [hubData, setHubData] = useState<{
    total_questions: number;
    categories: Array<{
      id: string;
      name: string;
      count: number;
      subjects: Array<{
        name: string;
        count: number;
        topics?: Array<{ name: string; count: number }>;
      }>;
    }>;
    subject_breakdown: Array<{ name: string; count: number }>;
    year_breakdown: Array<{ year: number; count: number }>;
    recent_questions: any[];
  } | null>(null);

  // Database Tree Folders State
  const [treeExpanded, setTreeExpanded] = useState<Record<string, boolean>>({
    railway: true,
    ssc: true,
    bssc: true,
    banking: true,
    general: true
  });
  const [selectedTreeFolders, setSelectedTreeFolders] = useState<Record<string, boolean>>({});

  // TAB 1: Prompt-to-Exam State
  const [promptText, setPromptText] = useState<string>(
    'Combine Railway Mathematics and SSC General Studies into a 30 questions exam, 40 minutes duration'
  );
  const [promptDuration, setPromptDuration] = useState<number>(40);
  const [promptMarks, setPromptMarks] = useState<number>(2.0);
  const [promptNegMarks, setPromptNegMarks] = useState<number>(0.5);
  const [isComposingPrompt, setIsComposingPrompt] = useState<boolean>(false);
  const [promptProgressStep, setPromptProgressStep] = useState<string>('');
  const [promptResult, setPromptResult] = useState<any | null>(null);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [expandedPreviewQuestion, setExpandedPreviewQuestion] = useState<string | null>(null);

  // TAB 2: Manual Bucket Mixer State
  const [mixerExamName, setMixerExamName] = useState<string>('Railway Math + SSC GS Mixed CBT Mock Test');
  const [mixerDuration, setMixerDuration] = useState<number>(45);
  const [mixerMarks, setMixerMarks] = useState<number>(2.0);
  const [mixerNegMarks, setMixerNegMarks] = useState<number>(0.5);
  const [selectedBucketCounts, setSelectedBucketCounts] = useState<Record<string, number>>({
    'Railway RRB NTPC:::Quantitative Aptitude': 15,
    'SSC CGL:::General Studies': 15
  });
  const [isComposingMixer, setIsComposingMixer] = useState<boolean>(false);
  const [mixerResult, setMixerResult] = useState<any | null>(null);
  const [mixerError, setMixerError] = useState<string | null>(null);

  // TAB 3: Question Vault Explorer State
  const [vaultCategory, setVaultCategory] = useState<string>('all');
  const [vaultSubject, setVaultSubject] = useState<string>('all');
  const [vaultYear, setVaultYear] = useState<string>('all');
  const [vaultLanguage, setVaultLanguage] = useState<'both' | 'en' | 'hi'>('both');
  const [vaultSearch, setVaultSearch] = useState<string>('');
  const [vaultQuestions, setVaultQuestions] = useState<any[]>([]);
  const [loadingVault, setLoadingVault] = useState<boolean>(false);
  const [reorganizingMsg, setReorganizingMsg] = useState<string | null>(null);
  const [vaultViewStyle, setVaultViewStyle] = useState<'tree' | 'cards'>('tree');

  // TAB 4: Ingestion State (Any Format)
  const [ingestMode, setIngestMode] = useState<'text' | 'file' | 'prompt'>('text');
  const [ingestExam, setIngestExam] = useState<string>('SSC CGL');
  const [ingestYear, setIngestYear] = useState<string>('2023');
  const [ingestPdfBase64, setIngestPdfBase64] = useState<string>('');
  const [ingestFileName, setIngestFileName] = useState<string>('');
  const [ingestText, setIngestText] = useState<string>('');
  const [ingestPromptTopic, setIngestPromptTopic] = useState<string>('Indian Constitution and Modern History');
  const [ingestPromptCount, setIngestPromptCount] = useState<number>(20);
  const [isIngesting, setIsIngesting] = useState<boolean>(false);
  const [ingestProgress, setIngestProgress] = useState<string>('');
  const [ingestSuccessMsg, setIngestSuccessMsg] = useState<string | null>(null);
  const [ingestError, setIngestError] = useState<string | null>(null);

  useEffect(() => {
    loadHubData();
    loadVaultQuestions();
  }, []);

  const loadHubData = async () => {
    setLoadingHub(true);
    try {
      const data = await api.getMasterQuestionHub();
      setHubData(data);
    } catch (e: any) {
      console.warn('Failed to load Master Hub data:', e);
    } finally {
      setLoadingHub(false);
    }
  };

  const loadVaultQuestions = async () => {
    setLoadingVault(true);
    try {
      const res = await api.getPyqQuestions({
        exam: vaultCategory === 'all' ? undefined : vaultCategory,
        year: vaultYear === 'all' ? undefined : vaultYear,
        subject_id: vaultSubject === 'all' ? undefined : vaultSubject,
        search: vaultSearch,
        limit: 100
      });
      setVaultQuestions(res.questions || []);
    } catch (e: any) {
      console.warn('Failed to load Vault questions:', e);
    } finally {
      setLoadingVault(false);
    }
  };

  // Re-organize all questions into standard buckets
  const handleReorganizeQuestions = async () => {
    setReorganizingMsg('Auto-organizing questions into SSC, Railway, and PYQ buckets...');
    try {
      const res = await api.organizeExistingQuestions();
      setReorganizingMsg(res.message);
      await loadHubData();
      await loadVaultQuestions();
      setTimeout(() => setReorganizingMsg(null), 4000);
    } catch (err: any) {
      setReorganizingMsg(err.message || 'Failed to auto-organize questions.');
    }
  };

  // 1-Click Prompt-to-Exam Handler
  const handleComposeFromPrompt = async (explicitPrompt?: string) => {
    const promptToUse = explicitPrompt || promptText;
    if (!promptToUse.trim()) {
      setPromptError('Please enter a description or prompt for the exam.');
      return;
    }

    setIsComposingPrompt(true);
    setPromptError(null);
    setPromptResult(null);

    setPromptProgressStep('1/3: Parsing exam intent & bucket requirements with Gemini 3.8 Flash...');

    const t1 = setTimeout(() => {
      setPromptProgressStep('2/3: Searching Question Vault & synthesizing missing bilingual PYQs...');
    }, 2500);

    const t2 = setTimeout(() => {
      setPromptProgressStep('3/3: Assembling test paper, sorting sections, and publishing live CBT exam...');
    }, 5500);

    try {
      const res = await api.composeExamFromPrompt({
        prompt: promptToUse,
        duration_minutes: promptDuration,
        marks_per_question: promptMarks,
        negative_marks: promptNegMarks,
        language_mode: 'bilingual',
        auto_publish: true
      });

      clearTimeout(t1);
      clearTimeout(t2);

      setPromptResult(res);
      await loadHubData();
      await loadVaultQuestions();

      if (res.exam) {
        onExamCreated?.(res.exam);
      }
    } catch (err: any) {
      clearTimeout(t1);
      clearTimeout(t2);
      setPromptError(err.message || 'Failed to compose exam from prompt.');
    } finally {
      setIsComposingPrompt(false);
      setPromptProgressStep('');
    }
  };

  // Manual Bucket Mixer Handler
  const handleComposeFromMixer = async () => {
    const bucketsPayload = Object.entries(selectedBucketCounts)
      .map(([key, count]) => {
        const [cat, sub] = key.split(':::');
        return {
          exam_category: cat,
          subject_name: sub,
          count: Number(count) || 0
        };
      })
      .filter((b) => b.count > 0);

    if (bucketsPayload.length === 0) {
      setMixerError('Please select at least 1 question from any of the available buckets.');
      return;
    }

    setIsComposingMixer(true);
    setMixerError(null);
    setMixerResult(null);

    try {
      const res = await api.composeExamFromBuckets({
        exam_name: mixerExamName,
        duration_minutes: mixerDuration,
        marks_per_question: mixerMarks,
        negative_marks: mixerNegMarks,
        language_mode: 'bilingual',
        buckets: bucketsPayload,
        auto_publish: true
      });

      setMixerResult(res);
      await loadHubData();
      await loadVaultQuestions();

      if (res.exam) {
        onExamCreated?.(res.exam);
      }
    } catch (err: any) {
      setMixerError(err.message || 'Failed to compose exam from buckets.');
    } finally {
      setIsComposingMixer(false);
    }
  };

  // Helper to adjust bucket counts
  const updateBucketCount = (examCat: string, subject: string, delta: number) => {
    const key = `${examCat}:::${subject}`;
    setSelectedBucketCounts((prev) => {
      const current = prev[key] || 0;
      const next = Math.max(0, current + delta);
      return { ...prev, [key]: next };
    });
  };

  const setExactBucketCount = (examCat: string, subject: string, count: number) => {
    const key = `${examCat}:::${subject}`;
    setSelectedBucketCounts((prev) => ({
      ...prev,
      [key]: Math.max(0, count)
    }));
  };

  // Total questions in manual mixer
  const totalSelectedInMixer = Object.values(selectedBucketCounts).reduce((a, b) => a + (Number(b) || 0), 0);

  // Toggle tree directory folder expansion
  const toggleTreeFolder = (id: string) => {
    setTreeExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  // Toggle selection of a folder/topic for multi-folder mock test creation
  const toggleSelectTreeFolder = (folderKey: string) => {
    setSelectedTreeFolders((prev) => ({
      ...prev,
      [folderKey]: !prev[folderKey]
    }));
  };

  // 1-Click: Create CBT Mock Test directly from any Database Folder or Topic
  const handleCreateExamFromFolder = (category: string, subject?: string, topic?: string, count = 25) => {
    let promptStr = '';
    if (topic && subject) {
      promptStr = `Create a ${count} questions mock test from "${topic}" topic under ${category} ${subject}, duration 30 minutes`;
    } else if (subject) {
      promptStr = `Create a ${count} questions CBT mock test from ${category} ${subject} database, duration 35 minutes`;
    } else {
      promptStr = `Create a ${count} questions CBT mock test from ${category} complete database, duration 45 minutes`;
    }

    setPromptText(promptStr);
    setPromptDuration(topic ? 25 : (subject ? 35 : 45));
    setActiveTab('prompt');
    handleComposeFromPrompt(promptStr);
  };

  // 1-Click: Generate mock test from checked folders
  const handleCreateExamFromSelectedFolders = () => {
    const selectedKeys = Object.entries(selectedTreeFolders).filter(([_, isSel]) => isSel).map(([k]) => k);
    if (selectedKeys.length === 0) return;

    const parts = selectedKeys.map((k) => {
      const [cat, sub] = k.split(':::');
      return sub ? `${cat} ${sub}` : cat;
    });

    const promptStr = `Combine ${parts.join(' and ')} into a 30 questions mock test, duration 45 minutes`;
    setPromptText(promptStr);
    setActiveTab('prompt');
    handleComposeFromPrompt(promptStr);
  };

  // Export & Download Database as Physical File (.json or .csv)
  const handleDownloadDatabaseFile = (format: 'json' | 'csv' = 'json') => {
    const url = api.exportQuestionDatabaseUrl(format);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cbt_question_database_${Date.now()}.${format}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  // Handle PDF / Text / Any File Ingestion
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIngestFileName(file.name);
    setIngestError(null);

    const isPdf = file.name.toLowerCase().endsWith('.pdf');
    const isText = file.name.toLowerCase().endsWith('.txt') || file.name.toLowerCase().endsWith('.csv') || file.name.toLowerCase().endsWith('.json');

    if (isText) {
      const text = await file.text();
      setIngestText(text);
      setIngestMode('text');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const resultStr = reader.result as string;
      const cleanBase64 = resultStr.includes('base64,') ? resultStr.split('base64,')[1] : resultStr;
      setIngestPdfBase64(cleanBase64);
    };
    reader.readAsDataURL(file);
  };

  const handleRunIngestion = async () => {
    if (ingestMode === 'file' && !ingestPdfBase64 && !ingestText.trim()) {
      setIngestError('Please choose a file (PDF, TXT, CSV, Word) to upload.');
      return;
    }
    if (ingestMode === 'text' && !ingestText.trim()) {
      setIngestError('Please paste questions text from your document or notes.');
      return;
    }

    setIsIngesting(true);
    setIngestProgress('Scanning questions, converting bilingually, and categorizing into database folders...');
    setIngestError(null);
    setIngestSuccessMsg(null);

    try {
      let promptRaw = ingestText;
      if (ingestMode === 'prompt') {
        promptRaw = `Generate ${ingestPromptCount} authentic competitive exam questions for ${ingestExam} (${ingestYear}) on topic: "${ingestPromptTopic}". Must be fully bilingual with options and explanations.`;
      }

      const res = await api.uploadPdfQuestions({
        pdf_base64: ingestMode === 'file' ? ingestPdfBase64 : undefined,
        raw_text: promptRaw || undefined,
        exam_hint: ingestExam,
        year_hint: ingestYear,
        language_mode: 'bilingual'
      });

      if (res.questions && res.questions.length > 0) {
        // Save to bank
        await api.savePyqQuestions({
          questions: res.questions,
          exam_category: ingestExam,
          pyq_year: ingestYear
        });

        setIngestSuccessMsg(
          `Successfully saved and organized ${res.questions.length} bilingual questions into "${ingestExam} (${ingestYear})" database folders!`
        );
        await loadHubData();
        await loadVaultQuestions();
      } else {
        setIngestError('No questions could be extracted. Please check the text or file.');
      }
    } catch (err: any) {
      setIngestError(err.message || 'Ingestion failed.');
    } finally {
      setIsIngesting(false);
      setIngestProgress('');
    }
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-indigo-950 via-slate-900 to-purple-950 text-white rounded-3xl p-6 sm:p-8 shadow-xl relative overflow-hidden border border-indigo-900/50">
        <div className="absolute -right-10 -bottom-10 w-72 h-72 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2.5 max-w-2xl">
            <div className="inline-flex items-center space-x-2 px-3 py-1 bg-indigo-500/20 border border-indigo-400/30 rounded-full text-indigo-300 text-xs font-bold uppercase tracking-wider">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Centralized Question Vault & Prompt Exam Architect</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
              Master Question Hub & Smart Exam Architect
            </h1>
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
              All uploaded questions remain organized in one central vault (SSC PYQ, Railway Math, General Studies, Science).
              Whenever needed, <strong>simply enter a prompt</strong> (e.g., <em>"Combine Railway Math and SSC GS into a 30 questions exam"</em>)
              or use the <strong>Manual Bucket Mixer</strong> to select sections and build a new exam paper immediately!
            </p>
          </div>

          {/* Quick Metrics Cards & Database Download */}
          <div className="flex flex-col items-end gap-3 shrink-0">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 w-full sm:w-auto">
              <div className="bg-white/10 backdrop-blur-md border border-white/10 rounded-2xl p-3.5 text-center">
                <span className="text-[10px] font-bold text-slate-300 uppercase block tracking-wider">Total Questions</span>
                <span className="text-2xl font-black text-white">{hubData?.total_questions || 0}</span>
                <span className="text-[10px] text-indigo-200 block">In Database Vault</span>
              </div>
              <div className="bg-white/10 backdrop-blur-md border border-white/10 rounded-2xl p-3.5 text-center">
                <span className="text-[10px] font-bold text-slate-300 uppercase block tracking-wider">Organized Folders</span>
                <span className="text-2xl font-black text-purple-300">
                  {hubData?.categories?.reduce((acc, cat) => acc + (cat.subjects?.length || 0), 0) || 8}+
                </span>
                <span className="text-[10px] text-purple-200 block">Exam & Subjects</span>
              </div>
              <div className="col-span-2 sm:col-span-1 bg-white/10 backdrop-blur-md border border-white/10 rounded-2xl p-3.5 text-center">
                <span className="text-[10px] font-bold text-slate-300 uppercase block tracking-wider">Language Support</span>
                <span className="text-base font-black text-emerald-300 flex items-center justify-center space-x-1 mt-1">
                  <Globe className="w-4 h-4" />
                  <span>100% Dual</span>
                </span>
                <span className="text-[10px] text-emerald-200 block">Hindi + English</span>
              </div>
            </div>

            {/* Direct Database File Export Action */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleDownloadDatabaseFile('json')}
                className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white rounded-xl text-xs font-bold transition flex items-center space-x-2 border border-emerald-400/40 cursor-pointer shadow-md"
                title="Download complete Question Database as .JSON file"
              >
                <Download className="w-3.5 h-3.5 text-white" />
                <span>📥 Download Database File (.JSON)</span>
              </button>
              <button
                type="button"
                onClick={() => handleDownloadDatabaseFile('csv')}
                className="px-3 py-2 bg-white/15 hover:bg-white/25 text-white rounded-xl text-xs font-bold transition flex items-center space-x-1.5 border border-white/20 cursor-pointer shadow-2xs"
                title="Export complete Question Database as Excel / CSV"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-blue-300" />
                <span>📊 Export CSV</span>
              </button>
            </div>
          </div>
        </div>

        {/* Navigation Tabs Bar */}
        <div className="mt-8 pt-4 border-t border-white/10 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('prompt')}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
              activeTab === 'prompt'
                ? 'bg-white text-indigo-950 shadow-md scale-[1.02]'
                : 'bg-white/10 text-white hover:bg-white/20'
            }`}
          >
            <Sparkles className="w-4 h-4 text-purple-600" />
            <span>1. Prompt-to-Exam Generator (1-Click AI)</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('vault');
              loadVaultQuestions();
            }}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
              activeTab === 'vault'
                ? 'bg-white text-indigo-950 shadow-md scale-[1.02]'
                : 'bg-white/10 text-white hover:bg-white/20'
            }`}
          >
            <FolderTree className="w-4 h-4 text-blue-500" />
            <span>2. Question Database & File Tree</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('ingest')}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
              activeTab === 'ingest'
                ? 'bg-white text-indigo-950 shadow-md scale-[1.02]'
                : 'bg-white/10 text-white hover:bg-white/20'
            }`}
          >
            <Upload className="w-4 h-4 text-emerald-500" />
            <span>3. Universal Question Ingestion (Any Format)</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('mixer')}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
              activeTab === 'mixer'
                ? 'bg-white text-indigo-950 shadow-md scale-[1.02]'
                : 'bg-white/10 text-white hover:bg-white/20'
            }`}
          >
            <Sliders className="w-4 h-4 text-indigo-600" />
            <span>4. Manual Bucket Mixer (Pick & Mix)</span>
          </button>
        </div>
      </div>

      {/* ========================================================= */}
      {/* TAB 1: PROMPT-TO-EXAM GENERATOR                           */}
      {/* ========================================================= */}
      {activeTab === 'prompt' && (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-6">
            <div>
              <div className="inline-flex items-center space-x-2 px-3 py-1 bg-purple-50 border border-purple-200 rounded-full text-purple-700 text-xs font-bold uppercase tracking-wider mb-2">
                <Wand2 className="w-3.5 h-3.5" />
                <span>Natural Language Exam Architect (Gemini 3.8 Flash)</span>
              </div>
              <h2 className="text-xl font-black text-slate-900">
                Enter a Single Prompt — Automatically Filter & Build a Custom Exam!
              </h2>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                Describe any exam combination: for example, <em>"Combine Railway Mathematics and SSC Mathematics into a 30 questions mock test"</em> or
                <em> "Create a 25 questions SSC CGL 2023 General Studies (GS) test in 30 minutes"</em>. AI will immediately fetch matching questions from your vault,
                and synthesize any remaining authentic PYQs automatically!
              </p>
            </div>

            {/* Quick 1-Click Prompt Chips */}
            <div className="space-y-2">
              <span className="text-xs font-bold text-slate-700 block">💡 Ready-to-Use Popular Prompt Templates (Click to apply):</span>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {[
                  {
                    title: '🚆 Railway Math + SSC GS Combo (30 Qs)',
                    prompt: 'Combine Railway Mathematics and SSC General Studies into a 30 questions exam, 40 minutes duration',
                    duration: 40,
                    marks: 2.0
                  },
                  {
                    title: '🎯 Railway Math + SSC Math (40 Qs)',
                    prompt: 'Mix Railway Mathematics and SSC Mathematics into a 40 questions quantitative aptitude exam, 50 minutes duration',
                    duration: 50,
                    marks: 2.0
                  },
                  {
                    title: '🏛️ SSC CGL 2023 Only GS PYQ (25 Qs)',
                    prompt: 'Create a 25 questions speed mock test from SSC CGL 2023 General Studies (GS), 20 minutes',
                    duration: 20,
                    marks: 2.0
                  },
                  {
                    title: '🔬 Railway Group D Science (30 Qs)',
                    prompt: 'Railway Group D General Science (Physics, Chemistry, Biology) PYQ questions se 30 questions ka test, 30 mins',
                    duration: 30,
                    marks: 1.0
                  },
                  {
                    title: '⚡ SSC CGL Full Tier-1 Mock (100 Qs)',
                    prompt: 'SSC CGL 2023 Tier-1 Mock Test with 25 Math, 25 GS, 25 Reasoning, 25 English, 60 mins',
                    duration: 60,
                    marks: 2.0
                  },
                  {
                    title: '🏛️ BSSC CGL GK & Math Combo',
                    prompt: 'BSSC CGL previous year paper combining 20 General Studies and 15 Mathematics questions, 45 mins',
                    duration: 45,
                    marks: 2.0
                  }
                ].map((item, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setPromptText(item.prompt);
                      setPromptDuration(item.duration);
                      setPromptMarks(item.marks);
                    }}
                    className="p-3.5 bg-slate-50 hover:bg-purple-50/70 border border-slate-200 hover:border-purple-300 rounded-2xl text-left transition cursor-pointer space-y-1 shadow-2xs group"
                  >
                    <div className="font-bold text-xs text-slate-900 group-hover:text-purple-900 flex items-center justify-between">
                      <span>{item.title}</span>
                      <ArrowRight className="w-3 h-3 text-slate-400 group-hover:text-purple-600 transition" />
                    </div>
                    <div className="text-[11px] text-slate-500 line-clamp-1">{item.prompt}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Prompt Input Box */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-800">
                Type Your Exam Request in Natural English:
              </label>
              <textarea
                rows={3}
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                placeholder="e.g. Combine Railway Mathematics and SSC General Studies into a 30 questions mock test, 40 minutes duration and negative marking 0.5"
                className="w-full p-4 bg-slate-50 border border-slate-300 rounded-2xl text-xs sm:text-sm font-semibold text-slate-900 focus:bg-white focus:ring-2 focus:ring-purple-500 focus:outline-hidden transition leading-relaxed"
              />
            </div>

            {/* Default Parameters bar */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-purple-50/50 p-4 rounded-2xl border border-purple-100 text-xs">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Duration (Minutes)</label>
                <input
                  type="number"
                  min={10}
                  max={180}
                  value={promptDuration}
                  onChange={(e) => setPromptDuration(parseInt(e.target.value) || 40)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-900"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Marks per Question</label>
                <input
                  type="number"
                  step="0.5"
                  value={promptMarks}
                  onChange={(e) => setPromptMarks(parseFloat(e.target.value) || 2.0)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-900"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Negative Marking (-)</label>
                <input
                  type="number"
                  step="0.25"
                  value={promptNegMarks}
                  onChange={(e) => setPromptNegMarks(parseFloat(e.target.value) || 0.5)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold text-rose-700"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Language Mode</label>
                <div className="px-3 py-2 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-bold text-emerald-800 flex items-center space-x-1.5">
                  <Globe className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Dual English + Hindi</span>
                </div>
              </div>
            </div>

            {/* Live Progress Bar if composing */}
            {isComposingPrompt && (
              <div className="p-4 bg-purple-50 border border-purple-200 rounded-2xl space-y-2 animate-pulse">
                <div className="flex items-center space-x-2.5 text-purple-900 text-xs font-bold">
                  <div className="w-4 h-4 border-2 border-purple-600 border-t-transparent rounded-full animate-spin" />
                  <span>{promptProgressStep || 'AI Engine is processing your prompt...'}</span>
                </div>
                <div className="w-full bg-purple-200 h-1.5 rounded-full overflow-hidden">
                  <div className="bg-purple-600 h-full rounded-full w-2/3 animate-[shimmer_1.5s_infinite]" />
                </div>
              </div>
            )}

            {/* Error Message */}
            {promptError && (
              <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center space-x-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span className="font-semibold">{promptError}</span>
              </div>
            )}

            {/* Action Button */}
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => handleComposeFromPrompt()}
                disabled={isComposingPrompt}
                className="px-6 py-3.5 bg-gradient-to-r from-purple-700 to-indigo-700 hover:from-purple-800 hover:to-indigo-800 text-white text-xs sm:text-sm font-extrabold rounded-2xl shadow-lg transition flex items-center space-x-2 cursor-pointer disabled:opacity-50 active:scale-[0.99]"
              >
                <Wand2 className="w-4 h-4" />
                <span>{isComposingPrompt ? 'Synthesizing & Assembling Exam...' : '✨ Generate & Publish Exam from Prompt'}</span>
              </button>
            </div>
          </div>

          {/* PROMPT GENERATED EXAM SUCCESS CARD */}
          {promptResult && (
            <div className="bg-gradient-to-br from-emerald-50 via-white to-purple-50 rounded-3xl border-2 border-emerald-300 p-6 sm:p-8 shadow-lg space-y-5 animate-in fade-in zoom-in-95 duration-200">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center space-x-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center font-bold text-xl shadow-md shrink-0">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <div>
                    <span className="px-3 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-extrabold text-[10px] uppercase tracking-wider">
                      Exam Ready & Published Live in CBT Portal
                    </span>
                    <h3 className="text-xl font-black text-slate-900 mt-1">
                      {promptResult.exam?.name}
                    </h3>
                  </div>
                </div>

                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    onClick={() => onNavigateToExam?.(promptResult.exam?.id)}
                    className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-sm flex items-center space-x-2 transition cursor-pointer"
                  >
                    <Play className="w-4 h-4 fill-white" />
                    <span>Launch / Test CBT Examination</span>
                  </button>
                </div>
              </div>

              <p className="text-xs text-slate-600 leading-relaxed border-t border-slate-200/80 pt-3">
                {promptResult.exam?.description}
              </p>

              {/* Multi-bucket breakdown chips */}
              <div className="space-y-2 bg-white/80 p-4 rounded-2xl border border-slate-200">
                <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                  Organized Bucket Breakdown (How questions were fulfilled):
                </span>
                <div className="flex flex-wrap gap-2">
                  {promptResult.buckets_summary?.map((b: any, bIdx: number) => (
                    <div
                      key={bIdx}
                      className="px-3 py-1.5 bg-indigo-50 border border-indigo-200 rounded-xl text-xs font-bold text-indigo-900 flex items-center space-x-2"
                    >
                      <span className="w-2 h-2 rounded-full bg-indigo-600" />
                      <span>
                        <strong>{b.exam_category}</strong> — {b.subject_name}: {b.total} questions ({b.count_from_db} from bank, {b.count_generated} synthesized)
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Metrics */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-white p-4 rounded-2xl border border-slate-200 text-xs">
                <div>
                  <span className="text-[10px] text-slate-400 font-bold uppercase block">Total Questions</span>
                  <span className="font-extrabold text-slate-900 text-base">{promptResult.total_questions} Questions</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 font-bold uppercase block">Duration</span>
                  <span className="font-extrabold text-slate-900 text-base">{promptResult.exam?.duration_minutes} Minutes</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 font-bold uppercase block">Total Marks</span>
                  <span className="font-extrabold text-emerald-700 text-base">{promptResult.exam?.total_marks} Marks</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 font-bold uppercase block">Negative Marks</span>
                  <span className="font-extrabold text-rose-600 text-base">-{promptResult.exam?.negative_marks} per wrong</span>
                </div>
              </div>

              {/* Source summary note */}
              {promptResult.source_summary && (
                <div className="p-3 bg-purple-50 rounded-xl border border-purple-200 text-xs text-purple-900 font-medium">
                  <strong>Question Source Composition: </strong> {promptResult.source_summary}
                </div>
              )}

              {/* Questions Preview List */}
              {promptResult.questions && promptResult.questions.length > 0 && (
                <div className="space-y-3 pt-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold text-slate-800">
                      Preview All {promptResult.questions.length} Assembled Questions:
                    </span>
                    <span className="text-[11px] text-slate-500">Dual English + Hindi Interface</span>
                  </div>

                  <div className="max-h-96 overflow-y-auto space-y-2.5 pr-1">
                    {promptResult.questions.map((q: any, qIdx: number) => (
                      <div
                        key={q.id || qIdx}
                        className="p-3.5 bg-white rounded-xl border border-slate-200 text-xs space-y-2 shadow-2xs hover:border-indigo-300 transition"
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <div className="flex items-center space-x-2">
                            <span className="font-mono font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded">
                              Q{qIdx + 1}
                            </span>
                            <span className="font-bold text-slate-700">{q.subject_name || 'General'}</span>
                            <span className="px-2 py-0.5 bg-purple-50 text-purple-700 rounded font-semibold text-[10px]">
                              {q.pyq_exam || 'PYQ'}
                            </span>
                          </div>
                          <span className="font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded">
                            Ans: Option {q.correct_answer}
                          </span>
                        </div>

                        <div className="space-y-1">
                          {q.question_en && (
                            <p className="font-semibold text-slate-900">
                              <span className="text-slate-400 font-mono">[EN]</span> {q.question_en}
                            </p>
                          )}
                          {q.question_hi && (
                            <p className="font-semibold text-amber-950">
                              <span className="text-amber-700 font-mono">[HI]</span> {q.question_hi}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ========================================================= */}
      {/* TAB 2: MANUAL BUCKET MIXER                                */}
      {/* ========================================================= */}
      {activeTab === 'mixer' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left: Bucket Selector Columns */}
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="text-lg font-black text-slate-900 flex items-center space-x-2">
                    <Sliders className="w-5 h-5 text-indigo-600" />
                    <span>Select Question Counts from Each Bucket</span>
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Choose exactly how many questions to pull from Railway Math, SSC GS, SSC Math, etc.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleReorganizeQuestions}
                  className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition cursor-pointer self-start"
                >
                  ⚡ Auto-Cluster Buckets
                </button>
              </div>

              {/* Bucket Groups */}
              <div className="space-y-6">
                {[
                  {
                    category: 'Railway RRB NTPC',
                    badge: '🚆 Railway Exams',
                    bgColor: 'border-blue-200 bg-blue-50/20',
                    badgeColor: 'bg-blue-100 text-blue-800',
                    subjects: [
                      { name: 'Quantitative Aptitude', label: 'Mathematics / Arithmetic', defaultCount: 15 },
                      { name: 'General Science', label: 'General Science (Phy, Chem, Bio)', defaultCount: 0 },
                      { name: 'General Studies', label: 'General Awareness / GK', defaultCount: 0 },
                      { name: 'Reasoning & Logic', label: 'General Intelligence & Reasoning', defaultCount: 0 }
                    ]
                  },
                  {
                    category: 'SSC CGL',
                    badge: '🏛️ SSC Exams (CGL / CHSL)',
                    bgColor: 'border-purple-200 bg-purple-50/20',
                    badgeColor: 'bg-purple-100 text-purple-800',
                    subjects: [
                      { name: 'General Studies', label: 'General Studies / Samanya Gyan', defaultCount: 15 },
                      { name: 'Quantitative Aptitude', label: 'Quantitative Aptitude (Math)', defaultCount: 0 },
                      { name: 'Reasoning & Logic', label: 'Reasoning & Logical Deduction', defaultCount: 0 },
                      { name: 'English Comprehension', label: 'English Comprehension & Grammar', defaultCount: 0 }
                    ]
                  },
                  {
                    category: 'Railway Group D',
                    badge: '🛠️ Railway Group D',
                    bgColor: 'border-emerald-200 bg-emerald-50/20',
                    badgeColor: 'bg-emerald-100 text-emerald-800',
                    subjects: [
                      { name: 'General Science', label: 'General Science (10th Standard)', defaultCount: 0 },
                      { name: 'Quantitative Aptitude', label: 'Mathematics (Group D)', defaultCount: 0 }
                    ]
                  },
                  {
                    category: 'BSSC CGL',
                    badge: '📜 BSSC & State Exams',
                    bgColor: 'border-amber-200 bg-amber-50/20',
                    badgeColor: 'bg-amber-100 text-amber-800',
                    subjects: [
                      { name: 'General Studies', label: 'General Studies & Bihar GK', defaultCount: 0 },
                      { name: 'Quantitative Aptitude', label: 'General Mathematics', defaultCount: 0 }
                    ]
                  }
                ].map((group, gIdx) => (
                  <div key={gIdx} className={`rounded-2xl border p-4 sm:p-5 space-y-3 ${group.bgColor}`}>
                    <div className="flex items-center justify-between">
                      <span className={`px-3 py-1 rounded-full font-bold text-xs uppercase tracking-wider ${group.badgeColor}`}>
                        {group.badge}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {group.subjects.map((sub, sIdx) => {
                        const key = `${group.category}:::${sub.name}`;
                        const currentVal = selectedBucketCounts[key] || 0;

                        return (
                          <div
                            key={sIdx}
                            className={`p-3.5 rounded-xl border bg-white shadow-2xs transition ${
                              currentVal > 0 ? 'border-indigo-400 ring-1 ring-indigo-200' : 'border-slate-200'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <span className="font-extrabold text-xs text-slate-900 block">{sub.name}</span>
                                <span className="text-[10px] text-slate-500 block">{sub.label}</span>
                              </div>
                              <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                                currentVal > 0 ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'
                              }`}>
                                {currentVal} Qs
                              </span>
                            </div>

                            {/* Stepper & Quick buttons */}
                            <div className="mt-3 flex items-center justify-between pt-2 border-t border-slate-100">
                              <div className="flex items-center space-x-1">
                                <button
                                  type="button"
                                  onClick={() => updateBucketCount(group.category, sub.name, -5)}
                                  className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-black text-xs flex items-center justify-center transition cursor-pointer"
                                  title="Remove 5"
                                >
                                  -5
                                </button>
                                <button
                                  type="button"
                                  onClick={() => updateBucketCount(group.category, sub.name, -1)}
                                  className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-black text-xs flex items-center justify-center transition cursor-pointer"
                                  title="Remove 1"
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  value={currentVal}
                                  onChange={(e) => setExactBucketCount(group.category, sub.name, parseInt(e.target.value) || 0)}
                                  className="w-12 h-7 text-center font-bold text-xs text-slate-900 border border-slate-300 rounded-lg"
                                />
                                <button
                                  type="button"
                                  onClick={() => updateBucketCount(group.category, sub.name, 1)}
                                  className="w-7 h-7 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-black text-xs flex items-center justify-center transition cursor-pointer"
                                  title="Add 1"
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => updateBucketCount(group.category, sub.name, 5)}
                                  className="w-7 h-7 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-black text-xs flex items-center justify-center transition cursor-pointer"
                                  title="Add 5"
                                >
                                  +5
                                </button>
                              </div>

                              <button
                                type="button"
                                onClick={() => setExactBucketCount(group.category, sub.name, 15)}
                                className="text-[10px] font-bold text-indigo-600 hover:text-indigo-800 underline cursor-pointer"
                              >
                                Set 15
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Right: Recipe Configuration & Action */}
          <div className="space-y-6">
            <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-5 sticky top-20">
              <div className="border-b border-slate-100 pb-3">
                <span className="text-[10px] font-bold text-purple-600 uppercase tracking-wider block">Exam Recipe</span>
                <h3 className="text-base font-black text-slate-900">Configure & Generate Test</h3>
              </div>

              <div className="space-y-3 text-xs">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Custom Exam Title *</label>
                  <input
                    type="text"
                    value={mixerExamName}
                    onChange={(e) => setMixerExamName(e.target.value)}
                    placeholder="e.g. Railway Math & SSC GS Mock Test"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:bg-white"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Duration (Minutes)</label>
                  <input
                    type="number"
                    min={10}
                    max={180}
                    value={mixerDuration}
                    onChange={(e) => setMixerDuration(parseInt(e.target.value) || 45)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:bg-white"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Marks per Q</label>
                    <input
                      type="number"
                      step="0.5"
                      value={mixerMarks}
                      onChange={(e) => setMixerMarks(parseFloat(e.target.value) || 2.0)}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 text-center"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Negative Marks</label>
                    <input
                      type="number"
                      step="0.25"
                      value={mixerNegMarks}
                      onChange={(e) => setMixerNegMarks(parseFloat(e.target.value) || 0.5)}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold text-rose-700 text-center"
                    />
                  </div>
                </div>
              </div>

              {/* Recipe Summary Box */}
              <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 space-y-3">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Selected Composition:</span>

                {totalSelectedInMixer === 0 ? (
                  <p className="text-xs text-slate-400 italic">No questions selected yet. Use the steppers on the left to add questions.</p>
                ) : (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {Object.entries(selectedBucketCounts)
                      .filter(([_, c]) => c > 0)
                      .map(([key, c], idx) => {
                        const [cat, sub] = key.split(':::');
                        return (
                          <div key={idx} className="flex items-center justify-between text-xs py-1 border-b border-slate-200/60 last:border-0">
                            <span className="text-slate-700 font-semibold truncate pr-2">
                              {cat} ({sub})
                            </span>
                            <span className="font-extrabold text-indigo-700 shrink-0">
                              {c} Qs
                            </span>
                          </div>
                        );
                      })}
                  </div>
                )}

                <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-xs font-black">
                  <span className="text-slate-900">Total Questions:</span>
                  <span className="text-indigo-600 text-sm">{totalSelectedInMixer} Questions</span>
                </div>
                <div className="flex items-center justify-between text-xs font-black">
                  <span className="text-slate-900">Total Marks:</span>
                  <span className="text-emerald-700 text-sm">{totalSelectedInMixer * mixerMarks} Marks</span>
                </div>
              </div>

              {mixerError && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-800 text-xs flex items-center space-x-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{mixerError}</span>
                </div>
              )}

              <button
                type="button"
                onClick={handleComposeFromMixer}
                disabled={isComposingMixer || totalSelectedInMixer === 0}
                className="w-full py-3.5 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-xs font-black rounded-2xl shadow-md transition flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50"
              >
                <Zap className="w-4 h-4 fill-white" />
                <span>{isComposingMixer ? 'Assembling Mixed Exam...' : '⚡ Generate & Publish Mixed Exam'}</span>
              </button>

              {mixerResult && (
                <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl space-y-2 text-xs text-emerald-900">
                  <div className="font-bold flex items-center space-x-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    <span>Exam Published Live!</span>
                  </div>
                  <p className="text-[11px] text-emerald-800">{mixerResult.message}</p>
                  <button
                    type="button"
                    onClick={() => onNavigateToExam?.(mixerResult.exam?.id)}
                    className="w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs flex items-center justify-center space-x-1 cursor-pointer transition"
                  >
                    <Play className="w-3.5 h-3.5 fill-white" />
                    <span>Test Exam Now</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* TAB 2: ORGANIZED QUESTION DATABASE & FILE TREE            */}
      {/* ========================================================= */}
      {activeTab === 'vault' && (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-6">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-100 pb-5">
              <div className="space-y-1">
                <div className="inline-flex items-center space-x-2 px-3 py-1 bg-indigo-50 border border-indigo-200 rounded-full text-indigo-700 text-[11px] font-bold uppercase tracking-wider">
                  <Database className="w-3.5 h-3.5" />
                  <span>Interactive Directory Tree & Question Vault</span>
                </div>
                <h2 className="text-xl font-black text-slate-900 flex items-center space-x-2">
                  <FolderTree className="w-5 h-5 text-indigo-600" />
                  <span>Centralized Question Database Vault (File System & Directory)</span>
                </h2>
                <p className="text-xs text-slate-500 max-w-2xl leading-relaxed">
                  All questions are organized into Exam Category, Subject, and Topic folders.
                  Click <strong>⚡ Create Mock Test</strong> on any folder, or select multiple folders using checkboxes to
                  generate a combined Mock Test instantly.
                </p>
              </div>

              {/* View Toggle & Physical Export Actions */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center bg-slate-100 p-1 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setVaultViewStyle('tree')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center space-x-1.5 cursor-pointer ${
                      vaultViewStyle === 'tree' ? 'bg-white text-indigo-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <FolderTree className="w-3.5 h-3.5 text-indigo-600" />
                    <span>📁 Tree Explorer</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setVaultViewStyle('cards')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center space-x-1.5 cursor-pointer ${
                      vaultViewStyle === 'cards' ? 'bg-white text-indigo-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5 text-purple-600" />
                    <span>📋 Question Cards</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => handleDownloadDatabaseFile('json')}
                  className="px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-xl text-xs font-bold transition flex items-center space-x-1 cursor-pointer"
                  title="Download complete Question Database as .JSON physical file"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-700" />
                  <span>📥 .JSON File</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleDownloadDatabaseFile('csv')}
                  className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-300 rounded-xl text-xs font-bold transition flex items-center space-x-1 cursor-pointer"
                  title="Export complete Question Database as .CSV Excel spreadsheet"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-blue-700" />
                  <span>📊 .CSV File</span>
                </button>

                <button
                  type="button"
                  onClick={handleReorganizeQuestions}
                  className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold rounded-xl transition cursor-pointer flex items-center space-x-1"
                >
                  <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                  <span>Auto-Cluster</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    loadHubData();
                    loadVaultQuestions();
                  }}
                  className="p-1.5 border border-slate-200 hover:bg-slate-50 rounded-xl text-slate-600 cursor-pointer"
                  title="Refresh Database"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
              </div>
            </div>

            {reorganizingMsg && (
              <div className="p-3 bg-indigo-50 border border-indigo-200 rounded-xl text-xs text-indigo-900 font-bold flex items-center space-x-2">
                <CheckCircle2 className="w-4 h-4 text-indigo-600" />
                <span>{reorganizingMsg}</span>
              </div>
            )}

            {/* MULTI-FOLDER SELECTION STICKY ACTION BAR */}
            {Object.values(selectedTreeFolders).filter(Boolean).length > 0 && (
              <div className="p-4 bg-gradient-to-r from-purple-900 to-indigo-900 text-white rounded-2xl shadow-lg border border-purple-400/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-in fade-in slide-in-from-top-2 duration-200">
                <div className="flex items-center space-x-3">
                  <div className="w-8 h-8 rounded-xl bg-white/20 flex items-center justify-center font-black text-white text-sm">
                    {Object.values(selectedTreeFolders).filter(Boolean).length}
                  </div>
                  <div>
                    <span className="font-extrabold text-sm block">Database Folders Selected</span>
                    <span className="text-[11px] text-purple-200">
                      {Object.entries(selectedTreeFolders)
                        .filter(([_, isSel]) => isSel)
                        .map(([k]) => k.replace(/:::/g, ' › '))
                        .join(' | ')}
                    </span>
                  </div>
                </div>

                <div className="flex items-center space-x-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setSelectedTreeFolders({})}
                    className="px-3 py-1.5 bg-white/10 hover:bg-white/20 text-white rounded-xl text-xs font-semibold cursor-pointer transition"
                  >
                    Clear All
                  </button>
                  <button
                    type="button"
                    onClick={handleCreateExamFromSelectedFolders}
                    className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black rounded-xl text-xs shadow-md transition flex items-center space-x-1.5 cursor-pointer"
                  >
                    <Zap className="w-3.5 h-3.5 fill-current" />
                    <span>⚡ Create Mock Test from Selected Folders</span>
                  </button>
                </div>
              </div>
            )}

            {/* TREE EXPLORER VIEW */}
            {vaultViewStyle === 'tree' ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between text-xs text-slate-500 px-1">
                  <span>Directory Tree: Click folder arrows to expand/collapse • Select checkboxes to mix folders</span>
                  <div className="flex items-center space-x-2">
                    <button
                      type="button"
                      onClick={() =>
                        setTreeExpanded({
                          railway: true,
                          ssc: true,
                          bssc: true,
                          banking: true,
                          general: true
                        })
                      }
                      className="text-indigo-600 hover:underline font-bold cursor-pointer"
                    >
                      Expand All
                    </button>
                    <span>•</span>
                    <button
                      type="button"
                      onClick={() => setTreeExpanded({})}
                      className="text-slate-500 hover:underline font-bold cursor-pointer"
                    >
                      Collapse All
                    </button>
                  </div>
                </div>

                {/* Categories & Subject Tree */}
                <div className="border border-slate-200 rounded-2xl divide-y divide-slate-100 bg-slate-50/40 overflow-hidden shadow-2xs">
                  {(hubData?.categories && hubData.categories.length > 0
                    ? hubData.categories
                    : [
                        {
                          id: 'railway',
                          name: 'Railway RRB NTPC & Group D',
                          count: 52,
                          subjects: [
                            {
                              name: 'Quantitative Aptitude',
                              count: 22,
                              topics: [
                                { name: 'Time & Work', count: 8 },
                                { name: 'Speed, Time & Distance', count: 6 },
                                { name: 'Profit & Loss', count: 8 }
                              ]
                            },
                            {
                              name: 'General Science',
                              count: 18,
                              topics: [
                                { name: 'Physics & Optics', count: 7 },
                                { name: 'Chemistry & Elements', count: 6 },
                                { name: 'Human Biology', count: 5 }
                              ]
                            },
                            {
                              name: 'General Studies',
                              count: 12,
                              topics: [
                                { name: 'Indian Railways Facts & GK', count: 6 },
                                { name: 'Static GK', count: 6 }
                              ]
                            }
                          ]
                        },
                        {
                          id: 'ssc',
                          name: 'SSC CGL & CHSL Exams',
                          count: 36,
                          subjects: [
                            {
                              name: 'General Studies',
                              count: 16,
                              topics: [
                                { name: 'Indian Polity & Constitution', count: 9 },
                                { name: 'Modern Indian History', count: 7 }
                              ]
                            },
                            {
                              name: 'Quantitative Aptitude',
                              count: 12,
                              topics: [
                                { name: 'Algebra & Equations', count: 6 },
                                { name: 'Trigonometry & Heights', count: 6 }
                              ]
                            },
                            {
                              name: 'Reasoning & Logic',
                              count: 8,
                              topics: [{ name: 'Syllogism & Coding-Decoding', count: 8 }]
                            }
                          ]
                        },
                        {
                          id: 'bssc',
                          name: 'BSSC CGL & Bihar State Exams',
                          count: 20,
                          subjects: [
                            {
                              name: 'General Studies',
                              count: 12,
                              topics: [{ name: 'Bihar GK & General Awareness', count: 12 }]
                            },
                            {
                              name: 'General Science',
                              count: 8,
                              topics: [{ name: 'Everyday Science', count: 8 }]
                            }
                          ]
                        },
                        {
                          id: 'banking',
                          name: 'Banking IBPS PO & Clerk',
                          count: 18,
                          subjects: [
                            {
                              name: 'Quantitative Aptitude',
                              count: 10,
                              topics: [{ name: 'Data Interpretation', count: 10 }]
                            },
                            {
                              name: 'Reasoning & Logic',
                              count: 8,
                              topics: [{ name: 'Puzzles & Seating Arrangement', count: 8 }]
                            }
                          ]
                        }
                      ]
                  ).map((cat) => {
                    const isExpanded = treeExpanded[cat.id] ?? true;
                    const catKey = cat.name;
                    const isCatSelected = !!selectedTreeFolders[catKey];

                    return (
                      <div key={cat.id} className="bg-white">
                        {/* Level 1: Exam Category Folder Row */}
                        <div className="p-3.5 sm:px-5 flex items-center justify-between hover:bg-slate-50/80 transition group border-l-4 border-l-indigo-600">
                          <div className="flex items-center space-x-3 flex-1 min-w-0">
                            {/* Expand / Collapse Button */}
                            <button
                              type="button"
                              onClick={() => toggleTreeFolder(cat.id)}
                              className="p-1 hover:bg-slate-200 rounded-md text-slate-500 cursor-pointer transition shrink-0"
                            >
                              {isExpanded ? (
                                <ChevronDown className="w-4 h-4 text-indigo-700" />
                              ) : (
                                <ChevronRight className="w-4 h-4 text-slate-400" />
                              )}
                            </button>

                            {/* Multi-Select Checkbox */}
                            <button
                              type="button"
                              onClick={() => toggleSelectTreeFolder(catKey)}
                              className="text-slate-400 hover:text-indigo-600 cursor-pointer shrink-0"
                            >
                              {isCatSelected ? (
                                <CheckSquare className="w-4 h-4 text-indigo-600" />
                              ) : (
                                <Square className="w-4 h-4" />
                              )}
                            </button>

                            {/* Folder Icon & Name */}
                            <div
                              onClick={() => toggleTreeFolder(cat.id)}
                              className="flex items-center space-x-2.5 cursor-pointer flex-1 min-w-0"
                            >
                              {isExpanded ? (
                                <FolderOpen className="w-5 h-5 text-indigo-600 shrink-0" />
                              ) : (
                                <Folder className="w-5 h-5 text-indigo-500 shrink-0" />
                              )}
                              <span className="font-extrabold text-xs sm:text-sm text-slate-900 truncate">
                                {cat.name}
                              </span>
                              <span className="px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-800 text-[10px] font-black shrink-0">
                                {cat.count} Questions
                              </span>
                            </div>
                          </div>

                          {/* Quick 1-Click Exam Action for Entire Category */}
                          <div className="flex items-center space-x-2 shrink-0 ml-3">
                            <button
                              type="button"
                              onClick={() => handleCreateExamFromFolder(cat.name, undefined, undefined, 30)}
                              className="px-3 py-1.5 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white rounded-xl text-[11px] font-black shadow-2xs transition flex items-center space-x-1 cursor-pointer"
                              title={`Generate CBT Mock Test from entire ${cat.name} folder`}
                            >
                              <Zap className="w-3 h-3 fill-white" />
                              <span className="hidden sm:inline">⚡ 1-Click: Test (30 Qs)</span>
                              <span className="sm:hidden">⚡ Test</span>
                            </button>
                          </div>
                        </div>

                        {/* Level 2: Subject Subfolders & Topics */}
                        {isExpanded && cat.subjects && cat.subjects.length > 0 && (
                          <div className="pl-6 sm:pl-10 pr-3 sm:pr-5 py-2 space-y-2 bg-slate-50/60 border-t border-slate-100">
                            {cat.subjects.map((sub, sIdx) => {
                              const subKey = `${cat.name}:::${sub.name}`;
                              const isSubSelected = !!selectedTreeFolders[subKey];
                              const subExpandKey = `${cat.id}-${sub.name}`;
                              const isSubExpanded = treeExpanded[subExpandKey] ?? true;

                              return (
                                <div
                                  key={sIdx}
                                  className="bg-white rounded-xl border border-slate-200/90 p-3 space-y-2 shadow-2xs hover:border-indigo-300 transition"
                                >
                                  {/* Subject Row */}
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center space-x-2.5 flex-1 min-w-0">
                                      <button
                                        type="button"
                                        onClick={() => toggleTreeFolder(subExpandKey)}
                                        className="p-0.5 hover:bg-slate-100 rounded text-slate-400 cursor-pointer"
                                      >
                                        {isSubExpanded ? (
                                          <ChevronDown className="w-3.5 h-3.5 text-slate-700" />
                                        ) : (
                                          <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                                        )}
                                      </button>

                                      <button
                                        type="button"
                                        onClick={() => toggleSelectTreeFolder(subKey)}
                                        className="text-slate-400 hover:text-indigo-600 cursor-pointer shrink-0"
                                      >
                                        {isSubSelected ? (
                                          <CheckSquare className="w-4 h-4 text-indigo-600" />
                                        ) : (
                                          <Square className="w-4 h-4" />
                                        )}
                                      </button>

                                      <div
                                        onClick={() => toggleTreeFolder(subExpandKey)}
                                        className="flex items-center space-x-2 cursor-pointer flex-1 min-w-0"
                                      >
                                        <Folder className="w-4 h-4 text-amber-500 shrink-0" />
                                        <span className="font-bold text-xs text-slate-900 truncate">
                                          {sub.name}
                                        </span>
                                        <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-bold shrink-0">
                                          {sub.count} Qs
                                        </span>
                                      </div>
                                    </div>

                                    {/* Quick 1-Click Subject Mock Test */}
                                    <button
                                      type="button"
                                      onClick={() => handleCreateExamFromFolder(cat.name, sub.name, undefined, 25)}
                                      className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 active:bg-indigo-200 text-indigo-700 border border-indigo-200 rounded-lg text-[10px] font-extrabold transition flex items-center space-x-1 cursor-pointer shrink-0"
                                    >
                                      <Zap className="w-3 h-3 text-indigo-600" />
                                      <span>⚡ Test (25 Qs)</span>
                                    </button>
                                  </div>

                                  {/* Level 3: Nested Topic Files */}
                                  {isSubExpanded && sub.topics && sub.topics.length > 0 && (
                                    <div className="pl-6 pt-1 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
                                      {sub.topics.map((top, tIdx) => {
                                        const topKey = `${cat.name}:::${sub.name}:::${top.name}`;
                                        const isTopSelected = !!selectedTreeFolders[topKey];

                                        return (
                                          <div
                                            key={tIdx}
                                            className={`p-2 rounded-lg border flex items-center justify-between text-xs transition ${
                                              isTopSelected
                                                ? 'bg-purple-50 border-purple-300'
                                                : 'bg-slate-50/60 border-slate-200 hover:bg-slate-100/80'
                                            }`}
                                          >
                                            <div className="flex items-center space-x-2 min-w-0 pr-1">
                                              <button
                                                type="button"
                                                onClick={() => toggleSelectTreeFolder(topKey)}
                                                className="text-slate-400 hover:text-indigo-600 cursor-pointer shrink-0"
                                              >
                                                {isTopSelected ? (
                                                  <CheckSquare className="w-3.5 h-3.5 text-purple-600" />
                                                ) : (
                                                  <Square className="w-3.5 h-3.5" />
                                                )}
                                              </button>
                                              <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                              <span className="font-semibold text-[11px] text-slate-800 truncate" title={top.name}>
                                                {top.name}
                                              </span>
                                            </div>

                                            <div className="flex items-center space-x-1 shrink-0">
                                              <span className="text-[10px] text-slate-500 font-bold">
                                                {top.count}
                                              </span>
                                              <button
                                                type="button"
                                                onClick={() => handleCreateExamFromFolder(cat.name, sub.name, top.name, 15)}
                                                className="px-1.5 py-0.5 bg-white hover:bg-purple-100 text-purple-700 border border-purple-200 rounded font-black text-[9px] cursor-pointer"
                                                title="Create 15-question topic test"
                                              >
                                                ⚡ 15Q
                                              </button>
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              /* CARDS & SEARCH VIEW */
              <div className="space-y-4">
                {/* Visual Category & Subject Buckets Cards */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { id: 'all', title: 'All Questions', count: hubData?.total_questions || 0, badge: 'Vault Total' },
                    { id: 'Railway RRB NTPC', title: 'Railway Exams', count: hubData?.categories?.find((c) => c.id === 'railway')?.count || 52, badge: 'NTPC / Group D' },
                    { id: 'SSC CGL', title: 'SSC Exams', count: hubData?.categories?.find((c) => c.id === 'ssc')?.count || 36, badge: 'CGL / CHSL' },
                    { id: 'Quantitative Aptitude', title: 'Mathematics', count: hubData?.subject_breakdown?.find((s) => s.name.includes('Quant'))?.count || 24, badge: 'Arithmetic' }
                  ].map((b, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        if (b.id === 'Quantitative Aptitude') {
                          setVaultSubject('Quantitative Aptitude');
                          setVaultCategory('all');
                        } else {
                          setVaultCategory(b.id);
                          setVaultSubject('all');
                        }
                      }}
                      className={`p-4 rounded-2xl border text-left transition cursor-pointer space-y-1 ${
                        vaultCategory === b.id
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-md'
                          : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-900'
                      }`}
                    >
                      <span className={`text-[10px] font-bold uppercase tracking-wider block ${
                        vaultCategory === b.id ? 'text-indigo-200' : 'text-slate-400'
                      }`}>
                        {b.badge}
                      </span>
                      <div className="text-xl font-black">{b.count}</div>
                      <div className="text-xs font-bold truncate">{b.title}</div>
                    </button>
                  ))}
                </div>

                {/* Filter Bar */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-200">
                  <div className="lg:col-span-2">
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Instant Search</label>
                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                      <input
                        type="text"
                        value={vaultSearch}
                        onChange={(e) => setVaultSearch(e.target.value)}
                        placeholder="Search question text in English or Hindi..."
                        className="w-full pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-semibold text-slate-900 focus:outline-hidden"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Filter by Exam</label>
                    <select
                      value={vaultCategory}
                      onChange={(e) => setVaultCategory(e.target.value)}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-semibold text-slate-900"
                    >
                      <option value="all">All Exams</option>
                      <option value="Railway RRB NTPC">Railway RRB NTPC</option>
                      <option value="Railway Group D">Railway Group D</option>
                      <option value="SSC CGL">SSC CGL</option>
                      <option value="SSC CHSL">SSC CHSL</option>
                      <option value="Banking IBPS PO">Banking IBPS</option>
                      <option value="BSSC CGL">BSSC & State</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Subject</label>
                    <select
                      value={vaultSubject}
                      onChange={(e) => setVaultSubject(e.target.value)}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-semibold text-slate-900"
                    >
                      <option value="all">All Subjects</option>
                      <option value="Quantitative Aptitude">Quantitative Aptitude (Math)</option>
                      <option value="General Studies">General Studies (GS)</option>
                      <option value="General Science">General Science</option>
                      <option value="Reasoning & Logic">Reasoning & Logic</option>
                      <option value="English Comprehension">English Comprehension</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Language View</label>
                    <select
                      value={vaultLanguage}
                      onChange={(e) => setVaultLanguage(e.target.value as any)}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-semibold text-slate-900"
                    >
                      <option value="both">Both (EN + HI)</option>
                      <option value="en">English Only</option>
                      <option value="hi">Hindi Only</option>
                    </select>
                  </div>
                </div>

                {/* Questions Grid */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span>Showing {vaultQuestions.length} questions matching filters</span>
                    <span>100% Dual Bilingual Support Enabled</span>
                  </div>

                  {loadingVault ? (
                    <div className="p-12 text-center text-slate-400 text-xs font-bold">
                      Loading Question Vault...
                    </div>
                  ) : vaultQuestions.length === 0 ? (
                    <div className="p-12 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-300 text-slate-500 text-xs">
                      No questions found for the selected filters.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3.5">
                      {vaultQuestions.map((q, idx) => (
                        <div
                          key={q.id || idx}
                          className="p-5 bg-white rounded-2xl border border-slate-200 shadow-2xs space-y-3 hover:border-indigo-300 transition"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-bold text-slate-400 text-xs">
                                #{idx + 1}
                              </span>
                              <span className="px-2.5 py-0.5 rounded-full bg-purple-100 text-purple-800 text-[11px] font-extrabold">
                                {q.pyq_exam || 'PYQ'} ({q.pyq_year || 2023})
                              </span>
                              <span className="px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-800 text-[11px] font-bold">
                                {q.subject_name || 'General Studies'}
                              </span>
                              {q.pyq_shift && (
                                <span className="text-[10px] text-slate-400 font-semibold">{q.pyq_shift}</span>
                              )}
                            </div>

                            <span className="font-extrabold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded border border-emerald-200 text-xs">
                              Answer: Option {q.correct_answer}
                            </span>
                          </div>

                          <div className="space-y-1.5 text-xs sm:text-sm">
                            {(vaultLanguage === 'both' || vaultLanguage === 'en') && q.question_en && (
                              <p className="font-semibold text-slate-900 leading-relaxed">
                                <strong className="text-slate-400 font-mono text-xs">[EN]</strong> {q.question_en}
                              </p>
                            )}
                            {(vaultLanguage === 'both' || vaultLanguage === 'hi') && q.question_hi && (
                              <p className="font-semibold text-amber-950 leading-relaxed">
                                <strong className="text-amber-700 font-mono text-xs">[HI]</strong> {q.question_hi}
                              </p>
                            )}
                          </div>

                          {q.image_url && (
                            <div className="p-2 bg-slate-50 border border-slate-200 rounded-xl inline-block max-h-36 overflow-hidden">
                              <SafeImage src={q.image_url} alt="Question figure" className="max-h-32 object-contain" fallbackLabel="Diagram" />
                            </div>
                          )}

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                            {(['A', 'B', 'C', 'D'] as const).map((opt) => {
                              const optKeyEn = `option_${opt.toLowerCase()}_en`;
                              const optKeyHi = `option_${opt.toLowerCase()}_hi`;
                              const isCorrect = q.correct_answer === opt;

                              return (
                                <div
                                  key={opt}
                                  className={`p-2.5 rounded-xl border flex items-start space-x-2 ${
                                    isCorrect
                                      ? 'bg-emerald-50 border-emerald-300 text-emerald-950 font-bold'
                                      : 'bg-slate-50/70 border-slate-200 text-slate-700'
                                  }`}
                                >
                                  <span
                                    className={`w-5 h-5 rounded-md flex items-center justify-center font-bold text-[11px] shrink-0 ${
                                      isCorrect ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-700'
                                    }`}
                                  >
                                    {opt}
                                  </span>
                                  <div className="space-y-0.5 leading-snug">
                                    {(vaultLanguage === 'both' || vaultLanguage === 'en') && (
                                      <div>{q[optKeyEn]}</div>
                                    )}
                                    {(vaultLanguage === 'both' || vaultLanguage === 'hi') && q[optKeyHi] && (
                                      <div className="text-amber-900">{q[optKeyHi]}</div>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>

                          {(q.explanation || q.explanation_hi) && (
                            <div className="p-3 bg-purple-50/70 border border-purple-200/80 rounded-xl text-[11px] text-purple-950 leading-relaxed">
                              <strong className="text-purple-900">Step-by-step Solution: </strong>
                              {vaultLanguage === 'hi' ? (q.explanation_hi || q.explanation) : (q.explanation || q.explanation_hi)}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* TAB 3: UNIVERSAL QUESTION INGESTION (ANY FORMAT)          */}
      {/* ========================================================= */}
      {activeTab === 'ingest' && (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-6">
            <div className="border-b border-slate-100 pb-5">
              <div className="inline-flex items-center space-x-2 px-3 py-1 bg-emerald-50 border border-emerald-200 rounded-full text-emerald-800 text-xs font-bold uppercase tracking-wider mb-2">
                <Upload className="w-3.5 h-3.5" />
                <span>Universal Multi-Format Question Ingestion</span>
              </div>
              <h2 className="text-xl font-black text-slate-900">
                Import Questions in Any Format — WhatsApp Notes, Raw Text, PDF, Word, CSV, or AI Prompt — Auto-Organized in Database!
              </h2>
              <p className="text-xs text-slate-500 mt-1 max-w-3xl leading-relaxed">
                Provide questions in any format. Using <strong>Gemini 3.8 Flash</strong>, the system automatically detects the Exam Category
                (Railway, SSC, BSSC, Banking), Subject (Math, GS, Science), and Topic, generates bilingual English + Hindi versions,
                and stores them inside the appropriate Question Database folders.
              </p>
            </div>

            {/* Ingestion Mode Selector (3 Distinct Options) */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {[
                {
                  id: 'text',
                  title: '📝 Raw Text / WhatsApp / Notes',
                  desc: 'Paste unformatted text, WhatsApp notes, copied textbook questions'
                },
                {
                  id: 'file',
                  title: '📁 Document / Data File',
                  desc: 'Upload PDF question paper, Word document, TXT, CSV, or JSON file'
                },
                {
                  id: 'prompt',
                  title: '✨ AI PYQ & Topic Generator',
                  desc: 'Prompt AI to generate 20-50 authentic bilingual PYQ questions'
                }
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setIngestMode(m.id as any)}
                  className={`p-4 rounded-2xl border text-left transition cursor-pointer space-y-1 ${
                    ingestMode === m.id
                      ? 'bg-emerald-50/80 border-emerald-400 ring-2 ring-emerald-200 shadow-2xs'
                      : 'bg-slate-50 hover:bg-slate-100 border-slate-200'
                  }`}
                >
                  <span className="font-extrabold text-xs text-slate-900 block">{m.title}</span>
                  <span className="text-[11px] text-slate-500 block leading-tight">{m.desc}</span>
                </button>
              ))}
            </div>

            {/* Target Folder & Metadata Settings */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-slate-50 p-4 rounded-2xl border border-slate-200">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Target Exam Category *</label>
                <select
                  value={ingestExam}
                  onChange={(e) => setIngestExam(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-900"
                >
                  <option value="Railway RRB NTPC">Railway RRB NTPC</option>
                  <option value="Railway Group D">Railway Group D</option>
                  <option value="SSC CGL">SSC CGL</option>
                  <option value="SSC CHSL">SSC CHSL</option>
                  <option value="BSSC CGL">BSSC & State Exams</option>
                  <option value="Banking IBPS PO">Banking IBPS</option>
                  <option value="General Studies PYQ">General PYQ Bank</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Exam PYQ Year *</label>
                <select
                  value={ingestYear}
                  onChange={(e) => setIngestYear(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-900"
                >
                  {[2025, 2024, 2023, 2022, 2021, 2020, 2019, 2018, 2017, 2016].map((y) => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Classification Engine</label>
                <div className="px-3 py-2 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-bold text-emerald-800 flex items-center space-x-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span>Auto Subject & Topic Segregation</span>
                </div>
              </div>
            </div>

            {/* MODE 1: RAW TEXT / WHATSAPP PASTE */}
            {ingestMode === 'text' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-slate-800">
                    Paste Raw Text, WhatsApp Notes, or Unformatted Questions:
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setIngestText(
                        `1. What is the SI unit of electric current?\nA) Volt\nB) Ampere\nC) Ohm\nD) Watt\nAns: B\nExplanation: The SI unit of electric current is Ampere.\n\n2. A can do a piece of work in 12 days and B in 18 days. Working together, in how many days will they finish?\nA) 7.2 days\nB) 8 days\nC) 6 days\nD) 9 days\nAns: A\nExplanation: 1/12 + 1/18 = 5/36, so time = 36/5 = 7.2 days.\n\n3. Who was the President of the Constituent Assembly of India?\nA) Dr. B.R. Ambedkar\nB) Dr. Rajendra Prasad\nC) Jawaharlal Nehru\nD) Sardar Patel\nAns: B\nExplanation: Dr. Rajendra Prasad was the permanent President of Constituent Assembly.`
                      );
                    }}
                    className="text-xs font-bold text-indigo-600 hover:text-indigo-800 underline cursor-pointer"
                  >
                    📋 Paste Sample Question Set (Railway & SSC)
                  </button>
                </div>
                <textarea
                  rows={8}
                  value={ingestText}
                  onChange={(e) => setIngestText(e.target.value)}
                  placeholder="Paste questions here in any format. Example:\n1. Question statement...\nA) Option 1\nB) Option 2\nC) Option 3\nD) Option 4\nAnswer: A"
                  className="w-full p-4 bg-slate-50 border border-slate-300 rounded-2xl text-xs font-mono text-slate-900 focus:bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-hidden transition"
                />
              </div>
            )}

            {/* MODE 2: DOCUMENT & DATA FILE UPLOAD */}
            {ingestMode === 'file' && (
              <div className="space-y-3">
                <div className="border-2 border-dashed border-slate-300 hover:border-emerald-500 rounded-2xl p-8 text-center space-y-3 bg-slate-50/50 transition">
                  <FileText className="w-10 h-10 text-emerald-600 mx-auto" />
                  <div className="space-y-1">
                    <div className="text-xs font-bold text-slate-900">
                      {ingestFileName ? `Selected File: ${ingestFileName}` : 'Choose Question Paper or Database File'}
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Supports PDF (.pdf), Word Documents (.docx), Plain Text (.txt), CSV spreadsheets (.csv), and JSON (.json).
                    </p>
                  </div>
                  <label className="inline-block px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl cursor-pointer transition shadow-sm">
                    <span>Browse File from Device</span>
                    <input
                      type="file"
                      accept=".pdf,.txt,.csv,.json,.doc,.docx"
                      onChange={handleFileUpload}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
            )}

            {/* MODE 3: AI PROMPT GENERATOR */}
            {ingestMode === 'prompt' && (
              <div className="space-y-4 bg-purple-50/50 p-5 rounded-2xl border border-purple-200">
                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">
                    Specify Topic / Chapter for PYQ Questions:
                  </label>
                  <input
                    type="text"
                    value={ingestPromptTopic}
                    onChange={(e) => setIngestPromptTopic(e.target.value)}
                    placeholder="e.g. Indian Constitution & Articles, or Time & Work, or Modern Indian History"
                    className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-900 focus:ring-2 focus:ring-purple-500"
                  />
                </div>

                <div className="flex items-center space-x-4">
                  <div className="w-48">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Number of Questions</label>
                    <input
                      type="number"
                      min={5}
                      max={50}
                      value={ingestPromptCount}
                      onChange={(e) => setIngestPromptCount(parseInt(e.target.value) || 20)}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-900"
                    />
                  </div>
                  <div className="flex-1 text-[11px] text-slate-500 pt-5">
                    Generates authentic competitive questions with bilingual statements, 4 choices, correct answer, and complete step-by-step Hindi + English explanations.
                  </div>
                </div>
              </div>
            )}

            {/* Ingestion Progress State */}
            {isIngesting && (
              <div className="p-4 bg-purple-50 border border-purple-200 rounded-2xl text-xs text-purple-900 font-bold flex items-center space-x-3 animate-pulse">
                <div className="w-5 h-5 border-2 border-purple-600 border-t-transparent rounded-full animate-spin shrink-0" />
                <div className="space-y-0.5">
                  <div>{ingestProgress || 'Parsing questions and filing into database folders...'}</div>
                  <div className="text-[10px] text-purple-700 font-normal">
                    AI Multimodal OCR & Psychometric Engine classifying questions...
                  </div>
                </div>
              </div>
            )}

            {ingestSuccessMsg && (
              <div className="p-5 bg-emerald-50 border border-emerald-300 rounded-2xl text-xs text-emerald-950 font-bold space-y-3">
                <div className="flex items-center space-x-2">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                  <span className="text-sm">{ingestSuccessMsg}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('vault');
                      setVaultViewStyle('tree');
                    }}
                    className="px-3.5 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold cursor-pointer transition shadow-2xs"
                  >
                    📁 View in Database Tree
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      handleCreateExamFromFolder(ingestExam, undefined, undefined, 25);
                    }}
                    className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold cursor-pointer transition shadow-2xs"
                  >
                    ⚡ Create Mock Test with these Questions
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadDatabaseFile('json')}
                    className="px-3 py-1.5 bg-white border border-emerald-300 text-emerald-800 rounded-xl text-xs font-bold cursor-pointer hover:bg-emerald-100 transition"
                  >
                    📥 Download Updated .JSON
                  </button>
                </div>
              </div>
            )}

            {ingestError && (
              <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 font-bold flex items-center space-x-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{ingestError}</span>
              </div>
            )}

            {/* Action Button */}
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={handleRunIngestion}
                disabled={isIngesting}
                className="px-6 py-3.5 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white text-xs sm:text-sm font-extrabold rounded-2xl shadow-lg transition flex items-center space-x-2 cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="w-4 h-4" />
                <span>{isIngesting ? 'Processing & Categorizing Questions...' : '🚀 Ingest & Save to Database Vault'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
