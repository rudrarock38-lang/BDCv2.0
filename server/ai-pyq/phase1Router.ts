import express, { Request, Response, NextFunction } from 'express';
import {
  DRIVE_EXAM_IMAGE_FOLDER,
  DRIVE_SOURCE_PDF_FOLDER,
  PHASE_1_QUESTION_COLUMNS,
  PHASE_1_SCHEMA_VERSION,
  PHASE_2_SCHEMA_VERSION,
  PHASE_2_TABLES,
} from './schema.js';
import { safeUnlinkTempPdf } from './queueWorker.js';

interface AuthedRequest extends Request {
  auth?: {
    id: string;
    email: string;
    role: 'admin' | 'student';
    name: string;
    exp?: number;
  };
}

export interface Phase1RouterDeps {
  dbAll: <T = any>(sql: string, params?: any[]) => T[];
  dbGet: <T = any>(sql: string, params?: any[]) => T | undefined;
  dbRun: (sql: string, params?: any[]) => void;
  getSetting: (key: string, defaultValue?: string) => string;
  persistDbImmediate: () => void;
  makeId: (prefix?: string) => string;
  requireAdmin: (req: any, res: Response, next: NextFunction) => void;
  firebaseCfg: Record<string, string>;
  geminiConfigured: () => boolean;
}

const VALID_SHA256_RE = /^[a-f0-9]{64}$/i;
const SAFE_HTTP_URL_RE = /^https?:\/\/.{4,990}$/i;
const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function containsBinaryOrDataUri(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:') || lower.includes(';base64,') || lower.includes('data:application/pdf')) {
    return true;
  }
  if (trimmed.startsWith('%PDF-') || trimmed.startsWith('JVBERi0')) {
    return true;
  }
  return false;
}

function scanPayloadForBinaryViolation(obj: Record<string, any>): string | null {
  for (const [key, val] of Object.entries(obj)) {
    if (key.toLowerCase().includes('base64') || key.toLowerCase() === 'pdf_binary') {
      return `Field "${key}" is prohibited. Upload the original PDF to Google Drive ("${DRIVE_SOURCE_PDF_FOLDER}") and send only Drive metadata.`;
    }
    if (containsBinaryOrDataUri(val)) {
      return `Field "${key}" contains binary/data URI content. Storage policy strictly forbids storing PDF or image binaries in SQLite or Firestore.`;
    }
  }
  return null;
}

