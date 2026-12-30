import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import { Exam } from '../../types';
import {
  RotateCcw,
  CheckCircle2,
  ShieldAlert
} from 'lucide-react';

export const ExamMonitoring: React.FC = () => {
  const [exams, setExams] = useState<Exam[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string>('');
  const [monitoringData, setMonitoringData] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);

  useEffect(() => {
    loadExams();
  }, []);

  const loadExams = async () => {
    try {
      const all = await api.getExams({ role: 'admin' });
      setExams(all);
      const live = all.find((e: Exam) => e.status === 'live');
      const initialId = live ? live.id : all[0]?.id;
      if (initialId) {
        setSelectedExamId(initialId);
      } else {
        setLoading(false);
      }
    } catch (err) {
      console.error(err);
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!selectedExamId) return;
    loadExamMonitoring(selectedExamId);
  }, [selectedExamId]);

  useEffect(() => {
    if (!autoRefresh || !selectedExamId) return;
    const interval = setInterval(() => {
      loadExamMonitoring(selectedExamId, true);
    }, 10000);
    return () => clearInterval(interval);
  }, [autoRefresh, selectedExamId]);

  const loadExamMonitoring = async (examId: string, isSilent = false) => {
    if (!isSilent) setLoading(true);
    setRefreshing(true);
    try {
      const data = await api.getExamMonitoring(examId);
      setMonitoringData(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const selectedExam = exams.find((e) => e.id === selectedExamId);

  return (
    <div className="p-3.5 sm:p-6 lg:p-8 space-y-5 sm:space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-[11px] font-mono font-bold uppercase tracking-wider text-emerald-700">
            Real-Time Proctoring Desk
          </div>
          <h1 className="text-2xl sm:text-[28px] font-display font-extrabold text-slate-900 tracking-tight mt-0.5">
            Live Exam Monitoring
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Supervise active candidate attempts, test timers, answers logged, and browser tab violations.
          </p>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 text-xs w-full sm:w-auto">
          <label className="flex-1 sm:flex-initial min-h-[44px] flex items-center space-x-2.5 cursor-pointer select-none bg-white px-3.5 py-2 rounded-xl border border-slate-200 whitespace-nowrap">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="w-5 h-5 rounded text-indigo-600 focus:ring-indigo-500 shrink-0"
            />
            <span className="font-semibold text-slate-700">Auto-refresh (10s)</span>
          </label>

          <button
            type="button"
            onClick={() => selectedExamId && loadExamMonitoring(selectedExamId)}
            className="min-h-[44px] min-w-[44px] px-3 border border-slate-200 bg-white rounded-xl hover:bg-slate-50 text-slate-600 transition flex items-center justify-center space-x-1.5 cursor-pointer whitespace-nowrap shrink-0"
            title="Refresh now"
            aria-label="Refresh live monitor"
          >
            <RotateCcw className={`w-4 h-4 shrink-0 ${refreshing ? 'animate-spin' : ''}`} />
            <span className="sm:hidden font-semibold text-xs">Refresh</span>
          </button>
        </div>
      </div>

      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 w-full sm:flex-1 sm:max-w-md min-w-0">
          <span className="text-xs font-bold text-slate-700 whitespace-nowrap">Monitor Exam:</span>
          <select
            value={selectedExamId}
            onChange={(e) => setSelectedExamId(e.target.value)}
            className="w-full min-w-0 min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold focus:ring-2 focus:ring-indigo-500 outline-hidden bg-white"
          >
            {exams.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name} ({(e.status || 'draft').toUpperCase()})
              </option>
            ))}
          </select>
        </div>

        {selectedExam && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 tabular-nums">
            <span>Duration: <strong className="text-slate-800">{selectedExam.duration_minutes} mins</strong></span>
            <span className="text-slate-300">·</span>
            <span>Questions: <strong className="text-slate-800">{selectedExam.total_questions}</strong></span>
            <span className="text-slate-300">·</span>
            <span>Marks: <strong className="text-slate-800">{selectedExam.total_marks}</strong></span>
          </div>
        )}
      </div>

      {monitoringData && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4 tabular-nums items-stretch">
          <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-2xs flex flex-col justify-between">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Total Candidates</span>
            <div className="mt-2">
              <div className="text-2xl font-display font-extrabold text-slate-900">
                {monitoringData.metrics?.totalStudents ?? 0}
              </div>
              <span className="text-[11px] text-slate-400">Registered on system</span>
            </div>
          </div>

          <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-2xs flex flex-col justify-between">
            <span className="text-[11px] font-bold text-emerald-700 uppercase tracking-wider">
              In-Progress
            </span>
            <div className="mt-2">
              <div className="text-2xl font-display font-extrabold text-emerald-700">
                {monitoringData.metrics?.inProgress ?? 0}
              </div>
              <span className="text-[11px] text-emerald-700/80">Active test screens</span>
            </div>
          </div>

          <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-2xs flex flex-col justify-between">
            <span className="text-[11px] font-bold text-blue-700 uppercase tracking-wider">Completed</span>
            <div className="mt-2">
              <div className="text-2xl font-display font-extrabold text-blue-700">
                {monitoringData.metrics?.completed ?? 0}
              </div>
              <span className="text-[11px] text-slate-400">Tests submitted</span>
            </div>
          </div>

          <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-2xs flex flex-col justify-between">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Not Started</span>
            <div className="mt-2">
              <div className="text-2xl font-display font-extrabold text-slate-700">
                {monitoringData.metrics?.notStarted ?? 0}
              </div>
              <span className="text-[11px] text-slate-400">Yet to enter test</span>
            </div>
          </div>
        </div>
      )}

      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
            Candidate Terminal Activity Feed
          </h3>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            {monitoringData?.attempts?.length || 0} active/submitted records
          </span>
        </div>

        {/* Mobile Card Feed */}
        <div className="md:hidden divide-y divide-slate-100">
          {loading ? (
            <div className="px-4 py-12 text-center text-slate-400 text-xs">
              Loading live monitor feed...
            </div>
          ) : !monitoringData?.attempts || monitoringData.attempts.length === 0 ? (
            <div className="px-4 py-12 text-center text-slate-400 text-xs">
              No attempts logged for this examination yet.
            </div>
          ) : (
            monitoringData.attempts.map((att: any) => {
              const isInProgress = att.status === 'in_progress';
              const hasViolations = (att.tab_switches || 0) > 0;
              const startDate = att.start_time ? new Date(att.start_time) : null;
              const formattedTime = startDate && !Number.isNaN(startDate.getTime())
                ? startDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                : '—';

              return (
                <div key={att.id} className="p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-sm text-slate-900 truncate">{att.student_name}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5 truncate tabular-nums">
                        <span className="font-mono font-bold text-slate-700">{att.roll_number}</span>
                        {att.email && <span className="text-slate-400"> · {att.email}</span>}
                      </div>
                    </div>

                    <span
                      className={`text-[10px] font-bold uppercase tracking-wider shrink-0 whitespace-nowrap ${
                        isInProgress ? 'text-emerald-700' : 'text-blue-700'
                      }`}
                    >
                      {isInProgress ? 'In Progress' : 'Completed'}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 border border-slate-200 rounded-xl p-2 tabular-nums">
                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-500 block">Started</span>
                      <span className="text-xs font-bold text-slate-800">{formattedTime}</span>
                    </div>
                    <div className="border-x border-slate-200">
                      <span className="text-[10px] uppercase font-bold text-slate-500 block">Answered</span>
                      <span className="text-xs font-bold text-slate-900">
                        {att.answered_count || 0} / {selectedExam?.total_questions || att.total_questions || 10}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-500 block">
                        {isInProgress ? 'Remaining' : 'Final Score'}
                      </span>
                      {isInProgress ? (
                        <span className="text-xs text-amber-700 font-black font-mono">
                          {att.remaining_seconds ? `${Math.floor(att.remaining_seconds / 60)}m` : 'Live'}
                        </span>
                      ) : (
                        <span className="text-xs text-emerald-700 font-black font-mono">
                          {att.final_score ?? '-'}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-xs pt-0.5">
                    {hasViolations ? (
                      <span className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-200 inline-flex items-center space-x-1.5">
                        <ShieldAlert className="w-3.5 h-3.5 text-rose-600" />
                        <span>{att.tab_switches} Tab Switch Alert(s)</span>
                      </span>
                    ) : (
                      <span className="text-emerald-700 text-xs font-semibold flex items-center space-x-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Clean Session (0 Alerts)</span>
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Table View */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-xs text-slate-700">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
              <tr>
                <th className="px-6 py-3.5">Roll Number</th>
                <th className="px-6 py-3.5">Candidate Name</th>
                <th className="px-6 py-3.5">Status</th>
                <th className="px-6 py-3.5">Start Time</th>
                <th className="px-6 py-3.5">Answered Qs</th>
                <th className="px-6 py-3.5">Security / Violations</th>
                <th className="px-6 py-3.5 text-right">Score / Time Left</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-6 py-12 text-center text-slate-400">
                    Loading live monitor feed...
                  </td>
                </tr>
              ) : !monitoringData?.attempts || monitoringData.attempts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-12 text-center text-slate-400">
                    No attempts logged for this examination yet.
                  </td>
                </tr>
              ) : (
                monitoringData.attempts.map((att: any) => {
                  const isInProgress = att.status === 'in_progress';
                  const hasViolations = (att.tab_switches || 0) > 0;

                  return (
                    <tr key={att.id} className="hover:bg-slate-50/70 transition">
                      <td className="px-6 py-4 font-mono font-bold text-slate-900">
                        {att.roll_number}
                      </td>
                      <td className="px-6 py-4">
                        <div className="font-bold text-slate-900">{att.student_name}</div>
                        <div className="text-[11px] text-slate-400">{att.email}</div>
                      </td>
                      <td className="px-6 py-4">
                        <span
                          className={`text-[11px] font-bold uppercase tracking-wider whitespace-nowrap ${
                            isInProgress ? 'text-emerald-700' : 'text-blue-700'
                          }`}
                        >
                          {isInProgress ? 'In Progress (Active)' : 'Completed'}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-slate-600">
                        {(() => {
                          const d = att.start_time ? new Date(att.start_time) : null;
                          return d && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString() : '—';
                        })()}
                      </td>
                      <td className="px-6 py-4 font-bold text-slate-800">
                        {att.answered_count || 0} / {selectedExam?.total_questions || att.total_questions || 10}
                      </td>
                      <td className="px-6 py-4">
                        {hasViolations ? (
                          <span className="px-2.5 py-1 rounded-md text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-200 items-center space-x-1 inline-flex">
                            <ShieldAlert className="w-3.5 h-3.5 text-rose-600" />
                            <span>{att.tab_switches} Tab Switch(es)</span>
                          </span>
                        ) : (
                          <span className="text-emerald-600 text-xs font-semibold flex items-center space-x-1">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Clean (0 Alerts)</span>
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-right">
                        {isInProgress ? (
                          <span className="text-amber-600 font-bold font-mono">
                            {att.remaining_seconds ? `${Math.floor(att.remaining_seconds / 60)}m left` : 'Live'}
                          </span>
                        ) : (
                          <span className="text-emerald-700 font-black font-mono">
                            Score: {att.final_score ?? '-'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
