import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import { getGoogleAccessToken } from '../../lib/googleAuth';
import { Exam, ExamResult } from '../../types';
import { ConfirmModal } from '../common/ConfirmModal';
import { OfficialResultMarksheetModal } from '../common/OfficialResultMarksheetModal';
import {
  Award,
  Search,
  Download,
  RotateCcw,
  FileText,
  X,
  CheckCircle2,
  Eye,
  Lock,
  Unlock,
  AlertCircle,
  Sparkles,
  ExternalLink,
  Mail
} from 'lucide-react';

const WhatsAppIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor">
    <path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z" />
  </svg>
);

export const AdminResults: React.FC = () => {
  const [exams, setExams] = useState<Exam[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string>('all');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | 'published' | 'withheld'>('all');
  const [results, setResults] = useState<ExamResult[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [bulkLoading, setBulkLoading] = useState(false);
  const [pendingBulkPublish, setPendingBulkPublish] = useState<boolean | null>(null);
  const [sendingEmailId, setSendingEmailId] = useState<string | null>(null);
  const [allowingReattemptAttemptId, setAllowingReattemptAttemptId] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<{ type: 'success' | 'info' | 'error'; message: string } | null>(null);
  const [actionLink, setActionLink] = useState<{ label: string; url: string; description: string } | null>(null);

  const [selectedAttemptId, setSelectedAttemptId] = useState<string | null>(null);
  const [detailedScorecard, setDetailedScorecard] = useState<any | null>(null);

  const handleAllowCandidateReattempt = async (attemptId: string, studentName: string) => {
    setAllowingReattemptAttemptId(attemptId);
    try {
      const res = await api.allowStudentReattempt(attemptId);
      setToastMessage({
        type: 'success',
        message: res.message || `Re-attempt granted for ${studentName}.`
      });
    } catch (err: any) {
      setToastMessage({
        type: 'error',
        message: err.message || 'Failed to grant re-attempt'
      });
    } finally {
      setAllowingReattemptAttemptId(null);
    }
  };

  useEffect(() => {
    loadExams();
    const handleCloudHydrated = () => {
      void loadExams();
      void loadResults();
    };
    window.addEventListener('pariksha:cloud-hydrated', handleCloudHydrated);
    return () => {
      window.removeEventListener('pariksha:cloud-hydrated', handleCloudHydrated);
    };
  }, []);

  useEffect(() => {
    loadResults();
  }, [selectedExamId]);

  useEffect(() => {
    if (toastMessage) {
      const timer = setTimeout(() => setToastMessage(null), 4500);
      return () => clearTimeout(timer);
    }
  }, [toastMessage]);

  const loadExams = async () => {
    try {
      const all = await api.getExams({ role: 'admin' });
      setExams(all);
    } catch (err) {
      console.error(err);
    }
  };

  const loadResults = async () => {
    setLoading(true);
    try {
      const data = await api.getAdminResults({
        exam_id: selectedExamId !== 'all' ? selectedExamId : undefined
      });
      setResults(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleTogglePublish = async (result: ExamResult) => {
    setTogglingId(result.id);
    try {
      const res = await api.togglePublishResult(result.id);
      setResults((prev) =>
        prev.map((r) => (r.id === result.id ? { ...r, is_published: res.is_published } : r))
      );

      if (detailedScorecard && detailedScorecard.result?.id === result.id) {
        setDetailedScorecard({
          ...detailedScorecard,
          result: { ...detailedScorecard.result, is_published: res.is_published }
        });
      }

      setToastMessage({
        type: 'success',
        message:
          res.is_published === 1
            ? `Score for ${result.student_name} is now published and visible to the student!`
            : `Score for ${result.student_name} is now withheld and hidden from the student.`
      });
    } catch (err: any) {
      setToastMessage({
        type: 'error',
        message: err.message || 'Failed to toggle score visibility'
      });
    } finally {
      setTogglingId(null);
    }
  };

  const confirmBulkPublish = async () => {
    if (pendingBulkPublish === null) return;
    const publish = pendingBulkPublish;
    setPendingBulkPublish(null);
    setBulkLoading(true);

    try {
      const res = await api.publishExamResults(selectedExamId, publish);
      const targetVal = publish ? 1 : 0;
      setResults((prev) =>
        prev.map((r) => {
          if (selectedExamId === 'all' || r.exam_id === selectedExamId) {
            return { ...r, is_published: targetVal, results_published: targetVal };
          }
          return r;
        })
      );

      setToastMessage({
        type: 'success',
        message: res.message || `Scores successfully ${publish ? 'published' : 'withheld'}.`
      });
    } catch (err: any) {
      setToastMessage({
        type: 'error',
        message: err.message || 'Bulk operation failed'
      });
    } finally {
      setBulkLoading(false);
    }
  };

  const handleExportCSV = () => {
    if (results.length === 0) return;

    const headers = [
      'Rank',
      'Roll Number',
      'Candidate Name',
      'Exam Name',
      'Total Questions',
      'Max Marks',
      'Attempted',
      'Correct',
      'Wrong',
      'Unanswered',
      'Marks Obtained',
      'Negative Deducted',
      'Final Score',
      'Percentage',
      'Accuracy',
      'Time Taken (Mins)',
      'Candidate Visibility',
      'Submission Date'
    ];

    const rows = results.map((r) => [
      r.rank,
      `"${r.roll_number}"`,
      `"${r.student_name}"`,
      `"${r.exam_name}"`,
      r.total_questions,
      r.total_marks || r.total_questions,
      r.attempted,
      r.correct,
      r.wrong,
      r.unanswered,
      r.marks_obtained,
      r.negative_marks_deducted,
      r.final_score,
      `${r.percentage}%`,
      `${r.accuracy}%`,
      (Number(r.time_taken_seconds || 0) / 60).toFixed(1),
      r.is_published === 0 ? 'Withheld (Hidden)' : 'Published (Visible)',
      `"${r.created_at && !Number.isNaN(new Date(r.created_at).getTime()) ? new Date(r.created_at).toLocaleString() : 'N/A'}"`
    ]);

    const csvContent = [headers.join(','), ...rows.map((row) => row.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `cbt_exam_results_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleSendWhatsApp = (result: ExamResult) => {
    const portalUrl = window.location.origin;
    const rawMobile = (result.student_mobile || (result as any).mobile || '').replace(/[^0-9]/g, '');
    const phone = rawMobile.length === 10 ? `91${rawMobile}` : rawMobile;
    const maxMarks = result.total_marks || result.total_questions;

    const message = `*BEGUSARAI DIGITAL CENTER - OFFICIAL CBT EXAMINATION STATEMENT OF MARKS*

Dear *${result.student_name}* (Roll No: *${result.roll_number}*),
Your official performance scorecard for *${result.exam_name}* has been verified and released!

*Result Performance Summary:*
• Candidate Name: *${result.student_name}*
• Roll Number: *${result.roll_number}*
• Final Score: *${result.final_score} / ${maxMarks}*
• Percentage: *${result.percentage}%*
• Accuracy: *${result.accuracy}%*
• Center Merit Standing: *Rank #${result.rank}*
• Correct / Wrong: *+${result.correct} / -${result.wrong}*
• Submission Date: *${result.created_at && !Number.isNaN(new Date(result.created_at).getTime()) ? new Date(result.created_at).toLocaleDateString() : 'N/A'}*

*Download / Print Official Marksheet:*
${portalUrl}

Best regards,
*Controller of Examinations*
Begusarai Digital Center`;

    const encoded = encodeURIComponent(message);
    const waUrl = phone
      ? `https://wa.me/${phone}?text=${encoded}`
      : `https://api.whatsapp.com/send?text=${encoded}`;

    setActionLink({
      label: `Open WhatsApp for ${result.student_name}`,
      url: waUrl,
      description: 'Click below to launch WhatsApp Web with this candidate’s pre-filled scorecard summary.'
    });
  };

  const buildGmailComposeUrl = (rItem: ExamResult | undefined, targetEmail: string) => {
    const portalUrl = window.location.origin;
    const maxMarks = rItem?.total_marks || rItem?.total_questions || 0;
    const subject = encodeURIComponent(
      `Official CBT Result Scorecard: ${rItem?.exam_name || 'Exam'} - ${rItem?.student_name || 'Candidate'}`
    );
    const body = encodeURIComponent(
      `Dear ${rItem?.student_name || 'Candidate'},\n\nYour official CBT examination scorecard for "${
        rItem?.exam_name || 'Examination'
      }" has been released.\n\nRoll Number: ${rItem?.roll_number}\nScore: ${rItem?.final_score} / ${maxMarks}\nPercentage: ${
        rItem?.percentage
      }%\nAccuracy: ${rItem?.accuracy}%\nMerit Standing: Rank #${
        rItem?.rank
      }\n\nDownload / Print your official marksheet at:\n${portalUrl}\n\nBegusarai Digital Center`
    );
    return `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(targetEmail)}&su=${subject}&body=${body}`;
  };

  const handleSendEmail = async (resultId: string, studentEmail?: string) => {
    setSendingEmailId(resultId);
    const rItem = results.find((r) => r.id === resultId);
    const targetEmail = rItem?.student_email || (rItem as any)?.email || studentEmail;

    try {
      const googleToken = await getGoogleAccessToken();
      const res = await api.sendResultEmail(resultId, googleToken || undefined);
      if (res.sent) {
        setToastMessage({
          type: 'success',
          message: res.message || `Official scorecard delivered to ${res.recipient || targetEmail}!`
        });
      } else if (targetEmail) {
        setActionLink({
          label: `Open Gmail Compose for ${targetEmail}`,
          url: buildGmailComposeUrl(rItem, targetEmail),
          description: res.message || 'SMTP/OAuth direct send is not configured yet. Use Gmail Compose below:'
        });
      } else {
        setToastMessage({
          type: 'info',
          message: res.message || 'Scorecard prepared.'
        });
      }
    } catch {
      if (targetEmail) {
        setActionLink({
          label: `Open Gmail Compose for ${targetEmail}`,
          url: buildGmailComposeUrl(rItem, targetEmail),
          description: 'Direct email delivery failed. Click below to open pre-filled Gmail Compose:'
        });
      } else {
        setToastMessage({
          type: 'error',
          message: 'Student does not have an email address specified.'
        });
      }
    } finally {
      setSendingEmailId(null);
    }
  };

  const openScorecardModal = async (attemptId: string) => {
    setSelectedAttemptId(attemptId);
    try {
      const data = await api.getAttemptResult(attemptId, 'admin');
      setDetailedScorecard(data);
    } catch (err: any) {
      setToastMessage({
        type: 'error',
        message: err.message || 'Failed to load scorecard details'
      });
    }
  };

  const filteredResults = results.filter((r) => {
    const term = search.toLowerCase();
    const matchesSearch =
      (r.student_name || '').toLowerCase().includes(term) ||
      (r.roll_number || '').toLowerCase().includes(term) ||
      (r.exam_name || '').toLowerCase().includes(term) ||
      (r.student_email || (r as any).email || '').toLowerCase().includes(term);

    const isPublished = r.is_published !== 0;
    if (visibilityFilter === 'published' && !isPublished) return false;
    if (visibilityFilter === 'withheld' && isPublished) return false;

    return matchesSearch;
  });

  const totalSubmissions = results.length;
  const publishedCount = results.filter((r) => r.is_published !== 0).length;
  const withheldCount = results.filter((r) => r.is_published === 0).length;
  const topScore = results.length > 0 ? Math.max(...results.map((r) => Number(r.final_score) || 0)) : 0;
  const avgPercentage =
    results.length > 0
      ? (results.reduce((acc, r) => acc + (Number(r.percentage) || 0), 0) / results.length).toFixed(1)
      : '0';

  const bulkTargetExamName =
    selectedExamId === 'all'
      ? 'all examinations'
      : exams.find((e) => e.id === selectedExamId)?.name || 'selected exam';

  return (
    <div className="p-3.5 sm:p-6 lg:p-8 space-y-5 sm:space-y-6">
      {toastMessage && (
        <div
          className={`fixed top-20 left-3 right-3 sm:left-auto sm:right-6 z-50 max-w-md p-4 rounded-xl shadow-xl border flex items-center space-x-3 transition animate-in fade-in slide-in-from-top-4 ${
            toastMessage.type === 'success'
              ? 'bg-emerald-900/95 text-emerald-100 border-emerald-700'
              : toastMessage.type === 'error'
              ? 'bg-rose-900/95 text-rose-100 border-rose-700'
              : 'bg-slate-900/95 text-slate-100 border-slate-700'
          }`}
        >
          {toastMessage.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-300 shrink-0" />
          ) : (
            <AlertCircle className="w-5 h-5 text-rose-300 shrink-0" />
          )}
          <span className="text-xs font-semibold flex-1">{toastMessage.message}</span>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            className="text-white/70 hover:text-white p-1 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {actionLink && (
        <div className="p-4 rounded-2xl bg-indigo-50 border border-indigo-200 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="space-y-0.5">
            <div className="font-bold text-indigo-950">Direct Dispatch Ready</div>
            <div className="text-indigo-700">{actionLink.description}</div>
          </div>
          <div className="flex items-center space-x-2">
            <a
              href={actionLink.url}
              target="_blank"
              rel="noopener noreferrer"
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold flex items-center space-x-1.5 transition"
            >
              <span>{actionLink.label}</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
            <button
              type="button"
              onClick={() => setActionLink(null)}
              className="p-2 text-indigo-500 hover:text-indigo-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-[11px] font-mono font-bold uppercase tracking-wider text-blue-700">
            Examiner Scorecard Control
          </div>
          <h1 className="text-2xl sm:text-[28px] font-display font-extrabold text-slate-900 tracking-tight mt-0.5">
            Student Exam Scores & Result Control
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Review student exam submissions, audit answer sheets, and control when scores are revealed or hidden from candidates.
          </p>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <button
            type="button"
            onClick={handleExportCSV}
            disabled={results.length === 0}
            className="min-h-[44px] flex-1 sm:flex-initial justify-center px-3.5 py-2.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold rounded-xl shadow-2xs flex items-center space-x-1.5 transition disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
            title="Download CSV spreadsheet of all scores"
          >
            <Download className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>Export CSV</span>
          </button>

          <button
            type="button"
            onClick={loadResults}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center p-2.5 border border-slate-200 bg-white rounded-xl hover:bg-slate-50 text-slate-600 transition cursor-pointer shrink-0"
            title="Reload latest records"
            aria-label="Reload latest records"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 tabular-nums items-stretch">
        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-2xs flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Total Evaluated</span>
            <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <FileText className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2.5 flex items-baseline space-x-2">
            <span className="text-2xl font-display font-extrabold text-slate-900">{totalSubmissions}</span>
            <span className="text-[11px] text-slate-400">submissions</span>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-2xs flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-emerald-700 uppercase tracking-wider">Visible</span>
            <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <Eye className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2.5 flex items-baseline space-x-2">
            <span className="text-2xl font-display font-extrabold text-emerald-700">{publishedCount}</span>
            <span className="text-[11px] text-emerald-600 font-semibold">Published</span>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-2xs flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-amber-700 uppercase tracking-wider">Withheld</span>
            <div className="w-8 h-8 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
              <Lock className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2.5 flex items-baseline space-x-2">
            <span className="text-2xl font-display font-extrabold text-amber-700">{withheldCount}</span>
            <span className="text-[11px] text-amber-600 font-semibold">Hidden</span>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-2xs flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-indigo-600 uppercase tracking-wider">Top Score</span>
            <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
              <Award className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2.5 flex flex-wrap items-baseline gap-x-1.5">
            <span className="text-2xl font-display font-extrabold text-slate-900">{topScore}</span>
            <span className="text-[11px] text-slate-400">({avgPercentage}% avg)</span>
          </div>
        </div>
      </div>

      <div className="bg-[#0F172A] bg-arch-grid border border-slate-800 p-4 sm:p-5 rounded-2xl text-white shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center space-x-2">
            <Sparkles className="w-4 h-4 text-blue-400 shrink-0" />
            <h3 className="font-display font-bold text-sm text-white">Student Score Visibility Master Control</h3>
          </div>
          <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
            Choose whether candidates can view their marks, percentage, rank, and answer solutions on their student portal. You can release or withhold scores in bulk or individually below.
          </p>
        </div>

        <div className="grid grid-cols-1 xs:grid-cols-2 sm:flex items-center gap-2.5 w-full lg:w-auto shrink-0">
          <button
            type="button"
            disabled={bulkLoading || results.length === 0}
            onClick={() => setPendingBulkPublish(true)}
            className="min-h-[44px] justify-center px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center space-x-2 shadow-xs transition disabled:opacity-40 cursor-pointer whitespace-nowrap"
          >
            <Unlock className="w-4 h-4 shrink-0" />
            <span>Publish All Scores</span>
          </button>

          <button
            type="button"
            disabled={bulkLoading || results.length === 0}
            onClick={() => setPendingBulkPublish(false)}
            className="min-h-[44px] justify-center px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 text-xs font-bold flex items-center space-x-2 transition disabled:opacity-40 cursor-pointer whitespace-nowrap"
          >
            <Lock className="w-4 h-4 text-amber-400 shrink-0" />
            <span>Withhold All Scores</span>
          </button>
        </div>
      </div>

      <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200 shadow-2xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center space-x-2 w-full sm:w-auto sm:flex-1 sm:min-w-[240px] min-w-0 max-w-md">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3.5 sm:top-3" />
            <input
              type="text"
              placeholder="Search candidate name, roll no, or email..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full min-h-[44px] pl-9 pr-3 py-2 text-sm sm:text-xs border border-slate-300 rounded-xl focus:outline-indigo-500 bg-slate-50/50"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 xs:grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 text-xs w-full sm:w-auto">
          <select
            value={selectedExamId}
            onChange={(e) => setSelectedExamId(e.target.value)}
            aria-label="Filter results by examination"
            className="min-h-[44px] min-w-0 max-w-full px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-medium bg-white focus:outline-indigo-500"
          >
            <option value="all">All Examinations ({exams.length})</option>
            {exams.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>

          <select
            value={visibilityFilter}
            onChange={(e) => setVisibilityFilter(e.target.value as 'all' | 'published' | 'withheld')}
            aria-label="Filter results by visibility"
            className="min-h-[44px] min-w-0 max-w-full px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-medium bg-white focus:outline-indigo-500"
          >
            <option value="all">All Statuses ({results.length})</option>
            <option value="published">Visible ({publishedCount})</option>
            <option value="withheld">Withheld ({withheldCount})</option>
          </select>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="md:hidden">
          {loading ? (
            <div className="px-4 py-14 text-center text-slate-400">
              <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mb-2" />
              <p className="font-semibold text-xs text-slate-500">Loading student scores and submissions...</p>
            </div>
          ) : filteredResults.length === 0 ? (
            <div className="px-4 py-14 text-center text-slate-400">
              <AlertCircle className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="font-bold text-slate-600 text-xs">No student exam attempts found</p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {search ? 'Try clearing your search query.' : 'Students who complete an examination will appear here.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredResults.map((r) => {
                const isPublished = r.is_published !== 0;
                const isToggling = togglingId === r.id;
                const maxMarks = r.total_marks || r.total_questions;
                const candidateEmail = r.student_email || (r as any).email;

                return (
                  <div key={r.id} className="p-3.5 space-y-3 bg-white">
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center space-x-2">
                          <span className="font-mono font-extrabold text-xs text-blue-700 tabular-nums shrink-0">
                            #{r.rank}
                          </span>
                          <span className="font-bold text-slate-900 text-sm leading-tight truncate">
                            {r.student_name}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 flex flex-wrap items-center gap-x-1.5 mt-0.5 tabular-nums">
                          <span className="text-slate-700 font-semibold">{r.roll_number}</span>
                          {candidateEmail && (
                            <>
                              <span className="text-slate-300">·</span>
                              <span className="text-slate-400 truncate max-w-[180px]">{candidateEmail}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={isToggling}
                        onClick={() => handleTogglePublish(r)}
                        className={`min-h-[44px] px-2.5 py-1.5 rounded-xl font-bold text-[11px] flex items-center space-x-1 transition cursor-pointer shrink-0 whitespace-nowrap border ${
                          isPublished
                            ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-300'
                            : 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-300'
                        }`}
                      >
                        {isToggling ? (
                          <div className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                        ) : isPublished ? (
                          <>
                            <Eye className="w-3.5 h-3.5 text-emerald-600" />
                            <span>Visible</span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-3.5 h-3.5 text-amber-600" />
                            <span>Hidden</span>
                          </>
                        )}
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                      <span className="font-bold text-slate-800 truncate">{r.exam_name}</span>
                      <span className="text-[10px] text-slate-400 tabular-nums">
                        {r.created_at && !Number.isNaN(new Date(r.created_at).getTime())
                          ? new Date(r.created_at).toLocaleString([], {
                              dateStyle: 'medium',
                              timeStyle: 'short'
                            })
                          : 'N/A'}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 border border-slate-200 rounded-xl p-2.5 tabular-nums">
                      <div>
                        <span className="text-[10px] font-bold uppercase text-slate-500 block">Final Score</span>
                        <span className="font-black text-slate-900 text-sm">
                          {r.final_score} <span className="text-[11px] font-normal text-slate-400">/ {maxMarks}</span>
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] font-bold uppercase text-slate-500 block">Percent / Acc</span>
                        <span className="font-black text-emerald-600 text-sm">{r.percentage}%</span>
                        <span className="text-[10px] text-blue-600 font-bold block">{r.accuracy}% acc</span>
                      </div>
                      <div>
                        <span className="text-[10px] font-bold uppercase text-slate-500 block">C / W / U</span>
                        <div className="font-mono text-xs font-bold mt-0.5">
                          <span className="text-emerald-700">+{r.correct}</span>
                          <span className="text-slate-300 mx-0.5">/</span>
                          <span className="text-rose-600">-{r.wrong}</span>
                          <span className="text-slate-300 mx-0.5">/</span>
                          <span className="text-slate-500">{r.unanswered}</span>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-4 gap-2">
                      <button
                        type="button"
                        onClick={() => handleSendWhatsApp(r)}
                        className="min-h-[44px] rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 flex items-center justify-center cursor-pointer"
                        title="WhatsApp"
                      >
                        <WhatsAppIcon className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={sendingEmailId === r.id}
                        onClick={() => handleSendEmail(r.id, candidateEmail)}
                        className="min-h-[44px] rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 flex items-center justify-center cursor-pointer disabled:opacity-50"
                        title="Email"
                      >
                        <Mail className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={allowingReattemptAttemptId === r.attempt_id}
                        onClick={() => handleAllowCandidateReattempt(r.attempt_id, r.student_name || 'Candidate')}
                        className="min-h-[44px] rounded-xl bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 flex items-center justify-center cursor-pointer disabled:opacity-50"
                        title="Grant Re-attempt"
                      >
                        <RotateCcw
                          className={`w-4 h-4 ${
                            allowingReattemptAttemptId === r.attempt_id ? 'animate-spin' : ''
                          }`}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => openScorecardModal(r.attempt_id)}
                        className="min-h-[44px] px-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-[11px] flex items-center justify-center space-x-1 cursor-pointer whitespace-nowrap"
                        title="Open Marksheet"
                      >
                        <FileText className="w-3.5 h-3.5 shrink-0" />
                        <span>Sheet</span>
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
                <th className="px-5 py-3.5">Rank</th>
                <th className="px-5 py-3.5">Candidate Details</th>
                <th className="px-5 py-3.5">Exam Name & Time</th>
                <th className="px-5 py-3.5">Attempts (C/W/U)</th>
                <th className="px-5 py-3.5">Final Score</th>
                <th className="px-5 py-3.5">Percentage</th>
                <th className="px-5 py-3.5">Accuracy</th>
                <th className="px-5 py-3.5 text-center">Score Visibility to Student</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={9} className="px-6 py-14 text-center text-slate-400">
                    <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mb-2" />
                    <p className="font-semibold text-xs text-slate-500">Loading student scores and submissions...</p>
                  </td>
                </tr>
              ) : filteredResults.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-6 py-14 text-center text-slate-400">
                    <AlertCircle className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                    <p className="font-bold text-slate-600">No student exam attempts found</p>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      {search ? 'Try clearing your search query.' : 'Students who complete an examination will appear here.'}
                    </p>
                  </td>
                </tr>
              ) : (
                filteredResults.map((r) => {
                  const isPublished = r.is_published !== 0;
                  const isToggling = togglingId === r.id;
                  const maxMarks = r.total_marks || r.total_questions;

                  return (
                    <tr key={r.id} className="hover:bg-slate-50/80 transition tabular-nums">
                      <td className="px-5 py-4">
                        <span className="font-mono font-extrabold text-xs text-blue-700">
                          #{r.rank}
                        </span>
                      </td>

                      <td className="px-5 py-4">
                        <div className="font-bold text-slate-900 text-sm">{r.student_name}</div>
                        <div className="text-[11px] font-mono text-slate-500 flex items-center space-x-1.5 mt-0.5">
                          <span className="text-slate-700 font-semibold">{r.roll_number}</span>
                          {(r.student_email || (r as any).email) && (
                            <>
                              <span className="text-slate-300">·</span>
                              <span className="text-slate-400 truncate max-w-[140px]">
                                {r.student_email || (r as any).email}
                              </span>
                            </>
                          )}
                        </div>
                      </td>

                      <td className="px-5 py-4">
                        <div className="font-bold text-slate-800">{r.exam_name}</div>
                        <div className="text-[10px] text-slate-400 mt-0.5">
                          {r.created_at && !Number.isNaN(new Date(r.created_at).getTime())
                            ? new Date(r.created_at).toLocaleString([], {
                                dateStyle: 'medium',
                                timeStyle: 'short'
                              })
                            : 'N/A'}
                        </div>
                      </td>

                      <td className="px-5 py-4">
                        <div className="flex items-center space-x-1.5 font-mono text-xs">
                          <span className="text-emerald-700 font-bold" title="Correct answers">
                            +{r.correct}
                          </span>
                          <span className="text-slate-300">/</span>
                          <span className="text-rose-600 font-bold" title="Wrong answers">
                            -{r.wrong}
                          </span>
                          <span className="text-slate-300">/</span>
                          <span className="text-slate-400" title="Unanswered">
                            {r.unanswered}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-400 mt-0.5">
                          Total: {r.total_questions} Qs ({Math.round(r.time_taken_seconds / 60)}m spent)
                        </div>
                      </td>

                      <td className="px-5 py-4">
                        <div className="font-black text-slate-900 text-base">
                          {r.final_score}{' '}
                          <span className="text-xs text-slate-400 font-normal">/ {maxMarks}</span>
                        </div>
                        <div className="text-[10px] text-slate-400">
                          +{r.marks_obtained} pts | -{r.negative_marks_deducted} neg
                        </div>
                      </td>

                      <td className="px-5 py-4">
                        <span className="font-black text-emerald-600 text-sm">{r.percentage}%</span>
                      </td>

                      <td className="px-5 py-4">
                        <span className="font-bold text-blue-600 text-xs">{r.accuracy}%</span>
                      </td>

                      <td className="px-5 py-4 text-center">
                        <div className="inline-flex flex-col items-center gap-1">
                          <button
                            type="button"
                            disabled={isToggling}
                            onClick={() => handleTogglePublish(r)}
                            className={`px-3 py-1.5 rounded-xl font-bold text-xs flex items-center space-x-1.5 transition cursor-pointer shadow-2xs border ${
                              isPublished
                                ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-300'
                                : 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-300'
                            }`}
                          >
                            {isToggling ? (
                              <div className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                            ) : isPublished ? (
                              <>
                                <Eye className="w-3.5 h-3.5 text-emerald-600" />
                                <span>Visible to Student</span>
                              </>
                            ) : (
                              <>
                                <Lock className="w-3.5 h-3.5 text-amber-600" />
                                <span>Hidden / Withheld</span>
                              </>
                            )}
                          </button>

                          <span className="text-[10px] text-slate-400 font-medium">
                            {isPublished ? 'Click to Withhold' : 'Click to Release'}
                          </span>
                        </div>
                      </td>

                      <td className="px-5 py-4 text-right">
                        <div className="flex items-center justify-end space-x-1.5">
                          <button
                            type="button"
                            onClick={() => handleSendWhatsApp(r)}
                            className="p-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 transition cursor-pointer shadow-2xs border border-emerald-200"
                            title="Prepare WhatsApp result link"
                          >
                            <WhatsAppIcon className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            disabled={sendingEmailId === r.id}
                            onClick={() => handleSendEmail(r.id, r.student_email || (r as any).email)}
                            className="p-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 transition cursor-pointer shadow-2xs border border-indigo-200 disabled:opacity-50"
                            title="Send official result scorecard to candidate email"
                          >
                            <Mail className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            disabled={allowingReattemptAttemptId === r.attempt_id}
                            onClick={() => handleAllowCandidateReattempt(r.attempt_id, r.student_name || 'Candidate')}
                            className="p-1.5 rounded-lg bg-purple-50 hover:bg-purple-100 text-purple-700 transition cursor-pointer shadow-2xs border border-purple-200 disabled:opacity-50"
                            title="Grant Re-attempt permission for this candidate"
                          >
                            <RotateCcw
                              className={`w-4 h-4 ${
                                allowingReattemptAttemptId === r.attempt_id ? 'animate-spin' : ''
                              }`}
                            />
                          </button>

                          <button
                            type="button"
                            onClick={() => openScorecardModal(r.attempt_id)}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center space-x-1 transition cursor-pointer shadow-2xs"
                            title="View official candidate statement of marks"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            <span>Marksheet</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selectedAttemptId && detailedScorecard && (
        <OfficialResultMarksheetModal
          scorecard={detailedScorecard}
          isAdmin={true}
          onTogglePublish={() => handleTogglePublish(detailedScorecard.result)}
          isTogglingPublish={togglingId === detailedScorecard.result.id}
          onClose={() => {
            setSelectedAttemptId(null);
            setDetailedScorecard(null);
          }}
        />
      )}

      <ConfirmModal
        isOpen={pendingBulkPublish !== null}
        title={pendingBulkPublish ? 'Publish All Scores' : 'Withhold All Scores'}
        message={`Are you sure you want to ${
          pendingBulkPublish ? 'publish and make visible to students' : 'withhold and hide from students'
        } all scores for ${bulkTargetExamName}?`}
        confirmText={pendingBulkPublish ? 'Publish All' : 'Withhold All'}
        isDanger={!pendingBulkPublish}
        loading={bulkLoading}
        onConfirm={confirmBulkPublish}
        onCancel={() => setPendingBulkPublish(null)}
      />
    </div>
  );
};
