export type UserRole = 'admin' | 'student';

export interface User {
  id: string;
  name: string;
  email: string;
  mobile?: string;
  roll_number: string;
  role: UserRole;
  status: 'active' | 'inactive' | 'pending';
  dob?: string;
  gender?: string;
  category?: string;
  guardian_name?: string;
  address?: string;
  qualification?: string;
  target_exam?: string;
  admit_card_enabled?: number | boolean;
  email_verified?: number | boolean;
  emailVerified?: boolean;
  assigned_exam_id?: string | null;
  assigned_exam_name?: string | null;
  seat_number?: string | null;
  entry_token?: string | null;
  verification_status?: 'verified' | 'pending' | 'rejected';
  attempt_count?: number;
  created_at: string;
  updated_at?: string;
}

export interface Subject {
  id: string;
  name: string;
  code?: string;
  description?: string;
  question_count?: number;
  created_at?: string;
}

export interface Topic {
  id: string;
  subject_id: string;
  subject_name?: string;
  name: string;
  description?: string;
  question_count?: number;
  created_at?: string;
}

export interface Question {
  id: string;
  question_id_code?: string;
  subject_id: string;
  subject_name?: string;
  topic_id?: string | null;
  topic_name?: string | null;
  subtopic?: string | null;
  question_en: string;
  question_hi?: string;
  option_a_en: string;
  option_a_hi?: string;
  option_b_en: string;
  option_b_hi?: string;
  option_c_en: string;
  option_c_hi?: string;
  option_d_en: string;
  option_d_hi?: string;
  option_a_image_url?: string | null;
  option_b_image_url?: string | null;
  option_c_image_url?: string | null;
  option_d_image_url?: string | null;
  image_url?: string | null;
  supporting_images?: string[];
  solution_image_url?: string | null;
  image_drive_file_id?: string | null;
  option_a_drive_file_id?: string | null;
  option_b_drive_file_id?: string | null;
  option_c_drive_file_id?: string | null;
  option_d_drive_file_id?: string | null;
  solution_drive_file_id?: string | null;
  has_diagram?: boolean;
  correct_answer?: 'A' | 'B' | 'C' | 'D';
  difficulty: 'easy' | 'medium' | 'hard';
  marks: number;
  negative_marks: number;
  explanation?: string;
  explanation_en?: string;
  explanation_hi?: string;
  source_type?: 'official_pyq' | 'ai_generated' | 'ai_variant' | 'manual' | 'legacy_unknown';
  verification_status?: 'unverified' | 'quarantined' | 'ai_verified' | 'admin_verified' | 'rejected';
  source_exam?: string | null;
  source_year?: string | null;
  source_document_url?: string | null;
  source_page?: string | number | null;
  source_document_id?: string | null;
  original_filename?: string | null;
  source_document_drive_id?: string | null;
  source_page_number?: number | null;
  question_origin_category?: 'original_pyq' | 'modified_pyq' | 'ai_predicted' | 'manual' | string;
  exam_pattern_id?: string | null;
  translation_status?: string | null;
  parent_question_id?: string | null;
  language_mode?: 'bilingual' | 'en' | 'hi';
  exam_category?: string | null;
  pyq_exam?: string | null;
  pyq_year?: string | null;
  shift?: string | null;
  question_type?: string;
  order_index?: number;
  created_at?: string;
}

