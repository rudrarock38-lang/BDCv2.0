# Pariksha CBT Security & Privacy Specification

## 1. Entities & Data Sensitivity
- **User (`/users/{userId}`)**: Contains PII (`name`, `email`, `roll_number`, `role`). Never publicly listable. Owner may read and update only non-privileged profile fields; admins (`email_verified == true` and allowlisted or `users/{uid}.role == 'admin'`) may read/write/delete.
- **Subject (`/subjects/{subjectId}`) & Topic (`/topics/{topicId}`)**: Publicly readable curriculum metadata (`read: if true`). Admin write only.
- **Question (`/questions/{questionId}`)**: Contains answer keys (`correct_answer`) and explanations. **Admin read & write only** — students never query `/questions` directly from Firestore; sanitized exam questions without answer keys are served exclusively through Express backend `/api/attempts/start`.
- **Exam (`/exams/{examId}`)**: Examination metadata (`name`, `duration_minutes`, `total_questions`, `total_marks`, `status`). Authenticated read (`isAuthenticated()`), Admin write only.
- **ExamAttempt (`/exam_attempts/{attemptId}`)**: Live CBT attempt belonging to `student_id`. Owner or Admin read; Owner create with `student_id == request.auth.uid && status == 'in_progress'`; Owner update restricted from changing `id`, `student_id`, `exam_id`; Admin delete only.
- **Result (`/results/{resultId}`)**: Evaluated scores & rank. Owner (`resource.data.student_id == request.auth.uid`) or Admin read only. **Admin/server write only** (`create`, `update`, `delete` restricted to `isAdmin()`) to prevent candidate score tampering.
- **Settings (`/settings/{settingId}`)**: Public non-sensitive portal settings (`site_title`, `allow_student_registration`, `student_reg_otp_enabled`, etc.). No secrets or SMTP credentials stored in Firestore. Admin write only.
- **Test Connectivity (`/test/connection`)**: Non-sensitive connectivity probe document (`allow get: if true; allow list, write: if false`).
- **ExamPattern (`/exam_patterns/{patternId}`)**: Independent competitive exam blueprint metadata. Authenticated read, Admin write only.
- **PyqDocument (`/pyq_documents/{documentId}`)**: Archived source PYQ PDF metadata & Google Drive links (`"Pariksha CBT Source PDFs"`). Admin read & write only. Never stores PDF binaries or Base64 data URIs.

## 2. Authorization & Role Checks
- `isAuthenticated()`: `request.auth != null`
- `isVerifiedEmail()`: `isAuthenticated() && request.auth.token.email_verified == true`
- `isAdmin()`: `isVerifiedEmail() && (request.auth.token.email in ['srkmalhotra92@gmail.com', 'rudrarock38@gmail.com'] || (exists(/databases/$(database)/documents/users/$(request.auth.uid)) && get(/databases/$(database)/documents/users/$(request.auth.uid)).data.role == 'admin'))`
- Default deny-all rule `match /{document=**} { allow read, write: if false; }`.

## 3. Express Backend Security
- Session authentication uses HMAC-SHA256 signed Bearer tokens (`SESSION_SECRET`).
- All `/api/admin/*`, `/api/questions/*` (mutations), `/api/exams` (mutations), `/api/subjects` (mutations), `/api/topics` (mutations), `/api/verification/*`, `/api/settings` (mutations), `/api/gmail/*`, and `/api/firebase/*` routes enforce `requireAuth` + `requireAdmin`.
- Candidate attempt, profile, and result endpoints enforce `requireAuth` + ownership verification (`req.user.id === studentId || req.user.role === 'admin'`).
- Gemini API calls execute exclusively on the server using `process.env.GEMINI_API_KEY`.
