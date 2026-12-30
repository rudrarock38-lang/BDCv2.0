import React, { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../api/client';
import { getGoogleAccessToken } from '../../lib/googleAuth';
import { EXAM_TARGET_GROUPS } from '../../lib/examTargets';
import { OfficialAdmitCardModal, AdmitCardData } from '../common/OfficialAdmitCardModal';
import examCenterBg from '../../assets/images/cbt_exam_center_1791210963086.jpg';
import {
  GraduationCap,
  Lock,
  Mail,
  User as UserIcon,
  Phone,
  Hash,
  ArrowRight,
  AlertCircle,
  CheckCircle2,
  KeyRound,
  ArrowLeft,
  ShieldCheck,
  Send,
  Zap,
  RefreshCw,
} from 'lucide-react';

interface StudentAuthPageProps {
  onSuccess?: () => void;
}

export const StudentAuthPage: React.FC<StudentAuthPageProps> = ({ onSuccess }) => {
  const { login, register, quickAccessLogin, quickLoginWithNameMobile, verifyRegistrationOtp, loginWithGoogle, sessionNotice, clearSessionNotice } = useAuth();
  const [tab, setTab] = useState<'login' | 'register' | 'forgot'>('login');

  // Registration policy config
  const [allowRegistration, setAllowRegistration] = useState(true);
  const [regOtpRequired, setRegOtpRequired] = useState(true);
  const [emailOtpConfigured, setEmailOtpConfigured] = useState(true);
  const [quick4FieldEnabled, setQuick4FieldEnabled] = useState(false);
  const [approvalRequired, setApprovalRequired] = useState(true);

  // Quick Access state (Login: Name+Mobile, Register: Name+Mobile+Email+Target Exam)
  const [quickMode, setQuickMode] = useState<'login' | 'register'>('login');
  const [quickName, setQuickName] = useState('');
  const [quickMobile, setQuickMobile] = useState('');
  const [quickEmail, setQuickEmail] = useState('');
  const [quickMainExam, setQuickMainExam] = useState('');
  const [quickCustomExam, setQuickCustomExam] = useState('');

  // Login form state
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Register form state
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regMobile, setRegMobile] = useState('');
  const [regPassword, setRegPassword] = useState('');

  // Registration 6-Digit Email OTP flow state
  const [regStep, setRegStep] = useState<'form' | 'verify_otp'>('form');
  const [regVerificationEmail, setRegVerificationEmail] = useState('');
  const [regMaskedEmail, setRegMaskedEmail] = useState('');
  const [regOtpCode, setRegOtpCode] = useState('');
  const [resendCooldown, setResendCooldown] = useState(60);
  const [isResendingEmail, setIsResendingEmail] = useState(false);
  const [isVerifyingOtp, setIsVerifyingOtp] = useState(false);

  // Forgot Password state
  const [forgotStep, setForgotStep] = useState<'request' | 'verify'>('request');
  const [forgotIdentifier, setForgotIdentifier] = useState('');
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotMaskedEmail, setForgotMaskedEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [registeredAdmitCard, setRegisteredAdmitCard] = useState<AdmitCardData | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getRegistrationConfig()
      .then((cfg) => {
        if (!active) return;
        setAllowRegistration(cfg.allow_student_registration !== false);
        setRegOtpRequired(cfg.student_reg_otp_enabled !== false);
        setEmailOtpConfigured(cfg.email_otp_delivery_configured !== false);
        setQuick4FieldEnabled(Boolean(cfg.quick_4field_reg_enabled));
        setApprovalRequired(cfg.student_approval_required !== false);
      })
      .catch(() => {
        // defaults remain active
      });
    return () => {
      active = false;
    };
  }, [tab]);

  // Countdown timer for OTP resend cooldown
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    if (regStep === 'verify_otp' && resendCooldown > 0) {
      interval = setInterval(() => {
        setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [regStep, resendCooldown]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loginIdentifier.trim() || !loginPassword.trim()) {
      setError('Please enter your Roll Number / Email and Password');
      return;
    }

    setError(null);
    setSuccessMsg(null);
    setLoading(true);
    try {
      await login(loginIdentifier.trim(), loginPassword, 'student');
      onSuccess?.();
    } catch (err: any) {
      setError(err.message || 'Login failed. Please verify your Roll Number/Email and Password.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError(null);
    setSuccessMsg(null);
    setGoogleLoading(true);
    try {
      await loginWithGoogle('student');
      onSuccess?.();
    } catch (err: any) {
      setError(err.message || 'Google sign-in failed. Please try again or use Roll Number & Password.');
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleQuickLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = quickName.trim();
    const cleanMobile = quickMobile.replace(/\D/g, '');
    if (cleanName.length < 2) {
      setError('Please enter your registered full name.');
      return;
    }
    if (cleanMobile.length < 10) {
      setError('Please enter your registered 10-digit mobile number.');
      return;
    }
    setError(null);
    setSuccessMsg(null);
    setLoading(true);
    try {
      const res = await quickLoginWithNameMobile({
        name: cleanName,
        mobile: cleanMobile,
      });
      if (res.pending_approval) {
        setSuccessMsg(res.message);
      } else {
        setSuccessMsg(res.message);
        onSuccess?.();
      }
    } catch (err: any) {
      setError(err.message || 'Unable to sign in. Please check your name and mobile number.');
    } finally {
      setLoading(false);
    }
  };

  const handleQuickAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = quickName.trim();
    const cleanMobile = quickMobile.replace(/\D/g, '');
    const cleanEmail = quickEmail.trim();
    const targetExam = quickMainExam === '__other__' ? quickCustomExam.trim() : quickMainExam.trim();

    if (cleanName.length < 2) {
      setError('Please enter your full name.');
      return;
    }
    if (cleanMobile.length < 10) {
      setError('Please enter a valid 10-digit mobile number.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (!quickMainExam) {
      setError('Please select your target exam.');
      return;
    }
    if (quickMainExam === '__other__' && !quickCustomExam.trim()) {
      setError('Please enter your target exam name.');
      return;
    }

    setError(null);
    setSuccessMsg(null);
    setLoading(true);
    try {
      const res = await quickAccessLogin({
        name: cleanName,
        mobile: cleanMobile,
        email: cleanEmail,
        target_exam: targetExam,
      });
      if (res.pending_approval) {
        setSuccessMsg(res.message);
        setQuickMode('login');
      } else {
        setSuccessMsg(res.message);
        onSuccess?.();
      }
    } catch (err: any) {
      setError(err.message || 'Unable to register. Please check your details and try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!allowRegistration) {
      setError('New candidate self-registration is currently disabled by the center administrator.');
      return;
    }

    if (!regName.trim() || !regEmail.trim() || !regPassword.trim()) {
      setError('Full Name, Email, and Password are required');
      return;
    }

    if (regPassword.length < 6) {
      setError('Password must be at least 6 characters long');
      return;
    }

    setError(null);
    setSuccessMsg(null);
    setLoading(true);
    try {
      const token = await getGoogleAccessToken().catch(() => null);
      const res = await register({
        name: regName.trim(),
        email: regEmail.trim(),
        mobile: regMobile.trim() || undefined,
        password: regPassword,
        googleToken: token || undefined,
      });

      if (res.email_verification_required === false && res.user) {
        setRegisteredAdmitCard({
          student_name: res.user.name || regName,
          roll_number: res.user.roll_number || 'ASSIGNED',
          email: res.user.email || regEmail,
          mobile: res.user.mobile || regMobile || undefined,
          exam_name: 'Begusarai Digital Center - Candidate Admission & CBT Test 2026',
          seat_number: 'Center Assigned',
        });
        return;
      }

      // Show 6-digit Email OTP verification input step
      setRegVerificationEmail(res.email || regEmail.trim());
      setRegMaskedEmail(res.masked_email || res.email || regEmail.trim());
      setRegOtpCode('');
      setResendCooldown(60);
      setRegStep('verify_otp');
      setSuccessMsg(
        res.message || '6-digit verification OTP sent to your email. Please enter it below to complete registration.'
      );
    } catch (err: any) {
      setError(err.message || 'Registration failed. Please check your details and try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyRegistrationOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanOtp = regOtpCode.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setError('Please enter the 6-digit numeric OTP sent to your email.');
      return;
    }

    setError(null);
    setSuccessMsg(null);
    setIsVerifyingOtp(true);
    try {
      const createdUser = await verifyRegistrationOtp(regVerificationEmail || regEmail.trim(), cleanOtp);
      setSuccessMsg('Email OTP verified! Your candidate account is now active.');
      setRegisteredAdmitCard({
        student_name: createdUser.name || regName,
        roll_number: createdUser.roll_number || 'ASSIGNED',
        email: createdUser.email || regEmail,
        mobile: createdUser.mobile || regMobile || undefined,
        exam_name: 'Begusarai Digital Center - Candidate Admission & CBT Test 2026',
        seat_number: 'Center Assigned',
      });
    } catch (err: any) {
      setError(err.message || 'Invalid or expired OTP. Please check your email and try again.');
    } finally {
      setIsVerifyingOtp(false);
    }
  };

  const handleResendRegistrationOtp = async () => {
    if (resendCooldown > 0 || isResendingEmail) return;
    setError(null);
    setSuccessMsg(null);
    setIsResendingEmail(true);
    try {
      const token = await getGoogleAccessToken().catch(() => null);
      const res = await register({
        name: regName.trim(),
        email: regVerificationEmail || regEmail.trim(),
        mobile: regMobile.trim() || undefined,
        password: regPassword,
        googleToken: token || undefined,
      });
      setResendCooldown(60);
      setSuccessMsg(res.message || 'A fresh 6-digit OTP has been sent to your email.');
    } catch (err: any) {
      setError(err.message || 'Failed to resend OTP. Please try again.');
    } finally {
      setIsResendingEmail(false);
    }
  };

  const handleSendOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgotIdentifier.trim()) {
      setError('Please enter your registered Gmail/Email or Roll Number');
      return;
    }

    setError(null);
    setSuccessMsg(null);
    setLoading(true);
    try {
      const token = await getGoogleAccessToken().catch(() => null);
      const res = await api.sendStudentForgotPasswordOtp(forgotIdentifier.trim(), token || undefined);
      setForgotEmail(res.email);
      setForgotMaskedEmail(res.masked_email);
      setForgotStep('verify');
      setSuccessMsg(res.message);
    } catch (err: any) {
      setError(err.message || 'Failed to send verification code. Please check your email or roll number.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyAndResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otpCode.trim()) {
      setError('Please enter the 6-digit verification OTP sent to your Gmail');
      return;
    }

    if (newPassword.length < 6) {
      setError('New password must be at least 6 characters');
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('New passwords do not match');
      return;
    }

    setError(null);
    setSuccessMsg(null);
    setLoading(true);
    try {
      const res = await api.verifyStudentResetPassword({
        email: forgotEmail,
        otp: otpCode.trim(),
        new_password: newPassword,
      });

      setLoginIdentifier(forgotEmail);
      setLoginPassword('');
      setTab('login');
      setForgotStep('request');
      setForgotIdentifier('');
      setOtpCode('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccessMsg(res.message || 'Password updated successfully! Please log in with your new password.');
    } catch (err: any) {
      setError(err.message || 'Failed to reset password. Please check your verification code.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative flex-1 bg-[#0B1120] flex items-center justify-center px-3.5 sm:px-6 lg:px-8 py-6 sm:py-10 lg:py-12 pb-safe overflow-x-clip">
      {/* Subtle Architectural Backdrop */}
      <img
        src={examCenterBg}
        alt="Begusarai Digital Center Examination Hall"
        referrerPolicy="no-referrer"
        className="absolute inset-0 w-full h-full object-cover object-center opacity-30 pointer-events-none"
      />
      <div className="absolute inset-0 bg-gradient-to-br from-[#0B1120]/95 via-[#0F172A]/90 to-[#0B1120]/95 pointer-events-none" />
      <div className="absolute inset-0 bg-arch-grid opacity-70 pointer-events-none" />

      <div className="relative z-10 w-full max-w-6xl grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8 lg:gap-12 items-center">
        {/* Left Institutional Showcase */}
        <div className="lg:col-span-6 text-white space-y-3 sm:space-y-6 text-center lg:text-left">
          <div className="space-y-2 sm:space-y-3">
            <div className="text-[10px] sm:text-[11px] font-mono font-bold uppercase tracking-[0.16em] sm:tracking-[0.18em] text-blue-400">
              Official CBT Examination Terminal · Begusarai
            </div>

            <h1 className="text-2xl sm:text-4xl lg:text-[42px] font-display font-extrabold tracking-tight text-white leading-[1.12] text-balance">
              Begusarai Digital Center
            </h1>

            <p className="text-xs sm:text-base text-slate-300 max-w-xl mx-auto lg:mx-0 leading-relaxed">
              Computer Based Test (CBT) assessment portal for SSC, Railway, Bihar Police & State examinations—built for real exam-hall timing, bilingual question papers, and instant scorecards.
            </p>
          </div>

          <div className="hidden sm:grid grid-cols-3 gap-4 pt-4 border-t border-white/10 text-left">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-emerald-400 text-xs font-bold whitespace-nowrap">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>QR Gate Pass</span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Instant digital admit cards & seat desk verification.
              </p>
            </div>

            <div className="space-y-1">
              <div className="flex items-center gap-2 text-blue-400 text-xs font-bold whitespace-nowrap">
                <Lock className="w-4 h-4 shrink-0" />
                <span>Anti-Tamper Hall</span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Full-screen CBT interface with live question palette.
              </p>
            </div>

            <div className="space-y-1">
              <div className="flex items-center gap-2 text-amber-400 text-xs font-bold whitespace-nowrap">
                <Zap className="w-4 h-4 shrink-0" />
                <span>PYQ & Results</span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Organized PYQ papers & accuracy-tracked scorecards.
              </p>
            </div>
          </div>
        </div>

        {/* Right Authentication Card */}
        <div className="lg:col-span-6 w-full max-w-md lg:max-w-[460px] mx-auto lg:ml-auto bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
          <div className="bg-[#0F172A] text-white px-5 py-4 sm:px-6 sm:py-5 border-b border-slate-800 flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-blue-600/20 border border-blue-400/30 flex items-center justify-center shrink-0">
              <GraduationCap className="w-5 h-5 text-blue-400" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-display font-bold tracking-tight text-white">
                Candidate Portal Access
              </h2>
              <p className="text-xs text-slate-400">
                Sign in with Roll Number, Email, or Google
              </p>
            </div>
          </div>

          {tab !== 'forgot' ? (
            <div className="grid grid-cols-2 border-b border-slate-200 bg-slate-50/80 p-1.5 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setTab('login');
                  setError(null);
                  setSuccessMsg(null);
                }}
                className={`min-h-[44px] px-2 py-2 rounded-lg font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer whitespace-nowrap ${
                  tab === 'login'
                    ? 'bg-white text-blue-700 shadow-2xs border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Lock className="w-3.5 h-3.5 shrink-0" />
                <span>Candidate Login</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setTab('register');
                  setError(null);
                  setSuccessMsg(null);
                }}
                className={`min-h-[44px] px-2 py-2 rounded-lg font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer whitespace-nowrap ${
                  tab === 'register'
                    ? 'bg-white text-blue-700 shadow-2xs border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <UserIcon className="w-3.5 h-3.5 shrink-0" />
                <span>{quick4FieldEnabled ? 'Quick Access' : 'New Registration'}</span>
              </button>
            </div>
          ) : (
            <div className="bg-slate-50 border-b border-slate-200 px-4 sm:px-6 py-2.5 flex items-center justify-between min-h-[44px]">
              <button
                type="button"
                onClick={() => {
                  setTab('login');
                  setForgotStep('request');
                  setError(null);
                  setSuccessMsg(null);
                }}
                className="min-h-[40px] text-xs font-bold text-slate-600 hover:text-blue-700 flex items-center space-x-1 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Candidate Login</span>
              </button>
              <span className="text-[10px] font-bold text-blue-700 uppercase tracking-wider">
                Account Recovery
              </span>
            </div>
          )}

          <div className="p-4 sm:p-6">
            {sessionNotice && !error && !successMsg && (
              <div className="mb-4 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start justify-between gap-2">
                <div className="flex items-start space-x-2">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span className="font-semibold">{sessionNotice}</span>
                </div>
                <button
                  type="button"
                  onClick={clearSessionNotice}
                  className="text-amber-700 hover:text-amber-900 text-[11px] font-bold shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}

            {successMsg && (
              <div className="mb-4 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-start space-x-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <div className="font-semibold leading-relaxed">{successMsg}</div>
              </div>
            )}

            {error && (
              <div className="mb-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start space-x-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span className="font-semibold break-words">{error}</span>
              </div>
            )}

            {tab === 'login' && (
              <div className="space-y-4">
                {quick4FieldEnabled && (
                  <button
                    type="button"
                    onClick={() => {
                      setTab('register');
                      setError(null);
                      setSuccessMsg(null);
                    }}
                    className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    <Zap className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Quick Login (Name &amp; Mobile)</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleGoogleLogin}
                  disabled={googleLoading || loading}
                  className="w-full min-h-[44px] py-2.5 px-4 bg-white hover:bg-slate-50 active:bg-slate-100 text-slate-800 font-bold text-xs rounded-xl border border-slate-300 shadow-2xs transition flex items-center justify-center space-x-2.5 cursor-pointer disabled:opacity-50"
                >
                  <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" className="w-4 h-4">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
                    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
                  </svg>
                  <span>{googleLoading ? 'Signing in with Google...' : 'Continue with Google'}</span>
                </button>

                <div className="relative flex py-1 items-center">
                  <div className="grow border-t border-slate-200"></div>
                  <span className="shrink mx-3 text-[10px] text-slate-400 font-bold uppercase tracking-wider">Or Roll / Email</span>
                  <div className="grow border-t border-slate-200"></div>
                </div>

                <form onSubmit={handleLogin} className="space-y-4 text-xs">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1.5">
                      Roll Number or Email Address *
                    </label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                        <Mail className="w-4 h-4" />
                      </div>
                      <input
                        type="text"
                        required
                        value={loginIdentifier}
                        onChange={(e) => setLoginIdentifier(e.target.value)}
                        placeholder="e.g. ROLL-100001 or student@cbt.com"
                        className="w-full min-h-[44px] pl-10 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block font-bold text-slate-700">
                        Password *
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setTab('forgot');
                          setForgotStep('request');
                          setForgotIdentifier(loginIdentifier);
                          setError(null);
                          setSuccessMsg(null);
                        }}
                        className="min-h-[36px] flex items-center text-[11px] font-semibold text-blue-600 hover:text-blue-800 px-1 cursor-pointer"
                      >
                        Forgot Password?
                      </button>
                    </div>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                        <Lock className="w-4 h-4" />
                      </div>
                      <input
                        type="password"
                        required
                        value={loginPassword}
                        onChange={(e) => setLoginPassword(e.target.value)}
                        placeholder="Enter your password"
                        className="w-full min-h-[44px] pl-10 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
                      />
                    </div>
                  </div>

                  <div className="pt-1">
                    <button
                      type="submit"
                      disabled={loading}
                      className="w-full min-h-[46px] py-3 px-4 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-bold text-xs rounded-xl shadow-xs transition flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50"
                    >
                      <span>{loading ? 'Authenticating...' : 'Sign In to Student Portal'}</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>

                  <p className="text-[11px] text-slate-500 text-center leading-relaxed pt-1">
                    Already registered? Sign in above with your Roll Number, Email, or Google — your profile and all given exam scorecards stay saved.
                  </p>
                </form>
              </div>
            )}

            {tab === 'register' && (
              <div>
                {quick4FieldEnabled ? (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-xl">
                      <button
                        type="button"
                        onClick={() => {
                          setQuickMode('login');
                          setError(null);
                          setSuccessMsg(null);
                        }}
                        className={`min-h-[38px] px-2.5 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                          quickMode === 'login'
                            ? 'bg-white text-blue-700 shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Quick Login
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setQuickMode('register');
                          setError(null);
                          setSuccessMsg(null);
                        }}
                        className={`min-h-[38px] px-2.5 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                          quickMode === 'register'
                            ? 'bg-white text-emerald-700 shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Quick Register
                      </button>
                    </div>

                    <form onSubmit={quickMode === 'login' ? handleQuickLogin : handleQuickAccess} className="space-y-3.5 text-xs">
                      <p className="text-[11px] text-slate-600 leading-relaxed">
                        {quickMode === 'login'
                          ? 'Already registered and approved? Enter your Name and Mobile Number to sign in.'
                          : approvalRequired
                          ? 'Register once with these details. After approval, sign in using only your Name and Mobile Number.'
                          : 'Register once with these details to create your profile and start right away.'}
                      </p>

                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Full Name *</label>
                        <div className="relative">
                          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                            <UserIcon className="w-4 h-4" />
                          </div>
                          <input
                            type="text"
                            required
                            value={quickName}
                            onChange={(e) => setQuickName(e.target.value)}
                            placeholder="Enter your full name"
                            className="w-full min-h-[44px] pl-9 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Mobile Number *</label>
                        <div className="relative">
                          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                            <Phone className="w-3.5 h-3.5" />
                          </div>
                          <input
                            type="tel"
                            required
                            value={quickMobile}
                            onChange={(e) => setQuickMobile(e.target.value)}
                            placeholder="Enter 10-digit mobile number"
                            className="w-full min-h-[44px] pl-9 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
                          />
                        </div>
                      </div>

                      {quickMode === 'register' && (
                        <>
                          <div>
                            <label className="block font-bold text-slate-700 mb-1">Email Address *</label>
                            <div className="relative">
                              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                                <Mail className="w-4 h-4" />
                              </div>
                              <input
                                type="email"
                                required
                                value={quickEmail}
                                onChange={(e) => setQuickEmail(e.target.value)}
                                placeholder="e.g. candidate@gmail.com"
                                className="w-full min-h-[44px] pl-9 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
                              />
                            </div>
                          </div>

                          <div>
                            <label className="block font-bold text-slate-700 mb-1">Target Exam *</label>
                            <select
                              required
                              value={quickMainExam}
                              onChange={(e) => {
                                setQuickMainExam(e.target.value);
                                if (e.target.value !== '__other__') setQuickCustomExam('');
                              }}
                              className="w-full min-h-[44px] px-3 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition cursor-pointer"
                            >
                              <option value="">Select Exam</option>
                              {EXAM_TARGET_GROUPS.map((group) => (
                                <option key={group.exam} value={group.exam}>
                                  {group.exam}
                                </option>
                              ))}
                              <option value="__other__">Other</option>
                            </select>
                          </div>

                          {quickMainExam === '__other__' && (
                            <div>
                              <label className="block font-bold text-slate-700 mb-1">Exam Name *</label>
                              <input
                                type="text"
                                required
                                value={quickCustomExam}
                                onChange={(e) => setQuickCustomExam(e.target.value)}
                                placeholder="Type your target exam name"
                                className="w-full min-h-[44px] px-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
                              />
                            </div>
                          )}
                        </>
                      )}

                      <div className="pt-1">
                        <button
                          type="submit"
                          disabled={loading}
                          className={`w-full min-h-[46px] py-2.5 px-4 text-white font-bold text-xs rounded-xl shadow-xs transition flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50 ${
                            quickMode === 'login'
                              ? 'bg-blue-600 hover:bg-blue-700 active:bg-blue-800'
                              : 'bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800'
                          }`}
                        >
                          <span>
                            {loading
                              ? 'Please wait...'
                              : quickMode === 'login'
                              ? 'Sign In'
                              : 'Submit Registration'}
                          </span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    </form>

                    <div className="relative flex py-0.5 items-center">
                      <div className="grow border-t border-slate-200"></div>
                      <span className="shrink mx-3 text-[10px] text-slate-400 font-bold uppercase tracking-wider">Or</span>
                      <div className="grow border-t border-slate-200"></div>
                    </div>

                    <button
                      type="button"
                      onClick={handleGoogleLogin}
                      disabled={googleLoading || loading}
                      className="w-full min-h-[44px] py-2.5 px-4 bg-white hover:bg-slate-50 active:bg-slate-100 text-slate-800 font-bold text-xs rounded-xl border border-slate-300 shadow-2xs transition flex items-center justify-center space-x-2.5 cursor-pointer disabled:opacity-50"
                    >
                      <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" className="w-4 h-4">
                        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
                        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
                        <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
                        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
                      </svg>
                      <span>{googleLoading ? 'Signing in with Google...' : 'Continue with Google'}</span>
                    </button>
                  </div>
                ) : !allowRegistration ? (
                  <div className="p-5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-2 text-center">
                    <AlertCircle className="w-8 h-8 text-amber-600 mx-auto" />
                    <h3 className="font-bold text-sm">Self-Registration Disabled</h3>
                    <p className="text-amber-800 leading-relaxed">
                      New candidate self-registration is currently closed by the administrator. Please contact the examination center desk to obtain your Roll Number and login credentials.
                    </p>
                  </div>
                ) : regStep === 'form' ? (
                  <div className="space-y-3.5">
                    {regOtpRequired && !emailOtpConfigured && (
                      <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-xs space-y-2.5">
                        <div className="flex items-start space-x-2">
                          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                          <div className="space-y-1">
                            <p className="font-bold">Email Verification Unavailable</p>
                            <p className="text-[11px] text-amber-900 leading-relaxed">
                              Please continue with Google below to sign in right away.
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={handleGoogleLogin}
                          disabled={googleLoading || loading}
                          className="w-full min-h-[40px] py-2 px-3 bg-white hover:bg-amber-100/60 text-slate-900 font-bold text-xs rounded-lg border border-amber-300 shadow-2xs transition flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50"
                        >
                          <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" className="w-4 h-4">
                            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
                            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
                            <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
                            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
                          </svg>
                          <span>{googleLoading ? 'Signing in with Google...' : 'Continue with Google (Instant Sign Up)'}</span>
                        </button>
                      </div>
                    )}
                    <form onSubmit={handleRegister} className="space-y-3.5 text-xs">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Full Name *</label>
                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                          <UserIcon className="w-4 h-4" />
                        </div>
                        <input
                          type="text"
                          required
                          value={regName}
                          onChange={(e) => setRegName(e.target.value)}
                          placeholder="Enter Candidate Full Name"
                          className="w-full min-h-[44px] pl-9 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Gmail / Email Address *</label>
                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                          <Mail className="w-4 h-4" />
                        </div>
                        <input
                          type="email"
                          required
                          value={regEmail}
                          onChange={(e) => setRegEmail(e.target.value)}
                          placeholder="e.g. candidate@gmail.com"
                          className="w-full min-h-[44px] pl-9 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 mb-1">
                        Mobile Number <span className="text-slate-400 font-normal">(Optional)</span>
                      </label>
                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                          <Phone className="w-3.5 h-3.5" />
                        </div>
                        <input
                          type="tel"
                          value={regMobile}
                          onChange={(e) => setRegMobile(e.target.value)}
                          placeholder="Enter 10-digit mobile number"
                          className="w-full min-h-[44px] pl-9 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Password *</label>
                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                          <Lock className="w-4 h-4" />
                        </div>
                        <input
                          type="password"
                          required
                          value={regPassword}
                          onChange={(e) => setRegPassword(e.target.value)}
                          placeholder="Create a strong password (min 6 chars)"
                          className="w-full min-h-[44px] pl-9 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
                        />
                      </div>
                    </div>

                    <div className="pt-2">
                      <button
                        type="submit"
                        disabled={loading}
                        className="w-full min-h-[46px] py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold text-xs rounded-xl shadow-xs transition flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50"
                      >
                        <span>
                          {loading
                            ? regOtpRequired
                              ? 'Sending 6-Digit Email OTP...'
                              : 'Processing Registration...'
                            : regOtpRequired
                            ? 'Send Email OTP & Continue'
                            : 'Complete Candidate Registration'}
                        </span>
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    </div>
                    </form>
                  </div>
                ) : (
                  <form onSubmit={handleVerifyRegistrationOtp} className="space-y-4 text-xs animate-in fade-in duration-300">
                    <button
                      type="button"
                      onClick={() => {
                        setRegStep('form');
                        setError(null);
                        setSuccessMsg(null);
                      }}
                      className="text-[11px] font-bold text-slate-500 hover:text-slate-800 flex items-center space-x-1 cursor-pointer transition"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Edit Email / Registration Details</span>
                    </button>

                    <div className="p-4 rounded-xl bg-blue-50/90 border border-blue-200 text-slate-800 space-y-2.5">
                      <div className="flex items-center space-x-2.5">
                        <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center font-bold text-xs shrink-0">
                          <Mail className="w-4 h-4" />
                        </div>
                        <div>
                          <span className="font-bold text-xs text-blue-950 block">6-Digit OTP Sent to Email</span>
                          <span className="text-[10px] text-blue-700 font-semibold">Check Inbox &amp; Spam folder</span>
                        </div>
                      </div>
                      <div className="font-mono font-bold text-slate-900 bg-white px-3 py-2 rounded-lg border border-blue-200 text-center text-xs break-all">
                        {regMaskedEmail || regVerificationEmail}
                      </div>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 mb-1.5">
                        Enter 6-Digit Email OTP *
                      </label>
                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                          <Hash className="w-4 h-4" />
                        </div>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          required
                          autoFocus
                          maxLength={6}
                          value={regOtpCode}
                          onChange={(e) => setRegOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          placeholder="Enter 6-digit OTP"
                          className="w-full min-h-[46px] pl-10 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl font-mono font-bold text-center tracking-[0.35em] text-base text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-hidden transition"
                        />
                      </div>
                    </div>

                    <div className="space-y-2.5 pt-1">
                      <button
                        type="submit"
                        disabled={isVerifyingOtp || regOtpCode.trim().length !== 6}
                        className="w-full min-h-[46px] py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold text-xs rounded-xl shadow-xs transition flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50"
                      >
                        <ShieldCheck className="w-4 h-4" />
                        <span>{isVerifyingOtp ? 'Verifying OTP...' : 'Verify OTP & Complete Registration'}</span>
                      </button>

                      <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 text-[11px]">
                        <span className="text-slate-500">Didn&apos;t receive the OTP?</span>
                        <button
                          type="button"
                          onClick={handleResendRegistrationOtp}
                          disabled={resendCooldown > 0 || isResendingEmail}
                          className="font-bold text-blue-600 hover:text-blue-800 disabled:text-slate-400 cursor-pointer disabled:cursor-not-allowed transition flex items-center space-x-1"
                        >
                          <RefreshCw className={`w-3 h-3 ${isResendingEmail ? 'animate-spin' : ''}`} />
                          {isResendingEmail ? (
                            <span>Sending OTP...</span>
                          ) : resendCooldown > 0 ? (
                            <span>Resend OTP in {resendCooldown}s</span>
                          ) : (
                            <span>Resend OTP</span>
                          )}
                        </button>
                      </div>
                    </div>
                  </form>
                )}
              </div>
            )}

            {tab === 'forgot' && (
              <div>
                {forgotStep === 'request' ? (
                  <form onSubmit={handleSendOtp} className="space-y-4 text-xs">
                    <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-900 space-y-1">
                      <div className="font-bold flex items-center space-x-1.5">
                        <Mail className="w-4 h-4 text-blue-600 shrink-0" />
                        <span>Gmail Verification OTP</span>
                      </div>
                      <p className="text-[11px] text-blue-700 leading-relaxed">
                        Enter your registered Gmail address or Roll Number. A secure 6-digit verification code will be dispatched to your Gmail inbox.
                      </p>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 mb-1">
                        Registered Gmail or Roll Number *
                      </label>
                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                          <Mail className="w-4 h-4" />
                        </div>
                        <input
                          type="text"
                          required
                          value={forgotIdentifier}
                          onChange={(e) => setForgotIdentifier(e.target.value)}
                          placeholder="e.g. student@cbt.com or ROLL-100001"
                          className="w-full min-h-[44px] pl-10 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={loading}
                      className="w-full min-h-[44px] py-2.5 px-4 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-bold text-xs rounded-xl shadow-xs transition flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50"
                    >
                      <Send className="w-4 h-4" />
                      <span>{loading ? 'Dispatching Verification OTP...' : 'Send OTP to Gmail'}</span>
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleVerifyAndResetPassword} className="space-y-4 text-xs">
                    <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-950 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-bold flex items-center space-x-1.5">
                          <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
                          <span>OTP Dispatched</span>
                        </span>
                        <button
                          type="button"
                          onClick={handleSendOtp}
                          disabled={loading}
                          className="min-h-[36px] px-1.5 text-[11px] font-bold text-blue-700 hover:underline cursor-pointer"
                        >
                          Resend Code
                        </button>
                      </div>
                      <p className="text-[11px] text-blue-800">
                        Gmail Address: <strong className="font-mono break-all">{forgotMaskedEmail || forgotEmail}</strong>
                      </p>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 mb-1">
                        6-Digit Verification OTP *
                      </label>
                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                          <Hash className="w-4 h-4" />
                        </div>
                        <input
                          type="text"
                          required
                          maxLength={6}
                          value={otpCode}
                          onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                          placeholder="Enter 6-digit OTP code"
                          className="w-full min-h-[44px] pl-10 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl font-mono font-bold text-center tracking-widest text-sm text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 mb-1">
                        New Password (Minimum 6 characters) *
                      </label>
                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                          <KeyRound className="w-4 h-4" />
                        </div>
                        <input
                          type="password"
                          required
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="Enter new password"
                          className="w-full min-h-[44px] pl-10 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 mb-1">
                        Confirm New Password *
                      </label>
                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                          <KeyRound className="w-4 h-4" />
                        </div>
                        <input
                          type="password"
                          required
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          placeholder="Confirm new password"
                          className="w-full min-h-[44px] pl-10 pr-3.5 py-2.5 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-medium text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden transition"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={loading}
                      className="w-full min-h-[46px] py-2.5 px-4 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-bold text-xs rounded-xl shadow-xs transition flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{loading ? 'Verifying OTP & Updating...' : 'Verify OTP & Reset Password'}</span>
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {registeredAdmitCard && (
        <OfficialAdmitCardModal
          data={registeredAdmitCard}
          onClose={() => {
            setRegisteredAdmitCard(null);
            onSuccess?.();
          }}
        />
      )}
    </div>
  );
};