export interface Exam {
  id: string;
  name: string;
  exam_code?: string;
  exam_category?: string;
  exam_type?: string;
  sub_exam?: string | null;
  pyq_year?: string | null;
  exam_date?: string | null;
  shift?: string | null;
  tier?: string | null;
  description?: string;
  subject_id?: string | null;
  subject_name?: string | null;
  total_questions: number;
  question_count?: number;
  assigned_question_count?: number;
  total_marks: number;
  passing_marks?: number;
  duration_minutes: number;
  positive_marks?: number;
  negative_marks: number;
  language_mode?: 'bilingual' | 'en' | 'hi';
  difficulty_level?: string;
  exam_mode?: string;
  start_datetime?: string | null;
  end_datetime?: string | null;
  status: 'draft' | 'scheduled' | 'live' | 'completed';
  instructions?: string;
  is_active?: boolean | number;
  is_locked?: boolean | number;
  show_result_immediately?: number | boolean;
  results_published?: number | boolean;
  admit_card_enabled?: number | boolean;
  allow_reattempt?: number | boolean;
  max_attempts?: number;
  require_gate_verification?: number | boolean;
  calculator_enabled?: number | boolean;
  global_calculator_enabled?: boolean;
  student_attempt_status?: 'not_started' | 'in_progress' | 'completed' | string;
  student_attempt_id?: string | null;
  student_attempt_count?: number;
  can_reattempt?: boolean;
  is_assigned_to_student?: boolean;
  seat_number?: string | null;
  gate_verification_status?: 'verified' | 'pending' | 'rejected';
  questions?: Question[];
  created_at?: string;
}

export interface SavedAnswer {
  question_id: string;
  selected_option: 'A' | 'B' | 'C' | 'D' | string | null;
  is_marked_for_review: boolean;
  is_visited: boolean;
}

export interface ExamResult {
  id: string;
  attempt_id: string;
  exam_id: string;
  exam_name: string;
  student_id: string;
  student_name: string;
  roll_number: string;
  student_email?: string;
  student_mobile?: string;
  total_questions: number;
  total_marks?: number;
  attempted: number;
  correct: number;
  wrong: number;
  unanswered: number;
  marks_obtained: number;
  negative_marks_deducted: number;
  negative_marks?: number;
  final_score: number;
  percentage: number;
  accuracy: number;
  time_taken_seconds: number;
  rank: number;
  total_candidates?: number;
  is_published: number;
  results_published?: number;
  tab_switches?: number;
  created_at: string;
}

export interface QuestionBreakdownItem {
  id?: string;
  question_id: string;
  question_id_code?: string;
  sort_order?: number;
  question_en: string;
  question_hi?: string;
  option_a_en: string;
  option_a_hi?: string;
  option_b_en: string;
  option_b_hi?: string;
  option_c_en: string;
  option_c_hi?: string;
  option_d_en: string;
  option_d_hi?: string;
  image_url?: string | null;
  supporting_images?: string[];
  option_a_image_url?: string | null;
  option_b_image_url?: string | null;
  option_c_image_url?: string | null;
  option_d_image_url?: string | null;
  selected_option: string | null;
  student_answer?: string | null;
  correct_answer: 'A' | 'B' | 'C' | 'D';
  status: 'correct' | 'wrong' | 'unanswered';
  marks: number;
  negative_marks: number;
  marks_awarded: number;
  subject_id?: string;
  subject_name?: string;
  topic_name?: string;
  difficulty?: 'easy' | 'medium' | 'hard';
  explanation?: string;
}

export interface SubjectScore {
  subject_id: string;
  subject_name: string;
  subject_code?: string;
  total: number;
  total_questions: number;
  attempted: number;
  correct: number;
  wrong: number;
  unanswered: number;
  score: number;
  max_score: number;
  marks_obtained: number;
  negative_marks_deducted: number;
  final_score: number;
  max_marks: number;
  percentage: number;
  accuracy: number;
}

export interface DifficultyScore {
  difficulty: 'easy' | 'medium' | 'hard' | string;
  total: number;
  attempted: number;
  correct: number;
  wrong: number;
  unanswered?: number;
  accuracy: number;
}

export interface AttemptAnalytics {
  percentile?: number;
  rank?: number;
  total_participants?: number;
  topper_score?: number;
  average_score?: number;
  avg_time_per_question?: number;
  avg_time_per_question_seconds?: number;
  strongest_subject?: string;
  weakest_subject?: string;
  recommendations?: string[];
  tab_switches?: number;
  pass_status?: 'PASS' | 'FAIL' | string;
}

