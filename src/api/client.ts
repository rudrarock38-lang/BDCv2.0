import { waitForFirebaseUser } from '../lib/firebase';

const TOKEN_STORAGE_KEY = 'pariksha_cbt_auth_token';

export function setAuthToken(token: string | null) {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

let activeRefreshPromise: Promise<{ token: string; user: any } | null> | null = null;

export async function refreshBackendSessionFromFirebase(): Promise<{ token: string; user: any } | null> {
  if (activeRefreshPromise) return activeRefreshPromise;

  activeRefreshPromise = (async () => {
    try {
      const fbUser = await waitForFirebaseUser(2500);
      if (!fbUser || !fbUser.email) return null;

      // Never overwrite an active admin/student session with a different Google account
      // (for example, if the admin connected Google Drive using a secondary Gmail account).
      let storedUser: any = null;
      try {
        const raw = localStorage.getItem('pariksha_cbt_auth_user');
        storedUser = raw ? JSON.parse(raw) : null;
      } catch {
        storedUser = null;
      }
      if (
        storedUser?.email &&
        String(storedUser.email).trim().toLowerCase() !== fbUser.email.trim().toLowerCase()
      ) {
        return null;
      }

      const idToken = await fbUser.getIdToken(true);
      if (!idToken) return null;

      const res = await fetch('/api/auth/firebase-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uid: fbUser.uid,
          email: fbUser.email,
          name: fbUser.displayName || fbUser.email.split('@')[0],
          email_verified: fbUser.emailVerified,
          idToken,
        }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (!data?.token || !data?.user) return null;

      if (storedUser?.role === 'admin' && data.user.role !== 'admin') {
        return null;
      }

      setAuthToken(data.token);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('pariksha:session-refreshed', {
            detail: { user: data.user, token: data.token },
          })
        );
      }
      return { token: data.token, user: data.user };
    } catch {
      return null;
    } finally {
      activeRefreshPromise = null;
    }
  })();

  return activeRefreshPromise;
}

export async function authFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const token = getAuthToken();
  const headers = new Headers(options.headers || {});
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (
    options.body &&
    typeof options.body === 'string' &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(url, { ...options, headers });
}

function formatServerErrorMessage(raw: string, status: number): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return `Request failed (HTTP ${status})`;

  // Unwrap nested Gemini JSON error string if present
  try {
    const parsed = JSON.parse(trimmed);
    const nested = parsed?.error?.message || parsed?.message || parsed?.error;
    if (typeof nested === 'string' && nested.trim()) {
      return formatServerErrorMessage(nested, parsed?.error?.code || status);
    }
  } catch {
    // not JSON, continue
  }

  // Handle HTML error responses from proxy/server (e.g. 413, 502, 504)
  if (trimmed.startsWith('<') || trimmed.toLowerCase().includes('<html')) {
    if (status === 413) {
      return 'Uploaded file is too large for a single request. Try splitting into smaller files or under 20 MB.';
    }
    if (status === 502 || status === 504) {
      return 'Server took too long processing this document. Try uploading fewer pages or smaller batches.';
    }
    return `Server error (HTTP ${status}). Please try again.`;
  }

  return trimmed;
}

async function authFetchWithRetry(url: string, options: RequestInit = {}): Promise<Response> {
  let res = await authFetch(url, options);
  const isAuthEndpoint = url.startsWith('/api/auth/') && !url.startsWith('/api/auth/session');

  if (res.status === 401 && !isAuthEndpoint) {
    // Check if the 401 came from an external integration (e.g. Google Drive OAuth) rather than Pariksha CBT session auth
    let errCode: string | undefined;
    try {
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        const cloned = await res.clone().json().catch(() => null);
        errCode = cloned?.code;
      }
    } catch {
      // ignore body parse errors
    }

    if (errCode === 'DRIVE_AUTH_REQUIRED') {
      return res;
    }

    const refreshed = await refreshBackendSessionFromFirebase();
    if (refreshed?.token) {
      const retryHeaders = new Headers(options.headers || {});
      retryHeaders.set('Authorization', `Bearer ${refreshed.token}`);
      res = await authFetch(url, { ...options, headers: retryHeaders });
    }

    if (res.status === 401 && typeof window !== 'undefined') {
      // Confirm the backend Pariksha session itself is actually invalid before logging the user out
      let sessionStillValid = false;
      if (!url.startsWith('/api/auth/session')) {
        try {
          const checkRes = await authFetch('/api/auth/session');
          sessionStillValid = checkRes.ok;
        } catch {
          sessionStillValid = false;
        }
      }

      if (!sessionStillValid) {
        window.dispatchEvent(
          new CustomEvent('pariksha:session-expired', {
            detail: { message: 'Session expired or invalid token. Please log in again.' },
          })
        );
      }
    }
  }
  return res;
}

async function request<T = any>(url: string, options: RequestInit = {}): Promise<T> {
  const res = await authFetchWithRetry(url, options);
  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    if (contentType.includes('application/json')) {
      const errData = await res.json().catch(() => ({}));
      const rawMsg = errData.error || errData.message || '';
      const err: any = new Error(formatServerErrorMessage(String(rawMsg), res.status));
      if (errData?.code) err.code = errData.code;
      err.status = res.status;
      throw err;
    }
    const text = await res.text().catch(() => '');
    const err: any = new Error(formatServerErrorMessage(text, res.status));
    err.status = res.status;
    throw err;
  }
  if (contentType.includes('application/json')) {
    return res.json();
  }
  return (await res.text()) as unknown as T;
}

function toQuery(params?: Record<string, any>): string {
  if (!params) return '';
  const sp = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') {
      sp.set(k, String(v));
    }
  });
  const q = sp.toString();
  return q ? `?${q}` : '';
}

