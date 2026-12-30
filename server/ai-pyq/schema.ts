import fs from 'fs';
import path from 'path';
import type { Database as SqlJsDatabase } from 'sql.js';

export const PHASE_1_SCHEMA_VERSION = 1;
export const PHASE_2_SCHEMA_VERSION = 2;
export const DRIVE_SOURCE_PDF_FOLDER = 'Pariksha CBT Source PDFs';
export const DRIVE_EXAM_IMAGE_FOLDER = 'Pariksha CBT Exam Images';

export const PHASE_1_TABLES = [
  'exam_patterns',
  'pyq_documents',
  'pyq_ingestion_jobs',
  'pyq_job_pages',
  'pyq_image_staging',
  'question_duplicates',
  'question_verifications',
  'ai_generation_batches',
  'mock_test_blueprints',
  'admin_permissions',
  'ai_audit_logs',
] as const;

export const PHASE_2_TABLES = [
  ...PHASE_1_TABLES,
  'pyq_extracted_candidates',
] as const;

export const PHASE_1_QUESTION_COLUMNS: Array<[string, string]> = [
  ['solution_image_url', 'TEXT'],
  ['image_drive_file_id', 'TEXT'],
  ['option_a_drive_file_id', 'TEXT'],
  ['option_b_drive_file_id', 'TEXT'],
  ['option_c_drive_file_id', 'TEXT'],
  ['option_d_drive_file_id', 'TEXT'],
  ['solution_drive_file_id', 'TEXT'],
  ['source_document_id', 'TEXT'],
  ['original_filename', 'TEXT'],
  ['source_document_drive_id', 'TEXT'],
  ['source_page_number', 'INTEGER'],
  ['question_origin_category', "TEXT DEFAULT 'original_pyq'"],
  ['exam_pattern_id', 'TEXT'],
  ['canonical_hash', 'TEXT'],
  ['original_language', 'TEXT'],
  ['original_payload_json', 'TEXT'],
  ['translation_status', "TEXT DEFAULT 'native_bilingual'"],
  ['ai_confidence_score', 'REAL'],
  ['math_verified', 'INTEGER DEFAULT 0'],
  ['answer_verified_by_ai', 'INTEGER DEFAULT 0'],
  ['parent_question_id', 'TEXT'],
];

export interface Phase1SchemaDeps {
  db: SqlJsDatabase;
  dbAll: <T = any>(sql: string, params?: any[]) => T[];
  dbGet: <T = any>(sql: string, params?: any[]) => T | undefined;
  dbRun: (sql: string, params?: any[]) => void;
  getSetting: (key: string, defaultValue?: string) => string;
  setSetting: (key: string, value: string) => void;
  makeId: (prefix?: string) => string;
  dataDir: string;
  dbPath: string;
  adminEmails: Set<string>;
}

