import fs from 'fs';
import path from 'path';
import type { Database as SqlJsDatabase } from 'sql.js';

export const VISUAL_PDF_SCHEMA_VERSION = 5;

export const VISUAL_PDF_TABLES = [
  'pdf_documents',
  'pdf_pages',
  'extracted_questions',
  'extracted_question_options',
  'visual_assets',
  'question_visual_associations',
  'answer_evidence',
  'extraction_jobs',
] as const;

export interface VisualPdfSchemaDeps {
  db: SqlJsDatabase;
  dbAll: <T = any>(sql: string, params?: any[]) => T[];
  dbGet: <T = any>(sql: string, params?: any[]) => T | undefined;
  dbRun: (sql: string, params?: any[]) => void;
  getSetting: (key: string, defaultValue?: string) => string;
  setSetting: (key: string, value: string) => void;
  makeId: (prefix?: string) => string;
  dataDir: string;
  dbPath: string;
}

function ensureColumn(
  deps: VisualPdfSchemaDeps,
  table: string,
  column: string,
  typeDef: string
): boolean {
  const cols = deps.dbAll<{ name: string }>(`PRAGMA table_info(${table})`);
  const exists = cols.some((c) => String(c.name).toLowerCase() === column.toLowerCase());
  if (exists) return false;
  deps.db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${typeDef};`);
  return true;
}

export function initVisualPdfDatabaseSchema(deps: VisualPdfSchemaDeps): {
  migrated: boolean;
  previousVersion: number;
  currentVersion: number;
  addedColumns: string[];
} {
  const prevVersion = Number(deps.getSetting('visual_pdf_schema_version', '0') || '0');
  if (prevVersion < VISUAL_PDF_SCHEMA_VERSION && fs.existsSync(deps.dbPath)) {
    const backupsDir = path.join(deps.dataDir, 'backups');
    if (!fs.existsSync(backupsDir)) fs.mkdirSync(backupsDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
    const backupPath = path.join(backupsDir, `cbt.sqlite.auto_pre_visual_v${VISUAL_PDF_SCHEMA_VERSION}_${stamp}.bak`);
    try {
      fs.copyFileSync(deps.dbPath, backupPath);
    } catch {
      // ignore backup failure if disk read-only or busy
    }
  }

  deps.db.run(`
    CREATE TABLE IF NOT EXISTS pdf_documents (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      file_sha256 TEXT NOT NULL,
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      storage_path TEXT NOT NULL,
      exam_name TEXT,
      exam_year TEXT,
      shift TEXT,
      exam_pattern_id TEXT,
      total_pages INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'uploaded',
      progress_percent REAL NOT NULL DEFAULT 0,
      detected_questions_count INTEGER NOT NULL DEFAULT 0,
      extracted_questions_count INTEGER NOT NULL DEFAULT 0,
      needs_review_count INTEGER NOT NULL DEFAULT 0,
      failed_pages_count INTEGER NOT NULL DEFAULT 0,
      assets_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      uploaded_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS pdf_pages (
      id TEXT PRIMARY KEY,
      pdf_document_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      image_path TEXT,
      width INTEGER NOT NULL DEFAULT 0,
      height INTEGER NOT NULL DEFAULT 0,
      dpi INTEGER NOT NULL DEFAULT 300,
      render_status TEXT NOT NULL DEFAULT 'pending',
      extraction_status TEXT NOT NULL DEFAULT 'pending',
      detected_blocks_count INTEGER NOT NULL DEFAULT 0,
      raw_text TEXT,
      last_error TEXT,
      processing_ms INTEGER NOT NULL DEFAULT 0,
      retry_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT,
      UNIQUE(pdf_document_id, page_number)
    );

    CREATE TABLE IF NOT EXISTS extracted_questions (
      id TEXT PRIMARY KEY,
      pdf_document_id TEXT NOT NULL,
      pdf_page_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      question_number_raw TEXT,
      sort_order INTEGER NOT NULL DEFAULT 1,
      source_block_bbox_json TEXT,
      question_text_bbox_json TEXT,
      question_en TEXT,
      question_hi TEXT,
      question_text_raw TEXT NOT NULL,
      detected_language TEXT NOT NULL DEFAULT 'en',
      translation_status TEXT NOT NULL DEFAULT 'EN_ONLY',
      correct_option TEXT,
      explanation_en TEXT,
      explanation_hi TEXT,
      subject_name TEXT,
      topic_name TEXT,
      difficulty TEXT NOT NULL DEFAULT 'medium',
      exam_name TEXT,
      exam_year TEXT,
      shift TEXT,
      has_diagram INTEGER NOT NULL DEFAULT 0,
      diagram_description TEXT,
      is_response_sheet_cleaned INTEGER NOT NULL DEFAULT 0,
      cleaning_notes TEXT,
      confidence_score REAL NOT NULL DEFAULT 0.8,
      verification_status TEXT NOT NULL DEFAULT 'NEEDS_REVIEW',
      verification_notes TEXT,
      approved_question_id TEXT,
      content_hash TEXT,
      raw_ai_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS extracted_question_options (
      id TEXT PRIMARY KEY,
      extracted_question_id TEXT NOT NULL,
      option_key TEXT NOT NULL,
      option_index INTEGER NOT NULL,
      text_en TEXT,
      text_hi TEXT,
      has_image INTEGER NOT NULL DEFAULT 0,
      visual_asset_id TEXT,
      bbox_json TEXT,
      is_cleaned INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT,
      UNIQUE(extracted_question_id, option_key)
    );

    CREATE TABLE IF NOT EXISTS visual_assets (
      id TEXT PRIMARY KEY,
      pdf_document_id TEXT NOT NULL,
      pdf_page_id TEXT,
      page_number INTEGER NOT NULL DEFAULT 1,
      asset_kind TEXT NOT NULL,
      source_origin TEXT NOT NULL DEFAULT 'PDF_PAGE_CROP',
      file_path TEXT NOT NULL,
      public_url TEXT,
      width INTEGER NOT NULL DEFAULT 0,
      height INTEGER NOT NULL DEFAULT 0,
      bbox_json TEXT,
      visual_quality_status TEXT NOT NULL DEFAULT 'HIGH',
      is_cleaned INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS question_visual_associations (
      id TEXT PRIMARY KEY,
      extracted_question_id TEXT NOT NULL,
      visual_asset_id TEXT NOT NULL,
      role TEXT NOT NULL,
      display_order INTEGER NOT NULL DEFAULT 0,
      is_shared INTEGER NOT NULL DEFAULT 0,
      caption TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS answer_evidence (
      id TEXT PRIMARY KEY,
      extracted_question_id TEXT UNIQUE NOT NULL,
      chosen_option TEXT,
      green_tick_detected INTEGER NOT NULL DEFAULT 0,
      green_tick_option TEXT,
      red_cross_detected INTEGER NOT NULL DEFAULT 0,
      red_cross_options_json TEXT,
      raw_status_label TEXT,
      evidence_asset_id TEXT,
      evidence_snippet TEXT,
      confidence REAL NOT NULL DEFAULT 0,
      verification_status TEXT NOT NULL DEFAULT 'NEEDS_REVIEW',
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS extraction_jobs (
      id TEXT PRIMARY KEY,
      pdf_document_id TEXT NOT NULL,
      job_type TEXT NOT NULL DEFAULT 'FULL_PIPELINE',
      status TEXT NOT NULL DEFAULT 'QUEUED',
      total_pages INTEGER NOT NULL DEFAULT 0,
      rendered_pages INTEGER NOT NULL DEFAULT 0,
      processed_pages INTEGER NOT NULL DEFAULT 0,
      failed_pages INTEGER NOT NULL DEFAULT 0,
      detected_questions INTEGER NOT NULL DEFAULT 0,
      extracted_questions INTEGER NOT NULL DEFAULT 0,
      assets_created INTEGER NOT NULL DEFAULT 0,
      current_stage TEXT DEFAULT 'queued',
      current_page INTEGER DEFAULT 0,
      last_error TEXT,
      started_at TEXT,
      completed_at TEXT,
      cancelled_at TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_vpdf_docs_sha256 ON pdf_documents(file_sha256);
    CREATE INDEX IF NOT EXISTS idx_vpdf_docs_status ON pdf_documents(status);
    CREATE INDEX IF NOT EXISTS idx_vpdf_pages_doc_num ON pdf_pages(pdf_document_id, page_number);
    CREATE INDEX IF NOT EXISTS idx_vpdf_q_doc_page ON extracted_questions(pdf_document_id, page_number, sort_order);
    CREATE INDEX IF NOT EXISTS idx_vpdf_q_status ON extracted_questions(verification_status);
    CREATE INDEX IF NOT EXISTS idx_vpdf_q_hash ON extracted_questions(content_hash);
    CREATE INDEX IF NOT EXISTS idx_vpdf_opts_q ON extracted_question_options(extracted_question_id);
    CREATE INDEX IF NOT EXISTS idx_vpdf_assets_doc ON visual_assets(pdf_document_id, page_number);
    CREATE INDEX IF NOT EXISTS idx_vpdf_assoc_q ON question_visual_associations(extracted_question_id, display_order);
    CREATE INDEX IF NOT EXISTS idx_vpdf_jobs_doc ON extraction_jobs(pdf_document_id, created_at);
  `);

  const addedColumns: string[] = [];
  if (ensureColumn(deps, 'questions', 'supporting_images_json', 'TEXT')) {
    addedColumns.push('supporting_images_json');
  }
  if (ensureColumn(deps, 'questions', 'content_hash', 'TEXT')) {
    addedColumns.push('content_hash');
  }
  if (ensureColumn(deps, 'pdf_pages', 'page_type', "TEXT DEFAULT 'QUESTION_PAGE'")) {
    addedColumns.push('pdf_pages.page_type');
  }
  if (ensureColumn(deps, 'pdf_pages', 'answer_key_json', 'TEXT')) {
    addedColumns.push('pdf_pages.answer_key_json');
  }
  if (ensureColumn(deps, 'pdf_documents', 'published_exam_id', 'TEXT')) {
    addedColumns.push('pdf_documents.published_exam_id');
  }
  if (ensureColumn(deps, 'pdf_documents', 'extraction_mode', "TEXT DEFAULT 'standard'")) {
    addedColumns.push('pdf_documents.extraction_mode');
  }
  if (ensureColumn(deps, 'pdf_documents', 'batch_pages_per_call', 'INTEGER DEFAULT 1')) {
    addedColumns.push('pdf_documents.batch_pages_per_call');
  }
  if (ensureColumn(deps, 'extraction_jobs', 'extraction_mode', "TEXT DEFAULT 'standard'")) {
    addedColumns.push('extraction_jobs.extraction_mode');
  }
  deps.db.run('CREATE INDEX IF NOT EXISTS idx_questions_content_hash ON questions(content_hash);');

  const migrated = prevVersion < VISUAL_PDF_SCHEMA_VERSION || addedColumns.length > 0;
  if (migrated) {
    deps.setSetting('visual_pdf_schema_version', String(VISUAL_PDF_SCHEMA_VERSION));
  }

  return {
    migrated,
    previousVersion: prevVersion,
    currentVersion: VISUAL_PDF_SCHEMA_VERSION,
    addedColumns,
  };
}
