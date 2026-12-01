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
  show_result_immediately?: number | boolean;
  results_published?: number | boolean;
  admit_card_enabled?: number | boolean;
  allow_reattempt?: number | boolean;
  max_attempts?: number;
  require_gate_verification?: number | boolean;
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
