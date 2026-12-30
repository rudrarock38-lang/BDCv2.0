import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import { Question, Subject, Topic } from '../../types';
import { ConfirmModal } from '../common/ConfirmModal';
import { DriveImageUploader } from '../common/DriveImageUploader';
import { SafeImage } from '../common/SafeImage';
import {
  syncSingleQuestionToFirestore,
  deleteQuestionFromFirestore,
  batchDeleteQuestionsFromFirestore,
} from '../../lib/firestoreSync';
import {
  Search,
  Plus,
  Edit2,
  Trash2,
  Eye,
  X,
  RotateCcw,
  CheckSquare,
  Sparkles,
  Layers,
  Image as ImageIcon,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  AlertCircle
} from 'lucide-react';

export interface QuestionBankProps {
  onNavigateToAIUpload?: () => void;
}

export const QuestionBank: React.FC<QuestionBankProps> = ({ onNavigateToAIUpload }) => {
  const [questions, setQuestions] = useState<Question[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [search, setSearch] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [topicFilter] = useState('all');
  const [difficultyFilter, setDifficultyFilter] = useState('all');
  const [sourceTypeFilter, setSourceTypeFilter] = useState('all');
  const [verificationStatusFilter, setVerificationStatusFilter] = useState('all');

  const [showFormModal, setShowFormModal] = useState(false);
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [selectedQuestion, setSelectedQuestion] = useState<Question | null>(null);
  const [previewLanguage, setPreviewLanguage] = useState<'en' | 'hi'>('en');

  const [isEditing, setIsEditing] = useState(false);
  const [qCode, setQCode] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [topicId, setTopicId] = useState('');
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');

  const [qEn, setQEn] = useState('');
  const [qHi, setQHi] = useState('');

  const [optAEn, setOptAEn] = useState('');
  const [optAHi, setOptAHi] = useState('');

  const [optBEn, setOptBEn] = useState('');
  const [optBHi, setOptBHi] = useState('');

  const [optCEn, setOptCEn] = useState('');
  const [optCHi, setOptCHi] = useState('');

  const [optDEn, setOptDEn] = useState('');
  const [optDHi, setOptDHi] = useState('');

  const [correctAnswer, setCorrectAnswer] = useState<'A' | 'B' | 'C' | 'D' | ''>('');
  const [marks, setMarks] = useState('1.0');
  const [negativeMarks, setNegativeMarks] = useState('0.25');
  const [explanation, setExplanation] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [optAImageUrl, setOptAImageUrl] = useState('');
  const [optBImageUrl, setOptBImageUrl] = useState('');
  const [optCImageUrl, setOptCImageUrl] = useState('');
  const [optDImageUrl, setOptDImageUrl] = useState('');
  const [showOptionImages, setShowOptionImages] = useState(false);

  const [sourceType, setSourceType] = useState<'official_pyq' | 'ai_generated' | 'ai_variant' | 'manual' | 'legacy_unknown'>('manual');
  const [verificationStatus, setVerificationStatus] = useState<'unverified' | 'quarantined' | 'ai_verified' | 'admin_verified' | 'rejected'>('unverified');
  const [sourceExam, setSourceExam] = useState('');
  const [sourceYear, setSourceYear] = useState('');
  const [sourceDocumentUrl, setSourceDocumentUrl] = useState('');
  const [sourcePage, setSourcePage] = useState('');
  const [subtopic, setSubtopic] = useState('');

  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [questionToDelete, setQuestionToDelete] = useState<Question | null>(null);
  const [showBatchDeleteModal, setShowBatchDeleteModal] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([]);
  const [batchTargetSubjectId, setBatchTargetSubjectId] = useState<string>('');
  const [isUpdatingBatch, setIsUpdatingBatch] = useState(false);

  useEffect(() => {
    loadMetaData();
    const handleCloudHydrated = () => {
      void loadMetaData();
      void loadQuestions();
    };
    window.addEventListener('pariksha:cloud-hydrated', handleCloudHydrated);
    return () => {
      window.removeEventListener('pariksha:cloud-hydrated', handleCloudHydrated);
    };
  }, []);

  useEffect(() => {
    loadQuestions();
  }, [subjectFilter, topicFilter, difficultyFilter, sourceTypeFilter, verificationStatusFilter]);

  const loadMetaData = async () => {
    try {
      const [subs, tops] = await Promise.all([api.getSubjects(), api.getTopics()]);
      setSubjects(subs);
      setTopics(tops);
      if (subs.length > 0 && !subjectId) {
        setSubjectId(subs[0].id);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const loadQuestions = async () => {
    setLoading(true);
    try {
      const data = await api.getQuestions({
        subject_id: subjectFilter,
        topic_id: topicFilter,
        difficulty: difficultyFilter,
        source_type: sourceTypeFilter,
        verification_status: verificationStatusFilter,
        search
      });
      setQuestions(data);
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to load questions' });
    } finally {
      setLoading(false);
    }
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    loadQuestions();
  };

  const openAddModal = () => {
    setIsEditing(false);
    setSelectedQuestion(null);
    setQCode(`Q${Date.now().toString().slice(-5)}`);
    setSubjectId(subjects[0]?.id || '');
    setTopicId('');
    setDifficulty('medium');
    setQEn('');
    setQHi('');
    setOptAEn('');
    setOptAHi('');
    setOptBEn('');
    setOptBHi('');
    setOptCEn('');
    setOptCHi('');
    setOptDEn('');
    setOptDHi('');
    setCorrectAnswer('');
    setMarks('1.0');
    setNegativeMarks('0.25');
    setExplanation('');
    setImageUrl('');
    setOptAImageUrl('');
    setOptBImageUrl('');
    setOptCImageUrl('');
    setOptDImageUrl('');
    setShowOptionImages(false);
    setInlineOptImageLetter(null);
    setSourceType('manual');
    setVerificationStatus('unverified');
    setSourceExam('');
    setSourceYear('');
    setSourceDocumentUrl('');
    setSourcePage('');
    setSubtopic('');
    setFormError(null);
    setShowFormModal(true);
  };

  const openEditModal = (q: Question) => {
    setIsEditing(true);
    setSelectedQuestion(q);
    setQCode(q.question_id_code || '');
    setSubjectId(q.subject_id);
    setTopicId(q.topic_id || '');
    setDifficulty(q.difficulty || 'medium');
    setQEn(q.question_en);
    setQHi(q.question_hi || '');
    setOptAEn(q.option_a_en);
    setOptAHi(q.option_a_hi || '');
    setOptBEn(q.option_b_en);
    setOptBHi(q.option_b_hi || '');
    setOptCEn(q.option_c_en);
    setOptCHi(q.option_c_hi || '');
    setOptDEn(q.option_d_en);
    setOptDHi(q.option_d_hi || '');
    setCorrectAnswer(q.correct_answer || '');
    setMarks(String(q.marks ?? 1));
    setNegativeMarks(String(q.negative_marks ?? 0.25));
    setExplanation(q.explanation || q.explanation_en || '');
    setImageUrl(q.image_url || '');
    setOptAImageUrl(q.option_a_image_url || '');
    setOptBImageUrl(q.option_b_image_url || '');
    setOptCImageUrl(q.option_c_image_url || '');
    setOptDImageUrl(q.option_d_image_url || '');
    setShowOptionImages(
      Boolean(q.option_a_image_url || q.option_b_image_url || q.option_c_image_url || q.option_d_image_url)
    );
    setSourceType(q.source_type || 'legacy_unknown');
    setVerificationStatus(q.verification_status || 'unverified');
    setSourceExam(q.source_exam || q.pyq_exam || '');
    setSourceYear(q.source_year ? String(q.source_year) : q.pyq_year ? String(q.pyq_year) : '');
    setSourceDocumentUrl(q.source_document_url || '');
    setSourcePage(q.source_page ? String(q.source_page) : '');
    setSubtopic(q.subtopic || '');
    setFormError(null);
    setShowFormModal(true);
  };

  const [inlineOptImageLetter, setInlineOptImageLetter] = useState<'A' | 'B' | 'C' | 'D' | null>(null);

  const openPreviewModal = (q: Question) => {
    setSelectedQuestion(q);
    setPreviewLanguage('en');
    setShowPreviewModal(true);
  };

  const handleSaveQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!qEn.trim() && !qHi.trim() && !imageUrl.trim()) {
      setFormError('Please enter question text or upload a question diagram.');
      return;
    }
    const optChecks = [
      { key: 'A', ok: Boolean(optAEn.trim() || optAHi.trim() || optAImageUrl.trim()) },
      { key: 'B', ok: Boolean(optBEn.trim() || optBHi.trim() || optBImageUrl.trim()) },
      { key: 'C', ok: Boolean(optCEn.trim() || optCHi.trim() || optCImageUrl.trim()) },
      { key: 'D', ok: Boolean(optDEn.trim() || optDHi.trim() || optDImageUrl.trim()) },
    ];
    const missingOpts = optChecks.filter((o) => !o.ok).map((o) => o.key);
    if (missingOpts.length > 0) {
      setFormError(`Please enter text or upload an image for Option ${missingOpts.join(', ')}.`);
      return;
    }
    if (!correctAnswer || !['A', 'B', 'C', 'D'].includes(correctAnswer)) {
      setFormError('Please select a valid Correct Answer (A, B, C, or D).');
      return;
    }
    setSaving(true);
    setFormError(null);

    const parsedYear = sourceYear.trim() ? parseInt(sourceYear.trim(), 10) : null;
    const parsedPage = sourcePage.trim() ? parseInt(sourcePage.trim(), 10) : null;

    const payload = {
      question_id_code: qCode,
      subject_id: subjectId,
      topic_id: topicId || null,
      subtopic: subtopic.trim() || null,
      difficulty,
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
      correct_answer: correctAnswer,
      marks: parseFloat(marks) || 1.0,
      negative_marks: parseFloat(negativeMarks) || 0.25,
      explanation,
      image_url: imageUrl.trim() || null,
      option_a_image_url: optAImageUrl.trim() || null,
      option_b_image_url: optBImageUrl.trim() || null,
      option_c_image_url: optCImageUrl.trim() || null,
      option_d_image_url: optDImageUrl.trim() || null,
      source_type: sourceType,
      verification_status: verificationStatus,
      source_exam: sourceExam.trim() || null,
      source_year: Number.isFinite(parsedYear as number) ? parsedYear : null,
      source_document_url: sourceDocumentUrl.trim() || null,
      source_page: Number.isFinite(parsedPage as number) ? parsedPage : null
    };

    try {
      if (isEditing && selectedQuestion) {
        const updated = await api.updateQuestion(selectedQuestion.id, payload);
        const fbSync = await syncSingleQuestionToFirestore(updated || { ...payload, id: selectedQuestion.id });
        setFeedback({
          type: 'success',
          message: fbSync.synced
            ? `Question ${qCode} updated & synced to Firebase Firestore.`
            : `Question ${qCode} updated.`,
        });
      } else {
        const created = await api.createQuestion(payload);
        const fbSync = await syncSingleQuestionToFirestore(created);
        setFeedback({
          type: 'success',
          message: fbSync.synced
            ? `Question ${qCode} added to bank & synced to Firebase Firestore.`
            : `Question ${qCode} added to bank.`,
        });
      }
      setShowFormModal(false);
      loadQuestions();
      loadMetaData();
    } catch (err: any) {
      setFormError(err.message || 'Failed to save question');
    } finally {
      setSaving(false);
    }
  };

  const confirmDeleteQuestion = async () => {
    if (!questionToDelete) return;
    setIsDeleting(true);
    try {
      await api.deleteQuestion(questionToDelete.id);
      await deleteQuestionFromFirestore(questionToDelete.id);
      setSelectedBatchIds((prev) => prev.filter((id) => id !== questionToDelete.id));
      setFeedback({ type: 'success', message: `Question ${questionToDelete.question_id_code || ''} deleted.` });
      setQuestionToDelete(null);
      loadQuestions();
      loadMetaData();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to delete question' });
    } finally {
      setIsDeleting(false);
    }
  };

  const confirmBatchDelete = async () => {
    if (selectedBatchIds.length === 0) return;
    setIsDeleting(true);
    try {
      await api.batchDeleteQuestions(selectedBatchIds);
      await batchDeleteQuestionsFromFirestore(selectedBatchIds);
      setFeedback({ type: 'success', message: `Deleted ${selectedBatchIds.length} selected questions.` });
      setShowBatchDeleteModal(false);
      setSelectedBatchIds([]);
      loadQuestions();
      loadMetaData();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to delete selected questions' });
    } finally {
      setIsDeleting(false);
    }
  };

  const handleDelete = (q: Question) => {
    setQuestionToDelete(q);
  };

  const availableTopicsForSubject = topics.filter((t) => t.subject_id === subjectId);

  const toggleSelectAll = () => {
    if (selectedBatchIds.length === questions.length) {
      setSelectedBatchIds([]);
    } else {
      setSelectedBatchIds(questions.map((q) => q.id));
    }
  };

  const toggleSelectQuestion = (id: string) => {
    setSelectedBatchIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleBatchReassignSubject = async () => {
    if (selectedBatchIds.length === 0 || !batchTargetSubjectId) return;
    setIsUpdatingBatch(true);
    try {
      const res = await api.batchUpdateSubject(selectedBatchIds, batchTargetSubjectId);
      setFeedback({
        type: 'success',
        message: `Successfully moved ${res.updated_count} questions to "${res.subject_name}".`
      });
      setSelectedBatchIds([]);
      loadQuestions();
      loadMetaData();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to update questions subject' });
    } finally {
      setIsUpdatingBatch(false);
    }
  };

  const handleQuickVerify = async (
    q: Question,
    status: 'admin_verified' | 'quarantined' | 'rejected' | 'unverified'
  ) => {
    try {
      await api.verifyQuestion(q.id, { verification_status: status });
      setFeedback({
        type: 'success',
        message: `Question ${q.question_id_code || String(q.id || '').slice(0, 6)} marked as "${status}".`
      });
      loadQuestions();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to update verification status' });
    }
  };

  const handleBatchVerify = async (status: 'admin_verified' | 'quarantined' | 'rejected') => {
    if (selectedBatchIds.length === 0) return;
    setIsUpdatingBatch(true);
    try {
      const res = await api.batchVerifyQuestions(selectedBatchIds, status);
      setFeedback({
        type: 'success',
        message: `Updated verification status to "${res.verification_status}" for ${res.updated_count} question(s).`
      });
      setSelectedBatchIds([]);
      loadQuestions();
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to batch verify questions' });
    } finally {
      setIsUpdatingBatch(false);
    }
  };

  return (
    <div className="p-3.5 sm:p-6 lg:p-8 space-y-5 sm:space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-widest text-blue-600">
            Repository &amp; Metadata
          </p>
          <h1 className="font-display text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight mt-0.5">
            Question Bank
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Bilingual repository of examination questions, options, answer keys, and solutions.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
          {onNavigateToAIUpload && (
            <button
              type="button"
              onClick={onNavigateToAIUpload}
              className="min-h-[44px] px-4 py-2.5 bg-[#0F172A] hover:bg-slate-800 active:scale-[0.98] text-white text-xs font-bold rounded-xl shadow-xs flex items-center justify-center space-x-2 transition cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="w-4 h-4 text-blue-400 shrink-0" />
              <span>AI Auto-Organizer</span>
            </button>
          )}

          <button
            type="button"
            onClick={openAddModal}
            className="min-h-[44px] px-4 py-2.5 bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white text-xs font-bold rounded-xl shadow-xs flex items-center justify-center space-x-2 transition cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>Add New Question</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center space-x-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-current opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <form onSubmit={handleSearch} className="flex items-center space-x-2 w-full sm:w-auto sm:flex-1 sm:min-w-[260px] min-w-0 max-w-md">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3.5 sm:top-3" />
              <input
                type="text"
                placeholder="Search question text or code..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full min-h-[44px] pl-9 pr-3 py-2 text-sm sm:text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-hidden"
              />
            </div>
            <button
              type="submit"
              className="min-h-[44px] px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold rounded-xl transition cursor-pointer shrink-0"
            >
              Search
            </button>
          </form>

          <div className="grid grid-cols-2 lg:flex lg:flex-wrap items-center gap-2 text-xs w-full sm:w-auto">
            <select
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              aria-label="Filter by subject"
              className="min-h-[44px] min-w-0 max-w-full px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-medium focus:ring-2 focus:ring-blue-500 outline-hidden bg-white"
            >
              <option value="all">All Subjects</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>

            <select
              value={difficultyFilter}
              onChange={(e) => setDifficultyFilter(e.target.value)}
              aria-label="Filter by difficulty"
              className="min-h-[44px] min-w-0 max-w-full px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-medium focus:ring-2 focus:ring-blue-500 outline-hidden bg-white"
            >
              <option value="all">All Difficulties</option>
              <option value="easy">Easy</option>
              <option value="medium">Medium</option>
              <option value="hard">Hard</option>
            </select>

            <select
              value={sourceTypeFilter}
              onChange={(e) => setSourceTypeFilter(e.target.value)}
              aria-label="Filter by source"
              className="min-h-[44px] min-w-0 max-w-full px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-medium focus:ring-2 focus:ring-blue-500 outline-hidden bg-white"
            >
              <option value="all">All Sources</option>
              <option value="official_pyq">Official PYQ</option>
              <option value="manual">Manual</option>
              <option value="ai_generated">AI Generated</option>
              <option value="ai_variant">AI Variant</option>
              <option value="legacy_unknown">Legacy Unknown</option>
            </select>

            <select
              value={verificationStatusFilter}
              onChange={(e) => setVerificationStatusFilter(e.target.value)}
              aria-label="Filter by verification status"
              className="min-h-[44px] min-w-0 max-w-full px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-medium focus:ring-2 focus:ring-blue-500 outline-hidden bg-white"
            >
              <option value="all">All Verification</option>
              <option value="admin_verified">Admin Verified</option>
              <option value="ai_verified">AI Verified</option>
              <option value="unverified">Unverified</option>
              <option value="quarantined">Quarantined</option>
              <option value="rejected">Rejected</option>
            </select>

            <button
              type="button"
              onClick={loadQuestions}
              className="col-span-2 lg:col-span-1 min-h-[44px] min-w-[44px] px-3.5 flex items-center justify-center space-x-1.5 border border-slate-200 rounded-xl hover:bg-slate-50 text-slate-700 cursor-pointer whitespace-nowrap"
              title="Refresh questions"
            >
              <RotateCcw className="w-4 h-4 shrink-0" />
              <span className="lg:hidden font-bold text-xs">Refresh Questions</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 pt-2 border-t border-slate-100 overflow-x-auto scrollbar-none flex-nowrap pb-1">
          <span className="text-[11px] font-bold text-slate-400 mr-1 flex items-center space-x-1 shrink-0">
            <Layers className="w-3.5 h-3.5" />
            <span>Subjects:</span>
          </span>
          <button
            type="button"
            onClick={() => setSubjectFilter('all')}
            className={`min-h-[44px] sm:min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer shrink-0 whitespace-nowrap flex items-center space-x-1.5 ${
              subjectFilter === 'all'
                ? 'bg-[#0F172A] text-white shadow-2xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 active:bg-slate-300'
            }`}
          >
            <span>All Questions</span>
            <span className="text-[11px] font-mono tabular-nums opacity-80">
              ({subjects.reduce((sum, s) => sum + (s.question_count || 0), 0) || questions.length})
            </span>
          </button>
          {subjects.map((sub) => {
            const count =
              sub.question_count !== undefined
                ? sub.question_count
                : questions.filter((q) => q.subject_id === sub.id).length;
            const isSelected = subjectFilter === sub.id;
            return (
              <button
                key={sub.id}
                type="button"
                onClick={() => setSubjectFilter(sub.id)}
                className={`min-h-[44px] sm:min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center space-x-1.5 cursor-pointer shrink-0 whitespace-nowrap ${
                  isSelected
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 active:bg-slate-100'
                }`}
              >
                <span>{sub.name}</span>
                <span className="text-[11px] font-mono tabular-nums opacity-80">({count})</span>
              </button>
            );
          })}
        </div>
      </div>

      {selectedBatchIds.length > 0 && (
        <div className="bg-indigo-50 border border-indigo-200 p-3.5 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs shadow-2xs">
          <div className="flex items-center space-x-2 font-black text-indigo-900">
            <CheckSquare className="w-4 h-4 text-indigo-600" />
            <span className="tabular-nums">{selectedBatchIds.length} question(s) selected</span>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <select
              value={batchTargetSubjectId}
              onChange={(e) => setBatchTargetSubjectId(e.target.value)}
              className="w-full sm:w-auto min-h-[44px] min-w-0 max-w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold focus:ring-2 focus:ring-blue-500"
            >
              <option value="">Select Target Subject...</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={!batchTargetSubjectId || isUpdatingBatch}
              onClick={handleBatchReassignSubject}
              className="min-h-[44px] px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold rounded-xl transition shadow-2xs cursor-pointer flex items-center space-x-1.5 whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>{isUpdatingBatch ? 'Updating...' : 'Move Questions'}</span>
            </button>

            <button
              type="button"
              disabled={isUpdatingBatch}
              onClick={() => handleBatchVerify('admin_verified')}
              className="min-h-[44px] px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold rounded-xl transition shadow-2xs cursor-pointer flex items-center space-x-1.5 whitespace-nowrap"
            >
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>Admin Verify</span>
            </button>

            <button
              type="button"
              disabled={isUpdatingBatch}
              onClick={() => handleBatchVerify('quarantined')}
              className="min-h-[44px] px-3 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-bold rounded-xl transition shadow-2xs cursor-pointer whitespace-nowrap"
            >
              Quarantine
            </button>

            <button
              type="button"
              onClick={() => setShowBatchDeleteModal(true)}
              className="min-h-[44px] px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-xl transition shadow-2xs cursor-pointer flex items-center space-x-1.5 whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span>Delete ({selectedBatchIds.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setSelectedBatchIds([])}
              className="min-h-[44px] px-3 py-2 text-slate-600 hover:text-slate-800 bg-white border border-slate-200 rounded-xl font-semibold cursor-pointer whitespace-nowrap"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="md:hidden">
          <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
            <label className="flex items-center space-x-2.5 cursor-pointer font-bold text-slate-700 min-h-[36px]">
              <input
                type="checkbox"
                checked={selectedBatchIds.length === questions.length && questions.length > 0}
                onChange={toggleSelectAll}
                className="w-5 h-5 rounded text-indigo-600 focus:ring-indigo-500 cursor-pointer"
              />
              <span>Select All Questions ({questions.length})</span>
            </label>
            {selectedBatchIds.length > 0 && (
              <span className="text-[11px] font-bold text-indigo-700 tabular-nums">
                {selectedBatchIds.length} selected
              </span>
            )}
          </div>

          {loading ? (
            <div className="px-4 py-12 text-center text-slate-400 text-xs">Loading questions...</div>
          ) : questions.length === 0 ? (
            <div className="px-4 py-12 text-center text-slate-400 text-xs">
              No questions found. Click &quot;Add New Question&quot; or use &quot;Bulk Upload&quot; to import.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {questions.map((q) => {
                const isChecked = selectedBatchIds.includes(q.id);
                const diff = q.difficulty || 'medium';
                return (
                  <div
                    key={q.id}
                    className={`p-3.5 space-y-2.5 transition ${isChecked ? 'bg-blue-50/40' : 'bg-white'}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center space-x-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelectQuestion(q.id)}
                          aria-label={`Select question ${q.question_id_code || q.id}`}
                          className="w-5 h-5 rounded text-blue-600 focus:ring-blue-500 cursor-pointer shrink-0"
                        />
                        <span className="font-mono font-bold text-slate-900 text-xs tabular-nums">
                          {q.question_id_code || String(q.id || '').slice(0, 6)}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span
                          className={`text-[11px] font-bold uppercase tracking-wider ${
                            diff === 'easy'
                              ? 'text-emerald-700'
                              : diff === 'hard'
                              ? 'text-rose-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {diff}
                        </span>
                      </div>

                      <div className="flex items-center space-x-2 shrink-0 text-[11px] tabular-nums">
                        <span className="font-semibold text-slate-500">
                          +{q.marks ?? 1} / -{q.negative_marks ?? 0.25}
                        </span>
                        <span className="text-slate-300">·</span>
                        {q.correct_answer ? (
                          <span className="font-bold text-emerald-700">Ans: {q.correct_answer}</span>
                        ) : (
                          <span className="font-bold text-rose-600">No Key</span>
                        )}
                      </div>
                    </div>

                    <div>
                      <div className="font-semibold text-slate-900 text-xs sm:text-sm line-clamp-2 leading-snug">
                        {q.question_en}
                      </div>
                      {q.question_hi && (
                        <div className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">{q.question_hi}</div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                      <span className="font-semibold text-blue-700">{q.subject_name || 'General'}</span>
                      {(q.topic_name || q.subtopic) && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span className="text-slate-600">{q.topic_name || q.subtopic}</span>
                        </>
                      )}
                      <span className="text-slate-300">·</span>
                      <span
                        className={`font-semibold ${
                          q.verification_status === 'admin_verified'
                            ? 'text-emerald-700'
                            : q.verification_status === 'ai_verified'
                            ? 'text-blue-700'
                            : q.verification_status === 'quarantined'
                            ? 'text-amber-700'
                            : q.verification_status === 'rejected'
                            ? 'text-rose-700'
                            : 'text-slate-500'
                        }`}
                      >
                        {(q.verification_status || 'unverified').replace('_', ' ')}
                      </span>
                      {(q.source_exam || q.pyq_exam) && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span className="font-medium text-slate-700 tabular-nums">
                            {q.source_exam || q.pyq_exam}
                            {q.source_year || q.pyq_year ? ` (${q.source_year || q.pyq_year})` : ''}
                          </span>
                        </>
                      )}
                    </div>

                    <div className="grid grid-cols-4 gap-1.5 pt-1 border-t border-slate-100">
                      {q.verification_status !== 'admin_verified' ? (
                        <button
                          type="button"
                          onClick={() => handleQuickVerify(q, 'admin_verified')}
                          className="min-h-[44px] rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 flex items-center justify-center space-x-1 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                          title="Mark Admin Verified"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          <span>Verify</span>
                        </button>
                      ) : (
                        <div className="min-h-[44px] rounded-xl bg-emerald-50/50 text-emerald-700 flex items-center justify-center text-[11px] font-bold whitespace-nowrap">
                          Verified
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => openPreviewModal(q)}
                        className="min-h-[44px] rounded-xl bg-slate-50 hover:bg-blue-50 text-blue-600 flex items-center justify-center space-x-1 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                        title="Student CBT Preview"
                      >
                        <Eye className="w-3.5 h-3.5 shrink-0" />
                        <span>View</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditModal(q)}
                        className="min-h-[44px] rounded-xl bg-slate-50 hover:bg-blue-50 text-slate-700 flex items-center justify-center space-x-1 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                        title="Edit Question"
                      >
                        <Edit2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(q)}
                        className="min-h-[44px] rounded-xl bg-slate-50 hover:bg-rose-50 text-rose-600 flex items-center justify-center space-x-1 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                        title="Delete Question"
                      >
                        <Trash2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Del</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-xs text-slate-700">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
              <tr>
                <th className="px-4 py-3.5 w-10 text-center">
                  <input
                    type="checkbox"
                    checked={selectedBatchIds.length === questions.length && questions.length > 0}
                    onChange={toggleSelectAll}
                    className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                    title="Select / Deselect all"
                  />
                </th>
                <th className="px-4 py-3.5">Code</th>
                <th className="px-6 py-3.5">Question Text</th>
                <th className="px-6 py-3.5">Subject / Topic</th>
                <th className="px-6 py-3.5">Difficulty</th>
                <th className="px-6 py-3.5">Answer</th>
                <th className="px-6 py-3.5">Marks</th>
                <th className="px-6 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-6 py-12 text-center text-slate-400">
                    Loading questions...
                  </td>
                </tr>
              ) : questions.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-6 py-12 text-center text-slate-400">
                    No questions found. Click &quot;Add New Question&quot; or use &quot;Bulk Upload&quot; to import.
                  </td>
                </tr>
              ) : (
                questions.map((q) => {
                  const isChecked = selectedBatchIds.includes(q.id);
                  const diff = q.difficulty || 'medium';
                  return (
                    <tr key={q.id} className={`hover:bg-slate-50/70 transition ${isChecked ? 'bg-indigo-50/40' : ''}`}>
                      <td className="px-4 py-4 w-10 text-center">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelectQuestion(q.id)}
                          className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                        />
                      </td>
                      <td className="px-4 py-4 font-mono font-bold text-slate-900">
                        {q.question_id_code || String(q.id || '').slice(0, 6)}
                      </td>
                      <td className="px-6 py-4 max-w-md">
                        <div className="font-semibold text-slate-900 line-clamp-2">{q.question_en}</div>
                        {q.question_hi && (
                          <div className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">{q.question_hi}</div>
                        )}
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1 text-[11px] text-slate-500">
                          <span className="font-medium text-slate-600">
                            {(q.source_type || 'legacy_unknown').replace('_', ' ')}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span
                            className={`font-semibold ${
                              q.verification_status === 'admin_verified'
                                ? 'text-emerald-700'
                                : q.verification_status === 'ai_verified'
                                ? 'text-blue-700'
                                : q.verification_status === 'quarantined'
                                ? 'text-amber-700'
                                : q.verification_status === 'rejected'
                                ? 'text-rose-700'
                                : 'text-slate-500'
                            }`}
                          >
                            {(q.verification_status || 'unverified').replace('_', ' ')}
                          </span>
                          {(q.source_exam || q.pyq_exam) && (
                            <>
                              <span className="text-slate-300">·</span>
                              <span className="font-semibold text-slate-700 tabular-nums">
                                {q.source_exam || q.pyq_exam}
                                {q.source_year || q.pyq_year ? ` (${q.source_year || q.pyq_year})` : ''}
                              </span>
                            </>
                          )}
                          {q.image_url && (
                            <>
                              <span className="text-slate-300">·</span>
                              <span className="inline-flex items-center space-x-1 font-semibold text-blue-700">
                                <ImageIcon className="w-3 h-3 text-blue-600 shrink-0" />
                                <span>Diagram</span>
                              </span>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <span className="font-semibold text-slate-800 block">{q.subject_name || 'General'}</span>
                        <span className="text-[11px] text-slate-400 block">{q.topic_name || q.subtopic || '-'}</span>
                      </td>
                      <td className="px-6 py-4">
                        <span
                          className={`text-[11px] font-bold uppercase tracking-wider ${
                            diff === 'easy'
                              ? 'text-emerald-700'
                              : diff === 'hard'
                              ? 'text-rose-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {diff}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        {q.correct_answer ? (
                          <span className="font-mono font-bold text-emerald-700 text-xs">
                            {q.correct_answer}
                          </span>
                        ) : (
                          <span className="text-rose-600 font-bold text-[11px]">Missing</span>
                        )}
                      </td>
                      <td className="px-6 py-4 tabular-nums">
                        <span className="font-bold text-slate-800">+{q.marks ?? 1}</span>
                        <span className="text-slate-400 text-[10px] block">-{q.negative_marks ?? 0.25}</span>
                      </td>
                      <td className="px-6 py-4 text-right space-x-1">
                        {q.verification_status !== 'admin_verified' && (
                          <button
                            type="button"
                            onClick={() => handleQuickVerify(q, 'admin_verified')}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 cursor-pointer"
                            title="Mark Admin Verified"
                          >
                            <CheckCircle2 className="w-4 h-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openPreviewModal(q)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                          title="Student CBT Preview"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(q)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 cursor-pointer"
                          title="Edit Question"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(q)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                          title="Delete Question"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showFormModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4">
          <div className="bg-white rounded-2xl max-w-4xl w-full border border-slate-200 shadow-2xl p-4 sm:p-6 pb-safe max-h-[92dvh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-100">
              <h3 className="font-bold text-sm sm:text-base text-slate-900">
                {isEditing ? `Edit Question (${qCode})` : 'Add New Question'}
              </h3>
              <button
                type="button"
                onClick={() => setShowFormModal(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-slate-700 active:bg-slate-100 rounded-xl transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && (
              <div className="mb-4 p-2.5 rounded-lg bg-rose-50 text-rose-700 text-xs font-medium">{formError}</div>
            )}

            <form onSubmit={handleSaveQuestion} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 bg-slate-50 p-3.5 rounded-xl border border-slate-200 text-xs">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Question Code *</label>
                  <input
                    type="text"
                    required
                    value={qCode}
                    onChange={(e) => setQCode(e.target.value)}
                    className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-mono bg-white"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Subject *</label>
                  <select
                    required
                    value={subjectId}
                    onChange={(e) => {
                      setSubjectId(e.target.value);
                      setTopicId('');
                    }}
                    className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                  >
                    {subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Topic</label>
                  <select
                    value={topicId}
                    onChange={(e) => setTopicId(e.target.value)}
                    className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                  >
                    <option value="">-- General Topic --</option>
                    {availableTopicsForSubject.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Difficulty</label>
                  <select
                    value={difficulty}
                    onChange={(e) => setDifficulty(e.target.value as 'easy' | 'medium' | 'hard')}
                    className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                  >
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 bg-slate-50 p-3.5 rounded-xl border border-slate-200 text-xs">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Source Type</label>
                  <select
                    value={sourceType}
                    onChange={(e) => setSourceType(e.target.value as any)}
                    className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                  >
                    <option value="manual">Manual</option>
                    <option value="official_pyq">Official PYQ</option>
                    <option value="ai_generated">AI Generated</option>
                    <option value="ai_variant">AI Variant</option>
                    <option value="legacy_unknown">Legacy Unknown</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Verification</label>
                  <select
                    value={verificationStatus}
                    onChange={(e) => setVerificationStatus(e.target.value as any)}
                    className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                  >
                    <option value="unverified">Unverified</option>
                    <option value="quarantined">Quarantined</option>
                    <option value="ai_verified">AI Verified</option>
                    <option value="admin_verified">Admin Verified</option>
                    <option value="rejected">Rejected</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Source Exam</label>
                  <input
                    type="text"
                    value={sourceExam}
                    onChange={(e) => setSourceExam(e.target.value)}
                    placeholder="e.g. SSC CGL"
                    className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Source Year</label>
                  <input
                    type="number"
                    value={sourceYear}
                    onChange={(e) => setSourceYear(e.target.value)}
                    placeholder="e.g. 2023"
                    className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Subtopic</label>
                  <input
                    type="text"
                    value={subtopic}
                    onChange={(e) => setSubtopic(e.target.value)}
                    placeholder="Optional subtopic"
                    className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Source Page</label>
                  <input
                    type="number"
                    value={sourcePage}
                    onChange={(e) => setSourcePage(e.target.value)}
                    placeholder="Page #"
                    className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">Question Text (English)</label>
                  <textarea
                    rows={3}
                    value={qEn}
                    onChange={(e) => setQEn(e.target.value)}
                    placeholder="Enter question statement in English (optional if diagram-only)..."
                    className="w-full p-2.5 border border-slate-300 rounded-xl text-sm sm:text-xs focus:ring-2 focus:ring-indigo-500 outline-hidden"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">
                    Question Text (Hindi Translation) <span className="text-slate-400 font-normal">(Optional)</span>
                  </label>
                  <textarea
                    rows={3}
                    value={qHi}
                    onChange={(e) => setQHi(e.target.value)}
                    placeholder="Enter Hindi translation (optional)..."
                    className="w-full p-2.5 border border-slate-300 rounded-xl text-sm sm:text-xs focus:ring-2 focus:ring-indigo-500 outline-hidden"
                  />
                </div>
              </div>

              <div className="space-y-3 bg-slate-50/70 p-4 rounded-xl border border-slate-200">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                    Answer Options (Text &amp;/or Option Images)
                  </h4>
                  <span className="text-[11px] text-slate-500">Leave option text blank if image-only</span>
                </div>

                {[
                  { key: 'A' as const, en: optAEn, setEn: setOptAEn, hi: optAHi, setHi: setOptAHi, img: optAImageUrl, setImg: setOptAImageUrl },
                  { key: 'B' as const, en: optBEn, setEn: setOptBEn, hi: optBHi, setHi: setOptBHi, img: optBImageUrl, setImg: setOptBImageUrl },
                  { key: 'C' as const, en: optCEn, setEn: setOptCEn, hi: optCHi, setHi: setOptCHi, img: optCImageUrl, setImg: setOptCImageUrl },
                  { key: 'D' as const, en: optDEn, setEn: setOptDEn, hi: optDHi, setHi: setOptDHi, img: optDImageUrl, setImg: setOptDImageUrl },
                ].map((opt) => {
                  const isImgOpen = inlineOptImageLetter === opt.key || Boolean(opt.img);
                  const selectedSubjectName = subjects.find((s) => s.id === subjectId)?.name;
                  const activeExamName = sourceExam.trim() || undefined;
                  return (
                    <div key={opt.key} className="bg-white p-3 rounded-xl border border-slate-200 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-800">Option {opt.key}</span>
                        <button
                          type="button"
                          onClick={() => setInlineOptImageLetter(inlineOptImageLetter === opt.key ? null : opt.key)}
                          className={`inline-flex items-center space-x-1 px-2 py-0.5 rounded-md border text-[10px] font-bold cursor-pointer ${
                            opt.img
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                              : 'bg-slate-50 border-indigo-200 text-indigo-700 hover:bg-indigo-50'
                          }`}
                        >
                          <ImageIcon className="w-3 h-3" />
                          <span>{opt.img ? 'Image Added' : isImgOpen ? 'Hide Image' : '+ Option Image'}</span>
                        </button>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-center">
                        <div className="relative">
                          <span className="w-6 h-6 rounded-md bg-slate-200 font-bold text-xs flex items-center justify-center absolute left-2 top-2.5 text-slate-700">
                            {opt.key}
                          </span>
                          <input
                            type="text"
                            placeholder={`Option ${opt.key} English (optional if image uploaded)`}
                            value={opt.en}
                            onChange={(e) => opt.setEn(e.target.value)}
                            className="w-full min-h-[44px] pl-10 pr-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                          />
                        </div>
                        <div>
                          <input
                            type="text"
                            placeholder={`Option ${opt.key} (Hindi translation)`}
                            value={opt.hi}
                            onChange={(e) => opt.setHi(e.target.value)}
                            className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs bg-white"
                          />
                        </div>
                      </div>
                      {isImgOpen && (
                        <DriveImageUploader
                          compact
                          label={`Option ${opt.key} Diagram / Image (Image-only option supported)`}
                          value={opt.img}
                          onChange={opt.setImg}
                          examName={activeExamName}
                          subjectName={selectedSubjectName}
                        />
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-white p-3 border border-slate-200 rounded-xl text-xs">
                <div>
                  <label className="block font-bold text-slate-800 mb-1">Correct Answer *</label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(['A', 'B', 'C', 'D'] as const).map((letter) => (
                      <button
                        key={letter}
                        type="button"
                        onClick={() => setCorrectAnswer(letter)}
                        className={`min-h-[44px] py-1.5 rounded-xl font-bold border transition cursor-pointer ${
                          correctAnswer === letter
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'border-slate-300 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {letter}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-800 mb-1">Marks (+)</label>
                  <input
                    type="number"
                    step="0.25"
                    required
                    value={marks}
                    onChange={(e) => setMarks(e.target.value)}
                    className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-800 mb-1">Negative Penalty (-)</label>
                  <input
                    type="number"
                    step="0.05"
                    required
                    value={negativeMarks}
                    onChange={(e) => setNegativeMarks(e.target.value)}
                    className="w-full min-h-[44px] px-2.5 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">Explanation / Solution Guide</label>
                <textarea
                  rows={2}
                  value={explanation}
                  onChange={(e) => setExplanation(e.target.value)}
                  placeholder="Provide step-by-step reasoning shown to students after test completion..."
                  className="w-full p-2.5 border border-slate-300 rounded-xl text-sm sm:text-xs focus:ring-2 focus:ring-indigo-500 outline-hidden"
                />
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-4">
                {(() => {
                  const selectedSubjectName = subjects.find((s) => s.id === subjectId)?.name;
                  const activeExamName = sourceExam.trim() || undefined;
                  return (
                    <>
                      <DriveImageUploader
                        label="Question Diagram / Image (Auto-Save to Gmail Drive)"
                        value={imageUrl}
                        onChange={setImageUrl}
                        examName={activeExamName}
                        subjectName={selectedSubjectName}
                      />

                      <div className="pt-2 border-t border-slate-200">
                        <button
                          type="button"
                          onClick={() => setShowOptionImages(!showOptionImages)}
                          className="w-full min-h-[44px] py-2.5 px-3 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold flex items-center justify-between transition cursor-pointer"
                        >
                          <span className="flex items-center space-x-2">
                            <ImageIcon className="w-4 h-4 text-indigo-600 shrink-0" />
                            <span className="text-left">Option Choice Diagrams (A, B, C, D)</span>
                          </span>
                          {showOptionImages ? (
                            <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                          )}
                        </button>

                        {showOptionImages && (
                          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-4 p-3.5 bg-white border border-slate-200 rounded-xl animate-in fade-in duration-150">
                            <DriveImageUploader label="Option A Diagram" value={optAImageUrl} onChange={setOptAImageUrl} compact examName={activeExamName} subjectName={selectedSubjectName} />
                            <DriveImageUploader label="Option B Diagram" value={optBImageUrl} onChange={setOptBImageUrl} compact examName={activeExamName} subjectName={selectedSubjectName} />
                            <DriveImageUploader label="Option C Diagram" value={optCImageUrl} onChange={setOptCImageUrl} compact examName={activeExamName} subjectName={selectedSubjectName} />
                            <DriveImageUploader label="Option D Diagram" value={optDImageUrl} onChange={setOptDImageUrl} compact examName={activeExamName} subjectName={selectedSubjectName} />
                          </div>
                        )}
                      </div>
                    </>
                  );
                })()}
              </div>

              <div className="pt-4 border-t border-slate-100 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowFormModal(false)}
                  className="min-h-[44px] px-4 py-2.5 border border-slate-300 rounded-xl text-xs font-bold text-slate-700 hover:bg-slate-50 active:bg-slate-100 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[44px] px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 active:scale-[0.98] text-white text-xs font-bold rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : isEditing ? 'Update Question' : 'Add to Bank'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showPreviewModal && selectedQuestion && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full border border-slate-200 shadow-2xl p-4 sm:p-6 pb-safe max-h-[92dvh] overflow-y-auto">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-4 border-b border-slate-100">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold px-2 py-0.5 rounded bg-blue-100 text-blue-800">
                  Student CBT Preview
                </span>
                <span className="text-xs text-slate-400 font-mono">
                  {selectedQuestion.question_id_code}
                </span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                  {selectedQuestion.source_type || 'legacy_unknown'}
                </span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                  {selectedQuestion.verification_status || 'unverified'}
                </span>
              </div>

              <div className="flex items-center space-x-2">
                <div className="flex items-center bg-slate-100 rounded-lg p-0.5 border border-slate-200 text-xs">
                  <button
                    type="button"
                    onClick={() => setPreviewLanguage('en')}
                    className={`px-2 py-1 rounded font-bold transition cursor-pointer ${
                      previewLanguage === 'en' ? 'bg-white shadow-2xs text-blue-700' : 'text-slate-500'
                    }`}
                  >
                    English
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewLanguage('hi')}
                    className={`px-2 py-1 rounded font-bold transition cursor-pointer ${
                      previewLanguage === 'hi' ? 'bg-white shadow-2xs text-blue-700' : 'text-slate-500'
                    }`}
                  >
                    Hindi
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setShowPreviewModal(false)}
                  className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="mb-5">
              <div className="text-sm font-bold text-slate-900 leading-relaxed">
                {previewLanguage === 'hi' && selectedQuestion.question_hi?.trim()
                  ? selectedQuestion.question_hi
                  : selectedQuestion.question_en}
              </div>
              {selectedQuestion.image_url && (
                <div className="mt-3 p-2 bg-slate-50 border border-slate-200 rounded-xl max-w-md">
                  <SafeImage
                    src={selectedQuestion.image_url}
                    alt="Question Diagram"
                    className="max-h-52 object-contain rounded-lg"
                    fallbackLabel="Diagram unavailable"
                    showEnlargeIcon
                  />
                </div>
              )}
              {selectedQuestion.supporting_images && selectedQuestion.supporting_images.length > 0 && (
                <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-w-lg">
                  {selectedQuestion.supporting_images.map((supUrl, sIdx) => (
                    <div key={sIdx} className="p-2 bg-slate-50 border border-slate-200 rounded-xl flex justify-center">
                      <SafeImage
                        src={supUrl}
                        alt={`Supporting Diagram ${sIdx + 1}`}
                        className="max-h-40 object-contain rounded-lg"
                        fallbackLabel={`Figure ${sIdx + 1} unavailable`}
                        showEnlargeIcon
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2.5 mb-5">
              {(['A', 'B', 'C', 'D'] as const).map((letter) => {
                const isCorrect = selectedQuestion.correct_answer === letter;
                const optKey = letter.toLowerCase();
                let optText = (selectedQuestion as any)[`option_${optKey}_en`];
                if (previewLanguage === 'hi') {
                  const hi = (selectedQuestion as any)[`option_${optKey}_hi`];
                  if (hi && hi.trim()) optText = hi;
                }
                const optImg = (selectedQuestion as any)[`option_${optKey}_image_url`];

                return (
                  <div
                    key={letter}
                    className={`p-3 rounded-xl border flex flex-wrap sm:flex-nowrap items-start justify-between gap-2 text-xs sm:text-sm ${
                      isCorrect
                        ? 'border-emerald-500 bg-emerald-50/60 text-emerald-950 font-semibold'
                        : 'border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    <div className="flex items-start space-x-3 flex-1 min-w-0">
                      <span className="w-6 h-6 rounded-full border border-current flex items-center justify-center font-bold text-xs shrink-0 mt-0.5">
                        {letter}
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="break-words">{optText}</div>
                        {optImg && (
                          <div className="mt-2">
                            <SafeImage
                              src={optImg}
                              alt={`Option ${letter} Diagram`}
                              className="max-h-24 object-contain rounded border border-slate-200 bg-white p-1"
                              fallbackLabel={`Option ${letter} diagram`}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                    {isCorrect && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-600 text-white uppercase shrink-0 ml-0 sm:ml-2">
                        Correct Answer Key
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {(selectedQuestion.explanation || selectedQuestion.explanation_en || selectedQuestion.explanation_hi) && (
              <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-900 mb-4">
                <strong>Solution Explanation:</strong>{' '}
                {previewLanguage === 'hi' && selectedQuestion.explanation_hi?.trim()
                  ? selectedQuestion.explanation_hi
                  : selectedQuestion.explanation || selectedQuestion.explanation_en || selectedQuestion.explanation_hi}
              </div>
            )}

            <div className="text-right">
              <button
                type="button"
                onClick={() => setShowPreviewModal(false)}
                className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-slate-800 text-white text-xs font-bold rounded-xl cursor-pointer"
              >
                Close Preview
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={Boolean(questionToDelete)}
        title="Delete Question"
        message={`Are you sure you want to permanently delete question "${
          questionToDelete?.question_id_code || ''
        }"? This will remove it from all tests and records.`}
        confirmText="Yes, Delete Question"
        loading={isDeleting}
        onConfirm={confirmDeleteQuestion}
        onCancel={() => setQuestionToDelete(null)}
      />

      <ConfirmModal
        isOpen={showBatchDeleteModal}
        title="Delete Selected Questions"
        message={`Are you sure you want to permanently delete ${selectedBatchIds.length} selected question(s)? This action cannot be undone.`}
        confirmText={`Yes, Delete ${selectedBatchIds.length} Questions`}
        loading={isDeleting}
        onConfirm={confirmBatchDelete}
        onCancel={() => setShowBatchDeleteModal(false)}
      />
    </div>
  );
};
