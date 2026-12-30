import fs from 'fs';
import path from 'path';
import type { GoogleGenAI } from '@google/genai';
import { extractQuestionsFromPdfBatch } from './extractor.js';

export interface QueueManagerDeps {
  dbAll: <T = any>(sql: string, params?: any[]) => T[];
  dbGet: <T = any>(sql: string, params?: any[]) => T | undefined;
  dbRun: (sql: string, params?: any[]) => void;
  persistDbImmediate: () => void;
  makeId: (prefix?: string) => string;
  dataDir: string;
  getGeminiClient: () => GoogleGenAI | null;
}

export function getTempPdfQueueDir(dataDir: string): string {
  const dir = path.join(dataDir, 'tmp_pdf_queue');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function safeUnlinkTempPdf(filePath?: string | null): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore cleanup errors
  }
}

export function createPyqQueueManager(deps: QueueManagerDeps) {
  const tempQueueDir = getTempPdfQueueDir(deps.dataDir);
  let isRunning = false;
  let rerunRequested = false;
  const deletedJobIds = new Set<string>();

  function writeAudit(actionType: string, entityType: string, entityId: string, details: Record<string, any>, actorId = 'queue_worker', actorEmail = 'queue@pariksha.cbt') {
    try {
      deps.dbRun(
        `INSERT INTO ai_audit_logs (id, actor_id, actor_email, action_type, entity_type, entity_id, details_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          deps.makeId('aud'),
          actorId,
          actorEmail,
          actionType,
          entityType,
          entityId,
          JSON.stringify(details),
          new Date().toISOString(),
        ]
      );
    } catch {
      // avoid crashing worker on audit insert
    }
  }

  function reconcileJobStats(jobId: string, overrideFinalStatus?: string): {
    status: string;
    total_pages: number;
    processed_pages: number;
    failed_pages: number;
    pending_pages: number;
    extracted_questions: number;
  } {
    const job = deps.dbGet<any>('SELECT * FROM pyq_ingestion_jobs WHERE id = ?', [jobId]);
    if (!job) {
      return {
        status: 'deleted',
        total_pages: 0,
        processed_pages: 0,
        failed_pages: 0,
        pending_pages: 0,
        extracted_questions: 0,
      };
    }

    const pageStats = deps.dbAll<{ status: string; c: number }>(
      'SELECT status, COUNT(*) AS c FROM pyq_job_pages WHERE job_id = ? GROUP BY status',
      [jobId]
    );

    let completedCount = 0;
    let failedCount = 0;
    let pendingCount = 0;
    for (const row of pageStats) {
      if (row.status === 'completed') completedCount += Number(row.c || 0);
      else if (row.status === 'failed') failedCount += Number(row.c || 0);
      else pendingCount += Number(row.c || 0);
    }

    const totalPages = Number(job.total_pages || completedCount + failedCount + pendingCount);
    const candidateCount =
      deps.dbGet<{ c: number }>(
        'SELECT COUNT(*) AS c FROM pyq_extracted_candidates WHERE job_id = ?',
        [jobId]
      )?.c || 0;

    let nextStatus = overrideFinalStatus || job.status;
    if (!overrideFinalStatus) {
      if (pendingCount > 0) {
        nextStatus = job.status === 'queued' ? 'queued' : 'processing';
      } else if (failedCount === 0) {
        nextStatus = 'completed';
      } else if (completedCount > 0) {
        nextStatus = 'partially_completed';
      } else {
        nextStatus = 'failed';
      }
    }

    // Determine dominant language across candidates or pages
    const langRows = deps.dbAll<{ lang: string; c: number }>(
      `SELECT COALESCE(detected_language, 'en') AS lang, COUNT(*) AS c
       FROM pyq_extracted_candidates
       WHERE job_id = ?
       GROUP BY COALESCE(detected_language, 'en')
       ORDER BY c DESC`,
      [jobId]
    );
    const dominantLanguage =
      langRows.length > 1
        ? 'mixed'
        : langRows[0]?.lang || job.language_detected || 'pending';

    const now = new Date().toISOString();
    const isFinishedSuccess = nextStatus === 'completed';
    if (isFinishedSuccess && job.temp_file_path) {
      safeUnlinkTempPdf(job.temp_file_path);
    }

    deps.dbRun(
      `UPDATE pyq_ingestion_jobs SET
        status = ?,
        processed_pages = ?,
        failed_pages = ?,
        extracted_questions = ?,
        language_detected = ?,
        temp_file_path = ?,
        completed_at = ?,
        updated_at = ?
       WHERE id = ?`,
      [
        nextStatus,
        completedCount,
        failedCount,
        candidateCount,
        dominantLanguage,
        isFinishedSuccess ? null : job.temp_file_path,
        pendingCount === 0 ? now : null,
        now,
        jobId,
      ]
    );

    const docStatus =
      nextStatus === 'completed'
        ? 'extracted_staging'
        : nextStatus === 'partially_completed'
        ? 'partially_completed'
        : nextStatus === 'failed'
        ? 'extraction_failed'
        : nextStatus === 'paused_needs_pdf'
        ? 'paused_needs_pdf'
        : nextStatus;

    deps.dbRun(
      `UPDATE pyq_documents SET
        page_count = CASE WHEN ? > 0 THEN ? ELSE page_count END,
        language_detected = CASE WHEN ? != 'pending' THEN ? ELSE language_detected END,
        pdf_type = COALESCE(?, pdf_type),
        ingestion_status = ?,
        updated_at = ?
       WHERE id = ?`,
      [
        totalPages,
        totalPages,
        dominantLanguage,
        dominantLanguage,
        job.pdf_type || null,
        docStatus,
        now,
        job.document_id,
      ]
    );

    deps.persistDbImmediate();

    return {
      status: nextStatus,
      total_pages: totalPages,
      processed_pages: completedCount,
      failed_pages: failedCount,
      pending_pages: pendingCount,
      extracted_questions: candidateCount,
    };
  }

  async function processSingleJob(job: any): Promise<void> {
    if (deletedJobIds.has(job.id)) return;

    const doc = deps.dbGet<any>('SELECT * FROM pyq_documents WHERE id = ?', [job.document_id]);
    if (!doc) {
      safeUnlinkTempPdf(job.temp_file_path);
      deps.dbRun(
        `UPDATE pyq_ingestion_jobs SET status = 'failed', temp_file_path = NULL, last_error = ?, updated_at = ? WHERE id = ?`,
        ['Referenced PYQ document metadata no longer exists.', new Date().toISOString(), job.id]
      );
      deps.persistDbImmediate();
      return;
    }

    if (!job.temp_file_path || !fs.existsSync(job.temp_file_path)) {
      deps.dbRun(
        `UPDATE pyq_ingestion_jobs SET status = 'paused_needs_pdf', last_error = ?, updated_at = ? WHERE id = ?`,
        [
          'Temporary server PDF slice is missing. Click Retry and pull from Google Drive or re-select PDF to resume remaining pages.',
          new Date().toISOString(),
          job.id,
        ]
      );
      deps.dbRun(
        `UPDATE pyq_documents SET ingestion_status = 'paused_needs_pdf', updated_at = ? WHERE id = ?`,
        [new Date().toISOString(), job.document_id]
      );
      deps.persistDbImmediate();
      return;
    }

    const batchSize = Math.max(1, Math.min(5, Number(job.batch_size || 2)));
    const startNow = new Date().toISOString();
    deps.dbRun(
      `UPDATE pyq_ingestion_jobs SET status = 'processing', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`,
      [startNow, startNow, job.id]
    );
    deps.dbRun(
      `UPDATE pyq_documents SET ingestion_status = 'processing', updated_at = ? WHERE id = ?`,
      [startNow, job.document_id]
    );
    deps.persistDbImmediate();

    while (!deletedJobIds.has(job.id)) {
      // Never re-process already-completed pages
      const pendingRows = deps.dbAll<{ page_number: number }>(
        `SELECT page_number FROM pyq_job_pages
         WHERE job_id = ? AND status IN ('pending', 'processing')
         ORDER BY page_number ASC
         LIMIT ?`,
        [job.id, batchSize]
      );

      if (pendingRows.length === 0) {
        break;
      }

      const pageNumbers = pendingRows.map((r) => Number(r.page_number));
      const placeholders = pageNumbers.map(() => '?').join(', ');
      const batchStartMs = Date.now();
      const batchNow = new Date().toISOString();

      deps.dbRun(
        `UPDATE pyq_job_pages SET status = 'processing', last_error = NULL, updated_at = ?
         WHERE job_id = ? AND page_number IN (${placeholders})`,
        [batchNow, job.id, ...pageNumbers]
      );
      deps.persistDbImmediate();

      try {
        const result = await extractQuestionsFromPdfBatch({
          getGeminiClient: deps.getGeminiClient,
          pdfPath: job.temp_file_path,
          pageNumbers,
          originalFilename: doc.original_filename,
          examNameHint: doc.exam_name,
          examYearHint: doc.exam_year,
          shiftHint: doc.shift,
        });

        if (deletedJobIds.has(job.id)) {
          return;
        }

        const elapsedMs = Math.max(1, Date.now() - batchStartMs);
        const perPageMs = Math.round(elapsedMs / Math.max(1, pageNumbers.length));
        const doneAt = new Date().toISOString();

        // Insert extracted staging candidates page-by-page idempotently
        for (const pageNum of pageNumbers) {
          deps.dbRun(
            'DELETE FROM pyq_extracted_candidates WHERE job_id = ? AND page_number = ?',
            [job.id, pageNum]
          );
          const pageCands = result.candidates.filter((c) => c.page_number === pageNum);

          for (const c of pageCands) {
            deps.dbRun(
              `INSERT INTO pyq_extracted_candidates (
                id, job_id, document_id, exam_pattern_id, original_filename,
                page_number, candidate_index_on_page, exam_name, exam_year, shift,
                question_text_raw, question_en, question_hi,
                option_a, option_b, option_c, option_d,
                correct_answer, explanation_raw, subject_name, topic_name,
                detected_language, has_diagram_hint, diagram_description,
                confidence_score, extraction_status, raw_json, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unverified_extracted', ?, ?, ?)`,
              [
                deps.makeId('cand'),
                job.id,
                job.document_id,
                doc.exam_pattern_id || null,
                doc.original_filename,
                pageNum,
                c.candidate_index_on_page,
                c.exam_name || doc.exam_name || null,
                c.exam_year || doc.exam_year || null,
                c.shift || doc.shift || null,
                c.question_text_raw,
                c.question_en || null,
                c.question_hi || null,
                c.option_a || null,
                c.option_b || null,
                c.option_c || null,
                c.option_d || null,
                c.correct_answer || null,
                c.explanation_raw || null,
                c.subject_name || null,
                c.topic_name || null,
                c.detected_language,
                c.has_diagram_hint ? 1 : 0,
                c.diagram_description || null,
                c.confidence_score,
                c.raw_json,
                doneAt,
                doneAt,
              ]
            );
          }

          const pageLang = result.pageLanguages.get(pageNum) || result.batchLanguage || 'en';
          deps.dbRun(
            `UPDATE pyq_job_pages SET
              status = 'completed',
              extracted_count = ?,
              detected_language = ?,
              processing_ms = ?,
              last_error = NULL,
              updated_at = ?
             WHERE job_id = ? AND page_number = ?`,
            [pageCands.length, pageLang, perPageMs, doneAt, job.id, pageNum]
          );
        }

        deps.dbRun(
          `UPDATE pyq_ingestion_jobs SET pdf_type = ?, last_error = NULL, updated_at = ? WHERE id = ?`,
          [result.pdfType, doneAt, job.id]
        );
        deps.dbRun(
          `UPDATE pyq_documents SET pdf_type = ?, updated_at = ? WHERE id = ?`,
          [result.pdfType, doneAt, job.document_id]
        );
        reconcileJobStats(job.id);
      } catch (err: any) {
        if (deletedJobIds.has(job.id)) {
          return;
        }
        const errMsg = String(err?.message || err || 'Extraction failed').slice(0, 600);
        const failAt = new Date().toISOString();
        deps.dbRun(
          `UPDATE pyq_job_pages SET
            status = 'failed',
            retry_count = retry_count + 1,
            last_error = ?,
            updated_at = ?
           WHERE job_id = ? AND page_number IN (${placeholders})`,
          [errMsg, failAt, job.id, ...pageNumbers]
        );
        deps.dbRun(
          `UPDATE pyq_ingestion_jobs SET last_error = ?, error_summary = ?, updated_at = ? WHERE id = ?`,
          [errMsg, `Page(s) ${pageNumbers.join(', ')}: ${errMsg}`, failAt, job.id]
        );
        reconcileJobStats(job.id);
      }

      // Yield briefly to avoid starving API HTTP requests
      await new Promise((r) => setTimeout(r, 150));
    }

    if (!deletedJobIds.has(job.id)) {
      const summary = reconcileJobStats(job.id);
      writeAudit('pyq_extraction_job_finished', 'pyq_ingestion_job', job.id, {
        document_id: job.document_id,
        original_filename: doc.original_filename,
        ...summary,
      });
      deps.persistDbImmediate();
    }
  }

  async function processLoop(): Promise<void> {
    if (isRunning) {
      rerunRequested = true;
      return;
    }
    isRunning = true;
    try {
      do {
        rerunRequested = false;
        while (true) {
          const nextJob = deps.dbGet<any>(
            `SELECT * FROM pyq_ingestion_jobs
             WHERE status IN ('processing', 'queued')
             ORDER BY CASE WHEN status = 'processing' THEN 0 ELSE 1 END, created_at ASC
             LIMIT 1`
          );
          if (!nextJob) break;
          await processSingleJob(nextJob);
        }
      } while (rerunRequested);
    } finally {
      isRunning = false;
    }
  }

  function triggerWorker(): void {
    setImmediate(() => {
      void processLoop();
    });
  }

  function enqueueJob(params: {
    documentId: string;
    tempFilePath: string;
    totalPages: number;
    batchSize?: number;
    createdBy?: string;
    actorId?: string;
    actorEmail?: string;
  }) {
    const jobId = deps.makeId('job');
    const now = new Date().toISOString();
    const safeBatchSize = Math.max(1, Math.min(5, Number(params.batchSize || 2)));

    deps.dbRun(
      `INSERT INTO pyq_ingestion_jobs (
        id, document_id, status, total_pages, processed_pages, failed_pages,
        extracted_questions, retry_count, batch_size, temp_file_path, created_by,
        created_at, updated_at
      ) VALUES (?, ?, 'queued', ?, 0, 0, 0, 0, ?, ?, ?, ?, ?)`,
      [
        jobId,
        params.documentId,
        params.totalPages,
        safeBatchSize,
        params.tempFilePath,
        params.createdBy || 'admin',
        now,
        now,
      ]
    );

    for (let p = 1; p <= params.totalPages; p++) {
      deps.dbRun(
        `INSERT INTO pyq_job_pages (
          id, job_id, document_id, page_number, status, extracted_count, retry_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'pending', 0, 0, ?, ?)`,
        [deps.makeId('jpage'), jobId, params.documentId, p, now, now]
      );
    }

    deps.dbRun(
      `UPDATE pyq_documents SET page_count = ?, ingestion_status = 'queued', updated_at = ? WHERE id = ?`,
      [params.totalPages, now, params.documentId]
    );

    writeAudit(
      'pyq_extraction_job_queued',
      'pyq_ingestion_job',
      jobId,
      {
        document_id: params.documentId,
        total_pages: params.totalPages,
        batch_size: safeBatchSize,
      },
      params.actorId || 'admin',
      params.actorEmail || params.createdBy || 'admin'
    );

    deps.persistDbImmediate();
    triggerWorker();

    return deps.dbGet<any>('SELECT * FROM pyq_ingestion_jobs WHERE id = ?', [jobId]);
  }

  function retryJob(params: {
    jobId: string;
    newTempFilePath?: string;
    actorId?: string;
    actorEmail?: string;
  }) {
    const job = deps.dbGet<any>('SELECT * FROM pyq_ingestion_jobs WHERE id = ?', [params.jobId]);
    if (!job) {
      throw new Error('Ingestion job not found.');
    }

    const tempPathToUse = params.newTempFilePath || job.temp_file_path;
    if (params.newTempFilePath && job.temp_file_path && job.temp_file_path !== params.newTempFilePath) {
      safeUnlinkTempPdf(job.temp_file_path);
    }

    if (!tempPathToUse || !fs.existsSync(tempPathToUse)) {
      throw new Error(
        'Temp PDF file is not on server disk. Supply the PDF via Google Drive or re-select the PDF to resume failed pages.'
      );
    }

    const now = new Date().toISOString();
    // Preserve completed pages! Only reset failed or interrupted processing pages.
    deps.dbRun(
      `UPDATE pyq_job_pages SET status = 'pending', last_error = NULL, updated_at = ?
       WHERE job_id = ? AND status IN ('failed', 'processing')`,
      [now, job.id]
    );

    const remainingPending =
      deps.dbGet<{ c: number }>(
        "SELECT COUNT(*) AS c FROM pyq_job_pages WHERE job_id = ? AND status != 'completed'",
        [job.id]
      )?.c || 0;

    if (remainingPending === 0) {
      return reconcileJobStats(job.id);
    }

    deps.dbRun(
      `UPDATE pyq_ingestion_jobs SET
        status = 'queued',
        temp_file_path = ?,
        retry_count = retry_count + 1,
        last_error = NULL,
        completed_at = NULL,
        updated_at = ?
       WHERE id = ?`,
      [tempPathToUse, now, job.id]
    );
    deps.dbRun(
      `UPDATE pyq_documents SET ingestion_status = 'queued', updated_at = ? WHERE id = ?`,
      [now, job.document_id]
    );

    writeAudit(
      'pyq_extraction_job_retried',
      'pyq_ingestion_job',
      job.id,
      { remaining_pending_pages: remainingPending },
      params.actorId || 'admin',
      params.actorEmail || 'admin'
    );
    deps.persistDbImmediate();
    triggerWorker();

    return deps.dbGet<any>('SELECT * FROM pyq_ingestion_jobs WHERE id = ?', [job.id]);
  }

  function deleteJob(jobId: string, actorId = 'admin', actorEmail = 'admin') {
    const job = deps.dbGet<any>('SELECT * FROM pyq_ingestion_jobs WHERE id = ?', [jobId]);
    if (!job) return false;

    deletedJobIds.add(jobId);
    safeUnlinkTempPdf(job.temp_file_path);

    deps.dbRun('DELETE FROM pyq_extracted_candidates WHERE job_id = ?', [jobId]);
    deps.dbRun('DELETE FROM pyq_job_pages WHERE job_id = ?', [jobId]);
    deps.dbRun('DELETE FROM pyq_ingestion_jobs WHERE id = ?', [jobId]);

    const otherJobs =
      deps.dbGet<{ c: number }>(
        'SELECT COUNT(*) AS c FROM pyq_ingestion_jobs WHERE document_id = ?',
        [job.document_id]
      )?.c || 0;
    if (otherJobs === 0) {
      deps.dbRun(
        `UPDATE pyq_documents SET ingestion_status = 'archived_in_drive', updated_at = ? WHERE id = ?`,
        [new Date().toISOString(), job.document_id]
      );
    }

    writeAudit(
      'pyq_extraction_job_deleted',
      'pyq_ingestion_job',
      jobId,
      { document_id: job.document_id },
      actorId,
      actorEmail
    );
    deps.persistDbImmediate();
    return true;
  }

  function resumeOnStartup(): { resumedJobs: number; pausedJobs: number } {
    const now = new Date().toISOString();
    // Any page stuck in 'processing' when server crashed/restarted goes back to 'pending'
    deps.dbRun(
      `UPDATE pyq_job_pages SET status = 'pending', updated_at = ? WHERE status = 'processing'`,
      [now]
    );

    const incompleteJobs = deps.dbAll<any>(
      `SELECT * FROM pyq_ingestion_jobs WHERE status IN ('processing', 'queued') ORDER BY created_at ASC`
    );

    let resumedJobs = 0;
    let pausedJobs = 0;

    for (const job of incompleteJobs) {
      if (job.temp_file_path && fs.existsSync(job.temp_file_path)) {
        deps.dbRun(
          `UPDATE pyq_ingestion_jobs SET status = 'queued', updated_at = ? WHERE id = ?`,
          [now, job.id]
        );
        resumedJobs++;
      } else {
        deps.dbRun(
          `UPDATE pyq_ingestion_jobs SET status = 'paused_needs_pdf', last_error = ?, updated_at = ? WHERE id = ?`,
          [
            'Server restarted and temporary PDF file was unavailable. Re-attach PDF or pull from Google Drive to resume.',
            now,
            job.id,
          ]
        );
        deps.dbRun(
          `UPDATE pyq_documents SET ingestion_status = 'paused_needs_pdf', updated_at = ? WHERE id = ?`,
          [now, job.document_id]
        );
        pausedJobs++;
      }
    }

    if (incompleteJobs.length > 0) {
      deps.persistDbImmediate();
    }
    if (resumedJobs > 0) {
      triggerWorker();
    }
    return { resumedJobs, pausedJobs };
  }

  return {
    tempQueueDir,
    enqueueJob,
    retryJob,
    deleteJob,
    resumeOnStartup,
    triggerWorker,
    isWorkerBusy: () => isRunning,
  };
}
