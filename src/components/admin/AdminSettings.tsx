import React, { useState, useEffect } from 'react';
import { api } from '../../api/client';
import { syncSettingsToFirestore } from '../../lib/firestoreSync';
import {
  Save,
  CheckCircle2,
  Database,
  ShieldCheck,
  Sliders,
  AlertCircle,
  Calculator as CalculatorIcon
} from 'lucide-react';
import { LocalBackupCard } from './LocalBackupCard';

export const AdminSettings: React.FC = () => {
  const [settings, setSettings] = useState<Record<string, string>>({
    site_title: 'Begusarai Digital Center CBT Examination Portal',
    default_exam_duration: '60',
    default_marks: '1.0',
    default_negative_marks: '0.25',
    allow_student_registration: 'true',
    show_result_immediately: 'true',
    student_calculator_enabled: 'true'
  });

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadSettings();
  }, []);

  const loadSettings = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getSettings();
      setSettings((prev) => ({ ...prev, ...data }));
    } catch (err: any) {
      setError(err.message || 'Failed to load settings');
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedSuccess(false);
    setError(null);
    try {
      await api.updateSettings(settings);
      void syncSettingsToFirestore(settings);
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 4000);
    } catch (err: any) {
      setError(err.message || 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="p-8 text-center text-slate-500">
        <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mb-2"></div>
        <p className="text-xs font-semibold">Loading System Settings...</p>
      </div>
    );
  }

  return (
    <div className="p-3.5 sm:p-6 lg:p-8 space-y-5 sm:space-y-6 max-w-4xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-[11px] font-mono font-bold uppercase tracking-wider text-blue-700">
            Portal Policies & Defaults
          </div>
          <h1 className="text-2xl sm:text-[28px] font-display font-extrabold text-slate-900 tracking-tight mt-0.5">
            System Settings
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Configure examination defaults, registration policies, and database parameters.
          </p>
        </div>

        {savedSuccess && (
          <div className="px-3.5 py-2 rounded-xl bg-emerald-50 text-emerald-800 text-xs font-bold flex items-center space-x-1.5 border border-emerald-200 whitespace-nowrap">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>Settings Successfully Saved!</span>
          </div>
        )}
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-center space-x-2">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-6 text-xs">
        <div className="bg-white p-4 sm:p-6 rounded-2xl border border-slate-200 shadow-2xs space-y-4">
          <h3 className="text-sm font-bold text-slate-900 flex items-center space-x-2">
            <Sliders className="w-4 h-4 text-indigo-600" />
            <span>Standard Examination Defaults</span>
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Portal Title / Branding
              </label>
              <input
                type="text"
                value={settings.site_title || ''}
                onChange={(e) => setSettings({ ...settings, site_title: e.target.value })}
                className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Default Duration (Minutes)
              </label>
              <input
                type="number"
                value={settings.default_exam_duration || '60'}
                onChange={(e) => setSettings({ ...settings, default_exam_duration: e.target.value })}
                className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Default Correct Mark (+)
              </label>
              <input
                type="number"
                step="0.25"
                value={settings.default_marks || '1.0'}
                onChange={(e) => setSettings({ ...settings, default_marks: e.target.value })}
                className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Default Negative Marking Penalty (-)
              </label>
              <input
                type="number"
                step="0.05"
                value={settings.default_negative_marks || '0.25'}
                onChange={(e) => setSettings({ ...settings, default_negative_marks: e.target.value })}
                className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-xl text-sm sm:text-xs"
              />
            </div>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-6 rounded-2xl border border-slate-200 shadow-2xs space-y-4">
          <h3 className="text-sm font-bold text-slate-900 flex items-center space-x-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span>Access & Result Publication Policies</span>
          </h3>

          <div className="space-y-3">
            <label className="flex items-start space-x-3 p-3.5 min-h-[48px] rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer bg-slate-50/50">
              <input
                type="checkbox"
                checked={settings.student_reg_otp_enabled !== 'false'}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    student_reg_otp_enabled: e.target.checked ? 'true' : 'false'
                  })
                }
                className="w-5 h-5 rounded text-indigo-600 focus:ring-indigo-500 mt-0.5 shrink-0"
              />
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-x-1.5">
                  <strong className="text-slate-800 text-xs">Mandatory Student Registration OTP Verification</strong>
                  <span className={`text-[11px] font-bold uppercase tracking-wider ${settings.student_reg_otp_enabled !== 'false' ? 'text-emerald-700' : 'text-amber-700'}`}>
                    · {settings.student_reg_otp_enabled !== 'false' ? 'OTP Enforced' : 'OTP Disabled'}
                  </span>
                </div>
                <span className="text-slate-500 text-[11px] block mt-0.5 leading-relaxed">
                  When enabled, candidates must verify a 6-digit OTP code sent to their email before completing registration and logging in. Uncheck to allow instant candidate sign-up without OTP.
                </span>
              </div>
            </label>

            <label className="flex items-start sm:items-center space-x-3 p-3.5 min-h-[48px] rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.allow_student_registration === 'true'}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    allow_student_registration: e.target.checked ? 'true' : 'false'
                  })
                }
                className="w-5 h-5 rounded text-indigo-600 focus:ring-indigo-500 mt-0.5 sm:mt-0 shrink-0"
              />
              <div className="min-w-0">
                <strong className="text-slate-800 block">Allow Student Self-Registration</strong>
                <span className="text-slate-500 text-[11px]">
                  Enables candidate sign-up with auto-generated Roll Numbers from the login screen.
                </span>
              </div>
            </label>

            <label className="flex items-start sm:items-center space-x-3 p-3.5 min-h-[48px] rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.show_result_immediately === 'true'}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    show_result_immediately: e.target.checked ? 'true' : 'false'
                  })
                }
                className="w-5 h-5 rounded text-indigo-600 focus:ring-indigo-500 mt-0.5 sm:mt-0 shrink-0"
              />
              <div className="min-w-0">
                <strong className="text-slate-800 block">Display Results Immediately on Submission</strong>
                <span className="text-slate-500 text-[11px]">
                  If checked, candidates immediately view their score, rank, and solutions after test submission.
                </span>
              </div>
            </label>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 min-h-[48px] rounded-xl border border-slate-200 bg-slate-50/50">
              <div className="flex items-start space-x-3 min-w-0">
                <CalculatorIcon className={`w-5 h-5 mt-0.5 shrink-0 ${settings.student_calculator_enabled !== 'false' ? 'text-blue-600' : 'text-slate-400'}`} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-1.5">
                    <strong className="text-slate-800 text-xs">Student Exam Calculator (Math &amp; Reasoning)</strong>
                    <span
                      className={`text-[11px] font-bold uppercase tracking-wider ${
                        settings.student_calculator_enabled !== 'false' ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                    >
                      · {settings.student_calculator_enabled !== 'false' ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <span className="text-slate-500 text-[11px] block mt-0.5 leading-relaxed">
                    Master switch for the built-in CBT calculator during student exams. When turned OFF, the calculator is hidden across all exams.
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={async () => {
                  const next = settings.student_calculator_enabled === 'false';
                  setSettings((prev) => ({ ...prev, student_calculator_enabled: next ? 'true' : 'false' }));
                  setError(null);
                  try {
                    await api.toggleCalculatorSetting(next);
                    void syncSettingsToFirestore({ student_calculator_enabled: next ? 'true' : 'false' });
                    setSavedSuccess(true);
                    setTimeout(() => setSavedSuccess(false), 3000);
                  } catch (err: any) {
                    setError(err.message || 'Failed to update calculator setting');
                  }
                }}
                className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold border transition cursor-pointer whitespace-nowrap shrink-0 ${
                  settings.student_calculator_enabled !== 'false'
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600'
                    : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-300'
                }`}
              >
                {settings.student_calculator_enabled !== 'false' ? 'Calculator: ON (Click to Turn OFF)' : 'Calculator: OFF (Click to Turn ON)'}
              </button>
            </div>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-6 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
          <h3 className="text-sm font-bold text-slate-900 flex items-center space-x-2">
            <Database className="w-4 h-4 text-blue-600" />
            <span>Database Storage & Reliability</span>
          </h3>
          <p className="text-slate-600 text-xs leading-relaxed break-words">
            All tables (users, subjects, topics, questions, exams, student attempts, real-time answers, and results) are persistently synced and committed to the disk file <code className="bg-slate-100 px-1.5 py-0.5 rounded font-mono text-slate-800 break-all">data/cbt.sqlite</code> on every write transaction.
          </p>
          <div className="flex items-center space-x-2 text-[11px] text-emerald-700 font-bold bg-emerald-50 p-2.5 rounded-lg border border-emerald-200">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>Database Status: Active & Synced</span>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="w-full sm:w-auto justify-center min-h-[46px] px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl shadow-xs transition disabled:opacity-50 flex items-center space-x-2 cursor-pointer whitespace-nowrap"
          >
            <Save className="w-4 h-4 shrink-0" />
            <span>{saving ? 'Saving...' : 'Save Configuration'}</span>
          </button>
        </div>
      </form>

      <LocalBackupCard />
    </div>
  );
};
