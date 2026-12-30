import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import { generateQrDataUrl } from '../../lib/qrHelper';
import { ExamResult, QuestionBreakdownItem, SubjectScore } from '../../types';
import {
  X,
  Printer,
  Mail,
  CheckCircle2,
  Lock,
  Eye,
  Award,
  ShieldCheck,
  User,
  Copy,
  ExternalLink
} from 'lucide-react';

interface OfficialResultMarksheetModalProps {
  scorecard: {
    result: ExamResult & {
      student_email?: string;
      mobile?: string;
      category?: string;
      gender?: string;
      dob?: string;
      exam_description?: string;
    };
    breakdown?: QuestionBreakdownItem[];
    subject_breakdown?: SubjectScore[];
  };
  isAdmin?: boolean;
  onTogglePublish?: () => void;
  isTogglingPublish?: boolean;
  onClose: () => void;
}

const WhatsAppIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor">
    <path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z" />
  </svg>
);

export const OfficialResultMarksheetModal: React.FC<OfficialResultMarksheetModalProps> = ({
  scorecard,
  isAdmin = false,
  onTogglePublish,
  isTogglingPublish = false,
  onClose
}) => {
  const { result, breakdown = [] } = scorecard;
  const [sendingEmail, setSendingEmail] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
    actionUrl?: string;
    actionLabel?: string;
  } | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [showQuestionAudit, setShowQuestionAudit] = useState(false);
  const [qrCodeUrl, setQrCodeUrl] = useState<string>('');

  const isPublished = result.is_published !== 0;
  const maxMarks = result.total_marks || result.total_questions;
  const negativeMarkRate = result.negative_marks ?? 0.5;
  const certificateSerial = `BDC-CBT-${result.id ? result.id.replace(/[^a-zA-Z0-9]/g, '').slice(-8).toUpperCase() : '2026001'}`;

  useEffect(() => {
    async function makeQr() {
      const payload = {
        center: 'BEGUSARAI DIGITAL CENTER',
        serial: certificateSerial,
        roll_number: result.roll_number,
        student_name: result.student_name,
        exam_name: result.exam_name,
        score: `${result.final_score}/${maxMarks}`,
        percentage: `${result.percentage}%`,
        rank: result.rank
      };
      const url = await generateQrDataUrl(payload);
      setQrCodeUrl(url);
    }
    makeQr();
  }, [certificateSerial, result.roll_number, result.student_name, result.exam_name, result.final_score, maxMarks, result.percentage, result.rank]);

  const composeWhatsAppUrl = () => {
    const portalUrl = window.location.origin;
    const rawMobile = (result.mobile || '').replace(/[^0-9]/g, '');
    const phone = rawMobile.length === 10 ? `91${rawMobile}` : rawMobile;

    const message = `*BEGUSARAI DIGITAL CENTER - OFFICIAL CBT EXAMINATION STATEMENT OF MARKS*

Dear *${result.student_name}* (Roll No: *${result.roll_number}*),
Your official performance scorecard for *${result.exam_name}* has been verified and released!

*Result Performance Summary:*
• Candidate Name: *${result.student_name}*
• Roll Number: *${result.roll_number}*
• Final Score: *${result.final_score} / ${maxMarks}*
• Percentage: *${result.percentage}%*
• Accuracy: *${result.accuracy}%*
• Center Standing: *Rank #${result.rank}*
• Correct / Wrong: *+${result.correct} / -${result.wrong}*
• Result Status: *QUALIFIED / COMPLETED*
• Result Serial: *${certificateSerial}*
• Examination Date: *${result.created_at && !Number.isNaN(new Date(result.created_at).getTime()) ? new Date(result.created_at).toLocaleDateString() : 'N/A'}*

*Download / Print Official PDF Marksheet:*
${portalUrl}

Best regards,
*Controller of Examinations*
Begusarai Digital Center (CBT Examination Portal)`;

    const encoded = encodeURIComponent(message);
    return phone
      ? `https://wa.me/${phone}?text=${encoded}`
      : `https://api.whatsapp.com/send?text=${encoded}`;
  };

  const handlePrepareWhatsApp = () => {
    const waUrl = composeWhatsAppUrl();
    setStatusMessage({
      type: 'success',
      text: 'WhatsApp scorecard message ready.',
      actionUrl: waUrl,
      actionLabel: 'Open in WhatsApp'
    });
  };

  const handleSendEmail = async () => {
    if (!result.id) return;
    setSendingEmail(true);
    setStatusMessage(null);
    const portalUrl = window.location.origin;
    const subject = encodeURIComponent(`Official CBT Result Marksheet: ${result.exam_name} - ${result.student_name}`);
    const body = encodeURIComponent(
      `Dear ${result.student_name},\n\nYour official score statement for "${result.exam_name}" has been released.\n\nRoll Number: ${result.roll_number}\nScore: ${result.final_score} / ${maxMarks}\nPercentage: ${result.percentage}%\nAccuracy: ${result.accuracy}%\nMerit Standing: Rank #${result.rank}\n\nDownload / Print your official certificate:\n${portalUrl}\n\nBegusarai Digital Center`
    );

    try {
      const res = await api.sendResultEmail(result.id);
      if (res.sent) {
        setStatusMessage({
          type: 'success',
          text: res.message || `Official scorecard successfully dispatched to ${res.recipient || result.student_email || 'student'}!`
        });
      } else if (result.student_email) {
        const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(result.student_email)}&su=${subject}&body=${body}`;
        setStatusMessage({
          type: 'success',
          text: `Prepared Gmail draft for ${result.student_email}.`,
          actionUrl: gmailUrl,
          actionLabel: 'Open Gmail Compose'
        });
      } else {
        setStatusMessage({
          type: 'success',
          text: res.message || 'Scorecard prepared.'
        });
      }
    } catch {
      const fallbackUrl = result.student_email
        ? `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(result.student_email)}&su=${subject}&body=${body}`
        : `mailto:?subject=${subject}&body=${body}`;
      setStatusMessage({
        type: 'success',
        text: 'Server mail relay unavailable. Use the link below to open your email compose draft.',
        actionUrl: fallbackUrl,
        actionLabel: result.student_email ? 'Open Gmail Compose' : 'Open Mail Client'
      });
    } finally {
      setSendingEmail(false);
    }
  };

  const handleCopyLink = () => {
    const portalUrl = window.location.origin;
    navigator.clipboard.writeText(`${portalUrl} (Roll No: ${result.roll_number}, Score: ${result.final_score}/${maxMarks})`);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 3000);
  };

  const handlePrint = () => {
    window.print();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/80 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
      <style>{`
        @media print {
          body * {
            visibility: hidden;
          }
          #official-marksheet-printable, #official-marksheet-printable * {
            visibility: visible;
          }
          #official-marksheet-printable {
            position: absolute;
            left: 0;
            top: 0;
            width: 100%;
            margin: 0;
            padding: 16px;
            background: white !important;
            box-shadow: none !important;
            border: 2px solid #0f172a !important;
          }
          .no-print {
            display: none !important;
          }
        }
      `}</style>

      <div className="bg-white rounded-2xl max-w-4xl w-full border border-slate-300 shadow-2xl flex flex-col max-h-[94dvh] pb-safe overflow-hidden">
        {/* NON-PRINTABLE TOP CONTROL BAR */}
        <div className="no-print p-3 sm:p-4 bg-slate-900 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 border-b border-slate-800 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center space-x-2 min-w-0">
              <Award className="w-5 h-5 text-indigo-400 shrink-0" />
              <div className="min-w-0">
                <h3 className="font-bold text-sm text-white truncate">Official Statement of Marks</h3>
                <span className="text-[11px] text-slate-400 block truncate">
                  Official Center Marksheet &bull; Ready for Distribution
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="sm:hidden min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition cursor-pointer shrink-0"
              title="Close Scorecard"
              aria-label="Close scorecard"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={handlePrepareWhatsApp}
              className="min-h-[44px] px-3 sm:px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl flex items-center justify-center space-x-1.5 transition shadow-2xs cursor-pointer whitespace-nowrap"
              title="Prepare result summary link for student's WhatsApp"
            >
              <WhatsAppIcon className="w-4 h-4 shrink-0" />
              <span>Share WhatsApp</span>
            </button>

            <button
              type="button"
              disabled={sendingEmail}
              onClick={handleSendEmail}
              className="min-h-[44px] px-3 sm:px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl flex items-center justify-center space-x-1.5 transition shadow-2xs cursor-pointer disabled:opacity-50 whitespace-nowrap"
              title="Dispatch official marksheet to student's registered email"
            >
              <Mail className="w-4 h-4 shrink-0" />
              <span>{sendingEmail ? 'Sending...' : 'Send Mail'}</span>
            </button>

            <button
              type="button"
              onClick={handlePrint}
              className={`min-h-[44px] px-3 sm:px-3.5 py-2 bg-white hover:bg-slate-100 text-slate-900 text-xs font-bold rounded-xl flex items-center justify-center space-x-1.5 transition shadow-2xs cursor-pointer whitespace-nowrap ${
                isAdmin && onTogglePublish ? '' : 'col-span-2 sm:col-span-1'
              }`}
              title="Print or download official PDF marksheet (A4)"
            >
              <Printer className="w-4 h-4 text-slate-700 shrink-0" />
              <span>Print / PDF</span>
            </button>

            {isAdmin && onTogglePublish && (
              <button
                type="button"
                disabled={isTogglingPublish}
                onClick={onTogglePublish}
                className={`min-h-[44px] px-3 py-2 text-xs font-bold rounded-xl flex items-center justify-center space-x-1.5 transition shadow-2xs cursor-pointer border whitespace-nowrap ${
                  isPublished
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 hover:bg-amber-500/30'
                    : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/30'
                }`}
                title={isPublished ? 'Score visible. Click to hide from student.' : 'Score withheld. Click to show student.'}
              >
                {isPublished ? (
                  <>
                    <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>Hide Score</span>
                  </>
                ) : (
                  <>
                    <Eye className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>Release Score</span>
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="hidden sm:flex min-h-[44px] min-w-[44px] items-center justify-center text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition cursor-pointer"
              title="Close Scorecard"
              aria-label="Close scorecard"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Status Toast Banner */}
        {statusMessage && (
          <div
            className={`no-print p-3 text-xs font-semibold flex flex-wrap items-center justify-between gap-2 ${
              statusMessage.type === 'success' ? 'bg-emerald-50 text-emerald-800 border-b border-emerald-200' : 'bg-rose-50 text-rose-800 border-b border-rose-200'
            }`}
          >
            <div className="flex items-center space-x-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{statusMessage.text}</span>
              {statusMessage.actionUrl && (
                <a
                  href={statusMessage.actionUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center space-x-1 px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-[11px] font-bold transition ml-2"
                >
                  <span>{statusMessage.actionLabel || 'Open Link'}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
            <button type="button" onClick={() => setStatusMessage(null)} className="text-slate-500 hover:text-slate-900 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* SCROLLABLE OFFICIAL MARKSHEET BODY */}
        <div className="flex-1 overflow-y-auto p-2.5 sm:p-8 bg-slate-100 flex justify-center">
          <div
            id="official-marksheet-printable"
            className="w-full max-w-3xl bg-white border-2 border-slate-900 shadow-xl rounded-xl p-3.5 sm:p-8 space-y-5 sm:space-y-6 text-slate-900 relative"
          >
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-[0.03] select-none overflow-hidden">
              <div className="text-4xl sm:text-7xl font-black text-slate-900 rotate-[-25deg] tracking-widest text-center">
                BEGUSARAI DIGITAL CENTER<br />CBT VERIFIED
              </div>
            </div>

            <div className="border-b-2 border-slate-900 pb-4 sm:pb-5 text-center relative">
              <div className="flex items-center justify-between gap-2 sm:gap-4">
                <div className="w-10 h-10 sm:w-14 sm:h-14 rounded-full border-2 border-slate-900 p-1 flex items-center justify-center bg-indigo-50 shrink-0">
                  <Award className="w-5 h-5 sm:w-8 sm:h-8 text-indigo-900" />
                </div>

                <div className="flex-1 min-w-0 text-center space-y-0.5">
                  <h1 className="text-base sm:text-2xl font-black tracking-tight text-slate-950 uppercase leading-tight">
                    BEGUSARAI DIGITAL CENTER
                  </h1>
                  <h2 className="text-[10px] sm:text-sm font-bold text-indigo-950 uppercase tracking-wider">
                    Computer Based Examination & Assessment Services
                  </h2>
                  <div className="inline-block px-2.5 sm:px-3 py-0.5 mt-1 rounded-full bg-slate-900 text-white text-[9px] sm:text-[10px] font-black uppercase tracking-wider sm:tracking-widest">
                    Official Candidate Statement of Marks & Merit
                  </div>
                </div>

                <div className="w-10 h-10 sm:w-14 sm:h-14 rounded-full border-2 border-slate-900 p-1 flex items-center justify-center bg-emerald-50 shrink-0">
                  <ShieldCheck className="w-5 h-5 sm:w-8 sm:h-8 text-emerald-800" />
                </div>
              </div>

              <div className="mt-4 pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-1.5 text-[11px] font-semibold text-slate-600">
                <span>Center Code: <strong>BDC-0824</strong> (Lab-1)</span>
                <span>Session: <strong>Academic Year 2026</strong></span>
                <span>Serial No: <strong className="font-mono text-slate-900">{certificateSerial}</strong></span>
              </div>
            </div>

            <div className="bg-slate-50 border border-slate-300 rounded-xl p-3 sm:p-4 grid grid-cols-1 sm:grid-cols-4 gap-3 sm:gap-4 items-center">
              <div className="flex flex-col items-center justify-center text-center sm:border-r sm:border-slate-300 sm:pr-4">
                <div className="w-20 h-24 rounded-lg bg-indigo-100 border border-indigo-300 flex flex-col items-center justify-center text-indigo-800 shadow-2xs">
                  <User className="w-10 h-10 text-indigo-700" />
                  <span className="text-[9px] font-bold uppercase tracking-wider mt-1">Verified</span>
                </div>
                <span className="text-[10px] font-mono font-bold text-slate-700 mt-1.5 block">
                  {result.roll_number}
                </span>
              </div>

              <div className="sm:col-span-3 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-xs min-w-0">
                <div>
                  <span className="text-slate-500 text-[10px] uppercase font-bold block">Candidate Name</span>
                  <strong className="text-slate-950 text-sm font-black">{result.student_name}</strong>
                </div>

                <div>
                  <span className="text-slate-500 text-[10px] uppercase font-bold block">Roll Number</span>
                  <strong className="font-mono text-slate-900 text-xs font-bold">{result.roll_number}</strong>
                </div>

                <div>
                  <span className="text-slate-500 text-[10px] uppercase font-bold block">Examination Title</span>
                  <strong className="text-slate-900 font-semibold">{result.exam_name}</strong>
                </div>

                <div className="min-w-0">
                  <span className="text-slate-500 text-[10px] uppercase font-bold block">Registered Contact</span>
                  <span className="text-slate-700 font-mono text-[11px] break-all block">
                    {(result as any).email || result.student_email || 'Verified Candidate'}
                    {result.mobile && ` • ${result.mobile}`}
                  </span>
                </div>

                <div>
                  <span className="text-slate-500 text-[10px] uppercase font-bold block">Test Submission Date</span>
                  <span className="text-slate-700 font-medium text-[11px]">
                    {result.created_at && !Number.isNaN(new Date(result.created_at).getTime())
                      ? new Date(result.created_at).toLocaleString([], {
                          dateStyle: 'medium',
                          timeStyle: 'short'
                        })
                      : 'N/A'}
                  </span>
                </div>

                <div>
                  <span className="text-slate-500 text-[10px] uppercase font-bold block">Portal Visibility Status</span>
                  <span
                    className={`inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[10px] font-bold ${
                      isPublished ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {isPublished ? <CheckCircle2 className="w-3 h-3 text-emerald-700" /> : <Lock className="w-3 h-3 text-amber-700" />}
                    <span>{isPublished ? 'Published to Student' : 'Withheld / Admin Only'}</span>
                  </span>
                </div>
              </div>
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-1 mb-2">
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center space-x-1.5">
                  <Award className="w-4 h-4 text-indigo-700" />
                  <span>Evaluation & Marks Statement</span>
                </h4>
                <span className="text-[10px] text-slate-500 font-semibold">
                  Negative Marking Applied: {negativeMarkRate} Mark / Wrong Answer
                </span>
              </div>

              {/* Mobile Compact Breakdown Card Grid (Hidden when printing or on md+) */}
              <div className="md:hidden print:hidden space-y-2 tabular-nums">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                    <span className="text-[10px] font-bold uppercase text-slate-500 block">Total Qs</span>
                    <span className="text-sm font-black text-slate-900">{result.total_questions}</span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                    <span className="text-[10px] font-bold uppercase text-slate-500 block">Attempted</span>
                    <span className="text-sm font-black text-slate-900">{result.attempted}</span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
                    <span className="text-[10px] font-bold uppercase text-emerald-800 block">Correct (+)</span>
                    <span className="text-sm font-black text-emerald-700">+{result.correct}</span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200">
                    <span className="text-[10px] font-bold uppercase text-rose-800 block">Wrong (-)</span>
                    <span className="text-sm font-black text-rose-600">-{result.wrong}</span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                    <span className="text-[10px] font-bold uppercase text-slate-500 block">Skipped</span>
                    <span className="text-sm font-bold text-slate-600">{result.unanswered}</span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                    <span className="text-[10px] font-bold uppercase text-slate-500 block">Max Marks</span>
                    <span className="text-sm font-black text-slate-800">{maxMarks}</span>
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-900 text-white flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-300">Final Score Statement</span>
                  <span className="text-lg font-black text-emerald-400">
                    {Number(result.final_score ?? 0).toFixed(2)} <span className="text-xs font-normal text-slate-400">/ {maxMarks}</span>
                  </span>
                </div>
              </div>

              {/* Desktop & Print Full Breakdown Table */}
              <div className="hidden md:block print:block border border-slate-300 rounded-xl overflow-x-auto tabular-nums">
                <table className="w-full min-w-[540px] text-left text-xs border-collapse">
                  <thead className="bg-slate-900 text-white text-[11px] font-bold uppercase tracking-wider">
                    <tr>
                      <th className="p-2.5 pl-3 whitespace-nowrap">Total Qs</th>
                      <th className="p-2.5 whitespace-nowrap">Attempted</th>
                      <th className="p-2.5 text-emerald-300 whitespace-nowrap">Correct (+)</th>
                      <th className="p-2.5 text-rose-300 whitespace-nowrap">Wrong (-)</th>
                      <th className="p-2.5 whitespace-nowrap">Unattempted</th>
                      <th className="p-2.5 text-right whitespace-nowrap">Max Marks</th>
                      <th className="p-2.5 pr-3 text-right whitespace-nowrap">Final Score</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 font-medium">
                    <tr className="bg-white">
                      <td className="p-2.5 pl-3 font-bold whitespace-nowrap">{result.total_questions}</td>
                      <td className="p-2.5 font-bold whitespace-nowrap">{result.attempted}</td>
                      <td className="p-2.5 font-bold text-emerald-700 whitespace-nowrap">+{result.correct}</td>
                      <td className="p-2.5 font-bold text-rose-600 whitespace-nowrap">-{result.wrong}</td>
                      <td className="p-2.5 text-slate-500 whitespace-nowrap">{result.unanswered}</td>
                      <td className="p-2.5 text-right font-bold text-slate-700 whitespace-nowrap">{maxMarks}</td>
                      <td className="p-2.5 pr-3 text-right font-black text-sm text-emerald-800 whitespace-nowrap">
                        {Number(result.final_score ?? 0).toFixed(2)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center tabular-nums">
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl">
                <span className="text-[10px] font-bold uppercase text-emerald-800 block">Final Marks Scored</span>
                <span className="text-xl font-black text-emerald-900 mt-0.5 block">
                  {Number(result.final_score ?? 0).toFixed(2)}
                  <span className="text-xs font-normal text-emerald-700 ml-1">/ {maxMarks}</span>
                </span>
                <span className="text-[10px] text-emerald-700 font-semibold">Normalized Scale</span>
              </div>

              <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl">
                <span className="text-[10px] font-bold uppercase text-blue-800 block">Total Percentage</span>
                <span className="text-xl font-black text-blue-900 mt-0.5 block">
                  {Number(result.percentage ?? 0).toFixed(1)}%
                </span>
                <span className="text-[10px] text-blue-700 font-semibold">Aggregate Score</span>
              </div>

              <div className="p-3 bg-purple-50 border border-purple-200 rounded-xl">
                <span className="text-[10px] font-bold uppercase text-purple-800 block">Test Accuracy</span>
                <span className="text-xl font-black text-purple-900 mt-0.5 block">
                  {Number(result.accuracy ?? 0).toFixed(1)}%
                </span>
                <span className="text-[10px] text-purple-700 font-semibold">Attempt Precision</span>
              </div>

              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl">
                <span className="text-[10px] font-bold uppercase text-amber-800 block">Center Merit Rank</span>
                <span className="text-xl font-black text-amber-900 mt-0.5 block">
                  #{result.rank}
                </span>
                <span className="text-[10px] font-bold text-amber-700 uppercase">
                  {result.percentage >= 40 ? 'Qualified' : 'Evaluated'}
                </span>
              </div>
            </div>

            {breakdown.length > 0 && (
              <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
                <div className="p-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-800 flex items-center space-x-1.5">
                    <ShieldCheck className="w-4 h-4 text-indigo-600" />
                    <span>Question Response & Answer Key Audit ({breakdown.length} questions)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowQuestionAudit(!showQuestionAudit)}
                    className="no-print text-xs font-bold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                  >
                    {showQuestionAudit ? 'Hide Audit Details ▲' : 'View Audit Details ▼'}
                  </button>
                </div>

                {showQuestionAudit && (
                  <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto text-xs p-3 space-y-2">
                    {breakdown.map((item, idx) => (
                      <div key={item.id} className="p-2.5 rounded-lg bg-slate-50 hover:bg-slate-100/70 transition space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-900">
                            Q{idx + 1}. <span className="font-mono text-slate-400">({item.question_id_code})</span>
                          </span>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                              item.status === 'correct'
                                ? 'bg-emerald-100 text-emerald-800'
                                : item.status === 'wrong'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            {item.status === 'correct' ? `CORRECT (+${item.marks})` : item.status === 'wrong' ? `WRONG (-${item.negative_marks})` : 'UNANSWERED'}
                          </span>
                        </div>
                        <p className="text-slate-700 text-[11px] line-clamp-2">{item.question_en}</p>
                        <div className="flex items-center space-x-3 text-[10px] text-slate-600 font-mono">
                          <span>Student: <strong>{item.student_answer || 'None'}</strong></span>
                          <span>&bull;</span>
                          <span className="text-emerald-700">Official Key: <strong>{item.correct_answer}</strong></span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="border-t-2 border-slate-900 pt-5 flex flex-wrap items-end justify-between gap-4 text-xs">
              <div className="flex items-center space-x-3">
                <div className="w-20 h-20 bg-white border-2 border-slate-900 p-1 rounded-lg flex items-center justify-center shrink-0 shadow-xs">
                  {qrCodeUrl ? (
                    <img src={qrCodeUrl} alt="Result Verification QR" className="w-full h-full object-contain" />
                  ) : (
                    <span className="text-[9px] font-mono text-slate-400">QR...</span>
                  )}
                </div>
                <div>
                  <strong className="text-slate-900 text-xs block font-bold">DIGITAL VERIFICATION QR</strong>
                  <span className="text-[10px] text-slate-500 block leading-tight mt-0.5">
                    Scan with any smartphone camera to authenticate result authenticity.
                  </span>
                  <span className="text-[10px] font-mono text-indigo-700 font-bold block mt-1">
                    HASH: {certificateSerial}
                  </span>
                </div>
              </div>

              <div className="w-full sm:w-auto text-left sm:text-right space-y-1">
                <div className="inline-block border-b-2 border-slate-900 pb-1 px-4 text-center">
                  <div className="font-serif italic font-black text-indigo-950 text-base">
                    Dr. S. K. Narayan
                  </div>
                </div>
                <div className="font-bold text-slate-950 text-xs">
                  Controller of Examinations
                </div>
                <div className="text-[10px] text-slate-500">
                  Begusarai Digital Center (CBT Services)
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-200 text-[10px] text-slate-400 text-center leading-normal">
              Notice: This document is an electronically produced official Statement of Marks. No manual signature is required. Any alteration or tampering renders this marksheet void. Issued by Begusarai Digital Center Examination Cell.
            </div>
          </div>
        </div>

        <div className="no-print p-3.5 pb-safe bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5 text-xs text-slate-600 shrink-0">
          <div className="flex items-center space-x-2">
            <span className="font-semibold text-slate-800 hidden sm:inline">Quick Actions:</span>
            <button
              type="button"
              onClick={handleCopyLink}
              className="min-h-[44px] px-3.5 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-700 hover:bg-slate-100 flex items-center space-x-1.5 cursor-pointer whitespace-nowrap"
            >
              <Copy className="w-3.5 h-3.5 text-slate-500" />
              <span>{copiedLink ? 'Copied Details!' : 'Copy Summary'}</span>
            </button>
          </div>

          <div className="flex items-center space-x-3 ml-auto">
            <span className="text-[11px] text-slate-500 hidden sm:inline">
              Candidate: <strong>{result.student_name}</strong> ({result.roll_number})
            </span>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold text-xs cursor-pointer whitespace-nowrap"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
