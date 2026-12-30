import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express, { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { inspectPdfBuffer } from './extractor.js';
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

export interface Phase2RouterDeps {
  dbAll: <T = any>(sql: string, params?: any[]) => T[];
  dbGet: <T = any>(sql: string, params?: any[]) => T | undefined;
  dbRun: (sql: string, params?: any[]) => void;
  persistDbImmediate: () => void;
  makeId: (prefix?: string) => string;
  requireAdmin: (req: any, res: Response, next: NextFunction) => void;
  queueManager: {
    tempQueueDir: string;
    enqueueJob: (params: {
      documentId: string;
      tempFilePath: string;
      totalPages: number;
      batchSize?: number;
      createdBy?: string;
      actorId?: string;
      actorEmail?: string;
    }) => any;
    retryJob: (params: {
      jobId: string;
      newTempFilePath?: string;
      actorId?: string;
      actorEmail?: string;
    }) => any;
    deleteJob: (jobId: string, actorId?: string, actorEmail?: string) => boolean;
    isWorkerBusy: () => boolean;
  };
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function getAdminPerm(deps: Phase2RouterDeps, adminId?: string) {
  if (!adminId) return null;
  return deps.dbGet<any>('SELECT * FROM admin_permissions WHERE admin_id = ?', [adminId]) || null;
}

async function downloadDrivePdfToTemp(params: {
  driveFileId: string;
  driveToken: string;
  tempQueueDir: string;
  makeId: (prefix?: string) => string;
}): Promise<{ tempPath: string; buffer: Buffer }> {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(params.driveFileId)}?alt=media&supportsAllDrives=true`;
  const resp = await fetch(url, {
    headers: {
      Authorization: `Bearer ${params.driveToken}`,
    },
  });

  if (resp.status === 401 || resp.status === 403) {
    const err: any = new Error(
      'Google Drive authorization expired or missing permission to read archived PDF. Please reconnect Google Drive and retry.'
    );
    err.code = 'DRIVE_AUTH_REQUIRED';
    throw err;
  }
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Failed to fetch PDF from Google Drive (HTTP ${resp.status}): ${errText.slice(0, 200)}`);
  }

  const arr = await resp.arrayBuffer();
  const buffer = Buffer.from(arr);
  const tempPath = path.join(params.tempQueueDir, `${params.makeId('drv')}.pdf`);
  fs.writeFileSync(tempPath, buffer);
  return { tempPath, buffer };
}

