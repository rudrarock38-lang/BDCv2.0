import React, { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../api/client';
import { Exam, StudentProfileStats } from '../../types';
import { EXAM_TARGET_GROUPS } from '../../lib/examTargets';
import { OfficialAdmitCardModal } from '../common/OfficialAdmitCardModal';
import {
  User as UserIcon,
  Mail,
  Phone,
  Hash,
  ShieldCheck,
  Award,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  Save,
  Printer,
  Copy,
  Check,
  ArrowLeft,
  BookOpen,
  TrendingUp,
  Target,
  Ticket,
  Clock,
  Lock,
  RotateCcw,
} from 'lucide-react';

interface StudentProfileViewProps {
  onBackToDashboard?: () => void;
}

export const StudentProfileView: React.FC<StudentProfileViewProps> = ({ onBackToDashboard }) => {
  const { user, updateUserProfile } = useAuth();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [copiedRoll, setCopiedRoll] = useState(false);
  const [showAdmitCard, setShowAdmitCard] = useState(false);
  const [exams, setExams] = useState<Exam[]>([]);
  const [selectedAdmitExamId, setSelectedAdmitExamId] = useState<string>('');

  const [formData, setFormData] = useState({
    name: '',
    email: '',
    mobile: '',
    dob: '',
    gender: 'Male',
    category: 'General',
    guardian_name: '',
    address: '',
    qualification: 'Graduation',
    target_exam: 'SSC CGL & CHSL',
    current_password: '',
    new_password: '',
    confirm_password: '',
  });

  const [stats, setStats] = useState<StudentProfileStats | null>(null);
  const [isOtherTargetExam, setIsOtherTargetExam] = useState(false);

  useEffect(() => {
    if (user?.id) {
      loadProfileData();
    }
  }, [user?.id]);

  const loadProfileData = async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const [res, studentExams] = await Promise.all([
        api.getStudentProfile(user.id),
        api.getExams({ role: 'student', student_id: user.id }).catch(() => [] as Exam[]),
      ]);
      const p = res.profile;
      setFormData({
        name: p.name || '',
        email: p.email || '',
        mobile: p.mobile || '',
        dob: p.dob || '',
        gender: p.gender || 'Male',
        category: p.category || 'General',
        guardian_name: p.guardian_name || '',
        address: p.address || '',
        qualification: p.qualification || 'Graduation',
        target_exam: p.target_exam || 'SSC CGL & CHSL',
        current_password: '',
        new_password: '',
        confirm_password: '',
      });
      setStats(res.stats);
      setExams(studentExams || []);
    } catch {
      setFormData((prev) => ({
        ...prev,
        name: user.name || '',
        email: user.email || '',
        mobile: user.mobile || '',
        dob: user.dob || '',
        gender: user.gender || 'Male',
        category: user.category || 'General',
        guardian_name: user.guardian_name || '',
        address: user.address || '',
        qualification: user.qualification || 'Graduation',
        target_exam: user.target_exam || 'SSC CGL & CHSL',
      }));
    } finally {
      setLoading(false);
    }
  };

  const handleCopyRoll = () => {
    if (!user?.roll_number) return;
    navigator.clipboard?.writeText(user.roll_number);
    setCopiedRoll(true);
    setTimeout(() => setCopiedRoll(false), 2000);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    setError(null);
    setSuccessMsg(null);

    if (!formData.name.trim()) {
      setError('Candidate Full Name is required.');
      return;
    }

    if (formData.new_password) {
      if (formData.new_password.length < 6) {
        setError('New password must be at least 6 characters long.');
        return;
      }
      if (formData.new_password !== formData.confirm_password) {
        setError('New password and confirm password do not match.');
        return;
      }
    }

    setSaving(true);
    try {
      const payload: Record<string, any> = {
        name: formData.name.trim(),
        mobile: formData.mobile.trim(),
        dob: formData.dob,
        gender: formData.gender,
        category: formData.category,
        guardian_name: formData.guardian_name.trim(),
        address: formData.address.trim(),
        qualification: formData.qualification,
        target_exam: formData.target_exam,
      };

      if (formData.new_password) {
        payload.current_password = formData.current_password;
        payload.new_password = formData.new_password;
      }

      const res = await api.updateStudentProfile(user.id, payload);
      updateUserProfile(res.user);
      setSuccessMsg('Your candidate profile has been updated successfully!');
      setFormData((prev) => ({
        ...prev,
        current_password: '',
        new_password: '',
        confirm_password: '',
      }));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err: any) {
      setError(err.message || 'Failed to update candidate profile.');
    } finally {
      setSaving(false);
    }
  };

  const userAdmitEnabled =
    user?.admit_card_enabled !== 0 && (user?.admit_card_enabled as any) !== false;
  const releasedExams = exams.filter(
    (e) => e.admit_card_enabled !== false && e.admit_card_enabled !== 0
  );
  const isAdmitCardReleased =
    userAdmitEnabled && (exams.length === 0 || releasedExams.length > 0);
  const primaryAdmitCardExam =
    releasedExams.find((e) => e.is_assigned_to_student) ||
    releasedExams[0] ||
    exams[0] ||
    null;
  const activeAdmitExam =
    releasedExams.find((e) => e.id === selectedAdmitExamId) || primaryAdmitCardExam;

  if (loading) {
    return (
      <div className="flex-1 bg-gradient-to-b from-[#E6EEFF] via-[#EFF4FF] to-[#F5F8FF] flex flex-col items-center justify-center py-20 space-y-4 text-blue-950">
        <div className="w-11 h-11 rounded-full border-3 border-blue-200 border-t-blue-600 animate-spin"></div>
        <p className="text-xs font-mono font-bold tracking-wider uppercase text-blue-700">
          Loading Candidate Profile...
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 bg-gradient-to-b from-[#E6EEFF] via-[#EFF4FF] to-[#F5F8FF] text-slate-800 font-sans relative overflow-x-clip animate-in fade-in duration-300">
      <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 py-5 sm:py-8 space-y-6">
        {/* Top Control Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 pb-4 border-b border-blue-200/80">
          <div className="flex items-center space-x-3">
            {onBackToDashboard && (
              <button
                type="button"
                onClick={onBackToDashboard}
                className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl bg-white hover:bg-blue-50 border border-blue-200 text-blue-900 text-xs font-bold flex items-center justify-center space-x-2 transition shadow-2xs cursor-pointer group"
              >
                <ArrowLeft className="w-4 h-4 text-blue-600 group-hover:-translate-x-0.5 transition" />
                <span>Return to Exam Dashboard</span>
              </button>
            )}

            <div className="hidden sm:flex items-center space-x-2 text-xs text-blue-700/85">
              <span className="font-mono font-semibold uppercase tracking-wider">
                Terminal ID · BDC-{String(user?.id || '000000').slice(-6).toUpperCase()}
              </span>
            </div>
          </div>

          <div className="flex items-center space-x-3 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => {
                if (isAdmitCardReleased) {
                  setShowAdmitCard(true);
                } else {
                  document.getElementById('admit-card-section')?.scrollIntoView({ behavior: 'smooth' });
                }
              }}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white text-xs font-bold flex items-center justify-center space-x-2 shadow-xs shadow-blue-600/25 transition cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>{isAdmitCardReleased ? 'Print E-Admit Card' : 'E-Admit Card Status'}</span>
            </button>
          </div>
        </div>

        {error && (
          <div className="p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-center space-x-3">
            <AlertCircle className="w-5 h-5 shrink-0 text-rose-600" />
            <span className="font-semibold">{error}</span>
          </div>
        )}

        {successMsg && (
          <div className="p-4 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs flex items-center space-x-3">
            <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-600" />
            <span className="font-semibold">{successMsg}</span>
          </div>
        )}

        {/* Candidate Identity Header */}
        <div className="relative rounded-2xl p-4 sm:p-8 bg-gradient-to-br from-[#0A1F58] via-[#133C9D] to-[#1D4ED8] text-white shadow-[0_18px_42px_-18px_rgba(29,78,216,0.52)] border border-blue-600/60 overflow-hidden">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-arch-grid opacity-55"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(560px circle at 95% 0%, rgba(125, 211, 252, 0.25), transparent 62%)',
            }}
          />
          <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-5 sm:gap-6">
            <div className="flex items-start sm:items-center gap-3.5 sm:gap-5">
              <div className="relative shrink-0">
                <div className="w-14 h-14 sm:w-20 sm:h-20 rounded-2xl bg-white/15 border border-white/25 p-1 flex items-center justify-center backdrop-blur-xs">
                  <div className="w-full h-full bg-gradient-to-br from-sky-400 to-blue-600 rounded-xl flex items-center justify-center text-white font-display font-extrabold text-lg sm:text-2xl shadow-inner">
                    {user?.name?.slice(0, 2).toUpperCase() || 'ST'}
                  </div>
                </div>
                <div className="absolute -bottom-1 -right-1 w-5 h-5 sm:w-6 sm:h-6 rounded-lg bg-emerald-500 border-2 border-[#0E2E83] flex items-center justify-center text-white">
                  <Check className="w-3 h-3 sm:w-3.5 sm:h-3.5 stroke-[3]" />
                </div>
              </div>

              <div className="space-y-1.5 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-sky-200">
                  <span className="text-white font-bold">Candidate Record</span>
                  <span>·</span>
                  <span className="text-emerald-300">Active & Verified</span>
                </div>

                <h1 className="text-xl sm:text-3xl font-display font-extrabold tracking-tight text-white truncate">
                  {user?.name}
                </h1>

                <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs">
                  <div className="flex items-center space-x-2 bg-blue-950/45 px-2.5 sm:px-3 py-1.5 rounded-lg border border-blue-300/30 text-white backdrop-blur-xs">
                    <Hash className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                    <span className="font-mono font-bold tracking-wide">{user?.roll_number}</span>
                    <button
                      type="button"
                      onClick={handleCopyRoll}
                      className="ml-1 text-blue-200 hover:text-white transition cursor-pointer p-1"
                      title="Copy Roll Number"
                    >
                      {copiedRoll ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  </div>

                  <div className="flex items-center space-x-1.5 bg-blue-950/45 px-2.5 sm:px-3 py-1.5 rounded-lg border border-blue-300/30 text-blue-50 max-w-full min-w-0 backdrop-blur-xs">
                    <Mail className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                    <span className="truncate">{user?.email}</span>
                  </div>

                  {user?.mobile && (
                    <div className="flex items-center space-x-1.5 bg-blue-950/45 px-2.5 sm:px-3 py-1.5 rounded-lg border border-blue-300/30 text-blue-50 backdrop-blur-xs">
                      <Phone className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                      <span className="font-mono">{user?.mobile}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Clean Performance Metric Row */}
        <div className="bg-blue-200/80 rounded-2xl border border-blue-200 grid grid-cols-2 lg:grid-cols-4 gap-px shadow-[0_6px_22px_-16px_rgba(29,78,216,0.28)] overflow-hidden">
          <div className="bg-white p-4 sm:p-5 flex items-center justify-between gap-3">
            <div>
              <span className="text-[11px] text-blue-700 uppercase tracking-wider font-bold block">
                Total Mock Exams
              </span>
              <div className="text-2xl font-display font-extrabold text-blue-950 tabular-nums mt-1">
                {stats?.total_tests || 0}
              </div>
              <span className="text-[11px] text-slate-500">Tests Completed</span>
            </div>
            <div className="w-9 h-9 rounded-xl bg-blue-50 border border-blue-200 text-blue-600 flex items-center justify-center shrink-0">
              <BookOpen className="w-4 h-4" />
            </div>
          </div>

          <div className="bg-white p-4 sm:p-5 flex items-center justify-between gap-3">
            <div>
              <span className="text-[11px] text-blue-700 uppercase tracking-wider font-bold block">
                Average Score
              </span>
              <div className="text-2xl font-display font-extrabold text-blue-700 tabular-nums mt-1">
                {stats?.avg_percentage || 0}%
              </div>
              <span className="text-[11px] text-slate-500">Overall Percentage</span>
            </div>
            <div className="w-9 h-9 rounded-xl bg-blue-50 border border-blue-200 text-blue-600 flex items-center justify-center shrink-0">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>

          <div className="bg-white p-4 sm:p-5 flex items-center justify-between gap-3">
            <div>
              <span className="text-[11px] text-blue-700 uppercase tracking-wider font-bold block">
                Highest Score
              </span>
              <div className="text-2xl font-display font-extrabold text-emerald-700 tabular-nums mt-1">
                {stats?.best_percentage || 0}%
              </div>
              <span className="text-[11px] text-slate-500">Best Result</span>
            </div>
            <div className="w-9 h-9 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center shrink-0">
              <Award className="w-4 h-4" />
            </div>
          </div>

          <div className="bg-white p-4 sm:p-5 flex items-center justify-between gap-3">
            <div>
              <span className="text-[11px] text-blue-700 uppercase tracking-wider font-bold block">
                Gate Entry Status
              </span>
              <div
                className={`text-sm font-bold mt-1.5 ${
                  stats?.verification_status === 'verified'
                    ? 'text-emerald-700'
                    : stats?.verification_status === 'rejected'
                    ? 'text-rose-700'
                    : 'text-amber-700'
                }`}
              >
                {stats?.verification_status === 'verified'
                  ? 'Gate Verified'
                  : stats?.verification_status === 'rejected'
                  ? 'Entry Held'
                  : 'Pending Check'}
              </div>
              <span className="text-[11px] text-slate-500">Exam Hall Access</span>
            </div>
            <div className="w-9 h-9 rounded-xl bg-blue-50 border border-blue-200 text-blue-600 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
          </div>
        </div>

        {/* Official E-Admit Card & Gate Entry Pass Section */}
        <section id="admit-card-section" className="scroll-mt-20">
          {isAdmitCardReleased ? (
            <div className="bg-white rounded-2xl border border-blue-200/85 p-5 sm:p-7 shadow-[0_8px_26px_-16px_rgba(29,78,216,0.25)]">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-blue-100">
                <div className="flex items-center space-x-3.5">
                  <div className="w-11 h-11 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-xs shadow-blue-600/25">
                    <Ticket className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg sm:text-xl font-display font-bold text-slate-900">
                        Official E-Admit Card &amp; Gate Entry Pass
                      </h2>
                      <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                        · Released &amp; Verified
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Begusarai Digital Examination Center 2026 — Download or print your official Hall Ticket
                    </p>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full lg:w-auto">
                  {releasedExams.length > 1 && (
                    <select
                      value={activeAdmitExam?.id || ''}
                      onChange={(e) => setSelectedAdmitExamId(e.target.value)}
                      aria-label="Select examination for admit card"
                      className="min-h-[44px] px-3.5 py-2 bg-blue-50 border border-blue-200 rounded-xl text-xs font-semibold text-blue-950 focus:bg-white focus:border-blue-500 outline-none"
                    >
                      {releasedExams.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          {ex.name}
                        </option>
                      ))}
                    </select>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowAdmitCard(true)}
                    className="min-h-[44px] px-5 py-2.5 bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white rounded-xl text-xs font-bold transition flex items-center justify-center space-x-2 shadow-xs shadow-blue-600/25 cursor-pointer whitespace-nowrap"
                  >
                    <Printer className="w-4 h-4 shrink-0" />
                    <span>Print / Save PDF Hall Ticket</span>
                  </button>
                </div>
              </div>

              <div className="mt-6 border border-blue-200 rounded-2xl overflow-hidden bg-white">
                <div className="bg-gradient-to-r from-[#0A1F58] via-[#133C9D] to-[#1D4ED8] bg-arch-grid text-white p-5 sm:p-6 text-center border-b border-blue-700">
                  <div className="inline-flex items-center space-x-2 text-sky-200 text-[11px] font-mono font-bold uppercase tracking-widest mb-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-300" />
                    <span>BEGUSARAI DIGITAL EXAMINATION CENTER · CBT 2026</span>
                  </div>
                  <h3 className="text-base sm:text-xl font-display font-extrabold tracking-tight text-white uppercase">
                    Computer Based Test (CBT) Provisional Admit Card
                  </h3>
                  <p className="text-xs text-blue-100 mt-1">
                    Hall Ticket &amp; Security Verification Slip for Center Entry
                  </p>
                </div>

                <div className="p-4 sm:p-6 grid grid-cols-1 md:grid-cols-3 gap-5 bg-blue-50/35">
                  <div className="md:col-span-2 space-y-4">
                    <div className="grid grid-cols-1 xs:grid-cols-2 gap-3 text-xs">
                      <div className="p-3 bg-white rounded-xl border border-blue-100">
                        <span className="text-blue-600 text-[10px] uppercase font-bold tracking-wider">Candidate Full Name</span>
                        <div className="font-bold text-slate-900 text-sm mt-0.5">{user?.name}</div>
                      </div>
                      <div className="p-3 bg-white rounded-xl border border-blue-100">
                        <span className="text-blue-600 text-[10px] uppercase font-bold tracking-wider">Roll Number</span>
                        <div className="font-mono font-bold text-blue-700 text-sm mt-0.5">{user?.roll_number}</div>
                      </div>
                      <div className="p-3 bg-white rounded-xl border border-blue-100 min-w-0">
                        <span className="text-blue-600 text-[10px] uppercase font-bold tracking-wider">Candidate Email</span>
                        <div className="font-medium text-slate-800 truncate mt-0.5">{user?.email}</div>
                      </div>
                      <div className="p-3 bg-white rounded-xl border border-blue-100">
                        <span className="text-blue-600 text-[10px] uppercase font-bold tracking-wider">Mobile Number</span>
                        <div className="font-medium text-slate-800 mt-0.5 font-mono">{user?.mobile || 'Not Provided'}</div>
                      </div>
                      <div className="p-3 bg-white rounded-xl border border-blue-100 xs:col-span-2">
                        <span className="text-blue-600 text-[10px] uppercase font-bold tracking-wider">Allocated Examination Paper</span>
                        <div className="font-bold text-slate-900 text-sm mt-0.5">
                          {activeAdmitExam?.name || 'All-India CBT Assessment & Mock Examination 2026'}
                        </div>
                      </div>
                    </div>

                    <div className="p-4 bg-blue-50 rounded-xl border border-blue-200 grid grid-cols-1 xs:grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                      <div>
                        <span className="text-blue-700 text-[10px] uppercase font-bold">Reporting Time</span>
                        <div className="font-bold text-slate-900 mt-0.5 flex items-center space-x-1">
                          <Clock className="w-3.5 h-3.5 text-blue-600" />
                          <span>
                            {activeAdmitExam?.start_datetime ? '30 Mins Before Start' : '08:30 AM (IST)'}
                          </span>
                        </div>
                      </div>
                      <div>
                        <span className="text-blue-700 text-[10px] uppercase font-bold">Gate Closure</span>
                        <div className="font-bold text-rose-700 mt-0.5">
                          {activeAdmitExam?.start_datetime ? '10 Mins Before Start' : '09:15 AM (Strict)'}
                        </div>
                      </div>
                      <div>
                        <span className="text-blue-700 text-[10px] uppercase font-bold">Desk / Seat</span>
                        <div className="font-mono font-bold text-blue-700 mt-0.5">
                          {user?.seat_number ||
                            (activeAdmitExam as any)?.student_seat_number ||
                            'Center Assigned Desk'}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="bg-white p-5 rounded-xl border border-blue-200 flex flex-col items-center justify-between text-center space-y-4">
                    <div className="w-24 h-24 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-center">
                      <UserIcon className="w-11 h-11 text-blue-600" />
                    </div>
                    <div className="space-y-1">
                      <div className="text-[10px] font-bold text-blue-600 uppercase tracking-wider">Gate Entry Token</div>
                      <div className="font-mono font-bold text-blue-950 bg-blue-50 px-3 py-1.5 rounded-lg border border-blue-200 text-xs tracking-wider">
                        {(user as any)?.entry_token ||
                          `GATE-${(user?.roll_number?.replace(/[^0-9]/g, '') || '851218').slice(-6)}`}
                      </div>
                    </div>
                    <div className="pt-2 border-t border-blue-100 text-[11px] text-slate-500 w-full">
                      <div className="font-bold text-emerald-700 flex items-center justify-center space-x-1">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Authorized Entry Slip</span>
                      </div>
                      <span className="text-[10px] text-slate-400">Begusarai Digital Center</span>
                    </div>
                  </div>
                </div>

                <div className="p-3.5 bg-blue-50/75 border-t border-blue-200 text-center text-xs text-blue-950 font-medium">
                  Important: Candidates must carry an original valid Photo Identity Card (Aadhaar, Voter ID, PAN, or Passport) along with this printed admit card.
                </div>
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-blue-200/85 p-8 sm:p-10 text-center space-y-4 shadow-2xs">
              <div className="w-14 h-14 rounded-2xl bg-rose-50 text-rose-600 border border-rose-200 flex items-center justify-center mx-auto">
                <Lock className="w-7 h-7" />
              </div>
              <div className="max-w-lg mx-auto">
                <span className="text-xs font-bold uppercase tracking-wider text-rose-700">
                  Official Admit Card Withheld
                </span>
                <h3 className="text-lg sm:text-xl font-display font-bold text-slate-900 mt-1.5">
                  Admit Card Temporarily Held by Administration
                </h3>
                <p className="text-xs text-slate-600 mt-2 leading-relaxed">
                  The center administrator has currently restricted your E-Admit Card download. Once released by the Examination Controller, you will be able to preview and print your hall ticket here.
                </p>
              </div>
              <button
                type="button"
                onClick={loadProfileData}
                className="min-h-[42px] px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition cursor-pointer inline-flex items-center space-x-2"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Check Release Status (Refresh)</span>
              </button>
            </div>
          )}
        </section>

        {/* Main Profile Form */}
        <form onSubmit={handleSubmit} className="space-y-6">
          <div className="bg-white rounded-2xl p-4 sm:p-8 border border-blue-200/85 shadow-[0_6px_22px_-16px_rgba(29,78,216,0.22)]">
            <div className="flex items-center space-x-3 mb-6 pb-4 border-b border-blue-100">
              <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-xs shadow-blue-600/20">
                <UserIcon className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-black text-slate-900 tracking-wide">
                  Candidate Identity &amp; Personal Records
                </h2>
                <p className="text-xs text-slate-500">
                  Official personal records encoded onto digital exam tickets and admit cards
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5 uppercase tracking-wide">
                  Full Name *
                </label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  required
                  className="w-full min-h-[44px] px-4 py-2.5 bg-blue-50/40 border border-blue-200 focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-100 rounded-xl text-sm sm:text-xs font-semibold text-slate-900 transition outline-none"
                  placeholder="e.g. Aman Kumar"
                />
              </div>

              <div>
                <label className="flex items-center justify-between gap-2 text-xs font-bold text-slate-700 mb-1.5 uppercase tracking-wide">
                  <span>Official Roll Number</span>
                  <span className="text-[10px] text-blue-600 font-mono font-bold">System Assigned</span>
                </label>
                <input
                  type="text"
                  value={user?.roll_number || ''}
                  readOnly
                  disabled
                  className="w-full min-h-[44px] px-4 py-2.5 bg-blue-50/70 border border-blue-200 rounded-xl text-sm sm:text-xs font-mono font-bold text-blue-900/75 cursor-not-allowed"
                />
              </div>

              <div>
                <label className="flex items-center justify-between gap-2 text-xs font-bold text-slate-700 mb-1.5 uppercase tracking-wide">
                  <span>Registered Email</span>
                  <span className="text-[10px] text-emerald-600 font-mono font-bold">Verified</span>
                </label>
                <input
                  type="email"
                  value={formData.email}
                  readOnly
                  disabled
                  className="w-full min-h-[44px] px-4 py-2.5 bg-blue-50/70 border border-blue-200 rounded-xl text-sm sm:text-xs font-mono text-blue-900/75 cursor-not-allowed"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5 uppercase tracking-wide">
                  Mobile Number
                </label>
                <input
                  type="tel"
                  value={formData.mobile}
                  onChange={(e) => setFormData({ ...formData, mobile: e.target.value })}
                  className="w-full min-h-[44px] px-4 py-2.5 bg-blue-50/40 border border-blue-200 focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-100 rounded-xl text-sm sm:text-xs font-semibold text-slate-900 transition outline-none"
                  placeholder="e.g. 9876543210"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5 uppercase tracking-wide">
                  Father / Guardian Name
                </label>
                <input
                  type="text"
                  value={formData.guardian_name}
                  onChange={(e) => setFormData({ ...formData, guardian_name: e.target.value })}
                  className="w-full min-h-[44px] px-4 py-2.5 bg-blue-50/40 border border-blue-200 focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-100 rounded-xl text-sm sm:text-xs font-semibold text-slate-900 transition outline-none"
                  placeholder="e.g. Ramesh Kumar"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5 uppercase tracking-wide">
                  Date of Birth
                </label>
                <input
                  type="date"
                  value={formData.dob}
                  onChange={(e) => setFormData({ ...formData, dob: e.target.value })}
                  className="w-full min-h-[44px] px-4 py-2.5 bg-blue-50/40 border border-blue-200 focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-100 rounded-xl text-sm sm:text-xs font-semibold text-slate-900 transition outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5 uppercase tracking-wide">
                  Gender
                </label>
                <select
                  value={formData.gender}
                  onChange={(e) => setFormData({ ...formData, gender: e.target.value })}
                  className="w-full min-h-[44px] px-4 py-2.5 bg-blue-50/40 border border-blue-200 focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-100 rounded-xl text-sm sm:text-xs font-semibold text-slate-900 transition outline-none"
                >
                  <option value="Male">Male</option>
                  <option value="Female">Female</option>
                  <option value="Other">Other</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5 uppercase tracking-wide">
                  Category
                </label>
                <select
                  value={formData.category}
                  onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                  className="w-full min-h-[44px] px-4 py-2.5 bg-blue-50/40 border border-blue-200 focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-100 rounded-xl text-sm sm:text-xs font-semibold text-slate-900 transition outline-none"
                >
                  <option value="General">General</option>
                  <option value="OBC">OBC</option>
                  <option value="EWS">EWS</option>
                  <option value="SC">SC</option>
                  <option value="ST">ST</option>
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-bold text-slate-700 mb-1.5 uppercase tracking-wide">
                  Residential Address / District / City
                </label>
                <input
                  type="text"
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                  className="w-full min-h-[44px] px-4 py-2.5 bg-blue-50/40 border border-blue-200 focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-100 rounded-xl text-sm sm:text-xs font-semibold text-slate-900 transition outline-none"
                  placeholder="e.g. Village/Town, Begusarai, Bihar - 851218"
                />
              </div>
            </div>
          </div>

          <div className="bg-white rounded-2xl p-4 sm:p-8 border border-blue-200/85 shadow-[0_6px_22px_-16px_rgba(29,78,216,0.22)]">
            <div className="flex items-center space-x-3 mb-6 pb-4 border-b border-blue-100">
              <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-xs shadow-blue-600/20">
                <Target className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-black text-slate-900 tracking-wide">
                  Examination Target &amp; Academic Credentials
                </h2>
                <p className="text-xs text-slate-500">
                  Customizes mock test recommendations, subject weightage, and examination pattern
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              {(() => {
                const knownExams = EXAM_TARGET_GROUPS.map((g) => g.exam);
                const matchesKnown = knownExams.includes(formData.target_exam);
                const selectedExam = isOtherTargetExam
                  ? '__other__'
                  : matchesKnown
                  ? formData.target_exam
                  : formData.target_exam
                  ? '__other__'
                  : '';
                return (
                  <div className="space-y-2.5">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1.5 uppercase tracking-wide">
                        Target Exam
                      </label>
                      <select
                        value={selectedExam}
                        onChange={(e) => {
                          const nextExam = e.target.value;
                          if (nextExam === '__other__') {
                            setIsOtherTargetExam(true);
                            setFormData({ ...formData, target_exam: '' });
                          } else {
                            setIsOtherTargetExam(false);
                            setFormData({ ...formData, target_exam: nextExam });
                          }
                        }}
                        className="w-full min-h-[44px] px-3 py-2.5 bg-blue-50/40 border border-blue-200 focus:bg-white focus:border-blue-600 focus:ring-2 focus:ring-blue-100 rounded-xl text-sm sm:text-xs font-semibold text-slate-900 transition outline-none"
                      >
                        <option value="">Select Exam</option>
                        {EXAM_TARGET_GROUPS.map((g) => (
                          <option key={g.exam} value={g.exam}>
                            {g.exam}
                          </option>
                        ))}
                        <option value="__other__">Other</option>
                      </select>
                    </div>

                    {selectedExam === '__other__' && (
                      <input
                        type="text"
                        value={formData.target_exam}
                        onChange={(e) => setFormData({ ...formData, target_exam: e.target.value })}
                        placeholder="Enter your target exam name"
                        className="w-full min-h-[42px] px-3.5 py-2 bg-blue-50/40 border border-blue-200 focus:bg-white focus:border-blue-600 rounded-xl text-xs font-semibold text-slate-900 outline-none"
                      />
                    )}
                  </div>
                );
              })()}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5 uppercase tracking-wide">
                  Highest Educational Qualification
                </label>
                <select
                  value={formData.qualification}
                  onChange={(e) => setFormData({ ...formData, qualification: e.target.value })}
                  className="w-full min-h-[44px] px-4 py-2.5 bg-blue-50/40 border border-blue-200 focus:bg-white focus:border-blue-600 focus:ring-2 focus:ring-blue-100 rounded-xl text-sm sm:text-xs font-semibold text-slate-900 transition outline-none"
                >
                  <option value="Matriculation (10th)">10th Pass (Matriculation)</option>
                  <option value="Intermediate (12th)">12th Intermediate</option>
                  <option value="Diploma / ITI">Diploma / ITI</option>
                  <option value="Graduation">Graduate (Bachelor Degree)</option>
                  <option value="Post Graduation">Post Graduate (Master Degree)</option>
                </select>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-2xl p-4 sm:p-8 border border-blue-200/85 shadow-[0_6px_22px_-16px_rgba(29,78,216,0.22)]">
            <div className="flex items-center space-x-3 mb-6 pb-4 border-b border-blue-100">
              <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-xs shadow-blue-600/20">
                <KeyRound className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-black text-slate-900 tracking-wide">
                  Terminal Security &amp; Password Management
                </h2>
                <p className="text-xs text-slate-500">
                  Update your candidate login credentials. Leave blank if you wish to retain your existing password
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5 uppercase tracking-wide">
                  Current Password
                </label>
                <input
                  type="password"
                  value={formData.current_password}
                  onChange={(e) => setFormData({ ...formData, current_password: e.target.value })}
                  className="w-full min-h-[44px] px-4 py-2.5 bg-blue-50/40 border border-blue-200 focus:bg-white focus:border-blue-600 focus:ring-2 focus:ring-blue-100 rounded-xl text-sm sm:text-xs font-semibold text-slate-900 transition outline-none"
                  placeholder="Required if changing"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5 uppercase tracking-wide">
                  New Password
                </label>
                <input
                  type="password"
                  value={formData.new_password}
                  onChange={(e) => setFormData({ ...formData, new_password: e.target.value })}
                  className="w-full min-h-[44px] px-4 py-2.5 bg-blue-50/40 border border-blue-200 focus:bg-white focus:border-blue-600 focus:ring-2 focus:ring-blue-100 rounded-xl text-sm sm:text-xs font-semibold text-slate-900 transition outline-none"
                  placeholder="Min. 6 characters"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5 uppercase tracking-wide">
                  Confirm New Password
                </label>
                <input
                  type="password"
                  value={formData.confirm_password}
                  onChange={(e) => setFormData({ ...formData, confirm_password: e.target.value })}
                  className="w-full min-h-[44px] px-4 py-2.5 bg-blue-50/40 border border-blue-200 focus:bg-white focus:border-blue-600 focus:ring-2 focus:ring-blue-100 rounded-xl text-sm sm:text-xs font-semibold text-slate-900 transition outline-none"
                  placeholder="Repeat new password"
                />
              </div>
            </div>
          </div>

          <div className="sm:sticky sm:bottom-4 z-20 bg-white/95 backdrop-blur-md border border-blue-200 p-3.5 sm:p-4 rounded-2xl shadow-md shadow-blue-900/10 flex flex-col sm:flex-row items-center justify-between gap-2.5 sm:gap-4">
            <div className="hidden sm:flex items-center gap-2 text-xs text-blue-900/75">
              <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
              <span>All updates are encrypted and synchronized instantly with center examination records.</span>
            </div>

            <div className="grid grid-cols-2 sm:flex items-center gap-2.5 sm:gap-3 w-full sm:w-auto justify-end">
              {onBackToDashboard && (
                <button
                  type="button"
                  onClick={onBackToDashboard}
                  className="min-h-[46px] px-4 sm:px-5 py-2.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-900 border border-blue-200 text-xs font-bold transition cursor-pointer whitespace-nowrap"
                >
                  Cancel
                </button>
              )}

              <button
                type="submit"
                disabled={saving}
                className={`${onBackToDashboard ? 'col-span-1' : 'col-span-2'} w-full sm:w-auto min-h-[46px] px-5 sm:px-8 py-2.5 bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 active:scale-98 text-white font-extrabold text-xs rounded-xl shadow-md shadow-blue-700/25 transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 whitespace-nowrap`}
              >
                {saving ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                    <span>Saving...</span>
                  </>
                ) : (
                  <>
                    <Save className="w-4 h-4 shrink-0" />
                    <span>Save Changes</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      </div>

      {showAdmitCard && isAdmitCardReleased && user && (
        <OfficialAdmitCardModal
          data={{
            student_name: user.name,
            roll_number: user.roll_number,
            email: user.email,
            mobile: user.mobile,
            guardian_name: user.guardian_name || undefined,
            category: user.category || undefined,
            seat_number:
              user.seat_number ||
              (activeAdmitExam as any)?.student_seat_number ||
              undefined,
            entry_token: (user as any).entry_token || undefined,
            verification_status: (stats?.verification_status as any) || undefined,
            exam_name:
              activeAdmitExam?.name ||
              'Begusarai Digital Center - CBT Assessment & Mock Examination 2026',
            exam_id: activeAdmitExam?.id || undefined,
            duration_minutes: activeAdmitExam?.duration_minutes || 60,
            start_datetime: activeAdmitExam?.start_datetime || undefined,
          }}
          onClose={() => setShowAdmitCard(false)}
        />
      )}
    </div>
  );
};
