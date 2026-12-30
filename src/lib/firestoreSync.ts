import {
  writeBatch,
  doc,
  setDoc,
  deleteDoc,
  collection,
  getDocs,
  getDoc,
  query,
  where,
} from 'firebase/firestore';
import { firebaseAuth, firestoreDb, waitForFirebaseUser } from './firebase';
import { api } from '../api/client';

const VALID_DOC_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
export type DataStorageMode = 'permanent' | 'local';
export const STORAGE_MODE_KEY = 'bdc_storage_mode';
export const STORAGE_MODE_EVENT = 'pariksha:storage-mode-changed';

export function getDataStorageMode(): DataStorageMode {
  if (typeof window === 'undefined') return 'permanent';
  try {
    const raw = window.localStorage.getItem(STORAGE_MODE_KEY);
    return raw === 'local' ? 'local' : 'permanent';
  } catch {
    return 'permanent';
  }
}

export function setDataStorageMode(mode: DataStorageMode): void {
  if (typeof window === 'undefined') return;
  try {
    const prev = window.localStorage.getItem(STORAGE_MODE_KEY);
    if (prev === mode) return;
    window.localStorage.setItem(STORAGE_MODE_KEY, mode);
    window.dispatchEvent(new CustomEvent(STORAGE_MODE_EVENT, { detail: { mode } }));
  } catch {
    // ignore storage quota / privacy errors
  }
}

export function isPermanentCloudMode(): boolean {
  return getDataStorageMode() === 'permanent';
}

export const STUDENT_AUTO_RESTORE_KEY = 'bdc_student_auto_restore';
export const STUDENT_AUTO_RESTORE_EVENT = 'pariksha:student-auto-restore-changed';

export function getStudentAutoRestore(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(STUDENT_AUTO_RESTORE_KEY);
    if (raw === null) return true;
    return raw !== 'false' && raw !== 'inactive';
  } catch {
    return true;
  }
}

export function setStudentAutoRestore(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  const serialized = enabled ? 'true' : 'false';
  try {
    const prev = window.localStorage.getItem(STUDENT_AUTO_RESTORE_KEY);
    if (prev === serialized) return;
    window.localStorage.setItem(STUDENT_AUTO_RESTORE_KEY, serialized);
    window.dispatchEvent(new CustomEvent(STUDENT_AUTO_RESTORE_EVENT, { detail: { enabled } }));
  } catch {
    // ignore storage errors
  }
}

export async function syncStudentAutoRestoreSettingToCloud(enabled: boolean): Promise<boolean> {
  if (!isFirestoreAuthReady()) return false;
  try {
    await setDoc(
      doc(firestoreDb, 'settings', 'public'),
      {
        student_auto_restore: enabled ? 'true' : 'false',
        updated_at: new Date().toISOString(),
      },
      { merge: true }
    );
    return true;
  } catch {
    return false;
  }
}

export async function isStudentAutoRestoreActiveInCloud(): Promise<boolean> {
  if (!isPermanentCloudMode()) return false;
  try {
    const snap = await getDoc(doc(firestoreDb, 'settings', 'public'));
    if (snap.exists()) {
      const val = snap.data()?.student_auto_restore;
      if (val !== undefined && val !== null) {
        const active = val !== 'false' && val !== false && val !== 'inactive';
        setStudentAutoRestore(active);
        return active;
      }
    }
  } catch {
    // fall back to local flag
  }
  return getStudentAutoRestore();
}

export function isFirestoreAuthReady(): boolean {
  return Boolean(firebaseAuth.currentUser && firebaseAuth.currentUser.emailVerified);
}

export function isFirestoreSyncReady(): boolean {
  return isPermanentCloudMode() && isFirestoreAuthReady();
}

/**
 * Ensures we never push raw base64/data URI image blobs into Firestore documents.
 * Only external/Google Drive URLs are allowed in question metadata.
 */
function sanitizeExternalImageUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  const trimmed = String(url).trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:') || lower.startsWith('/api/') || lower.startsWith('/uploads/')) {
    return undefined;
  }
  if (!lower.startsWith('https://') && !lower.startsWith('http://')) {
    return undefined;
  }
  return trimmed;
}

function stripUndefined<T extends Record<string, any>>(obj: T): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null) {
      out[k] = v;
    }
  }
  return out;
}

export function buildFirestoreQuestionDoc(q: Record<string, any>, examId?: string): { id: string; data: Record<string, any> } | null {
  const id = String(q.id || '').trim();
  if (!VALID_DOC_ID_RE.test(id)) return null;

  const ans = String(q.correct_answer || '').trim().toUpperCase();
  if (!['A', 'B', 'C', 'D'].includes(ans)) return null;

  const questionEn = String(q.question_en || q.question_hi || 'Question').trim();
  if (!questionEn) return null;

  const imageUrl = sanitizeExternalImageUrl(q.image_url);
  const optAImg = sanitizeExternalImageUrl(q.option_a_image_url);
  const optBImg = sanitizeExternalImageUrl(q.option_b_image_url);
  const optCImg = sanitizeExternalImageUrl(q.option_c_image_url);
  const optDImg = sanitizeExternalImageUrl(q.option_d_image_url);
  const solImg = sanitizeExternalImageUrl(q.solution_image_url);

  const sanitizedSupporting = (() => {
    try {
      const rawArr = Array.isArray(q.supporting_images)
        ? q.supporting_images
        : q.supporting_images_json
        ? JSON.parse(String(q.supporting_images_json))
        : [];
      if (!Array.isArray(rawArr)) return [] as string[];
      return rawArr
        .map((u: any) => sanitizeExternalImageUrl(u))
        .filter((u): u is string => Boolean(u));
    } catch {
      return [] as string[];
    }
  })();
  const supportingImagesJson = sanitizedSupporting.length > 0 ? JSON.stringify(sanitizedSupporting) : undefined;

  return {
    id,
    data: stripUndefined({
      id,
      question_id_code: q.question_id_code ? String(q.question_id_code) : undefined,
      subject_id: q.subject_id ? String(q.subject_id) : undefined,
      topic_id: q.topic_id ? String(q.topic_id) : undefined,
      subtopic: q.subtopic ? String(q.subtopic) : undefined,
      question_en: questionEn,
      question_hi: q.question_hi ? String(q.question_hi) : '',
      option_a_en: q.option_a_en ? String(q.option_a_en) : '',
      option_a_hi: q.option_a_hi ? String(q.option_a_hi) : '',
      option_b_en: q.option_b_en ? String(q.option_b_en) : '',
      option_b_hi: q.option_b_hi ? String(q.option_b_hi) : '',
      option_c_en: q.option_c_en ? String(q.option_c_en) : '',
      option_c_hi: q.option_c_hi ? String(q.option_c_hi) : '',
      option_d_en: q.option_d_en ? String(q.option_d_en) : '',
      option_d_hi: q.option_d_hi ? String(q.option_d_hi) : '',
      image_url: imageUrl,
      supporting_images_json: supportingImagesJson,
      option_a_image_url: optAImg,
      option_b_image_url: optBImg,
      option_c_image_url: optCImg,
      option_d_image_url: optDImg,
      solution_image_url: solImg,
      image_drive_file_id: q.image_drive_file_id ? String(q.image_drive_file_id) : undefined,
      option_a_drive_file_id: q.option_a_drive_file_id ? String(q.option_a_drive_file_id) : undefined,
      option_b_drive_file_id: q.option_b_drive_file_id ? String(q.option_b_drive_file_id) : undefined,
      option_c_drive_file_id: q.option_c_drive_file_id ? String(q.option_c_drive_file_id) : undefined,
      option_d_drive_file_id: q.option_d_drive_file_id ? String(q.option_d_drive_file_id) : undefined,
      solution_drive_file_id: q.solution_drive_file_id ? String(q.solution_drive_file_id) : undefined,
      has_diagram: Boolean(imageUrl || supportingImagesJson || optAImg || optBImg || optCImg || optDImg || solImg),
      correct_answer: ans,
      difficulty: q.difficulty || 'medium',
      marks: Number(q.marks ?? 1),
      negative_marks: Number(q.negative_marks ?? 0.25),
      explanation: q.explanation ? String(q.explanation) : '',
      explanation_en: q.explanation_en ? String(q.explanation_en) : q.explanation ? String(q.explanation) : '',
      explanation_hi: q.explanation_hi ? String(q.explanation_hi) : '',
      language_mode: q.language_mode || 'bilingual',
      source_type: q.source_type || 'manual',
      verification_status: q.verification_status || 'admin_verified',
      exam_category: q.exam_category ? String(q.exam_category) : undefined,
      pyq_year: q.pyq_year ? String(q.pyq_year) : undefined,
      source_document_id: q.source_document_id ? String(q.source_document_id) : undefined,
      original_filename: q.original_filename ? String(q.original_filename) : undefined,
      source_document_drive_id: q.source_document_drive_id ? String(q.source_document_drive_id) : undefined,
      source_page_number: q.source_page_number !== undefined && q.source_page_number !== null ? Number(q.source_page_number) : undefined,
      question_origin_category: q.question_origin_category ? String(q.question_origin_category) : undefined,
      exam_pattern_id: q.exam_pattern_id ? String(q.exam_pattern_id) : undefined,
      translation_status: q.translation_status ? String(q.translation_status) : undefined,
      parent_question_id: q.parent_question_id ? String(q.parent_question_id) : undefined,
      content_hash: q.content_hash ? String(q.content_hash) : undefined,
      exam_id: examId && VALID_DOC_ID_RE.test(examId) ? examId : q.exam_id ? String(q.exam_id) : undefined,
      created_at: q.created_at ? String(q.created_at) : new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }),
  };
}

