import React, { useState, useEffect, useRef } from 'react';
import { api, authFetch } from '../../api/client';
import { CandidateVerification as CandidateType, VerificationExamSummary, VerificationStats } from '../../types';
import { CameraQrScannerModal } from './CameraQrScannerModal';
import { OfficialAdmitCardModal } from '../common/OfficialAdmitCardModal';
import {
  UserCheck,
  CheckCircle2,
  Clock,
  ShieldAlert,
  Search,
  ScanLine,
  Printer,
  Download,
  ShieldCheck,
  RefreshCw,
  Check,
  AlertTriangle,
  User,
  Camera,
  BookOpen
} from 'lucide-react';

export const CandidateVerification: React.FC = () => {
  const [exams, setExams] = useState<VerificationExamSummary[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string>('');
  const [candidates, setCandidates] = useState<CandidateType[]>([]);
  const [stats, setStats] = useState<VerificationStats>({ total: 0, verified: 0, pending: 0, rejected: 0 });
  const [requireGateVerification, setRequireGateVerification] = useState<boolean>(true);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);

  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [quickScanInput, setQuickScanInput] = useState<string>('');
  const [scannedCandidate, setScannedCandidate] = useState<CandidateType | null>(null);
  const [scanMessage, setScanMessage] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);

  const [isCameraScannerOpen, setIsCameraScannerOpen] = useState<boolean>(false);

  const [deskNotes, setDeskNotes] = useState<string>('Identity Card & Photo Verified');
  const [seatNumber, setSeatNumber] = useState<string>('');

  const [selectedCandidateIds, setSelectedCandidateIds] = useState<string[]>([]);
  const [admitCardCandidate, setAdmitCardCandidate] = useState<CandidateType | null>(null);

  const scanInputRef = useRef<HTMLInputElement>(null);

  const loadExams = async () => {
    try {
      const res = await api.getVerificationExams();
      setExams(res.exams);
      setRequireGateVerification(res.require_gate_verification);
      if (res.exams.length > 0 && !selectedExamId) {
        const liveExam = res.exams.find((e: VerificationExamSummary) => e.status === 'live') || res.exams.find((e: VerificationExamSummary) => e.status === 'scheduled') || res.exams[0];
        setSelectedExamId(liveExam.id);
      }
    } catch (err: any) {
      console.error('Failed to load exams for verification:', err);
    }
  };

  useEffect(() => {
    loadExams();
  }, []);

  const loadCandidates = async (examId: string) => {
    if (!examId) return;
    try {
      setActionLoading(true);
      const res = await api.getExamCandidates(examId, searchTerm, filterStatus);
      setCandidates(res.candidates);
      setStats(res.stats);
      setRequireGateVerification(res.require_gate_verification);
    } catch (err: any) {
      console.error('Failed to load exam candidates:', err);
    } finally {
      setActionLoading(false);
    }
  };

  useEffect(() => {
    if (selectedExamId) {
      loadCandidates(selectedExamId);
      setSelectedCandidateIds([]);
      setScannedCandidate(null);
      setScanMessage(null);
    }
  }, [selectedExamId, filterStatus]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (selectedExamId) {
        loadCandidates(selectedExamId);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  const handleQuickScan = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!quickScanInput.trim()) return;

    setScanMessage(null);
    try {
      const res = await api.lookupCandidate(selectedExamId, quickScanInput.trim());
      setScannedCandidate(res.candidate);
      setSeatNumber(res.candidate.seat_number || '');
      setDeskNotes(res.candidate.desk_notes || 'Identity Card & Photo Verified');

      const examMatched = res.candidate.exam_id === selectedExamId;
      setScanMessage({
        text: `Candidate Verified: ${res.candidate.student_name} (${res.candidate.roll_number}) | Registered for: ${res.candidate.exam_name || 'CBT Assessment'} ${examMatched ? '✓ (Matches Active Exam)' : '• (Enrolled for test)'}`,
        type: 'success'
      });
    } catch (err: any) {
      setScannedCandidate(null);
      setScanMessage({
        text: err.message || 'No registered candidate found with this Roll Number, Email or Barcode in the system.',
        type: 'error'
      });
    }
  };

  const handleCameraQrScanned = async (decodedIdentifier: string) => {
    setIsCameraScannerOpen(false);
    const cleanId = decodedIdentifier.trim();
    setQuickScanInput(cleanId);

    if (!cleanId) return;

    setScanMessage(null);
    try {
      const res = await api.lookupCandidate(selectedExamId, cleanId);
      setScannedCandidate(res.candidate);
      setSeatNumber(res.candidate.seat_number || '');
      setDeskNotes(res.candidate.desk_notes || 'Identity Card & QR Code Verified at Gate');

      const examMatched = res.candidate.exam_id === selectedExamId;
      setScanMessage({
        text: `QR Verified: ${res.candidate.student_name} (${res.candidate.roll_number}) | Exam: ${res.candidate.exam_name || 'CBT Exam'} ${examMatched ? '✓' : ''} | Status: Registered (${res.candidate.registration_status || 'Active'})`,
        type: 'success'
      });
    } catch (err: any) {
      setScannedCandidate(null);
      setScanMessage({
        text: err.message || `No candidate found matching scanned QR code: "${cleanId}". Candidate is not registered.`,
        type: 'error'
      });
    }
  };

  const handleVerifyCandidate = async (
    studentId: string,
    status: 'verified' | 'pending' | 'rejected',
    customSeat?: string,
    customNotes?: string
  ) => {
    if (!selectedExamId) return;
    try {
      setActionLoading(true);
      const res = await api.verifyCandidate({
        exam_id: selectedExamId,
        student_id: studentId,
        status,
        seat_number: customSeat || seatNumber || undefined,
        desk_notes: customNotes || deskNotes || undefined
      });

      setCandidates(prev =>
        prev.map(c => (c.student_id === studentId ? { ...c, ...res.verification } : c))
      );

      if (scannedCandidate && scannedCandidate.student_id === studentId) {
        setScannedCandidate(prev => (prev ? { ...prev, ...res.verification } : null));
      }

      setScanMessage({
        text: res.message,
        type: status === 'verified' ? 'success' : 'info'
      });

      const statsRes = await api.getExamCandidates(selectedExamId, searchTerm, filterStatus);
      setStats(statsRes.stats);
    } catch (err: any) {
      setScanMessage({ text: err.message || 'Verification update failed', type: 'error' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleBulkVerify = async (status: 'verified' | 'pending' | 'rejected' = 'verified') => {
    if (!selectedExamId || selectedCandidateIds.length === 0) return;
    try {
      setActionLoading(true);
      await api.bulkVerifyCandidates({
        exam_id: selectedExamId,
        student_ids: selectedCandidateIds,
        status
      });
      const count = selectedCandidateIds.length;
      setSelectedCandidateIds([]);
      await loadCandidates(selectedExamId);
      setScanMessage({
        text: `Successfully updated ${count} candidates to ${status.toUpperCase()}!`,
        type: 'success'
      });
    } catch (err: any) {
      setScanMessage({ text: err.message || 'Bulk verify failed', type: 'error' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleTogglePolicy = async () => {
    const nextVal = !requireGateVerification;
    try {
      const res = await api.setGateVerificationPolicy(nextVal);
      setRequireGateVerification(res.require_gate_verification);
      setScanMessage({
        text: res.message,
        type: 'info'
      });
    } catch (err: any) {
      setScanMessage({ text: err.message || 'Failed to update policy', type: 'error' });
    }
  };

  const handleExportGateSheet = async () => {
    if (!selectedExamId) return;
    setExporting(true);
    try {
      const res = await authFetch(`/api/verification/export/${selectedExamId}`);
      if (!res.ok) {
        throw new Error('Failed to export gate sheet');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `gate_verification_${selectedExamId}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setScanMessage({ text: err.message || 'Export failed', type: 'error' });
    } finally {
      setExporting(false);
    }
  };

  const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked) {
      setSelectedCandidateIds(candidates.map(c => c.student_id));
    } else {
      setSelectedCandidateIds([]);
    }
  };

  const handleSelectOne = (studentId: string) => {
    setSelectedCandidateIds(prev =>
      prev.includes(studentId) ? prev.filter(id => id !== studentId) : [...prev, studentId]
    );
  };

  const currentExam = exams.find(e => e.id === selectedExamId);

  return (
    <div className="p-3.5 sm:p-6 lg:p-8 space-y-5 sm:space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-widest text-blue-600">
            Gate Verification Desk
          </p>
          <h1 className="font-display text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight mt-0.5 flex items-center gap-2">
            <UserCheck className="w-6 h-6 text-blue-600 shrink-0" />
            <span>Gate Entry &amp; Candidate Verification</span>
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Verify registered students, allocate exam seats, grant gate admission, and enforce hall security.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
          <div className="w-full sm:w-auto min-h-[44px] flex items-center justify-between sm:justify-start bg-white px-3.5 py-2 rounded-xl border border-slate-200 shadow-2xs space-x-2.5">
            <ShieldCheck className={`w-4 h-4 shrink-0 ${requireGateVerification ? 'text-emerald-600' : 'text-slate-400'}`} />
            <div className="text-left flex-1 sm:flex-initial">
              <div className="text-[11px] font-bold text-slate-800 leading-tight">Strict Gate Check</div>
              <div className="text-[10px] text-slate-500">
                {requireGateVerification ? 'Enforced · Admin approval' : 'Open Entry Mode'}
              </div>
            </div>
            <button
              type="button"
              onClick={handleTogglePolicy}
              aria-label="Toggle Strict Gate Check"
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden ${
                requireGateVerification ? 'bg-emerald-600' : 'bg-slate-300'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${
                  requireGateVerification ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {selectedExamId && (
            <button
              type="button"
              onClick={handleExportGateSheet}
              disabled={exporting}
              className="flex-1 sm:flex-initial min-h-[44px] px-3.5 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-bold rounded-xl shadow-2xs flex items-center justify-center space-x-1.5 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>{exporting ? 'Exporting...' : 'Export Gate Sheet'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => selectedExamId && loadCandidates(selectedExamId)}
            disabled={actionLoading}
            className="flex-1 sm:flex-initial min-h-[44px] px-3.5 py-2 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold rounded-xl border border-blue-200 flex items-center justify-center space-x-1.5 transition cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${actionLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1 flex-1 min-w-0">
            <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
              Active Examination for Gate Verification *
            </label>
            <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
              <select
                value={selectedExamId}
                onChange={(e) => setSelectedExamId(e.target.value)}
                className="w-full sm:w-96 min-w-0 max-w-full min-h-[44px] px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-sm sm:text-xs text-slate-900 focus:bg-white focus:ring-2 focus:ring-indigo-500 focus:outline-hidden transition"
              >
                {exams.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.name} ({(ex.status || 'draft').toUpperCase()} • {ex.duration_minutes}m • {ex.total_marks} marks)
                  </option>
                ))}
              </select>

              {currentExam && (
                <span
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold uppercase tracking-wider ${
                    currentExam.status === 'live'
                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                      : currentExam.status === 'scheduled'
                      ? 'bg-blue-100 text-blue-800 border border-blue-300'
                      : 'bg-slate-100 text-slate-700 border border-slate-300'
                  }`}
                >
                  {currentExam.status}
                </span>
              )}
            </div>
          </div>

          <div className="text-xs text-slate-500 md:text-right tabular-nums">
            <div>Center Verification Desk: <strong>Invigilator Gate 1</strong></div>
            <div className="text-[11px] text-slate-400">Total Registered Candidates: <strong>{stats.total}</strong></div>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-3.5 pt-3 border-t border-slate-100 tabular-nums">
          <div className="bg-white rounded-xl p-4 border border-slate-200 flex flex-col justify-between">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500">Total Candidates</span>
              <User className="w-4 h-4 text-slate-400 shrink-0" />
            </div>
            <div className="font-display text-2xl font-extrabold text-slate-900 mt-1.5">{stats.total}</div>
            <span className="text-[11px] text-slate-400 mt-0.5">Registered for test</span>
          </div>

          <div className="bg-white rounded-xl p-4 border border-slate-200 flex flex-col justify-between">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500">Verified &amp; Admitted</span>
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            </div>
            <div className="font-display text-2xl font-extrabold text-emerald-600 mt-1.5">{stats.verified}</div>
            <span className="text-[11px] text-slate-500 font-medium mt-0.5">
              {stats.total > 0 ? `${Math.round((stats.verified / stats.total) * 100)}% entered` : '0% entered'}
            </span>
          </div>

          <div className="bg-white rounded-xl p-4 border border-slate-200 flex flex-col justify-between">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500">Pending at Gate</span>
              <Clock className="w-4 h-4 text-amber-600 shrink-0" />
            </div>
            <div className="font-display text-2xl font-extrabold text-amber-600 mt-1.5">{stats.pending}</div>
            <span className="text-[11px] text-slate-500 font-medium mt-0.5">Awaiting verification</span>
          </div>

          <div className="bg-white rounded-xl p-4 border border-slate-200 flex flex-col justify-between">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500">Denied / Flagged</span>
              <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0" />
            </div>
            <div className="font-display text-2xl font-extrabold text-rose-600 mt-1.5">{stats.rejected}</div>
            <span className="text-[11px] text-slate-500 font-medium mt-0.5">Entry rejected</span>
          </div>
        </div>
      </div>

      <div className="bg-[#0F172A] bg-arch-grid border border-slate-800 rounded-2xl p-4 sm:p-6 text-white shadow-lg space-y-4 sm:space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <div className="flex items-center space-x-2 text-blue-400 text-[11px] font-bold uppercase tracking-widest">
              <ScanLine className="w-4 h-4 shrink-0" />
              <span>Instant Gate Scanner &amp; Roll Look-up</span>
            </div>
            <h2 className="font-display text-lg sm:text-xl font-extrabold tracking-tight text-white mt-1">
              Verify Candidate at Examination Hall Gate
            </h2>
          </div>
          <span className="text-[11px] font-mono text-slate-400 self-start sm:self-auto">
            Barcode · QR · Keyboard Ready
          </span>
        </div>

        <div className="flex flex-col sm:flex-row gap-3">
          <form onSubmit={handleQuickScan} className="flex-1 flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-blue-300">
                <Search className="w-5 h-5" />
              </div>
              <input
                ref={scanInputRef}
                type="text"
                value={quickScanInput}
                onChange={(e) => setQuickScanInput(e.target.value)}
                placeholder="Scan Barcode or Type Roll Number / Email / Mobile..."
                className="w-full min-h-[48px] pl-11 pr-4 py-3 bg-white/10 border border-white/20 rounded-xl text-white placeholder-slate-400 font-mono text-sm sm:text-base focus:bg-white/15 focus:border-blue-400 focus:outline-hidden transition"
              />
            </div>

            <button
              type="submit"
              className="min-h-[48px] px-5 py-3 bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white font-bold text-xs sm:text-sm rounded-xl shadow-md transition flex items-center justify-center space-x-2 cursor-pointer shrink-0 whitespace-nowrap"
            >
              <ScanLine className="w-4 h-4 shrink-0" />
              <span>Search Candidate</span>
            </button>
          </form>

          <button
            type="button"
            onClick={() => setIsCameraScannerOpen(true)}
            className="min-h-[48px] px-5 py-3 bg-emerald-500 hover:bg-emerald-400 active:bg-emerald-600 text-slate-950 font-black text-xs sm:text-sm rounded-xl shadow-lg transition flex items-center justify-center space-x-2 cursor-pointer shrink-0 whitespace-nowrap"
          >
            <Camera className="w-5 h-5 stroke-[2.5] shrink-0" />
            <span>Scan Admit Card QR</span>
          </button>
        </div>

        {scanMessage && (
          <div
            className={`p-3.5 rounded-xl text-xs flex items-center space-x-2 font-medium ${
              scanMessage.type === 'success'
                ? 'bg-emerald-500/20 border border-emerald-400/40 text-emerald-200'
                : scanMessage.type === 'error'
                ? 'bg-rose-500/20 border border-rose-400/40 text-rose-200'
                : 'bg-indigo-500/20 border border-indigo-400/40 text-indigo-200'
            }`}
          >
            {scanMessage.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
            ) : scanMessage.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
            ) : (
              <UserCheck className="w-4 h-4 shrink-0 text-indigo-400" />
            )}
            <span>{scanMessage.text}</span>
          </div>
        )}

        {scannedCandidate && (
          <div className="bg-white/10 backdrop-blur-md border border-white/20 rounded-2xl p-3.5 sm:p-5 text-white space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/10">
              <div className="flex items-start sm:items-center space-x-3 sm:space-x-4 min-w-0">
                <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-indigo-600 text-white flex items-center justify-center font-black text-lg sm:text-xl shadow-lg border-2 border-indigo-300 shrink-0">
                  {(scannedCandidate.student_name || 'C').slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base sm:text-lg font-black text-white">{scannedCandidate.student_name}</h3>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider ${
                        scannedCandidate.verification_status === 'verified'
                          ? 'bg-emerald-400 text-slate-950 font-bold'
                          : scannedCandidate.verification_status === 'rejected'
                          ? 'bg-rose-500 text-white'
                          : 'bg-amber-400 text-slate-950 font-bold'
                      }`}
                    >
                      {scannedCandidate.verification_status === 'verified'
                        ? 'GATE VERIFIED (ENTRY ALLOWED)'
                        : scannedCandidate.verification_status === 'rejected'
                        ? 'ENTRY DENIED'
                        : 'PENDING GATE VERIFICATION'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-1.5 text-xs text-slate-300">
                    <span>
                      Exam: <strong className="text-white">{scannedCandidate.exam_name || 'General CBT Assessment'}</strong>
                    </span>
                    <span className="text-slate-500">·</span>
                    <span className="text-emerald-300 font-semibold">
                      {scannedCandidate.registration_status === 'active' ? 'Registered & Active' : 'Registered'}
                    </span>
                    {scannedCandidate.category && (
                      <>
                        <span className="text-slate-500">·</span>
                        <span>Cat: {scannedCandidate.category}</span>
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-300 mt-1 font-mono">
                    <span>Roll: <strong>{scannedCandidate.roll_number}</strong></span>
                    <span className="text-slate-500">·</span>
                    <span className="break-all">{scannedCandidate.email}</span>
                    {scannedCandidate.mobile && (
                      <>
                        <span className="text-slate-500">·</span>
                        <span>Mob: {scannedCandidate.mobile}</span>
                      </>
                    )}
                    {scannedCandidate.guardian_name && (
                      <>
                        <span className="text-slate-500">·</span>
                        <span className="font-sans text-slate-300">Guardian: {scannedCandidate.guardian_name}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {scannedCandidate.entry_token && (
                <div className="bg-white/10 px-3.5 py-1.5 rounded-xl border border-white/20 text-center font-mono shrink-0">
                  <span className="text-[10px] uppercase text-indigo-300 block font-bold">Gate Entry Pass Token</span>
                  <strong className="text-sm text-emerald-400 font-bold">{scannedCandidate.entry_token}</strong>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
              <div>
                <label className="block text-[11px] font-bold text-indigo-200 mb-1">
                  Seat / Room / Lab Number Allocation
                </label>
                <input
                  type="text"
                  value={seatNumber}
                  onChange={(e) => setSeatNumber(e.target.value)}
                  placeholder="e.g. Lab 2 / Desk A-14"
                  className="w-full min-h-[44px] px-3 py-2 bg-white/10 border border-white/20 rounded-xl text-sm sm:text-xs text-white placeholder-slate-400 focus:bg-white/20 focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-indigo-200 mb-1">
                  Verification Desk Notes
                </label>
                <input
                  type="text"
                  value={deskNotes}
                  onChange={(e) => setDeskNotes(e.target.value)}
                  placeholder="e.g. Identity Card & Biometric Matched"
                  className="w-full min-h-[44px] px-3 py-2 bg-white/10 border border-white/20 rounded-xl text-sm sm:text-xs text-white placeholder-slate-400 focus:bg-white/20 focus:outline-hidden"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2.5 sm:gap-3 pt-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => handleVerifyCandidate(scannedCandidate.student_id, 'verified')}
                disabled={actionLoading}
                className="col-span-2 sm:col-span-1 min-h-[44px] px-5 py-2.5 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-black text-xs rounded-xl shadow-md transition flex items-center justify-center space-x-2 cursor-pointer whitespace-nowrap"
              >
                <Check className="w-4 h-4 stroke-[3] shrink-0" />
                <span>Approve &amp; Grant Entry</span>
              </button>

              <button
                type="button"
                onClick={() => setAdmitCardCandidate(scannedCandidate)}
                className="min-h-[44px] px-4 py-2.5 bg-white/15 hover:bg-white/25 text-white font-bold text-xs rounded-xl transition flex items-center justify-center space-x-2 cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-4 h-4 shrink-0" />
                <span>Print Slip</span>
              </button>

              {scannedCandidate.verification_status === 'verified' ? (
                <button
                  type="button"
                  onClick={() => handleVerifyCandidate(scannedCandidate.student_id, 'pending')}
                  disabled={actionLoading}
                  className="min-h-[44px] px-3.5 py-2.5 bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 font-bold text-xs rounded-xl border border-amber-400/40 transition flex items-center justify-center cursor-pointer whitespace-nowrap"
                >
                  Revoke Entry
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleVerifyCandidate(scannedCandidate.student_id, 'rejected')}
                  disabled={actionLoading}
                  className="min-h-[44px] px-3.5 py-2.5 bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 font-bold text-xs rounded-xl border border-rose-400/40 transition flex items-center justify-center cursor-pointer whitespace-nowrap"
                >
                  Deny Entry
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="p-3.5 sm:p-5 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3 sm:gap-4">
          <div className="grid grid-cols-2 sm:inline-flex items-center gap-1.5 bg-slate-100 p-1.5 rounded-xl w-full md:w-auto tabular-nums">
            <button
              type="button"
              onClick={() => setFilterStatus('all')}
              className={`min-h-[44px] sm:min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer flex items-center justify-between sm:justify-center gap-1.5 whitespace-nowrap ${
                filterStatus === 'all'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>All</span>
              <span className="text-[11px] font-mono opacity-75">({stats.total})</span>
            </button>
            <button
              type="button"
              onClick={() => setFilterStatus('pending')}
              className={`min-h-[44px] sm:min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer flex items-center justify-between sm:justify-center gap-1.5 whitespace-nowrap ${
                filterStatus === 'pending'
                  ? 'bg-amber-500 text-white shadow-2xs'
                  : 'text-amber-800 hover:bg-amber-100/50'
              }`}
            >
              <span>Pending</span>
              <span className="text-[11px] font-mono opacity-80">({stats.pending})</span>
            </button>
            <button
              type="button"
              onClick={() => setFilterStatus('verified')}
              className={`min-h-[44px] sm:min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer flex items-center justify-between sm:justify-center gap-1.5 whitespace-nowrap ${
                filterStatus === 'verified'
                  ? 'bg-emerald-600 text-white shadow-2xs'
                  : 'text-emerald-800 hover:bg-emerald-100/50'
              }`}
            >
              <span>Admitted</span>
              <span className="text-[11px] font-mono opacity-80">({stats.verified})</span>
            </button>
            <button
              type="button"
              onClick={() => setFilterStatus('rejected')}
              className={`min-h-[44px] sm:min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer flex items-center justify-between sm:justify-center gap-1.5 whitespace-nowrap ${
                filterStatus === 'rejected'
                  ? 'bg-rose-600 text-white shadow-2xs'
                  : 'text-rose-800 hover:bg-rose-100/50'
              }`}
            >
              <span>Denied</span>
              <span className="text-[11px] font-mono opacity-80">({stats.rejected})</span>
            </button>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 w-full md:w-auto">
            {selectedCandidateIds.length > 0 && (
              <button
                type="button"
                onClick={() => handleBulkVerify('verified')}
                disabled={actionLoading}
                className="w-full sm:w-auto min-h-[44px] px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-xs flex items-center justify-center space-x-1.5 cursor-pointer whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5 stroke-[3] shrink-0" />
                <span>Admit Selected ({selectedCandidateIds.length})</span>
              </button>
            )}

            <div className="relative flex-1 sm:flex-initial min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Filter by name, roll, email..."
                className="w-full sm:w-64 min-h-[44px] pl-9 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-sm sm:text-xs text-slate-800 focus:bg-white focus:outline-hidden"
              />
            </div>
          </div>
        </div>

        {/* Mobile Select-All Bar */}
        {candidates.length > 0 && (
          <div className="md:hidden px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
            <label className="flex items-center space-x-2.5 font-bold text-slate-700 cursor-pointer min-h-[36px]">
              <input
                type="checkbox"
                checked={candidates.length > 0 && selectedCandidateIds.length === candidates.length}
                onChange={handleSelectAll}
                className="w-5 h-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>Select All ({candidates.length})</span>
            </label>
            <span className="font-semibold text-slate-500 tabular-nums">
              {selectedCandidateIds.length > 0 ? `${selectedCandidateIds.length} selected` : 'Gate Roster'}
            </span>
          </div>
        )}

        {/* Mobile Card View */}
        <div className="md:hidden divide-y divide-slate-100">
          {candidates.length === 0 ? (
            <div className="py-12 px-4 text-center text-slate-400">
              <UserCheck className="w-10 h-10 mx-auto text-slate-300 mb-2" />
              <p className="font-semibold text-slate-600 text-sm">No registered candidates found</p>
              <p className="text-slate-400 text-xs mt-1">
                Candidates will automatically appear here once registered.
              </p>
            </div>
          ) : (
            candidates.map((candidate) => {
              const isSelected = selectedCandidateIds.includes(candidate.student_id);
              const isVerified = candidate.verification_status === 'verified';
              const isRejected = candidate.verification_status === 'rejected';

              return (
                <div
                  key={candidate.student_id}
                  className={`p-3.5 space-y-3 transition-colors ${isSelected ? 'bg-indigo-50/40' : 'bg-white'}`}
                >
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start space-x-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => handleSelectOne(candidate.student_id)}
                        className="w-5 h-5 mt-1 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 shrink-0"
                      />
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold text-xs shrink-0 ${
                          isVerified
                            ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                            : isRejected
                            ? 'bg-rose-100 text-rose-800 border border-rose-300'
                            : 'bg-slate-100 text-slate-700 border border-slate-200'
                        }`}
                      >
                        {(candidate.student_name || 'C').slice(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="font-bold text-sm text-slate-900 leading-tight truncate">
                          {candidate.student_name}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                          {candidate.email}
                        </div>
                        {candidate.mobile && (
                          <div className="text-[11px] font-mono text-slate-500">{candidate.mobile}</div>
                        )}
                      </div>
                    </div>

                    <span className="font-mono font-bold text-xs text-slate-800 shrink-0 tabular-nums">
                      {candidate.roll_number}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                    {isVerified ? (
                      <span className="inline-flex items-center space-x-1 font-bold text-emerald-700">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        <span>Admitted</span>
                      </span>
                    ) : isRejected ? (
                      <span className="inline-flex items-center space-x-1 font-bold text-rose-700">
                        <ShieldAlert className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                        <span>Denied</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center space-x-1 font-bold text-amber-700">
                        <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                        <span>Pending Gate</span>
                      </span>
                    )}

                    <span className="text-slate-300">·</span>

                    {candidate.seat_number ? (
                      <span className="font-semibold text-slate-700 tabular-nums">
                        Seat {candidate.seat_number}
                      </span>
                    ) : (
                      <span className="text-slate-400">Seat Unassigned</span>
                    )}

                    <span className="text-slate-300">·</span>

                    {candidate.attempt_status === 'completed' ? (
                      <span className="text-blue-700 font-semibold">Finished Test</span>
                    ) : candidate.attempt_status === 'in_progress' ? (
                      <span className="text-emerald-700 font-semibold">Inside Hall</span>
                    ) : (
                      <span className="text-slate-400">Not Started</span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    {!isVerified ? (
                      <button
                        type="button"
                        onClick={() => handleVerifyCandidate(candidate.student_id, 'verified')}
                        className="flex-1 min-h-[44px] px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl transition flex items-center justify-center space-x-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Check className="w-3.5 h-3.5 stroke-[3] shrink-0" />
                        <span>Verify &amp; Admit</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleVerifyCandidate(candidate.student_id, 'pending')}
                        className="flex-1 min-h-[44px] px-3 py-2 text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-xl text-xs transition font-bold cursor-pointer whitespace-nowrap"
                      >
                        Revoke Entry
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setAdmitCardCandidate(candidate)}
                      className="min-h-[44px] px-3.5 py-2 text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      <Printer className="w-3.5 h-3.5 shrink-0" />
                      <span>Slip</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Table View */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full min-w-[780px] text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[11px]">
                <th className="py-3 px-4 w-10 text-center">
                  <input
                    type="checkbox"
                    checked={candidates.length > 0 && selectedCandidateIds.length === candidates.length}
                    onChange={handleSelectAll}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                </th>
                <th className="py-3 px-4">Candidate Details</th>
                <th className="py-3 px-4">Roll Number</th>
                <th className="py-3 px-4">Seat / Room</th>
                <th className="py-3 px-4">Gate Status</th>
                <th className="py-3 px-4">Exam Activity</th>
                <th className="py-3 px-4 text-right">Quick Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {candidates.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    <UserCheck className="w-10 h-10 mx-auto text-slate-300 mb-2" />
                    <p className="font-semibold text-slate-600">No registered candidates found</p>
                    <p className="text-slate-400 text-xs mt-1">
                      Candidates will automatically appear here once registered.
                    </p>
                  </td>
                </tr>
              ) : (
                candidates.map((candidate) => {
                  const isSelected = selectedCandidateIds.includes(candidate.student_id);
                  const isVerified = candidate.verification_status === 'verified';
                  const isRejected = candidate.verification_status === 'rejected';

                  return (
                    <tr
                      key={candidate.student_id}
                      className={`hover:bg-slate-50/70 transition-colors ${
                        isSelected ? 'bg-indigo-50/40' : ''
                      }`}
                    >
                      <td className="py-3 px-4 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleSelectOne(candidate.student_id)}
                          className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                      </td>

                      <td className="py-3 px-4">
                        <div className="flex items-center space-x-3">
                          <div
                            className={`w-9 h-9 rounded-xl flex items-center justify-center font-bold text-xs ${
                              isVerified
                                ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                : isRejected
                                ? 'bg-rose-100 text-rose-800 border border-rose-300'
                                : 'bg-slate-100 text-slate-700 border border-slate-200'
                            }`}
                          >
                            {(candidate.student_name || 'C').slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <div className="font-bold text-slate-900 leading-tight">
                              {candidate.student_name}
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {candidate.email}
                              {candidate.mobile && <span className="ml-1 text-slate-400">({candidate.mobile})</span>}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="py-3 px-4 font-mono font-bold text-slate-800 tabular-nums">
                        {candidate.roll_number}
                      </td>

                      <td className="py-3 px-4">
                        {candidate.seat_number ? (
                          <span className="font-semibold text-slate-800 tabular-nums">
                            {candidate.seat_number}
                          </span>
                        ) : (
                          <span className="text-slate-400 italic text-[11px]">Unassigned</span>
                        )}
                      </td>

                      <td className="py-3 px-4">
                        {isVerified ? (
                          <div>
                            <span className="inline-flex items-center space-x-1 text-[11px] font-bold text-emerald-700">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                              <span>Admitted</span>
                            </span>
                            {candidate.verified_at && !Number.isNaN(new Date(candidate.verified_at).getTime()) && (
                              <div className="text-[10px] text-slate-400 mt-0.5 tabular-nums">
                                {new Date(candidate.verified_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </div>
                            )}
                          </div>
                        ) : isRejected ? (
                          <span className="inline-flex items-center space-x-1 text-[11px] font-bold text-rose-700">
                            <ShieldAlert className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                            <span>Denied</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center space-x-1 text-[11px] font-bold text-amber-700">
                            <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                            <span>Pending Gate</span>
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-4">
                        {candidate.attempt_status === 'completed' ? (
                          <span className="text-blue-700 font-semibold text-[11px]">Finished Test</span>
                        ) : candidate.attempt_status === 'in_progress' ? (
                          <span className="text-emerald-700 font-semibold text-[11px]">Inside Hall (Writing)</span>
                        ) : (
                          <span className="text-slate-400 text-[11px]">Not Started</span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end space-x-1.5">
                          {!isVerified ? (
                            <button
                              type="button"
                              onClick={() => handleVerifyCandidate(candidate.student_id, 'verified')}
                              className="min-h-[36px] px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-lg transition flex items-center space-x-1 cursor-pointer whitespace-nowrap"
                              title="Admit candidate into exam hall"
                            >
                              <Check className="w-3.5 h-3.5 stroke-[3] shrink-0" />
                              <span>Verify &amp; Admit</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleVerifyCandidate(candidate.student_id, 'pending')}
                              className="min-h-[36px] px-2.5 py-1 text-slate-600 hover:text-amber-700 hover:bg-amber-50 rounded-lg text-[11px] transition font-semibold cursor-pointer whitespace-nowrap"
                              title="Revoke entry"
                            >
                              Revoke
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => setAdmitCardCandidate(candidate)}
                            className="min-h-[36px] min-w-[36px] p-1.5 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded-lg transition cursor-pointer flex items-center justify-center"
                            title="Print Admit / Entry Slip"
                          >
                            <Printer className="w-4 h-4" />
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

      <CameraQrScannerModal
        isOpen={isCameraScannerOpen}
        onClose={() => setIsCameraScannerOpen(false)}
        onScan={handleCameraQrScanned}
        examName={currentExam?.name}
      />

      {admitCardCandidate && (
        <OfficialAdmitCardModal
          data={{
            student_name: admitCardCandidate.student_name,
            roll_number: admitCardCandidate.roll_number,
            email: admitCardCandidate.email,
            mobile: admitCardCandidate.mobile,
            exam_name: currentExam?.name || admitCardCandidate.exam_name || 'General CBT Assessment',
            exam_id: currentExam?.id || admitCardCandidate.exam_id,
            duration_minutes: currentExam?.duration_minutes || 60,
            start_datetime: currentExam?.start_datetime || undefined,
            seat_number: admitCardCandidate.seat_number,
            entry_token: admitCardCandidate.entry_token,
            verification_status: admitCardCandidate.verification_status,
            verified_at: admitCardCandidate.verified_at,
            verified_by: admitCardCandidate.verified_by,
            guardian_name: admitCardCandidate.guardian_name,
            category: admitCardCandidate.category
          }}
          onClose={() => setAdmitCardCandidate(null)}
        />
      )}
    </div>
  );
};