function ensureColumn(
  deps: Phase1SchemaDeps,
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

function createAutoBackupIfNeeded(
  deps: Phase1SchemaDeps,
  currentVersion: number,
  targetVersion: number = PHASE_1_SCHEMA_VERSION
): string | null {
  if (currentVersion >= targetVersion) return null;
  if (!fs.existsSync(deps.dbPath)) return null;

  const backupsDir = path.join(deps.dataDir, 'backups');
  if (!fs.existsSync(backupsDir)) {
    fs.mkdirSync(backupsDir, { recursive: true });
  }
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const backupPath = path.join(backupsDir, `cbt.sqlite.auto_pre_v${targetVersion}_${stamp}.bak`);
  fs.copyFileSync(deps.dbPath, backupPath);
  return backupPath;
}

interface SeedPattern {
  id: string;
  code: string;
  name: string;
  category: string;
  duration: number;
  pos: number;
  neg: number;
  totalQ: number;
  sections: Array<{ name: string; count: number }>;
}

const DEFAULT_EXAM_PATTERNS: SeedPattern[] = [
  {
    id: 'pat_ssc_cgl',
    code: 'SSC_CGL',
    name: 'SSC CGL (Tier I)',
    category: 'SSC',
    duration: 60,
    pos: 2.0,
    neg: 0.5,
    totalQ: 100,
    sections: [
      { name: 'General Intelligence & Reasoning', count: 25 },
      { name: 'General Awareness', count: 25 },
      { name: 'Quantitative Aptitude', count: 25 },
      { name: 'English Comprehension', count: 25 },
    ],
  },
  {
    id: 'pat_ssc_chsl',
    code: 'SSC_CHSL',
    name: 'SSC CHSL (10+2 Tier I)',
    category: 'SSC',
    duration: 60,
    pos: 2.0,
    neg: 0.5,
    totalQ: 100,
    sections: [
      { name: 'English Language', count: 25 },
      { name: 'General Intelligence', count: 25 },
      { name: 'Quantitative Aptitude', count: 25 },
      { name: 'General Awareness', count: 25 },
    ],
  },
  {
    id: 'pat_ssc_mts',
    code: 'SSC_MTS',
    name: 'SSC MTS',
    category: 'SSC',
    duration: 90,
    pos: 3.0,
    neg: 1.0,
    totalQ: 90,
    sections: [
      { name: 'Numerical & Mathematical Ability', count: 20 },
      { name: 'Reasoning Ability & Problem Solving', count: 20 },
      { name: 'General Awareness', count: 25 },
      { name: 'English Language & Comprehension', count: 25 },
    ],
  },
  {
    id: 'pat_ssc_gd',
    code: 'SSC_GD',
    name: 'SSC GD Constable',
    category: 'SSC',
    duration: 60,
    pos: 2.0,
    neg: 0.25,
    totalQ: 80,
    sections: [
      { name: 'General Intelligence & Reasoning', count: 20 },
      { name: 'General Knowledge & Awareness', count: 20 },
      { name: 'Elementary Mathematics', count: 20 },
      { name: 'English / Hindi', count: 20 },
    ],
  },
  {
    id: 'pat_ssc_cpo',
    code: 'SSC_CPO',
    name: 'SSC CPO (SI Paper I)',
    category: 'SSC',
    duration: 120,
    pos: 1.0,
    neg: 0.25,
    totalQ: 200,
    sections: [
      { name: 'General Intelligence & Reasoning', count: 50 },
      { name: 'General Knowledge & Awareness', count: 50 },
      { name: 'Quantitative Aptitude', count: 50 },
      { name: 'English Comprehension', count: 50 },
    ],
  },
  {
    id: 'pat_rrb_ntpc',
    code: 'RRB_NTPC',
    name: 'Railway RRB NTPC (CBT-1)',
    category: 'Railway',
    duration: 90,
    pos: 1.0,
    neg: 0.33,
    totalQ: 100,
    sections: [
      { name: 'General Awareness', count: 40 },
      { name: 'Mathematics', count: 30 },
      { name: 'General Intelligence & Reasoning', count: 30 },
    ],
  },
  {
    id: 'pat_rrb_group_d',
    code: 'RRB_GROUP_D',
    name: 'Railway Group D (CBT)',
    category: 'Railway',
    duration: 90,
    pos: 1.0,
    neg: 0.33,
    totalQ: 100,
    sections: [
      { name: 'General Science', count: 25 },
      { name: 'Mathematics', count: 25 },
      { name: 'General Intelligence & Reasoning', count: 30 },
      { name: 'General Awareness & Current Affairs', count: 20 },
    ],
  },
  {
    id: 'pat_rrb_alp',
    code: 'RRB_ALP',
    name: 'Railway ALP (CBT-1)',
    category: 'Railway',
    duration: 60,
    pos: 1.0,
    neg: 0.33,
    totalQ: 75,
    sections: [
      { name: 'Mathematics', count: 20 },
      { name: 'Mental Ability', count: 25 },
      { name: 'General Science', count: 20 },
      { name: 'General Awareness', count: 10 },
    ],
  },
  {
    id: 'pat_ibps_po',
    code: 'BANK_IBPS_PO',
    name: 'Banking (IBPS / SBI PO Prelims)',
    category: 'Banking',
    duration: 60,
    pos: 1.0,
    neg: 0.25,
    totalQ: 100,
    sections: [
      { name: 'English Language', count: 30 },
      { name: 'Quantitative Aptitude', count: 35 },
      { name: 'Reasoning Ability', count: 35 },
    ],
  },
  {
    id: 'pat_upsc_cse',
    code: 'UPSC_CSE',
    name: 'UPSC CSE (Prelims GS-I)',
    category: 'UPSC',
    duration: 120,
    pos: 2.0,
    neg: 0.66,
    totalQ: 100,
    sections: [
      { name: 'History, Polity, Geography & Economy', count: 65 },
      { name: 'Environment, Science & Current Affairs', count: 35 },
    ],
  },
  {
    id: 'pat_bpsc_cce',
    code: 'BPSC_CCE',
    name: 'BPSC CCE (Integrated Prelims)',
    category: 'BPSC & State PSC',
    duration: 120,
    pos: 1.0,
    neg: 0.33,
    totalQ: 150,
    sections: [
      { name: 'General Studies & Bihar Special', count: 140 },
      { name: 'General Mental Ability', count: 10 },
    ],
  },
  {
    id: 'pat_bihar_police',
    code: 'BIHAR_POLICE',
    name: 'Bihar Police (SI / Constable)',
    category: 'State Police',
    duration: 120,
    pos: 2.0,
    neg: 0.2,
    totalQ: 100,
    sections: [
      { name: 'General Knowledge & Current Issues', count: 75 },
      { name: 'General Science, Math & Hindi/English', count: 25 },
    ],
  },
  {
    id: 'pat_teaching_ctet',
    code: 'TEACHING_CTET',
    name: 'Teaching (CTET / BPSC TRE)',
    category: 'Teaching',
    duration: 150,
    pos: 1.0,
    neg: 0.0,
    totalQ: 150,
    sections: [
      { name: 'Child Development & Pedagogy', count: 30 },
      { name: 'Language I & II (Hindi/English)', count: 60 },
      { name: 'Mathematics / Subject & EVS / GS', count: 60 },
    ],
  },
];

export function initPhase1DatabaseSchema(deps: Phase1SchemaDeps): {
  migrated: boolean;
  previousVersion: number;
  currentVersion: number;
  addedColumns: string[];
  backupFile: string | null;
} {
  const prevVersion = Number(deps.getSetting('ai_pyq_schema_version', '0') || '0');
  const backupFile = createAutoBackupIfNeeded(deps, prevVersion);

  deps.db.run(`
    CREATE TABLE IF NOT EXISTS exam_patterns (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      default_duration_minutes INTEGER NOT NULL DEFAULT 60,
      default_positive_marks REAL NOT NULL DEFAULT 2.0,
      default_negative_marks REAL NOT NULL DEFAULT 0.5,
      total_questions_default INTEGER NOT NULL DEFAULT 100,
      language_support TEXT NOT NULL DEFAULT 'bilingual',
      sections_json TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS pyq_documents (
      id TEXT PRIMARY KEY,
      exam_pattern_id TEXT,
      exam_name TEXT NOT NULL,
      exam_year TEXT,
      shift TEXT,
      original_filename TEXT NOT NULL,
      file_sha256 TEXT NOT NULL,
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      drive_folder_name TEXT NOT NULL DEFAULT '${DRIVE_SOURCE_PDF_FOLDER}',
      drive_file_id TEXT NOT NULL,
      drive_web_view_link TEXT NOT NULL,
      language_detected TEXT DEFAULT 'pending',
      pdf_type TEXT DEFAULT 'pending',
      page_count INTEGER DEFAULT 0,
      ingestion_status TEXT NOT NULL DEFAULT 'archived_in_drive',
      question_folder_id TEXT,
      uploaded_by TEXT,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS pyq_ingestion_jobs (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      total_pages INTEGER NOT NULL DEFAULT 0,
      processed_pages INTEGER NOT NULL DEFAULT 0,
      failed_pages INTEGER NOT NULL DEFAULT 0,
      extracted_questions INTEGER NOT NULL DEFAULT 0,
      retry_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS pyq_job_pages (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      extracted_count INTEGER NOT NULL DEFAULT 0,
      retry_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT,
      UNIQUE(job_id, page_number)
    );

    CREATE TABLE IF NOT EXISTS pyq_image_staging (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      question_id TEXT,
      page_number INTEGER NOT NULL DEFAULT 1,
      role TEXT NOT NULL DEFAULT 'question_main',
      extraction_method TEXT NOT NULL DEFAULT 'embedded_pdf',
      drive_file_id TEXT,
      drive_url TEXT,
      before_drive_url TEXT,
      approval_status TEXT NOT NULL DEFAULT 'pending_review',
      approved_by TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS question_duplicates (
      id TEXT PRIMARY KEY,
      primary_question_id TEXT NOT NULL,
      duplicate_question_id TEXT NOT NULL,
      match_type TEXT NOT NULL DEFAULT 'exact_hash',
      similarity_score REAL NOT NULL DEFAULT 1.0,
      resolution_status TEXT NOT NULL DEFAULT 'pending_review',
      resolved_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS question_verifications (
      id TEXT PRIMARY KEY,
      question_id TEXT NOT NULL,
      verifier_id TEXT,
      verifier_email TEXT,
      verification_stage TEXT NOT NULL DEFAULT 'content',
      decision TEXT NOT NULL DEFAULT 'pending',
      notes TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_generation_batches (
      id TEXT PRIMARY KEY,
      exam_pattern_id TEXT,
      category TEXT NOT NULL DEFAULT 'ai_predicted',
      source_question_ids_json TEXT,
      generated_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'queued',
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS mock_test_blueprints (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      exam_pattern_id TEXT,
      source_mix_json TEXT,
      difficulty_mix_json TEXT,
      topic_weights_json TEXT,
      total_questions INTEGER NOT NULL DEFAULT 100,
      duration_minutes INTEGER NOT NULL DEFAULT 60,
      published_exam_id TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS admin_permissions (
      admin_id TEXT PRIMARY KEY,
      can_upload_pdfs INTEGER NOT NULL DEFAULT 1,
      can_approve_translations INTEGER NOT NULL DEFAULT 1,
      can_approve_diagrams INTEGER NOT NULL DEFAULT 1,
      can_publish_tests INTEGER NOT NULL DEFAULT 1,
      can_generate_ai_questions INTEGER NOT NULL DEFAULT 1,
      can_manage_patterns INTEGER NOT NULL DEFAULT 1,
      can_manage_rbac INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT,
      actor_email TEXT,
      action_type TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      details_json TEXT,
      created_at TEXT NOT NULL
    );
  `);

  const addedColumns: string[] = [];
  for (const [col, typeDef] of PHASE_1_QUESTION_COLUMNS) {
    if (ensureColumn(deps, 'questions', col, typeDef)) {
      addedColumns.push(col);
    }
  }

  deps.db.run(`
    CREATE INDEX IF NOT EXISTS idx_questions_canonical_hash ON questions(canonical_hash);
    CREATE INDEX IF NOT EXISTS idx_questions_exam_pattern ON questions(exam_pattern_id);
    CREATE INDEX IF NOT EXISTS idx_questions_source_doc ON questions(source_document_id);
    CREATE INDEX IF NOT EXISTS idx_pyq_documents_sha256 ON pyq_documents(file_sha256);
    CREATE INDEX IF NOT EXISTS idx_pyq_documents_pattern ON pyq_documents(exam_pattern_id);
    CREATE INDEX IF NOT EXISTS idx_ai_audit_logs_created ON ai_audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pyq_jobs_status ON pyq_ingestion_jobs(status);
  `);

  const now = new Date().toISOString();
  const patternCount = deps.dbGet<{ c: number }>('SELECT COUNT(*) as c FROM exam_patterns')?.c || 0;
  if (patternCount === 0) {
    for (const p of DEFAULT_EXAM_PATTERNS) {
      deps.dbRun(
        `INSERT OR IGNORE INTO exam_patterns (
          id, code, name, category, default_duration_minutes,
          default_positive_marks, default_negative_marks, total_questions_default,
          language_support, sections_json, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'bilingual', ?, 1, ?, ?)`,
        [
          p.id,
          p.code,
          p.name,
          p.category,
          p.duration,
          p.pos,
          p.neg,
          p.totalQ,
          JSON.stringify(p.sections),
          now,
          now,
        ]
      );
    }
  }

  // Ensure existing admins have default permissions rows
  const adminUsers = deps.dbAll<{ id: string; email: string }>(
    "SELECT id, email FROM users WHERE role = 'admin'"
  );
  for (const adm of adminUsers) {
    const isSuperAdmin = deps.adminEmails.has(String(adm.email || '').toLowerCase()) ? 1 : 0;
    deps.dbRun(
      `INSERT OR IGNORE INTO admin_permissions (
        admin_id, can_upload_pdfs, can_approve_translations, can_approve_diagrams,
        can_publish_tests, can_generate_ai_questions, can_manage_patterns, can_manage_rbac,
        updated_by, updated_at
      ) VALUES (?, 1, 1, 1, 1, 1, 1, ?, 'system_phase1_migration', ?)`,
      [adm.id, isSuperAdmin, now]
    );
  }

  const migrated = prevVersion < PHASE_1_SCHEMA_VERSION || addedColumns.length > 0;
  if (migrated) {
    deps.setSetting('ai_pyq_schema_version', String(PHASE_1_SCHEMA_VERSION));
    deps.dbRun(
      `INSERT INTO ai_audit_logs (id, actor_id, actor_email, action_type, entity_type, entity_id, details_json, created_at)
       VALUES (?, 'system', 'system@pariksha.cbt', 'phase1_schema_migration', 'database', 'v1', ?, ?)`,
      [
        deps.makeId('aud'),
        JSON.stringify({
          previous_version: prevVersion,
          new_version: PHASE_1_SCHEMA_VERSION,
          added_columns: addedColumns,
          tables_verified: PHASE_1_TABLES,
          backup_file: backupFile ? path.basename(backupPathForLog(backupFile)) : null,
        }),
        now,
      ]
    );
  }

  return {
    migrated,
    previousVersion: prevVersion,
    currentVersion: PHASE_1_SCHEMA_VERSION,
    addedColumns,
    backupFile,
  };
}

function backupPathForLog(p: string): string {
  return p;
}

export const PHASE_2_JOB_COLUMNS: Array<[string, string]> = [
  ['batch_size', 'INTEGER NOT NULL DEFAULT 2'],
  ['temp_file_path', 'TEXT'],
  ['language_detected', 'TEXT'],
  ['pdf_type', 'TEXT'],
  ['error_summary', 'TEXT'],
  ['created_by', 'TEXT'],
];

export const PHASE_2_JOB_PAGE_COLUMNS: Array<[string, string]> = [
  ['detected_language', 'TEXT'],
  ['processing_ms', 'INTEGER NOT NULL DEFAULT 0'],
];

export function initPhase2DatabaseSchema(deps: Phase1SchemaDeps): {
  migrated: boolean;
  previousVersion: number;
  currentVersion: number;
  addedJobColumns: string[];
  addedPageColumns: string[];
  backupFile: string | null;
} {
  const prevVersion = Number(deps.getSetting('ai_pyq_schema_version', '0') || '0');
  const backupFile = createAutoBackupIfNeeded(deps, prevVersion, PHASE_2_SCHEMA_VERSION);

  const addedJobColumns: string[] = [];
  for (const [col, typeDef] of PHASE_2_JOB_COLUMNS) {
    if (ensureColumn(deps, 'pyq_ingestion_jobs', col, typeDef)) {
      addedJobColumns.push(col);
    }
  }

  const addedPageColumns: string[] = [];
  for (const [col, typeDef] of PHASE_2_JOB_PAGE_COLUMNS) {
    if (ensureColumn(deps, 'pyq_job_pages', col, typeDef)) {
      addedPageColumns.push(col);
    }
  }

  deps.db.run(`
    CREATE TABLE IF NOT EXISTS pyq_extracted_candidates (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      exam_pattern_id TEXT,
      original_filename TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      candidate_index_on_page INTEGER NOT NULL DEFAULT 1,
      exam_name TEXT,
      exam_year TEXT,
      shift TEXT,
      question_text_raw TEXT NOT NULL,
      question_en TEXT,
      question_hi TEXT,
      option_a TEXT,
      option_b TEXT,
      option_c TEXT,
      option_d TEXT,
      correct_answer TEXT,
      explanation_raw TEXT,
      subject_name TEXT,
      topic_name TEXT,
      detected_language TEXT,
      has_diagram_hint INTEGER NOT NULL DEFAULT 0,
      diagram_description TEXT,
      confidence_score REAL NOT NULL DEFAULT 0.0,
      extraction_status TEXT NOT NULL DEFAULT 'unverified_extracted',
      raw_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_pyq_candidates_job_page ON pyq_extracted_candidates(job_id, page_number);
    CREATE INDEX IF NOT EXISTS idx_pyq_candidates_doc ON pyq_extracted_candidates(document_id);
    CREATE INDEX IF NOT EXISTS idx_pyq_candidates_status ON pyq_extracted_candidates(extraction_status);
    CREATE INDEX IF NOT EXISTS idx_pyq_candidates_lang ON pyq_extracted_candidates(detected_language);
    CREATE INDEX IF NOT EXISTS idx_pyq_job_pages_status ON pyq_job_pages(job_id, status);
  `);

  const migrated =
    prevVersion < PHASE_2_SCHEMA_VERSION ||
    addedJobColumns.length > 0 ||
    addedPageColumns.length > 0;

  if (migrated) {
    const now = new Date().toISOString();
    deps.setSetting('ai_pyq_schema_version', String(PHASE_2_SCHEMA_VERSION));
    deps.dbRun(
      `INSERT INTO ai_audit_logs (id, actor_id, actor_email, action_type, entity_type, entity_id, details_json, created_at)
       VALUES (?, 'system', 'system@pariksha.cbt', 'phase2_schema_migration', 'database', 'v2', ?, ?)`,
      [
        deps.makeId('aud'),
        JSON.stringify({
          previous_version: prevVersion,
          new_version: PHASE_2_SCHEMA_VERSION,
          added_job_columns: addedJobColumns,
          added_page_columns: addedPageColumns,
          tables_verified: PHASE_2_TABLES,
          backup_file: backupFile ? path.basename(backupPathForLog(backupFile)) : null,
        }),
        now,
      ]
    );
  }

  return {
    migrated,
    previousVersion: prevVersion,
    currentVersion: PHASE_2_SCHEMA_VERSION,
    addedJobColumns,
    addedPageColumns,
    backupFile,
  };
}