export function buildFirestorePublicQuestionDoc(
  q: Record<string, any>,
  examId?: string
): { id: string; data: Record<string, any> } | null {
  const full = buildFirestoreQuestionDoc(q, examId);
  if (!full) return null;
  const {
    correct_answer: _ans,
    explanation: _exp,
    explanation_en: _expEn,
    explanation_hi: _expHi,
    solution_image_url: _solImg,
    solution_drive_file_id: _solDrive,
    ...safeData
  } = full.data;
  return {
    id: full.id,
    data: stripUndefined(safeData),
  };
}

export function buildFirestoreExamDoc(
  exam: Record<string, any>,
  questionIds?: string[]
): { id: string; data: Record<string, any> } | null {
  const id = String(exam?.id || '').trim();
  const name = String(exam?.name || '').trim().slice(0, 200);
  if (!VALID_DOC_ID_RE.test(id) || !name) return null;

  const rawQIds =
    Array.isArray(questionIds) && questionIds.length > 0
      ? questionIds
      : Array.isArray(exam?.question_ids) && exam.question_ids.length > 0
      ? exam.question_ids
      : undefined;
  const cleanQIds = rawQIds
    ? Array.from(
        new Set(rawQIds.map((x: any) => String(x || '').trim()).filter((x) => VALID_DOC_ID_RE.test(x)))
      ).slice(0, 1000)
    : undefined;

  return {
    id,
    data: stripUndefined({
      id,
      name,
      exam_code: exam.exam_code ? String(exam.exam_code) : undefined,
      exam_category: exam.exam_category ? String(exam.exam_category) : undefined,
      exam_type: exam.exam_type ? String(exam.exam_type) : undefined,
      sub_exam: exam.sub_exam ? String(exam.sub_exam) : undefined,
      pyq_year: exam.pyq_year ? String(exam.pyq_year) : undefined,
      exam_date: exam.exam_date ? String(exam.exam_date) : undefined,
      shift: exam.shift ? String(exam.shift) : undefined,
      tier: exam.tier ? String(exam.tier) : undefined,
      description: exam.description ? String(exam.description) : '',
      subject_id: exam.subject_id ? String(exam.subject_id) : undefined,
      total_questions: Number(exam.total_questions ?? cleanQIds?.length ?? 0),
      total_marks: Number(exam.total_marks ?? 0),
      passing_marks: exam.passing_marks !== undefined ? Number(exam.passing_marks) : undefined,
      duration_minutes: Number(exam.duration_minutes || 60),
      positive_marks: exam.positive_marks !== undefined ? Number(exam.positive_marks) : undefined,
      negative_marks: Number(exam.negative_marks ?? 0),
      language_mode: exam.language_mode || 'bilingual',
      difficulty_level: exam.difficulty_level || undefined,
      exam_mode: exam.exam_mode || undefined,
      start_datetime: exam.start_datetime ? String(exam.start_datetime) : undefined,
      end_datetime: exam.end_datetime ? String(exam.end_datetime) : undefined,
      status: exam.status || 'draft',
      instructions: exam.instructions ? String(exam.instructions) : undefined,
      is_active: exam.is_active !== undefined ? Number(exam.is_active) : 1,
      is_locked: exam.is_locked !== undefined ? Number(exam.is_locked) : 0,
      results_published: exam.results_published !== undefined ? Number(exam.results_published) : undefined,
      admit_card_enabled: exam.admit_card_enabled !== undefined ? Number(exam.admit_card_enabled) : 1,
      allow_reattempt: exam.allow_reattempt !== undefined ? Number(exam.allow_reattempt) : 1,
      max_attempts: exam.max_attempts !== undefined ? Number(exam.max_attempts) : 0,
      require_gate_verification: exam.require_gate_verification ? 1 : 0,
      calculator_enabled: exam.calculator_enabled !== undefined ? Number(exam.calculator_enabled) : 1,
      question_ids: cleanQIds && cleanQIds.length > 0 ? cleanQIds : undefined,
      created_at: exam.created_at ? String(exam.created_at) : new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }),
  };
}

export interface AutoSyncResult {
  synced: boolean;
  skippedAuth?: boolean;
  questionCount: number;
  examSynced: boolean;
  error?: string;
}

