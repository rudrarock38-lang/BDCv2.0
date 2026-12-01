import { writeBatch, doc, setDoc, deleteDoc } from 'firebase/firestore';
import { firebaseAuth, firestoreDb } from './firebase';

const VALID_DOC_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export function isFirestoreSyncReady(): boolean {
  return Boolean(firebaseAuth.currentUser && firebaseAuth.currentUser.emailVerified);
}

/**
 * Ensures we never push raw base64/data URI image blobs into Firestore documents.
 * Only external/Google Drive URLs are allowed in question metadata.
 */
function sanitizeExternalImageUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  const trimmed = String(url).trim();
  if (!trimmed || trimmed.toLowerCase().startsWith('data:')) {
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
      option_a_image_url: optAImg,
      option_b_image_url: optBImg,
      option_c_image_url: optCImg,
      option_d_image_url: optDImg,
      solution_image_url: solImg,
      has_diagram: Boolean(imageUrl || optAImg || optBImg || optCImg || optDImg || solImg),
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
      exam_id: examId && VALID_DOC_ID_RE.test(examId) ? examId : q.exam_id ? String(q.exam_id) : undefined,
      created_at: q.created_at ? String(q.created_at) : new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }),
  };
}

export function buildFirestoreExamDoc(
  exam: Record<string, any>,
  questionIds?: string[]
): { id: string; data: Record<string, any> } | null {
  const id = String(exam?.id || '').trim();
  const name = String(exam?.name || '').trim().slice(0, 200);
  if (!VALID_DOC_ID_RE.test(id) || !name) return null;

  return {
    id,
    data: stripUndefined({
      id,
      name,
      exam_code: exam.exam_code ? String(exam.exam_code) : undefined,
      exam_category: exam.exam_category ? String(exam.exam_category) : undefined,
      exam_type: exam.exam_type ? String(exam.exam_type) : undefined,
      description: exam.description ? String(exam.description) : '',
      subject_id: exam.subject_id ? String(exam.subject_id) : undefined,
      total_questions: Number(exam.total_questions ?? questionIds?.length ?? 0),
      total_marks: Number(exam.total_marks ?? 0),
      passing_marks: exam.passing_marks !== undefined ? Number(exam.passing_marks) : undefined,
      duration_minutes: Number(exam.duration_minutes || 60),
      negative_marks: Number(exam.negative_marks ?? 0),
      language_mode: exam.language_mode || 'bilingual',
      difficulty_level: exam.difficulty_level || undefined,
      exam_mode: exam.exam_mode || undefined,
      status: exam.status || 'draft',
      instructions: exam.instructions ? String(exam.instructions) : undefined,
      results_published: exam.results_published !== undefined ? Number(exam.results_published) : undefined,
      question_ids: Array.isArray(questionIds) && questionIds.length > 0 ? questionIds : undefined,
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