export function createPhase2Router(deps: Phase2RouterDeps) {
  const router = express.Router();

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      if (!fs.existsSync(deps.queueManager.tempQueueDir)) {
        fs.mkdirSync(deps.queueManager.tempQueueDir, { recursive: true });
      }
      cb(null, deps.queueManager.tempQueueDir);
    },
    filename: (_req, _file, cb) => {
      cb(null, `${deps.makeId('tmp')}.pdf`);
    },
  });

  const pdfUpload = multer({
    storage,
    limits: { fileSize: 55 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const mimeOk = String(file.mimetype || '').toLowerCase().includes('pdf');
      const extOk = String(file.originalname || '').toLowerCase().endsWith('.pdf');
      if (mimeOk || extOk) {
        cb(null, true);
      } else {
        cb(new Error('Only .pdf files are accepted for AI PYQ extraction.'));
      }
    },
  });

  const handlePdfUploadMiddleware = (req: Request, res: Response, next: NextFunction) => {
    pdfUpload.single('pdf')(req, res, (err: any) => {
      if (err) {
        res.status(400).json({ error: err?.message || 'Invalid PDF upload payload.' });
        return;
      }
      next();
    });
  };

  // -------------------- ENQUEUE PDF EXTRACTION JOB (TEMP DISK UPLOAD) --------------------
  router.post('/jobs/enqueue', deps.requireAdmin, handlePdfUploadMiddleware, async (req: AuthedRequest, res) => {
    const tempPath = req.file?.path;
    try {
      const perm = getAdminPerm(deps, req.auth?.id);
      if (perm && perm.can_upload_pdfs === 0) {
        safeUnlinkTempPdf(tempPath);
        res.status(403).json({ error: 'Your admin account does not have PDF ingestion permission.' });
        return;
      }

      const documentId = String(req.body?.document_id || '').trim();
      const batchSize = Math.max(1, Math.min(5, Number(req.body?.batch_size || 2)));

      if (!documentId || !VALID_ID_RE.test(documentId)) {
        safeUnlinkTempPdf(tempPath);
        res.status(400).json({ error: 'Valid document_id is required.' });
        return;
      }
      if (!tempPath || !fs.existsSync(tempPath)) {
        res.status(400).json({ error: 'PDF file payload is required.' });
        return;
      }

      const doc = deps.dbGet<any>('SELECT * FROM pyq_documents WHERE id = ?', [documentId]);
      if (!doc) {
        safeUnlinkTempPdf(tempPath);
        res.status(404).json({ error: 'Referenced archived PDF document was not found.' });
        return;
      }

      const buf = fs.readFileSync(tempPath);
      const uploadedSha256 = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
      if (doc.file_sha256 && uploadedSha256 !== String(doc.file_sha256).toLowerCase()) {
        safeUnlinkTempPdf(tempPath);
        res.status(400).json({
          error: 'Uploaded PDF SHA-256 digest does not match the archived Drive document metadata.',
        });
        return;
      }

      const { totalPages } = await inspectPdfBuffer(buf);

      const job = deps.queueManager.enqueueJob({
        documentId,
        tempFilePath: tempPath,
        totalPages,
        batchSize,
        createdBy: req.auth?.email || req.auth?.id || 'admin',
        actorId: req.auth?.id,
        actorEmail: req.auth?.email,
      });

      res.status(201).json({
        job,
        total_pages: totalPages,
      });
    } catch (err: any) {
      safeUnlinkTempPdf(tempPath);
      res.status(400).json({ error: err?.message || 'Failed to enqueue PDF extraction job.' });
    }
  });

  // -------------------- ENQUEUE ALREADY-ARCHIVED GOOGLE DRIVE PDF --------------------
  router.post('/jobs/enqueue-from-drive', deps.requireAdmin, async (req: AuthedRequest, res) => {
    let tempPath: string | undefined;
    try {
      const perm = getAdminPerm(deps, req.auth?.id);
      if (perm && perm.can_upload_pdfs === 0) {
        res.status(403).json({ error: 'Your admin account does not have PDF ingestion permission.' });
        return;
      }

      const documentId = String(req.body?.document_id || '').trim();
      const batchSize = Math.max(1, Math.min(5, Number(req.body?.batch_size || 2)));
      const driveToken = String(
        req.headers['x-google-access-token'] || req.body?.drive_access_token || ''
      ).trim();

      if (!documentId || !VALID_ID_RE.test(documentId)) {
        res.status(400).json({ error: 'Valid document_id is required.' });
        return;
      }
      if (!driveToken) {
        res.status(400).json({
          error: 'Google Drive access token is required to fetch archived PDF from Drive. Click "Connect Google Drive" and try again.',
          code: 'DRIVE_AUTH_REQUIRED',
        });
        return;
      }

      const doc = deps.dbGet<any>('SELECT * FROM pyq_documents WHERE id = ?', [documentId]);
      if (!doc) {
        res.status(404).json({ error: 'Archived PDF document record not found.' });
        return;
      }

      const downloaded = await downloadDrivePdfToTemp({
        driveFileId: doc.drive_file_id,
        driveToken,
        tempQueueDir: deps.queueManager.tempQueueDir,
        makeId: deps.makeId,
      });
      tempPath = downloaded.tempPath;

      const { totalPages } = await inspectPdfBuffer(downloaded.buffer);

      const job = deps.queueManager.enqueueJob({
        documentId,
        tempFilePath: tempPath,
        totalPages,
        batchSize,
        createdBy: req.auth?.email || req.auth?.id || 'admin',
        actorId: req.auth?.id,
        actorEmail: req.auth?.email,
      });

      res.status(201).json({
        job,
        total_pages: totalPages,
      });
    } catch (err: any) {
      safeUnlinkTempPdf(tempPath);
      res.status(400).json({
        error: err?.message || 'Failed to queue PDF from Google Drive.',
        ...(err?.code ? { code: err.code } : {}),
      });
    }
  });

  // -------------------- LIST & INSPECT INGESTION JOBS --------------------
  router.get('/jobs', deps.requireAdmin, (req, res) => {
    const documentId = String(req.query.document_id || '').trim();
    const status = String(req.query.status || '').trim();

    const clauses: string[] = [];
    const params: any[] = [];
    if (documentId) {
      clauses.push('j.document_id = ?');
      params.push(documentId);
    }
    if (status) {
      clauses.push('j.status = ?');
      params.push(status);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

    const rows = deps.dbAll<any>(
      `SELECT j.*,
        d.original_filename, d.exam_name, d.exam_year, d.shift, d.drive_file_id, d.drive_web_view_link,
        p.name AS exam_pattern_name
       FROM pyq_ingestion_jobs j
       LEFT JOIN pyq_documents d ON j.document_id = d.id
       LEFT JOIN exam_patterns p ON d.exam_pattern_id = p.id
       ${whereSql}
       ORDER BY j.created_at DESC`,
      params
    );

    const jobs = rows.map((row) => ({
      ...row,
      has_temp_pdf: Boolean(row.temp_file_path && fs.existsSync(row.temp_file_path)),
    }));

    res.json({
      jobs,
      worker_busy: deps.queueManager.isWorkerBusy(),
    });
  });

  router.get('/jobs/:id', deps.requireAdmin, (req, res) => {
    const id = String(req.params.id || '').trim();
    if (!VALID_ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }

    const row = deps.dbGet<any>(
      `SELECT j.*,
        d.original_filename, d.exam_name, d.exam_year, d.shift, d.drive_file_id, d.drive_web_view_link,
        p.name AS exam_pattern_name
       FROM pyq_ingestion_jobs j
       LEFT JOIN pyq_documents d ON j.document_id = d.id
       LEFT JOIN exam_patterns p ON d.exam_pattern_id = p.id
       WHERE j.id = ?`,
      [id]
    );
    if (!row) {
      res.status(404).json({ error: 'Ingestion job not found.' });
      return;
    }

    const pages = deps.dbAll<any>(
      'SELECT * FROM pyq_job_pages WHERE job_id = ? ORDER BY page_number ASC',
      [id]
    );
    const candidateCount =
      deps.dbGet<{ c: number }>(
        'SELECT COUNT(*) AS c FROM pyq_extracted_candidates WHERE job_id = ?',
        [id]
      )?.c || 0;

    res.json({
      job: {
        ...row,
        has_temp_pdf: Boolean(row.temp_file_path && fs.existsSync(row.temp_file_path)),
      },
      pages,
      candidate_count: candidateCount,
    });
  });

  // -------------------- RETRY / RESUME FAILED OR PAUSED JOB --------------------
  router.post('/jobs/:id/retry', deps.requireAdmin, handlePdfUploadMiddleware, async (req: AuthedRequest, res) => {
    let uploadedTempPath = req.file?.path;
    try {
      const id = String(req.params.id || '').trim();
      if (!VALID_ID_RE.test(id)) {
        safeUnlinkTempPdf(uploadedTempPath);
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }

      const job = deps.dbGet<any>('SELECT * FROM pyq_ingestion_jobs WHERE id = ?', [id]);
      if (!job) {
        safeUnlinkTempPdf(uploadedTempPath);
        res.status(404).json({ error: 'Ingestion job not found.' });
        return;
      }

      let newTempFilePath = uploadedTempPath;
      if (newTempFilePath && fs.existsSync(newTempFilePath)) {
        const buf = fs.readFileSync(newTempFilePath);
        await inspectPdfBuffer(buf);
      } else if (!job.temp_file_path || !fs.existsSync(job.temp_file_path)) {
        const driveToken = String(
          req.headers['x-google-access-token'] || req.body?.drive_access_token || ''
        ).trim();
        if (driveToken) {
          const doc = deps.dbGet<any>('SELECT * FROM pyq_documents WHERE id = ?', [job.document_id]);
          if (doc?.drive_file_id) {
            const downloaded = await downloadDrivePdfToTemp({
              driveFileId: doc.drive_file_id,
              driveToken,
              tempQueueDir: deps.queueManager.tempQueueDir,
              makeId: deps.makeId,
            });
            await inspectPdfBuffer(downloaded.buffer);
            newTempFilePath = downloaded.tempPath;
            uploadedTempPath = downloaded.tempPath;
          }
        }
      }

      const updated = deps.queueManager.retryJob({
        jobId: id,
        newTempFilePath,
        actorId: req.auth?.id,
        actorEmail: req.auth?.email,
      });

      res.json({ job: updated });
    } catch (err: any) {
      safeUnlinkTempPdf(uploadedTempPath);
      res.status(400).json({
        error: err?.message || 'Failed to retry ingestion job.',
        ...(err?.code ? { code: err.code } : {}),
      });
    }
  });

  // -------------------- DELETE INGESTION JOB & STAGING --------------------
  router.delete('/jobs/:id', deps.requireAdmin, (req: AuthedRequest, res) => {
    const id = String(req.params.id || '').trim();
    if (!VALID_ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }

    const removed = deps.queueManager.deleteJob(id, req.auth?.id, req.auth?.email);
    if (!removed) {
      res.status(404).json({ error: 'Ingestion job not found.' });
      return;
    }

    res.json({ success: true });
  });

  // -------------------- EXTRACTED STAGING CANDIDATES (UNVERIFIED ONLY) --------------------
  router.get('/staging', deps.requireAdmin, (req, res) => {
    const documentId = String(req.query.document_id || '').trim();
    const jobId = String(req.query.job_id || '').trim();
    const pageNumber = Number(req.query.page_number || 0);
    const language = String(req.query.language || '').trim().toLowerCase();
    const search = String(req.query.search || '').trim().toLowerCase();
    const limit = Math.max(1, Math.min(200, Number(req.query.limit || 50)));
    const offset = Math.max(0, Number(req.query.offset || 0));

    const clauses: string[] = [];
    const params: any[] = [];

    if (documentId) {
      clauses.push('c.document_id = ?');
      params.push(documentId);
    }
    if (jobId) {
      clauses.push('c.job_id = ?');
      params.push(jobId);
    }
    if (pageNumber > 0) {
      clauses.push('c.page_number = ?');
      params.push(pageNumber);
    }
    if (language) {
      clauses.push('LOWER(COALESCE(c.detected_language, "")) = ?');
      params.push(language);
    }
    if (search) {
      const like = `%${search}%`;
      clauses.push(
        '(LOWER(c.question_text_raw) LIKE ? OR LOWER(COALESCE(c.question_en, "")) LIKE ? OR LOWER(COALESCE(c.question_hi, "")) LIKE ? OR LOWER(COALESCE(c.subject_name, "")) LIKE ? OR LOWER(COALESCE(c.topic_name, "")) LIKE ? OR LOWER(c.original_filename) LIKE ?)'
      );
      params.push(like, like, like, like, like, like);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const total =
      deps.dbGet<{ c: number }>(
        `SELECT COUNT(*) AS c FROM pyq_extracted_candidates c ${whereSql}`,
        params
      )?.c || 0;

    const candidates = deps.dbAll<any>(
      `SELECT c.*, d.drive_web_view_link
       FROM pyq_extracted_candidates c
       LEFT JOIN pyq_documents d ON c.document_id = d.id
       ${whereSql}
       ORDER BY c.created_at DESC, c.page_number ASC, c.candidate_index_on_page ASC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const byLangRows = deps.dbAll<{ lang: string; c: number }>(
      `SELECT COALESCE(detected_language, 'unknown') AS lang, COUNT(*) AS c
       FROM pyq_extracted_candidates
       GROUP BY COALESCE(detected_language, 'unknown')`
    );
    const byLanguage: Record<string, number> = {};
    for (const r of byLangRows) {
      byLanguage[r.lang] = Number(r.c || 0);
    }

    const totalAll =
      deps.dbGet<{ c: number }>('SELECT COUNT(*) AS c FROM pyq_extracted_candidates')?.c || 0;
    const docsWithCandidates =
      deps.dbGet<{ c: number }>(
        'SELECT COUNT(DISTINCT document_id) AS c FROM pyq_extracted_candidates'
      )?.c || 0;

    res.json({
      candidates,
      total,
      summary: {
        total_candidates: totalAll,
        documents_with_candidates: docsWithCandidates,
        by_language: byLanguage,
      },
    });
  });

  router.delete('/staging/:id', deps.requireAdmin, (req: AuthedRequest, res) => {
    const id = String(req.params.id || '').trim();
    if (!VALID_ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid candidate ID.' });
      return;
    }

    const existing = deps.dbGet<any>('SELECT * FROM pyq_extracted_candidates WHERE id = ?', [id]);
    if (!existing) {
      res.status(404).json({ error: 'Staging candidate not found.' });
      return;
    }

    deps.dbRun('DELETE FROM pyq_extracted_candidates WHERE id = ?', [id]);
    const remainingForJob =
      deps.dbGet<{ c: number }>(
        'SELECT COUNT(*) AS c FROM pyq_extracted_candidates WHERE job_id = ?',
        [existing.job_id]
      )?.c || 0;
    deps.dbRun(
      'UPDATE pyq_ingestion_jobs SET extracted_questions = ?, updated_at = ? WHERE id = ?',
      [remainingForJob, new Date().toISOString(), existing.job_id]
    );
    deps.persistDbImmediate();

    res.json({ success: true });
  });

  return router;
}