export async function syncQuestionsAndExamToFirestore(params: {
  exam?: Record<string, any> | null;
  questions?: Record<string, any>[];
  questionIds?: string[];
  subjects?: Record<string, any>[];
  topics?: Record<string, any>[];
}): Promise<AutoSyncResult> {
  if (!isFirestoreSyncReady()) {
    return {
      synced: false,
      skippedAuth: true,
      questionCount: 0,
      examSynced: false,
    };
  }

  const writes: Array<{ collection: string; id: string; data: Record<string, any> }> = [];
  const examId = params.exam?.id ? String(params.exam.id) : undefined;

  for (const s of params.subjects || []) {
    const sid = String(s?.id || '');
    if (!VALID_DOC_ID_RE.test(sid) || !s?.name) continue;
    writes.push({
      collection: 'subjects',
      id: sid,
      data: stripUndefined({
        id: sid,
        name: String(s.name).slice(0, 120),
        code: s.code ? String(s.code) : undefined,
        description: s.description ? String(s.description) : undefined,
        created_at: s.created_at ? String(s.created_at) : undefined,
      }),
    });
  }

  for (const t of params.topics || []) {
    const tid = String(t?.id || '');
    const sid = String(t?.subject_id || '');
    if (!VALID_DOC_ID_RE.test(tid) || !VALID_DOC_ID_RE.test(sid) || !t?.name) continue;
    writes.push({
      collection: 'topics',
      id: tid,
      data: stripUndefined({
        id: tid,
        subject_id: sid,
        name: String(t.name).slice(0, 150),
        description: t.description ? String(t.description) : undefined,
        created_at: t.created_at ? String(t.created_at) : undefined,
      }),
    });
  }

  let questionCount = 0;
  for (const q of params.questions || []) {
    const built = buildFirestoreQuestionDoc(q, examId);
    if (built) {
      writes.push({ collection: 'questions', id: built.id, data: built.data });
      const pubBuilt = buildFirestorePublicQuestionDoc(q, examId);
      if (pubBuilt) {
        writes.push({ collection: 'public_exam_questions', id: pubBuilt.id, data: pubBuilt.data });
      }
      questionCount++;
    }
  }

  let examSynced = false;
  if (params.exam) {
    const builtExam = buildFirestoreExamDoc(params.exam, params.questionIds);
    if (builtExam) {
      writes.push({ collection: 'exams', id: builtExam.id, data: builtExam.data });
      examSynced = true;
    }
  }

  if (writes.length === 0) {
    return { synced: true, questionCount: 0, examSynced: false };
  }

  try {
    const CHUNK_SIZE = 400;
    for (let i = 0; i < writes.length; i += CHUNK_SIZE) {
      const chunk = writes.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(firestoreDb);
      for (const item of chunk) {
        batch.set(doc(firestoreDb, item.collection, item.id), item.data, { merge: true });
      }
      await batch.commit();
    }
    return { synced: true, questionCount, examSynced };
  } catch (err: any) {
    console.warn('[Firestore Auto-Sync Error]:', err);
    return {
      synced: false,
      questionCount: 0,
      examSynced: false,
      error: err?.message || 'Failed to sync to Firebase Firestore',
    };
  }
}

export async function syncSingleQuestionToFirestore(q: Record<string, any>): Promise<AutoSyncResult> {
  return syncQuestionsAndExamToFirestore({ questions: [q] });
}

export async function syncExamToFirestore(
  exam: Record<string, any>,
  questionIds?: string[]
): Promise<AutoSyncResult> {
  return syncQuestionsAndExamToFirestore({ exam, questionIds });
}

export async function deleteQuestionFromFirestore(questionId: string): Promise<void> {
  if (!isFirestoreSyncReady() || !VALID_DOC_ID_RE.test(questionId)) return;
  try {
    await deleteDoc(doc(firestoreDb, 'questions', questionId));
  } catch (err) {
    console.warn('[Firestore Delete Question Note]:', err);
  }
}

export async function batchDeleteQuestionsFromFirestore(questionIds: string[]): Promise<void> {
  if (!isFirestoreSyncReady() || !questionIds.length) return;
  try {
    const validIds = questionIds.filter((id) => VALID_DOC_ID_RE.test(id));
    for (let i = 0; i < validIds.length; i += 400) {
      const chunk = validIds.slice(i, i + 400);
      const batch = writeBatch(firestoreDb);
      for (const id of chunk) {
        batch.delete(doc(firestoreDb, 'questions', id));
      }
      await batch.commit();
    }
  } catch (err) {
    console.warn('[Firestore Batch Delete Note]:', err);
  }
}

export async function deleteExamFromFirestore(examId: string): Promise<void> {
  if (!isFirestoreSyncReady() || !VALID_DOC_ID_RE.test(examId)) return;
  try {
    await deleteDoc(doc(firestoreDb, 'exams', examId));
  } catch (err) {
    console.warn('[Firestore Delete Exam Note]:', err);
  }
}

export async function syncSingleSubjectOrTopicToFirestore(
  type: 'subjects' | 'topics',
  item: Record<string, any>
): Promise<void> {
  if (!isFirestoreSyncReady()) return;
  const id = String(item?.id || '');
  if (!VALID_DOC_ID_RE.test(id) || !item?.name) return;
  try {
    if (type === 'subjects') {
      await setDoc(
        doc(firestoreDb, 'subjects', id),
        stripUndefined({
          id,
          name: String(item.name).slice(0, 120),
          code: item.code ? String(item.code) : undefined,
          description: item.description ? String(item.description) : undefined,
          created_at: item.created_at ? String(item.created_at) : undefined,
        }),
        { merge: true }
      );
    } else if (VALID_DOC_ID_RE.test(String(item.subject_id || ''))) {
      await setDoc(
        doc(firestoreDb, 'topics', id),
        stripUndefined({
          id,
          subject_id: String(item.subject_id),
          name: String(item.name).slice(0, 150),
          description: item.description ? String(item.description) : undefined,
          created_at: item.created_at ? String(item.created_at) : undefined,
        }),
        { merge: true }
      );
    }
  } catch (err) {
    console.warn(`[Firestore Sync ${type} Note]:`, err);
  }
}

export async function syncVaultFolderToFirestore(folder: Record<string, any> | null | undefined): Promise<void> {
  if (!isFirestoreSyncReady() || !folder?.id || !folder?.name) return;
  const id = String(folder.id).trim();
  const name = String(folder.name).trim().slice(0, 120);
  if (!VALID_DOC_ID_RE.test(id) || !name) return;
  const parentId =
    folder.parent_id && VALID_DOC_ID_RE.test(String(folder.parent_id).trim())
      ? String(folder.parent_id).trim()
      : undefined;
  try {
    await setDoc(
      doc(firestoreDb, 'question_folders', id),
      stripUndefined({
        id,
        name,
        slug: folder.slug ? String(folder.slug) : undefined,
        parent_id: parentId,
        folder_type: folder.folder_type === 'exam' ? 'exam' : 'category',
        description: folder.description ? String(folder.description) : undefined,
        color: folder.color ? String(folder.color) : 'indigo',
        sort_order: folder.sort_order !== undefined ? Number(folder.sort_order) : 0,
        default_duration: folder.default_duration !== undefined ? Number(folder.default_duration) : undefined,
        default_pos_marks: folder.default_pos_marks !== undefined ? Number(folder.default_pos_marks) : undefined,
        default_neg_marks: folder.default_neg_marks !== undefined ? Number(folder.default_neg_marks) : undefined,
        default_total_q: folder.default_total_q !== undefined ? Number(folder.default_total_q) : undefined,
        created_at: folder.created_at ? String(folder.created_at) : new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }),
      { merge: true }
    );
  } catch (err) {
    console.warn('[Firestore Sync Folder Note]:', err);
  }
}

