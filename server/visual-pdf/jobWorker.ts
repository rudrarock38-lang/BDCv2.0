import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import type { GoogleGenAI } from '@google/genai';
import {
  computeAdaptiveDpi,
  enhancePageImageForOcr,
  inspectSourcePdf,
  renderPdfPageToPng,
} from './pdfRenderer.js';
import {
  clampNormBox,
  cropRegionFromPageImage,
  detectMissingStemDiagramBox,
  normBoxToPixels,
  type NormBox1000,
} from './imageCropper.js';
import {
  batchTranslatePageQuestions,
  computeQuestionContentHash,
  extractVisualQuestionsFromPage,
  extractVisualQuestionsFromPageBatch,
  isGeminiQuotaRateLimited,
  normalizeQuestionNumKey,
  type BatchTranslationInputItem,
} from './visionExtractor.js';
import { extractVisualQuestionsOffline } from './offlineExtractor.js';

export type VisualExtractionMode = 'standard' | 'hybrid_auto' | 'offline_ocr' | 'ai_batch' | 'manual_render';

export interface VisualWorkerDeps {
  dbAll: <T = any>(sql: string, params?: any[]) => T[];
  dbGet: <T = any>(sql: string, params?: any[]) => T | undefined;
  dbRun: (sql: string, params?: any[]) => void;
  persistDbImmediate: () => void;
  makeId: (prefix?: string) => string;
  dataDir: string;
  getGeminiClient: () => GoogleGenAI | null;
  getGeminiClients?: () => GoogleGenAI[];
}

