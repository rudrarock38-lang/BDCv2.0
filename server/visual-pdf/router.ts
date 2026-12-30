import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express, { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import type { GoogleGenAI } from '@google/genai';
import {
  clampNormBox,
  cropRegionFromPageImage,
  detectMissingStemDiagramBox,
  getImageFileDimensions,
  saveUploadedImageAsset,
  type NormBox1000,
} from './imageCropper.js';
import { extractVisualQuestionsOffline } from './offlineExtractor.js';
import { inspectSourcePdf } from './pdfRenderer.js';
import {
  computeQuestionContentHash,
  generateCleanDiagramSvgFromCrop,
  isGeminiQuotaRateLimited,
  repairVisualQuestionWithAI,
  translateBilingualQuestionFields,
} from './visionExtractor.js';
import type { VisualExtractionMode } from './jobWorker.js';

interface AuthedRequest extends Request {
  auth?: {
    id: string;
    email: string;
    role: 'admin' | 'student';
    name: string;
    exp?: number;
  };
}

export interface VisualPdfRouterDeps {
  dbAll: <T = any>(sql: string, params?: any[]) => T[];
  dbGet: <T = any>(sql: string, params?: any[]) => T | undefined;
  dbRun: (sql: string, params?: any[]) => void;
  persistDbImmediate: () => void;
  makeId: (prefix?: string) => string;
  requireAdmin: (req: any, res: Response, next: NextFunction) => void;
  verifyToken: (token: string) => any;
  dataDir: string;
  uploadsDir: string;
  getGeminiClient: () => GoogleGenAI | null;
  getGeminiClients?: () => GoogleGenAI[];
  findOrCreateSubject: (nameInput?: string | null, fallbackId?: string | null, explicitRowId?: string | null) => { id: string; name: string };
  findOrCreateTopic: (subjectId: string, topicName?: string | null) => string | null;
  getNextQuestionCode: () => string;
  autoOrganizeIntoVault: (opts: any) => { folder: any; file: any; question_ids?: string[] } | null;
  worker: {
    storeDir: string;
    enqueueDocumentJob: (params: { documentId: string; jobType?: any; extractionMode?: VisualExtractionMode; createdBy?: string }) => any;
    retryJob: (jobId: string, createdBy?: string) => any;
    cancelJob: (jobId: string) => any;
    reprocessSinglePage: (pageId: string, options?: { highDpi?: boolean; engineOverride?: VisualExtractionMode }) => Promise<any>;
    reprocessPageRegion?: (
      pageId: string,
      regionBbox: NormBox1000,
      options?: {
        engine?: 'auto' | 'ai' | 'offline_ocr';
        replaceQuestionId?: string | null;
        insertAfterQuestionId?: string | null;
        questionNumberOverride?: string | null;
      }
    ) => Promise<any>;
    ocrPreviewPageRegion?: (pageId: string, regionBbox: NormBox1000, langs?: string) => Promise<any>;
    retryFailedDocumentPages?: (docId: string, createdBy?: string) => any;
    reprocessDocumentInMode?: (params: { documentId: string; extractionMode: VisualExtractionMode; batchPagesPerCall?: number; onlyIncomplete?: boolean; createdBy?: string }) => any;
    getGeminiKeyPoolCount?: () => number;
    applyDocumentAnswerKeys: (docId: string) => { matched_count: number; total_key_entries: number };
    translateDocumentMissingQuestions: (docId: string) => Promise<{ translated_count: number; pending_before: number }>;
    syncDocumentMetrics: (docId: string, jobId?: string) => void;
    markDocDeleted: (docId: string) => void;
    isWorkerBusy: () => boolean;
  };
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(rootDir);
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep);
}

function hydrateQuestionRecord(deps: VisualPdfRouterDeps, q: any) {
  const options = deps.dbAll<any>(
    `SELECT o.*, a.visual_quality_status AS asset_quality, a.width AS asset_width, a.height AS asset_height, a.asset_kind
     FROM extracted_question_options o
     LEFT JOIN visual_assets a ON o.visual_asset_id = a.id
     WHERE o.extracted_question_id = ?
     ORDER BY o.option_index ASC`,
    [q.id]
  );
  const associations = deps.dbAll<any>(
    `SELECT qva.*, va.asset_kind, va.source_origin, va.width, va.height, va.bbox_json,
            va.visual_quality_status, va.is_cleaned, va.public_url, va.page_number AS asset_page_number
     FROM question_visual_associations qva
     JOIN visual_assets va ON qva.visual_asset_id = va.id
     WHERE qva.extracted_question_id = ?
     ORDER BY qva.display_order ASC, qva.created_at ASC`,
    [q.id]
  );
  const evidence =
    deps.dbGet<any>('SELECT * FROM answer_evidence WHERE extracted_question_id = ?', [q.id]) || null;

  let duplicateMatch: any = null;
  if (q.content_hash && !q.approved_question_id) {
    duplicateMatch =
      deps.dbGet<any>(
        'SELECT id, question_id_code, question_en FROM questions WHERE content_hash = ? OR canonical_hash = ? LIMIT 1',
        [q.content_hash, q.content_hash]
      ) || null;
  }

  return {
    ...q,
    source_block_bbox: q.source_block_bbox_json ? safeParseJson(q.source_block_bbox_json) : null,
    question_text_bbox: q.question_text_bbox_json ? safeParseJson(q.question_text_bbox_json) : null,
    options: options.map((o) => ({
      ...o,
      bbox: o.bbox_json ? safeParseJson(o.bbox_json) : null,
    })),
    visual_associations: associations.map((a) => ({
      ...a,
      bbox: a.bbox_json ? safeParseJson(a.bbox_json) : null,
    })),
    answer_evidence: evidence
      ? {
          ...evidence,
          red_cross_options: evidence.red_cross_options_json
            ? safeParseJson(evidence.red_cross_options_json) || []
            : [],
        }
      : null,
    duplicate_match: duplicateMatch,
  };
}

function safeParseJson(str: string): any {
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}