export function buildFirestoreVaultFileData(
  file: Record<string, any>,
  questionIds?: string[]
): Record<string, any> | null {
  if (!file?.id || !file?.folder_id || !file?.name) return null;
  const id = String(file.id).trim();
  const folderId = String(file.folder_id).trim();
  if (!VALID_DOC_ID_RE.test(id) || !VALID_DOC_ID_RE.test(folderId)) return null;

  const normalizedPublishStatus =
    file.publish_status === 'scheduled' || file.publish_status === 'live' || file.publish_status === 'draft'
      ? file.publish_status
      : file.is_published_to_students
      ? 'live'
      : 'draft';

  const rawQIds =
    Array.isArray(questionIds) && questionIds.length > 0
      ? questionIds
      : Array.isArray(file.question_ids) && file.question_ids.length > 0
      ? file.question_ids
      : undefined;
  const cleanQIds = rawQIds
    ? Array.from(
        new Set(rawQIds.map((x: any) => String(x || '').trim()).filter((x) => VALID_DOC_ID_RE.test(x)))
      ).slice(0, 1000)
    : undefined;

  return stripUndefined({
    id,
    folder_id: folderId,
    name: String(file.name).slice(0, 200),
    original_filename: file.original_filename ? String(file.original_filename) : undefined,
    source_type: file.source_type ? String(file.source_type) : 'official_pyq',
    exam_name: file.exam_name ? String(file.exam_name) : undefined,
    pyq_year: file.pyq_year ? String(file.pyq_year) : undefined,
    exam_date: file.exam_date ? String(file.exam_date).slice(0, 40) : undefined,
    shift: file.shift ? String(file.shift) : undefined,
    tier: file.tier ? String(file.tier).slice(0, 60) : undefined,
    description: file.description ? String(file.description) : undefined,
    is_published_to_students: normalizedPublishStatus === 'live' || file.is_published_to_students ? 1 : 0,
    publish_status: normalizedPublishStatus,
    start_datetime: file.start_datetime ? String(file.start_datetime).slice(0, 64) : undefined,
    end_datetime: file.end_datetime ? String(file.end_datetime).slice(0, 64) : undefined,
    published_exam_id: file.published_exam_id ? String(file.published_exam_id) : undefined,
    duration_minutes: Number(file.duration_minutes || 60),
    positive_marks: Number(file.positive_marks ?? 2),
    negative_marks: Number(file.negative_marks ?? 0.5),
    total_marks:
      file.total_marks !== undefined && file.total_marks !== null && Number(file.total_marks) > 0
        ? Number(file.total_marks)
        : undefined,
    language_mode: file.language_mode ? String(file.language_mode) : 'bilingual',
    question_count: Number(file.question_count ?? cleanQIds?.length ?? 0),
    question_ids: cleanQIds && cleanQIds.length > 0 ? cleanQIds : undefined,
    created_at: file.created_at ? String(file.created_at) : new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
}

export async function syncVaultFileToFirestore(
  file: Record<string, any> | null | undefined,
  questionIds?: string[]
): Promise<FirestoreRecordSyncResult> {
  if (!isFirestoreSyncReady()) {
    return { synced: false, skippedAuth: true };
  }
  const built = file ? buildFirestoreVaultFileData(file, questionIds) : null;
  if (!built) {
    return { synced: false, error: 'Missing or invalid Vault file payload' };
  }
  try {
    await setDoc(doc(firestoreDb, 'question_files', built.id), built, { merge: true });
    return { synced: true, path: `question_files/${built.id}` };
  } catch (err: any) {
    console.warn('[Firestore Sync File Note]:', err);
    return { synced: false, error: err?.message || 'Failed to sync Vault file to Firestore' };
  }
}

export async function deleteVaultItemFromFirestore(
  collection: 'question_folders' | 'question_files',
  id: string
): Promise<void> {
  if (!isFirestoreSyncReady() || !VALID_DOC_ID_RE.test(id)) return;
  try {
    await deleteDoc(doc(firestoreDb, collection, id));
  } catch (err) {
    console.warn(`[Firestore Delete ${collection} Note]:`, err);
  }
}

export interface FirestoreRecordSyncResult {
  synced: boolean;
  skippedAuth?: boolean;
  error?: string;
  path?: string;
}

export async function syncExamPatternToFirestore(
  pattern: Record<string, any> | null | undefined
): Promise<FirestoreRecordSyncResult> {
  if (!isFirestoreSyncReady()) {
    return { synced: false, skippedAuth: true };
  }
  if (!pattern?.id || !pattern?.code || !pattern?.name || !pattern?.category) {
    return { synced: false, error: 'Missing required ExamPattern fields' };
  }
  const id = String(pattern.id);
  if (!VALID_DOC_ID_RE.test(id)) {
    return { synced: false, error: 'Invalid ExamPattern document ID' };
  }
  try {
    await setDoc(
      doc(firestoreDb, 'exam_patterns', id),
      stripUndefined({
        id,
        code: String(pattern.code).slice(0, 48),
        name: String(pattern.name).slice(0, 140),
        category: String(pattern.category).slice(0, 80),
        default_duration_minutes: Number(pattern.default_duration_minutes || 60),
        default_positive_marks: Number(pattern.default_positive_marks ?? 2),
        default_negative_marks: Number(pattern.default_negative_marks ?? 0.5),
        total_questions_default: Number(pattern.total_questions_default || 100),
        language_support: pattern.language_support ? String(pattern.language_support) : 'bilingual',
        sections_json: typeof pattern.sections_json === 'string'
          ? pattern.sections_json
          : pattern.sections
          ? JSON.stringify(pattern.sections)
          : undefined,
        is_active: pattern.is_active === false || pattern.is_active === 0 ? 0 : 1,
        created_at: pattern.created_at ? String(pattern.created_at) : new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }),
      { merge: true }
    );
    return { synced: true, path: `exam_patterns/${id}` };
  } catch (err: any) {
    console.warn('[Firestore Sync ExamPattern Note]:', err);
    return { synced: false, error: err?.message || 'Firestore sync failed', path: `exam_patterns/${id}` };
  }
}

export async function deleteExamPatternFromFirestore(patternId: string): Promise<void> {
  if (!isFirestoreSyncReady() || !VALID_DOC_ID_RE.test(patternId)) return;
  try {
    await deleteDoc(doc(firestoreDb, 'exam_patterns', patternId));
  } catch (err) {
    console.warn('[Firestore Delete ExamPattern Note]:', err);
  }
}

export async function syncPyqDocumentToFirestore(
  docRecord: Record<string, any> | null | undefined
): Promise<FirestoreRecordSyncResult> {
  if (!isFirestoreSyncReady()) {
    return { synced: false, skippedAuth: true };
  }
  if (
    !docRecord?.id ||
    !docRecord?.exam_name ||
    !docRecord?.original_filename ||
    !docRecord?.file_sha256 ||
    !docRecord?.drive_file_id ||
    !docRecord?.drive_web_view_link
  ) {
    return { synced: false, error: 'Missing required PyqDocument metadata fields' };
  }
  const id = String(docRecord.id);
  const webLink = sanitizeExternalImageUrl(docRecord.drive_web_view_link);
  if (!VALID_DOC_ID_RE.test(id) || !webLink) {
    return { synced: false, error: 'Invalid PyqDocument ID or non-external URL blocked' };
  }
  try {
    await setDoc(
      doc(firestoreDb, 'pyq_documents', id),
      stripUndefined({
        id,
        exam_pattern_id: docRecord.exam_pattern_id ? String(docRecord.exam_pattern_id) : undefined,
        exam_name: String(docRecord.exam_name).slice(0, 160),
        exam_year: docRecord.exam_year ? String(docRecord.exam_year) : undefined,
        shift: docRecord.shift ? String(docRecord.shift) : undefined,
        original_filename: String(docRecord.original_filename).slice(0, 260),
        file_sha256: String(docRecord.file_sha256).slice(0, 64),
        file_size_bytes: Number(docRecord.file_size_bytes || 0),
        drive_folder_name: docRecord.drive_folder_name ? String(docRecord.drive_folder_name) : 'Pariksha CBT Source PDFs',
        drive_file_id: String(docRecord.drive_file_id).slice(0, 220),
        drive_web_view_link: webLink,
        language_detected: docRecord.language_detected ? String(docRecord.language_detected) : 'pending',
        pdf_type: docRecord.pdf_type ? String(docRecord.pdf_type) : 'pending',
        page_count: Number(docRecord.page_count || 0),
        ingestion_status: docRecord.ingestion_status ? String(docRecord.ingestion_status) : 'archived_in_drive',
        question_folder_id: docRecord.question_folder_id ? String(docRecord.question_folder_id) : undefined,
        uploaded_by: docRecord.uploaded_by ? String(docRecord.uploaded_by) : undefined,
        notes: docRecord.notes ? String(docRecord.notes).slice(0, 500) : undefined,
        created_at: docRecord.created_at ? String(docRecord.created_at) : new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }),
      { merge: true }
    );
    return { synced: true, path: `pyq_documents/${id}` };
  } catch (err: any) {
    console.warn('[Firestore Sync PyqDocument Note]:', err);
    return { synced: false, error: err?.message || 'Firestore sync failed', path: `pyq_documents/${id}` };
  }
}

export async function deletePyqDocumentFromFirestore(docId: string): Promise<void> {
  if (!isFirestoreSyncReady() || !VALID_DOC_ID_RE.test(docId)) return;
  try {
    await deleteDoc(doc(firestoreDb, 'pyq_documents', docId));
  } catch (err) {
    console.warn('[Firestore Delete PyqDocument Note]:', err);
  }
}

export async function syncSettingsToFirestore(
  settings: Record<string, any>
): Promise<FirestoreRecordSyncResult> {
  if (!isFirestoreSyncReady()) {
    return { synced: false, skippedAuth: true };
  }
  const publicSettings: Record<string, string> = {};
  for (const [key, val] of Object.entries(settings || {})) {
    if (!key || key === 'synced_at' || key.startsWith('smtp_') || key.startsWith('firebase_')) continue;
    if (val === undefined || val === null) continue;
    publicSettings[key] = String(val);
  }
  try {
    await setDoc(
      doc(firestoreDb, 'settings', 'public'),
      {
        ...publicSettings,
        synced_at: new Date().toISOString(),
      },
      { merge: true }
    );
    return { synced: true, path: 'settings/public' };
  } catch (err: any) {
    console.warn('[Firestore Sync Settings Note]:', err);
    return { synced: false, error: err?.message || 'Failed to sync settings to Firestore' };
  }
}

export interface CloudHydrationResult {
  hydrated: boolean;
  skippedAuth?: boolean;
  reason?: string;
  cloudCounts?: Record<string, number>;
  restoredCounts?: Record<string, number>;
  error?: string;
}

let hydratedForUid: string | null = null;
let inFlightHydration: Promise<CloudHydrationResult> | null = null;

export function resetCloudHydrationFlag(): void {
  hydratedForUid = null;
}

export async function hydrateLocalDbFromFirestore(options?: {
  force?: boolean;
}): Promise<CloudHydrationResult> {
  const currentUid = firebaseAuth.currentUser?.uid || null;
  if (!options?.force && hydratedForUid && currentUid === hydratedForUid) {
    return { hydrated: true, reason: 'already_hydrated' };
  }
  if (inFlightHydration) {
    return inFlightHydration;
  }

  inFlightHydration = (async (): Promise<CloudHydrationResult> => {
    try {
      await waitForFirebaseUser(2500);
      if (!options?.force && !isPermanentCloudMode()) {
        return { hydrated: false, reason: 'local_only_mode' };
      }
      if (!isFirestoreAuthReady()) {
        return { hydrated: false, skippedAuth: true };
      }
      const activeUid = firebaseAuth.currentUser?.uid || null;

      const safeGetCollection = async (name: string): Promise<any[]> => {
        try {
          const snap = await getDocs(collection(firestoreDb, name));
          return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        } catch (err) {
          console.warn(`[Firestore Hydrate Read ${name}]:`, err);
          return [];
        }
      };

      const safeGetPublicSettings = async (): Promise<Record<string, any>> => {
        try {
          const snap = await getDoc(doc(firestoreDb, 'settings', 'public'));
          return snap.exists() ? snap.data() || {} : {};
        } catch (err) {
          console.warn('[Firestore Hydrate Read settings/public]:', err);
          return {};
        }
      };

      const [
        users,
        subjects,
        topics,
        questions,
        exams,
        exam_attempts,
        results,
        question_folders,
        question_files,
        exam_patterns,
        pyq_documents,
        settings,
      ] = await Promise.all([
        safeGetCollection('users'),
        safeGetCollection('subjects'),
        safeGetCollection('topics'),
        safeGetCollection('questions'),
        safeGetCollection('exams'),
        safeGetCollection('exam_attempts'),
        safeGetCollection('results'),
        safeGetCollection('question_folders'),
        safeGetCollection('question_files'),
        safeGetCollection('exam_patterns'),
        safeGetCollection('pyq_documents'),
        safeGetPublicSettings(),
      ]);

      const cloudCounts = {
        users: users.length,
        subjects: subjects.length,
        topics: topics.length,
        questions: questions.length,
        exams: exams.length,
        exam_attempts: exam_attempts.length,
        results: results.length,
        question_folders: question_folders.length,
        question_files: question_files.length,
        exam_patterns: exam_patterns.length,
        pyq_documents: pyq_documents.length,
        settings: Object.keys(settings).filter((k) => k !== 'synced_at').length,
      };

      const totalDocs = Object.values(cloudCounts).reduce((a, b) => a + b, 0);
      if (totalDocs === 0) {
        hydratedForUid = activeUid;
        return { hydrated: false, reason: 'cloud_empty', cloudCounts };
      }

      const res = await api.hydrateFromFirebase({
        users,
        subjects,
        topics,
        questions,
        exams,
        exam_attempts,
        results,
        question_folders,
        question_files,
        exam_patterns,
        pyq_documents,
        settings,
      });

      hydratedForUid = activeUid;
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('pariksha:cloud-hydrated', {
            detail: { cloudCounts, restoredCounts: res.restoredCounts },
          })
        );
      }

      return {
        hydrated: true,
        cloudCounts,
        restoredCounts: res.restoredCounts,
      };
    } catch (err: any) {
      console.warn('[Firestore Cloud Hydration Error]:', err);
      return {
        hydrated: false,
        error: err?.message || 'Failed to restore data from Firebase Cloud',
      };
    } finally {
      inFlightHydration = null;
    }
  })();

  return inFlightHydration;
}