export interface StudentProfileStats {
  total_tests: number;
  avg_percentage: number;
  best_percentage: number;
  verification_status: 'verified' | 'pending' | 'rejected' | string;
}

export interface CandidateVerification {
  student_id: string;
  student_name: string;
  roll_number: string;
  email: string;
  mobile?: string;
  guardian_name?: string;
  category?: string;
  exam_id: string;
  exam_name?: string;
  registration_status?: string;
  verification_status: 'verified' | 'pending' | 'rejected';
  attempt_status?: string;
  seat_number?: string | null;
  entry_token?: string | null;
  desk_notes?: string | null;
  verified_at?: string | null;
  verified_by?: string | null;
  admit_card_enabled?: number | boolean;
}

export interface VerificationExamSummary {
  id: string;
  name: string;
  status: string;
  start_datetime?: string | null;
  duration_minutes: number;
  total_questions?: number;
  total_marks?: number;
  total_candidates?: number;
  verified_count?: number;
  pending_count?: number;
}

export interface VerificationStats {
  total: number;
  verified: number;
  pending: number;
  rejected: number;
}

export interface QuestionFolder {
  id: string;
  name: string;
  slug?: string;
  parent_id?: string | null;
  folder_type?: 'category' | 'exam' | string;
  description?: string;
  color?: string;
  sort_order?: number;
  default_duration?: number;
  default_pos_marks?: number;
  default_neg_marks?: number;
  default_total_q?: number;
  file_count?: number;
  sub_folder_count?: number;
  published_count?: number;
  question_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface QuestionFile {
  id: string;
  folder_id: string;
  folder_name?: string;
  parent_folder_id?: string | null;
  parent_folder_name?: string | null;
  name: string;
  original_filename?: string | null;
  source_type?: string;
  exam_name?: string | null;
  pyq_year?: string | null;
  exam_date?: string | null;
  shift?: string | null;
  tier?: string | null;
  description?: string | null;
  is_published_to_students: number | boolean;
  publish_status?: 'draft' | 'scheduled' | 'live' | string;
  start_datetime?: string | null;
  end_datetime?: string | null;
  published_exam_id?: string | null;
  published_exam_status?: string | null;
  duration_minutes: number;
  positive_marks: number;
  negative_marks: number;
  total_marks?: number | null;
  language_mode?: string;
  question_count?: number;
  question_ids?: string[];
  subject_summary?: { name: string; count: number }[];
  created_at?: string;
  updated_at?: string;
}

export interface ExamPatternSection {
  name: string;
  count: number;
}

export interface ExamPattern {
  id: string;
  code: string;
  name: string;
  category: string;
  default_duration_minutes: number;
  default_positive_marks: number;
  default_negative_marks: number;
  total_questions_default: number;
  language_support: 'bilingual' | 'en' | 'hi' | string;
  sections_json?: string | null;
  sections?: ExamPatternSection[];
  is_active: number | boolean;
  document_count?: number;
  question_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface PyqDocumentRecord {
  id: string;
  exam_pattern_id?: string | null;
  exam_pattern_name?: string | null;
  exam_pattern_code?: string | null;
  exam_name: string;
  exam_year?: string | null;
  shift?: string | null;
  original_filename: string;
  file_sha256: string;
  file_size_bytes: number;
  drive_folder_name: string;
  drive_file_id: string;
  drive_web_view_link: string;
  language_detected?: string;
  pdf_type?: string;
  page_count?: number;
  ingestion_status: string;
  question_folder_id?: string | null;
  uploaded_by?: string | null;
  notes?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface AdminPermissionRecord {
  admin_id: string;
  name: string;
  email: string;
  status: string;
  can_upload_pdfs: number | boolean;
  can_approve_translations: number | boolean;
  can_approve_diagrams: number | boolean;
  can_publish_tests: number | boolean;
  can_generate_ai_questions: number | boolean;
  can_manage_patterns: number | boolean;
  can_manage_rbac: number | boolean;
  updated_by?: string | null;
  updated_at?: string | null;
}

export interface AiAuditLog {
  id: string;
  actor_id?: string | null;
  actor_email?: string | null;
  action_type: string;
  entity_type: string;
  entity_id?: string | null;
  details_json?: string | null;
  details?: Record<string, any>;
  created_at: string;
}

export interface AiPyqHealthStatus {
  phase: number;
  status: 'ready' | 'degraded' | string;
  schemaVersion: number;
  storagePolicy: {
    firestoreTextOnly: boolean;
    googleDriveImagesFolder: string;
    googleDrivePdfArchiveFolder: string;
    sqliteMetadataOnlyForPdfs: boolean;
  };
  firebase: {
    configured: boolean;
    projectId: string;
    firestoreDatabaseId: string;
  };
  geminiConfigured: boolean;
  tables: Array<{ name: string; ready: boolean }>;
  questionColumnsReady: boolean;
  missingQuestionColumns: string[];
  counts: {
    exam_patterns: number;
    pyq_documents: number;
    pyq_ingestion_jobs?: number;
    pyq_extracted_candidates?: number;
    admin_permissions: number;
    ai_audit_logs: number;
    questions: number;
    question_folders: number;
    question_files: number;
  };
}

export interface PyqIngestionJob {
  id: string;
  document_id: string;
  status: 'queued' | 'processing' | 'completed' | 'partially_completed' | 'failed' | 'paused_needs_pdf' | string;
  total_pages: number;
  processed_pages: number;
  failed_pages: number;
  extracted_questions: number;
  retry_count: number;
  batch_size?: number;
  temp_file_path?: string | null;
  has_temp_pdf?: boolean;
  language_detected?: string | null;
  pdf_type?: string | null;
  last_error?: string | null;
  error_summary?: string | null;
  created_by?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  created_at: string;
  updated_at?: string | null;
  original_filename?: string;
  exam_name?: string;
  exam_year?: string | null;
  shift?: string | null;
  drive_file_id?: string;
  drive_web_view_link?: string;
  exam_pattern_name?: string | null;
}

export interface PyqJobPage {
  id: string;
  job_id: string;
  document_id: string;
  page_number: number;
  status: 'pending' | 'processing' | 'completed' | 'failed' | string;
  extracted_count: number;
  retry_count: number;
  detected_language?: string | null;
  processing_ms?: number;
  last_error?: string | null;
  created_at: string;
  updated_at?: string | null;
}

export interface PyqExtractedCandidate {
  id: string;
  job_id: string;
  document_id: string;
  exam_pattern_id?: string | null;
  original_filename: string;
  page_number: number;
  candidate_index_on_page: number;
  exam_name?: string | null;
  exam_year?: string | null;
  shift?: string | null;
  question_text_raw: string;
  question_en?: string | null;
  question_hi?: string | null;
  option_a?: string | null;
  option_b?: string | null;
  option_c?: string | null;
  option_d?: string | null;
  correct_answer?: string | null;
  explanation_raw?: string | null;
  subject_name?: string | null;
  topic_name?: string | null;
  detected_language?: string | null;
  has_diagram_hint?: number | boolean;
  diagram_description?: string | null;
  confidence_score?: number;
  extraction_status: string;
  drive_web_view_link?: string | null;
  created_at: string;
  updated_at?: string | null;
}

export interface VisualPdfDocument {
  id: string;
  filename: string;
  original_filename: string;
  file_sha256: string;
  file_size_bytes: number;
  exam_name?: string | null;
  exam_year?: string | null;
  shift?: string | null;
  exam_pattern_id?: string | null;
  total_pages: number;
  extraction_mode?: 'standard' | 'hybrid_auto' | 'offline_ocr' | 'ai_batch' | 'manual_render';
  batch_pages_per_call?: number;
  status: string;
  progress_percent: number;
  detected_questions_count: number;
  extracted_questions_count: number;
  needs_review_count: number;
  failed_pages_count: number;
  assets_count: number;
  approved_count?: number;
  published_exam_id?: string | null;
  latest_job_id?: string | null;
  latest_job_status?: string | null;
  current_stage?: string | null;
  current_page?: number | null;
  last_error?: string | null;
  uploaded_by?: string | null;
  created_at: string;
  updated_at?: string | null;
}

export interface VisualPdfPage {
  id: string;
  pdf_document_id: string;
  page_number: number;
  width: number;
  height: number;
  dpi: number;
  render_status: string;
  extraction_status: string;
  page_type?: string | null;
  detected_blocks_count: number;
  extracted_count?: number;
  review_count?: number;
  last_error?: string | null;
  processing_ms?: number;
  retry_count?: number;
}

export interface VisualExtractionJob {
  id: string;
  pdf_document_id: string;
  job_type: string;
  extraction_mode?: string;
  status: string;
  total_pages: number;
  rendered_pages: number;
  processed_pages: number;
  failed_pages: number;
  detected_questions: number;
  extracted_questions: number;
  assets_created: number;
  current_stage?: string | null;
  current_page?: number | null;
  last_error?: string | null;
  created_at: string;
  updated_at?: string | null;
}

export interface VisualOptionRecord {
  id: string;
  extracted_question_id: string;
  option_key: 'A' | 'B' | 'C' | 'D';
  option_index: number;
  text_en: string;
  text_hi: string;
  has_image: number | boolean;
  visual_asset_id?: string | null;
  asset_quality?: string | null;
  asset_width?: number | null;
  asset_height?: number | null;
  bbox?: number[] | null;
}

export interface VisualAssetAssociation {
  id: string;
  extracted_question_id: string;
  visual_asset_id: string;
  role: string;
  display_order: number;
  is_shared: number | boolean;
  caption?: string | null;
  asset_kind: string;
  source_origin: string;
  width: number;
  height: number;
  bbox?: number[] | null;
  visual_quality_status: 'HIGH' | 'MEDIUM' | 'LOW' | 'NEEDS_REVIEW' | string;
  is_cleaned: number | boolean;
  public_url?: string | null;
  asset_page_number?: number;
}

export interface AnswerEvidenceRecord {
  id: string;
  extracted_question_id: string;
  chosen_option?: string | null;
  green_tick_detected: number | boolean;
  green_tick_option?: string | null;
  red_cross_detected: number | boolean;
  red_cross_options?: string[];
  raw_status_label?: string | null;
  evidence_asset_id?: string | null;
  evidence_snippet?: string | null;
  confidence: number;
  verification_status: string;
}

export interface VisualExtractedQuestion {
  id: string;
  pdf_document_id: string;
  pdf_page_id: string;
  page_number: number;
  question_number_raw?: string | null;
  sort_order: number;
  source_block_bbox?: number[] | null;
  question_text_bbox?: number[] | null;
  question_en?: string | null;
  question_hi?: string | null;
  question_text_raw: string;
  detected_language: string;
  translation_status: string;
  correct_option?: 'A' | 'B' | 'C' | 'D' | '' | null;
  explanation_en?: string | null;
  explanation_hi?: string | null;
  subject_name?: string | null;
  topic_name?: string | null;
  difficulty: 'easy' | 'medium' | 'hard' | string;
  exam_name?: string | null;
  exam_year?: string | null;
  shift?: string | null;
  has_diagram: number | boolean;
  diagram_description?: string | null;
  is_response_sheet_cleaned: number | boolean;
  cleaning_notes?: string | null;
  confidence_score: number;
  verification_status: 'EXTRACTED' | 'NEEDS_REVIEW' | 'APPROVED' | 'REJECTED' | string;
  verification_notes?: string | null;
  approved_question_id?: string | null;
  content_hash?: string | null;
  options: VisualOptionRecord[];
  visual_associations: VisualAssetAssociation[];
  answer_evidence?: AnswerEvidenceRecord | null;
  duplicate_match?: { id: string; question_id_code?: string; question_en?: string } | null;
}