function logAudit(
  deps: Phase1RouterDeps,
  req: AuthedRequest,
  actionType: string,
  entityType: string,
  entityId: string | null,
  details: Record<string, any>
) {
  deps.dbRun(
    `INSERT INTO ai_audit_logs (id, actor_id, actor_email, action_type, entity_type, entity_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      deps.makeId('aud'),
      req.auth?.id || 'admin',
      req.auth?.email || 'unknown',
      actionType,
      entityType,
      entityId,
      JSON.stringify(details),
      new Date().toISOString(),
    ]
  );
}

function parseSectionsJson(raw: unknown): Array<{ name: string; count: number }> {
  if (Array.isArray(raw)) {
    return raw
      .map((s) => ({
        name: String(s?.name || '').trim().slice(0, 120),
        count: Math.max(0, Number(s?.count || 0)),
      }))
      .filter((s) => s.name.length > 0);
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parseSectionsJson(parsed);
      }
    } catch {
      return [];
    }
  }
  return [];
}

function getAdminPerm(deps: Phase1RouterDeps, adminId?: string) {
  if (!adminId) return null;
  return deps.dbGet<any>('SELECT * FROM admin_permissions WHERE admin_id = ?', [adminId]) || null;
}

export function createPhase1Router(deps: Phase1RouterDeps) {
  const router = express.Router();

  // -------------------- HEALTH & ARCHITECTURE STATUS --------------------
  router.get('/health', deps.requireAdmin, (_req, res) => {
    const existingTables = new Set(
      deps
        .dbAll<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table'")
        .map((r) => r.name)
    );
    const questionCols = new Set(
      deps.dbAll<{ name: string }>('PRAGMA table_info(questions)').map((c) => c.name)
    );

    const tablesStatus = PHASE_2_TABLES.map((name) => ({
      name,
      ready: existingTables.has(name),
    }));
    const missingColumns = PHASE_1_QUESTION_COLUMNS
      .map(([col]) => col)
      .filter((col) => !questionCols.has(col));

    const counts = {
      exam_patterns: deps.dbGet<{ c: number }>('SELECT COUNT(*) as c FROM exam_patterns')?.c || 0,
      pyq_documents: deps.dbGet<{ c: number }>('SELECT COUNT(*) as c FROM pyq_documents')?.c || 0,
      pyq_ingestion_jobs: deps.dbGet<{ c: number }>('SELECT COUNT(*) as c FROM pyq_ingestion_jobs')?.c || 0,
      pyq_extracted_candidates: deps.dbGet<{ c: number }>('SELECT COUNT(*) as c FROM pyq_extracted_candidates')?.c || 0,
      admin_permissions: deps.dbGet<{ c: number }>('SELECT COUNT(*) as c FROM admin_permissions')?.c || 0,
      ai_audit_logs: deps.dbGet<{ c: number }>('SELECT COUNT(*) as c FROM ai_audit_logs')?.c || 0,
      questions: deps.dbGet<{ c: number }>('SELECT COUNT(*) as c FROM questions')?.c || 0,
      question_folders: deps.dbGet<{ c: number }>('SELECT COUNT(*) as c FROM question_folders')?.c || 0,
      question_files: deps.dbGet<{ c: number }>('SELECT COUNT(*) as c FROM question_files')?.c || 0,
    };

    res.json({
      phase: 2,
      status: tablesStatus.every((t) => t.ready) && missingColumns.length === 0 ? 'ready' : 'degraded',
      schemaVersion: Number(deps.getSetting('ai_pyq_schema_version', String(PHASE_2_SCHEMA_VERSION))) || PHASE_1_SCHEMA_VERSION,
      storagePolicy: {
        firestoreTextOnly: true,
        googleDriveImagesFolder: DRIVE_EXAM_IMAGE_FOLDER,
        googleDrivePdfArchiveFolder: DRIVE_SOURCE_PDF_FOLDER,
        sqliteMetadataOnlyForPdfs: true,
      },
      firebase: {
        configured: Boolean(deps.firebaseCfg.projectId),
        projectId: deps.firebaseCfg.projectId || '',
        firestoreDatabaseId: deps.firebaseCfg.firestoreDatabaseId || '(default)',
      },
      geminiConfigured: deps.geminiConfigured(),
      tables: tablesStatus,
      questionColumnsReady: missingColumns.length === 0,
      missingQuestionColumns: missingColumns,
      counts,
    });
  });

  // -------------------- EXAM PATTERNS CRUD --------------------
  router.get('/patterns', deps.requireAdmin, (_req, res) => {
    const rows = deps.dbAll<any>(
      `SELECT p.*,
        (SELECT COUNT(*) FROM pyq_documents d WHERE d.exam_pattern_id = p.id) AS document_count,
        (SELECT COUNT(*) FROM questions q WHERE q.exam_pattern_id = p.id) AS question_count
       FROM exam_patterns p
       ORDER BY p.is_active DESC, p.category ASC, p.name ASC`
    );
    const patterns = rows.map((r) => ({
      ...r,
      sections: parseSectionsJson(r.sections_json),
    }));
    res.json({ patterns });
  });

  router.post('/patterns', deps.requireAdmin, (req: AuthedRequest, res) => {
    const perm = getAdminPerm(deps, req.auth?.id);
    if (perm && perm.can_manage_patterns === 0) {
      res.status(403).json({ error: 'Your admin account does not have Exam Pattern management permission.' });
      return;
    }

    const b = req.body || {};
    const code = String(b.code || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_]+/g, '_')
      .slice(0, 40);
    const name = String(b.name || '').trim().slice(0, 120);
    const category = String(b.category || 'Other').trim().slice(0, 80);

    if (!code || !name) {
      res.status(400).json({ error: 'Pattern code and name are required.' });
      return;
    }

    const dup = deps.dbGet<{ id: string }>('SELECT id FROM exam_patterns WHERE code = ?', [code]);
    if (dup) {
      res.status(409).json({ error: `Exam pattern code "${code}" already exists.` });
      return;
    }

    const id = `pat_${code.toLowerCase()}_${deps.makeId('p').slice(-6)}`;
    const now = new Date().toISOString();
    const sections = parseSectionsJson(b.sections || b.sections_json);
    const duration = Math.max(5, Math.min(360, Number(b.default_duration_minutes || 60)));
    const posMarks = Math.max(0.25, Number(b.default_positive_marks || 2));
    const negMarks = Math.max(0, Number(b.default_negative_marks ?? 0.5));
    const totalQ = Math.max(1, Math.min(500, Number(b.total_questions_default || 100)));
    const languageSupport = ['bilingual', 'en', 'hi'].includes(String(b.language_support))
      ? String(b.language_support)
      : 'bilingual';

    deps.dbRun(
      `INSERT INTO exam_patterns (
        id, code, name, category, default_duration_minutes,
        default_positive_marks, default_negative_marks, total_questions_default,
        language_support, sections_json, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        code,
        name,
        category,
        duration,
        posMarks,
        negMarks,
        totalQ,
        languageSupport,
        JSON.stringify(sections),
        b.is_active === false || b.is_active === 0 ? 0 : 1,
        now,
        now,
      ]
    );
    logAudit(deps, req, 'exam_pattern_created', 'exam_pattern', id, { code, name, category });
    deps.persistDbImmediate();

    const created = deps.dbGet<any>('SELECT * FROM exam_patterns WHERE id = ?', [id]);
    res.status(201).json({
      ...created,
      sections,
      document_count: 0,
      question_count: 0,
    });
  });

  router.put('/patterns/:id', deps.requireAdmin, (req: AuthedRequest, res) => {
    const perm = getAdminPerm(deps, req.auth?.id);
    if (perm && perm.can_manage_patterns === 0) {
      res.status(403).json({ error: 'Your admin account does not have Exam Pattern management permission.' });
      return;
    }

    const id = String(req.params.id || '').trim();
    if (!VALID_ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid pattern ID' });
      return;
    }
    const existing = deps.dbGet<any>('SELECT * FROM exam_patterns WHERE id = ?', [id]);
    if (!existing) {
      res.status(404).json({ error: 'Exam pattern not found' });
      return;
    }

    const b = req.body || {};
    const name = b.name !== undefined ? String(b.name).trim().slice(0, 120) : existing.name;
    const category = b.category !== undefined ? String(b.category).trim().slice(0, 80) : existing.category;
    if (!name) {
      res.status(400).json({ error: 'Pattern name cannot be empty.' });
      return;
    }

    const sections =
      b.sections !== undefined || b.sections_json !== undefined
        ? parseSectionsJson(b.sections ?? b.sections_json)
        : parseSectionsJson(existing.sections_json);

    const now = new Date().toISOString();
    deps.dbRun(
      `UPDATE exam_patterns SET
        name = ?, category = ?,
        default_duration_minutes = ?, default_positive_marks = ?, default_negative_marks = ?,
        total_questions_default = ?, language_support = ?, sections_json = ?,
        is_active = ?, updated_at = ?
       WHERE id = ?`,
      [
        name,
        category,
        Math.max(5, Math.min(360, Number(b.default_duration_minutes ?? existing.default_duration_minutes))),
        Math.max(0.25, Number(b.default_positive_marks ?? existing.default_positive_marks)),
        Math.max(0, Number(b.default_negative_marks ?? existing.default_negative_marks)),
        Math.max(1, Math.min(500, Number(b.total_questions_default ?? existing.total_questions_default))),
        ['bilingual', 'en', 'hi'].includes(String(b.language_support))
          ? String(b.language_support)
          : existing.language_support,
        JSON.stringify(sections),
        b.is_active !== undefined ? (b.is_active === false || b.is_active === 0 ? 0 : 1) : existing.is_active,
        now,
        id,
      ]
    );

    logAudit(deps, req, 'exam_pattern_updated', 'exam_pattern', id, { name, category });
    deps.persistDbImmediate();

    const updated = deps.dbGet<any>(
      `SELECT p.*,
        (SELECT COUNT(*) FROM pyq_documents d WHERE d.exam_pattern_id = p.id) AS document_count,
        (SELECT COUNT(*) FROM questions q WHERE q.exam_pattern_id = p.id) AS question_count
       FROM exam_patterns p WHERE p.id = ?`,
      [id]
    );
    res.json({ ...updated, sections: parseSectionsJson(updated.sections_json) });
  });

  router.delete('/patterns/:id', deps.requireAdmin, (req: AuthedRequest, res) => {
    const perm = getAdminPerm(deps, req.auth?.id);
    if (perm && perm.can_manage_patterns === 0) {
      res.status(403).json({ error: 'Your admin account does not have Exam Pattern management permission.' });
      return;
    }

    const id = String(req.params.id || '').trim();
    const existing = deps.dbGet<any>('SELECT * FROM exam_patterns WHERE id = ?', [id]);
    if (!existing) {
      res.status(404).json({ error: 'Exam pattern not found' });
      return;
    }

    const linkedDocs = deps.dbGet<{ c: number }>(
      'SELECT COUNT(*) as c FROM pyq_documents WHERE exam_pattern_id = ?',
      [id]
    )?.c || 0;
    if (linkedDocs > 0) {
      res.status(409).json({
        error: `Cannot delete "${existing.name}" because ${linkedDocs} archived PDF document(s) are linked to it. Deactivate it instead.`,
      });
      return;
    }

    deps.dbRun('DELETE FROM exam_patterns WHERE id = ?', [id]);
    logAudit(deps, req, 'exam_pattern_deleted', 'exam_pattern', id, { code: existing.code, name: existing.name });
    deps.persistDbImmediate();
    res.json({ success: true });
  });

  // -------------------- SOURCE PDF ARCHIVE REGISTRY (DRIVE METADATA ONLY) --------------------
  router.get('/documents', deps.requireAdmin, (req, res) => {
    const patternId = String(req.query.exam_pattern_id || '').trim();
    const status = String(req.query.status || '').trim();
    const search = String(req.query.search || '').trim();
    const sha256 = String(req.query.sha256 || '').trim().toLowerCase();

    const clauses: string[] = [];
    const params: any[] = [];

    if (patternId) {
      clauses.push('d.exam_pattern_id = ?');
      params.push(patternId);
    }
    if (status) {
      clauses.push('d.ingestion_status = ?');
      params.push(status);
    }
    if (sha256) {
      clauses.push('LOWER(d.file_sha256) = ?');
      params.push(sha256);
    }
    if (search) {
      const like = `%${search.toLowerCase()}%`;
      clauses.push(
        '(LOWER(d.original_filename) LIKE ? OR LOWER(d.exam_name) LIKE ? OR LOWER(COALESCE(d.exam_year, "")) LIKE ? OR LOWER(COALESCE(d.shift, "")) LIKE ?)'
      );
      params.push(like, like, like, like);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const documents = deps.dbAll<any>(
      `SELECT d.*, p.name AS exam_pattern_name, p.code AS exam_pattern_code
       FROM pyq_documents d
       LEFT JOIN exam_patterns p ON d.exam_pattern_id = p.id
       ${whereSql}
       ORDER BY d.created_at DESC`,
      params
    );

    res.json({
      documents,
      driveArchiveFolder: DRIVE_SOURCE_PDF_FOLDER,
    });
  });

  router.post('/documents', deps.requireAdmin, (req: AuthedRequest, res) => {
    const perm = getAdminPerm(deps, req.auth?.id);
    if (perm && perm.can_upload_pdfs === 0) {
      res.status(403).json({ error: 'Your admin account does not have PDF Archive upload permission.' });
      return;
    }

    const b = req.body || {};
    const policyViolation = scanPayloadForBinaryViolation(b);
    if (policyViolation) {
      res.status(400).json({ error: policyViolation });
      return;
    }

    const originalFilename = String(b.original_filename || '').trim().slice(0, 240);
    const examName = String(b.exam_name || '').trim().slice(0, 150);
    const driveFileId = String(b.drive_file_id || '').trim().slice(0, 200);
    const driveWebViewLink = String(b.drive_web_view_link || '').trim();
    const fileSha256 = String(b.file_sha256 || '').trim().toLowerCase();
    const fileSizeBytes = Math.max(0, Number(b.file_size_bytes || 0));

    if (!originalFilename || !examName) {
      res.status(400).json({ error: 'Original PDF filename and exam name are required.' });
      return;
    }
    if (!driveFileId || !SAFE_HTTP_URL_RE.test(driveWebViewLink)) {
      res.status(400).json({
        error: `Valid Google Drive file ID and Drive web link in "${DRIVE_SOURCE_PDF_FOLDER}" are required.`,
      });
      return;
    }
    if (!VALID_SHA256_RE.test(fileSha256)) {
      res.status(400).json({ error: 'Valid 64-character SHA-256 digest of the source PDF is required.' });
      return;
    }

    const existingDup = deps.dbGet<any>(
      'SELECT id, original_filename, exam_name, drive_file_id FROM pyq_documents WHERE LOWER(file_sha256) = ?',
      [fileSha256]
    );
    if (existingDup) {
      res.status(409).json({
        error: `Duplicate PDF detected. "${existingDup.original_filename}" is already archived for ${existingDup.exam_name}.`,
        existing: existingDup,
      });
      return;
    }

    const examPatternId = b.exam_pattern_id ? String(b.exam_pattern_id).trim() : null;
    if (examPatternId) {
      const patExists = deps.dbGet<{ id: string }>('SELECT id FROM exam_patterns WHERE id = ?', [examPatternId]);
      if (!patExists) {
        res.status(400).json({ error: 'Referenced exam pattern does not exist.' });
        return;
      }
    }

    const id = deps.makeId('pyqdoc');
    const now = new Date().toISOString();
    deps.dbRun(
      `INSERT INTO pyq_documents (
        id, exam_pattern_id, exam_name, exam_year, shift,
        original_filename, file_sha256, file_size_bytes,
        drive_folder_name, drive_file_id, drive_web_view_link,
        language_detected, pdf_type, page_count, ingestion_status,
        question_folder_id, uploaded_by, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'archived_in_drive', ?, ?, ?, ?, ?)`,
      [
        id,
        examPatternId,
        examName,
        b.exam_year ? String(b.exam_year).trim().slice(0, 20) : null,
        b.shift ? String(b.shift).trim().slice(0, 80) : null,
        originalFilename,
        fileSha256,
        fileSizeBytes,
        DRIVE_SOURCE_PDF_FOLDER,
        driveFileId,
        driveWebViewLink,
        b.language_detected ? String(b.language_detected).trim().slice(0, 32) : 'pending',
        b.pdf_type ? String(b.pdf_type).trim().slice(0, 32) : 'pending',
        Math.max(0, Number(b.page_count || 0)),
        b.question_folder_id ? String(b.question_folder_id).trim().slice(0, 128) : null,
        req.auth?.email || req.auth?.id || 'admin',
        b.notes ? String(b.notes).trim().slice(0, 500) : null,
        now,
        now,
      ]
    );

    logAudit(deps, req, 'pyq_pdf_archived', 'pyq_document', id, {
      original_filename: originalFilename,
      exam_name: examName,
      drive_folder_name: DRIVE_SOURCE_PDF_FOLDER,
      drive_file_id: driveFileId,
      file_sha256: fileSha256,
    });
    deps.persistDbImmediate();

    const created = deps.dbGet<any>(
      `SELECT d.*, p.name AS exam_pattern_name, p.code AS exam_pattern_code
       FROM pyq_documents d
       LEFT JOIN exam_patterns p ON d.exam_pattern_id = p.id
       WHERE d.id = ?`,
      [id]
    );
    res.status(201).json(created);
  });

  router.delete('/documents/:id', deps.requireAdmin, (req: AuthedRequest, res) => {
    const perm = getAdminPerm(deps, req.auth?.id);
    if (perm && perm.can_upload_pdfs === 0) {
      res.status(403).json({ error: 'Permission denied to remove PDF archive records.' });
      return;
    }

    const id = String(req.params.id || '').trim();
    const existing = deps.dbGet<any>('SELECT * FROM pyq_documents WHERE id = ?', [id]);
    if (!existing) {
      res.status(404).json({ error: 'PDF document record not found' });
      return;
    }

    const linkedQuestions = deps.dbGet<{ c: number }>(
      'SELECT COUNT(*) as c FROM questions WHERE source_document_id = ?',
      [id]
    )?.c || 0;
    if (linkedQuestions > 0) {
      res.status(409).json({
        error: `Cannot delete archive record because ${linkedQuestions} question(s) reference this source PDF.`,
      });
      return;
    }

    const docJobs = deps.dbAll<{ temp_file_path?: string }>(
      'SELECT temp_file_path FROM pyq_ingestion_jobs WHERE document_id = ?',
      [id]
    );
    for (const j of docJobs) {
      safeUnlinkTempPdf(j.temp_file_path);
    }
    deps.dbRun('DELETE FROM pyq_extracted_candidates WHERE document_id = ?', [id]);
    deps.dbRun('DELETE FROM pyq_job_pages WHERE document_id = ?', [id]);
    deps.dbRun('DELETE FROM pyq_ingestion_jobs WHERE document_id = ?', [id]);
    deps.dbRun('DELETE FROM pyq_documents WHERE id = ?', [id]);
    logAudit(deps, req, 'pyq_pdf_record_deleted', 'pyq_document', id, {
      original_filename: existing.original_filename,
      drive_file_id: existing.drive_file_id,
    });
    deps.persistDbImmediate();
    res.json({ success: true });
  });

  // -------------------- RBAC PERMISSIONS --------------------
  router.get('/permissions', deps.requireAdmin, (req: AuthedRequest, res) => {
    const rows = deps.dbAll<any>(
      `SELECT u.id AS admin_id, u.name, u.email, u.status,
        COALESCE(ap.can_upload_pdfs, 1) AS can_upload_pdfs,
        COALESCE(ap.can_approve_translations, 1) AS can_approve_translations,
        COALESCE(ap.can_approve_diagrams, 1) AS can_approve_diagrams,
        COALESCE(ap.can_publish_tests, 1) AS can_publish_tests,
        COALESCE(ap.can_generate_ai_questions, 1) AS can_generate_ai_questions,
        COALESCE(ap.can_manage_patterns, 1) AS can_manage_patterns,
        COALESCE(ap.can_manage_rbac, 0) AS can_manage_rbac,
        ap.updated_by, ap.updated_at
       FROM users u
       LEFT JOIN admin_permissions ap ON u.id = ap.admin_id
       WHERE u.role = 'admin'
       ORDER BY COALESCE(ap.can_manage_rbac, 0) DESC, u.name ASC`
    );
    const currentPermissions = rows.find((r) => r.admin_id === req.auth?.id) || null;
    res.json({ permissions: rows, currentPermissions });
  });

  router.put('/permissions/:adminId', deps.requireAdmin, (req: AuthedRequest, res) => {
    const callerPerm = getAdminPerm(deps, req.auth?.id);
    if (callerPerm && callerPerm.can_manage_rbac === 0) {
      res.status(403).json({ error: 'Only super-admins with RBAC permission can edit admin capabilities.' });
      return;
    }

    const adminId = String(req.params.adminId || '').trim();
    const targetAdmin = deps.dbGet<any>(
      "SELECT id, name, email FROM users WHERE id = ? AND role = 'admin'",
      [adminId]
    );
    if (!targetAdmin) {
      res.status(404).json({ error: 'Target admin account not found' });
      return;
    }

    const b = req.body || {};
    const boolNum = (val: unknown, fallback: number) =>
      val === undefined ? fallback : val === true || val === 1 ? 1 : 0;
    const prev = getAdminPerm(deps, adminId);
    const now = new Date().toISOString();

    const next = {
      can_upload_pdfs: boolNum(b.can_upload_pdfs, prev?.can_upload_pdfs ?? 1),
      can_approve_translations: boolNum(b.can_approve_translations, prev?.can_approve_translations ?? 1),
      can_approve_diagrams: boolNum(b.can_approve_diagrams, prev?.can_approve_diagrams ?? 1),
      can_publish_tests: boolNum(b.can_publish_tests, prev?.can_publish_tests ?? 1),
      can_generate_ai_questions: boolNum(b.can_generate_ai_questions, prev?.can_generate_ai_questions ?? 1),
      can_manage_patterns: boolNum(b.can_manage_patterns, prev?.can_manage_patterns ?? 1),
      can_manage_rbac: boolNum(b.can_manage_rbac, prev?.can_manage_rbac ?? 0),
    };

    deps.dbRun(
      `INSERT INTO admin_permissions (
        admin_id, can_upload_pdfs, can_approve_translations, can_approve_diagrams,
        can_publish_tests, can_generate_ai_questions, can_manage_patterns, can_manage_rbac,
        updated_by, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(admin_id) DO UPDATE SET
        can_upload_pdfs = excluded.can_upload_pdfs,
        can_approve_translations = excluded.can_approve_translations,
        can_approve_diagrams = excluded.can_approve_diagrams,
        can_publish_tests = excluded.can_publish_tests,
        can_generate_ai_questions = excluded.can_generate_ai_questions,
        can_manage_patterns = excluded.can_manage_patterns,
        can_manage_rbac = excluded.can_manage_rbac,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at`,
      [
        adminId,
        next.can_upload_pdfs,
        next.can_approve_translations,
        next.can_approve_diagrams,
        next.can_publish_tests,
        next.can_generate_ai_questions,
        next.can_manage_patterns,
        next.can_manage_rbac,
        req.auth?.email || 'admin',
        now,
      ]
    );

    logAudit(deps, req, 'admin_permissions_updated', 'admin_permissions', adminId, {
      target_email: targetAdmin.email,
      permissions: next,
    });
    deps.persistDbImmediate();

    res.json({
      admin_id: adminId,
      name: targetAdmin.name,
      email: targetAdmin.email,
      ...next,
      updated_by: req.auth?.email || 'admin',
      updated_at: now,
    });
  });

  // -------------------- IMMUTABLE AUDIT LOGS --------------------
  router.get('/audit-logs', deps.requireAdmin, (req, res) => {
    const limit = Math.max(10, Math.min(200, Number(req.query.limit || 60)));
    const entityType = String(req.query.entity_type || '').trim();
    const actionType = String(req.query.action_type || '').trim();

    const clauses: string[] = [];
    const params: any[] = [];
    if (entityType) {
      clauses.push('entity_type = ?');
      params.push(entityType);
    }
    if (actionType) {
      clauses.push('action_type = ?');
      params.push(actionType);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const logs = deps.dbAll<any>(
      `SELECT * FROM ai_audit_logs ${whereSql} ORDER BY created_at DESC LIMIT ?`,
      [...params, limit]
    );
    res.json({
      logs: logs.map((l) => {
        let details: Record<string, any> = {};
        try {
          details = l.details_json ? JSON.parse(l.details_json) : {};
        } catch {
          details = {};
        }
        return { ...l, details };
      }),
    });
  });

  return router;
}