export async function fetchPublishedExamsFromFirestoreForStudent(): Promise<{
  exams: any[];
  disabledByAdmin?: boolean;
  error?: string;
}> {
  try {
    if (!isPermanentCloudMode()) {
      return { exams: [], disabledByAdmin: true };
    }
    const autoRestoreOn = await isStudentAutoRestoreActiveInCloud();
    if (!autoRestoreOn) {
      return { exams: [], disabledByAdmin: true };
    }
    const q = query(
      collection(firestoreDb, 'exams'),
      where('status', 'in', ['live', 'scheduled'])
    );
    const snap = await getDocs(q);
    return {
      exams: snap.docs.map((d) => ({ id: d.id, ...d.data() })),
    };
  } catch (err: any) {
    return { exams: [], error: err?.message };
  }
}

let inFlightStudentRestore: Promise<{
  restored: boolean;
  examsCount: number;
  questionsCount: number;
  disabledByAdmin?: boolean;
  error?: string;
}> | null = null;

export async function hydratePublishedExamsForStudent(localExamIds: string[]): Promise<{
  restored: boolean;
  examsCount: number;
  questionsCount: number;
  disabledByAdmin?: boolean;
  error?: string;
}> {
  if (inFlightStudentRestore) return inFlightStudentRestore;

  inFlightStudentRestore = (async () => {
    try {
      if (!isPermanentCloudMode()) {
        return { restored: false, examsCount: 0, questionsCount: 0, disabledByAdmin: true };
      }
      const autoRestoreOn = await isStudentAutoRestoreActiveInCloud();
      if (!autoRestoreOn) {
        return { restored: false, examsCount: 0, questionsCount: 0, disabledByAdmin: true };
      }

      const localSet = new Set((localExamIds || []).filter(Boolean));
      const examsSnap = await getDocs(
        query(collection(firestoreDb, 'exams'), where('status', 'in', ['live', 'scheduled']))
      );
      const cloudExams = examsSnap.docs
        .map((d) => ({ id: d.id, ...d.data() })) as Record<string, any>[];
      const activeCloudExams = cloudExams.filter(
        (ce) => ce?.id && ce.is_active !== 0 && ce.is_active !== false
      );
      const missingExams = activeCloudExams.filter((ce) => !localSet.has(String(ce.id)));

      if (missingExams.length === 0) {
        return { restored: false, examsCount: 0, questionsCount: 0 };
      }

      const neededQuestionIds = new Set<string>();
      for (const e of missingExams) {
        if (Array.isArray(e.question_ids)) {
          for (const qid of e.question_ids) {
            const clean = String(qid || '').trim();
            if (clean && VALID_DOC_ID_RE.test(clean)) neededQuestionIds.add(clean);
          }
        }
      }

      const fetchedQuestions: Record<string, any>[] = [];
      const seenQ = new Set<string>();

      const idList = Array.from(neededQuestionIds);
      if (idList.length > 0) {
        const CHUNK = 30;
        for (let i = 0; i < idList.length; i += CHUNK) {
          const slice = idList.slice(i, i + CHUNK);
          const qSnap = await getDocs(
            query(collection(firestoreDb, 'public_exam_questions'), where('id', 'in', slice))
          );
          for (const d of qSnap.docs) {
            if (!seenQ.has(d.id)) {
              seenQ.add(d.id);
              fetchedQuestions.push({ id: d.id, ...d.data() });
            }
          }
        }
      }

      const res = await api.studentRestoreFromFirestore({
        exams: missingExams,
        questions: fetchedQuestions,
      });

      const restoredExams = Number(res?.restoredCounts?.exams || 0);
      const restoredQuestions = Number(res?.restoredCounts?.questions || 0);
      return {
        restored: restoredExams > 0 || restoredQuestions > 0,
        examsCount: restoredExams,
        questionsCount: restoredQuestions,
      };
    } catch (err: any) {
      console.warn('[Student Auto-Restore Error]:', err);
      return {
        restored: false,
        examsCount: 0,
        questionsCount: 0,
        error: err?.message || 'Student auto-restore failed',
      };
    } finally {
      inFlightStudentRestore = null;
    }
  })();

  return inFlightStudentRestore;
}