export const api = {
  // Auth & Recovery
  firebaseSync(payload: {
    uid: string;
    email: string;
    name: string;
    role?: string;
    mobile?: string;
    roll_number?: string;
    email_verified?: boolean;
    idToken?: string;
    password?: string;
  }) {
    return request('/api/auth/firebase-sync', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  login(identifier: string, password: string, role?: string) {
    return request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier, password, role }),
    });
  },

  googleLogin(payload: {
    email: string;
    name?: string;
    idToken?: string;
    googleToken?: string | null;
    forceRole?: 'admin' | 'student';
    roll_number?: string;
  }) {
    return request('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  checkSession() {
    return request<{ valid: boolean; user: any }>('/api/auth/session');
  },

  getRegistrationConfig() {
    return request<{
      allow_student_registration: boolean;
      student_reg_otp_enabled: boolean;
      quick_4field_reg_enabled?: boolean;
      student_approval_required?: boolean;
      email_otp_delivery_configured?: boolean;
      has_auth_error?: boolean;
      total_senders?: number;
    }>('/api/auth/registration-config');
  },

  quickAccessAuth(payload: {
    name: string;
    mobile: string;
    email: string;
    target_exam: string;
  }) {
    return request<{
      user?: any;
      token?: string;
      is_returning?: boolean;
      pending_approval?: boolean;
      email?: string;
      message: string;
    }>('/api/auth/quick-access', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  quickLogin(payload: { name: string; mobile: string }) {
    return request<{
      user?: any;
      token?: string;
      is_returning?: boolean;
      pending_approval?: boolean;
      message: string;
    }>('/api/auth/quick-login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateQuickAccessSettings(payload: {
    quick_4field_reg_enabled?: boolean;
    student_approval_required?: boolean;
  }) {
    return request<{
      success: boolean;
      quick_4field_reg_enabled: boolean;
      student_approval_required: boolean;
    }>('/api/settings/quick-access', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  sendRegistrationOtp(payload: {
    name: string;
    email: string;
    mobile?: string;
    password: string;
    googleToken?: string;
  }) {
    return request<{
      sent: boolean;
      otp_required: boolean;
      email: string;
      masked_email: string;
      expires_in_seconds: number;
      message: string;
    }>('/api/auth/register/send-otp', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  verifyRegistrationOtp(payload: { email: string; otp: string }) {
    return request<{ user: any; token: string; message: string }>('/api/auth/register/verify-otp', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  registerDirect(payload: {
    name: string;
    email: string;
    mobile?: string;
    password: string;
  }) {
    return request<{ user: any; token: string; message: string }>('/api/auth/register/direct', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  sendStudentForgotPasswordOtp(identifier: string, googleToken?: string) {
    return request('/api/auth/forgot-password/otp', {
      method: 'POST',
      body: JSON.stringify({ identifier, googleToken }),
    });
  },

  verifyStudentResetPassword(payload: {
    email: string;
    otp: string;
    new_password: string;
  }) {
    return request('/api/auth/forgot-password/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // Student Portal & Exams
  getExams(params?: { role?: string; student_id?: string }) {
    return request(`/api/exams${toQuery(params)}`);
  },

  getExam(id: string) {
    return request(`/api/exams/${encodeURIComponent(id)}`);
  },

  getExamById(id: string) {
    return request(`/api/exams/${encodeURIComponent(id)}`);
  },

  getStudentResults(studentId: string) {
    return request(`/api/students/${encodeURIComponent(studentId)}/results`);
  },

  getStudentProfile(studentId: string) {
    return request(`/api/students/${encodeURIComponent(studentId)}/profile`);
  },

  updateStudentProfile(studentId: string, payload: Record<string, any>) {
    return request(`/api/students/${encodeURIComponent(studentId)}/profile`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  startExamAttempt(examId: string, studentId: string) {
    return request('/api/attempts/start', {
      method: 'POST',
      body: JSON.stringify({ exam_id: examId, student_id: studentId }),
    });
  },

  saveAnswer(payload: {
    attempt_id: string;
    exam_id?: string;
    question_id: string;
    selected_option: string | null;
    is_marked_for_review: boolean;
    is_visited: boolean;
  }) {
    return request('/api/attempts/answer', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  recordTabSwitch(attemptId: string) {
    return request(`/api/attempts/${encodeURIComponent(attemptId)}/tab-switch`, {
      method: 'POST',
    });
  },

  submitExamAttempt(
    attemptId: string,
    payload?: {
      exam_id?: string;
      answers?: Array<{
        question_id: string;
        selected_option: string | null;
        is_marked_for_review: boolean;
        is_visited: boolean;
      }>;
    }
  ) {
    return request(`/api/attempts/${encodeURIComponent(attemptId)}/submit`, {
      method: 'POST',
      body: payload ? JSON.stringify(payload) : undefined,
    });
  },

  getAttemptResult(attemptId: string, role?: string) {
    return request(`/api/attempts/${encodeURIComponent(attemptId)}/result${toQuery({ role })}`);
  },

  // Admin Overview & Settings
  getAdminStats() {
    return request('/api/admin/stats');
  },

  getSettings() {
    return request('/api/settings');
  },

  updateSettings(settings: Record<string, string>) {
    return request('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
  },

  toggleRegOtp(enabled: boolean) {
    return request('/api/settings/reg-otp', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    });
  },

  toggleCalculatorSetting(enabled: boolean) {
    return request<{ success: boolean; enabled: boolean }>('/api/settings/calculator', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    });
  },

  // Subjects & Topics
  getSubjects() {
    return request('/api/subjects');
  },

  createSubject(payload: { name: string; code?: string; description?: string }) {
    return request('/api/subjects', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateSubject(id: string, payload: { name: string; code?: string; description?: string }) {
    return request(`/api/subjects/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteSubject(id: string) {
    return request(`/api/subjects/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getTopics(subjectId?: string) {
    return request(`/api/topics${toQuery({ subject_id: subjectId })}`);
  },

  createTopic(payload: { subject_id: string; name: string; description?: string }) {
    return request('/api/topics', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateTopic(id: string, payload: { name: string; description?: string }) {
    return request(`/api/topics/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteTopic(id: string) {
    return request(`/api/topics/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Question Bank
  getQuestions(params?: {
    subject_id?: string;
    topic_id?: string;
    difficulty?: string;
    source_type?: string;
    verification_status?: string;
    search?: string;
  }) {
    return request(`/api/questions${toQuery(params)}`);
  },

  createQuestion(payload: Record<string, any>) {
    return request('/api/questions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateQuestion(id: string, payload: Record<string, any>) {
    return request(`/api/questions/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteQuestion(id: string) {
    return request(`/api/questions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  batchDeleteQuestions(questionIds: string[]) {
    return request('/api/questions/batch-delete', {
      method: 'POST',
      body: JSON.stringify({ question_ids: questionIds }),
    });
  },

  batchUpdateSubject(questionIds: string[], subjectId: string) {
    return request('/api/questions/batch-subject', {
      method: 'POST',
      body: JSON.stringify({ question_ids: questionIds, subject_id: subjectId }),
    });
  },

  verifyQuestion(id: string, payload: { verification_status: string }) {
    return request(`/api/questions/${encodeURIComponent(id)}/verify`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  batchVerifyQuestions(questionIds: string[], verificationStatus: string) {
    return request('/api/questions/batch-verify', {
      method: 'POST',
      body: JSON.stringify({ question_ids: questionIds, verification_status: verificationStatus }),
    });
  },

  bulkUploadQuestions(
    rows: any[],
    commit: boolean,
    options?: {
      exam_id?: string;
      subject_id?: string;
      language_mode?: string;
      source_type?: string;
      source_exam?: string;
      source_year?: string;
      attach_existing?: boolean;
      folder_id?: string;
      folder_name?: string;
      file_id?: string;
      file_name?: string;
      original_filename?: string;
      exam_date?: string;
      shift?: string;
      tier?: string;
      total_marks?: number;
      publish_status?: 'draft' | 'scheduled' | 'live';
      start_datetime?: string;
      end_datetime?: string;
    }
  ) {
    return request('/api/questions/bulk-upload', {
      method: 'POST',
      body: JSON.stringify({ rows, commit, ...(options || {}) }),
    });
  },

  organizeQuestionsWithAI(payload: {
    raw_text?: string;
    raw_rows?: any[];
    exam_id?: string;
    target_subject_id?: string;
  }) {
    return request('/api/questions/ai-organize', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  saveOrganizedQuestionsWithAI(payload: {
    questions: any[];
    exam_id?: string;
    create_exam?: Record<string, any>;
    source_type?: string;
    source_exam?: string;
    source_year?: string;
    exam_date?: string;
    shift?: string;
    tier?: string;
    folder_id?: string;
    folder_name?: string;
    file_id?: string;
    file_name?: string;
    original_filename?: string;
    total_marks?: number;
    publish_status?: 'draft' | 'scheduled' | 'live';
    start_datetime?: string;
    end_datetime?: string;
  }) {
    return request('/api/questions/ai-save', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // Exam Management
  createExam(payload: Record<string, any>) {
    return request('/api/exams', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateExam(id: string, payload: Record<string, any>) {
    return request(`/api/exams/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteExam(id: string) {
    return request(`/api/exams/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  autoAssignExamQuestions(examId: string, payload: { count?: number; subject_id?: string }) {
    return request(`/api/exams/${encodeURIComponent(examId)}/auto-assign`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  publishExamResults(examId: string, publish: boolean) {
    return request(`/api/exams/${encodeURIComponent(examId)}/publish-results`, {
      method: 'POST',
      body: JSON.stringify({ publish }),
    });
  },

  updateExamAdmitCard(examId: string, enabled: boolean) {
    return request(`/api/exams/${encodeURIComponent(examId)}/admit-card`, {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    });
  },

  updateExamReattempt(examId: string, allowReattempt: boolean, maxAttempts: number = 0) {
    return request(`/api/exams/${encodeURIComponent(examId)}/reattempt`, {
      method: 'POST',
      body: JSON.stringify({ allow_reattempt: allowReattempt, max_attempts: maxAttempts }),
    });
  },

  updateExamCalculator(examId: string, enabled: boolean) {
    return request<{ success: boolean; calculator_enabled: number }>(
      `/api/exams/${encodeURIComponent(examId)}/calculator`,
      {
        method: 'POST',
        body: JSON.stringify({ enabled }),
      }
    );
  },

  updateExamAccessControl(
    examId: string,
    payload: {
      is_active?: boolean | number;
      is_locked?: boolean | number;
      status?: 'draft' | 'scheduled' | 'live' | 'completed';
      start_datetime?: string | null;
      end_datetime?: string | null;
    }
  ) {
    return request<any>(`/api/exams/${encodeURIComponent(examId)}/access-control`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  saveManualExam(payload: {
    exam: Record<string, any>;
    questions: any[];
    publish_now: boolean;
  }) {
    return request('/api/exams/manual-save', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getExamMonitoring(examId: string) {
    return request(`/api/exams/${encodeURIComponent(examId)}/monitoring`);
  },

  // Student Management
  getStudents(params?: { search?: string; status?: string; admit_card?: string }) {
    return request(`/api/students${toQuery(params)}`);
  },

  createStudent(payload: Record<string, any>) {
    return request('/api/students', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateStudent(id: string, payload: Record<string, any>) {
    return request(`/api/students/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  resetStudentPassword(id: string, newPassword: string) {
    return request(`/api/students/${encodeURIComponent(id)}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ new_password: newPassword }),
    });
  },

  deleteStudent(id: string) {
    return request(`/api/students/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  bulkImportStudents(payload: { students: any[]; exam_id?: string }) {
    return request('/api/students/bulk-import', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getStudentPerformance(studentId: string) {
    return request(`/api/students/${encodeURIComponent(studentId)}/performance`);
  },

  getExamAccessSettings() {
    return request('/api/admin/exam-access-mode');
  },

  setExamAccessSettings(mode: 'custom_or_open' | 'strict_assigned') {
    return request('/api/admin/exam-access-mode', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    });
  },

  assignStudentExam(
    studentId: string,
    payload: { assigned_exam_id: string | null; seat_number?: string }
  ) {
    return request(`/api/students/${encodeURIComponent(studentId)}/assign-exam`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  batchAssignStudentExam(payload: {
    student_ids: string[];
    assigned_exam_id: string | null;
    seat_prefix?: string;
  }) {
    return request('/api/students/batch-assign-exam', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getPendingRegistrations() {
    return request('/api/students/pending');
  },

  approvePendingRegistration(id: string) {
    return request(`/api/students/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
    });
  },

  approveAllPendingRegistrations() {
    return request<{ success: boolean; approved_count: number; message: string }>('/api/students/approve-all', {
      method: 'POST',
    });
  },

  getAdmitCardSummary() {
    return request('/api/students/admit-card-summary');
  },

  updateStudentAdmitCard(studentId: string, enabled: boolean) {
    return request(`/api/students/${encodeURIComponent(studentId)}/admit-card`, {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    });
  },

  batchUpdateStudentAdmitCard(payload: { student_ids: string[]; enabled: boolean }) {
    return request('/api/students/batch-admit-card', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  setAllStudentsAdmitCard(enabled: boolean) {
    return request('/api/students/all-admit-card', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    });
  },

  // Gate Verification
  getVerificationExams() {
    return request('/api/verification/exams');
  },

  getExamCandidates(examId: string, search?: string, status?: string) {
    return request(
      `/api/verification/exams/${encodeURIComponent(examId)}/candidates${toQuery({
        search,
        status,
      })}`
    );
  },

  lookupCandidate(examId: string, identifier: string) {
    return request(
      `/api/verification/lookup${toQuery({ exam_id: examId, identifier })}`
    );
  },

  verifyCandidate(payload: {
    exam_id: string;
    student_id: string;
    status: 'verified' | 'pending' | 'rejected';
    seat_number?: string;
    desk_notes?: string;
  }) {
    return request('/api/verification/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  bulkVerifyCandidates(payload: {
    exam_id: string;
    student_ids: string[];
    status: 'verified' | 'pending' | 'rejected';
  }) {
    return request('/api/verification/bulk-verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  setGateVerificationPolicy(required: boolean) {
    return request('/api/verification/policy', {
      method: 'POST',
      body: JSON.stringify({ require_gate_verification: required }),
    });
  },

  // Admin Results & Mailer & Firebase
  getAdminResults(params?: { exam_id?: string }) {
    return request(`/api/admin/results${toQuery(params)}`);
  },

  togglePublishResult(resultId: string) {
    return request(`/api/admin/results/${encodeURIComponent(resultId)}/toggle-publish`, {
      method: 'POST',
    });
  },

  allowStudentReattempt(attemptId: string) {
    return request(`/api/admin/attempts/${encodeURIComponent(attemptId)}/allow-reattempt`, {
      method: 'POST',
    });
  },

  sendResultEmail(resultId: string, googleToken?: string) {
    return request(`/api/admin/results/${encodeURIComponent(resultId)}/send-email`, {
      method: 'POST',
      body: JSON.stringify({ googleToken }),
    });
  },

  getGmailStatus() {
    return request<{
      connected: boolean;
      has_smtp_password?: boolean;
      secrets_configured?: boolean;
      senderEmail: string;
      scope: string;
      pool_summary?: any;
    }>('/api/gmail/status');
  },

  getGmailConfig() {
    return request('/api/gmail/config');
  },

  saveGmailConfig(payload: {
    smtp_host: string;
    smtp_port: string;
    smtp_user: string;
    smtp_pass?: string;
  }) {
    return request('/api/gmail/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  testSendGmail(recipientEmail: string, googleToken?: string) {
    return request('/api/gmail/test', {
      method: 'POST',
      body: JSON.stringify({ to: recipientEmail, googleToken }),
    });
  },

  getEmailSenders() {
    return request<{
      senders: Array<{
        id: string;
        label: string;
        email: string;
        smtp_host: string;
        smtp_port: number;
        daily_limit: number;
        sent_today: number;
        remaining_today: number;
        last_sent_date: string;
        is_primary: boolean;
        is_enabled: boolean;
        status: 'active' | 'limit_reached' | 'auth_error' | 'disabled' | string;
        last_error: string | null;
        has_password: boolean;
        created_at: string;
        updated_at: string;
      }>;
      summary: {
        total_senders: number;
        active_senders: number;
        ready_senders: number;
        total_sent_today: number;
        total_capacity_today: number;
        remaining_today: number;
        active_primary_email: string;
      };
    }>('/api/gmail/senders');
  },

  saveEmailSender(payload: {
    id?: string;
    label?: string;
    email: string;
    app_password?: string;
    smtp_host?: string;
    smtp_port?: number;
    daily_limit?: number;
    is_primary?: boolean;
    is_enabled?: boolean;
  }) {
    return request<{ success: boolean; sender: any; senders: any[]; summary: any }>('/api/gmail/senders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  setPrimaryEmailSender(id: string) {
    return request<{ success: boolean; senders: any[]; summary: any }>(
      `/api/gmail/senders/${encodeURIComponent(id)}/set-primary`,
      { method: 'POST' }
    );
  },

  toggleEmailSender(id: string, is_enabled?: boolean) {
    return request<{ success: boolean; senders: any[]; summary: any }>(
      `/api/gmail/senders/${encodeURIComponent(id)}/toggle`,
      {
        method: 'POST',
        body: JSON.stringify(is_enabled !== undefined ? { is_enabled } : {}),
      }
    );
  },

  resetEmailSenderQuota(id: string) {
    return request<{ success: boolean; senders: any[]; summary: any }>(
      `/api/gmail/senders/${encodeURIComponent(id)}/reset-quota`,
      { method: 'POST' }
    );
  },

  testEmailSender(id: string, to?: string) {
    return request<{ success: boolean; message: string; senders: any[]; summary: any }>(
      `/api/gmail/senders/${encodeURIComponent(id)}/test`,
      {
        method: 'POST',
        body: JSON.stringify({ to }),
      }
    );
  },

  deleteEmailSender(id: string) {
    return request<{ success: boolean; senders: any[]; summary: any }>(
      `/api/gmail/senders/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
  },

  getApprovedAdminEmails() {
    return request<{
      direct_admins: string[];
      approved_admins: Array<{
        id: string;
        email: string;
        name: string;
        notes: string;
        is_active: boolean;
        added_by: string;
        has_password: boolean;
        created_at: string;
        updated_at: string;
      }>;
    }>('/api/admin/approved-emails');
  },

  addApprovedAdminEmail(payload: {
    email: string;
    name?: string;
    notes?: string;
    password?: string;
  }) {
    return request<{
      success: boolean;
      message: string;
      direct_admins: string[];
      approved_admins: any[];
    }>('/api/admin/approved-emails', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  toggleApprovedAdminEmail(id: string, is_active?: boolean) {
    return request<{ success: boolean; direct_admins: string[]; approved_admins: any[] }>(
      `/api/admin/approved-emails/${encodeURIComponent(id)}/toggle`,
      {
        method: 'POST',
        body: JSON.stringify(is_active !== undefined ? { is_active } : {}),
      }
    );
  },

  setApprovedAdminPassword(id: string, password: string) {
    return request<{ success: boolean; direct_admins: string[]; approved_admins: any[] }>(
      `/api/admin/approved-emails/${encodeURIComponent(id)}/set-password`,
      {
        method: 'POST',
        body: JSON.stringify({ password }),
      }
    );
  },

  deleteApprovedAdminEmail(id: string) {
    return request<{ success: boolean; direct_admins: string[]; approved_admins: any[] }>(
      `/api/admin/approved-emails/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
  },

  getFirebaseStatus() {
    return request('/api/firebase/status');
  },

  testFirebaseConnection() {
    return request('/api/firebase/test', {
      method: 'POST',
    });
  },

  exportFirebaseData() {
    return request<{
      users?: any[];
      subjects: any[];
      topics: any[];
      questions: any[];
      exams: any[];
      exam_attempts?: any[];
      results: any[];
      exam_patterns?: any[];
      pyq_documents?: any[];
      question_folders?: any[];
      question_files?: any[];
      settings: Record<string, string>;
    }>('/api/firebase/export');
  },

  syncAllToFirebase(payload?: {
    cloudSynced?: boolean;
    totalSynced?: number;
    breakdown?: Record<string, number>;
  }) {
    return request('/api/firebase/sync', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  },

  hydrateFromFirebase(payload: {
    users?: any[];
    subjects?: any[];
    topics?: any[];
    questions?: any[];
    exams?: any[];
    exam_attempts?: any[];
    results?: any[];
    question_folders?: any[];
    question_files?: any[];
    exam_patterns?: any[];
    pyq_documents?: any[];
    settings?: Record<string, any>;
  }) {
    return request<{
      success: boolean;
      restoredCounts: Record<string, number>;
    }>('/api/firebase/hydrate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  studentRestoreFromFirestore(payload: {
    exams?: any[];
    questions?: any[];
  }) {
    return request<{
      success: boolean;
      restoredCounts: {
        exams: number;
        questions: number;
        exam_questions: number;
      };
    }>('/api/firebase/student-restore', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  studentRestoreHistoryFromFirestore(payload: {
    exam_attempts?: any[];
    results?: any[];
  }) {
    return request<{
      success: boolean;
      restored: {
        exam_attempts: number;
        results: number;
      };
    }>('/api/firebase/student-restore-history', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // PDF & Document Question Extraction
  uploadPdfQuestions(payload: {
    pdf_base64?: string;
    images?: { base64: string; mimeType: string; name?: string }[];
    raw_text?: string;
    exam_hint?: string;
    year_hint?: string;
    shift_hint?: string;
    language_mode?: string;
    drive_file_url?: string;
  }) {
    return request('/api/pyq/upload-pdf', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  savePyqQuestions(payload: {
    questions: any[];
    exam_category?: string;
    pyq_year?: string;
    exam_date?: string;
    shift?: string;
    tier?: string;
    source_type?: string;
    source_document_url?: string;
    create_exam?: Record<string, any>;
    folder_id?: string;
    folder_name?: string;
    file_id?: string;
    file_name?: string;
    original_filename?: string;
    total_marks?: number;
    publish_status?: 'draft' | 'scheduled' | 'live';
    start_datetime?: string;
    end_datetime?: string;
  }) {
    return request('/api/pyq/save', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // Question Vault & PYQ Hierarchy (Folders & Files)
  getPyqHubTree() {
    return request<{
      categories: any[];
      total_categories: number;
      total_sub_exams: number;
      total_files: number;
      total_live_files: number;
      total_questions: number;
    }>('/api/pyq-hub/tree');
  },

  getVaultFolders() {
    return request('/api/vault/folders');
  },

  createVaultFolder(payload: {
    name: string;
    description?: string;
    color?: string;
    parent_id?: string | null;
    folder_type?: 'category' | 'exam';
    default_duration?: number;
    default_pos_marks?: number;
    default_neg_marks?: number;
    default_total_q?: number;
  }) {
    return request('/api/vault/folders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateVaultFolder(
    id: string,
    payload: {
      name?: string;
      description?: string;
      color?: string;
      parent_id?: string | null;
      folder_type?: 'category' | 'exam';
      default_duration?: number;
      default_pos_marks?: number;
      default_neg_marks?: number;
      default_total_q?: number;
    }
  ) {
    return request(`/api/vault/folders/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteVaultFolder(id: string) {
    return request(`/api/vault/folders/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getVaultFiles(params?: {
    folder_id?: string;
    include_children?: boolean | string;
    published?: string;
    year?: string;
    search?: string;
  }) {
    return request(`/api/vault/files${toQuery(params)}`);
  },

  createVaultFile(payload: {
    folder_id?: string;
    folder_name?: string;
    name: string;
    exam_name?: string;
    pyq_year?: string;
    exam_date?: string;
    shift?: string;
    tier?: string;
    description?: string;
    duration_minutes?: number;
    positive_marks?: number;
    negative_marks?: number;
    total_marks?: number | null;
    publish_status?: 'draft' | 'scheduled' | 'live';
    start_datetime?: string | null;
    end_datetime?: string | null;
    language_mode?: string;
    question_ids?: string[];
  }) {
    return request('/api/vault/files', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getVaultFileDetail(id: string) {
    return request(`/api/vault/files/${encodeURIComponent(id)}`);
  },

  updateVaultFile(id: string, payload: Record<string, any>) {
    return request(`/api/vault/files/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteVaultFile(id: string, deleteQuestions: boolean = false) {
    return request(`/api/vault/files/${encodeURIComponent(id)}${toQuery({ delete_questions: deleteQuestions ? 'true' : undefined })}`, {
      method: 'DELETE',
    });
  },

  togglePublishVaultFile(
    id: string,
    payload?: {
      publish?: boolean;
      publish_status?: 'draft' | 'scheduled' | 'live';
      start_datetime?: string | null;
      end_datetime?: string | null;
      exam_name?: string;
      duration_minutes?: number;
      positive_marks?: number;
      negative_marks?: number;
      total_marks?: number | null;
    }
  ) {
    return request(`/api/vault/files/${encodeURIComponent(id)}/toggle-publish`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  },

  addQuestionsToVaultFile(fileId: string, questionIds: string[]) {
    return request(`/api/vault/files/${encodeURIComponent(fileId)}/questions`, {
      method: 'POST',
      body: JSON.stringify({ question_ids: questionIds }),
    });
  },

  removeQuestionFromVaultFile(fileId: string, questionId: string) {
    return request(`/api/vault/files/${encodeURIComponent(fileId)}/questions/${encodeURIComponent(questionId)}`, {
      method: 'DELETE',
    });
  },

  reorderVaultFileQuestions(fileId: string, questionIds: string[]) {
    return request(`/api/vault/files/${encodeURIComponent(fileId)}/reorder`, {
      method: 'POST',
      body: JSON.stringify({ question_ids: questionIds }),
    });
  },

  transferVaultFileQuestions(
    sourceFileId: string,
    payload: { target_file_id: string; question_ids: string[]; mode: 'move' | 'copy' }
  ) {
    return request(`/api/vault/files/${encodeURIComponent(sourceFileId)}/transfer-questions`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  duplicateVaultFile(id: string, payload?: { name?: string; folder_id?: string }) {
    return request(`/api/vault/files/${encodeURIComponent(id)}/duplicate`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  },

  // Phase 1: AI PYQ Intelligence & Google Drive Source PDF Archive
  getAiPyqHealth() {
    return request('/api/ai-pyq/health');
  },

  getExamPatterns() {
    return request<{ patterns: any[] }>('/api/ai-pyq/patterns');
  },

  createExamPattern(payload: Record<string, any>) {
    return request('/api/ai-pyq/patterns', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateExamPattern(id: string, payload: Record<string, any>) {
    return request(`/api/ai-pyq/patterns/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteExamPattern(id: string) {
    return request(`/api/ai-pyq/patterns/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getPyqDocuments(params?: {
    exam_pattern_id?: string;
    status?: string;
    search?: string;
    sha256?: string;
  }) {
    return request<{ documents: any[]; driveArchiveFolder: string }>(
      `/api/ai-pyq/documents${toQuery(params)}`
    );
  },

  registerPyqDocument(payload: {
    exam_pattern_id?: string | null;
    exam_name: string;
    exam_year?: string | null;
    shift?: string | null;
    original_filename: string;
    file_sha256: string;
    file_size_bytes: number;
    drive_file_id: string;
    drive_web_view_link: string;
    question_folder_id?: string | null;
    notes?: string | null;
  }) {
    return request('/api/ai-pyq/documents', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deletePyqDocument(id: string) {
    return request(`/api/ai-pyq/documents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getAdminPermissions() {
    return request<{ permissions: any[]; currentPermissions: any | null }>('/api/ai-pyq/permissions');
  },

  updateAdminPermissions(adminId: string, payload: Record<string, any>) {
    return request(`/api/ai-pyq/permissions/${encodeURIComponent(adminId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  getAiAuditLogs(params?: { entity_type?: string; action_type?: string; limit?: number }) {
    return request<{ logs: any[] }>(`/api/ai-pyq/audit-logs${toQuery(params)}`);
  },

  // Phase 2: Resumable Bulk PDF Extraction Queue & Staging
  enqueuePdfExtractionJob(payload: { document_id: string; file: File; batch_size?: number }) {
    const formData = new FormData();
    formData.append('document_id', payload.document_id);
    if (payload.batch_size) {
      formData.append('batch_size', String(payload.batch_size));
    }
    formData.append('pdf', payload.file);
    return request<{ job: any; total_pages: number }>('/api/ai-pyq/jobs/enqueue', {
      method: 'POST',
      body: formData,
    });
  },

  enqueuePdfExtractionFromDrive(payload: {
    document_id: string;
    drive_access_token: string;
    batch_size?: number;
  }) {
    return request<{ job: any; total_pages: number }>('/api/ai-pyq/jobs/enqueue-from-drive', {
      method: 'POST',
      headers: {
        'X-Google-Access-Token': payload.drive_access_token,
      },
      body: JSON.stringify({
        document_id: payload.document_id,
        batch_size: payload.batch_size || 2,
      }),
    });
  },

  getIngestionJobs(params?: { document_id?: string; status?: string }) {
    return request<{ jobs: any[]; worker_busy: boolean }>(`/api/ai-pyq/jobs${toQuery(params)}`);
  },

  getIngestionJobDetail(jobId: string) {
    return request<{ job: any; pages: any[]; candidate_count: number }>(
      `/api/ai-pyq/jobs/${encodeURIComponent(jobId)}`
    );
  },

  retryIngestionJob(
    jobId: string,
    options?: { file?: File; drive_access_token?: string }
  ) {
    if (options?.file) {
      const formData = new FormData();
      formData.append('pdf', options.file);
      return request<{ job: any }>(`/api/ai-pyq/jobs/${encodeURIComponent(jobId)}/retry`, {
        method: 'POST',
        body: formData,
      });
    }
    return request<{ job: any }>(`/api/ai-pyq/jobs/${encodeURIComponent(jobId)}/retry`, {
      method: 'POST',
      headers: options?.drive_access_token
        ? { 'X-Google-Access-Token': options.drive_access_token }
        : undefined,
      body: JSON.stringify({}),
    });
  },

  deleteIngestionJob(jobId: string) {
    return request(`/api/ai-pyq/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    });
  },

  getStagingCandidates(params?: {
    document_id?: string;
    job_id?: string;
    page_number?: number;
    language?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }) {
    return request<{
      candidates: any[];
      total: number;
      summary: {
        total_candidates: number;
        documents_with_candidates: number;
        by_language: Record<string, number>;
      };
    }>(`/api/ai-pyq/staging${toQuery(params)}`);
  },

  deleteStagingCandidate(candidateId: string) {
    return request(`/api/ai-pyq/staging/${encodeURIComponent(candidateId)}`, {
      method: 'DELETE',
    });
  },

  // Visual PDF Intelligence & Bilingual PYQ Extraction Studio
  getVisualPdfMediaUrl(kind: 'page' | 'asset', id: string) {
    const token = getAuthToken() || '';
    return `/api/visual-pdf/media/${kind}/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`;
  },

  uploadVisualPdfs(payload: {
    files: File[];
    exam_name?: string;
    exam_year?: string;
    shift?: string;
    exam_pattern_id?: string;
    allow_duplicate?: boolean;
    extraction_mode?: 'standard' | 'hybrid_auto' | 'offline_ocr' | 'ai_batch' | 'manual_render';
    batch_pages_per_call?: number;
  }) {
    const fd = new FormData();
    for (const f of payload.files) {
      fd.append('pdfs', f);
    }
    if (payload.exam_name) fd.append('exam_name', payload.exam_name);
    if (payload.exam_year) fd.append('exam_year', payload.exam_year);
    if (payload.shift) fd.append('shift', payload.shift);
    if (payload.exam_pattern_id) fd.append('exam_pattern_id', payload.exam_pattern_id);
    if (payload.allow_duplicate) fd.append('allow_duplicate', 'true');
    if (payload.extraction_mode) fd.append('extraction_mode', payload.extraction_mode);
    if (payload.batch_pages_per_call) fd.append('batch_pages_per_call', String(payload.batch_pages_per_call));
    return request<{ uploaded: any[]; warnings: any[] }>('/api/visual-pdf/documents/upload', {
      method: 'POST',
      body: fd,
    });
  },

  getVisualPdfDocuments() {
    return request<{
      documents: any[];
      worker_busy: boolean;
      gemini_configured: boolean;
      gemini_keys_count?: number;
      gemini_quota_rate_limited?: boolean;
      offline_ocr_available?: boolean;
    }>('/api/visual-pdf/documents');
  },

  getVisualPdfDocumentDetail(docId: string) {
    return request<{
      document: any;
      pages: any[];
      jobs: any[];
      shared_assets: any[];
      worker_busy: boolean;
    }>(`/api/visual-pdf/documents/${encodeURIComponent(docId)}`);
  },

  updateVisualPdfDocumentMetadata(
    docId: string,
    payload: {
      exam_name?: string;
      exam_year?: string;
      shift?: string;
      exam_pattern_id?: string;
      sync_questions?: boolean;
    }
  ) {
    return request<{ success: boolean; document: any }>(
      `/api/visual-pdf/documents/${encodeURIComponent(docId)}/metadata`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
  },

  deleteVisualPdfDocument(docId: string) {
    return request(`/api/visual-pdf/documents/${encodeURIComponent(docId)}`, {
      method: 'DELETE',
    });
  },

  deleteFailedVisualPdfDocuments() {
    return request<{ success: boolean; deleted_count: number }>('/api/visual-pdf/documents/delete-failed', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  cancelVisualPdfJob(jobId: string) {
    return request<{ job: any }>(`/api/visual-pdf/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  retryVisualPdfJob(jobId: string) {
    return request<{ job: any }>(`/api/visual-pdf/jobs/${encodeURIComponent(jobId)}/retry`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  reprocessVisualPdfPage(
    pageId: string,
    options?: { high_dpi?: boolean; engine?: 'standard' | 'hybrid_auto' | 'offline_ocr' | 'ai_batch' }
  ) {
    return request<{ success: boolean; answer_keys_matched?: number; engineUsed?: string }>(
      `/api/visual-pdf/pages/${encodeURIComponent(pageId)}/reprocess`,
      {
        method: 'POST',
        body: JSON.stringify({
          high_dpi: Boolean(options?.high_dpi),
          engine: options?.engine,
        }),
      }
    );
  },

  reprocessVisualPdfDocumentMode(
    docId: string,
    payload: {
      extraction_mode: 'standard' | 'hybrid_auto' | 'offline_ocr' | 'ai_batch' | 'manual_render';
      batch_pages_per_call?: number;
      only_incomplete?: boolean;
    }
  ) {
    return request<{ success: boolean; job: any }>(
      `/api/visual-pdf/documents/${encodeURIComponent(docId)}/reprocess-mode`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  retryFailedVisualPdfPages(docId: string) {
    return request<{ success: boolean; job: any }>(
      `/api/visual-pdf/documents/${encodeURIComponent(docId)}/retry-failed-pages`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    );
  },

  extractVisualPdfPageRegion(
    pageId: string,
    bbox: [number, number, number, number],
    options?: {
      engine?: 'auto' | 'ai' | 'offline_ocr';
      replace_question_id?: string | null;
      insert_after_question_id?: string | null;
      question_number_override?: string | null;
    }
  ) {
    return request<{
      success: boolean;
      extractedCount: number;
      questionIds?: string[];
      answer_keys_matched?: number;
      engineUsed?: string;
    }>(`/api/visual-pdf/pages/${encodeURIComponent(pageId)}/extract-region`, {
      method: 'POST',
      body: JSON.stringify({ bbox, ...(options || {}) }),
    });
  },

  ocrPreviewVisualPdfPageRegion(
    pageId: string,
    bbox: [number, number, number, number],
    langs?: 'eng' | 'hin' | 'eng+hin'
  ) {
    return request<{
      success: boolean;
      raw_text: string;
      question_number_raw: string;
      question_en: string;
      question_hi: string;
      options: Record<'A' | 'B' | 'C' | 'D', string>;
      correct_option: string;
      subject_name: string;
      main_diagram_bbox: [number, number, number, number] | null;
      detected_count: number;
    }>(`/api/visual-pdf/pages/${encodeURIComponent(pageId)}/ocr-preview-region`, {
      method: 'POST',
      body: JSON.stringify({ bbox, langs }),
    });
  },

  ocrPreviewVisualPdfImage(file: File, langs?: 'eng' | 'hin' | 'eng+hin') {
    const fd = new FormData();
    fd.append('image', file);
    if (langs) fd.append('langs', langs);
    return request<{
      success: boolean;
      raw_text: string;
      question_number_raw: string;
      question_en: string;
      question_hi: string;
      options: Record<'A' | 'B' | 'C' | 'D', string>;
      correct_option: string;
      subject_name: string;
    }>('/api/visual-pdf/ocr-preview-image', {
      method: 'POST',
      body: fd,
    });
  },

  translateVisualPdfDraft(payload: {
    target_language: 'hi' | 'en';
    question_text: string;
    options: Array<{ key: string; text: string }>;
    explanation?: string;
  }) {
    return request<{
      success: boolean;
      question: string;
      options: Record<string, string>;
      explanation: string;
    }>('/api/visual-pdf/translate-draft', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  createManualVisualPdfQuestion(pageId: string, payload: Record<string, any>) {
    return request<{ question: any }>(
      `/api/visual-pdf/pages/${encodeURIComponent(pageId)}/manual-question`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  applyVisualPdfAnswerKeys(docId: string) {
    return request<{ success: boolean; matched_count: number; total_key_entries: number }>(
      `/api/visual-pdf/documents/${encodeURIComponent(docId)}/apply-answer-keys`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    );
  },

  translateAllVisualPdfQuestions(docId: string) {
    return request<{ success: boolean; translated_count: number; pending_before: number }>(
      `/api/visual-pdf/documents/${encodeURIComponent(docId)}/translate-all`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    );
  },

  getVisualPdfQuestions(
    docId: string,
    params?: {
      page_number?: number;
      verification_status?: string;
      has_diagram?: string;
      search?: string;
    }
  ) {
    return request<{ questions: any[] }>(
      `/api/visual-pdf/documents/${encodeURIComponent(docId)}/questions${toQuery(params)}`
    );
  },

  updateVisualPdfQuestion(questionId: string, payload: Record<string, any>) {
    return request<{ question: any }>(
      `/api/visual-pdf/questions/${encodeURIComponent(questionId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
  },

  deleteVisualPdfQuestion(questionId: string) {
    return request<{ success: boolean }>(
      `/api/visual-pdf/questions/${encodeURIComponent(questionId)}`,
      {
        method: 'DELETE',
      }
    );
  },

  reorderVisualPdfQuestions(
    docId: string,
    payload:
      | { action: 'auto_renumber'; prefix?: string; start_number?: number }
      | { action: 'move'; question_id: string; direction: 'up' | 'down' }
      | { updates: Array<{ id: string; question_number_raw?: string; sort_order?: number }> }
  ) {
    return request<{ success: boolean; updated_count?: number; questions: any[] }>(
      `/api/visual-pdf/documents/${encodeURIComponent(docId)}/reorder-questions`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  translateVisualPdfQuestion(questionId: string, target_language: 'hi' | 'en') {
    return request<{ question: any }>(
      `/api/visual-pdf/questions/${encodeURIComponent(questionId)}/translate`,
      {
        method: 'POST',
        body: JSON.stringify({ target_language }),
      }
    );
  },

  aiFixVisualPdfQuestion(questionId: string) {
    return request<{ question: any; repair_notes: string }>(
      `/api/visual-pdf/questions/${encodeURIComponent(questionId)}/ai-fix`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    );
  },

  recropVisualPdfAsset(
    questionId: string,
    payload: {
      pdf_page_id?: string;
      bbox: [number, number, number, number];
      role: string;
      replace_existing?: boolean;
      replace_association_id?: string;
      replace_role_all?: boolean;
      clean_marks?: boolean;
    }
  ) {
    return request<{ question: any; asset_id: string }>(
      `/api/visual-pdf/questions/${encodeURIComponent(questionId)}/recrop`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  uploadVisualPdfAsset(questionId: string, file: File, role: string) {
    const fd = new FormData();
    fd.append('image', file);
    fd.append('role', role);
    return request<{ question: any; asset_id: string }>(
      `/api/visual-pdf/questions/${encodeURIComponent(questionId)}/upload-asset`,
      {
        method: 'POST',
        body: fd,
      }
    );
  },

  reconstructVisualPdfSvg(questionId: string, visual_asset_id: string) {
    return request<{ question: any; asset_id: string }>(
      `/api/visual-pdf/questions/${encodeURIComponent(questionId)}/reconstruct-svg`,
      {
        method: 'POST',
        body: JSON.stringify({ visual_asset_id }),
      }
    );
  },

  updateVisualPdfAssociations(questionId: string, payload: Record<string, any>) {
    return request<{ question: any }>(
      `/api/visual-pdf/questions/${encodeURIComponent(questionId)}/associations`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
  },

  updateVisualPdfEvidence(questionId: string, payload: Record<string, any>) {
    return request<{ question: any }>(
      `/api/visual-pdf/questions/${encodeURIComponent(questionId)}/evidence`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
  },

  approveVisualPdfQuestion(questionId: string, payload?: Record<string, any>) {
    return request<{ question: any; bank_question: any }>(
      `/api/visual-pdf/questions/${encodeURIComponent(questionId)}/approve`,
      {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      }
    );
  },

  rejectVisualPdfQuestion(questionId: string, verification_notes?: string) {
    return request<{ question: any }>(
      `/api/visual-pdf/questions/${encodeURIComponent(questionId)}/reject`,
      {
        method: 'POST',
        body: JSON.stringify({ verification_notes }),
      }
    );
  },

  approveReadyVisualPdfQuestions(docId: string, payload?: Record<string, any>) {
    return request<{ approved_count: number; skipped_duplicates: string[] }>(
      `/api/visual-pdf/documents/${encodeURIComponent(docId)}/approve-ready`,
      {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      }
    );
  },

  publishVisualPdfExam(docId: string, payload: Record<string, any>) {
    return request<{
      success: boolean;
      exam: any;
      questions: any[];
      subjects: any[];
      topics: any[];
      auto_approved_count: number;
      total_published_questions: number;
      vault_folder: any;
      vault_file: any;
      vault_question_ids: string[];
    }>(`/api/visual-pdf/documents/${encodeURIComponent(docId)}/publish-exam`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // -------------------- LOCAL FULL BACKUP & RESTORE (100% FREE) --------------------
  getBackupStats() {
    return request<{
      subjects: number;
      topics: number;
      questions: number;
      exams: number;
      exam_questions: number;
      students?: number;
      exam_attempts?: number;
      results?: number;
      db_size_bytes: number;
    }>('/api/backup/stats');
  },

  async downloadBackupJson(): Promise<string> {
    const res = await authFetch('/api/backup/export-json', { method: 'GET' });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(formatServerErrorMessage(text, res.status));
    }
    const blob = await res.blob();
    const dateTag = new Date().toISOString().slice(0, 10);
    const filename = `pariksha-cbt-backup-${dateTag}.json`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return filename;
  },

  async downloadBackupCsv(): Promise<string> {
    const res = await authFetch('/api/backup/export-csv', { method: 'GET' });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(formatServerErrorMessage(text, res.status));
    }
    const blob = await res.blob();
    const dateTag = new Date().toISOString().slice(0, 10);
    const filename = `pariksha-cbt-questions-${dateTag}.csv`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return filename;
  },

  importBackupJson(backup: Record<string, any>, overwrite = false) {
    return request<{
      success: boolean;
      overwrite: boolean;
      restored: {
        subjects: number;
        topics: number;
        questions: number;
        exams: number;
        exam_questions: number;
        users?: number;
        exam_attempts?: number;
        answers?: number;
        results?: number;
      };
    }>('/api/backup/import-json', {
      method: 'POST',
      body: JSON.stringify({ backup, overwrite }),
    });
  },
};