export function createVisualPdfRouter(deps: VisualPdfRouterDeps) {
  const router = express.Router();
  const sourcesDir = path.join(deps.worker.storeDir, 'sources');
  if (!fs.existsSync(sourcesDir)) fs.mkdirSync(sourcesDir, { recursive: true });

  const approvedPublicDir = path.join(deps.uploadsDir, 'visual-pyq');
  if (!fs.existsSync(approvedPublicDir)) fs.mkdirSync(approvedPublicDir, { recursive: true });

  const pdfStorage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      if (!fs.existsSync(sourcesDir)) fs.mkdirSync(sourcesDir, { recursive: true });
      cb(null, sourcesDir);
    },
    filename: (_req, file, cb) => {
      const safeName = String(file.originalname || 'document.pdf')
        .replace(/[^a-zA-Z0-9._-]+/g, '_')
        .slice(0, 80);
      cb(null, `${deps.makeId('src')}_${safeName}`);
    },
  });

  const uploadPdfs = multer({
    storage: pdfStorage,
    limits: { fileSize: 60 * 1024 * 1024, files: 10 },
    fileFilter: (_req, file, cb) => {
      const mimeOk = String(file.mimetype || '').toLowerCase().includes('pdf');
      const extOk = String(file.originalname || '').toLowerCase().endsWith('.pdf');
      if (mimeOk || extOk) cb(null, true);
      else cb(new Error('Only .pdf files are accepted for Visual PDF Intelligence.'));
    },
  });

  const imageUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 12 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const ok = /^image\/(png|jpeg|jpg|webp|gif)$/i.test(String(file.mimetype || ''));
      if (ok) cb(null, true);
      else cb(new Error('Only PNG, JPG, JPEG, WEBP, GIF images are supported for visual replacement.'));
    },
  });

  const copyAssetToPublicApprovedDir = (asset: any): string | null => {
    if (!asset?.file_path || !fs.existsSync(asset.file_path)) return asset?.public_url || null;
    if (!isPathInsideDir(asset.file_path, deps.worker.storeDir)) return null;
    if (!fs.existsSync(approvedPublicDir)) fs.mkdirSync(approvedPublicDir, { recursive: true });

    const ext = path.extname(asset.file_path).toLowerCase() || '.png';
    const destName = `${asset.id}${ext}`;
    const destPath = path.join(approvedPublicDir, destName);
    if (!isPathInsideDir(destPath, approvedPublicDir)) return null;
    fs.copyFileSync(asset.file_path, destPath);
    const pubUrl = `/uploads/visual-pyq/${destName}`;
    deps.dbRun('UPDATE visual_assets SET public_url = ?, updated_at = ? WHERE id = ?', [
      pubUrl,
      new Date().toISOString(),
      asset.id,
    ]);
    return pubUrl;
  };

  const syncApprovedBankVisuals = (bankQuestionId: string | null | undefined, extractedQuestionId: string) => {
    const targetBankId = String(bankQuestionId || '').trim();
    if (!targetBankId) return;
    if (!deps.dbGet('SELECT id FROM questions WHERE id = ?', [targetBankId])) return;

    const assocs = deps.dbAll<any>(
      `SELECT qva.role, qva.display_order, qva.visual_asset_id, va.id AS id, va.file_path, va.public_url
       FROM question_visual_associations qva
       JOIN visual_assets va ON qva.visual_asset_id = va.id
       WHERE qva.extracted_question_id = ?
       ORDER BY qva.display_order ASC, qva.created_at ASC`,
      [extractedQuestionId]
    );
    const opts = deps.dbAll<any>(
      'SELECT option_key, visual_asset_id FROM extracted_question_options WHERE extracted_question_id = ?',
      [extractedQuestionId]
    );
    const optMap = new Map<string, any>();
    for (const o of opts) optMap.set(o.option_key, o);

    const mainAssoc =
      assocs.find((a) => a.role === 'MAIN_DIAGRAM') ||
      assocs.find((a) => a.role === 'AI_RECONSTRUCTED');
    const supportingAssocs = assocs.filter((a) => a.role === 'SUPPORTING_DIAGRAM');
    const mainPublicUrl = mainAssoc ? copyAssetToPublicApprovedDir(mainAssoc) : null;
    const supportingUrls = supportingAssocs
      .map((a) => copyAssetToPublicApprovedDir(a))
      .filter((u): u is string => Boolean(u));

    const optPublicUrl = (key: 'A' | 'B' | 'C' | 'D') => {
      const assoc = assocs.find((a) => a.role === `OPTION_${key}`);
      if (assoc) return copyAssetToPublicApprovedDir(assoc);
      const optRow = optMap.get(key);
      if (optRow?.visual_asset_id) {
        const asset = deps.dbGet<any>('SELECT * FROM visual_assets WHERE id = ?', [optRow.visual_asset_id]);
        if (asset) return copyAssetToPublicApprovedDir(asset);
      }
      return null;
    };

    const optAImg = optPublicUrl('A');
    const optBImg = optPublicUrl('B');
    const optCImg = optPublicUrl('C');
    const optDImg = optPublicUrl('D');
    const hasDiagramFlag = mainPublicUrl || supportingUrls.length > 0 || optAImg || optBImg || optCImg || optDImg ? 1 : 0;

    deps.dbRun(
      `UPDATE questions SET
        image_url = ?,
        supporting_images_json = ?,
        option_a_image_url = ?,
        option_b_image_url = ?,
        option_c_image_url = ?,
        option_d_image_url = ?,
        has_diagram = ?
       WHERE id = ?`,
      [
        mainPublicUrl,
        supportingUrls.length > 0 ? JSON.stringify(supportingUrls) : null,
        optAImg,
        optBImg,
        optCImg,
        optDImg,
        hasDiagramFlag,
        targetBankId,
      ]
    );
  };

  // Protected Admin Media Endpoint (supports Bearer header OR ?token= for <img> elements)
  router.get('/media/:kind/:id', (req, res) => {
    const header = req.headers.authorization || '';
    const rawToken = header.startsWith('Bearer ')
      ? header.slice(7).trim()
      : String(req.query.token || '').trim();
    const payload = rawToken ? deps.verifyToken(rawToken) : null;
    if (!payload || payload.role !== 'admin') {
      res.status(401).json({ error: 'Admin authentication required to view staging PDF visuals.' });
      return;
    }

    const kind = String(req.params.kind || '').trim();
    const id = String(req.params.id || '').trim();
    if (!VALID_ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid media ID.' });
      return;
    }

    let filePath = '';
    if (kind === 'page') {
      const page = deps.dbGet<any>('SELECT image_path FROM pdf_pages WHERE id = ?', [id]);
      filePath = page?.image_path || '';
    } else if (kind === 'asset') {
      const asset = deps.dbGet<any>('SELECT file_path FROM visual_assets WHERE id = ?', [id]);
      filePath = asset?.file_path || '';
    } else {
      res.status(400).json({ error: 'Invalid media kind.' });
      return;
    }

    if (!filePath || !fs.existsSync(filePath) || !isPathInsideDir(filePath, deps.worker.storeDir)) {
      res.status(404).json({ error: 'Visual media file not found.' });
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    if (ext === '.svg') {
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    } else if (ext === '.jpg' || ext === '.jpeg') {
      res.setHeader('Content-Type', 'image/jpeg');
    } else if (ext === '.webp') {
      res.setHeader('Content-Type', 'image/webp');
    } else {
      res.setHeader('Content-Type', 'image/png');
    }
    res.sendFile(path.resolve(filePath));
  });

  // Upload Single or Multiple PDFs -> Validate -> Start Async Background Pipeline
  router.post('/documents/upload', deps.requireAdmin, (req: AuthedRequest, res) => {
    uploadPdfs.array('pdfs', 10)(req, res, async (err: any) => {
      if (err) {
        res.status(400).json({ error: err?.message || 'Invalid PDF upload.' });
        return;
      }

      const files = (req.files as Express.Multer.File[]) || [];
      if (files.length === 0) {
        res.status(400).json({ error: 'Please select at least one PDF file to upload.' });
        return;
      }

      const examName = String(req.body?.exam_name || '').trim().slice(0, 150) || null;
      const examYear = String(req.body?.exam_year || '').trim().slice(0, 20) || null;
      const shift = String(req.body?.shift || '').trim().slice(0, 80) || null;
      const examPatternId = String(req.body?.exam_pattern_id || '').trim() || null;
      const allowDuplicate = req.body?.allow_duplicate === 'true' || req.body?.allow_duplicate === true;
      const rawMode = String(req.body?.extraction_mode || 'standard').trim().toLowerCase();
      const extractionMode: VisualExtractionMode =
        rawMode === 'hybrid_auto' || rawMode === 'offline_ocr' || rawMode === 'ai_batch' || rawMode === 'manual_render'
          ? (rawMode as VisualExtractionMode)
          : 'standard';
      const batchPagesPerCall = Math.max(
        1,
        Math.min(5, Number(req.body?.batch_pages_per_call || (extractionMode === 'hybrid_auto' || extractionMode === 'ai_batch' ? 4 : 1)) || 4)
      );

      const created: any[] = [];
      const warnings: Array<{ filename: string; reason: string; existingDocumentId?: string }> = [];

      for (const f of files) {
        try {
          const insp = await inspectSourcePdf(f.path);
          const dup = deps.dbGet<any>(
            'SELECT id, original_filename, status FROM pdf_documents WHERE file_sha256 = ? LIMIT 1',
            [insp.sha256]
          );
          if (dup && !allowDuplicate) {
            try {
              fs.unlinkSync(f.path);
            } catch {
              // ignore
            }
            warnings.push({
              filename: f.originalname,
              reason: `Duplicate PDF matches "${dup.original_filename}" already queued/processed (${dup.status}).`,
              existingDocumentId: dup.id,
            });
            continue;
          }

          const docId = deps.makeId('vdoc');
          const now = new Date().toISOString();
          deps.dbRun(
            `INSERT INTO pdf_documents (
              id, filename, original_filename, file_sha256, file_size_bytes, storage_path,
              exam_name, exam_year, shift, exam_pattern_id, total_pages, extraction_mode, batch_pages_per_call,
              status, progress_percent, uploaded_by, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploaded', 0, ?, ?, ?)`,
            [
              docId,
              path.basename(f.path),
              String(f.originalname || 'document.pdf').slice(0, 240),
              insp.sha256,
              insp.fileSizeBytes,
              f.path,
              examName,
              examYear,
              shift,
              examPatternId,
              insp.totalPages,
              extractionMode,
              batchPagesPerCall,
              req.auth?.email || req.auth?.id || 'admin',
              now,
              now,
            ]
          );

          for (let p = 1; p <= insp.totalPages; p++) {
            deps.dbRun(
              `INSERT OR IGNORE INTO pdf_pages (
                id, pdf_document_id, page_number, width, height, dpi, render_status, extraction_status, created_at, updated_at
              ) VALUES (?, ?, ?, 0, 0, 300, 'pending', 'pending', ?, ?)`,
              [deps.makeId('ppg'), docId, p, now, now]
            );
          }

          deps.persistDbImmediate();
          const job = deps.worker.enqueueDocumentJob({
            documentId: docId,
            jobType: 'FULL_PIPELINE',
            extractionMode,
            createdBy: req.auth?.email || 'admin',
          });
          const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [docId]);
          created.push({ document: doc, job });
        } catch (fileErr: any) {
          try {
            if (fs.existsSync(f.path)) fs.unlinkSync(f.path);
          } catch {
            // ignore
          }
          warnings.push({
            filename: f.originalname,
            reason: fileErr?.message || 'PDF validation failed.',
          });
        }
      }

      if (created.length === 0 && warnings.length > 0) {
        res.status(400).json({
          error: warnings[0].reason,
          warnings,
        });
        return;
      }

      res.status(201).json({
        uploaded: created,
        warnings,
      });
    });
  });

  // List Uploaded PDFs + Latest Job + Summary Stats
  router.get('/documents', deps.requireAdmin, (_req, res) => {
    const docs = deps.dbAll<any>(
      `SELECT d.*,
        (SELECT id FROM extraction_jobs j WHERE j.pdf_document_id = d.id ORDER BY j.created_at DESC LIMIT 1) AS latest_job_id,
        (SELECT status FROM extraction_jobs j WHERE j.pdf_document_id = d.id ORDER BY j.created_at DESC LIMIT 1) AS latest_job_status,
        (SELECT current_stage FROM extraction_jobs j WHERE j.pdf_document_id = d.id ORDER BY j.created_at DESC LIMIT 1) AS current_stage,
        (SELECT current_page FROM extraction_jobs j WHERE j.pdf_document_id = d.id ORDER BY j.created_at DESC LIMIT 1) AS current_page,
        (SELECT COUNT(*) FROM extracted_questions q WHERE q.pdf_document_id = d.id AND q.verification_status = 'APPROVED') AS approved_count
       FROM pdf_documents d
       ORDER BY d.created_at DESC`
    );
    const keyPoolCount = deps.worker.getGeminiKeyPoolCount?.() ?? (deps.getGeminiClient() ? 1 : 0);
    res.json({
      documents: docs,
      worker_busy: deps.worker.isWorkerBusy(),
      gemini_configured: keyPoolCount > 0,
      gemini_keys_count: keyPoolCount,
      gemini_quota_rate_limited: isGeminiQuotaRateLimited(keyPoolCount),
      offline_ocr_available: true,
    });
  });

  // Document Detail + Pages + Jobs
  router.get('/documents/:id', deps.requireAdmin, (req, res) => {
    const id = String(req.params.id || '').trim();
    if (!VALID_ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [id]);
    if (!doc) {
      res.status(404).json({ error: 'PDF document not found.' });
      return;
    }
    const pages = deps.dbAll<any>(
      `SELECT p.*,
        (SELECT COUNT(*) FROM extracted_questions eq WHERE eq.pdf_page_id = p.id) AS extracted_count,
        (SELECT COUNT(*) FROM extracted_questions eq WHERE eq.pdf_page_id = p.id AND eq.verification_status = 'NEEDS_REVIEW') AS review_count
       FROM pdf_pages p
       WHERE p.pdf_document_id = ?
       ORDER BY p.page_number ASC`,
      [id]
    );
    const jobs = deps.dbAll<any>(
      'SELECT * FROM extraction_jobs WHERE pdf_document_id = ? ORDER BY created_at DESC',
      [id]
    );
    const sharedAssets = deps.dbAll<any>(
      `SELECT id, page_number, asset_kind, source_origin, width, height, visual_quality_status
       FROM visual_assets WHERE pdf_document_id = ? AND asset_kind IN ('MAIN_DIAGRAM', 'SUPPORTING_DIAGRAM', 'AI_RECONSTRUCTED')
       ORDER BY page_number ASC, created_at ASC`,
      [id]
    );

    res.json({
      document: doc,
      pages,
      jobs,
      shared_assets: sharedAssets,
      worker_busy: deps.worker.isWorkerBusy(),
    });
  });

  const cleanupDocumentFromStorageAndDb = (doc: any) => {
    const id = String(doc.id);
    deps.worker.markDocDeleted(id);
    const qs = deps.dbAll<{ id: string }>('SELECT id FROM extracted_questions WHERE pdf_document_id = ?', [id]);
    for (const q of qs) {
      deps.dbRun('DELETE FROM answer_evidence WHERE extracted_question_id = ?', [q.id]);
      deps.dbRun('DELETE FROM extracted_question_options WHERE extracted_question_id = ?', [q.id]);
      deps.dbRun('DELETE FROM question_visual_associations WHERE extracted_question_id = ?', [q.id]);
    }
    deps.dbRun('DELETE FROM extracted_questions WHERE pdf_document_id = ?', [id]);
    deps.dbRun('DELETE FROM visual_assets WHERE pdf_document_id = ?', [id]);
    deps.dbRun('DELETE FROM pdf_pages WHERE pdf_document_id = ?', [id]);
    deps.dbRun('DELETE FROM extraction_jobs WHERE pdf_document_id = ?', [id]);
    deps.dbRun('DELETE FROM pdf_documents WHERE id = ?', [id]);

    try {
      if (
        doc.storage_path &&
        fs.existsSync(doc.storage_path) &&
        (isPathInsideDir(doc.storage_path, deps.worker.storeDir) || isPathInsideDir(doc.storage_path, deps.uploadsDir))
      ) {
        fs.unlinkSync(doc.storage_path);
      }
      const docFolder = path.join(deps.worker.storeDir, id);
      if (fs.existsSync(docFolder) && isPathInsideDir(docFolder, deps.worker.storeDir)) {
        fs.rmSync(docFolder, { recursive: true, force: true });
      }
    } catch {
      // ignore disk cleanup errors
    }
  };

  // Delete all failed or cancelled PDF documents cleanly in one click
  router.post('/documents/delete-failed', deps.requireAdmin, (_req, res) => {
    const failedDocs = deps.dbAll<any>(
      "SELECT * FROM pdf_documents WHERE LOWER(COALESCE(status, '')) IN ('failed', 'cancelled')"
    );
    for (const doc of failedDocs) {
      cleanupDocumentFromStorageAndDb(doc);
    }
    deps.persistDbImmediate();
    res.json({ success: true, deleted_count: failedDocs.length });
  });

  // Delete PDF Document & Staging Assets cleanly (never touches already-approved Question Bank rows)
  router.delete('/documents/:id', deps.requireAdmin, (req, res) => {
    const id = String(req.params.id || '').trim();
    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [id]);
    if (!doc) {
      res.status(404).json({ error: 'PDF document not found.' });
      return;
    }
    cleanupDocumentFromStorageAndDb(doc);
    deps.persistDbImmediate();
    res.json({ success: true });
  });

  // Job Cancel / Retry & Page Reprocess
  router.post('/jobs/:jobId/cancel', deps.requireAdmin, (req, res) => {
    try {
      const job = deps.worker.cancelJob(String(req.params.jobId || '').trim());
      res.json({ job });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Failed to cancel job.' });
    }
  });

  router.post('/jobs/:jobId/retry', deps.requireAdmin, (req: AuthedRequest, res) => {
    try {
      const job = deps.worker.retryJob(String(req.params.jobId || '').trim(), req.auth?.email || 'admin');
      res.json({ job });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Failed to retry job.' });
    }
  });

  router.post('/pages/:pageId/reprocess', deps.requireAdmin, async (req, res) => {
    try {
      const highDpi = Boolean(req.body?.high_dpi);
      const rawEngine = String(req.body?.engine || '').trim().toLowerCase();
      const engineOverride: VisualExtractionMode | undefined =
        rawEngine === 'offline_ocr' || rawEngine === 'hybrid_auto' || rawEngine === 'ai_batch' || rawEngine === 'standard'
          ? (rawEngine as VisualExtractionMode)
          : undefined;
      const result = await deps.worker.reprocessSinglePage(String(req.params.pageId || '').trim(), {
        highDpi,
        engineOverride,
      });
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Failed to reprocess page.' });
    }
  });

  // Re-run or Recover Document using Hybrid / Offline OCR / Batch AI Engine
  router.post('/documents/:id/reprocess-mode', deps.requireAdmin, (req: AuthedRequest, res) => {
    try {
      const docId = String(req.params.id || '').trim();
      const rawMode = String(req.body?.extraction_mode || 'hybrid_auto').trim().toLowerCase();
      const extractionMode: VisualExtractionMode =
        rawMode === 'offline_ocr' || rawMode === 'hybrid_auto' || rawMode === 'ai_batch' || rawMode === 'standard' || rawMode === 'manual_render'
          ? (rawMode as VisualExtractionMode)
          : 'hybrid_auto';
      const batchPagesPerCall = Math.max(1, Math.min(5, Number(req.body?.batch_pages_per_call || 4) || 4));
      const onlyIncomplete = Boolean(req.body?.only_incomplete);

      if (!deps.worker.reprocessDocumentInMode) {
        res.status(501).json({ error: 'Mode reprocessing worker method not configured.' });
        return;
      }
      const job = deps.worker.reprocessDocumentInMode({
        documentId: docId,
        extractionMode,
        batchPagesPerCall,
        onlyIncomplete,
        createdBy: req.auth?.email || 'admin',
      });
      res.json({ success: true, job });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Failed to switch extraction mode.' });
    }
  });

  // Retry All Failed / Cancelled Pages on a Document
  router.post('/documents/:id/retry-failed-pages', deps.requireAdmin, (req: AuthedRequest, res) => {
    try {
      const docId = String(req.params.id || '').trim();
      if (!deps.worker.retryFailedDocumentPages) {
        res.status(501).json({ error: 'Retry failed pages worker method not configured.' });
        return;
      }
      const job = deps.worker.retryFailedDocumentPages(docId, req.auth?.email || 'admin');
      res.json({ success: true, job });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Failed to retry failed pages.' });
    }
  });

  // Update PDF Document Exam / Year / Shift / Pattern Metadata (and sync questions)
  router.put('/documents/:id/metadata', deps.requireAdmin, (req, res) => {
    const docId = String(req.params.id || '').trim();
    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [docId]);
    if (!doc) {
      res.status(404).json({ error: 'PDF document not found.' });
      return;
    }

    const b = req.body || {};
    const now = new Date().toISOString();
    const nextExamName = b.exam_name !== undefined ? (String(b.exam_name).trim() || null) : doc.exam_name;
    const nextExamYear = b.exam_year !== undefined ? (String(b.exam_year).trim() || null) : doc.exam_year;
    const nextShift = b.shift !== undefined ? (String(b.shift).trim() || null) : doc.shift;
    const nextPatternId =
      b.exam_pattern_id !== undefined ? (String(b.exam_pattern_id).trim() || null) : doc.exam_pattern_id;

    deps.dbRun(
      `UPDATE pdf_documents SET exam_name = ?, exam_year = ?, shift = ?, exam_pattern_id = ?, updated_at = ? WHERE id = ?`,
      [nextExamName, nextExamYear, nextShift, nextPatternId, now, docId]
    );

    if (b.sync_questions !== false) {
      deps.dbRun(
        `UPDATE extracted_questions SET exam_name = ?, exam_year = ?, shift = ?, updated_at = ? WHERE pdf_document_id = ?`,
        [nextExamName, nextExamYear, nextShift, now, docId]
      );
    }

    deps.persistDbImmediate();
    const updatedDoc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [docId]);
    res.json({ success: true, document: updatedDoc });
  });

  // Manual Region Extract on a Failed / Dense / Multi-Question Page (supports AI, Offline OCR, Replace & Insert Position)
  router.post('/pages/:pageId/extract-region', deps.requireAdmin, async (req, res) => {
    try {
      const pageId = String(req.params.pageId || '').trim();
      const bbox = clampNormBox(req.body?.bbox);
      if (!bbox) {
        res.status(400).json({ error: 'Valid bounding box coordinates [ymin, xmin, ymax, xmax] are required.' });
        return;
      }
      if (!deps.worker.reprocessPageRegion) {
        res.status(501).json({ error: 'Region extraction worker method not configured.' });
        return;
      }
      const rawEngine = String(req.body?.engine || 'auto').trim().toLowerCase();
      const engine: 'auto' | 'ai' | 'offline_ocr' =
        rawEngine === 'ai' || rawEngine === 'offline_ocr' ? rawEngine : 'auto';

      const result = await deps.worker.reprocessPageRegion(pageId, bbox, {
        engine,
        replaceQuestionId: req.body?.replace_question_id ? String(req.body.replace_question_id).trim() : null,
        insertAfterQuestionId: req.body?.insert_after_question_id
          ? String(req.body.insert_after_question_id).trim()
          : null,
        questionNumberOverride: req.body?.question_number_override
          ? String(req.body.question_number_override).trim()
          : null,
      });
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Region extraction failed.' });
    }
  });

  // Free Instant OCR Preview on a User-Cropped Region Box (no DB insert, fills manual form cleanly)
  router.post('/pages/:pageId/ocr-preview-region', deps.requireAdmin, async (req, res) => {
    try {
      const pageId = String(req.params.pageId || '').trim();
      const bbox = clampNormBox(req.body?.bbox);
      if (!bbox) {
        res.status(400).json({ error: 'Valid bounding box coordinates [ymin, xmin, ymax, xmax] are required.' });
        return;
      }
      if (!deps.worker.ocrPreviewPageRegion) {
        res.status(501).json({ error: 'Region OCR preview not configured.' });
        return;
      }
      const rawLang = String(req.body?.langs || 'eng').trim();
      const safeLangs = ['eng', 'hin', 'eng+hin'].includes(rawLang) ? rawLang : 'eng';
      const preview = await deps.worker.ocrPreviewPageRegion(pageId, bbox, safeLangs);
      res.json({ success: true, ...preview });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Region OCR preview failed.' });
    }
  });

  // Free Instant Offline OCR Preview from any Uploaded Image/Screenshot File (Zero AI)
  router.post('/ocr-preview-image', deps.requireAdmin, (req, res) => {
    imageUpload.single('image')(req, res, async (err: any) => {
      if (err) {
        res.status(400).json({ error: err?.message || 'Invalid image upload.' });
        return;
      }
      if (!req.file?.buffer) {
        res.status(400).json({ error: 'Image file is required.' });
        return;
      }
      const tmpDir = path.join(deps.worker.storeDir, '_tmp_ocr');
      if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
      const tmpPath = path.join(tmpDir, `tmp_img_${deps.makeId('ocr')}.png`);
      try {
        const cleanBuf = await sharp(req.file.buffer)
          .flatten({ background: '#ffffff' })
          .normalize()
          .sharpen({ sigma: 1.05 })
          .png({ compressionLevel: 3 })
          .toBuffer();
        fs.writeFileSync(tmpPath, cleanBuf);
        const rawLang = String(req.body?.langs || 'eng').trim();
        const safeLangs = ['eng', 'hin', 'eng+hin'].includes(rawLang) ? rawLang : 'eng';
        const ocrRes = await extractVisualQuestionsOffline({
          pageImagePath: tmpPath,
          enhancedImageBuffer: cleanBuf,
          pageNumber: 1,
          dataDir: deps.dataDir,
          langs: safeLangs,
          isSingleRegionCrop: true,
        });
        const firstQ = ocrRes.questions[0] || null;
        const optMap: Record<'A' | 'B' | 'C' | 'D', string> = { A: '', B: '', C: '', D: '' };
        if (firstQ) {
          for (const o of firstQ.options) {
            optMap[o.option_key] = o.text_en || o.text_hi || '';
          }
        }
        res.json({
          success: true,
          raw_text: ocrRes.raw_page_text || '',
          question_number_raw: firstQ?.question_number_raw || '',
          question_en: firstQ?.question_en || (firstQ ? '' : ocrRes.raw_page_text || ''),
          question_hi: firstQ?.question_hi || '',
          options: optMap,
          correct_option: firstQ?.response_sheet_evidence?.green_tick_option || firstQ?.printed_answer_key || '',
          subject_name: firstQ?.subject_name || '',
        });
      } catch (ocrErr: any) {
        res.status(400).json({ error: ocrErr?.message || 'Offline OCR failed on image.' });
      } finally {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
      }
    });
  });

  // Translate Draft Question + Options A-D + Explanation (Works Before Saving a New Question)
  router.post('/translate-draft', deps.requireAdmin, async (req, res) => {
    const b = req.body || {};
    const targetLang: 'hi' | 'en' = b.target_language === 'en' ? 'en' : 'hi';
    const questionText = String(b.question_text || '').trim();
    if (!questionText) {
      res.status(400).json({ error: 'Question text is required to translate.' });
      return;
    }
    const optsIn: Array<{ key: string; text: string }> = Array.isArray(b.options) ? b.options : [];
    try {
      const translated = await translateBilingualQuestionFields({
        getGeminiClient: deps.getGeminiClient,
        getGeminiClients: deps.getGeminiClients,
        targetLang,
        questionText,
        options: ['A', 'B', 'C', 'D'].map((k) => {
          const found = optsIn.find((o) => String(o.key || '').toUpperCase() === k);
          return { key: k, text: String(found?.text || '').trim() };
        }),
        explanation: String(b.explanation || '').trim(),
      });
      res.json({ success: true, ...translated });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Translation failed.' });
    }
  });

  // Manual Question Entry Directly on a Page (supports insertion position, Q.No override, Diagram + Question Stem Crop + Option Crops)
  router.post('/pages/:pageId/manual-question', deps.requireAdmin, async (req, res) => {
    try {
      const pageId = String(req.params.pageId || '').trim();
      const pageRow = deps.dbGet<any>('SELECT * FROM pdf_pages WHERE id = ?', [pageId]);
      if (!pageRow) {
        res.status(404).json({ error: 'PDF page not found.' });
        return;
      }
      const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [pageRow.pdf_document_id]);
      if (!doc) {
        res.status(404).json({ error: 'PDF document not found.' });
        return;
      }

      const b = req.body || {};
      const qEn = String(b.question_en || '').trim();
      const qHi = String(b.question_hi || '').trim();
      const questionTextBox = clampNormBox(b.question_text_bbox);
      const diagramBoxInput = clampNormBox(b.main_diagram_bbox);
      const optionBoxes = {
        A: clampNormBox(b.option_a_bbox),
        B: clampNormBox(b.option_b_bbox),
        C: clampNormBox(b.option_c_bbox),
        D: clampNormBox(b.option_d_bbox),
      };
      const hasAnyOptionCrop = Boolean(optionBoxes.A || optionBoxes.B || optionBoxes.C || optionBoxes.D);
      const hasPendingUpload = Boolean(b.has_pending_image_uploads);
      if (!qEn && !qHi && !questionTextBox && !diagramBoxInput && !hasAnyOptionCrop && !hasPendingUpload) {
        res.status(400).json({ error: 'Question text (English or Hindi) or at least one cropped box / uploaded image is required.' });
        return;
      }

      const now = new Date().toISOString();
      const qId = deps.makeId('vq');

      const insertAfter = String(b.insert_after_question_id || 'END').trim();
      let nextSort: number;
      if (insertAfter === 'START') {
        deps.dbRun('UPDATE extracted_questions SET sort_order = sort_order + 1 WHERE pdf_page_id = ?', [pageId]);
        nextSort = 1;
      } else if (insertAfter && insertAfter !== 'END') {
        const anchorQ = deps.dbGet<any>(
          'SELECT sort_order FROM extracted_questions WHERE id = ? AND pdf_page_id = ?',
          [insertAfter, pageId]
        );
        if (anchorQ) {
          nextSort = Number(anchorQ.sort_order || 0) + 1;
          deps.dbRun(
            'UPDATE extracted_questions SET sort_order = sort_order + 1 WHERE pdf_page_id = ? AND sort_order >= ?',
            [pageId, nextSort]
          );
        } else {
          nextSort =
            Number(
              deps.dbGet<{ m: number }>(
                'SELECT COALESCE(MAX(sort_order), 0) AS m FROM extracted_questions WHERE pdf_page_id = ?',
                [pageId]
              )?.m || 0
            ) + 1;
        }
      } else {
        nextSort =
          Number(
            deps.dbGet<{ m: number }>(
              'SELECT COALESCE(MAX(sort_order), 0) AS m FROM extracted_questions WHERE pdf_page_id = ?',
              [pageId]
            )?.m || 0
          ) + 1;
      }

      const qNumRaw = String(b.question_number_raw || `Q.${nextSort}`).trim();
      const correctOpt = ['A', 'B', 'C', 'D'].includes(String(b.correct_option || '').trim().toUpperCase())
        ? String(b.correct_option).trim().toUpperCase()
        : null;
      const diffRaw = String(b.difficulty || 'medium').trim().toLowerCase();
      const difficulty = diffRaw === 'easy' || diffRaw === 'hard' ? diffRaw : 'medium';

      const optsIn: Array<{ option_key: 'A' | 'B' | 'C' | 'D'; text_en?: string; text_hi?: string }> =
        Array.isArray(b.options) ? b.options : [];
      const optRows = (['A', 'B', 'C', 'D'] as const).map((k, idx) => {
        const found = optsIn.find((o) => String(o.option_key || '').toUpperCase() === k);
        return {
          option_key: k,
          option_index: idx + 1,
          text_en: String(found?.text_en || '').trim(),
          text_hi: String(found?.text_hi || '').trim(),
        };
      });

      const diagramBox = clampNormBox(b.main_diagram_bbox);
      const actualDims =
        pageRow.image_path && fs.existsSync(pageRow.image_path)
          ? await getImageFileDimensions(pageRow.image_path)
          : null;
      const pageWidth = actualDims?.width || Number(pageRow.width || 0);
      const pageHeight = actualDims?.height || Number(pageRow.height || 0);
      const cropsDir = path.join(deps.worker.storeDir, doc.id, 'crops');
      if (!fs.existsSync(cropsDir)) fs.mkdirSync(cropsDir, { recursive: true });

      let hasDiagram = 0;
      if (diagramBox && pageRow.image_path && fs.existsSync(pageRow.image_path) && pageWidth > 0 && pageHeight > 0) {
        const assetId = deps.makeId('va');
        const outPath = path.join(cropsDir, `${assetId}_manual_entry.png`);
        const crop = await cropRegionFromPageImage({
          pageImagePath: pageRow.image_path,
          pageWidth,
          pageHeight,
          bbox: diagramBox,
          outputPath: outPath,
          padPx: 4,
          cleanPeripheralResponseMarks: true,
        });
        deps.dbRun(
          `INSERT INTO visual_assets (
            id, pdf_document_id, pdf_page_id, page_number, asset_kind, source_origin,
            file_path, width, height, bbox_json, visual_quality_status, is_cleaned, sha256, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'MAIN_DIAGRAM', 'MANUAL_RECROP', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            assetId,
            doc.id,
            pageRow.id,
            pageRow.page_number,
            crop.filePath,
            crop.width,
            crop.height,
            JSON.stringify(diagramBox),
            crop.visualQualityStatus,
            crop.isCleaned ? 1 : 0,
            crop.sha256,
            now,
            now,
          ]
        );
        deps.dbRun(
          `INSERT INTO question_visual_associations (
            id, extracted_question_id, visual_asset_id, role, display_order, is_shared, caption, created_at, updated_at
          ) VALUES (?, ?, ?, 'MAIN_DIAGRAM', 0, 0, 'Manually extracted diagram', ?, ?)`,
          [deps.makeId('qva'), qId, assetId, now, now]
        );
        hasDiagram = 1;
      }

      if (questionTextBox && pageRow.image_path && fs.existsSync(pageRow.image_path) && pageWidth > 0 && pageHeight > 0) {
        const assetId = deps.makeId('va');
        const outPath = path.join(cropsDir, `${assetId}_manual_qcrop.png`);
        const crop = await cropRegionFromPageImage({
          pageImagePath: pageRow.image_path,
          pageWidth,
          pageHeight,
          bbox: questionTextBox,
          outputPath: outPath,
          padPx: 4,
          cleanPeripheralResponseMarks: true,
        });
        deps.dbRun(
          `INSERT INTO visual_assets (
            id, pdf_document_id, pdf_page_id, page_number, asset_kind, source_origin,
            file_path, width, height, bbox_json, visual_quality_status, is_cleaned, sha256, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'QUESTION_TEXT_CROP', 'MANUAL_RECROP', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            assetId,
            doc.id,
            pageRow.id,
            pageRow.page_number,
            crop.filePath,
            crop.width,
            crop.height,
            JSON.stringify(questionTextBox),
            crop.visualQualityStatus,
            crop.isCleaned ? 1 : 0,
            crop.sha256,
            now,
            now,
          ]
        );
        deps.dbRun(
          `INSERT INTO question_visual_associations (
            id, extracted_question_id, visual_asset_id, role, display_order, is_shared, caption, created_at, updated_at
          ) VALUES (?, ?, ?, 'QUESTION_TEXT_CROP', 1, 0, 'Manual question crop', ?, ?)`,
          [deps.makeId('qva'), qId, assetId, now, now]
        );
        hasDiagram = 1;
      }

      const optionAssetIds: Record<'A' | 'B' | 'C' | 'D', string | null> = {
        A: null,
        B: null,
        C: null,
        D: null,
      };
      const optKeysList = ['A', 'B', 'C', 'D'] as const;
      for (let oi = 0; oi < optKeysList.length; oi++) {
        const ok = optKeysList[oi];
        const oBox = optionBoxes[ok];
        if (!oBox || !pageRow.image_path || !fs.existsSync(pageRow.image_path) || pageWidth <= 0 || pageHeight <= 0) {
          continue;
        }
        const assetId = deps.makeId('va');
        const outPath = path.join(cropsDir, `${assetId}_manual_opt_${ok}.png`);
        const crop = await cropRegionFromPageImage({
          pageImagePath: pageRow.image_path,
          pageWidth,
          pageHeight,
          bbox: oBox,
          outputPath: outPath,
          padPx: 4,
          cleanPeripheralResponseMarks: true,
        });
        deps.dbRun(
          `INSERT INTO visual_assets (
            id, pdf_document_id, pdf_page_id, page_number, asset_kind, source_origin,
            file_path, width, height, bbox_json, visual_quality_status, is_cleaned, sha256, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'MANUAL_RECROP', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            assetId,
            doc.id,
            pageRow.id,
            pageRow.page_number,
            `OPTION_${oi + 1}`,
            crop.filePath,
            crop.width,
            crop.height,
            JSON.stringify(oBox),
            crop.visualQualityStatus,
            crop.isCleaned ? 1 : 0,
            crop.sha256,
            now,
            now,
          ]
        );
        deps.dbRun(
          `INSERT INTO question_visual_associations (
            id, extracted_question_id, visual_asset_id, role, display_order, is_shared, caption, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
          [deps.makeId('qva'), qId, assetId, `OPTION_${ok}`, 11 + oi, `Manual Option ${ok} crop`, now, now]
        );
        optionAssetIds[ok] = assetId;
        hasDiagram = 1;
      }

      const detectedLang = qEn && qHi ? 'bilingual' : qHi ? 'hi' : 'en';
      const transStatus = qEn && qHi ? 'ADMIN_EDITED' : qHi ? 'HI_ONLY' : 'EN_ONLY';
      const finalQEn = qEn || (!qHi && (questionTextBox || diagramBox) ? `[Image Question ${qNumRaw}]` : '');
      const contentHash = computeQuestionContentHash({
        questionEn: finalQEn,
        questionHi: qHi,
        options: optRows,
      });

      deps.dbRun(
        `INSERT INTO extracted_questions (
          id, pdf_document_id, pdf_page_id, page_number, question_number_raw, sort_order,
          source_block_bbox_json,
          question_en, question_hi, question_text_raw, detected_language, translation_status,
          correct_option, explanation_en, explanation_hi, subject_name, topic_name, difficulty,
          exam_name, exam_year, shift, has_diagram, is_response_sheet_cleaned, cleaning_notes,
          confidence_score, verification_status, content_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'Manual Page Entry', 1.0, ?, ?, ?, ?)`,
        [
          qId,
          doc.id,
          pageRow.id,
          pageRow.page_number,
          qNumRaw,
          nextSort,
          questionTextBox ? JSON.stringify(questionTextBox) : diagramBox ? JSON.stringify(diagramBox) : null,
          finalQEn,
          qHi,
          finalQEn || qHi,
          detectedLang,
          transStatus,
          correctOpt,
          String(b.explanation_en || '').trim() || null,
          String(b.explanation_hi || '').trim() || null,
          String(b.subject_name || '').trim() || null,
          String(b.topic_name || '').trim() || null,
          difficulty,
          b.exam_name !== undefined ? (String(b.exam_name).trim() || null) : doc.exam_name || null,
          b.exam_year !== undefined ? (String(b.exam_year).trim() || null) : doc.exam_year || null,
          b.shift !== undefined ? (String(b.shift).trim() || null) : doc.shift || null,
          hasDiagram || b.has_diagram === true ? 1 : 0,
          correctOpt ? 'EXTRACTED' : 'NEEDS_REVIEW',
          contentHash,
          now,
          now,
        ]
      );

      for (const opt of optRows) {
        const optAssetId = optionAssetIds[opt.option_key];
        const optBox = optionBoxes[opt.option_key];
        deps.dbRun(
          `INSERT INTO extracted_question_options (
            id, extracted_question_id, option_key, option_index, text_en, text_hi,
            has_image, visual_asset_id, bbox_json, is_cleaned, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          [
            deps.makeId('eqo'),
            qId,
            opt.option_key,
            opt.option_index,
            opt.text_en,
            opt.text_hi,
            optAssetId ? 1 : 0,
            optAssetId,
            optBox ? JSON.stringify(optBox) : null,
            now,
            now,
          ]
        );
      }

      deps.dbRun(
        `INSERT INTO answer_evidence (
          id, extracted_question_id, chosen_option, green_tick_detected, red_cross_detected,
          evidence_snippet, confidence, verification_status, created_at, updated_at
        ) VALUES (?, ?, NULL, 0, 0, 'Manually entered by Admin', 1.0, ?, ?, ?)`,
        [deps.makeId('aev'), qId, correctOpt ? 'CONFIRMED' : 'NEEDS_REVIEW', now, now]
      );

      const pageTotal = Number(
        deps.dbGet<{ c: number }>('SELECT COUNT(*) AS c FROM extracted_questions WHERE pdf_page_id = ?', [pageId])?.c || 1
      );
      deps.dbRun(
        `UPDATE pdf_pages SET extraction_status = 'completed', detected_blocks_count = ?, last_error = NULL, updated_at = ? WHERE id = ?`,
        [pageTotal, now, pageId]
      );

      deps.worker.syncDocumentMetrics(doc.id);
      deps.persistDbImmediate();

      const hydrated = hydrateQuestionRecord(
        deps,
        deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId])
      );
      res.status(201).json({ question: hydrated });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Failed to save manual question.' });
    }
  });

  // Match Printed Answer-Key Tables Across All Pages of Document
  router.post('/documents/:id/apply-answer-keys', deps.requireAdmin, (req, res) => {
    const docId = String(req.params.id || '').trim();
    const doc = deps.dbGet<any>('SELECT id FROM pdf_documents WHERE id = ?', [docId]);
    if (!doc) {
      res.status(404).json({ error: 'PDF document not found.' });
      return;
    }
    const result = deps.worker.applyDocumentAnswerKeys(docId);
    res.json({ success: true, ...result });
  });

  // Batch Translate All Missing Hindi / English Questions Across Document
  router.post('/documents/:id/translate-all', deps.requireAdmin, async (req, res) => {
    if (!deps.getGeminiClient()) {
      res.status(400).json({ error: 'GEMINI_API_KEY is required on the server for batch translation.' });
      return;
    }
    const docId = String(req.params.id || '').trim();
    const doc = deps.dbGet<any>('SELECT id FROM pdf_documents WHERE id = ?', [docId]);
    if (!doc) {
      res.status(404).json({ error: 'PDF document not found.' });
      return;
    }
    try {
      const result = await deps.worker.translateDocumentMissingQuestions(docId);
      deps.worker.syncDocumentMetrics(docId);
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Batch translation failed.' });
    }
  });

  // List Extracted Questions for a PDF Document (hydrated with options, visuals & answer evidence)
  router.get('/documents/:id/questions', deps.requireAdmin, (req, res) => {
    const docId = String(req.params.id || '').trim();
    const pageNumber = Number(req.query.page_number || 0);
    const status = String(req.query.verification_status || '').trim().toUpperCase();
    const hasDiagram = String(req.query.has_diagram || '').trim();
    const search = String(req.query.search || '').trim().toLowerCase();

    const clauses: string[] = ['pdf_document_id = ?'];
    const params: any[] = [docId];

    if (pageNumber > 0) {
      clauses.push('page_number = ?');
      params.push(pageNumber);
    }
    if (status && status !== 'ALL') {
      clauses.push('verification_status = ?');
      params.push(status);
    }
    if (hasDiagram === '1' || hasDiagram === 'true') {
      clauses.push('has_diagram = 1');
    }
    if (search) {
      const like = `%${search}%`;
      clauses.push(
        '(LOWER(COALESCE(question_en, "")) LIKE ? OR LOWER(COALESCE(question_hi, "")) LIKE ? OR LOWER(COALESCE(question_number_raw, "")) LIKE ? OR LOWER(COALESCE(subject_name, "")) LIKE ?)'
      );
      params.push(like, like, like, like);
    }

    const rows = deps.dbAll<any>(
      `SELECT * FROM extracted_questions WHERE ${clauses.join(' AND ')} ORDER BY page_number ASC, sort_order ASC`,
      params
    );
    const questions = rows.map((q) => hydrateQuestionRecord(deps, q));
    res.json({ questions });
  });

  // Update Extracted Question & Bilingual Options / Answer / Notes
  router.put('/questions/:id', deps.requireAdmin, (req, res) => {
    const qId = String(req.params.id || '').trim();
    const existing = deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId]);
    if (!existing) {
      res.status(404).json({ error: 'Extracted question not found.' });
      return;
    }

    const b = req.body || {};
    const now = new Date().toISOString();
    const qEn = b.question_en !== undefined ? String(b.question_en).trim() : existing.question_en;
    const qHi = b.question_hi !== undefined ? String(b.question_hi).trim() : existing.question_hi;
    const correctOpt =
      b.correct_option !== undefined
        ? ['A', 'B', 'C', 'D'].includes(String(b.correct_option).trim().toUpperCase())
          ? String(b.correct_option).trim().toUpperCase()
          : null
        : existing.correct_option;

    const verStatus =
      b.verification_status && ['EXTRACTED', 'NEEDS_REVIEW', 'APPROVED', 'REJECTED'].includes(String(b.verification_status).toUpperCase())
        ? String(b.verification_status).toUpperCase()
        : existing.verification_status;

    const textEdited =
      qEn !== String(existing.question_en || '').trim() ||
      qHi !== String(existing.question_hi || '').trim();
    const transStatus =
      b.translation_status ||
      (textEdited && qEn && qHi ? 'ADMIN_EDITED' : existing.translation_status);

    const qNumRaw =
      b.question_number_raw !== undefined && String(b.question_number_raw).trim()
        ? String(b.question_number_raw).trim()
        : existing.question_number_raw;
    const sortOrder =
      b.sort_order !== undefined && Number.isFinite(Number(b.sort_order))
        ? Math.max(1, Math.round(Number(b.sort_order)))
        : existing.sort_order;

    deps.dbRun(
      `UPDATE extracted_questions SET
        question_number_raw = ?,
        sort_order = ?,
        question_en = ?, question_hi = ?,
        question_text_raw = ?,
        detected_language = ?,
        translation_status = ?,
        correct_option = ?,
        explanation_en = ?,
        explanation_hi = ?,
        subject_name = ?,
        topic_name = ?,
        difficulty = ?,
        exam_name = ?,
        exam_year = ?,
        shift = ?,
        has_diagram = ?,
        verification_status = ?,
        verification_notes = ?,
        updated_at = ?
       WHERE id = ?`,
      [
        qNumRaw,
        sortOrder,
        qEn,
        qHi,
        qEn || qHi || existing.question_text_raw,
        qEn && qHi ? 'bilingual' : qHi ? 'hi' : 'en',
        transStatus,
        correctOpt,
        b.explanation_en !== undefined ? String(b.explanation_en).trim() : existing.explanation_en,
        b.explanation_hi !== undefined ? String(b.explanation_hi).trim() : existing.explanation_hi,
        b.subject_name !== undefined ? String(b.subject_name).trim() : existing.subject_name,
        b.topic_name !== undefined ? String(b.topic_name).trim() : existing.topic_name,
        ['easy', 'medium', 'hard'].includes(String(b.difficulty)) ? String(b.difficulty) : existing.difficulty,
        b.exam_name !== undefined ? (String(b.exam_name).trim() || null) : existing.exam_name,
        b.exam_year !== undefined ? (String(b.exam_year).trim() || null) : existing.exam_year,
        b.shift !== undefined ? (String(b.shift).trim() || null) : existing.shift,
        b.has_diagram !== undefined ? (b.has_diagram ? 1 : 0) : existing.has_diagram,
        verStatus,
        b.verification_notes !== undefined ? String(b.verification_notes).trim() : existing.verification_notes,
        now,
        qId,
      ]
    );

    if (Array.isArray(b.options)) {
      for (const o of b.options) {
        const key = String(o.option_key || '').trim().toUpperCase();
        if (!['A', 'B', 'C', 'D'].includes(key)) continue;
        deps.dbRun(
          `UPDATE extracted_question_options SET text_en = ?, text_hi = ?, updated_at = ?
           WHERE extracted_question_id = ? AND option_key = ?`,
          [String(o.text_en || '').trim(), String(o.text_hi || '').trim(), now, qId, key]
        );
      }
    }

    const updatedOpts = deps.dbAll<any>(
      'SELECT text_en, text_hi FROM extracted_question_options WHERE extracted_question_id = ? ORDER BY option_index ASC',
      [qId]
    );
    const newHash = computeQuestionContentHash({
      questionEn: qEn,
      questionHi: qHi,
      options: updatedOpts,
    });
    deps.dbRun('UPDATE extracted_questions SET content_hash = ? WHERE id = ?', [newHash, qId]);

    deps.worker.syncDocumentMetrics(existing.pdf_document_id);
    deps.persistDbImmediate();
    const hydrated = hydrateQuestionRecord(
      deps,
      deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId])
    );
    res.json({ question: hydrated });
  });

  // Delete an Extracted Question Staging Entry Cleanly (e.g., merged/duplicate/unwanted block)
  router.delete('/questions/:id', deps.requireAdmin, (req, res) => {
    const qId = String(req.params.id || '').trim();
    const existing = deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId]);
    if (!existing) {
      res.status(404).json({ error: 'Extracted question not found.' });
      return;
    }
    deps.dbRun('DELETE FROM answer_evidence WHERE extracted_question_id = ?', [qId]);
    deps.dbRun('DELETE FROM extracted_question_options WHERE extracted_question_id = ?', [qId]);
    deps.dbRun('DELETE FROM question_visual_associations WHERE extracted_question_id = ?', [qId]);
    deps.dbRun('DELETE FROM extracted_questions WHERE id = ?', [qId]);

    const pageCount = Number(
      deps.dbGet<{ c: number }>('SELECT COUNT(*) AS c FROM extracted_questions WHERE pdf_page_id = ?', [
        existing.pdf_page_id,
      ])?.c || 0
    );
    deps.dbRun('UPDATE pdf_pages SET detected_blocks_count = ?, updated_at = ? WHERE id = ?', [
      pageCount,
      new Date().toISOString(),
      existing.pdf_page_id,
    ]);
    deps.worker.syncDocumentMetrics(existing.pdf_document_id);
    deps.persistDbImmediate();
    res.json({ success: true });
  });

  // Reorder Questions Within a Page/Document OR Auto-Renumber Sequentially (Fixes Q.2 -> Q.4 gaps!)
  router.post('/documents/:id/reorder-questions', deps.requireAdmin, (req, res) => {
    const docId = String(req.params.id || '').trim();
    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [docId]);
    if (!doc) {
      res.status(404).json({ error: 'PDF document not found.' });
      return;
    }

    const b = req.body || {};
    const action = String(b.action || '').trim().toLowerCase();
    const now = new Date().toISOString();

    if (action === 'auto_renumber') {
      const prefix = b.prefix !== undefined ? String(b.prefix) : 'Q.';
      let num = Math.max(1, Number(b.start_number || 1) || 1);
      const allQs = deps.dbAll<any>(
        `SELECT id, verification_status FROM extracted_questions
         WHERE pdf_document_id = ?
         ORDER BY page_number ASC, sort_order ASC, created_at ASC`,
        [docId]
      );
      let updatedCount = 0;
      const pageSortMap = new Map<string, number>();
      const fullRows = deps.dbAll<any>(
        `SELECT id, pdf_page_id, verification_status FROM extracted_questions
         WHERE pdf_document_id = ?
         ORDER BY page_number ASC, sort_order ASC, created_at ASC`,
        [docId]
      );
      void allQs;
      for (const q of fullRows) {
        const nextPageOrder = (pageSortMap.get(q.pdf_page_id) || 0) + 1;
        pageSortMap.set(q.pdf_page_id, nextPageOrder);
        if (q.verification_status === 'REJECTED') {
          deps.dbRun('UPDATE extracted_questions SET sort_order = ?, updated_at = ? WHERE id = ?', [
            nextPageOrder,
            now,
            q.id,
          ]);
          continue;
        }
        deps.dbRun(
          'UPDATE extracted_questions SET question_number_raw = ?, sort_order = ?, updated_at = ? WHERE id = ?',
          [`${prefix}${num}`, nextPageOrder, now, q.id]
        );
        num++;
        updatedCount++;
      }
      deps.persistDbImmediate();
      const updated = deps
        .dbAll<any>('SELECT * FROM extracted_questions WHERE pdf_document_id = ? ORDER BY page_number ASC, sort_order ASC', [
          docId,
        ])
        .map((q) => hydrateQuestionRecord(deps, q));
      res.json({ success: true, updated_count: updatedCount, questions: updated });
      return;
    }

    if (action === 'move') {
      const qId = String(b.question_id || '').trim();
      const dir = String(b.direction || 'up').toLowerCase() === 'down' ? 'down' : 'up';
      const target = deps.dbGet<any>(
        'SELECT * FROM extracted_questions WHERE id = ? AND pdf_document_id = ?',
        [qId, docId]
      );
      if (!target) {
        res.status(404).json({ error: 'Question not found.' });
        return;
      }

      const pageQs = deps.dbAll<any>(
        'SELECT id, sort_order FROM extracted_questions WHERE pdf_page_id = ? ORDER BY sort_order ASC, created_at ASC',
        [target.pdf_page_id]
      );
      const idx = pageQs.findIndex((q) => q.id === qId);
      const swapIdx = dir === 'up' ? idx - 1 : idx + 1;
      if (idx >= 0 && swapIdx >= 0 && swapIdx < pageQs.length) {
        const reordered = [...pageQs];
        const [moved] = reordered.splice(idx, 1);
        reordered.splice(swapIdx, 0, moved);
        reordered.forEach((item, i) => {
          deps.dbRun('UPDATE extracted_questions SET sort_order = ?, updated_at = ? WHERE id = ?', [
            i + 1,
            now,
            item.id,
          ]);
        });
        deps.persistDbImmediate();
      }
      const updated = deps
        .dbAll<any>('SELECT * FROM extracted_questions WHERE pdf_document_id = ? ORDER BY page_number ASC, sort_order ASC', [
          docId,
        ])
        .map((q) => hydrateQuestionRecord(deps, q));
      res.json({ success: true, questions: updated });
      return;
    }

    if (Array.isArray(b.updates)) {
      for (const u of b.updates) {
        if (!u?.id) continue;
        const fields: string[] = [];
        const vals: any[] = [];
        if (u.question_number_raw !== undefined) {
          fields.push('question_number_raw = ?');
          vals.push(String(u.question_number_raw).trim());
        }
        if (u.sort_order !== undefined && Number.isFinite(Number(u.sort_order))) {
          fields.push('sort_order = ?');
          vals.push(Math.max(1, Math.round(Number(u.sort_order))));
        }
        if (fields.length > 0) {
          fields.push('updated_at = ?');
          vals.push(now, String(u.id), docId);
          deps.dbRun(
            `UPDATE extracted_questions SET ${fields.join(', ')} WHERE id = ? AND pdf_document_id = ?`,
            vals
          );
        }
      }
      deps.persistDbImmediate();
      const updated = deps
        .dbAll<any>('SELECT * FROM extracted_questions WHERE pdf_document_id = ? ORDER BY page_number ASC, sort_order ASC', [
          docId,
        ])
        .map((q) => hydrateQuestionRecord(deps, q));
      res.json({ success: true, questions: updated });
      return;
    }

    res.status(400).json({ error: 'Invalid reorder action supplied.' });
  });

  // Translate Missing EN/HI Explicitly Flagged AI_TRANSLATED
  router.post('/questions/:id/translate', deps.requireAdmin, async (req, res) => {
    const qId = String(req.params.id || '').trim();
    const existing = deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId]);
    if (!existing) {
      res.status(404).json({ error: 'Extracted question not found.' });
      return;
    }

    const targetLang: 'hi' | 'en' =
      req.body?.target_language === 'en' || (!existing.question_en && existing.question_hi)
        ? 'en'
        : 'hi';
    const sourceQuestion = targetLang === 'hi' ? existing.question_en : existing.question_hi;
    if (!sourceQuestion) {
      res.status(400).json({ error: 'Source language question text is empty.' });
      return;
    }

    const opts = deps.dbAll<any>(
      'SELECT * FROM extracted_question_options WHERE extracted_question_id = ? ORDER BY option_index ASC',
      [qId]
    );

    try {
      const translated = await translateBilingualQuestionFields({
        getGeminiClient: deps.getGeminiClient,
        getGeminiClients: deps.getGeminiClients,
        targetLang,
        questionText: sourceQuestion,
        options: opts.map((o) => ({
          key: o.option_key,
          text: targetLang === 'hi' ? o.text_en || '' : o.text_hi || '',
        })),
        explanation: targetLang === 'hi' ? existing.explanation_en || '' : existing.explanation_hi || '',
      });

      const now = new Date().toISOString();
      if (targetLang === 'hi') {
        deps.dbRun(
          `UPDATE extracted_questions SET question_hi = ?, explanation_hi = COALESCE(NULLIF(explanation_hi, ''), ?), detected_language = 'bilingual', translation_status = 'AI_TRANSLATED', updated_at = ? WHERE id = ?`,
          [translated.question, translated.explanation || '', now, qId]
        );
      } else {
        deps.dbRun(
          `UPDATE extracted_questions SET question_en = ?, explanation_en = COALESCE(NULLIF(explanation_en, ''), ?), detected_language = 'bilingual', translation_status = 'AI_TRANSLATED', updated_at = ? WHERE id = ?`,
          [translated.question, translated.explanation || '', now, qId]
        );
      }

      for (const o of opts) {
        const tOpt = translated.options[o.option_key] || '';
        if (!tOpt) continue;
        if (targetLang === 'hi') {
          deps.dbRun(
            'UPDATE extracted_question_options SET text_hi = ?, updated_at = ? WHERE id = ?',
            [tOpt, now, o.id]
          );
        } else {
          deps.dbRun(
            'UPDATE extracted_question_options SET text_en = ?, updated_at = ? WHERE id = ?',
            [tOpt, now, o.id]
          );
        }
      }

      deps.persistDbImmediate();
      const hydrated = hydrateQuestionRecord(
        deps,
        deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId])
      );
      res.json({ question: hydrated });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Bilingual AI translation failed.' });
    }
  });

  // AI Deep Fix & Repair Single Question Using Cropped Block + Full Page Image
  router.post('/questions/:id/ai-fix', deps.requireAdmin, async (req, res) => {
    const qId = String(req.params.id || '').trim();
    const existing = deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId]);
    if (!existing) {
      res.status(404).json({ error: 'Extracted question not found.' });
      return;
    }

    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [existing.pdf_document_id]);
    const pageRow = deps.dbGet<any>('SELECT * FROM pdf_pages WHERE id = ?', [existing.pdf_page_id]);
    const opts = deps.dbAll<any>(
      'SELECT * FROM extracted_question_options WHERE extracted_question_id = ? ORDER BY option_index ASC',
      [qId]
    );
    const blockAssoc = deps.dbGet<any>(
      `SELECT va.file_path FROM question_visual_associations qva
       JOIN visual_assets va ON qva.visual_asset_id = va.id
       WHERE qva.extracted_question_id = ? AND qva.role IN ('FULL_BLOCK_REFERENCE', 'SOURCE_BLOCK_SNAPSHOT')
       LIMIT 1`,
      [qId]
    );

    try {
      const repaired = await repairVisualQuestionWithAI({
        getGeminiClient: deps.getGeminiClient,
        getGeminiClients: deps.getGeminiClients,
        pageImagePath: pageRow?.image_path || null,
        blockImagePath: blockAssoc?.file_path || null,
        questionNumberRaw: existing.question_number_raw,
        currentQuestionEn: existing.question_en,
        currentQuestionHi: existing.question_hi,
        currentOptions: opts,
        examNameHint: doc?.exam_name || existing.exam_name,
      });

      const now = new Date().toISOString();
      const qEn = repaired.question_en || existing.question_en || '';
      const qHi = repaired.question_hi || existing.question_hi || '';
      const nextCorrect =
        existing.correct_option && ['A', 'B', 'C', 'D'].includes(String(existing.correct_option).toUpperCase())
          ? String(existing.correct_option).toUpperCase()
          : repaired.printed_answer_key || null;

      let hasDiagramNow = Boolean(existing.has_diagram);
      const guardBlockBox = existing.source_block_bbox_json ? safeParseJson(existing.source_block_bbox_json) : null;
      const qTextBox = existing.question_text_bbox_json ? safeParseJson(existing.question_text_bbox_json) : null;

      if (
        !repaired.main_diagram_box &&
        !repaired.shared_diagram_box &&
        guardBlockBox &&
        pageRow?.image_path &&
        fs.existsSync(pageRow.image_path)
      ) {
        const existingMainAssoc = deps.dbGet<any>(
          "SELECT id FROM question_visual_associations WHERE extracted_question_id = ? AND role = 'MAIN_DIAGRAM'",
          [qId]
        );
        if (!existingMainAssoc) {
          const curOptBoxes = deps
            .dbAll<{ bbox_json: string | null }>(
              'SELECT bbox_json FROM extracted_question_options WHERE extracted_question_id = ?',
              [qId]
            )
            .map((r) => (r.bbox_json ? safeParseJson(r.bbox_json) : null))
            .filter((b): b is NormBox1000 => Array.isArray(b) && b.length === 4);
          const aiOptBoxes = Object.values(repaired.option_image_boxes || {}).filter(
            (b): b is NormBox1000 => Array.isArray(b) && b.length === 4
          );
          const optBoxes = aiOptBoxes.length > 0 ? aiOptBoxes : curOptBoxes;
          repaired.main_diagram_box = await detectMissingStemDiagramBox({
            pageImagePath: pageRow.image_path,
            pageWidth: Number(pageRow.width),
            pageHeight: Number(pageRow.height),
            fullBlockBox: guardBlockBox,
            questionTextBox: qTextBox,
            optionImageBoxes: optBoxes,
            forceHint: true,
          });
        }
      }

      if (repaired.main_diagram_box && pageRow?.image_path && fs.existsSync(pageRow.image_path)) {
        const cropsDir = path.join(deps.worker.storeDir, existing.pdf_document_id, 'crops');
        const assetId = deps.makeId('va');
        const outPath = path.join(cropsDir, `${assetId}_aifix.png`);
        try {
          const crop = await cropRegionFromPageImage({
            pageImagePath: pageRow.image_path,
            pageWidth: Number(pageRow.width),
            pageHeight: Number(pageRow.height),
            bbox: repaired.main_diagram_box,
            outputPath: outPath,
            padPx: 10,
            cleanPeripheralResponseMarks: true,
            smartRefineDiagram: true,
            guardBoundaryBox: guardBlockBox,
          });
          deps.dbRun(
            `DELETE FROM question_visual_associations WHERE extracted_question_id = ? AND role = 'MAIN_DIAGRAM'`,
            [qId]
          );
          deps.dbRun(
            `INSERT INTO visual_assets (
              id, pdf_document_id, pdf_page_id, page_number, asset_kind, source_origin,
              file_path, width, height, bbox_json, visual_quality_status, is_cleaned, sha256, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 'MAIN_DIAGRAM', 'PDF_PAGE_CROP', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              assetId,
              existing.pdf_document_id,
              pageRow.id,
              pageRow.page_number,
              crop.filePath,
              crop.width,
              crop.height,
              JSON.stringify(repaired.main_diagram_box),
              crop.visualQualityStatus,
              crop.isCleaned ? 1 : 0,
              crop.sha256,
              now,
              now,
            ]
          );
          deps.dbRun(
            `INSERT INTO question_visual_associations (
              id, extracted_question_id, visual_asset_id, role, display_order, is_shared, caption, created_at, updated_at
            ) VALUES (?, ?, ?, 'MAIN_DIAGRAM', 0, 0, 'Refined via AI Deep Fix', ?, ?)`,
            [deps.makeId('qva'), qId, assetId, now, now]
          );
          hasDiagramNow = true;
        } catch {
          // ignore invalid crop coordinates
        }
      }

      // Also re-crop individual option figures (A/B/C/D) if AI Deep Fix detected corrected option_image_boxes
      if (repaired.option_image_boxes && pageRow?.image_path && fs.existsSync(pageRow.image_path)) {
        const cropsDir = path.join(deps.worker.storeDir, existing.pdf_document_id, 'crops');
        const keyIndices: Record<'A' | 'B' | 'C' | 'D', number> = { A: 1, B: 2, C: 3, D: 4 };
        for (const k of ['A', 'B', 'C', 'D'] as const) {
          const optBox = repaired.option_image_boxes[k];
          if (!optBox) continue;
          const assetId = deps.makeId('va');
          const outPath = path.join(cropsDir, `${assetId}_aifix_opt_${k}.png`);
          try {
            const crop = await cropRegionFromPageImage({
              pageImagePath: pageRow.image_path,
              pageWidth: Number(pageRow.width),
              pageHeight: Number(pageRow.height),
              bbox: optBox,
              outputPath: outPath,
              padPx: 6,
              cleanPeripheralResponseMarks: true,
              smartRefineDiagram: true,
              guardBoundaryBox: guardBlockBox,
            });
            deps.dbRun(
              `DELETE FROM question_visual_associations WHERE extracted_question_id = ? AND role = ?`,
              [qId, `OPTION_${k}`]
            );
            deps.dbRun(
              `INSERT INTO visual_assets (
                id, pdf_document_id, pdf_page_id, page_number, asset_kind, source_origin,
                file_path, width, height, bbox_json, visual_quality_status, is_cleaned, sha256, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, 'PDF_PAGE_CROP', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                assetId,
                existing.pdf_document_id,
                pageRow.id,
                pageRow.page_number,
                `OPTION_${keyIndices[k]}`,
                crop.filePath,
                crop.width,
                crop.height,
                JSON.stringify(optBox),
                crop.visualQualityStatus,
                crop.isCleaned ? 1 : 0,
                crop.sha256,
                now,
                now,
              ]
            );
            deps.dbRun(
              `INSERT INTO question_visual_associations (
                id, extracted_question_id, visual_asset_id, role, display_order, is_shared, caption, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, 0, 'Refined via AI Deep Fix', ?, ?)`,
              [deps.makeId('qva'), qId, assetId, `OPTION_${k}`, keyIndices[k] + 10, now, now]
            );
            deps.dbRun(
              `UPDATE extracted_question_options SET has_image = 1, visual_asset_id = ?, bbox_json = ?, updated_at = ?
               WHERE extracted_question_id = ? AND option_key = ?`,
              [assetId, JSON.stringify(optBox), now, qId, k]
            );
            hasDiagramNow = true;
          } catch {
            // ignore invalid option crop
          }
        }
      }

      const detectedLang = qEn && qHi ? 'bilingual' : qHi ? 'hi' : 'en';
      const nextTransStatus =
        qEn && qHi && existing.translation_status === 'NATIVE_BILINGUAL'
          ? 'NATIVE_BILINGUAL'
          : qEn && qHi
          ? 'AI_TRANSLATED'
          : detectedLang === 'hi'
          ? 'HI_ONLY'
          : 'EN_ONLY';

      deps.dbRun(
        `UPDATE extracted_questions SET
          question_en = ?,
          question_hi = ?,
          question_text_raw = ?,
          detected_language = ?,
          translation_status = ?,
          correct_option = ?,
          explanation_en = COALESCE(NULLIF(?, ''), explanation_en),
          explanation_hi = COALESCE(NULLIF(?, ''), explanation_hi),
          subject_name = COALESCE(NULLIF(?, ''), subject_name),
          topic_name = COALESCE(NULLIF(?, ''), topic_name),
          difficulty = ?,
          has_diagram = ?,
          cleaning_notes = ?,
          updated_at = ?
         WHERE id = ?`,
        [
          qEn,
          qHi,
          qEn || qHi || existing.question_text_raw,
          detectedLang,
          nextTransStatus,
          nextCorrect,
          repaired.explanation_en,
          repaired.explanation_hi,
          repaired.subject_name,
          repaired.topic_name,
          repaired.difficulty,
          hasDiagramNow ? 1 : 0,
          repaired.repair_notes,
          now,
          qId,
        ]
      );

      for (const k of ['A', 'B', 'C', 'D'] as const) {
        const repOpt = repaired.options[k];
        deps.dbRun(
          `UPDATE extracted_question_options SET text_en = ?, text_hi = ?, updated_at = ?
           WHERE extracted_question_id = ? AND option_key = ?`,
          [repOpt.text_en, repOpt.text_hi, now, qId, k]
        );
      }

      if (repaired.printed_answer_key && !existing.correct_option) {
        const ev = deps.dbGet<any>('SELECT id, evidence_snippet FROM answer_evidence WHERE extracted_question_id = ?', [qId]);
        const note = `Printed Key detected via AI Deep Fix: ${repaired.printed_answer_key}`;
        if (ev) {
          deps.dbRun(
            `UPDATE answer_evidence SET evidence_snippet = ?, verification_status = 'CONFIRMED', updated_at = ? WHERE id = ?`,
            [ev.evidence_snippet ? `${ev.evidence_snippet} | ${note}` : note, now, ev.id]
          );
        }
      }

      const updatedOpts = deps.dbAll<any>(
        'SELECT text_en, text_hi FROM extracted_question_options WHERE extracted_question_id = ? ORDER BY option_index ASC',
        [qId]
      );
      const newHash = computeQuestionContentHash({ questionEn: qEn, questionHi: qHi, options: updatedOpts });
      deps.dbRun('UPDATE extracted_questions SET content_hash = ? WHERE id = ?', [newHash, qId]);

      deps.worker.syncDocumentMetrics(existing.pdf_document_id);
      const hydrated = hydrateQuestionRecord(
        deps,
        deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId])
      );
      res.json({ question: hydrated, repair_notes: repaired.repair_notes });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'AI Deep Fix failed.' });
    }
  });

  // Manual Bounding-Box Recrop From High-Res Rendered PDF Page PNG
  router.post('/questions/:id/recrop', deps.requireAdmin, async (req, res) => {
    const qId = String(req.params.id || '').trim();
    const existing = deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId]);
    if (!existing) {
      res.status(404).json({ error: 'Extracted question not found.' });
      return;
    }

    const pageId = String(req.body?.pdf_page_id || existing.pdf_page_id).trim();
    const pageRow = deps.dbGet<any>(
      'SELECT * FROM pdf_pages WHERE id = ? AND pdf_document_id = ?',
      [pageId, existing.pdf_document_id]
    );
    if (!pageRow || !pageRow.image_path || !fs.existsSync(pageRow.image_path)) {
      res.status(404).json({ error: 'Rendered PDF page image not available for recrop.' });
      return;
    }

    const bbox = clampNormBox(req.body?.bbox);
    if (!bbox) {
      res.status(400).json({ error: 'Valid bounding box coordinates are required.' });
      return;
    }

    const targetRole = String(req.body?.role || 'MAIN_DIAGRAM').trim().toUpperCase();
    const validRoles = new Set([
      'MAIN_DIAGRAM',
      'SUPPORTING_DIAGRAM',
      'OPTION_A',
      'OPTION_B',
      'OPTION_C',
      'OPTION_D',
      'QUESTION_TEXT_CROP',
    ]);
    if (!validRoles.has(targetRole)) {
      res.status(400).json({ error: 'Invalid visual association role.' });
      return;
    }

    const cropsDir = path.join(deps.worker.storeDir, existing.pdf_document_id, 'crops');
    if (!fs.existsSync(cropsDir)) fs.mkdirSync(cropsDir, { recursive: true });
    const assetId = deps.makeId('va');
    const outPath = path.join(cropsDir, `${assetId}_manual.png`);
    const cleanMarks = req.body?.clean_marks !== false;

    try {
      const actualDims = await getImageFileDimensions(pageRow.image_path);
      const pageWidth = actualDims?.width || Number(pageRow.width || 0);
      const pageHeight = actualDims?.height || Number(pageRow.height || 0);
      if (
        actualDims &&
        (Number(pageRow.width) !== actualDims.width || Number(pageRow.height) !== actualDims.height)
      ) {
        deps.dbRun('UPDATE pdf_pages SET width = ?, height = ? WHERE id = ?', [
          actualDims.width,
          actualDims.height,
          pageRow.id,
        ]);
      }

      const crop = await cropRegionFromPageImage({
        pageImagePath: pageRow.image_path,
        pageWidth,
        pageHeight,
        bbox,
        outputPath: outPath,
        padPx: 2,
        cleanPeripheralResponseMarks: cleanMarks,
      });

      const now = new Date().toISOString();
      const assetKind = targetRole.startsWith('OPTION_')
        ? `OPTION_${['A', 'B', 'C', 'D'].indexOf(targetRole.slice(-1)) + 1}`
        : targetRole;

      deps.dbRun(
        `INSERT INTO visual_assets (
          id, pdf_document_id, pdf_page_id, page_number, asset_kind, source_origin,
          file_path, width, height, bbox_json, visual_quality_status, is_cleaned, sha256, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'MANUAL_RECROP', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          assetId,
          existing.pdf_document_id,
          pageRow.id,
          pageRow.page_number,
          assetKind,
          crop.filePath,
          crop.width,
          crop.height,
          JSON.stringify(bbox),
          crop.visualQualityStatus === 'LOW' ? 'MEDIUM' : 'HIGH',
          crop.isCleaned ? 1 : 0,
          crop.sha256,
          now,
          now,
        ]
      );

      const replaceExisting = req.body?.replace_existing !== false;
      const replaceAssocId = String(req.body?.replace_association_id || '').trim();
      if (replaceAssocId) {
        deps.dbRun(
          'DELETE FROM question_visual_associations WHERE id = ? AND extracted_question_id = ?',
          [replaceAssocId, qId]
        );
      }

      if (targetRole.startsWith('OPTION_')) {
        const optKey = targetRole.slice(-1);
        deps.dbRun(
          `UPDATE extracted_question_options SET has_image = 1, visual_asset_id = ?, bbox_json = ?, updated_at = ?
           WHERE extracted_question_id = ? AND option_key = ?`,
          [assetId, JSON.stringify(bbox), now, qId, optKey]
        );
        if (replaceExisting) {
          deps.dbRun(
            'DELETE FROM question_visual_associations WHERE extracted_question_id = ? AND role = ?',
            [qId, targetRole]
          );
        }
      } else if (targetRole === 'MAIN_DIAGRAM') {
        if (replaceExisting) {
          deps.dbRun(
            "DELETE FROM question_visual_associations WHERE extracted_question_id = ? AND role = 'MAIN_DIAGRAM'",
            [qId]
          );
        }
        // Push any existing display_order <= 0 entries down so the newly cropped MAIN_DIAGRAM sits at index 0
        deps.dbRun(
          'UPDATE question_visual_associations SET display_order = display_order + 1 WHERE extracted_question_id = ? AND display_order <= 0',
          [qId]
        );
      } else if (replaceExisting && targetRole === 'QUESTION_TEXT_CROP') {
        deps.dbRun(
          "DELETE FROM question_visual_associations WHERE extracted_question_id = ? AND role = 'QUESTION_TEXT_CROP'",
          [qId]
        );
      } else if (replaceExisting && targetRole === 'SUPPORTING_DIAGRAM' && !replaceAssocId && req.body?.replace_role_all) {
        deps.dbRun(
          "DELETE FROM question_visual_associations WHERE extracted_question_id = ? AND role = 'SUPPORTING_DIAGRAM'",
          [qId]
        );
      }

      const maxOrd =
        deps.dbGet<{ m: number }>(
          'SELECT COALESCE(MAX(display_order), 0) AS m FROM question_visual_associations WHERE extracted_question_id = ?',
          [qId]
        )?.m || 0;

      deps.dbRun(
        `INSERT INTO question_visual_associations (
          id, extracted_question_id, visual_asset_id, role, display_order, is_shared, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
        [deps.makeId('qva'), qId, assetId, targetRole, targetRole === 'MAIN_DIAGRAM' ? 0 : maxOrd + 1, now, now]
      );

      deps.dbRun(
        'UPDATE extracted_questions SET has_diagram = 1, updated_at = ? WHERE id = ?',
        [now, qId]
      );
      if (existing.approved_question_id) {
        syncApprovedBankVisuals(existing.approved_question_id, qId);
      }
      deps.worker.syncDocumentMetrics(existing.pdf_document_id);
      deps.persistDbImmediate();

      const hydrated = hydrateQuestionRecord(
        deps,
        deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId])
      );
      res.json({ question: hydrated, asset_id: assetId });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Manual recrop failed.' });
    }
  });

  // Upload Replacement Image Directly for Diagram / Option
  router.post('/questions/:id/upload-asset', deps.requireAdmin, (req, res) => {
    imageUpload.single('image')(req, res, async (err: any) => {
      if (err) {
        res.status(400).json({ error: err?.message || 'Invalid image upload.' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'Image file is required.' });
        return;
      }

      const qId = String(req.params.id || '').trim();
      const existing = deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId]);
      if (!existing) {
        res.status(404).json({ error: 'Extracted question not found.' });
        return;
      }

      const role = String(req.body?.role || 'MAIN_DIAGRAM').trim().toUpperCase();
      const validUploadRoles = new Set([
        'QUESTION_TEXT_CROP',
        'MAIN_DIAGRAM',
        'SUPPORTING_DIAGRAM',
        'OPTION_A',
        'OPTION_B',
        'OPTION_C',
        'OPTION_D',
      ]);
      if (!validUploadRoles.has(role)) {
        res.status(400).json({ error: 'Invalid target visual role.' });
        return;
      }
      const cropsDir = path.join(deps.worker.storeDir, existing.pdf_document_id, 'crops');
      const assetId = deps.makeId('va');
      const outPath = path.join(cropsDir, `${assetId}_uploaded.png`);

      try {
        const saved = await saveUploadedImageAsset({
          sourceBuffer: req.file.buffer,
          outputPath: outPath,
        });
        const now = new Date().toISOString();
        const assetKind = role.startsWith('OPTION_')
          ? `OPTION_${['A', 'B', 'C', 'D'].indexOf(role.slice(-1)) + 1}`
          : role;

        deps.dbRun(
          `INSERT INTO visual_assets (
            id, pdf_document_id, pdf_page_id, page_number, asset_kind, source_origin,
            file_path, width, height, visual_quality_status, is_cleaned, sha256, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'MANUAL_UPLOAD', ?, ?, ?, 'HIGH', 1, ?, ?, ?)`,
          [
            assetId,
            existing.pdf_document_id,
            existing.pdf_page_id,
            existing.page_number,
            assetKind,
            saved.filePath,
            saved.width,
            saved.height,
            saved.sha256,
            now,
            now,
          ]
        );

        if (role.startsWith('OPTION_')) {
          const optKey = role.slice(-1);
          deps.dbRun(
            `UPDATE extracted_question_options SET has_image = 1, visual_asset_id = ?, updated_at = ?
             WHERE extracted_question_id = ? AND option_key = ?`,
            [assetId, now, qId, optKey]
          );
          deps.dbRun(
            'DELETE FROM question_visual_associations WHERE extracted_question_id = ? AND role = ?',
            [qId, role]
          );
        } else if (role === 'MAIN_DIAGRAM') {
          deps.dbRun(
            "DELETE FROM question_visual_associations WHERE extracted_question_id = ? AND role = 'MAIN_DIAGRAM'",
            [qId]
          );
        } else if (role === 'QUESTION_TEXT_CROP') {
          deps.dbRun(
            "DELETE FROM question_visual_associations WHERE extracted_question_id = ? AND role = 'QUESTION_TEXT_CROP'",
            [qId]
          );
        }

        const maxOrd =
          deps.dbGet<{ m: number }>(
            'SELECT COALESCE(MAX(display_order), 0) AS m FROM question_visual_associations WHERE extracted_question_id = ?',
            [qId]
          )?.m || 0;

        deps.dbRun(
          `INSERT INTO question_visual_associations (
            id, extracted_question_id, visual_asset_id, role, display_order, is_shared, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
          [deps.makeId('qva'), qId, assetId, role, role === 'MAIN_DIAGRAM' ? 0 : maxOrd + 1, now, now]
        );

        deps.dbRun('UPDATE extracted_questions SET has_diagram = 1, updated_at = ? WHERE id = ?', [now, qId]);
        if (existing.approved_question_id) {
          syncApprovedBankVisuals(existing.approved_question_id, qId);
        }
        deps.worker.syncDocumentMetrics(existing.pdf_document_id);
        deps.persistDbImmediate();

        const hydrated = hydrateQuestionRecord(
          deps,
          deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId])
        );
        res.json({ question: hydrated, asset_id: assetId });
      } catch (saveErr: any) {
        res.status(400).json({ error: saveErr?.message || 'Failed to save replacement image.' });
      }
    });
  });

  // Optional AI SVG Diagram Reconstruction (strictly saved separately alongside original PDF crop)
  router.post('/questions/:id/reconstruct-svg', deps.requireAdmin, async (req, res) => {
    const qId = String(req.params.id || '').trim();
    const existing = deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId]);
    if (!existing) {
      res.status(404).json({ error: 'Extracted question not found.' });
      return;
    }

    const sourceAssetId = String(req.body?.visual_asset_id || '').trim();
    const sourceAsset = deps.dbGet<any>(
      'SELECT * FROM visual_assets WHERE id = ? AND pdf_document_id = ?',
      [sourceAssetId, existing.pdf_document_id]
    );
    if (!sourceAsset || !fs.existsSync(sourceAsset.file_path)) {
      res.status(404).json({ error: 'Source diagram crop asset not found.' });
      return;
    }

    try {
      const svgMarkup = await generateCleanDiagramSvgFromCrop({
        getGeminiClient: deps.getGeminiClient,
        getGeminiClients: deps.getGeminiClients,
        cropImagePath: sourceAsset.file_path,
        diagramDescription: existing.diagram_description || existing.question_en || '',
      });
      const svgBuf = Buffer.from(svgMarkup, 'utf-8');
      const assetId = deps.makeId('va');
      const cropsDir = path.join(deps.worker.storeDir, existing.pdf_document_id, 'crops');
      if (!fs.existsSync(cropsDir)) fs.mkdirSync(cropsDir, { recursive: true });
      const outPath = path.join(cropsDir, `${assetId}_ai.svg`);
      fs.writeFileSync(outPath, svgBuf);
      const sha256 = crypto.createHash('sha256').update(svgBuf).digest('hex').toLowerCase();
      const now = new Date().toISOString();

      deps.dbRun(
        `INSERT INTO visual_assets (
          id, pdf_document_id, pdf_page_id, page_number, asset_kind, source_origin,
          file_path, width, height, visual_quality_status, is_cleaned, sha256, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'AI_RECONSTRUCTED', 'AI_RECONSTRUCTED', ?, 400, 300, 'NEEDS_REVIEW', 1, ?, ?, ?)`,
        [assetId, existing.pdf_document_id, existing.pdf_page_id, existing.page_number, outPath, sha256, now, now]
      );
      deps.dbRun(
        `INSERT INTO question_visual_associations (
          id, extracted_question_id, visual_asset_id, role, display_order, is_shared, caption, created_at, updated_at
        ) VALUES (?, ?, ?, 'SUPPORTING_DIAGRAM', 50, 0, 'AI Reconstructed Vector Variant (Review before using)', ?, ?)`,
        [deps.makeId('qva'), qId, assetId, now, now]
      );

      deps.worker.syncDocumentMetrics(existing.pdf_document_id);
      const hydrated = hydrateQuestionRecord(
        deps,
        deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId])
      );
      res.json({ question: hydrated, asset_id: assetId });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'AI SVG reconstruction failed.' });
    }
  });

  // Manage Visual Associations (Reassign Role, Reorder, Toggle Shared, Attach Existing Shared Asset, Remove)
  router.put('/questions/:id/associations', deps.requireAdmin, (req, res) => {
    const qId = String(req.params.id || '').trim();
    const existing = deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId]);
    if (!existing) {
      res.status(404).json({ error: 'Extracted question not found.' });
      return;
    }

    const b = req.body || {};
    const now = new Date().toISOString();
    const validAssocRoles = new Set([
      'MAIN_DIAGRAM',
      'SUPPORTING_DIAGRAM',
      'OPTION_A',
      'OPTION_B',
      'OPTION_C',
      'OPTION_D',
      'AI_RECONSTRUCTED',
      'QUESTION_TEXT_CROP',
    ]);
    const internalRoles = new Set([
      'FULL_BLOCK_REFERENCE',
      'SOURCE_BLOCK_SNAPSHOT',
      'ANSWER_EVIDENCE_SNAPSHOT',
      'QUESTION_TEXT_CROP',
    ]);

    const removeAssocId = b.action === 'remove_association'
      ? String(b.association_id || '').trim()
      : b.remove_association_id
      ? String(b.remove_association_id).trim()
      : '';
    const attachAssetId =
      b.action === 'attach_existing' && b.visual_asset_id
        ? String(b.visual_asset_id).trim()
        : b.attach_shared_asset_id
        ? String(b.attach_shared_asset_id).trim()
        : '';
    const updateAssocId =
      b.action === 'update_association' || (!removeAssocId && !attachAssetId && b.association_id)
        ? String(b.association_id || '').trim()
        : '';

    if (attachAssetId) {
      const asset = deps.dbGet<any>('SELECT * FROM visual_assets WHERE id = ?', [attachAssetId]);
      if (!asset) {
        res.status(404).json({ error: 'Visual asset not found.' });
        return;
      }
      const role = String(b.role || 'MAIN_DIAGRAM').trim().toUpperCase();
      if (!validAssocRoles.has(role)) {
        res.status(400).json({ error: 'Invalid visual association role.' });
        return;
      }
      if (role.startsWith('OPTION_')) {
        const optKey = role.slice(-1);
        deps.dbRun(
          'UPDATE extracted_question_options SET has_image = 1, visual_asset_id = ?, updated_at = ? WHERE extracted_question_id = ? AND option_key = ?',
          [asset.id, now, qId, optKey]
        );
      }
      const maxOrd =
        deps.dbGet<{ m: number }>(
          'SELECT COALESCE(MAX(display_order), 0) AS m FROM question_visual_associations WHERE extracted_question_id = ?',
          [qId]
        )?.m || 0;
      const insertOrder = b.display_order !== undefined ? Number(b.display_order) : role === 'MAIN_DIAGRAM' ? 0 : maxOrd + 1;
      deps.dbRun(
        `INSERT INTO question_visual_associations (
          id, extracted_question_id, visual_asset_id, role, display_order, is_shared, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [deps.makeId('qva'), qId, asset.id, role, insertOrder, b.is_shared !== undefined ? (b.is_shared ? 1 : 0) : 1, now, now]
      );
    } else if (updateAssocId) {
      const assoc = deps.dbGet<any>(
        'SELECT * FROM question_visual_associations WHERE id = ? AND extracted_question_id = ?',
        [updateAssocId, qId]
      );
      if (!assoc) {
        res.status(404).json({ error: 'Visual association not found.' });
        return;
      }

      if (b.swap_with_association_id) {
        const swapTargetId = String(b.swap_with_association_id).trim();
        const allAssocs = deps.dbAll<any>(
          'SELECT id, role, display_order FROM question_visual_associations WHERE extracted_question_id = ? ORDER BY display_order ASC, created_at ASC',
          [qId]
        ).filter((a) => !internalRoles.has(String(a.role || '').toUpperCase()));
        const fromIdx = allAssocs.findIndex((a) => a.id === assoc.id);
        const toIdx = allAssocs.findIndex((a) => a.id === swapTargetId);
        if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) {
          const reordered = [...allAssocs];
          const [moved] = reordered.splice(fromIdx, 1);
          reordered.splice(toIdx, 0, moved);
          reordered.forEach((item, idx) => {
            deps.dbRun(
              'UPDATE question_visual_associations SET display_order = ?, updated_at = ? WHERE id = ?',
              [idx, now, item.id]
            );
          });
        }
      } else {
        const nextRole = b.role ? String(b.role).trim().toUpperCase() : assoc.role;
        if (b.role && !validAssocRoles.has(nextRole)) {
          res.status(400).json({ error: 'Invalid visual association role.' });
          return;
        }
        const nextOrder = b.display_order !== undefined ? Number(b.display_order) : assoc.display_order;
        const nextShared = b.is_shared !== undefined ? (b.is_shared ? 1 : 0) : assoc.is_shared;

        if (assoc.role.startsWith('OPTION_') && assoc.role !== nextRole) {
          deps.dbRun(
            'UPDATE extracted_question_options SET has_image = 0, visual_asset_id = NULL, updated_at = ? WHERE extracted_question_id = ? AND option_key = ? AND visual_asset_id = ?',
            [now, qId, assoc.role.slice(-1), assoc.visual_asset_id]
          );
        }
        if (nextRole.startsWith('OPTION_')) {
          deps.dbRun(
            'UPDATE extracted_question_options SET has_image = 1, visual_asset_id = ?, updated_at = ? WHERE extracted_question_id = ? AND option_key = ?',
            [assoc.visual_asset_id, now, qId, nextRole.slice(-1)]
          );
        }

        deps.dbRun(
          'UPDATE question_visual_associations SET role = ?, display_order = ?, is_shared = ?, updated_at = ? WHERE id = ?',
          [nextRole, nextOrder, nextShared, now, assoc.id]
        );
      }
    } else if (removeAssocId) {
      const assoc = deps.dbGet<any>(
        'SELECT * FROM question_visual_associations WHERE id = ? AND extracted_question_id = ?',
        [removeAssocId, qId]
      );
      if (!assoc) {
        res.status(404).json({ error: 'Visual association not found.' });
        return;
      }
      if (assoc.role.startsWith('OPTION_')) {
        deps.dbRun(
          'UPDATE extracted_question_options SET has_image = 0, visual_asset_id = NULL, updated_at = ? WHERE extracted_question_id = ? AND option_key = ? AND visual_asset_id = ?',
          [now, qId, assoc.role.slice(-1), assoc.visual_asset_id]
        );
      }
      deps.dbRun('DELETE FROM question_visual_associations WHERE id = ?', [assoc.id]);
    } else {
      res.status(400).json({ error: 'No valid association update action supplied.' });
      return;
    }

    const remainingAssocs = deps.dbAll<{ role: string }>(
      'SELECT role FROM question_visual_associations WHERE extracted_question_id = ?',
      [qId]
    );
    const hasVisibleAssoc = remainingAssocs.some(
      (a) => !internalRoles.has(String(a.role || '').toUpperCase())
    );
    const hasOptionImage = Boolean(
      deps.dbGet<{ c: number }>(
        'SELECT COUNT(*) AS c FROM extracted_question_options WHERE extracted_question_id = ? AND has_image = 1',
        [qId]
      )?.c
    );
    deps.dbRun('UPDATE extracted_questions SET has_diagram = ?, updated_at = ? WHERE id = ?', [
      hasVisibleAssoc || hasOptionImage ? 1 : 0,
      now,
      qId,
    ]);
    if (existing.approved_question_id) {
      syncApprovedBankVisuals(existing.approved_question_id, qId);
    }

    deps.worker.syncDocumentMetrics(existing.pdf_document_id);
    deps.persistDbImmediate();
    const hydrated = hydrateQuestionRecord(
      deps,
      deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId])
    );
    res.json({ question: hydrated });
  });

  // Update Separate Answer Evidence Verification
  router.put('/questions/:id/evidence', deps.requireAdmin, (req, res) => {
    const qId = String(req.params.id || '').trim();
    const existing = deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId]);
    if (!existing) {
      res.status(404).json({ error: 'Extracted question not found.' });
      return;
    }

    const b = req.body || {};
    const now = new Date().toISOString();
    const status = ['UNVERIFIED', 'NEEDS_REVIEW', 'CONFIRMED', 'OVERRIDDEN'].includes(
      String(b.verification_status || '').toUpperCase()
    )
      ? String(b.verification_status).toUpperCase()
      : 'CONFIRMED';

    deps.dbRun(
      'UPDATE answer_evidence SET verification_status = ?, updated_at = ? WHERE extracted_question_id = ?',
      [status, now, qId]
    );
    if (b.apply_correct_option && ['A', 'B', 'C', 'D'].includes(String(b.apply_correct_option).toUpperCase())) {
      deps.dbRun(
        'UPDATE extracted_questions SET correct_option = ?, updated_at = ? WHERE id = ?',
        [String(b.apply_correct_option).toUpperCase(), now, qId]
      );
    }
    deps.worker.syncDocumentMetrics(existing.pdf_document_id);
    const hydrated = hydrateQuestionRecord(
      deps,
      deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId])
    );
    res.json({ question: hydrated });
  });

  // Reject Extracted Question
  router.post('/questions/:id/reject', deps.requireAdmin, (req, res) => {
    const qId = String(req.params.id || '').trim();
    const existing = deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId]);
    if (!existing) {
      res.status(404).json({ error: 'Extracted question not found.' });
      return;
    }

    const now = new Date().toISOString();
    deps.dbRun(
      "UPDATE extracted_questions SET verification_status = 'REJECTED', verification_notes = ?, updated_at = ? WHERE id = ?",
      [req.body?.verification_notes ? String(req.body.verification_notes).trim() : existing.verification_notes, now, qId]
    );
    deps.worker.syncDocumentMetrics(existing.pdf_document_id);
    const hydrated = hydrateQuestionRecord(
      deps,
      deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId])
    );
    res.json({ question: hydrated });
  });

  // Shared helper: Clean Promotion of Extracted Question -> Question Bank (Zero Evidence Leakage)
  const promoteExtractedQuestionToBank = (params: {
    eq: any;
    doc: any;
    verifiedAnswer: 'A' | 'B' | 'C' | 'D';
    marks: number;
    negMarks: number;
    subjectIdOverride?: string | null;
    subjectNameOverride?: string | null;
    topicNameOverride?: string | null;
    forceDuplicate?: boolean;
    reuseExistingDuplicate?: boolean;
  }):
    | { ok: true; bankQuestionId: string; skippedDuplicate?: boolean }
    | { ok: false; conflictDuplicate: any } => {
    const { eq, doc, verifiedAnswer, marks, negMarks } = params;
    const now = new Date().toISOString();
    const opts = deps.dbAll<any>(
      'SELECT * FROM extracted_question_options WHERE extracted_question_id = ? ORDER BY option_index ASC',
      [eq.id]
    );
    const optMap = new Map<string, any>();
    for (const o of opts) optMap.set(o.option_key, o);

    const contentHash =
      eq.content_hash ||
      computeQuestionContentHash({
        questionEn: eq.question_en,
        questionHi: eq.question_hi,
        options: opts,
      });

    const dup = deps.dbGet<any>(
      'SELECT id, question_id_code, question_en FROM questions WHERE (content_hash = ? OR canonical_hash = ?) AND id != ? LIMIT 1',
      [contentHash, contentHash, eq.approved_question_id || '']
    );
    if (dup && !params.forceDuplicate) {
      if (params.reuseExistingDuplicate) {
        deps.dbRun(
          `UPDATE extracted_questions SET correct_option = ?, verification_status = 'APPROVED', approved_question_id = ?, content_hash = ?, updated_at = ? WHERE id = ?`,
          [verifiedAnswer, dup.id, contentHash, now, eq.id]
        );
        deps.dbRun(
          `UPDATE answer_evidence SET verification_status = 'CONFIRMED', updated_at = ? WHERE extracted_question_id = ?`,
          [now, eq.id]
        );
        return { ok: true, bankQuestionId: dup.id, skippedDuplicate: true };
      }
      return { ok: false, conflictDuplicate: dup };
    }

    const assocs = deps.dbAll<any>(
      `SELECT qva.id AS assoc_id, qva.role, qva.display_order, qva.visual_asset_id,
              va.id AS id, va.file_path, va.asset_kind, va.public_url
       FROM question_visual_associations qva
       JOIN visual_assets va ON qva.visual_asset_id = va.id
       WHERE qva.extracted_question_id = ?
       ORDER BY qva.display_order ASC, qva.created_at ASC`,
      [eq.id]
    );

    const mainAssoc =
      assocs.find((a) => a.role === 'MAIN_DIAGRAM') ||
      assocs.find((a) => a.role === 'AI_RECONSTRUCTED');
    const supportingAssocs = assocs.filter((a) => a.role === 'SUPPORTING_DIAGRAM');
    const mainPublicUrl = mainAssoc ? copyAssetToPublicApprovedDir(mainAssoc) : null;
    const supportingUrls = supportingAssocs
      .map((a) => copyAssetToPublicApprovedDir(a))
      .filter((u): u is string => Boolean(u));

    const optPublicUrl = (key: 'A' | 'B' | 'C' | 'D') => {
      const assoc = assocs.find((a) => a.role === `OPTION_${key}`);
      if (assoc) return copyAssetToPublicApprovedDir(assoc);
      const optRow = optMap.get(key);
      if (optRow?.visual_asset_id) {
        const asset = deps.dbGet<any>('SELECT * FROM visual_assets WHERE id = ?', [optRow.visual_asset_id]);
        if (asset) return copyAssetToPublicApprovedDir(asset);
      }
      return null;
    };

    const optAImg = optPublicUrl('A');
    const optBImg = optPublicUrl('B');
    const optCImg = optPublicUrl('C');
    const optDImg = optPublicUrl('D');

    const sub = deps.findOrCreateSubject(
      params.subjectNameOverride || eq.subject_name,
      null,
      params.subjectIdOverride || null
    );
    const topicId = deps.findOrCreateTopic(sub.id, params.topicNameOverride || eq.topic_name);

    const optA = optMap.get('A') || {};
    const optB = optMap.get('B') || {};
    const optC = optMap.get('C') || {};
    const optD = optMap.get('D') || {};

    let bankQuestionId = eq.approved_question_id;
    const hasDiagramFlag = mainPublicUrl || supportingUrls.length > 0 || optAImg || optBImg || optCImg || optDImg ? 1 : 0;

    if (bankQuestionId && deps.dbGet('SELECT id FROM questions WHERE id = ?', [bankQuestionId])) {
      deps.dbRun(
        `UPDATE questions SET
          subject_id = ?, topic_id = ?,
          question_en = ?, question_hi = ?,
          option_a_en = ?, option_a_hi = ?,
          option_b_en = ?, option_b_hi = ?,
          option_c_en = ?, option_c_hi = ?,
          option_d_en = ?, option_d_hi = ?,
          option_a_image_url = ?, option_b_image_url = ?, option_c_image_url = ?, option_d_image_url = ?,
          image_url = ?, supporting_images_json = ?, has_diagram = ?,
          correct_answer = ?, difficulty = ?, marks = ?, negative_marks = ?,
          explanation = ?, explanation_en = ?, explanation_hi = ?,
          verification_status = 'admin_verified', answer_verified_by_ai = 1,
          translation_status = ?, content_hash = ?, canonical_hash = ?
         WHERE id = ?`,
        [
          sub.id,
          topicId,
          eq.question_en || eq.question_hi || '',
          eq.question_hi || '',
          optA.text_en || '',
          optA.text_hi || '',
          optB.text_en || '',
          optB.text_hi || '',
          optC.text_en || '',
          optC.text_hi || '',
          optD.text_en || '',
          optD.text_hi || '',
          optAImg,
          optBImg,
          optCImg,
          optDImg,
          mainPublicUrl,
          supportingUrls.length > 0 ? JSON.stringify(supportingUrls) : null,
          hasDiagramFlag,
          verifiedAnswer,
          eq.difficulty || 'medium',
          marks,
          negMarks,
          eq.explanation_en || eq.explanation_hi || '',
          eq.explanation_en || '',
          eq.explanation_hi || '',
          eq.translation_status || 'NATIVE_BILINGUAL',
          contentHash,
          contentHash,
          bankQuestionId,
        ]
      );
    } else {
      bankQuestionId = deps.makeId('q');
      deps.dbRun(
        `INSERT INTO questions (
          id, question_id_code, subject_id, topic_id,
          question_en, question_hi,
          option_a_en, option_a_hi, option_b_en, option_b_hi,
          option_c_en, option_c_hi, option_d_en, option_d_hi,
          option_a_image_url, option_b_image_url, option_c_image_url, option_d_image_url,
          image_url, supporting_images_json, has_diagram,
          correct_answer, difficulty, marks, negative_marks,
          explanation, explanation_en, explanation_hi,
          source_type, verification_status, source_exam, source_year,
          language_mode, exam_category, pyq_year, shift,
          original_filename, source_page_number, question_origin_category,
          exam_pattern_id, translation_status, canonical_hash, content_hash,
          answer_verified_by_ai, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'official_pyq', 'admin_verified', ?, ?, ?, ?, ?, ?, ?, ?, 'original_pyq', ?, ?, ?, ?, 1, ?)`,
        [
          bankQuestionId,
          deps.getNextQuestionCode(),
          sub.id,
          topicId,
          eq.question_en || eq.question_hi || '',
          eq.question_hi || '',
          optA.text_en || '',
          optA.text_hi || '',
          optB.text_en || '',
          optB.text_hi || '',
          optC.text_en || '',
          optC.text_hi || '',
          optD.text_en || '',
          optD.text_hi || '',
          optAImg,
          optBImg,
          optCImg,
          optDImg,
          mainPublicUrl,
          supportingUrls.length > 0 ? JSON.stringify(supportingUrls) : null,
          hasDiagramFlag,
          verifiedAnswer,
          eq.difficulty || 'medium',
          marks,
          negMarks,
          eq.explanation_en || eq.explanation_hi || '',
          eq.explanation_en || '',
          eq.explanation_hi || '',
          doc?.exam_name || eq.exam_name || null,
          doc?.exam_year || eq.exam_year || null,
          eq.detected_language === 'hi' ? 'hi' : eq.detected_language === 'en' ? 'en' : 'bilingual',
          doc?.exam_name || eq.exam_name || null,
          doc?.exam_year || eq.exam_year || null,
          doc?.shift || eq.shift || null,
          doc?.original_filename || null,
          eq.page_number,
          doc?.exam_pattern_id || null,
          eq.translation_status || 'NATIVE_BILINGUAL',
          contentHash,
          contentHash,
          now,
        ]
      );
    }

    deps.dbRun(
      `UPDATE extracted_questions SET
        correct_option = ?, verification_status = 'APPROVED', approved_question_id = ?, content_hash = ?, updated_at = ?
       WHERE id = ?`,
      [verifiedAnswer, bankQuestionId, contentHash, now, eq.id]
    );
    deps.dbRun(
      `UPDATE answer_evidence SET verification_status = 'CONFIRMED', updated_at = ? WHERE extracted_question_id = ?`,
      [now, eq.id]
    );

    return { ok: true, bankQuestionId };
  };

  // Approve Extracted Question -> Clean Promotion Into Question Bank (Zero Evidence Leakage)
  router.post('/questions/:id/approve', deps.requireAdmin, (req: AuthedRequest, res) => {
    const qId = String(req.params.id || '').trim();
    const eq = deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId]);
    if (!eq) {
      res.status(404).json({ error: 'Extracted question not found.' });
      return;
    }

    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [eq.pdf_document_id]);
    const b = req.body || {};
    const verifiedAnswer = String(b.correct_option || eq.correct_option || '').trim().toUpperCase();
    if (!['A', 'B', 'C', 'D'].includes(verifiedAnswer)) {
      res.status(400).json({
        error: 'Official Verified Correct Answer (A, B, C, or D) is required before approving into the Question Bank.',
      });
      return;
    }

    const marks = Math.max(0.25, Number(b.marks ?? 2));
    const negMarks = Math.max(0, Number(b.negative_marks ?? 0.5));
    const promoted = promoteExtractedQuestionToBank({
      eq,
      doc,
      verifiedAnswer: verifiedAnswer as 'A' | 'B' | 'C' | 'D',
      marks,
      negMarks,
      subjectIdOverride: b.subject_id || null,
      subjectNameOverride: b.subject_name || null,
      topicNameOverride: b.topic_name || null,
      forceDuplicate: Boolean(b.force_duplicate),
    });

    if (promoted.ok === false) {
      res.status(409).json({
        error: `Duplicate question detected in Question Bank (${promoted.conflictDuplicate.question_id_code || promoted.conflictDuplicate.id}). Confirm override if you still want to create a copy.`,
        duplicate_question: promoted.conflictDuplicate,
      });
      return;
    }

    if (b.folder_id || b.file_id || b.exam_id || doc?.exam_name) {
      deps.autoOrganizeIntoVault({
        questionIds: [promoted.bankQuestionId],
        folderId: b.folder_id || null,
        fileId: b.file_id || null,
        originalFilename: doc?.original_filename || null,
        sourceType: 'official_pyq',
        sourceExam: doc?.exam_name || eq.exam_name || 'Visual PYQ Extract',
        sourceYear: doc?.exam_year || eq.exam_year || null,
        shift: doc?.shift || eq.shift || null,
        publishStatus: 'draft',
      });
    }

    deps.worker.syncDocumentMetrics(eq.pdf_document_id);
    const hydrated = hydrateQuestionRecord(
      deps,
      deps.dbGet<any>('SELECT * FROM extracted_questions WHERE id = ?', [qId])
    );
    const bankQ = deps.dbGet<any>('SELECT * FROM questions WHERE id = ?', [promoted.bankQuestionId]);
    res.json({ question: hydrated, bank_question: bankQ });
  });

  // Batch Approve Ready Questions (Strictly only those with verified answer A..D and not already rejected/approved)
  router.post('/documents/:id/approve-ready', deps.requireAdmin, (req, res) => {
    const docId = String(req.params.id || '').trim();
    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [docId]);
    if (!doc) {
      res.status(404).json({ error: 'PDF document not found.' });
      return;
    }

    const candidates = deps.dbAll<any>(
      `SELECT * FROM extracted_questions
       WHERE pdf_document_id = ?
         AND verification_status IN ('EXTRACTED', 'NEEDS_REVIEW')
         AND correct_option IN ('A', 'B', 'C', 'D')
       ORDER BY page_number ASC, sort_order ASC`,
      [docId]
    );

    const b = req.body || {};
    const marks = Math.max(0.25, Number(b.marks ?? 2));
    const negMarks = Math.max(0, Number(b.negative_marks ?? 0.5));
    let approvedCount = 0;
    const approvedIds: string[] = [];
    const skippedDuplicates: string[] = [];

    for (const eq of candidates) {
      const promoted = promoteExtractedQuestionToBank({
        eq,
        doc,
        verifiedAnswer: String(eq.correct_option).trim().toUpperCase() as 'A' | 'B' | 'C' | 'D',
        marks,
        negMarks,
        subjectIdOverride: b.subject_id || null,
        forceDuplicate: Boolean(b.force_duplicate),
      });
      if (promoted.ok === false) {
        skippedDuplicates.push(eq.question_number_raw || eq.id);
        continue;
      }
      approvedIds.push(promoted.bankQuestionId);
      approvedCount++;
    }

    if (approvedIds.length > 0 && (b.folder_id || b.file_id || b.exam_id || doc.exam_name)) {
      deps.autoOrganizeIntoVault({
        questionIds: approvedIds,
        folderId: b.folder_id || null,
        fileId: b.file_id || null,
        originalFilename: doc.original_filename || null,
        sourceType: 'official_pyq',
        sourceExam: doc.exam_name || 'Visual PYQ Extract',
        sourceYear: doc.exam_year || null,
        shift: doc.shift || null,
        publishStatus: 'draft',
      });
    }

    deps.worker.syncDocumentMetrics(docId);
    res.json({
      approved_count: approvedCount,
      approved_question_ids: approvedIds,
      skipped_duplicates: skippedDuplicates,
    });
  });

  // Direct Publish CBT Exam from Visual PDF Studio (Auto-translates missing EN/HI + Auto-approves verified ready questions + Creates/Updates Live/Scheduled Exam + Vault + Returns Sync Payload)
  router.post('/documents/:id/publish-exam', deps.requireAdmin, async (req, res) => {
    const docId = String(req.params.id || '').trim();
    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [docId]);
    if (!doc) {
      res.status(404).json({ error: 'PDF document not found.' });
      return;
    }

    const b = req.body || {};
    if (b.auto_translate !== false) {
      try {
        await deps.worker.translateDocumentMissingQuestions(docId);
      } catch {
        // non-blocking if translation fails transiently
      }
    }
    const marks = Math.max(0.25, Number(b.positive_marks ?? 2));
    const negMarks = Math.max(0, Number(b.negative_marks ?? 0.5));
    const includeReady = b.include_ready_unapproved !== false;

    let autoApprovedCount = 0;
    if (includeReady) {
      const readyCandidates = deps.dbAll<any>(
        `SELECT * FROM extracted_questions
         WHERE pdf_document_id = ?
           AND verification_status IN ('EXTRACTED', 'NEEDS_REVIEW')
           AND correct_option IN ('A', 'B', 'C', 'D')
         ORDER BY page_number ASC, sort_order ASC`,
        [docId]
      );
      for (const eq of readyCandidates) {
        const promoted = promoteExtractedQuestionToBank({
          eq,
          doc,
          verifiedAnswer: String(eq.correct_option).trim().toUpperCase() as 'A' | 'B' | 'C' | 'D',
          marks,
          negMarks,
          reuseExistingDuplicate: true,
        });
        if (promoted.ok && !promoted.skippedDuplicate) {
          autoApprovedCount++;
        }
      }
    }

    const approvedRows = deps.dbAll<{ approved_question_id: string }>(
      `SELECT approved_question_id FROM extracted_questions
       WHERE pdf_document_id = ?
         AND verification_status = 'APPROVED'
         AND approved_question_id IS NOT NULL
       ORDER BY page_number ASC, sort_order ASC`,
      [docId]
    );

    const seenQ = new Set<string>();
    const bankQuestionIds: string[] = [];
    for (const r of approvedRows) {
      const qid = String(r.approved_question_id || '').trim();
      if (!qid || seenQ.has(qid)) continue;
      if (deps.dbGet('SELECT id FROM questions WHERE id = ?', [qid])) {
        seenQ.add(qid);
        bankQuestionIds.push(qid);
      }
    }

    if (bankQuestionIds.length === 0) {
      const totalExtracted =
        deps.dbGet<{ c: number }>('SELECT COUNT(*) AS c FROM extracted_questions WHERE pdf_document_id = ?', [docId])?.c || 0;
      res.status(400).json({
        error:
          totalExtracted > 0
            ? `No verified questions are ready to publish yet (${totalExtracted} extracted question(s) still need Confirmed Answer A–D). Confirm answers first, then publish.`
            : 'No extracted questions found in this PDF document.',
      });
      return;
    }

    // Ensure published questions reflect the chosen exam scoring rules cleanly
    if (b.sync_question_marks !== false) {
      for (const qid of bankQuestionIds) {
        deps.dbRun('UPDATE questions SET marks = ?, negative_marks = ? WHERE id = ?', [marks, negMarks, qid]);
      }
    }

    const now = new Date().toISOString();
    const defaultEnd = new Date(Date.now() + 90 * 86400000).toISOString();
    const rawStatus = String(b.status || 'live').trim().toLowerCase();
    const status: 'live' | 'scheduled' | 'draft' =
      rawStatus === 'scheduled' || rawStatus === 'draft' ? rawStatus : 'live';
    const examName =
      String(b.name || '').trim() ||
      [doc.exam_name, doc.exam_year, doc.shift].filter(Boolean).join(' ') ||
      String(doc.original_filename || 'Visual PDF Exam').replace(/\.pdf$/i, '');
    const examCategory = String(b.exam_category || doc.exam_name || 'PYQ').trim();
    const examType = String(b.exam_type || 'PYQ Test').trim();
    const durationMinutes = Math.max(5, Number(b.duration_minutes || Math.max(15, Math.min(180, bankQuestionIds.length))));
    const totalQuestions = bankQuestionIds.length;
    const totalMarks = Number((totalQuestions * marks).toFixed(2));
    const passingMarks = Number(b.passing_marks ?? Math.round(totalMarks * 0.33));
    const languageMode = ['en', 'hi', 'bilingual'].includes(String(b.language_mode))
      ? String(b.language_mode)
      : 'bilingual';
    const startDatetime = b.start_datetime ? String(b.start_datetime) : now;
    const endDatetime = b.end_datetime ? String(b.end_datetime) : defaultEnd;
    const resultsPublished = b.results_published === false || b.results_published === 0 ? 0 : 1;
    const admitCardEnabled = b.admit_card_enabled === false || b.admit_card_enabled === 0 ? 0 : 1;
    const allowReattempt = b.allow_reattempt === false || b.allow_reattempt === 0 ? 0 : 1;
    const calculatorEnabled = b.calculator_enabled === false || b.calculator_enabled === 0 ? 0 : 1;
    const maxAttempts = Math.max(0, Number(b.max_attempts || 0));
    const instructions =
      String(b.instructions || '').trim() ||
      '1. Attempt all questions within the allotted duration.\n2. Switch cleanly between English and Hindi anytime inside the CBT window.';
    const description =
      String(b.description || '').trim() ||
      `${examCategory} CBT Paper (${totalQuestions} Questions · ${totalMarks} Marks)`;

    const requestedTargetId = String(b.target_exam_id || doc.published_exam_id || '').trim();
    const existingExam = requestedTargetId
      ? deps.dbGet<any>('SELECT * FROM exams WHERE id = ?', [requestedTargetId])
      : null;

    let examId = existingExam?.id || deps.makeId('exam');

    if (existingExam) {
      deps.dbRun(
        `UPDATE exams SET
          name = ?, exam_category = ?, exam_type = ?, description = ?,
          total_questions = ?, total_marks = ?, passing_marks = ?, duration_minutes = ?,
          positive_marks = ?, negative_marks = ?, language_mode = ?,
          start_datetime = ?, end_datetime = ?, status = ?, instructions = ?,
          is_active = 1, results_published = ?, admit_card_enabled = ?,
          allow_reattempt = ?, max_attempts = ?, calculator_enabled = ?
         WHERE id = ?`,
        [
          examName,
          examCategory,
          examType,
          description,
          totalQuestions,
          totalMarks,
          passingMarks,
          durationMinutes,
          marks,
          negMarks,
          languageMode,
          startDatetime,
          endDatetime,
          status,
          instructions,
          resultsPublished,
          admitCardEnabled,
          allowReattempt,
          maxAttempts,
          calculatorEnabled,
          examId,
        ]
      );
    } else {
      deps.dbRun(
        `INSERT INTO exams (
          id, name, exam_code, exam_category, exam_type, sub_exam, pyq_year, shift,
          description, subject_id, total_questions, total_marks, passing_marks, duration_minutes,
          positive_marks, negative_marks, language_mode, difficulty_level, exam_mode,
          start_datetime, end_datetime, status, instructions, is_active,
          results_published, admit_card_enabled, allow_reattempt, max_attempts,
          require_gate_verification, calculator_enabled, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'Mixed', 'Full Test', ?, ?, ?, ?, 1, ?, ?, ?, ?, 0, ?, ?)`,
        [
          examId,
          examName,
          `PDF-${Date.now().toString().slice(-4)}`,
          examCategory,
          examType,
          doc.exam_name || examCategory,
          doc.exam_year || null,
          doc.shift || null,
          description,
          totalQuestions,
          totalMarks,
          passingMarks,
          durationMinutes,
          marks,
          negMarks,
          languageMode,
          startDatetime,
          endDatetime,
          status,
          instructions,
          resultsPublished,
          admitCardEnabled,
          allowReattempt,
          maxAttempts,
          calculatorEnabled,
          now,
        ]
      );
    }

    deps.dbRun('DELETE FROM exam_questions WHERE exam_id = ?', [examId]);
    bankQuestionIds.forEach((qId, idx) => {
      deps.dbRun('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
        deps.makeId('eq'),
        examId,
        qId,
        idx,
      ]);
    });

    deps.dbRun('UPDATE pdf_documents SET published_exam_id = ?, updated_at = ? WHERE id = ?', [
      examId,
      now,
      docId,
    ]);

    const vaultResult = deps.autoOrganizeIntoVault({
      questionIds: bankQuestionIds,
      folderId: b.folder_id || null,
      fileId: b.file_id || null,
      fileName: examName,
      originalFilename: doc.original_filename || null,
      sourceType: 'official_pyq',
      sourceExam: doc.exam_name || examCategory || 'Visual PYQ Extract',
      sourceYear: doc.exam_year || null,
      shift: doc.shift || null,
      languageMode,
      linkedExamId: examId,
      totalMarks,
      publishStatus: status,
      startDatetime,
      endDatetime,
    });

    deps.worker.syncDocumentMetrics(docId);
    deps.persistDbImmediate();

    const examRow = deps.dbGet<any>('SELECT * FROM exams WHERE id = ?', [examId]);
    const placeholders = bankQuestionIds.map(() => '?').join(', ');
    const bankQuestions = deps.dbAll<any>(
      `SELECT q.*, s.name AS subject_name, t.name AS topic_name
       FROM questions q
       LEFT JOIN subjects s ON q.subject_id = s.id
       LEFT JOIN topics t ON q.topic_id = t.id
       WHERE q.id IN (${placeholders})`,
      bankQuestionIds
    );
    const subjectIds = Array.from(new Set(bankQuestions.map((q) => q.subject_id).filter(Boolean)));
    const topicIds = Array.from(new Set(bankQuestions.map((q) => q.topic_id).filter(Boolean)));
    const subjects =
      subjectIds.length > 0
        ? deps.dbAll<any>(
            `SELECT * FROM subjects WHERE id IN (${subjectIds.map(() => '?').join(', ')})`,
            subjectIds
          )
        : [];
    const topics =
      topicIds.length > 0
        ? deps.dbAll<any>(
            `SELECT * FROM topics WHERE id IN (${topicIds.map(() => '?').join(', ')})`,
            topicIds
          )
        : [];

    res.status(existingExam ? 200 : 201).json({
      success: true,
      exam: { ...examRow, question_ids: bankQuestionIds },
      questions: bankQuestions,
      subjects,
      topics,
      auto_approved_count: autoApprovedCount,
      total_published_questions: bankQuestionIds.length,
      vault_folder: vaultResult?.folder || null,
      vault_file: vaultResult?.file || null,
      vault_question_ids: vaultResult?.question_ids || bankQuestionIds,
    });
  });

  return router;
}