export async function fetchFirestoreUserRollNumber(uid: string): Promise<string | null> {
  if (!uid || !VALID_DOC_ID_RE.test(uid)) return null;
  try {
    const snap = await getDoc(doc(firestoreDb, 'users', uid));
    if (!snap.exists()) return null;
    const rn = String(snap.data()?.roll_number || '').trim();
    return rn || null;
  } catch {
    return null;
  }
}

export async function syncStudentAttemptToFirestore(attempt: {
  id: string;
  exam_id: string;
  student_id: string;
  status: string;
  start_time?: string;
  end_time?: string;
  tab_switches?: number;
}): Promise<boolean> {
  try {
    const fbUser = firebaseAuth.currentUser;
    if (!fbUser || fbUser.uid !== attempt.student_id) return false;
    const aid = String(attempt.id || '').trim();
    const eid = String(attempt.exam_id || '').trim();
    const sid = String(attempt.student_id || '').trim();
    if (!VALID_DOC_ID_RE.test(aid) || !VALID_DOC_ID_RE.test(eid) || !VALID_DOC_ID_RE.test(sid)) {
      return false;
    }

    const normStatus = ['in_progress', 'completed', 'submitted', 'terminated'].includes(attempt.status)
      ? attempt.status
      : 'in_progress';
    const ref = doc(firestoreDb, 'exam_attempts', aid);
    const now = new Date().toISOString();

    if (normStatus !== 'in_progress') {
      const existing = await getDoc(ref);
      if (!existing.exists()) {
        await setDoc(
          ref,
          stripUndefined({
            id: aid,
            exam_id: eid,
            student_id: sid,
            status: 'in_progress',
            start_time: attempt.start_time || now,
            tab_switches: Number(attempt.tab_switches || 0),
            synced_at: now,
          })
        );
      }
    }

    await setDoc(
      ref,
      stripUndefined({
        id: aid,
        exam_id: eid,
        student_id: sid,
        status: normStatus,
        start_time: attempt.start_time || now,
        end_time: attempt.end_time,
        tab_switches: Number(attempt.tab_switches || 0),
        synced_at: now,
      }),
      { merge: true }
    );
    return true;
  } catch (err) {
    console.warn('[Firestore Student Attempt Sync Note]:', err);
    return false;
  }
}