export function getVisualPdfStoreDir(dataDir: string): string {
  const dir = path.join(dataDir, 'visual_pdf_store');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function createVisualPdfWorker(deps: VisualWorkerDeps) {
  const storeDir = getVisualPdfStoreDir(deps.dataDir);
  let isRunning = false;
  let rerunRequested = false;
  const cancelledJobIds = new Set<string>();
  const deletedDocIds = new Set<string>();

  function getClientPool(): GoogleGenAI[] {
    if (deps.getGeminiClients) return deps.getGeminiClients();
    const c = deps.getGeminiClient();
    return c ? [c] : [];
  }

  function syncDocumentMetrics(docId: string, jobId?: string) {
    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [docId]);
    if (!doc) return;

    const pageStats = deps.dbAll<{ render_status: string; extraction_status: string; c: number }>(
      'SELECT render_status, extraction_status, COUNT(*) AS c FROM pdf_pages WHERE pdf_document_id = ? GROUP BY render_status, extraction_status',
      [docId]
    );

    let total = Number(doc.total_pages || 0);
    let rendered = 0;
    let processed = 0;
    let failed = 0;
    let pending = 0;
    let cancelled = 0;

    for (const r of pageStats) {
      const cnt = Number(r.c || 0);
      if (r.render_status === 'rendered') rendered += cnt;
      if (r.extraction_status === 'completed') processed += cnt;
      else if (r.extraction_status === 'failed') failed += cnt;
      else if (r.extraction_status === 'cancelled') cancelled += cnt;
      else pending += cnt;
    }

    const totalPagesRow = deps.dbGet<{ c: number }>(
      'SELECT COUNT(*) AS c FROM pdf_pages WHERE pdf_document_id = ?',
      [docId]
    );
    if ((totalPagesRow?.c || 0) > 0) total = Number(totalPagesRow!.c);

    const detectedSum =
      deps.dbGet<{ s: number }>(
        'SELECT COALESCE(SUM(detected_blocks_count), 0) AS s FROM pdf_pages WHERE pdf_document_id = ?',
        [docId]
      )?.s || 0;
    const extractedCount =
      deps.dbGet<{ c: number }>(
        'SELECT COUNT(*) AS c FROM extracted_questions WHERE pdf_document_id = ?',
        [docId]
      )?.c || 0;
    const needsReviewCount =
      deps.dbGet<{ c: number }>(
        "SELECT COUNT(*) AS c FROM extracted_questions WHERE pdf_document_id = ? AND verification_status = 'NEEDS_REVIEW'",
        [docId]
      )?.c || 0;
    const assetsCount =
      deps.dbGet<{ c: number }>(
        'SELECT COUNT(*) AS c FROM visual_assets WHERE pdf_document_id = ?',
        [docId]
      )?.c || 0;

    // Progress weights: 25% rendering + 75% visual extraction
    const renderPct = total > 0 ? (rendered / total) * 25 : 0;
    const extractPct = total > 0 ? ((processed + failed) / total) * 75 : 0;
    const progressPercent = Number(Math.min(100, renderPct + extractPct).toFixed(1));

    const activeJob = jobId
      ? deps.dbGet<any>('SELECT * FROM extraction_jobs WHERE id = ?', [jobId])
      : deps.dbGet<any>(
          'SELECT * FROM extraction_jobs WHERE pdf_document_id = ? ORDER BY created_at DESC LIMIT 1',
          [docId]
        );

    let nextDocStatus = doc.status;
    let nextJobStatus = activeJob?.status || 'QUEUED';

    if (activeJob && cancelledJobIds.has(activeJob.id)) {
      nextDocStatus = 'cancelled';
      nextJobStatus = 'CANCELLED';
    } else if (pending === 0 && total > 0) {
      if (cancelled > 0 && processed === 0) {
        nextDocStatus = 'cancelled';
        nextJobStatus = 'CANCELLED';
      } else if (failed === 0) {
        nextDocStatus = 'completed';
        nextJobStatus = 'COMPLETED';
      } else if (processed > 0) {
        nextDocStatus = 'partially_completed';
        nextJobStatus = 'PARTIALLY_COMPLETED';
      } else {
        nextDocStatus = 'failed';
        nextJobStatus = 'FAILED';
      }
    }

    const now = new Date().toISOString();
    deps.dbRun(
      `UPDATE pdf_documents SET
        total_pages = ?,
        status = ?,
        progress_percent = ?,
        detected_questions_count = ?,
        extracted_questions_count = ?,
        needs_review_count = ?,
        failed_pages_count = ?,
        assets_count = ?,
        updated_at = ?
       WHERE id = ?`,
      [
        total,
        nextDocStatus,
        progressPercent,
        detectedSum,
        extractedCount,
        needsReviewCount,
        failed,
        assetsCount,
        now,
        docId,
      ]
    );

    if (activeJob) {
      const done = ['COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED', 'CANCELLED'].includes(nextJobStatus);
      deps.dbRun(
        `UPDATE extraction_jobs SET
          status = ?,
          total_pages = ?,
          rendered_pages = ?,
          processed_pages = ?,
          failed_pages = ?,
          detected_questions = ?,
          extracted_questions = ?,
          assets_created = ?,
          completed_at = COALESCE(completed_at, ?),
          updated_at = ?
         WHERE id = ?`,
        [
          nextJobStatus,
          total,
          rendered,
          processed,
          failed,
          detectedSum,
          extractedCount,
          assetsCount,
          done ? now : null,
          now,
          activeJob.id,
        ]
      );
    }

    deps.persistDbImmediate();
  }

  async function processSinglePageExtraction(params: {
    doc: any;
    pageRow: any;
    jobId?: string;
    forceHighDpi?: boolean;
    engineOverride?: VisualExtractionMode;
  }): Promise<{
    extractedCount: number;
    assetsCreated: number;
    answerKeyCount: number;
    pageType: string;
    engineUsed?: string;
  }> {
    const { doc, pageRow, jobId, forceHighDpi, engineOverride } = params;
    const mode = (engineOverride || doc.extraction_mode || 'standard') as VisualExtractionMode;
    const pageStart = Date.now();
    const docStoreDir = path.join(storeDir, doc.id);
    const pagesDir = path.join(docStoreDir, 'pages');
    const cropsDir = path.join(docStoreDir, 'crops');
    if (!fs.existsSync(pagesDir)) fs.mkdirSync(pagesDir, { recursive: true });
    if (!fs.existsSync(cropsDir)) fs.mkdirSync(cropsDir, { recursive: true });

    let pageImagePath = pageRow.image_path;
    let pageWidth = Number(pageRow.width || 0);
    let pageHeight = Number(pageRow.height || 0);
    let currentDpi = Number(pageRow.dpi || 300);

    // Ensure Stage B high-resolution render exists (or upgrade to 360 DPI if requested)
    const needsRender =
      !pageImagePath ||
      !fs.existsSync(pageImagePath) ||
      pageWidth < 50 ||
      pageHeight < 50 ||
      (forceHighDpi && currentDpi < 350);

    if (needsRender) {
      const insp = await inspectSourcePdf(doc.storage_path);
      const dim = insp.pageDimensions.find((d) => d.pageNumber === pageRow.page_number);
      const desiredDpi = forceHighDpi ? 360 : 300;
      const targetDpi = computeAdaptiveDpi(dim?.widthPt || 612, dim?.heightPt || 792, desiredDpi);
      const outPng = path.join(pagesDir, `page_${pageRow.page_number}.png`);
      const rendered = await renderPdfPageToPng({
        pdfPath: doc.storage_path,
        pageNumber: pageRow.page_number,
        outputPngPath: outPng,
        dpi: targetDpi,
      });
      pageImagePath = rendered.imagePath;
      pageWidth = rendered.width;
      pageHeight = rendered.height;
      currentDpi = rendered.dpi;
      deps.dbRun(
        `UPDATE pdf_pages SET image_path = ?, width = ?, height = ?, dpi = ?, render_status = 'rendered', updated_at = ? WHERE id = ?`,
        [pageImagePath, pageWidth, pageHeight, rendered.dpi, new Date().toISOString(), pageRow.id]
      );
      deps.persistDbImmediate();
    }

    let enhancedScanBuf: Buffer | null = null;
    if (forceHighDpi) {
      try {
        enhancedScanBuf = await enhancePageImageForOcr(pageImagePath);
      } catch {
        enhancedScanBuf = null;
      }
    }

    const pool = getClientPool();
    let aiResult;
    let engineUsed = 'gemini_ai';

    if (mode === 'offline_ocr') {
      aiResult = await extractVisualQuestionsOffline({
        pageImagePath,
        enhancedImageBuffer: enhancedScanBuf,
        pageNumber: pageRow.page_number,
        dataDir: deps.dataDir,
      });
      engineUsed = 'offline_ocr';
    } else if (mode === 'hybrid_auto' && (pool.length === 0 || isGeminiQuotaRateLimited(pool.length))) {
      aiResult = await extractVisualQuestionsOffline({
        pageImagePath,
        enhancedImageBuffer: enhancedScanBuf,
        pageNumber: pageRow.page_number,
        dataDir: deps.dataDir,
      });
      engineUsed = 'offline_ocr';
    } else {
      try {
        try {
          aiResult = await extractVisualQuestionsFromPage({
            getGeminiClient: deps.getGeminiClient,
            getGeminiClients: deps.getGeminiClients,
            pageImagePath,
            enhancedImageBuffer: enhancedScanBuf,
            singlePagePdfBuffer: null,
            pageNumber: pageRow.page_number,
            originalFilename: doc.original_filename,
            examNameHint: doc.exam_name,
            preferLiteModel: mode === 'hybrid_auto' || mode === 'ai_batch',
          });
        } catch (firstErr) {
          if (mode === 'hybrid_auto') throw firstErr;
          // Auto-retry once with contrast-normalized sharpened OCR image before failing the page
          const retryBuf = await enhancePageImageForOcr(pageImagePath).catch(() => null);
          if (!retryBuf) throw firstErr;
          aiResult = await extractVisualQuestionsFromPage({
            getGeminiClient: deps.getGeminiClient,
            getGeminiClients: deps.getGeminiClients,
            pageImagePath,
            enhancedImageBuffer: retryBuf,
            singlePagePdfBuffer: null,
            pageNumber: pageRow.page_number,
            originalFilename: doc.original_filename,
            examNameHint: doc.exam_name,
            preferLiteModel: mode === 'ai_batch',
          });
        }

        // If a non-cover, non-answer-key page yielded 0 questions on first pass, retry once with enhanced contrast scan
        if (
          aiResult.questions.length === 0 &&
          aiResult.answer_key_entries.length === 0 &&
          aiResult.page_type !== 'COVER' &&
          aiResult.page_type !== 'ANSWER_KEY_PAGE' &&
          !enhancedScanBuf &&
          !isGeminiQuotaRateLimited(pool.length)
        ) {
          try {
            const retryBuf = await enhancePageImageForOcr(pageImagePath);
            const retryResult = await extractVisualQuestionsFromPage({
              getGeminiClient: deps.getGeminiClient,
              getGeminiClients: deps.getGeminiClients,
              pageImagePath,
              enhancedImageBuffer: retryBuf,
              singlePagePdfBuffer: null,
              pageNumber: pageRow.page_number,
              originalFilename: doc.original_filename,
              examNameHint: doc.exam_name,
              preferLiteModel: mode === 'hybrid_auto' || mode === 'ai_batch',
            });
            if (retryResult.questions.length > 0 || retryResult.answer_key_entries.length > 0) {
              aiResult = retryResult;
            }
          } catch {
            // keep initial empty result cleanly
          }
        }
      } catch (aiErr) {
        if (mode === 'hybrid_auto') {
          aiResult = await extractVisualQuestionsOffline({
            pageImagePath,
            enhancedImageBuffer: enhancedScanBuf,
            pageNumber: pageRow.page_number,
            dataDir: deps.dataDir,
          });
          engineUsed = 'offline_ocr_fallback';
        } else {
          throw aiErr;
        }
      }
    }

    if ((jobId && cancelledJobIds.has(jobId)) || deletedDocIds.has(doc.id)) {
      return { extractedCount: 0, assetsCreated: 0, answerKeyCount: 0, pageType: 'CANCELLED', engineUsed };
    }

    const figureKeywordRe =
      /\b(figure|diagram|chart|graph|table|mirror|water\s*image|paper|fold(?:ed|ing)?|embedded|dice|cube|venn|matrix|pattern|triangle|circle|quadrilateral|polygon|angle|circuit|shown\s+below|given\s+below)\b|आकृति|चित्र|ग्राफ|सारणी|पाई|पासा|दर्पण|जल\s*प्रतिबिम्ब|कागज|मोड़|वेन|त्रिभुज|वृत्त/i;

    const persistResult = await persistAiPageExtraction({
      doc,
      pageRow,
      pageImagePath,
      pageWidth,
      pageHeight,
      cropsDir,
      aiResult,
      pageStart,
      appendMode: false,
      figureKeywordRe,
      skipAutoTranslation: engineUsed.startsWith('offline_ocr') || isGeminiQuotaRateLimited(pool.length),
    });
    return { ...persistResult, engineUsed };
  }

  function mapSubBoxToFullPage(box: NormBox1000 | null, region: NormBox1000): NormBox1000 | null {
    if (!box) return null;
    const rH = Math.max(1, region[2] - region[0]);
    const rW = Math.max(1, region[3] - region[1]);
    return clampNormBox([
      region[0] + Math.round((box[0] / 1000) * rH),
      region[1] + Math.round((box[1] / 1000) * rW),
      region[0] + Math.round((box[2] / 1000) * rH),
      region[1] + Math.round((box[3] / 1000) * rW),
    ]);
  }

  async function persistAiPageExtraction(params: {
    doc: any;
    pageRow: any;
    pageImagePath: string;
    pageWidth: number;
    pageHeight: number;
    cropsDir: string;
    aiResult: Awaited<ReturnType<typeof extractVisualQuestionsFromPage>>;
    pageStart: number;
    appendMode: boolean;
    targetInsertBaseOrder?: number;
    regionBbox?: NormBox1000;
    figureKeywordRe: RegExp;
    skipAutoTranslation?: boolean;
  }): Promise<{ extractedCount: number; assetsCreated: number; answerKeyCount: number; pageType: string; questionIds: string[] }> {
    const {
      doc,
      pageRow,
      pageImagePath,
      pageWidth,
      pageHeight,
      cropsDir,
      aiResult,
      pageStart,
      appendMode,
      targetInsertBaseOrder,
      regionBbox,
      figureKeywordRe,
      skipAutoTranslation,
    } = params;

    if (regionBbox) {
      for (const q of aiResult.questions) {
        q.full_block_box = mapSubBoxToFullPage(q.full_block_box, regionBbox) || regionBbox;
        q.question_text_box = mapSubBoxToFullPage(q.question_text_box, regionBbox);
        q.main_diagram_box = mapSubBoxToFullPage(q.main_diagram_box, regionBbox);
        q.shared_diagram_box = mapSubBoxToFullPage(q.shared_diagram_box, regionBbox);
        q.supporting_diagram_boxes = q.supporting_diagram_boxes
          .map((b) => mapSubBoxToFullPage(b, regionBbox))
          .filter((b): b is NormBox1000 => b !== null);
        for (const o of q.options) {
          o.option_image_box = mapSubBoxToFullPage(o.option_image_box, regionBbox);
        }
      }
    }

    // 1) Recover any missing stem diagram (`main_diagram_box`) BEFORE cropping when options or text indicate a visual figure
    const recoverStemDiagramsTask = (async () => {
      if (pageWidth < 100 || pageHeight < 100) return;
      for (const q of aiResult.questions) {
        if (q.main_diagram_box || q.shared_diagram_box || !q.full_block_box) continue;
        const optBoxes = q.options
          .map((o) => o.option_image_box)
          .filter((b): b is NormBox1000 => Array.isArray(b) && b.length === 4);
        const textCombined = `${q.question_en || ''} ${q.question_hi || ''} ${q.question_text_raw || ''}`;
        const hasSignal =
          q.has_stem_diagram ||
          Boolean(q.diagram_description) ||
          optBoxes.length >= 2 ||
          figureKeywordRe.test(textCombined);
        if (!hasSignal) continue;

        const recovered = await detectMissingStemDiagramBox({
          pageImagePath,
          pageWidth,
          pageHeight,
          fullBlockBox: q.full_block_box,
          questionTextBox: q.question_text_box,
          optionImageBoxes: optBoxes,
          forceHint: q.has_stem_diagram || figureKeywordRe.test(textCombined) || optBoxes.length >= 2,
        });
        if (recovered) {
          q.main_diagram_box = recovered;
          q.has_stem_diagram = true;
        }
      }
    })();

    // 2) Automatically make extracted questions bilingual (EN <-> HI) concurrently with stem recovery
    const translationTask = (async () => {
      if (skipAutoTranslation || aiResult.questions.length === 0 || getClientPool().length === 0) return;
      const batchInputs: BatchTranslationInputItem[] = [];
      for (let idx = 0; idx < aiResult.questions.length; idx++) {
        const q = aiResult.questions[idx];
        const optByKey = new Map(q.options.map((o) => [o.option_key, o]));
        const optA = optByKey.get('A');
        const optB = optByKey.get('B');
        const optC = optByKey.get('C');
        const optD = optByKey.get('D');

        const needHi =
          (!q.question_hi && Boolean(q.question_en)) ||
          Boolean(optA?.text_en && !optA?.text_hi) ||
          Boolean(optB?.text_en && !optB?.text_hi) ||
          Boolean(optC?.text_en && !optC?.text_hi) ||
          Boolean(optD?.text_en && !optD?.text_hi) ||
          Boolean(q.explanation_en && !q.explanation_hi);

        const needEn =
          (!q.question_en && Boolean(q.question_hi)) ||
          Boolean(optA?.text_hi && !optA?.text_en) ||
          Boolean(optB?.text_hi && !optB?.text_en) ||
          Boolean(optC?.text_hi && !optC?.text_en) ||
          Boolean(optD?.text_hi && !optD?.text_en) ||
          Boolean(q.explanation_hi && !q.explanation_en);

        if (needHi || needEn) {
          batchInputs.push({
            id: String(idx),
            need_hi: needHi,
            need_en: needEn,
            question_en: q.question_en || '',
            question_hi: q.question_hi || '',
            option_a_en: optA?.text_en || '',
            option_a_hi: optA?.text_hi || '',
            option_b_en: optB?.text_en || '',
            option_b_hi: optB?.text_hi || '',
            option_c_en: optC?.text_en || '',
            option_c_hi: optC?.text_hi || '',
            option_d_en: optD?.text_en || '',
            option_d_hi: optD?.text_hi || '',
            explanation_en: q.explanation_en || '',
            explanation_hi: q.explanation_hi || '',
          });
        }
      }

      if (batchInputs.length > 0) {
        const translatedMap = await batchTranslatePageQuestions({
          getGeminiClient: deps.getGeminiClient,
          getGeminiClients: deps.getGeminiClients,
          items: batchInputs,
        });
        for (const [idxStr, tr] of translatedMap.entries()) {
          const q = aiResult.questions[Number(idxStr)];
          if (!q) continue;
          const wasNative = q.translation_status === 'NATIVE_BILINGUAL';
          let changed = false;
          if (!q.question_en && tr.question_en) {
            q.question_en = tr.question_en;
            changed = true;
          }
          if (!q.question_hi && tr.question_hi) {
            q.question_hi = tr.question_hi;
            changed = true;
          }
          if (!q.explanation_en && tr.explanation_en) {
            q.explanation_en = tr.explanation_en;
            changed = true;
          }
          if (!q.explanation_hi && tr.explanation_hi) {
            q.explanation_hi = tr.explanation_hi;
            changed = true;
          }
          const trOptPairs: Array<['A' | 'B' | 'C' | 'D', string, string]> = [
            ['A', tr.option_a_en, tr.option_a_hi],
            ['B', tr.option_b_en, tr.option_b_hi],
            ['C', tr.option_c_en, tr.option_c_hi],
            ['D', tr.option_d_en, tr.option_d_hi],
          ];
          for (const [key, tEn, tHi] of trOptPairs) {
            const optObj = q.options.find((o) => o.option_key === key);
            if (!optObj) continue;
            if (!optObj.text_en && tEn && optObj.text_hi) {
              optObj.text_en = tEn;
              changed = true;
            }
            if (!optObj.text_hi && tHi && optObj.text_en) {
              optObj.text_hi = tHi;
              changed = true;
            }
          }
          if (changed && q.question_en && q.question_hi) {
            q.detected_language = 'bilingual';
            q.translation_status = wasNative ? 'NATIVE_BILINGUAL' : 'AI_TRANSLATED';
          }
        }
      }
    })();

    await recoverStemDiagramsTask;

    if (!appendMode) {
      // Clear previous non-approved extractions for this page before saving fresh extraction
      const oldPageQuestions = deps.dbAll<{ id: string; approved_question_id: string | null }>(
        'SELECT id, approved_question_id FROM extracted_questions WHERE pdf_page_id = ?',
        [pageRow.id]
      );
      const keepApprovedIds = new Set(
        oldPageQuestions.filter((q) => Boolean(q.approved_question_id)).map((q) => q.id)
      );
      for (const oldQ of oldPageQuestions) {
        if (keepApprovedIds.has(oldQ.id)) continue;
        deps.dbRun('DELETE FROM answer_evidence WHERE extracted_question_id = ?', [oldQ.id]);
        deps.dbRun('DELETE FROM extracted_question_options WHERE extracted_question_id = ?', [oldQ.id]);
        deps.dbRun('DELETE FROM question_visual_associations WHERE extracted_question_id = ?', [oldQ.id]);
        deps.dbRun('DELETE FROM extracted_questions WHERE id = ?', [oldQ.id]);
      }
    }

    let baseSortOrder = 0;
    if (appendMode) {
      if (typeof targetInsertBaseOrder === 'number' && Number.isFinite(targetInsertBaseOrder) && targetInsertBaseOrder >= 1) {
        const shiftCount = Math.max(1, aiResult.questions.length);
        deps.dbRun(
          'UPDATE extracted_questions SET sort_order = sort_order + ? WHERE pdf_page_id = ? AND sort_order >= ?',
          [shiftCount, pageRow.id, targetInsertBaseOrder]
        );
        baseSortOrder = targetInsertBaseOrder - 1;
      } else {
        baseSortOrder = Number(
          deps.dbGet<{ m: number }>(
            'SELECT COALESCE(MAX(sort_order), 0) AS m FROM extracted_questions WHERE pdf_page_id = ?',
            [pageRow.id]
          )?.m || 0
        );
      }
    }

    const now = new Date().toISOString();
    let extractedCount = 0;
    let assetsCreated = 0;
    const questionIds: string[] = [];
    const sharedDiagramCache = new Map<string, { assetId: string; sha256: string }>();

    // Wait for bilingual translation AFTER clearing old rows, while CPU/disk crops proceed cleanly
    await translationTask;

    for (let i = 0; i < aiResult.questions.length; i++) {
      const sortOrderVal = baseSortOrder + i + 1;
      const q = aiResult.questions[i];
      const qId = deps.makeId('vq');
      const optAssetShas: string[] = [];

      let fullBlockAssetId: string | null = null;
      if (q.full_block_box) {
        const assetId = deps.makeId('va');
        const outPath = path.join(cropsDir, `${assetId}_block.png`);
        try {
          const crop = await cropRegionFromPageImage({
            pageImagePath,
            pageWidth,
            pageHeight,
            bbox: q.full_block_box,
            outputPath: outPath,
            padPx: 10,
          });
          deps.dbRun(
            `INSERT INTO visual_assets (
              id, pdf_document_id, pdf_page_id, page_number, asset_kind, source_origin,
              file_path, width, height, bbox_json, visual_quality_status, is_cleaned, sha256, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 'EVIDENCE_SNAPSHOT', 'PDF_PAGE_CROP', ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
            [
              assetId,
              doc.id,
              pageRow.id,
              pageRow.page_number,
              crop.filePath,
              crop.width,
              crop.height,
              JSON.stringify(q.full_block_box),
              crop.visualQualityStatus,
              crop.sha256,
              now,
              now,
            ]
          );
          fullBlockAssetId = assetId;
          assetsCreated++;
          deps.dbRun(
            `INSERT INTO question_visual_associations (
              id, extracted_question_id, visual_asset_id, role, display_order, is_shared, created_at, updated_at
            ) VALUES (?, ?, ?, 'FULL_BLOCK_REFERENCE', 99, 0, ?, ?)`,
            [deps.makeId('qva'), qId, assetId, now, now]
          );
        } catch {
          // continue cleanly if block box edge is tiny
        }
      }

      let hasAnyDiagramAsset = false;
      let anyNeedsVisualReview = false;

      if (q.main_diagram_box) {
        const assetId = deps.makeId('va');
        const outPath = path.join(cropsDir, `${assetId}_main.png`);
        try {
          const crop = await cropRegionFromPageImage({
            pageImagePath,
            pageWidth,
            pageHeight,
            bbox: q.main_diagram_box,
            outputPath: outPath,
            padPx: 10,
            cleanPeripheralResponseMarks: true,
            smartRefineDiagram: true,
            guardBoundaryBox: q.full_block_box,
          });
          if (crop.visualQualityStatus === 'LOW' || crop.visualQualityStatus === 'NEEDS_REVIEW') {
            anyNeedsVisualReview = true;
          }
          optAssetShas.push(crop.sha256);
          deps.dbRun(
            `INSERT INTO visual_assets (
              id, pdf_document_id, pdf_page_id, page_number, asset_kind, source_origin,
              file_path, width, height, bbox_json, visual_quality_status, is_cleaned, sha256, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 'MAIN_DIAGRAM', 'PDF_PAGE_CROP', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              assetId,
              doc.id,
              pageRow.id,
              pageRow.page_number,
              crop.filePath,
              crop.width,
              crop.height,
              JSON.stringify(q.main_diagram_box),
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
            ) VALUES (?, ?, ?, 'MAIN_DIAGRAM', 0, 0, ?, ?, ?)`,
            [deps.makeId('qva'), qId, assetId, q.diagram_description || null, now, now]
          );
          hasAnyDiagramAsset = true;
          assetsCreated++;
        } catch {
          anyNeedsVisualReview = true;
        }
      }

      for (let sIdx = 0; sIdx < q.supporting_diagram_boxes.length; sIdx++) {
        const sBox = q.supporting_diagram_boxes[sIdx];
        const assetId = deps.makeId('va');
        const outPath = path.join(cropsDir, `${assetId}_sup_${sIdx + 1}.png`);
        try {
          const crop = await cropRegionFromPageImage({
            pageImagePath,
            pageWidth,
            pageHeight,
            bbox: sBox,
            outputPath: outPath,
            padPx: 10,
            cleanPeripheralResponseMarks: true,
            smartRefineDiagram: true,
            guardBoundaryBox: q.full_block_box,
          });
          if (crop.visualQualityStatus === 'LOW' || crop.visualQualityStatus === 'NEEDS_REVIEW') {
            anyNeedsVisualReview = true;
          }
          optAssetShas.push(crop.sha256);
          deps.dbRun(
            `INSERT INTO visual_assets (
              id, pdf_document_id, pdf_page_id, page_number, asset_kind, source_origin,
              file_path, width, height, bbox_json, visual_quality_status, is_cleaned, sha256, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 'SUPPORTING_DIAGRAM', 'PDF_PAGE_CROP', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              assetId,
              doc.id,
              pageRow.id,
              pageRow.page_number,
              crop.filePath,
              crop.width,
              crop.height,
              JSON.stringify(sBox),
              crop.visualQualityStatus,
              crop.isCleaned ? 1 : 0,
              crop.sha256,
              now,
              now,
            ]
          );
          deps.dbRun(
            `INSERT INTO question_visual_associations (
              id, extracted_question_id, visual_asset_id, role, display_order, is_shared, created_at, updated_at
            ) VALUES (?, ?, ?, 'SUPPORTING_DIAGRAM', ?, 0, ?, ?)`,
            [deps.makeId('qva'), qId, assetId, sIdx + 1, now, now]
          );
          hasAnyDiagramAsset = true;
          assetsCreated++;
        } catch {
          anyNeedsVisualReview = true;
        }
      }

      // Attach shared DI / Comprehension chart or table diagram once per distinct box on this page
      if (q.shared_diagram_box) {
        const sharedKey = JSON.stringify(q.shared_diagram_box);
        const sameAsMain = q.main_diagram_box && JSON.stringify(q.main_diagram_box) === sharedKey;
        if (!sameAsMain) {
          let cached = sharedDiagramCache.get(sharedKey);
          if (!cached) {
            const sharedAssetId = deps.makeId('va');
            const outPath = path.join(cropsDir, `${sharedAssetId}_shared.png`);
            try {
              const crop = await cropRegionFromPageImage({
                pageImagePath,
                pageWidth,
                pageHeight,
                bbox: q.shared_diagram_box,
                outputPath: outPath,
                padPx: 10,
                cleanPeripheralResponseMarks: true,
                smartRefineDiagram: true,
              });
              deps.dbRun(
                `INSERT INTO visual_assets (
                  id, pdf_document_id, pdf_page_id, page_number, asset_kind, source_origin,
                  file_path, width, height, bbox_json, visual_quality_status, is_cleaned, sha256, created_at, updated_at
                ) VALUES (?, ?, ?, ?, 'MAIN_DIAGRAM', 'PDF_PAGE_CROP', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                  sharedAssetId,
                  doc.id,
                  pageRow.id,
                  pageRow.page_number,
                  crop.filePath,
                  crop.width,
                  crop.height,
                  sharedKey,
                  crop.visualQualityStatus,
                  crop.isCleaned ? 1 : 0,
                  crop.sha256,
                  now,
                  now,
                ]
              );
              cached = { assetId: sharedAssetId, sha256: crop.sha256 };
              sharedDiagramCache.set(sharedKey, cached);
              assetsCreated++;
            } catch {
              // ignore invalid shared crop
            }
          }
          if (cached) {
            optAssetShas.push(cached.sha256);
            deps.dbRun(
              `INSERT INTO question_visual_associations (
                id, extracted_question_id, visual_asset_id, role, display_order, is_shared, caption, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, 1, 'Shared Passage / DI Figure', ?, ?)`,
              [
                deps.makeId('qva'),
                qId,
                cached.assetId,
                q.main_diagram_box ? 'SUPPORTING_DIAGRAM' : 'MAIN_DIAGRAM',
                q.main_diagram_box ? 5 : 0,
                now,
                now,
              ]
            );
            hasAnyDiagramAsset = true;
          }
        }
      }

      let pixelGreenOption: 'A' | 'B' | 'C' | 'D' | '' = '';
      let bestGreenScore = 0;

      for (const opt of q.options) {
        let optAssetId: string | null = null;
        if (opt.has_visual_figure && opt.option_image_box) {
          const assetId = deps.makeId('va');
          const outPath = path.join(cropsDir, `${assetId}_opt_${opt.option_key}.png`);
          try {
            const crop = await cropRegionFromPageImage({
              pageImagePath,
              pageWidth,
              pageHeight,
              bbox: opt.option_image_box,
              outputPath: outPath,
              padPx: 6,
              cleanPeripheralResponseMarks: true,
              smartRefineDiagram: true,
              guardBoundaryBox: q.full_block_box,
            });
            if (crop.greenTickScore > bestGreenScore && crop.greenTickScore >= 0.35) {
              bestGreenScore = crop.greenTickScore;
              pixelGreenOption = opt.option_key;
            }
            if (crop.visualQualityStatus === 'LOW' || crop.visualQualityStatus === 'NEEDS_REVIEW') {
              anyNeedsVisualReview = true;
            }
            optAssetShas.push(crop.sha256);
            deps.dbRun(
              `INSERT INTO visual_assets (
                id, pdf_document_id, pdf_page_id, page_number, asset_kind, source_origin,
                file_path, width, height, bbox_json, visual_quality_status, is_cleaned, sha256, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, 'PDF_PAGE_CROP', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                assetId,
                doc.id,
                pageRow.id,
                pageRow.page_number,
                `OPTION_${opt.option_index}`,
                crop.filePath,
                crop.width,
                crop.height,
                JSON.stringify(opt.option_image_box),
                crop.visualQualityStatus,
                crop.isCleaned ? 1 : 0,
                crop.sha256,
                now,
                now,
              ]
            );
            deps.dbRun(
              `INSERT INTO question_visual_associations (
                id, extracted_question_id, visual_asset_id, role, display_order, is_shared, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
              [deps.makeId('qva'), qId, assetId, `OPTION_${opt.option_key}`, opt.option_index + 10, now, now]
            );
            optAssetId = assetId;
            hasAnyDiagramAsset = true;
            assetsCreated++;
          } catch {
            anyNeedsVisualReview = true;
          }
        }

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
            opt.text_en || '',
            opt.text_hi || '',
            optAssetId ? 1 : 0,
            optAssetId,
            opt.option_image_box ? JSON.stringify(opt.option_image_box) : null,
            now,
            now,
          ]
        );
      }

      const ev = q.response_sheet_evidence;
      const officialTickOption = ev.green_tick_option || pixelGreenOption;
      // Strict Answer Key rule: NEVER use chosen_option as official answer!
      // Accept explicit printed_answer_key or high-confidence green_tick_option.
      const candidateCorrect =
        q.printed_answer_key ||
        (officialTickOption && ev.confidence >= 0.78 ? officialTickOption : '');
      const hasMissingOption = q.options.some(
        (o) => !o.text_en && !o.text_hi && !o.option_image_box
      );

      const needsReview =
        !candidateCorrect ||
        anyNeedsVisualReview ||
        hasMissingOption ||
        q.confidence_score < 0.78 ||
        Boolean(ev.chosen_option && ev.chosen_option !== officialTickOption && !q.printed_answer_key);

      const contentHash = computeQuestionContentHash({
        questionEn: q.question_en,
        questionHi: q.question_hi,
        options: q.options,
        assetShaList: optAssetShas,
      });

      deps.dbRun(
        `INSERT INTO extracted_questions (
          id, pdf_document_id, pdf_page_id, page_number, question_number_raw, sort_order,
          source_block_bbox_json, question_text_bbox_json,
          question_en, question_hi, question_text_raw, detected_language, translation_status,
          correct_option, explanation_en, explanation_hi, subject_name, topic_name, difficulty,
          exam_name, exam_year, shift, has_diagram, diagram_description,
          is_response_sheet_cleaned, cleaning_notes, confidence_score, verification_status,
          content_hash, raw_ai_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          qId,
          doc.id,
          pageRow.id,
          pageRow.page_number,
          q.question_number_raw,
          sortOrderVal,
          q.full_block_box ? JSON.stringify(q.full_block_box) : null,
          q.question_text_box ? JSON.stringify(q.question_text_box) : null,
          q.question_en || '',
          q.question_hi || '',
          q.question_text_raw,
          q.detected_language,
          q.translation_status,
          candidateCorrect || null,
          q.explanation_en || null,
          q.explanation_hi || null,
          q.subject_name || null,
          q.topic_name || null,
          q.difficulty,
          doc.exam_name || null,
          doc.exam_year || null,
          doc.shift || null,
          hasAnyDiagramAsset || q.main_diagram_box || q.supporting_diagram_boxes.length > 0 || q.shared_diagram_box ? 1 : 0,
          q.diagram_description || null,
          ev.is_response_sheet ? 1 : 0,
          q.cleaning_notes || null,
          q.confidence_score,
          needsReview ? 'NEEDS_REVIEW' : 'EXTRACTED',
          contentHash,
          q.raw_json,
          now,
          now,
        ]
      );

      const evSnippet = q.printed_answer_key
        ? ev.evidence_snippet
          ? `${ev.evidence_snippet} | Printed Key: ${q.printed_answer_key}`
          : `Printed Solution/Key on page: ${q.printed_answer_key}`
        : ev.evidence_snippet || null;

      deps.dbRun(
        `INSERT INTO answer_evidence (
          id, extracted_question_id, chosen_option, green_tick_detected, green_tick_option,
          red_cross_detected, red_cross_options_json, raw_status_label, evidence_asset_id,
          evidence_snippet, confidence, verification_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          deps.makeId('aev'),
          qId,
          ev.chosen_option || null,
          officialTickOption ? 1 : 0,
          officialTickOption || null,
          ev.red_cross_options.length > 0 ? 1 : 0,
          JSON.stringify(ev.red_cross_options),
          ev.status_label || null,
          fullBlockAssetId,
          evSnippet,
          q.printed_answer_key ? 0.95 : ev.confidence,
          needsReview ? 'NEEDS_REVIEW' : 'CONFIRMED',
          now,
          now,
        ]
      );

      questionIds.push(qId);
      extractedCount++;
    }

    const elapsedMs = Math.max(1, Date.now() - pageStart);
    const totalBlocksNow = appendMode
      ? Number(
          deps.dbGet<{ c: number }>('SELECT COUNT(*) AS c FROM extracted_questions WHERE pdf_page_id = ?', [
            pageRow.id,
          ])?.c || aiResult.questions.length
        )
      : aiResult.questions.length;

    deps.dbRun(
      `UPDATE pdf_pages SET
        extraction_status = 'completed',
        detected_blocks_count = ?,
        raw_text = COALESCE(?, raw_text),
        page_type = CASE WHEN ? != 'COVER' THEN ? ELSE page_type END,
        answer_key_json = COALESCE(?, answer_key_json),
        last_error = NULL,
        processing_ms = ?,
        updated_at = ?
       WHERE id = ?`,
      [
        totalBlocksNow,
        aiResult.raw_page_text || null,
        aiResult.page_type,
        aiResult.page_type,
        aiResult.answer_key_entries.length > 0 ? JSON.stringify(aiResult.answer_key_entries) : null,
        elapsedMs,
        now,
        pageRow.id,
      ]
    );
    deps.persistDbImmediate();

    return {
      extractedCount,
      assetsCreated,
      answerKeyCount: aiResult.answer_key_entries.length,
      pageType: aiResult.page_type,
      questionIds,
    };
  }

  /**
   * Matches any extracted Answer Key tables (stored across pdf_pages.answer_key_json)
   * onto extracted_questions whose correct_option is not yet set.
   */
  function applyDocumentAnswerKeys(docId: string): {
    matched_count: number;
    total_key_entries: number;
  } {
    const pagesWithKeys = deps.dbAll<{ page_number: number; answer_key_json: string | null }>(
      'SELECT page_number, answer_key_json FROM pdf_pages WHERE pdf_document_id = ? AND answer_key_json IS NOT NULL ORDER BY page_number ASC',
      [docId]
    );

    const keyMap = new Map<string, { option: 'A' | 'B' | 'C' | 'D'; pageNum: number }>();
    for (const pg of pagesWithKeys) {
      if (!pg.answer_key_json) continue;
      try {
        const entries = JSON.parse(pg.answer_key_json);
        if (!Array.isArray(entries)) continue;
        for (const item of entries) {
          const norm = normalizeQuestionNumKey(item?.normalized_num || item?.question_number_raw);
          const opt = String(item?.correct_option || '').trim().toUpperCase();
          if (norm && ['A', 'B', 'C', 'D'].includes(opt)) {
            keyMap.set(norm, { option: opt as 'A' | 'B' | 'C' | 'D', pageNum: pg.page_number });
          }
        }
      } catch {
        // ignore malformed json
      }
    }

    if (keyMap.size === 0) {
      return { matched_count: 0, total_key_entries: 0 };
    }

    const candidates = deps.dbAll<any>(
      `SELECT * FROM extracted_questions
       WHERE pdf_document_id = ?
         AND verification_status != 'REJECTED'
         AND (correct_option IS NULL OR TRIM(correct_option) = '')
       ORDER BY page_number ASC, sort_order ASC`,
      [docId]
    );

    const now = new Date().toISOString();
    let matchedCount = 0;

    for (const eq of candidates) {
      const normQ = normalizeQuestionNumKey(eq.question_number_raw);
      if (!normQ) continue;
      const match = keyMap.get(normQ);
      if (!match) continue;

      const opts = deps.dbAll<any>(
        'SELECT text_en, text_hi, has_image FROM extracted_question_options WHERE extracted_question_id = ?',
        [eq.id]
      );
      const hasMissingOption =
        opts.length < 4 || opts.some((o) => !o.text_en && !o.text_hi && !o.has_image);
      const nextStatus =
        eq.verification_status === 'APPROVED'
          ? 'APPROVED'
          : !hasMissingOption && Number(eq.confidence_score || 0.8) >= 0.78
          ? 'EXTRACTED'
          : eq.verification_status;

      deps.dbRun(
        `UPDATE extracted_questions SET correct_option = ?, verification_status = ?, updated_at = ? WHERE id = ?`,
        [match.option, nextStatus, now, eq.id]
      );

      const ev = deps.dbGet<any>('SELECT * FROM answer_evidence WHERE extracted_question_id = ?', [eq.id]);
      const note = `Matched from Answer Key on Page ${match.pageNum} (Q.${normQ} -> ${match.option})`;
      if (ev) {
        const mergedSnippet = ev.evidence_snippet ? `${ev.evidence_snippet} | ${note}` : note;
        deps.dbRun(
          `UPDATE answer_evidence SET evidence_snippet = ?, verification_status = 'CONFIRMED', updated_at = ? WHERE id = ?`,
          [mergedSnippet, now, ev.id]
        );
      } else {
        deps.dbRun(
          `INSERT INTO answer_evidence (
            id, extracted_question_id, chosen_option, green_tick_detected, red_cross_detected,
            evidence_snippet, confidence, verification_status, created_at, updated_at
          ) VALUES (?, ?, NULL, 0, 0, ?, 0.95, 'CONFIRMED', ?, ?)`,
          [deps.makeId('aev'), eq.id, note, now, now]
        );
      }

      matchedCount++;
    }

    if (matchedCount > 0) {
      syncDocumentMetrics(docId);
    }

    return { matched_count: matchedCount, total_key_entries: keyMap.size };
  }

  /**
   * Batch translates all extracted questions in a document that are still missing
   * Hindi or English text (e.g. from older scans or fallback OCR retries).
   */
  async function translateDocumentMissingQuestions(docId: string): Promise<{
    translated_count: number;
    pending_before: number;
  }> {
    if (getClientPool().length === 0) {
      return { translated_count: 0, pending_before: 0 };
    }

    const questions = deps.dbAll<any>(
      `SELECT * FROM extracted_questions
       WHERE pdf_document_id = ? AND verification_status != 'REJECTED'
       ORDER BY page_number ASC, sort_order ASC`,
      [docId]
    );

    const inputs: BatchTranslationInputItem[] = [];
    const optsMap = new Map<string, any[]>();

    for (const q of questions) {
      const opts = deps.dbAll<any>(
        'SELECT * FROM extracted_question_options WHERE extracted_question_id = ? ORDER BY option_index ASC',
        [q.id]
      );
      optsMap.set(q.id, opts);
      const byKey = new Map(opts.map((o) => [String(o.option_key).toUpperCase(), o]));
      const optA = byKey.get('A');
      const optB = byKey.get('B');
      const optC = byKey.get('C');
      const optD = byKey.get('D');

      const qEn = String(q.question_en || '').trim();
      const qHi = String(q.question_hi || '').trim();
      const expEn = String(q.explanation_en || '').trim();
      const expHi = String(q.explanation_hi || '').trim();

      const needHi =
        (!qHi && Boolean(qEn)) ||
        Boolean(optA?.text_en && !optA?.text_hi) ||
        Boolean(optB?.text_en && !optB?.text_hi) ||
        Boolean(optC?.text_en && !optC?.text_hi) ||
        Boolean(optD?.text_en && !optD?.text_hi) ||
        Boolean(expEn && !expHi);

      const needEn =
        (!qEn && Boolean(qHi)) ||
        Boolean(optA?.text_hi && !optA?.text_en) ||
        Boolean(optB?.text_hi && !optB?.text_en) ||
        Boolean(optC?.text_hi && !optC?.text_en) ||
        Boolean(optD?.text_hi && !optD?.text_en) ||
        Boolean(expHi && !expEn);

      if (needHi || needEn) {
        inputs.push({
          id: q.id,
          need_hi: needHi,
          need_en: needEn,
          question_en: qEn,
          question_hi: qHi,
          option_a_en: String(optA?.text_en || '').trim(),
          option_a_hi: String(optA?.text_hi || '').trim(),
          option_b_en: String(optB?.text_en || '').trim(),
          option_b_hi: String(optB?.text_hi || '').trim(),
          option_c_en: String(optC?.text_en || '').trim(),
          option_c_hi: String(optC?.text_hi || '').trim(),
          option_d_en: String(optD?.text_en || '').trim(),
          option_d_hi: String(optD?.text_hi || '').trim(),
          explanation_en: expEn,
          explanation_hi: expHi,
        });
      }
    }

    if (inputs.length === 0) {
      return { translated_count: 0, pending_before: 0 };
    }

    const translated = await batchTranslatePageQuestions({
      getGeminiClient: deps.getGeminiClient,
      getGeminiClients: deps.getGeminiClients,
      items: inputs,
    });

    const now = new Date().toISOString();
    let translatedCount = 0;

    for (const q of questions) {
      const tr = translated.get(q.id);
      if (!tr) continue;

      const nextQEn = String(q.question_en || '').trim() || tr.question_en;
      const nextQHi = String(q.question_hi || '').trim() || tr.question_hi;
      const nextExpEn = String(q.explanation_en || '').trim() || tr.explanation_en;
      const nextExpHi = String(q.explanation_hi || '').trim() || tr.explanation_hi;

      const opts = optsMap.get(q.id) || [];
      const trPairs: Record<string, [string, string]> = {
        A: [tr.option_a_en, tr.option_a_hi],
        B: [tr.option_b_en, tr.option_b_hi],
        C: [tr.option_c_en, tr.option_c_hi],
        D: [tr.option_d_en, tr.option_d_hi],
      };

      const updatedOptTexts: Array<{ text_en: string; text_hi: string }> = [];
      for (const opt of opts) {
        const key = String(opt.option_key).toUpperCase();
        const [trEn, trHi] = trPairs[key] || ['', ''];
        const finalEn = String(opt.text_en || '').trim() || (opt.text_hi ? trEn : '');
        const finalHi = String(opt.text_hi || '').trim() || (opt.text_en ? trHi : '');
        updatedOptTexts.push({ text_en: finalEn, text_hi: finalHi });
        if (finalEn !== String(opt.text_en || '').trim() || finalHi !== String(opt.text_hi || '').trim()) {
          deps.dbRun(
            'UPDATE extracted_question_options SET text_en = ?, text_hi = ?, updated_at = ? WHERE id = ?',
            [finalEn, finalHi, now, opt.id]
          );
        }
      }

      const detectedLang = nextQEn && nextQHi ? 'bilingual' : nextQHi ? 'hi' : 'en';
      const nextTransStatus =
        nextQEn && nextQHi && q.translation_status === 'NATIVE_BILINGUAL'
          ? 'NATIVE_BILINGUAL'
          : nextQEn && nextQHi
          ? 'AI_TRANSLATED'
          : detectedLang === 'hi'
          ? 'HI_ONLY'
          : 'EN_ONLY';

      const newHash = computeQuestionContentHash({
        questionEn: nextQEn,
        questionHi: nextQHi,
        options: updatedOptTexts,
      });

      deps.dbRun(
        `UPDATE extracted_questions SET
          question_en = ?, question_hi = ?, explanation_en = ?, explanation_hi = ?,
          detected_language = ?, translation_status = ?, content_hash = ?, updated_at = ?
         WHERE id = ?`,
        [
          nextQEn,
          nextQHi,
          nextExpEn || null,
          nextExpHi || null,
          detectedLang,
          nextTransStatus,
          newHash,
          now,
          q.id,
        ]
      );
      translatedCount++;
    }

    if (translatedCount > 0) {
      deps.persistDbImmediate();
    }

    return { translated_count: translatedCount, pending_before: inputs.length };
  }

  async function runJob(job: any): Promise<void> {
    if (cancelledJobIds.has(job.id) || deletedDocIds.has(job.pdf_document_id)) return;
    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [job.pdf_document_id]);
    if (!doc) {
      deps.dbRun(
        `UPDATE extraction_jobs SET status = 'FAILED', last_error = 'PDF document record missing.', updated_at = ? WHERE id = ?`,
        [new Date().toISOString(), job.id]
      );
      deps.persistDbImmediate();
      return;
    }

    const startNow = new Date().toISOString();
    deps.dbRun(
      `UPDATE extraction_jobs SET status = 'RENDERING_PAGES', current_stage = 'rendering', started_at = COALESCE(started_at, ?), last_error = NULL, updated_at = ? WHERE id = ?`,
      [startNow, startNow, job.id]
    );
    deps.dbRun(
      `UPDATE pdf_documents SET status = 'rendering', last_error = NULL, updated_at = ? WHERE id = ?`,
      [startNow, doc.id]
    );
    deps.persistDbImmediate();

    try {
      const existingPages = deps.dbAll<any>(
        'SELECT * FROM pdf_pages WHERE pdf_document_id = ? ORDER BY page_number ASC',
        [doc.id]
      );
      const allRenderedOnDisk =
        existingPages.length > 0 &&
        existingPages.every(
          (p) => p.render_status === 'rendered' && p.image_path && fs.existsSync(p.image_path)
        );
      const inspection = allRenderedOnDisk ? null : await inspectSourcePdf(doc.storage_path);

      if (existingPages.length === 0 && inspection) {
        const now = new Date().toISOString();
        for (let p = 1; p <= inspection.totalPages; p++) {
          deps.dbRun(
            `INSERT OR IGNORE INTO pdf_pages (
              id, pdf_document_id, page_number, width, height, dpi, render_status, extraction_status, created_at, updated_at
            ) VALUES (?, ?, ?, 0, 0, 300, 'pending', 'pending', ?, ?)`,
            [deps.makeId('ppg'), doc.id, p, now, now]
          );
        }
        deps.dbRun(
          `UPDATE pdf_documents SET total_pages = ?, updated_at = ? WHERE id = ?`,
          [inspection.totalPages, now, doc.id]
        );
        deps.dbRun(
          `UPDATE extraction_jobs SET total_pages = ?, updated_at = ? WHERE id = ?`,
          [inspection.totalPages, now, job.id]
        );
        deps.persistDbImmediate();
      }

      // Stage B: High-Resolution Full-Page Rendering (concurrent worker pool for 3-4x faster rendering)
      const pagesToRender = deps.dbAll<any>(
        "SELECT * FROM pdf_pages WHERE pdf_document_id = ? AND render_status != 'rendered' ORDER BY page_number ASC",
        [doc.id]
      );
      const pagesDir = path.join(storeDir, doc.id, 'pages');
      if (pagesToRender.length > 0) {
        const renderInsp = inspection || (await inspectSourcePdf(doc.storage_path));
        const RENDER_CONCURRENCY = Math.min(4, pagesToRender.length);
        let renderCursor = 0;
        let renderedCompletedSinceSync = 0;

        const renderWorker = async () => {
          while (renderCursor < pagesToRender.length) {
            if (cancelledJobIds.has(job.id) || deletedDocIds.has(doc.id)) return;
            const pRow = pagesToRender[renderCursor++];
            const dim = renderInsp.pageDimensions.find((d) => d.pageNumber === pRow.page_number);
            const targetDpi = computeAdaptiveDpi(dim?.widthPt || 612, dim?.heightPt || 792, 300);
            const pngPath = path.join(pagesDir, `page_${pRow.page_number}.png`);
            deps.dbRun(
              `UPDATE extraction_jobs SET current_stage = 'rendering', current_page = ?, updated_at = ? WHERE id = ?`,
              [pRow.page_number, new Date().toISOString(), job.id]
            );

            try {
              const rendered = await renderPdfPageToPng({
                pdfPath: doc.storage_path,
                pageNumber: pRow.page_number,
                outputPngPath: pngPath,
                dpi: targetDpi,
              });
              if (deletedDocIds.has(doc.id)) return;
              deps.dbRun(
                `UPDATE pdf_pages SET image_path = ?, width = ?, height = ?, dpi = ?, render_status = 'rendered', last_error = NULL, updated_at = ? WHERE id = ?`,
                [
                  rendered.imagePath,
                  rendered.width,
                  rendered.height,
                  rendered.dpi,
                  new Date().toISOString(),
                  pRow.id,
                ]
              );
              renderedCompletedSinceSync++;
              if (renderedCompletedSinceSync >= 3 || renderCursor >= pagesToRender.length) {
                renderedCompletedSinceSync = 0;
                syncDocumentMetrics(doc.id, job.id);
              }
            } catch (err: any) {
              if (deletedDocIds.has(doc.id)) return;
              const msg = String(err?.message || 'Page render failed').slice(0, 500);
              deps.dbRun(
                `UPDATE pdf_pages SET render_status = 'failed', extraction_status = 'failed', last_error = ?, retry_count = retry_count + 1, updated_at = ? WHERE id = ?`,
                [msg, new Date().toISOString(), pRow.id]
              );
              deps.dbRun(
                `UPDATE extraction_jobs SET last_error = ?, updated_at = ? WHERE id = ?`,
                [msg, new Date().toISOString(), job.id]
              );
              syncDocumentMetrics(doc.id, job.id);
            }
          }
        };

        await Promise.all(Array.from({ length: RENDER_CONCURRENCY }, () => renderWorker()));

        if (cancelledJobIds.has(job.id) && !deletedDocIds.has(doc.id)) {
          deps.dbRun(
            "UPDATE pdf_pages SET extraction_status = 'cancelled', updated_at = ? WHERE pdf_document_id = ? AND extraction_status IN ('pending', 'processing')",
            [new Date().toISOString(), doc.id]
          );
          syncDocumentMetrics(doc.id, job.id);
          return;
        }
        if (deletedDocIds.has(doc.id)) return;
        syncDocumentMetrics(doc.id, job.id);
      }

      // Stage C/D/E: Visual Extraction Pool (supports standard, offline_ocr, ai_batch, hybrid_auto, and manual_render)
      deps.dbRun(
        `UPDATE pdf_pages SET extraction_status = 'pending', updated_at = ? WHERE pdf_document_id = ? AND extraction_status = 'processing'`,
        [new Date().toISOString(), doc.id]
      );
      const activeMode = (job.extraction_mode || doc.extraction_mode || 'standard') as VisualExtractionMode;

      if (activeMode === 'manual_render') {
        const readyNow = new Date().toISOString();
        deps.dbRun(
          `UPDATE pdf_pages SET extraction_status = 'completed', last_error = NULL, updated_at = ? WHERE pdf_document_id = ? AND render_status = 'rendered'`,
          [readyNow, doc.id]
        );
        deps.dbRun(
          `UPDATE extraction_jobs SET status = 'COMPLETED', current_stage = 'manual_ready', completed_at = ?, updated_at = ? WHERE id = ?`,
          [readyNow, readyNow, job.id]
        );
        syncDocumentMetrics(doc.id, job.id);
        deps.persistDbImmediate();
        return;
      }

      const batchSize = Math.max(2, Math.min(5, Number(doc.batch_pages_per_call || 4)));

      deps.dbRun(
        `UPDATE extraction_jobs SET status = 'EXTRACTING', current_stage = ?, updated_at = ? WHERE id = ?`,
        [
          activeMode === 'offline_ocr'
            ? 'offline_ocr'
            : activeMode === 'hybrid_auto' || activeMode === 'ai_batch'
            ? 'hybrid_batch_extraction'
            : 'visual_extraction',
          new Date().toISOString(),
          job.id,
        ]
      );
      deps.dbRun(
        `UPDATE pdf_documents SET status = 'processing', updated_at = ? WHERE id = ?`,
        [new Date().toISOString(), doc.id]
      );
      deps.persistDbImmediate();

      const pendingTotal =
        deps.dbGet<{ c: number }>(
          "SELECT COUNT(*) AS c FROM pdf_pages WHERE pdf_document_id = ? AND extraction_status = 'pending'",
          [doc.id]
        )?.c || 0;

      const figureKeywordRe =
        /\b(figure|diagram|chart|graph|table|mirror|water\s*image|paper|fold(?:ed|ing)?|embedded|dice|cube|venn|matrix|pattern|triangle|circle|quadrilateral|polygon|angle|circuit|shown\s+below|given\s+below)\b|आकृति|चित्र|ग्राफ|सारणी|पाई|पासा|दर्पण|जल\s*प्रतिबिम्ब|कागज|मोड़|वेन|त्रिभुज|वृत्त/i;

      if (activeMode === 'hybrid_auto' || activeMode === 'ai_batch') {
        const cropsDir = path.join(storeDir, doc.id, 'crops');
        if (!fs.existsSync(cropsDir)) fs.mkdirSync(cropsDir, { recursive: true });

        while (!cancelledJobIds.has(job.id) && !deletedDocIds.has(doc.id)) {
          const chunkPages = deps.dbAll<any>(
            `SELECT * FROM pdf_pages
             WHERE pdf_document_id = ? AND extraction_status = 'pending'
             ORDER BY page_number ASC LIMIT ?`,
            [doc.id, batchSize]
          );
          if (chunkPages.length === 0) break;

          const nowMark = new Date().toISOString();
          for (const cp of chunkPages) {
            deps.dbRun(
              `UPDATE pdf_pages SET extraction_status = 'processing', last_error = NULL, updated_at = ? WHERE id = ?`,
              [nowMark, cp.id]
            );
          }
          deps.dbRun(
            `UPDATE extraction_jobs SET current_stage = 'hybrid_batch_extraction', current_page = ?, updated_at = ? WHERE id = ?`,
            [chunkPages[chunkPages.length - 1].page_number, nowMark, job.id]
          );
          deps.persistDbImmediate();

          const pool = getClientPool();
          let batchMap = new Map<number, any>();
          let batchErr: any = null;

          if (pool.length > 0 && !isGeminiQuotaRateLimited(pool.length)) {
            try {
              const validForBatch = chunkPages.filter(
                (p) => p.image_path && fs.existsSync(p.image_path)
              );
              if (validForBatch.length > 0) {
                batchMap = await extractVisualQuestionsFromPageBatch({
                  getGeminiClient: deps.getGeminiClient,
                  getGeminiClients: deps.getGeminiClients,
                  pages: validForBatch.map((p) => ({
                    pageNumber: p.page_number,
                    pageImagePath: p.image_path,
                  })),
                  originalFilename: doc.original_filename,
                  examNameHint: doc.exam_name,
                });
              }
            } catch (err) {
              batchErr = err;
            }
          }

          for (const cp of chunkPages) {
            if (cancelledJobIds.has(job.id) || deletedDocIds.has(doc.id)) break;
            const pageStart = Date.now();
            const aiRes = batchMap.get(Number(cp.page_number));
            try {
              if (aiRes) {
                await persistAiPageExtraction({
                  doc,
                  pageRow: cp,
                  pageImagePath: cp.image_path,
                  pageWidth: Number(cp.width || 0),
                  pageHeight: Number(cp.height || 0),
                  cropsDir,
                  aiResult: aiRes,
                  pageStart,
                  appendMode: false,
                  figureKeywordRe,
                  skipAutoTranslation: isGeminiQuotaRateLimited(getClientPool().length),
                });
              } else if (activeMode === 'hybrid_auto') {
                await processSinglePageExtraction({
                  doc,
                  pageRow: cp,
                  jobId: job.id,
                  engineOverride: 'offline_ocr',
                });
              } else {
                throw batchErr || new Error(`Batch AI skipped page ${cp.page_number}.`);
              }
            } catch (err: any) {
              const errMsg = String(err?.message || err || 'Page batch extraction failed').slice(0, 600);
              const failNow = new Date().toISOString();
              deps.dbRun(
                `UPDATE pdf_pages SET extraction_status = 'failed', last_error = ?, retry_count = retry_count + 1, updated_at = ? WHERE id = ?`,
                [errMsg, failNow, cp.id]
              );
              deps.dbRun(
                `UPDATE extraction_jobs SET last_error = ?, updated_at = ? WHERE id = ?`,
                [errMsg, failNow, job.id]
              );
            }
            if (!deletedDocIds.has(doc.id)) {
              syncDocumentMetrics(doc.id, job.id);
            }
          }
        }
      } else {
        const EXTRACT_CONCURRENCY =
          activeMode === 'offline_ocr' ? 1 : Math.max(1, Math.min(3, pendingTotal));

        const extractionWorker = async () => {
          while (!cancelledJobIds.has(job.id) && !deletedDocIds.has(doc.id)) {
            const nextPage = deps.dbGet<any>(
              `SELECT * FROM pdf_pages
               WHERE pdf_document_id = ? AND extraction_status = 'pending'
               ORDER BY page_number ASC LIMIT 1`,
              [doc.id]
            );
            if (!nextPage) break;

            deps.dbRun(
              `UPDATE pdf_pages SET extraction_status = 'processing', last_error = NULL, updated_at = ? WHERE id = ?`,
              [new Date().toISOString(), nextPage.id]
            );
            deps.dbRun(
              `UPDATE extraction_jobs SET current_stage = ?, current_page = ?, updated_at = ? WHERE id = ?`,
              [
                activeMode === 'offline_ocr' ? 'offline_ocr' : 'visual_extraction',
                nextPage.page_number,
                new Date().toISOString(),
                job.id,
              ]
            );

            if (deletedDocIds.has(doc.id)) return;

            try {
              await processSinglePageExtraction({
                doc,
                pageRow: nextPage,
                jobId: job.id,
                engineOverride: activeMode,
              });
              if (!deletedDocIds.has(doc.id)) {
                syncDocumentMetrics(doc.id, job.id);
              }
            } catch (err: any) {
              if (deletedDocIds.has(doc.id)) return;
              const errMsg = String(err?.message || err || 'Page extraction failed').slice(0, 600);
              const failNow = new Date().toISOString();
              deps.dbRun(
                `UPDATE pdf_pages SET extraction_status = 'failed', last_error = ?, retry_count = retry_count + 1, updated_at = ? WHERE id = ?`,
                [errMsg, failNow, nextPage.id]
              );
              deps.dbRun(
                `UPDATE extraction_jobs SET last_error = ?, updated_at = ? WHERE id = ?`,
                [errMsg, failNow, job.id]
              );
              syncDocumentMetrics(doc.id, job.id);
            }

            await new Promise((r) => setTimeout(r, 25));
          }
        };

        await Promise.all(Array.from({ length: EXTRACT_CONCURRENCY }, () => extractionWorker()));
      }

      if (deletedDocIds.has(doc.id)) return;

      if (cancelledJobIds.has(job.id)) {
        deps.dbRun(
          "UPDATE pdf_pages SET extraction_status = 'cancelled', updated_at = ? WHERE pdf_document_id = ? AND extraction_status IN ('pending', 'processing')",
          [new Date().toISOString(), doc.id]
        );
      } else {
        // Cross-page Answer Key matching after all pages finish
        applyDocumentAnswerKeys(doc.id);
      }
      syncDocumentMetrics(doc.id, job.id);
    } catch (err: any) {
      if (deletedDocIds.has(doc.id)) return;
      const msg = String(err?.message || 'PDF processing pipeline failed').slice(0, 600);
      const now = new Date().toISOString();
      deps.dbRun(
        `UPDATE pdf_documents SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`,
        [msg, now, doc.id]
      );
      deps.dbRun(
        `UPDATE extraction_jobs SET status = 'FAILED', last_error = ?, completed_at = ?, updated_at = ? WHERE id = ?`,
        [msg, now, now, job.id]
      );
      deps.persistDbImmediate();
    }
  }

  async function loop() {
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
            `SELECT * FROM extraction_jobs
             WHERE status IN ('RENDERING_PAGES', 'EXTRACTING', 'QUEUED')
             ORDER BY CASE WHEN status IN ('RENDERING_PAGES', 'EXTRACTING') THEN 0 ELSE 1 END, created_at ASC
             LIMIT 1`
          );
          if (!nextJob) break;
          await runJob(nextJob);
        }
      } while (rerunRequested);
    } finally {
      isRunning = false;
    }
  }

  function triggerWorker() {
    setImmediate(() => {
      void loop();
    });
  }

  function enqueueDocumentJob(params: {
    documentId: string;
    jobType?: 'FULL_PIPELINE' | 'RETRY_FAILED_PAGES' | 'RETRY_PAGE';
    extractionMode?: VisualExtractionMode;
    createdBy?: string;
  }) {
    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [params.documentId]);
    if (!doc) throw new Error('PDF document not found.');

    const mode = params.extractionMode || doc.extraction_mode || 'standard';
    const now = new Date().toISOString();
    const jobId = deps.makeId('vjob');
    deps.dbRun(
      `INSERT INTO extraction_jobs (
        id, pdf_document_id, job_type, extraction_mode, status, total_pages, current_stage, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'QUEUED', ?, 'queued', ?, ?, ?)`,
      [
        jobId,
        params.documentId,
        params.jobType || 'FULL_PIPELINE',
        mode,
        Number(doc.total_pages || 0),
        params.createdBy || 'admin',
        now,
        now,
      ]
    );
    deps.dbRun(
      `UPDATE pdf_documents SET status = 'queued', extraction_mode = ?, last_error = NULL, updated_at = ? WHERE id = ?`,
      [mode, now, params.documentId]
    );
    deps.persistDbImmediate();
    triggerWorker();
    return deps.dbGet<any>('SELECT * FROM extraction_jobs WHERE id = ?', [jobId]);
  }

  function retryJob(jobId: string, createdBy = 'admin') {
    const job = deps.dbGet<any>('SELECT * FROM extraction_jobs WHERE id = ?', [jobId]);
    if (!job) throw new Error('Extraction job not found.');

    const now = new Date().toISOString();
    deps.dbRun(
      `UPDATE pdf_pages SET
        render_status = CASE WHEN render_status = 'failed' THEN 'pending' ELSE render_status END,
        extraction_status = CASE WHEN extraction_status IN ('failed', 'cancelled', 'processing') THEN 'pending' ELSE extraction_status END,
        last_error = NULL,
        updated_at = ?
       WHERE pdf_document_id = ? AND extraction_status != 'completed'`,
      [now, job.pdf_document_id]
    );

    cancelledJobIds.delete(jobId);
    return enqueueDocumentJob({
      documentId: job.pdf_document_id,
      jobType: 'RETRY_FAILED_PAGES',
      createdBy,
    });
  }

  function cancelJob(jobId: string) {
    const job = deps.dbGet<any>('SELECT * FROM extraction_jobs WHERE id = ?', [jobId]);
    if (!job) throw new Error('Extraction job not found.');

    cancelledJobIds.add(jobId);
    const now = new Date().toISOString();
    deps.dbRun(
      `UPDATE extraction_jobs SET status = 'CANCELLED', cancelled_at = ?, updated_at = ? WHERE id = ?`,
      [now, now, jobId]
    );
    deps.dbRun(
      `UPDATE pdf_pages SET extraction_status = 'cancelled', updated_at = ? WHERE pdf_document_id = ? AND extraction_status IN ('pending', 'processing')`,
      [now, job.pdf_document_id]
    );
    deps.dbRun(
      `UPDATE pdf_documents SET status = 'cancelled', updated_at = ? WHERE id = ?`,
      [now, job.pdf_document_id]
    );
    deps.persistDbImmediate();
    return deps.dbGet<any>('SELECT * FROM extraction_jobs WHERE id = ?', [jobId]);
  }

  async function reprocessSinglePage(
    pageId: string,
    options?: { highDpi?: boolean; engineOverride?: VisualExtractionMode }
  ) {
    const pageRow = deps.dbGet<any>('SELECT * FROM pdf_pages WHERE id = ?', [pageId]);
    if (!pageRow) throw new Error('PDF page not found.');
    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [pageRow.pdf_document_id]);
    if (!doc) throw new Error('PDF document not found.');

    const now = new Date().toISOString();
    deps.dbRun(
      `UPDATE pdf_pages SET extraction_status = 'processing', last_error = NULL, retry_count = retry_count + 1, updated_at = ? WHERE id = ?`,
      [now, pageId]
    );
    deps.persistDbImmediate();

    try {
      const result = await processSinglePageExtraction({
        doc,
        pageRow,
        forceHighDpi: Boolean(options?.highDpi),
        engineOverride: options?.engineOverride,
      });
      const keyMatch = applyDocumentAnswerKeys(doc.id);
      syncDocumentMetrics(doc.id);
      return { ...result, answer_keys_matched: keyMatch.matched_count };
    } catch (err: any) {
      const msg = String(err?.message || 'Page reprocess failed').slice(0, 600);
      deps.dbRun(
        `UPDATE pdf_pages SET extraction_status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`,
        [msg, new Date().toISOString(), pageId]
      );
      syncDocumentMetrics(doc.id);
      throw err;
    }
  }

  async function ensurePageRendered(doc: any, pageRow: any) {
    const docStoreDir = path.join(storeDir, doc.id);
    const pagesDir = path.join(docStoreDir, 'pages');
    const cropsDir = path.join(docStoreDir, 'crops');
    if (!fs.existsSync(pagesDir)) fs.mkdirSync(pagesDir, { recursive: true });
    if (!fs.existsSync(cropsDir)) fs.mkdirSync(cropsDir, { recursive: true });

    let pageImagePath = pageRow.image_path;
    let pageWidth = Number(pageRow.width || 0);
    let pageHeight = Number(pageRow.height || 0);

    if (!pageImagePath || !fs.existsSync(pageImagePath) || pageWidth < 50 || pageHeight < 50) {
      const insp = await inspectSourcePdf(doc.storage_path);
      const dim = insp.pageDimensions.find((d) => d.pageNumber === pageRow.page_number);
      const targetDpi = computeAdaptiveDpi(dim?.widthPt || 612, dim?.heightPt || 792, 300);
      const rendered = await renderPdfPageToPng({
        pdfPath: doc.storage_path,
        pageNumber: pageRow.page_number,
        outputPngPath: path.join(pagesDir, `page_${pageRow.page_number}.png`),
        dpi: targetDpi,
      });
      pageImagePath = rendered.imagePath;
      pageWidth = rendered.width;
      pageHeight = rendered.height;
      deps.dbRun(
        `UPDATE pdf_pages SET image_path = ?, width = ?, height = ?, dpi = ?, render_status = 'rendered', updated_at = ? WHERE id = ?`,
        [pageImagePath, pageWidth, pageHeight, rendered.dpi, new Date().toISOString(), pageRow.id]
      );
      deps.persistDbImmediate();
    } else {
      try {
        const meta = await sharp(pageImagePath).metadata();
        if (meta.width && meta.height && (meta.width !== pageWidth || meta.height !== pageHeight)) {
          pageWidth = meta.width;
          pageHeight = meta.height;
          deps.dbRun('UPDATE pdf_pages SET width = ?, height = ? WHERE id = ?', [
            pageWidth,
            pageHeight,
            pageRow.id,
          ]);
        }
      } catch {
        // ignore metadata check fallback
      }
    }

    return { pageImagePath, pageWidth, pageHeight, cropsDir };
  }

  async function reprocessPageRegion(
    pageId: string,
    regionBbox: NormBox1000,
    options?: {
      engine?: 'auto' | 'ai' | 'offline_ocr';
      replaceQuestionId?: string | null;
      insertAfterQuestionId?: string | null;
      questionNumberOverride?: string | null;
    }
  ) {
    const pageRow = deps.dbGet<any>('SELECT * FROM pdf_pages WHERE id = ?', [pageId]);
    if (!pageRow) throw new Error('PDF page not found.');
    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [pageRow.pdf_document_id]);
    if (!doc) throw new Error('PDF document not found.');

    const { pageImagePath, pageWidth, pageHeight, cropsDir } = await ensurePageRendered(doc, pageRow);
    const pxRegion = normBoxToPixels(regionBbox, pageWidth, pageHeight, 4);
    const tmpRegionPath = path.join(cropsDir, `tmp_region_${deps.makeId('reg')}.png`);
    const pageStart = Date.now();
    try {
      const regionBuf = await sharp(pageImagePath)
        .extract(pxRegion)
        .flatten({ background: '#ffffff' })
        .normalize()
        .sharpen({ sigma: 1.05 })
        .png({ compressionLevel: 3 })
        .toBuffer();
      fs.writeFileSync(tmpRegionPath, regionBuf);

      const pool = getClientPool();
      const requestedEngine = options?.engine || 'auto';
      const useOffline =
        requestedEngine === 'offline_ocr' ||
        (requestedEngine === 'auto' && (pool.length === 0 || isGeminiQuotaRateLimited(pool.length)));

      let aiResult;
      let engineUsed = 'gemini_ai';
      if (useOffline) {
        aiResult = await extractVisualQuestionsOffline({
          pageImagePath: tmpRegionPath,
          enhancedImageBuffer: regionBuf,
          pageNumber: pageRow.page_number,
          dataDir: deps.dataDir,
        });
        engineUsed = 'offline_ocr';
      } else {
        try {
          aiResult = await extractVisualQuestionsFromPage({
            getGeminiClient: deps.getGeminiClient,
            getGeminiClients: deps.getGeminiClients,
            pageImagePath: tmpRegionPath,
            enhancedImageBuffer: regionBuf,
            singlePagePdfBuffer: null,
            pageNumber: pageRow.page_number,
            originalFilename: doc.original_filename,
            examNameHint: doc.exam_name,
            isCroppedRegion: true,
          });
        } catch (aiErr) {
          if (requestedEngine === 'ai') throw aiErr;
          aiResult = await extractVisualQuestionsOffline({
            pageImagePath: tmpRegionPath,
            enhancedImageBuffer: regionBuf,
            pageNumber: pageRow.page_number,
            dataDir: deps.dataDir,
          });
          engineUsed = 'offline_ocr_fallback';
        }
      }

      if (options?.questionNumberOverride && aiResult.questions.length === 1) {
        aiResult.questions[0].question_number_raw = String(options.questionNumberOverride).trim();
      }

      let targetInsertBaseOrder: number | undefined;
      if (options?.replaceQuestionId) {
        const oldQ = deps.dbGet<any>(
          'SELECT id, sort_order, approved_question_id FROM extracted_questions WHERE id = ? AND pdf_page_id = ?',
          [options.replaceQuestionId, pageRow.id]
        );
        if (oldQ && !oldQ.approved_question_id) {
          targetInsertBaseOrder = Number(oldQ.sort_order || 1);
          deps.dbRun('DELETE FROM answer_evidence WHERE extracted_question_id = ?', [oldQ.id]);
          deps.dbRun('DELETE FROM extracted_question_options WHERE extracted_question_id = ?', [oldQ.id]);
          deps.dbRun('DELETE FROM question_visual_associations WHERE extracted_question_id = ?', [oldQ.id]);
          deps.dbRun('DELETE FROM extracted_questions WHERE id = ?', [oldQ.id]);
        }
      } else if (options?.insertAfterQuestionId === 'START') {
        targetInsertBaseOrder = 1;
      } else if (options?.insertAfterQuestionId && options.insertAfterQuestionId !== 'END') {
        const afterQ = deps.dbGet<any>(
          'SELECT sort_order FROM extracted_questions WHERE id = ? AND pdf_page_id = ?',
          [options.insertAfterQuestionId, pageRow.id]
        );
        if (afterQ) {
          targetInsertBaseOrder = Number(afterQ.sort_order || 0) + 1;
        }
      }

      const figureKeywordRe =
        /\b(figure|diagram|chart|graph|table|mirror|water\s*image|paper|fold(?:ed|ing)?|embedded|dice|cube|venn|matrix|pattern|triangle|circle|quadrilateral|polygon|angle|circuit|shown\s+below|given\s+below)\b|आकृति|चित्र|ग्राफ|सारणी|पाई|पासा|दर्पण|जल\s*प्रतिबिम्ब|कागज|मोड़|वेन|त्रिभुज|वृत्त/i;

      const persisted = await persistAiPageExtraction({
        doc,
        pageRow,
        pageImagePath,
        pageWidth,
        pageHeight,
        cropsDir,
        aiResult,
        pageStart,
        appendMode: true,
        targetInsertBaseOrder,
        regionBbox,
        figureKeywordRe,
        skipAutoTranslation: engineUsed.startsWith('offline_ocr') || isGeminiQuotaRateLimited(pool.length),
      });

      const keyMatch = applyDocumentAnswerKeys(doc.id);
      syncDocumentMetrics(doc.id);
      return { ...persisted, engineUsed, answer_keys_matched: keyMatch.matched_count };
    } finally {
      try {
        if (fs.existsSync(tmpRegionPath)) fs.unlinkSync(tmpRegionPath);
      } catch {
        // ignore temp cleanup failure
      }
    }
  }

  async function ocrPreviewPageRegion(pageId: string, regionBbox: NormBox1000, langs?: string) {
    const pageRow = deps.dbGet<any>('SELECT * FROM pdf_pages WHERE id = ?', [pageId]);
    if (!pageRow) throw new Error('PDF page not found.');
    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [pageRow.pdf_document_id]);
    if (!doc) throw new Error('PDF document not found.');

    const { pageImagePath, pageWidth, pageHeight, cropsDir } = await ensurePageRendered(doc, pageRow);
    const pxRegion = normBoxToPixels(regionBbox, pageWidth, pageHeight, 4);
    const tmpRegionPath = path.join(cropsDir, `tmp_ocr_${deps.makeId('ocr')}.png`);
    const safeLangs = langs && ['eng', 'hin', 'eng+hin'].includes(langs) ? langs : 'eng';
    try {
      const regionBuf = await sharp(pageImagePath)
        .extract(pxRegion)
        .flatten({ background: '#ffffff' })
        .normalize()
        .sharpen({ sigma: 1.05 })
        .png({ compressionLevel: 3 })
        .toBuffer();
      fs.writeFileSync(tmpRegionPath, regionBuf);

      const res = await extractVisualQuestionsOffline({
        pageImagePath: tmpRegionPath,
        enhancedImageBuffer: regionBuf,
        pageNumber: pageRow.page_number,
        dataDir: deps.dataDir,
        langs: safeLangs,
        isSingleRegionCrop: true,
      });

      const firstQ = res.questions[0] || null;
      const mappedDiag = firstQ?.main_diagram_box ? mapSubBoxToFullPage(firstQ.main_diagram_box, regionBbox) : null;
      const optMap: Record<'A' | 'B' | 'C' | 'D', string> = { A: '', B: '', C: '', D: '' };
      if (firstQ) {
        for (const o of firstQ.options) {
          optMap[o.option_key] = o.text_en || o.text_hi || '';
        }
      }

      return {
        raw_text: res.raw_page_text || '',
        question_number_raw: firstQ?.question_number_raw || '',
        question_en: firstQ?.question_en || (firstQ ? '' : res.raw_page_text || ''),
        question_hi: firstQ?.question_hi || '',
        options: optMap,
        correct_option: firstQ?.response_sheet_evidence?.green_tick_option || firstQ?.printed_answer_key || '',
        subject_name: firstQ?.subject_name || '',
        main_diagram_bbox: mappedDiag,
        detected_count: res.questions.length,
      };
    } finally {
      try {
        if (fs.existsSync(tmpRegionPath)) fs.unlinkSync(tmpRegionPath);
      } catch {
        // ignore cleanup failure
      }
    }
  }

  function retryFailedDocumentPages(documentId: string, createdBy = 'admin') {
    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [documentId]);
    if (!doc) throw new Error('PDF document not found.');
    const now = new Date().toISOString();
    deps.dbRun(
      `UPDATE pdf_pages SET
        render_status = CASE WHEN render_status = 'failed' THEN 'pending' ELSE render_status END,
        extraction_status = CASE WHEN extraction_status IN ('failed', 'cancelled', 'processing') THEN 'pending' ELSE extraction_status END,
        last_error = NULL,
        updated_at = ?
       WHERE pdf_document_id = ? AND (render_status = 'failed' OR extraction_status IN ('failed', 'cancelled', 'processing'))`,
      [now, documentId]
    );
    return enqueueDocumentJob({
      documentId,
      jobType: 'RETRY_FAILED_PAGES',
      createdBy,
    });
  }

  function reprocessDocumentInMode(params: {
    documentId: string;
    extractionMode: VisualExtractionMode;
    batchPagesPerCall?: number;
    onlyIncomplete?: boolean;
    createdBy?: string;
  }) {
    const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [params.documentId]);
    if (!doc) throw new Error('PDF document not found.');
    const now = new Date().toISOString();
    const batchSize = Math.max(1, Math.min(5, Number(params.batchPagesPerCall || doc.batch_pages_per_call || 4)));

    deps.dbRun(
      `UPDATE pdf_documents SET extraction_mode = ?, batch_pages_per_call = ?, last_error = NULL, updated_at = ? WHERE id = ?`,
      [params.extractionMode, batchSize, now, params.documentId]
    );

    if (params.onlyIncomplete) {
      deps.dbRun(
        `UPDATE pdf_pages SET
          render_status = CASE WHEN render_status = 'failed' THEN 'pending' ELSE render_status END,
          extraction_status = CASE WHEN extraction_status != 'completed' THEN 'pending' ELSE extraction_status END,
          last_error = NULL,
          updated_at = ?
         WHERE pdf_document_id = ? AND extraction_status != 'completed'`,
        [now, params.documentId]
      );
    } else {
      deps.dbRun(
        `UPDATE pdf_pages SET
          render_status = CASE WHEN render_status = 'failed' THEN 'pending' ELSE render_status END,
          extraction_status = 'pending',
          last_error = NULL,
          updated_at = ?
         WHERE pdf_document_id = ?`,
        [now, params.documentId]
      );
    }

    return enqueueDocumentJob({
      documentId: params.documentId,
      jobType: params.onlyIncomplete ? 'RETRY_FAILED_PAGES' : 'FULL_PIPELINE',
      extractionMode: params.extractionMode,
      createdBy: params.createdBy,
    });
  }

  function resumeOnStartup(): { resumedJobs: number } {
    const now = new Date().toISOString();
    deps.dbRun(
      `UPDATE pdf_pages SET extraction_status = 'pending', updated_at = ? WHERE extraction_status = 'processing'`,
      [now]
    );
    const pendingJobs = deps.dbAll<any>(
      `SELECT * FROM extraction_jobs WHERE status IN ('QUEUED', 'RENDERING_PAGES', 'EXTRACTING')`
    );
    let resumed = 0;
    for (const j of pendingJobs) {
      const doc = deps.dbGet<any>('SELECT * FROM pdf_documents WHERE id = ?', [j.pdf_document_id]);
      const pages = doc
        ? deps.dbAll<any>('SELECT * FROM pdf_pages WHERE pdf_document_id = ?', [doc.id])
        : [];
      const allRenderedOnDisk =
        pages.length > 0 &&
        pages.every((p) => p.render_status === 'rendered' && p.image_path && fs.existsSync(p.image_path));
      const hasSourcePdf = Boolean(doc && doc.storage_path && fs.existsSync(doc.storage_path));

      if (doc && (hasSourcePdf || allRenderedOnDisk)) {
        resumed++;
      } else {
        deps.dbRun(
          `UPDATE extraction_jobs SET status = 'FAILED', last_error = 'Source PDF file missing on disk after restart.', updated_at = ? WHERE id = ?`,
          [now, j.id]
        );
        if (doc) {
          const extracted = Number(doc.extracted_questions_count || 0);
          deps.dbRun(
            `UPDATE pdf_documents SET status = ?, last_error = 'Source PDF file missing on disk after restart.', updated_at = ? WHERE id = ?`,
            [extracted > 0 ? 'partially_completed' : 'failed', now, doc.id]
          );
        }
      }
    }

    // Reconcile any orphaned 'processing' documents whose latest job already failed or vanished
    const staleDocs = deps.dbAll<any>(
      `SELECT id, extracted_questions_count FROM pdf_documents WHERE status IN ('processing', 'rendering', 'queued')`
    );
    for (const sd of staleDocs) {
      const active = deps.dbGet<any>(
        `SELECT id FROM extraction_jobs WHERE pdf_document_id = ? AND status IN ('QUEUED', 'RENDERING_PAGES', 'EXTRACTING') LIMIT 1`,
        [sd.id]
      );
      if (!active) {
        const extracted = Number(sd.extracted_questions_count || 0);
        deps.dbRun(
          `UPDATE pdf_documents SET status = ?, last_error = COALESCE(last_error, 'Previous job interrupted after server restart.'), updated_at = ? WHERE id = ?`,
          [extracted > 0 ? 'partially_completed' : 'failed', now, sd.id]
        );
      }
    }

    deps.persistDbImmediate();
    if (resumed > 0) triggerWorker();
    return { resumedJobs: resumed };
  }

  return {
    storeDir,
    enqueueDocumentJob,
    retryJob,
    cancelJob,
    reprocessSinglePage,
    reprocessPageRegion,
    ocrPreviewPageRegion,
    retryFailedDocumentPages,
    reprocessDocumentInMode,
    applyDocumentAnswerKeys,
    translateDocumentMissingQuestions,
    processSinglePageExtraction,
    syncDocumentMetrics,
    getGeminiKeyPoolCount: () => getClientPool().length,
    markDocDeleted: (docId: string) => deletedDocIds.add(docId),
    resumeOnStartup,
    triggerWorker,
    isWorkerBusy: () => isRunning,
  };
}
