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
    const refreshed = await refreshBackendSessionFromFirebase();
    if (refreshed?.token) {
      const retryHeaders = new Headers(options.headers || {});
      retryHeaders.set('Authorization', `Bearer ${refreshed.token}`);
      res = await authFetch(url, { ...options, headers: retryHeaders });
    }
    if (res.status === 401 && typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('pariksha:session-expired', {
          detail: { message: 'Session expired or invalid token. Please log in again.' },
        })
      );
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
      throw new Error(formatServerErrorMessage(String(rawMsg), res.status));
    }
    const text = await res.text().catch(() => '');
    throw new Error(formatServerErrorMessage(text, res.status));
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
    return request('/api/auth/registration-config');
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

  submitExamAttempt(attemptId: string) {
    return request(`/api/attempts/${encodeURIComponent(attemptId)}/submit`, {
      method: 'POST',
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
    return request('/api/gmail/status');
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
      subjects: any[];
      topics: any[];
      questions: any[];
      exams: any[];
      results: any[];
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
    source_type?: string;
    source_document_url?: string;
    create_exam?: Record<string, any>;
  }) {
    return request('/api/pyq/save', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