export async function hydrateStudentHistoryFromFirestore(studentId: string): Promise<{
  restored: boolean;
  exam_attempts: number;
  results: number;
}> {
  try {
    const fbUser = firebaseAuth.currentUser;
    if (!fbUser || fbUser.uid !== studentId) {
      return { restored: false, exam_attempts: 0, results: 0 };
    }

    const safeQueryByStudent = async (colName: string): Promise<any[]> => {
      try {
        const snap = await getDocs(query(collection(firestoreDb, colName), where('student_id', '==', studentId)));
        return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      } catch {
        return [];
      }
    };

    const [exam_attempts, results] = await Promise.all([
      safeQueryByStudent('exam_attempts'),
      safeQueryByStudent('results'),
    ]);

    if (exam_attempts.length === 0 && results.length === 0) {
      return { restored: false, exam_attempts: 0, results: 0 };
    }

    const res = await api.studentRestoreHistoryFromFirestore({ exam_attempts, results });
    const countAttempts = Number(res?.restored?.exam_attempts || 0);
    const countResults = Number(res?.restored?.results || 0);
    return {
      restored: countAttempts > 0 || countResults > 0,
      exam_attempts: countAttempts,
      results: countResults,
    };
  } catch (err) {
    console.warn('[Firestore Student History Restore Note]:', err);
    return { restored: false, exam_attempts: 0, results: 0 };
  }
}

export interface FullCloudSyncResult {
  synced: boolean;
  skippedAuth?: boolean;
  totalDocs: number;
  breakdown: Record<string, number>;
  error?: string;
}

export async function syncAllLocalDataToFirestore(options?: { force?: boolean }): Promise<FullCloudSyncResult> {
  if (!options?.force && !isPermanentCloudMode()) {
    return { synced: false, skippedAuth: false, totalDocs: 0, breakdown: {}, error: 'Local-only mode is active.' };
  }
  if (!isFirestoreAuthReady()) {
    return { synced: false, skippedAuth: true, totalDocs: 0, breakdown: {} };
  }

  try {
    const exported = await api.exportFirebaseData();
    const writes: Array<{ collection: string; id: string; data: Record<string, any> }> = [];

    for (const s of exported.subjects || []) {
      const sid = String(s.id || '').trim();
      if (!VALID_DOC_ID_RE.test(sid) || !s.name) continue;
      writes.push({
        collection: 'subjects',
        id: sid,
        data: stripUndefined({
          id: sid,
          name: String(s.name).slice(0, 120),
          code: s.code ? String(s.code) : undefined,
          description: s.description ? String(s.description) : undefined,
          created_at: s.created_at ? String(s.created_at) : undefined,
        }),
      });
    }

    for (const t of exported.topics || []) {
      const tid = String(t.id || '').trim();
      const sid = String(t.subject_id || '').trim();
      if (!VALID_DOC_ID_RE.test(tid) || !VALID_DOC_ID_RE.test(sid) || !t.name) continue;
      writes.push({
        collection: 'topics',
        id: tid,
        data: stripUndefined({
          id: tid,
          subject_id: sid,
          name: String(t.name).slice(0, 150),
          description: t.description ? String(t.description) : undefined,
          created_at: t.created_at ? String(t.created_at) : undefined,
        }),
      });
    }

    for (const q of exported.questions || []) {
      const built = buildFirestoreQuestionDoc(q);
      if (built) writes.push({ collection: 'questions', id: built.id, data: built.data });
      const pubBuilt = buildFirestorePublicQuestionDoc(q);
      if (pubBuilt) writes.push({ collection: 'public_exam_questions', id: pubBuilt.id, data: pubBuilt.data });
    }

    for (const e of exported.exams || []) {
      const builtExam = buildFirestoreExamDoc(e, Array.isArray(e.question_ids) ? e.question_ids : undefined);
      if (builtExam) writes.push({ collection: 'exams', id: builtExam.id, data: builtExam.data });
    }

    for (const r of exported.results || []) {
      const rid = String(r.id || '').trim();
      if (!VALID_DOC_ID_RE.test(rid) || !r.attempt_id || !r.exam_id || !r.student_id) continue;
      writes.push({
        collection: 'results',
        id: rid,
        data: stripUndefined({
          ...r,
          id: rid,
          attempt_id: String(r.attempt_id),
          exam_id: String(r.exam_id),
          student_id: String(r.student_id),
          final_score: Number(r.final_score ?? 0),
        }),
      });
    }

    for (const p of exported.exam_patterns || []) {
      const pid = String(p.id || '').trim();
      if (!VALID_DOC_ID_RE.test(pid) || !p.code || !p.name || !p.category) continue;
      writes.push({
        collection: 'exam_patterns',
        id: pid,
        data: stripUndefined({
          id: pid,
          code: String(p.code).slice(0, 48),
          name: String(p.name).slice(0, 140),
          category: String(p.category).slice(0, 80),
          default_duration_minutes: Number(p.default_duration_minutes || 60),
          default_positive_marks: Number(p.default_positive_marks ?? 2),
          default_negative_marks: Number(p.default_negative_marks ?? 0.5),
          total_questions_default: Number(p.total_questions_default || 100),
          language_support: p.language_support ? String(p.language_support) : 'bilingual',
          sections_json: p.sections_json ? String(p.sections_json) : undefined,
          is_active: p.is_active === false || p.is_active === 0 ? 0 : 1,
          created_at: p.created_at ? String(p.created_at) : undefined,
          updated_at: p.updated_at ? String(p.updated_at) : undefined,
        }),
      });
    }

    for (const d of exported.pyq_documents || []) {
      const did = String(d.id || '').trim();
      const webLink = sanitizeExternalImageUrl(d.drive_web_view_link);
      if (
        !VALID_DOC_ID_RE.test(did) ||
        !d.exam_name ||
        !d.original_filename ||
        !d.file_sha256 ||
        !d.drive_file_id ||
        !webLink
      ) {
        continue;
      }
      writes.push({
        collection: 'pyq_documents',
        id: did,
        data: stripUndefined({
          id: did,
          exam_pattern_id: d.exam_pattern_id ? String(d.exam_pattern_id) : undefined,
          exam_name: String(d.exam_name).slice(0, 160),
          exam_year: d.exam_year ? String(d.exam_year) : undefined,
          shift: d.shift ? String(d.shift) : undefined,
          original_filename: String(d.original_filename).slice(0, 260),
          file_sha256: String(d.file_sha256).slice(0, 64),
          file_size_bytes: Number(d.file_size_bytes || 0),
          drive_folder_name: d.drive_folder_name ? String(d.drive_folder_name) : 'Pariksha CBT Source PDFs',
          drive_file_id: String(d.drive_file_id).slice(0, 220),
          drive_web_view_link: webLink,
          language_detected: d.language_detected ? String(d.language_detected) : 'pending',
          pdf_type: d.pdf_type ? String(d.pdf_type) : 'pending',
          page_count: Number(d.page_count || 0),
          ingestion_status: d.ingestion_status ? String(d.ingestion_status) : 'archived_in_drive',
          question_folder_id: d.question_folder_id ? String(d.question_folder_id) : undefined,
          uploaded_by: d.uploaded_by ? String(d.uploaded_by) : undefined,
          created_at: d.created_at ? String(d.created_at) : undefined,
          updated_at: d.updated_at ? String(d.updated_at) : undefined,
        }),
      });
    }

    for (const fld of exported.question_folders || []) {
      const fldId = String(fld.id || '').trim();
      if (!VALID_DOC_ID_RE.test(fldId) || !fld.name) continue;
      writes.push({
        collection: 'question_folders',
        id: fldId,
        data: stripUndefined({
          id: fldId,
          name: String(fld.name).slice(0, 120),
          slug: fld.slug ? String(fld.slug) : undefined,
          parent_id: fld.parent_id && VALID_DOC_ID_RE.test(String(fld.parent_id)) ? String(fld.parent_id) : undefined,
          folder_type: fld.folder_type === 'exam' ? 'exam' : 'category',
          description: fld.description ? String(fld.description) : undefined,
          color: fld.color ? String(fld.color) : 'indigo',
          sort_order: fld.sort_order !== undefined ? Number(fld.sort_order) : 0,
          default_duration: fld.default_duration !== undefined ? Number(fld.default_duration) : undefined,
          default_pos_marks: fld.default_pos_marks !== undefined ? Number(fld.default_pos_marks) : undefined,
          default_neg_marks: fld.default_neg_marks !== undefined ? Number(fld.default_neg_marks) : undefined,
          default_total_q: fld.default_total_q !== undefined ? Number(fld.default_total_q) : undefined,
          created_at: fld.created_at ? String(fld.created_at) : undefined,
          updated_at: fld.updated_at ? String(fld.updated_at) : undefined,
        }),
      });
    }

    for (const fl of exported.question_files || []) {
      const builtFile = buildFirestoreVaultFileData(fl, Array.isArray(fl.question_ids) ? fl.question_ids : undefined);
      if (builtFile) writes.push({ collection: 'question_files', id: builtFile.id, data: builtFile });
    }

    let syncedUsersCount = 0;
    for (const u of exported.users || []) {
      const uid = String(u.id || '').trim();
      const uname = String(u.name || '').trim().slice(0, 120);
      if (!VALID_DOC_ID_RE.test(uid) || !uname) continue;
      writes.push({
        collection: 'users',
        id: uid,
        data: stripUndefined({
          id: uid,
          name: uname,
          email: u.email ? String(u.email) : undefined,
          roll_number: u.roll_number ? String(u.roll_number) : undefined,
          role: u.role === 'admin' ? 'admin' : 'student',
          mobile: u.mobile !== undefined ? String(u.mobile || '') : undefined,
          status: u.status ? String(u.status) : 'active',
          emailVerified: Boolean(u.emailVerified),
          created_at: u.created_at ? String(u.created_at) : undefined,
          updated_at: u.updated_at ? String(u.updated_at) : new Date().toISOString(),
        }),
      });
      syncedUsersCount++;
    }

    const publicSettings: Record<string, string> = {};
    for (const [key, val] of Object.entries(exported.settings || {})) {
      if (!key || key.startsWith('smtp_') || key.startsWith('firebase_')) continue;
      publicSettings[key] = String(val);
    }
    writes.push({
      collection: 'settings',
      id: 'public',
      data: {
        ...publicSettings,
        synced_at: new Date().toISOString(),
      },
    });

    const CHUNK_SIZE = 400;
    for (let i = 0; i < writes.length; i += CHUNK_SIZE) {
      const chunk = writes.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(firestoreDb);
      for (const item of chunk) {
        batch.set(doc(firestoreDb, item.collection, item.id), item.data, { merge: true });
      }
      await batch.commit();
    }

    let syncedAttemptsCount = 0;
    const nowIso = new Date().toISOString();
    for (const att of exported.exam_attempts || []) {
      const aid = String(att.id || '').trim();
      const eid = String(att.exam_id || '').trim();
      const sid = String(att.student_id || '').trim();
      if (!VALID_DOC_ID_RE.test(aid) || !VALID_DOC_ID_RE.test(eid) || !VALID_DOC_ID_RE.test(sid)) continue;
      const normStatus = ['in_progress', 'completed', 'submitted', 'terminated'].includes(String(att.status || ''))
        ? String(att.status)
        : 'in_progress';
      try {
        const ref = doc(firestoreDb, 'exam_attempts', aid);
        if (normStatus !== 'in_progress') {
          const existing = await getDoc(ref);
          if (!existing.exists()) {
            await setDoc(
              ref,
              stripUndefined({
                id: aid,
                exam_id: eid,
                student_id: sid,
                status: 'in_progress',
                start_time: att.start_time ? String(att.start_time) : nowIso,
                tab_switches: Number(att.tab_switches || 0),
                synced_at: nowIso,
              })
            );
          }
        }
        await setDoc(
          ref,
          stripUndefined({
            id: aid,
            exam_id: eid,
            student_id: sid,
            status: normStatus,
            start_time: att.start_time ? String(att.start_time) : nowIso,
            end_time: att.end_time ? String(att.end_time) : undefined,
            tab_switches: Number(att.tab_switches || 0),
            synced_at: nowIso,
          }),
          { merge: true }
        );
        syncedAttemptsCount++;
      } catch (attErr) {
        console.warn('[Firestore Attempt Sync Note]:', attErr);
      }
    }

    const breakdown = {
      users: syncedUsersCount,
      subjects: (exported.subjects || []).length,
      topics: (exported.topics || []).length,
      questions: (exported.questions || []).length,
      exams: (exported.exams || []).length,
      exam_attempts: syncedAttemptsCount,
      results: (exported.results || []).length,
      exam_patterns: (exported.exam_patterns || []).length,
      pyq_documents: (exported.pyq_documents || []).length,
      question_folders: (exported.question_folders || []).length,
      question_files: (exported.question_files || []).length,
      settings: Object.keys(publicSettings).length,
    };

    const totalDocsCount = writes.length + syncedAttemptsCount;

    await api.syncAllToFirebase({
      cloudSynced: true,
      totalSynced: totalDocsCount,
      breakdown,
    }).catch(() => {});

    return {
      synced: true,
      totalDocs: totalDocsCount,
      breakdown,
    };
  } catch (err: any) {
    console.warn('[Firestore Full Sync Error]:', err);
    return {
      synced: false,
      totalDocs: 0,
      breakdown: {},
      error: err?.message || 'Failed to push local data to Cloud Firestore',
    };
  }
}


