import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import multer from 'multer';
import nodemailer from 'nodemailer';
import initSqlJs, { Database as SqlJsDatabase } from 'sql.js';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { initPhase1DatabaseSchema, initPhase2DatabaseSchema } from './server/ai-pyq/schema.js';
import { createPhase1Router } from './server/ai-pyq/phase1Router.js';
import { createPyqQueueManager } from './server/ai-pyq/queueWorker.js';
import { createPhase2Router } from './server/ai-pyq/phase2Router.js';
import { initVisualPdfDatabaseSchema } from './server/visual-pdf/schema.js';
import { createVisualPdfWorker } from './server/visual-pdf/jobWorker.js';
import { createVisualPdfRouter } from './server/visual-pdf/router.js';

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'cbt.sqlite');
const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
const GEMINI_MODEL = 'gemini-4-hydrogen';
const GEMINI_FALLBACK_MODEL = 'gemini-3.5-flash-lite';

const ADMIN_EMAILS = new Set([
  'rudrarock38@gmail.com',
  'rudrap851@gmail.com',
]);

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

function loadOrCreateSessionSecret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16) {
    return process.env.SESSION_SECRET.trim();
  }
  const secretPath = path.join(DATA_DIR, '.session_secret');
  try {
    if (fs.existsSync(secretPath)) {
      const saved = fs.readFileSync(secretPath, 'utf-8').trim();
      if (saved.length >= 32) return saved;
    }
    const generated = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(secretPath, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(48).toString('hex');
  }
}

const SESSION_SECRET = loadOrCreateSessionSecret();

// Load Firebase config if present
let firebaseCfg: Record<string, string> = {};
try {
  const fbPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(fbPath)) {
    firebaseCfg = JSON.parse(fs.readFileSync(fbPath, 'utf-8'));
  }
} catch {
  firebaseCfg = {};
}

// Gemini client pool helper (strictly server-side; supports optional backup keys via Secrets)
function getConfiguredGeminiKeys(): string[] {
  const candidates = [
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3,
    process.env.GEMINI_BACKUP_API_KEY,
  ];
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const raw of candidates) {
    const k = String(raw || '').trim();
    if (!k || k === 'MY_GEMINI_API_KEY' || seen.has(k)) continue;
    seen.add(k);
    valid.push(k);
  }
  return valid;
}

function getGeminiClients(): GoogleGenAI[] {
  return getConfiguredGeminiKeys().map(
    (apiKey) =>
      new GoogleGenAI({
        apiKey,
        httpOptions: {
          timeout: 90000,
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      })
  );
}

function getGeminiClient(): GoogleGenAI | null {
  const clients = getGeminiClients();
  return clients[0] || null;
}

// ---------------------------------------------------------------------------
// Crypto & Token Helpers
// ---------------------------------------------------------------------------
function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string | null | undefined): boolean {
  if (!storedHash) return false;
  if (!storedHash.includes(':')) {
    return password === storedHash;
  }
  const [salt, key] = storedHash.split(':');
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

interface AuthPayload {
  id: string;
  email: string;
  role: 'admin' | 'student';
  name: string;
  exp: number;
}

function signToken(payload: Omit<AuthPayload, 'exp'>): string {
  const full: AuthPayload = {
    ...payload,
    exp: Date.now() + 1000 * 60 * 60 * 24 * 7, // 7 days
  };
  const body = Buffer.from(JSON.stringify(full)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyToken(token: string): AuthPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    const expected = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8')) as AuthPayload;
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

function makeId(prefix = 'id'): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

// ---------------------------------------------------------------------------
// SQLite (sql.js) Database Wrapper
// ---------------------------------------------------------------------------
let db: SqlJsDatabase;
let saveTimer: NodeJS.Timeout | null = null;

function persistDbImmediate() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!db) return;
  try {
    const data = db.export();
    fs.writeFileSync(DB_PATH, Buffer.from(data));
  } catch (err) {
    console.error('[DB Persist Error]', err);
  }
}

function scheduleSaveDb() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    persistDbImmediate();
  }, 150);
}

function dbAll<T = any>(sql: string, params: any[] = []): T[] {
  const stmt = db.prepare(sql);
  try {
    if (params.length > 0) stmt.bind(params);
    const rows: T[] = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject() as T);
    }
    return rows;
  } finally {
    stmt.free();
  }
}

function dbGet<T = any>(sql: string, params: any[] = []): T | undefined {
  const rows = dbAll<T>(sql, params);
  return rows[0];
}

function dbRun(sql: string, params: any[] = []): void {
  db.run(sql, params);
  scheduleSaveDb();
}

function getSetting(key: string, defaultValue = ''): string {
  const row = dbGet<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? row.value : defaultValue;
}

function setSetting(key: string, value: string): void {
  dbRun(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value]
  );
}

function sanitizeUser(u: any) {
  if (!u) return null;
  const copy = { ...u };
  delete copy.password_hash;
  return copy;
}

function normalizeAnswerLetter(
  val: any,
  options?: { a?: string; b?: string; c?: string; d?: string; aHi?: string; bHi?: string; cHi?: string; dHi?: string }
): 'A' | 'B' | 'C' | 'D' | '' {
  const raw = String(val ?? '').trim();
  if (!raw) return '';
  const s = raw.toUpperCase();

  // Direct numbers or Hindi Devanagari letters
  if (s === '1' || raw === 'क' || raw === 'अ') return 'A';
  if (s === '2' || raw === 'ख' || raw === 'ब') return 'B';
  if (s === '3' || raw === 'ग' || raw === 'स') return 'C';
  if (s === '4' || raw === 'घ' || raw === 'द') return 'D';

  // Exact single letter A/B/C/D or wrapped like (B), [C], B), B., Option B, Opt C, Answer: D, Option 2
  const cleaned = s
    .replace(/^(?:ANSWER|ANS|CORRECT\s*ANSWER|CORRECT\s*OPTION|RIGHT\s*ANSWER|OPTION|OPT|CHOICE|KEY|उत्तर)\s*[:\.\-\s]*/i, '')
    .replace(/^[\(\[\s]+|[\)\]\.\s]+$/g, '')
    .trim();

  if (cleaned === 'A' || cleaned === '1' || cleaned === 'क' || cleaned === 'अ') return 'A';
  if (cleaned === 'B' || cleaned === '2' || cleaned === 'ख' || cleaned === 'ब') return 'B';
  if (cleaned === 'C' || cleaned === '3' || cleaned === 'ग' || cleaned === 'स') return 'C';
  if (cleaned === 'D' || cleaned === '4' || cleaned === 'घ' || cleaned === 'द') return 'D';

  const prefixMatch = cleaned.match(/^([ABCD])(?:[\)\].:\s]|$)/);
  if (prefixMatch) return prefixMatch[1] as 'A' | 'B' | 'C' | 'D';

  // Fallback: match against actual option text if spreadsheet put answer text instead of letter
  if (options) {
    const normRaw = raw.toLowerCase().trim();
    const candidates: Array<['A' | 'B' | 'C' | 'D', string | undefined]> = [
      ['A', options.a],
      ['A', options.aHi],
      ['B', options.b],
      ['B', options.bHi],
      ['C', options.c],
      ['C', options.cHi],
      ['D', options.d],
      ['D', options.dHi],
    ];
    for (const [letter, optText] of candidates) {
      if (optText && optText.trim().toLowerCase() === normRaw) {
        return letter;
      }
    }
  }

  return '';
}

function canonicalHeaderKey(key: string): string {
  return String(key || '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\(\)\[\]\{\}]/g, ' ')
    .replace(/[-_./]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildNormalizedRowMap(row: Record<string, any>): Map<string, any> {
  const map = new Map<string, any>();
  if (!row || typeof row !== 'object') return map;
  for (const [k, v] of Object.entries(row)) {
    const canon = canonicalHeaderKey(k);
    if (!canon) continue;
    if (!map.has(canon) || String(map.get(canon) ?? '').trim() === '') {
      map.set(canon, v);
    }
    const compact = canon.replace(/\s+/g, '');
    if (!map.has(compact) || String(map.get(compact) ?? '').trim() === '') {
      map.set(compact, v);
    }
  }
  return map;
}

function getRowField(map: Map<string, any>, aliases: string[]): string {
  for (const alias of aliases) {
    const canon = canonicalHeaderKey(alias);
    const val = map.get(canon) ?? map.get(canon.replace(/\s+/g, ''));
    if (val !== undefined && val !== null) {
      const str = String(val).trim();
      if (str !== '') return str;
    }
  }
  return '';
}

function sanitizeSvgMarkup(svgRaw: string): string | null {
  const cleaned = String(svgRaw || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<(iframe|object|embed|applet|meta|link)[\s\S]*?(?:\/>|<\/\1>)/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:href|xlink:href)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '');
  if (!/<svg[\s>]/i.test(cleaned)) return null;
  return cleaned;
}

function persistOrSanitizeBulkImageUrl(raw: string, writeToDisk = false): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (s.startsWith('http://') || s.startsWith('https://') || s.startsWith('/uploads/')) return s;

  const dataMatch = s.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif|svg\+xml));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (dataMatch) {
    const mime = dataMatch[1].toLowerCase();
    const b64 = dataMatch[2].replace(/\s+/g, '');
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length || buf.length > 5 * 1024 * 1024) return null;

    if (mime === 'image/svg+xml') {
      const sanitizedSvg = sanitizeSvgMarkup(buf.toString('utf-8'));
      if (!sanitizedSvg) return null;
      if (!writeToDisk) {
        return `data:image/svg+xml;base64,${Buffer.from(sanitizedSvg, 'utf-8').toString('base64')}`;
      }
      const outBuf = Buffer.from(sanitizedSvg, 'utf-8');
      const hash = crypto.createHash('sha256').update(outBuf).digest('hex').slice(0, 16);
      const fileName = `diag_${hash}.svg`;
      const destPath = path.join(UPLOADS_DIR, fileName);
      if (!fs.existsSync(destPath)) {
        fs.writeFileSync(destPath, outBuf);
      }
      return `/uploads/${fileName}`;
    }

    if (!writeToDisk) {
      return `data:${mime};base64,${b64}`;
    }
    const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : mime === 'image/gif' ? '.gif' : '.jpg';
    const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    const fileName = `diag_${hash}${ext}`;
    const destPath = path.join(UPLOADS_DIR, fileName);
    if (!fs.existsSync(destPath)) {
      fs.writeFileSync(destPath, buf);
    }
    return `/uploads/${fileName}`;
  }

  return null;
}

function sanitizeBulkImageUrl(raw: string): string | null {
  return persistOrSanitizeBulkImageUrl(raw, false);
}

function fetchQuestionsByIds(ids: string[]): any[] {
  if (!ids.length) return [];
  const results: any[] = [];
  const CHUNK = 400;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const rows = dbAll<any>(
      `SELECT * FROM questions WHERE id IN (${chunk.map(() => '?').join(',')})`,
      chunk
    );
    results.push(...rows);
  }
  return results;
}

function findOrCreateSubject(
  nameInput?: string | null,
  fallbackId?: string | null,
  explicitRowId?: string | null,
  createIfMissing = true
): { id: string; name: string } {
  if (explicitRowId) {
    const byExplicit = dbGet<{ id: string; name: string }>('SELECT id, name FROM subjects WHERE id = ?', [explicitRowId]);
    if (byExplicit) return byExplicit;
  }

  const existingAll = dbAll<{ id: string; name: string }>('SELECT id, name FROM subjects');
  const cleanName = (nameInput || '').trim();

  if (cleanName) {
    const normalized = cleanName.toLowerCase();
    const exact = existingAll.find((s) => s.name.toLowerCase() === normalized);
    if (exact) return exact;

    // Smart alias matching
    const aliasMap: Array<[string[], string]> = [
      [['math', 'mathematics', 'quant', 'quantitative', 'arithmetic', 'गणित'], 'Quantitative Aptitude'],
      [['reason', 'intelligence', 'logic', 'mental', 'तर्क', 'रीजनिंग'], 'Reasoning & Logic'],
      [['science', 'physics', 'chemistry', 'biology', 'विज्ञान'], 'General Science'],
      [['english', 'comprehension', 'grammar', 'अंग्रेजी'], 'English Comprehension'],
      [['gk', 'gs', 'general studies', 'general awareness', 'history', 'polity', 'geography', 'economy', 'सामान्य'], 'General Studies'],
    ];
    for (const [keywords, canonical] of aliasMap) {
      if (keywords.some((k) => normalized.includes(k))) {
        const found = existingAll.find((s) => s.name.toLowerCase() === canonical.toLowerCase());
        if (found) return found;
      }
    }

    if (!createIfMissing) {
      return {
        id: `sub_pending_${cleanName.toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 24) || 'custom'}`,
        name: cleanName,
      };
    }

    const newId = makeId('sub');
    const code = cleanName.replace(/[^a-zA-Z]/g, '').slice(0, 6).toUpperCase() || 'GEN';
    dbRun('INSERT INTO subjects (id, name, code, description, created_at) VALUES (?, ?, ?, ?, ?)', [
      newId,
      cleanName,
      code,
      `${cleanName} question bank category`,
      new Date().toISOString(),
    ]);
    return { id: newId, name: cleanName };
  }

  if (fallbackId) {
    const byFallback = dbGet<{ id: string; name: string }>('SELECT id, name FROM subjects WHERE id = ?', [fallbackId]);
    if (byFallback) return byFallback;
  }

  const defaultName = 'General Studies';
  const gs = existingAll.find((s) => s.name.toLowerCase() === defaultName.toLowerCase());
  if (gs) return gs;

  if (!createIfMissing) {
    return { id: 'sub_gs', name: defaultName };
  }

  const newId = makeId('sub');
  dbRun('INSERT INTO subjects (id, name, code, description, created_at) VALUES (?, ?, ?, ?, ?)', [
    newId,
    defaultName,
    'GS',
    `${defaultName} question bank category`,
    new Date().toISOString(),
  ]);
  return { id: newId, name: defaultName };
}

function findOrCreateTopic(subjectId: string, topicName?: string | null): string | null {
  const clean = (topicName || '').trim();
  if (!clean) return null;
  const existing = dbGet<{ id: string }>(
    'SELECT id FROM topics WHERE subject_id = ? AND LOWER(name) = LOWER(?)',
    [subjectId, clean]
  );
  if (existing) return existing.id;
  const id = makeId('top');
  dbRun('INSERT INTO topics (id, subject_id, name, description, created_at) VALUES (?, ?, ?, ?, ?)', [
    id,
    subjectId,
    clean,
    `${clean} topic`,
    new Date().toISOString(),
  ]);
  return id;
}

function getNextQuestionCode(): string {
  const row = dbGet<{ cnt: number }>('SELECT COUNT(*) as cnt FROM questions');
  const n = (row?.cnt || 0) + 1;
  return `BDC-Q${String(n).padStart(4, '0')}`;
}

async function initDatabase() {
  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      mobile TEXT,
      roll_number TEXT UNIQUE,
      password_hash TEXT,
      role TEXT NOT NULL DEFAULT 'student',
      status TEXT NOT NULL DEFAULT 'active',
      dob TEXT,
      gender TEXT,
      category TEXT,
      guardian_name TEXT,
      address TEXT,
      qualification TEXT,
      target_exam TEXT,
      admit_card_enabled INTEGER NOT NULL DEFAULT 1,
      email_verified INTEGER NOT NULL DEFAULT 1,
      assigned_exam_id TEXT,
      seat_number TEXT,
      entry_token TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS subjects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT,
      description TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS topics (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS questions (
      id TEXT PRIMARY KEY,
      question_id_code TEXT,
      subject_id TEXT NOT NULL,
      topic_id TEXT,
      subtopic TEXT,
      question_en TEXT NOT NULL,
      question_hi TEXT,
      option_a_en TEXT,
      option_a_hi TEXT,
      option_b_en TEXT,
      option_b_hi TEXT,
      option_c_en TEXT,
      option_c_hi TEXT,
      option_d_en TEXT,
      option_d_hi TEXT,
      option_a_image_url TEXT,
      option_b_image_url TEXT,
      option_c_image_url TEXT,
      option_d_image_url TEXT,
      image_url TEXT,
      has_diagram INTEGER DEFAULT 0,
      correct_answer TEXT NOT NULL,
      difficulty TEXT DEFAULT 'medium',
      marks REAL DEFAULT 1,
      negative_marks REAL DEFAULT 0.25,
      explanation TEXT,
      explanation_en TEXT,
      explanation_hi TEXT,
      source_type TEXT DEFAULT 'manual',
      verification_status TEXT DEFAULT 'admin_verified',
      source_exam TEXT,
      source_year TEXT,
      source_document_url TEXT,
      source_page TEXT,
      language_mode TEXT DEFAULT 'bilingual',
      exam_category TEXT,
      pyq_year TEXT,
      shift TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS exams (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      exam_code TEXT,
      exam_category TEXT,
      exam_type TEXT,
      description TEXT,
      subject_id TEXT,
      total_questions INTEGER DEFAULT 0,
      total_marks REAL DEFAULT 0,
      passing_marks REAL DEFAULT 33,
      duration_minutes INTEGER DEFAULT 60,
      positive_marks REAL DEFAULT 1,
      negative_marks REAL DEFAULT 0.25,
      language_mode TEXT DEFAULT 'bilingual',
      difficulty_level TEXT DEFAULT 'Mixed',
      exam_mode TEXT DEFAULT 'Full Test',
      start_datetime TEXT,
      end_datetime TEXT,
      status TEXT DEFAULT 'live',
      instructions TEXT,
      is_active INTEGER DEFAULT 1,
      is_locked INTEGER DEFAULT 0,
      results_published INTEGER DEFAULT 1,
      admit_card_enabled INTEGER DEFAULT 1,
      allow_reattempt INTEGER DEFAULT 1,
      max_attempts INTEGER DEFAULT 0,
      require_gate_verification INTEGER DEFAULT 0,
      calculator_enabled INTEGER DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS exam_questions (
      id TEXT PRIMARY KEY,
      exam_id TEXT NOT NULL,
      question_id TEXT NOT NULL,
      order_index INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS exam_attempts (
      id TEXT PRIMARY KEY,
      exam_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'in_progress',
      start_time TEXT NOT NULL,
      end_time TEXT,
      tab_switches INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS answers (
      id TEXT PRIMARY KEY,
      attempt_id TEXT NOT NULL,
      question_id TEXT NOT NULL,
      selected_option TEXT,
      is_marked_for_review INTEGER DEFAULT 0,
      is_visited INTEGER DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE(attempt_id, question_id)
    );

    CREATE TABLE IF NOT EXISTS results (
      id TEXT PRIMARY KEY,
      attempt_id TEXT UNIQUE NOT NULL,
      exam_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      total_questions INTEGER DEFAULT 0,
      total_marks REAL DEFAULT 0,
      attempted INTEGER DEFAULT 0,
      correct INTEGER DEFAULT 0,
      wrong INTEGER DEFAULT 0,
      unanswered INTEGER DEFAULT 0,
      marks_obtained REAL DEFAULT 0,
      negative_marks_deducted REAL DEFAULT 0,
      final_score REAL DEFAULT 0,
      percentage REAL DEFAULT 0,
      accuracy REAL DEFAULT 0,
      time_taken_seconds INTEGER DEFAULT 0,
      rank INTEGER DEFAULT 1,
      is_published INTEGER DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS candidate_verifications (
      id TEXT PRIMARY KEY,
      exam_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      verification_status TEXT DEFAULT 'pending',
      seat_number TEXT,
      entry_token TEXT,
      desk_notes TEXT,
      verified_at TEXT,
      verified_by TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(exam_id, student_id)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_otps (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      otp_code TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      used INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS registration_otps (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      name TEXT NOT NULL,
      mobile TEXT,
      password_hash TEXT NOT NULL,
      otp_hash TEXT NOT NULL,
      attempts INTEGER DEFAULT 0,
      expires_at INTEGER NOT NULL,
      used INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS email_senders (
      id TEXT PRIMARY KEY,
      label TEXT,
      email TEXT UNIQUE NOT NULL,
      app_password TEXT NOT NULL,
      smtp_host TEXT DEFAULT 'smtp.gmail.com',
      smtp_port INTEGER DEFAULT 587,
      daily_limit INTEGER DEFAULT 480,
      sent_today INTEGER DEFAULT 0,
      last_sent_date TEXT,
      is_primary INTEGER DEFAULT 0,
      is_enabled INTEGER DEFAULT 1,
      status TEXT DEFAULT 'active',
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS approved_admin_emails (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT,
      notes TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      added_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS question_folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT UNIQUE,
      description TEXT,
      color TEXT DEFAULT 'indigo',
      sort_order INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS question_files (
      id TEXT PRIMARY KEY,
      folder_id TEXT NOT NULL,
      name TEXT NOT NULL,
      original_filename TEXT,
      source_type TEXT DEFAULT 'official_pyq',
      exam_name TEXT,
      pyq_year TEXT,
      shift TEXT,
      description TEXT,
      is_published_to_students INTEGER NOT NULL DEFAULT 0,
      published_exam_id TEXT,
      duration_minutes INTEGER DEFAULT 60,
      positive_marks REAL DEFAULT 2,
      negative_marks REAL DEFAULT 0.5,
      language_mode TEXT DEFAULT 'bilingual',
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS question_file_items (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL,
      question_id TEXT NOT NULL,
      order_index INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(file_id, question_id)
    );
  `);

  // Ensure hierarchical PYQ folder & date/tier columns on existing SQLite databases
  const ensureTableCol = (table: string, col: string, defSql: string) => {
    const cols = dbAll<{ name: string }>(`PRAGMA table_info(${table})`);
    if (!cols.some((c) => String(c.name).toLowerCase() === col.toLowerCase())) {
      db.run(`ALTER TABLE ${table} ADD COLUMN ${col} ${defSql};`);
    }
  };
  ensureTableCol('question_folders', 'parent_id', 'TEXT');
  ensureTableCol('question_folders', 'folder_type', "TEXT DEFAULT 'category'");
  ensureTableCol('question_folders', 'default_duration', 'INTEGER DEFAULT 60');
  ensureTableCol('question_folders', 'default_pos_marks', 'REAL DEFAULT 2');
  ensureTableCol('question_folders', 'default_neg_marks', 'REAL DEFAULT 0.5');
  ensureTableCol('question_folders', 'default_total_q', 'INTEGER DEFAULT 100');
  ensureTableCol('question_files', 'exam_date', 'TEXT');
  ensureTableCol('question_files', 'tier', 'TEXT');
  ensureTableCol('question_files', 'total_marks', 'REAL');
  ensureTableCol('question_files', 'publish_status', "TEXT DEFAULT 'draft'");
  ensureTableCol('question_files', 'start_datetime', 'TEXT');
  ensureTableCol('question_files', 'end_datetime', 'TEXT');
  db.run(
    "UPDATE question_files SET publish_status = CASE WHEN is_published_to_students = 1 THEN 'live' ELSE 'draft' END WHERE publish_status IS NULL OR publish_status = ''"
  );
  ensureTableCol('exams', 'sub_exam', 'TEXT');
  ensureTableCol('exams', 'pyq_year', 'TEXT');
  ensureTableCol('exams', 'exam_date', 'TEXT');
  ensureTableCol('exams', 'shift', 'TEXT');
  ensureTableCol('exams', 'tier', 'TEXT');
  ensureTableCol('exams', 'calculator_enabled', 'INTEGER DEFAULT 1');
  ensureTableCol('exams', 'is_locked', 'INTEGER DEFAULT 0');

  seedInitialData();
  ensureVaultFoldersAndBackfill();
  initPhase1DatabaseSchema({
    db,
    dbAll,
    dbGet,
    dbRun,
    getSetting,
    setSetting,
    makeId,
    dataDir: DATA_DIR,
    dbPath: DB_PATH,
    adminEmails: ADMIN_EMAILS,
  });
  initPhase2DatabaseSchema({
    db,
    dbAll,
    dbGet,
    dbRun,
    getSetting,
    setSetting,
    makeId,
    dataDir: DATA_DIR,
    dbPath: DB_PATH,
    adminEmails: ADMIN_EMAILS,
  });
  initVisualPdfDatabaseSchema({
    db,
    dbAll,
    dbGet,
    dbRun,
    getSetting,
    setSetting,
    makeId,
    dataDir: DATA_DIR,
    dbPath: DB_PATH,
  });
  persistDbImmediate();
}

function seedInitialData() {
  const now = new Date().toISOString();

  // Default settings
  const defaults: Record<string, string> = {
    site_title: 'Begusarai Digital Center CBT Examination Portal',
    default_exam_duration: '60',
    default_marks: '2.0',
    default_negative_marks: '0.5',
    allow_student_registration: 'true',
    student_reg_otp_enabled: 'true',
    show_result_immediately: 'true',
    exam_access_mode: 'custom_or_open',
    require_gate_verification: 'false',
    student_calculator_enabled: 'true',
    smtp_host: 'smtp.gmail.com',
    smtp_port: '587',
    smtp_user: '',
  };
  for (const [k, v] of Object.entries(defaults)) {
    const exists = dbGet('SELECT key FROM settings WHERE key = ?', [k]);
    if (!exists) {
      dbRun('INSERT INTO settings (key, value) VALUES (?, ?)', [k, v]);
    }
  }
  if (!dbGet('SELECT key FROM settings WHERE key = ?', ['registration_otp_v2_enforced'])) {
    setSetting('student_reg_otp_enabled', 'true');
    setSetting('registration_otp_v2_enforced', '1');
  }

  seedEmailSendersPool();

  // Ensure ONLY the two permanent direct Super Admin accounts are seeded
  const adminSeeds = [
    { id: 'admin_rudra', name: 'Rudra Pratap (Super Admin)', email: 'rudrarock38@gmail.com', roll: 'ADMIN-001' },
    { id: 'admin_rudra2', name: 'Rudra Admin (Direct)', email: 'rudrap851@gmail.com', roll: 'ADMIN-RUDRA2' },
  ];
  for (const a of adminSeeds) {
    const existing = dbGet<any>('SELECT id, role FROM users WHERE LOWER(email) = LOWER(?)', [a.email]);
    if (!existing) {
      const rollTaken = dbGet('SELECT id FROM users WHERE roll_number = ?', [a.roll]);
      const safeRoll = rollTaken ? `ADMIN-${Date.now().toString().slice(-4)}-${Math.floor(Math.random() * 90 + 10)}` : a.roll;
      dbRun(
        `INSERT INTO users (id, name, email, mobile, roll_number, password_hash, role, status, admit_card_enabled, email_verified, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'admin', 'active', 1, 1, ?, ?)`,
        [a.id, a.name, a.email, '9876543210', safeRoll, hashPassword('admin123'), now, now]
      );
    } else if (existing.role !== 'admin') {
      dbRun("UPDATE users SET role = 'admin', status = 'active', email_verified = 1, updated_at = ? WHERE id = ?", [
        now,
        existing.id,
      ]);
    }
  }

  // Enforce strict rule: demote any legacy admin account whose email is neither a direct Super Admin nor actively approved
  const existingAdmins = dbAll<any>("SELECT id, email FROM users WHERE role = 'admin'");
  for (const adm of existingAdmins) {
    const clean = String(adm.email || '').trim().toLowerCase();
    if (ADMIN_EMAILS.has(clean)) continue;
    const approvedRow = dbGet<any>(
      'SELECT id FROM approved_admin_emails WHERE LOWER(email) = LOWER(?) AND is_active = 1',
      [clean]
    );
    if (!approvedRow) {
      dbRun("UPDATE users SET role = 'student', updated_at = ? WHERE id = ?", [now, adm.id]);
    }
  }

  // Sample demo student
  const demoStudent = dbGet('SELECT id FROM users WHERE LOWER(email) = LOWER(?)', ['student@pariksha.test']);
  if (!demoStudent) {
    dbRun(
      `INSERT INTO users (id, name, email, mobile, roll_number, password_hash, role, status, category, gender, target_exam, admit_card_enabled, email_verified, entry_token, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'student', 'active', 'General', 'Male', 'SSC CGL 2026', 1, 1, ?, ?, ?)`,
      ['stu_demo_01', 'Priyanka Sharma', 'student@pariksha.test', '9123456780', 'ROLL-2026-101', hashPassword('student123'), 'GATE-202101', now, now]
    );
  }

  // Seed default subjects if empty
  const subCount = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM subjects')?.c || 0;
  if (subCount === 0) {
    const subjectList = [
      { id: 'sub_math', name: 'Quantitative Aptitude', code: 'MATH', desc: 'Arithmetic, Algebra, Geometry, Trigonometry, Data Interpretation' },
      { id: 'sub_reas', name: 'Reasoning & Logic', code: 'REAS', desc: 'Verbal & Non-Verbal Reasoning, Coding-Decoding, Puzzles' },
      { id: 'sub_gs', name: 'General Studies', code: 'GS', desc: 'History, Polity, Geography, Economy, Current Affairs' },
      { id: 'sub_sci', name: 'General Science', code: 'SCI', desc: 'Physics, Chemistry, Biology (NCERT Standard)' },
      { id: 'sub_eng', name: 'English Comprehension', code: 'ENG', desc: 'Grammar, Vocabulary, Synonyms, Reading Comprehension' },
    ];
    for (const s of subjectList) {
      dbRun('INSERT INTO subjects (id, name, code, description, created_at) VALUES (?, ?, ?, ?, ?)', [
        s.id,
        s.name,
        s.code,
        s.desc,
        now,
      ]);
    }

    const topicSeeds = [
      { id: 'top_pct', sub: 'sub_math', name: 'Percentage & Profit Loss' },
      { id: 'top_tw', sub: 'sub_math', name: 'Time, Speed & Work' },
      { id: 'top_ser', sub: 'sub_reas', name: 'Number Series & Analogy' },
      { id: 'top_pol', sub: 'sub_gs', name: 'Indian Polity & Constitution' },
      { id: 'top_phy', sub: 'sub_sci', name: 'Electricity & Mechanics' },
      { id: 'top_bio', sub: 'sub_sci', name: 'Human Biology' },
      { id: 'top_gram', sub: 'sub_eng', name: 'Grammar & Vocabulary' },
    ];
    for (const t of topicSeeds) {
      dbRun('INSERT INTO topics (id, subject_id, name, description, created_at) VALUES (?, ?, ?, ?, ?)', [
        t.id,
        t.sub,
        t.name,
        `${t.name} topic`,
        now,
      ]);
    }
  }

  // Seed starter bilingual PYQ questions + 1 live mock exam if questions table is empty
  const qCount = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM questions')?.c || 0;
  if (qCount === 0) {
    const starterQuestions = [
      {
        id: 'q_seed_01',
        code: 'BDC-Q0001',
        sub: 'sub_math',
        top: 'top_pct',
        qEn: 'If the price of petrol increases by 25%, by what percentage should a driver reduce his consumption so that the total expenditure remains the same?',
        qHi: 'यदि पेट्रोल की कीमत में 25% की वृद्धि होती है, तो एक चालक को अपनी खपत में कितने प्रतिशत की कमी करनी चाहिए ताकि कुल खर्च समान रहे?',
        aEn: '15%', aHi: '15%',
        bEn: '20%', bHi: '20%',
        cEn: '25%', cHi: '25%',
        dEn: '33.33%', dHi: '33.33%',
        ans: 'B',
        diff: 'easy',
        exp: 'Reduction % = [25 / (100 + 25)] × 100 = 25 / 125 × 100 = 20%.',
        examCat: 'SSC CGL',
        year: '2023',
      },
      {
        id: 'q_seed_02',
        code: 'BDC-Q0002',
        sub: 'sub_math',
        top: 'top_tw',
        qEn: 'A can complete a piece of work in 12 days and B can complete it in 18 days. Working together, in how many days will they complete the work?',
        qHi: 'A किसी कार्य को 12 दिनों में पूरा कर सकता है और B इसे 18 दिनों में पूरा कर सकता है। एक साथ कार्य करते हुए वे उस कार्य को कितने दिनों में पूरा करेंगे?',
        aEn: '7.2 days', aHi: '7.2 दिन',
        bEn: '6.5 days', bHi: '6.5 दिन',
        cEn: '8 days', cHi: '8 दिन',
        dEn: '9 days', dHi: '9 दिन',
        ans: 'A',
        diff: 'easy',
        exp: '1/12 + 1/18 = 5/36. Total days = 36/5 = 7.2 days.',
        examCat: 'Railway RRB NTPC',
        year: '2022',
      },
      {
        id: 'q_seed_03',
        code: 'BDC-Q0003',
        sub: 'sub_reas',
        top: 'top_ser',
        qEn: 'Find the odd one out from the following number series: 16, 25, 36, 49, 63',
        qHi: 'निम्नलिखित संख्या श्रृंखला में से बेजोड़ (विषम) संख्या ज्ञात कीजिए: 16, 25, 36, 49, 63',
        aEn: '16', aHi: '16',
        bEn: '25', bHi: '25',
        cEn: '49', cHi: '49',
        dEn: '63', dHi: '63',
        ans: 'D',
        diff: 'easy',
        exp: '16 (4²), 25 (5²), 36 (6²), 49 (7²) are perfect squares, whereas 63 is not a perfect square.',
        examCat: 'SSC CGL',
        year: '2023',
      },
      {
        id: 'q_seed_04',
        code: 'BDC-Q0004',
        sub: 'sub_reas',
        top: 'top_ser',
        qEn: 'If DELHI is coded as 73541 and CALCUTTA as 82589662, how can CALICUT be coded?',
        qHi: 'यदि DELHI को 73541 और CALCUTTA को 82589662 के रूप में कूटबद्ध किया जाता है, तो CALICUT को कैसे कूटबद्ध किया जाएगा?',
        aEn: '5279431', aHi: '5279431',
        bEn: '5978213', bHi: '5978213',
        cEn: '8251896', cHi: '8251896',
        dEn: '8543691', dHi: '8543691',
        ans: 'C',
        diff: 'medium',
        exp: 'Direct letter-to-digit substitution: C=8, A=2, L=5, I=1, C=8, U=9, T=6 -> 8251896.',
        examCat: 'Railway RRB NTPC',
        year: '2022',
      },
      {
        id: 'q_seed_05',
        code: 'BDC-Q0005',
        sub: 'sub_gs',
        top: 'top_pol',
        qEn: 'Which Article of the Indian Constitution deals with the Right to Constitutional Remedies (Heart and Soul of the Constitution)?',
        qHi: 'भारतीय संविधान का कौन-सा अनुच्छेद संवैधानिक उपचारों के अधिकार (संविधान की आत्मा) से संबंधित है?',
        aEn: 'Article 14', aHi: 'अनुच्छेद 14',
        bEn: 'Article 19', bHi: 'अनुच्छेद 19',
        cEn: 'Article 21', cHi: 'अनुच्छेद 21',
        dEn: 'Article 32', dHi: 'अनुच्छेद 32',
        ans: 'D',
        diff: 'easy',
        exp: 'Dr. B.R. Ambedkar described Article 32 as the heart and soul of the Indian Constitution.',
        examCat: 'SSC CGL',
        year: '2023',
      },
      {
        id: 'q_seed_06',
        code: 'BDC-Q0006',
        sub: 'sub_gs',
        top: 'top_pol',
        qEn: 'Who was the permanent President of the Constituent Assembly of India?',
        qHi: 'भारत की संविधान सभा के स्थायी अध्यक्ष कौन थे?',
        aEn: 'Dr. Sachchidananda Sinha', aHi: 'डॉ. सच्चिदानंद सिन्हा',
        bEn: 'Dr. Rajendra Prasad', bHi: 'डॉ. राजेंद्र प्रसाद',
        cEn: 'Pandit Jawaharlal Nehru', cHi: 'पंडित जवाहरलाल नेहरू',
        dEn: 'Sardar Vallabhbhai Patel', dHi: 'सरदार वल्लभभाई पटेल',
        ans: 'B',
        diff: 'easy',
        exp: 'Dr. Rajendra Prasad was elected permanent President on 11 December 1946.',
        examCat: 'BSSC CGL',
        year: '2023',
      },
      {
        id: 'q_seed_07',
        code: 'BDC-Q0007',
        sub: 'sub_sci',
        top: 'top_phy',
        qEn: 'What is the SI unit of Electric Current?',
        qHi: 'विद्युत धारा का SI मात्रक क्या है?',
        aEn: 'Volt', aHi: 'वोल्ट',
        bEn: 'Ampere', bHi: 'एम्पियर',
        cEn: 'Ohm', cHi: 'ओम',
        dEn: 'Watt', dHi: 'वाट',
        ans: 'B',
        diff: 'easy',
        exp: 'Electric current is measured in Amperes (A).',
        examCat: 'Railway Group D',
        year: '2022',
      },
      {
        id: 'q_seed_08',
        code: 'BDC-Q0008',
        sub: 'sub_sci',
        top: 'top_bio',
        qEn: 'Which gland in the human body secretes the hormone Insulin?',
        qHi: 'मानव शरीर की कौन-सी ग्रंथि इंसुलिन हार्मोन का स्राव करती है?',
        aEn: 'Liver', aHi: 'यकृत',
        bEn: 'Pancreas', bHi: 'अग्न्याशय',
        cEn: 'Thyroid', cHi: 'थायरॉइड',
        dEn: 'Pituitary', dHi: 'पीयूष ग्रंथि',
        ans: 'B',
        diff: 'easy',
        exp: 'Beta cells in the Islets of Langerhans of the Pancreas produce Insulin to regulate blood glucose.',
        examCat: 'Railway Group D',
        year: '2022',
      },
      {
        id: 'q_seed_09',
        code: 'BDC-Q0009',
        sub: 'sub_eng',
        top: 'top_gram',
        qEn: 'Choose the most appropriate synonym of the word: "ABUNDANT"',
        qHi: '"ABUNDANT" शब्द का सबसे उपयुक्त समानार्थी (पर्यायवाची) चुनें:',
        aEn: 'Scarce', aHi: 'Scarce (कम)',
        bEn: 'Plentiful', bHi: 'Plentiful (प्रचुर)',
        cEn: 'Meager', cHi: 'Meager (अल्प)',
        dEn: 'Fragile', dHi: 'Fragile (नाजुक)',
        ans: 'B',
        diff: 'easy',
        exp: 'Abundant means existing or available in large quantities; plentiful.',
        examCat: 'SSC CGL',
        year: '2023',
      },
      {
        id: 'q_seed_10',
        code: 'BDC-Q0010',
        sub: 'sub_eng',
        top: 'top_gram',
        qEn: 'Select the correctly spelt word:',
        qHi: 'सही वर्तनी वाला अंग्रेजी शब्द चुनें:',
        aEn: 'Accomodate', aHi: 'Accomodate',
        bEn: 'Acommodate', bHi: 'Acommodate',
        cEn: 'Accommodate', cHi: 'Accommodate',
        dEn: 'Acomodate', dHi: 'Acomodate',
        ans: 'C',
        diff: 'medium',
        exp: '"Accommodate" contains double "c" and double "m".',
        examCat: 'SSC CGL',
        year: '2023',
      },
    ];

    for (const q of starterQuestions) {
      dbRun(
        `INSERT INTO questions (
          id, question_id_code, subject_id, topic_id, question_en, question_hi,
          option_a_en, option_a_hi, option_b_en, option_b_hi,
          option_c_en, option_c_hi, option_d_en, option_d_hi,
          correct_answer, difficulty, marks, negative_marks,
          explanation, explanation_en, explanation_hi,
          source_type, verification_status, source_exam, source_year,
          language_mode, exam_category, pyq_year, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 2, 0.5, ?, ?, ?, 'official_pyq', 'admin_verified', ?, ?, 'bilingual', ?, ?, ?)`,
        [
          q.id, q.code, q.sub, q.top, q.qEn, q.qHi,
          q.aEn, q.aHi, q.bEn, q.bHi,
          q.cEn, q.cHi, q.dEn, q.dHi,
          q.ans, q.diff,
          q.exp, q.exp, q.exp,
          q.examCat, q.year, q.examCat, q.year, now,
        ]
      );
    }

    // Create starter Live CBT Mock Exam
    const starterExamId = 'exam_ssc_cgl_demo_2026';
    dbRun(
      `INSERT INTO exams (
        id, name, exam_code, exam_category, exam_type, description, subject_id,
        total_questions, total_marks, passing_marks, duration_minutes,
        positive_marks, negative_marks, language_mode, difficulty_level, exam_mode,
        start_datetime, end_datetime, status, instructions, is_active,
        results_published, admit_card_enabled, allow_reattempt, max_attempts, require_gate_verification, created_at
      ) VALUES (?, ?, 'SSC-CGL-2026', 'SSC CGL', 'Mock Test', ?, NULL, 10, 20, 8, 30, 2, 0.5, 'bilingual', 'Mixed', 'Full Test', ?, ?, 'live', ?, 1, 1, 1, 1, 0, 0, ?)`,
      [
        starterExamId,
        'SSC CGL & Railway Bilingual CBT Mock Test 2026',
        'Full-length bilingual demo CBT assessment covering Quantitative Aptitude, Reasoning, General Studies, Science, and English.',
        new Date(Date.now() - 3600000).toISOString(),
        new Date(Date.now() + 90 * 86400000).toISOString(),
        '1. All questions are compulsory.\n2. +2 Marks for each correct answer, -0.5 Marks for wrong answer.\n3. Switch between English and Hindi anytime during the test.',
        now,
      ]
    );

    starterQuestions.forEach((q, idx) => {
      dbRun('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
        makeId('eq'),
        starterExamId,
        q.id,
        idx,
      ]);
    });
  }
}

// ---------------------------------------------------------------------------
// Question Vault (Folders & Files) Helpers
// ---------------------------------------------------------------------------
function slugifyVaultName(val: string): string {
  return String(val || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'general';
}

function detectSubExamMatch(hintText?: string | null): { categoryId: string; subFolderId?: string } | null {
  const s = String(hintText || '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ');
  if (!s.trim()) return null;

  // Specific Sub-Exam detection (Testbook-style granular folder routing)
  const subRules: Array<[RegExp, string, string]> = [
    [/\b(ssc\s*cgl|cgl\s*tier)\b/, 'fld_ssc', 'fld_ssc_cgl'],
    [/\b(ssc\s*chsl|chsl)\b/, 'fld_ssc', 'fld_ssc_chsl'],
    [/\b(ssc\s*mts|havaldar|mts)\b/, 'fld_ssc', 'fld_ssc_mts'],
    [/\b(ssc\s*cpo|cpo)\b/, 'fld_ssc', 'fld_ssc_cpo'],
    [/\b(ssc\s*gd|gd\s*constable)\b/, 'fld_ssc', 'fld_ssc_gd'],
    [/\b(selection\s*post|phase\s*x)\b/, 'fld_ssc', 'fld_ssc_selpost'],
    [/\b(steno|stenographer)\b/, 'fld_ssc', 'fld_ssc_steno'],
    [/\b(delhi\s*police)\b/, 'fld_ssc', 'fld_ssc_dp'],
    [/\b(ssc\s*je)\b/, 'fld_ssc', 'fld_ssc_je'],
    [/\b(rrb\s*ntpc|ntpc)\b/, 'fld_railway', 'fld_rrb_ntpc'],
    [/\b(group\s*d|level\s*1)\b/, 'fld_railway', 'fld_rrb_group_d'],
    [/\b(rrb\s*alp|alp)\b/, 'fld_railway', 'fld_rrb_alp'],
    [/\b(rrb\s*technician|technician)\b/, 'fld_railway', 'fld_rrb_tech'],
    [/\b(rpf\s*si)\b/, 'fld_railway', 'fld_rrb_rpf_si'],
    [/\b(rpf)\b/, 'fld_railway', 'fld_rrb_rpf_const'],
    [/\b(rrb\s*je)\b/, 'fld_railway', 'fld_rrb_je'],
    [/\b(ibps\s*rrb\s*po)\b/, 'fld_banking', 'fld_bank_rrb_po'],
    [/\b(ibps\s*rrb\s*clerk)\b/, 'fld_banking', 'fld_bank_rrb_clerk'],
    [/\b(ibps\s*po)\b/, 'fld_banking', 'fld_bank_ibps_po'],
    [/\b(ibps\s*clerk)\b/, 'fld_banking', 'fld_bank_ibps_clerk'],
    [/\b(sbi\s*po)\b/, 'fld_banking', 'fld_bank_sbi_po'],
    [/\b(sbi\s*clerk|sbi\s*ja)\b/, 'fld_banking', 'fld_bank_sbi_clerk'],
    [/\b(rbi\s*grade\s*b)\b/, 'fld_banking', 'fld_bank_rbi_b'],
    [/\b(rbi\s*assistant)\b/, 'fld_banking', 'fld_bank_rbi_asst'],
    [/\b(lic\s*aao|lic\s*ado|lic)\b/, 'fld_banking', 'fld_bank_lic'],
    [/\b(upsc\s*cse|ias\s*prelims)\b/, 'fld_upsc', 'fld_upsc_cse'],
    [/\b(cds)\b/, 'fld_upsc', 'fld_upsc_cds'],
    [/\b(nda)\b/, 'fld_upsc', 'fld_upsc_nda'],
    [/\b(capf)\b/, 'fld_upsc', 'fld_upsc_capf'],
    [/\b(epfo|apfc)\b/, 'fld_upsc', 'fld_upsc_epfo'],
    [/\b(bpsc\s*tre|tre\s*[123])\b/, 'fld_teaching', 'fld_teach_bpsctre'],
    [/\b(bihar\s*stet|stet)\b/, 'fld_teaching', 'fld_teach_bstet'],
    [/\b(ctet)\b/, 'fld_teaching', 'fld_teach_ctet'],
    [/\b(uptet)\b/, 'fld_teaching', 'fld_teach_uptet'],
    [/\b(kvs)\b/, 'fld_teaching', 'fld_teach_kvs'],
    [/\b(dsssb)\b/, 'fld_teaching', 'fld_teach_dsssb'],
    [/\b(bpsc)\b/, 'fld_state', 'fld_state_bpsc'],
    [/\b(bssc)\b/, 'fld_state', 'fld_state_bssc'],
    [/\b(uppsc|uppcs)\b/, 'fld_state', 'fld_state_uppsc'],
    [/\b(upsssc\s*pet|upsssc)\b/, 'fld_state', 'fld_state_upsssc_pet'],
    [/\b(mppsc)\b/, 'fld_state', 'fld_state_mppsc'],
    [/\b(rpsc|ras)\b/, 'fld_state', 'fld_state_ras'],
    [/\b(bihar\s*police\s*si|bihar\s*daroga|daroga)\b/, 'fld_defence', 'fld_def_bihar_si'],
    [/\b(bihar\s*police)\b/, 'fld_defence', 'fld_def_bihar_const'],
    [/\b(up\s*police\s*si|upsi)\b/, 'fld_defence', 'fld_def_up_si'],
    [/\b(up\s*police)\b/, 'fld_defence', 'fld_def_up_const'],
    [/\b(agniveer|army|navy|airforce|air\s*force)\b/, 'fld_defence', 'fld_def_agniveer'],
    [/\b(bsf|crpf|cisf|itbp|ssb)\b/, 'fld_defence', 'fld_def_paramilitary'],
    [/\b(gate)\b/, 'fld_engineering', 'fld_eng_gate'],
    [/\b(isro|barc|drdo)\b/, 'fld_engineering', 'fld_eng_isro'],
    [/\b(cuet\s*pg)\b/, 'fld_entrance', 'fld_ent_cuet_pg'],
    [/\b(cuet)\b/, 'fld_entrance', 'fld_ent_cuet_ug'],
    [/\b(ugc\s*net|net\s*jrf)\b/, 'fld_entrance', 'fld_ent_ugc_net'],
    [/\b(clat)\b/, 'fld_entrance', 'fld_ent_clat'],
  ];
  for (const [re, catId, subId] of subRules) {
    if (re.test(s)) return { categoryId: catId, subFolderId: subId };
  }
  return null;
}

function detectCategoryFolderName(hintText?: string | null): string {
  const s = String(hintText || '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ');
  if (!s.trim()) return 'General Uploads';
  if (/\b(ssc|cgl|chsl|mts|cpo|gd|steno|stenographer|selection\s*post|delhi\s*police)\b/.test(s)) return 'SSC';
  if (/\b(rrb|ntpc|railway|railways|group\s*d|alp|technician|rpf)\b/.test(s)) return 'Railway (RRB)';
  if (/\b(ibps|sbi|rbi|nabard|lic|bank|banking|po|clerk)\b/.test(s)) return 'Banking';
  if (/\b(upsc|ias|ips|cds|nda|capf|epfo|cse)\b/.test(s)) return 'UPSC';
  if (/\b(ctet|stet|uptet|btet|tet|kvs|nvs|dsssb|teaching|tre)\b/.test(s)) return 'Teaching Exams';
  if (/\b(agniveer|army|navy|airforce|air\s*force|defence|defense|police|daroga|constable|bsf|crpf|cisf)\b/.test(s)) return 'Police & Defence';
  if (/\b(bpsc|bssc|uppsc|upsssc|mppsc|rpsc|ras)\b/.test(s)) return 'State Exams';
  if (/\b(gate|isro|barc|drdo|ae\s*je)\b/.test(s)) return 'Engineering & Technical';
  if (/\b(cuet|clat|ugc\s*net|cat|xat)\b/.test(s)) return 'Entrance & Other Exams';
  return 'General Uploads';
}

function findOrCreateQuestionFolder(opts: {
  folderId?: string | null;
  folderName?: string | null;
  hintText?: string | null;
  parentId?: string | null;
}): any {
  const now = new Date().toISOString();
  if (opts.folderId) {
    const byId = dbGet<any>('SELECT * FROM question_folders WHERE id = ?', [String(opts.folderId)]);
    if (byId) return byId;
  }

  const rawName = String(opts.folderName || '').trim();
  if (rawName) {
    const existingByName = dbGet<any>('SELECT * FROM question_folders WHERE LOWER(name) = LOWER(?)', [rawName]);
    if (existingByName) return existingByName;
  }

  // Try granular sub-exam folder detection when no explicit folderName was supplied
  if (!rawName && opts.hintText) {
    const subMatch = detectSubExamMatch(opts.hintText);
    if (subMatch?.subFolderId) {
      const subRow = dbGet<any>('SELECT * FROM question_folders WHERE id = ?', [subMatch.subFolderId]);
      if (subRow) return subRow;
    }
  }

  const targetName = rawName || detectCategoryFolderName(opts.hintText);
  const existing = dbGet<any>('SELECT * FROM question_folders WHERE LOWER(name) = LOWER(?)', [targetName]);
  if (existing) return existing;

  const baseSlug = slugifyVaultName(targetName);
  const slugConflict = dbGet<any>('SELECT id FROM question_folders WHERE slug = ?', [baseSlug]);
  const finalSlug = slugConflict ? `${baseSlug}-${Date.now().toString().slice(-4)}` : baseSlug;
  const folderId = `fld_${baseSlug.replace(/-/g, '_')}_${Date.now().toString().slice(-4)}`;
  const folderType = opts.parentId ? 'exam' : 'category';

  dbRun(
    `INSERT INTO question_folders (id, name, slug, parent_id, folder_type, description, color, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'indigo', 10, ?, ?)`,
    [folderId, targetName, finalSlug, opts.parentId || null, folderType, `${targetName} question files & previous year papers`, now, now]
  );
  return dbGet<any>('SELECT * FROM question_folders WHERE id = ?', [folderId]);
}

function cleanUploadedFilename(rawName?: string | null): string {
  if (!rawName) return '';
  return String(rawName)
    .replace(/\.(csv|xlsx|xls|json|pdf|txt)$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getVaultFileQuestionIds(fileId: string): string[] {
  return dbAll<{ question_id: string }>(
    'SELECT question_id FROM question_file_items WHERE file_id = ? ORDER BY order_index ASC, created_at ASC',
    [fileId]
  ).map((r) => r.question_id);
}

function getEnrichedVaultFile(fileId: string): any | null {
  const row = dbGet<any>(
    `SELECT qf.*, f.name as folder_name, f.parent_id as parent_folder_id, pf.name as parent_folder_name,
      e.status as published_exam_status,
      (SELECT COUNT(*) FROM question_file_items qfi WHERE qfi.file_id = qf.id) as question_count
     FROM question_files qf
     LEFT JOIN question_folders f ON qf.folder_id = f.id
     LEFT JOIN question_folders pf ON f.parent_id = pf.id
     LEFT JOIN exams e ON qf.published_exam_id = e.id
     WHERE qf.id = ?`,
    [fileId]
  );
  if (!row) return null;
  return {
    ...row,
    question_ids: getVaultFileQuestionIds(fileId),
  };
}

function normalizeVaultPublishStatus(rawStatus: any, isPublishedFlag?: any): 'draft' | 'scheduled' | 'live' {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'live' || s === 'scheduled' || s === 'draft') return s;
  return isPublishedFlag ? 'live' : 'draft';
}

function promoteDueScheduledExams(): void {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const scheduledExams = dbAll<{ id: string; start_datetime: string | null }>(
    "SELECT id, start_datetime FROM exams WHERE status = 'scheduled' AND start_datetime IS NOT NULL AND start_datetime != ''"
  );
  let changed = false;
  for (const ex of scheduledExams) {
    const ts = Date.parse(String(ex.start_datetime || ''));
    if (!Number.isNaN(ts) && ts <= nowMs) {
      dbRun("UPDATE exams SET status = 'live' WHERE id = ?", [ex.id]);
      dbRun(
        "UPDATE question_files SET publish_status = 'live', is_published_to_students = 1, updated_at = ? WHERE published_exam_id = ?",
        [nowIso, ex.id]
      );
      changed = true;
    }
  }
  if (changed) {
    persistDbImmediate();
  }
}

function syncPublishedExamForVaultFile(fileId: string): any | null {
  const file = dbGet<any>('SELECT * FROM question_files WHERE id = ?', [fileId]);
  if (!file) return null;

  const folder = dbGet<any>('SELECT * FROM question_folders WHERE id = ?', [file.folder_id]);
  const parentFolder = folder?.parent_id
    ? dbGet<any>('SELECT * FROM question_folders WHERE id = ?', [folder.parent_id])
    : null;
  const items = dbAll<{ question_id: string; marks: number }>(
    `SELECT qfi.question_id, q.marks
     FROM question_file_items qfi
     JOIN questions q ON qfi.question_id = q.id
     WHERE qfi.file_id = ?
     ORDER BY qfi.order_index ASC, qfi.created_at ASC`,
    [fileId]
  );

  const totalQ = items.length;
  const summedMarks = items.reduce((sum, it) => sum + (Number(it.marks) || Number(file.positive_marks) || 1), 0);
  const explicitTotalMarks =
    file.total_marks !== null && file.total_marks !== undefined && Number(file.total_marks) > 0
      ? Number(file.total_marks)
      : null;
  const resolvedTotalMarks = explicitTotalMarks ?? (summedMarks || totalQ * (Number(file.positive_marks) || 1));

  const targetStatus = normalizeVaultPublishStatus(file.publish_status, file.is_published_to_students);
  const now = new Date().toISOString();
  const defaultEnd = new Date(Date.now() + 365 * 86400000).toISOString();
  const categoryName = parentFolder?.name || folder?.name || file.exam_name || 'PYQ';
  const subExamName = parentFolder ? folder?.name : (file.exam_name || folder?.name || 'PYQ');
  const resolvedDescription =
    file.description ||
    `${subExamName} Practice Test (${[file.exam_date, file.shift, file.pyq_year].filter(Boolean).join(' · ') || 'PYQ'})`;

  let exam = file.published_exam_id ? dbGet<any>('SELECT * FROM exams WHERE id = ?', [file.published_exam_id]) : null;

  if (!exam) {
    if ((targetStatus === 'live' || targetStatus === 'scheduled') && totalQ > 0) {
      const newExamId = makeId('exam');
      dbRun(
        `INSERT INTO exams (
          id, name, exam_code, exam_category, exam_type, sub_exam, pyq_year, exam_date, shift, tier,
          description, total_questions, total_marks, passing_marks, duration_minutes,
          positive_marks, negative_marks, language_mode, difficulty_level, exam_mode,
          start_datetime, end_datetime, status, instructions, is_active,
          results_published, admit_card_enabled, allow_reattempt, max_attempts,
          require_gate_verification, created_at
        ) VALUES (?, ?, ?, ?, 'PYQ Test', ?, ?, ?, ?, ?, ?, ?, ?, 33, ?, ?, ?, ?, 'Mixed', 'PYQ Practice', ?, ?, ?, ?, 1, 1, 1, 1, 0, 0, ?)`,
        [
          newExamId,
          file.name,
          `PYQ-${Date.now().toString().slice(-4)}`,
          categoryName,
          subExamName,
          file.pyq_year || null,
          file.exam_date || null,
          file.shift || null,
          file.tier || null,
          resolvedDescription,
          totalQ,
          resolvedTotalMarks,
          Number(file.duration_minutes) || 60,
          Number(file.positive_marks) || 2,
          Number(file.negative_marks ?? 0.5),
          file.language_mode || 'bilingual',
          file.start_datetime || now,
          file.end_datetime || defaultEnd,
          targetStatus,
          '1. Attempt all questions within the given time.\n2. You can switch between English and Hindi anytime.',
          now,
        ]
      );
      items.forEach((it, idx) => {
        dbRun('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
          makeId('eq'),
          newExamId,
          it.question_id,
          idx,
        ]);
      });
      dbRun(
        'UPDATE question_files SET published_exam_id = ?, is_published_to_students = ?, publish_status = ?, updated_at = ? WHERE id = ?',
        [newExamId, targetStatus === 'live' ? 1 : 0, targetStatus, now, fileId]
      );
      const createdExam = dbGet<any>('SELECT * FROM exams WHERE id = ?', [newExamId]);
      return createdExam ? { ...createdExam, question_ids: items.map((it) => it.question_id) } : null;
    }
    return null;
  }

  dbRun(
    `UPDATE exams SET
      name = ?, exam_category = ?, exam_type = 'PYQ Test', sub_exam = ?,
      pyq_year = ?, exam_date = ?, shift = ?, tier = ?,
      description = ?, total_questions = ?, total_marks = ?, duration_minutes = ?,
      positive_marks = ?, negative_marks = ?, language_mode = ?,
      start_datetime = ?, end_datetime = ?, status = ?
     WHERE id = ?`,
    [
      file.name,
      categoryName,
      subExamName,
      file.pyq_year || null,
      file.exam_date || null,
      file.shift || null,
      file.tier || null,
      resolvedDescription,
      totalQ,
      resolvedTotalMarks,
      Number(file.duration_minutes) || 60,
      Number(file.positive_marks) || 2,
      Number(file.negative_marks ?? 0.5),
      file.language_mode || 'bilingual',
      file.start_datetime || exam.start_datetime || now,
      file.end_datetime || exam.end_datetime || defaultEnd,
      targetStatus,
      exam.id,
    ]
  );

  dbRun('UPDATE question_files SET is_published_to_students = ?, publish_status = ? WHERE id = ?', [
    targetStatus === 'live' ? 1 : 0,
    targetStatus,
    fileId,
  ]);

  dbRun('DELETE FROM exam_questions WHERE exam_id = ?', [exam.id]);
  items.forEach((it, idx) => {
    dbRun('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
      makeId('eq'),
      exam.id,
      it.question_id,
      idx,
    ]);
  });

  const updatedExam = dbGet<any>('SELECT * FROM exams WHERE id = ?', [exam.id]);
  return updatedExam ? { ...updatedExam, question_ids: items.map((it) => it.question_id) } : null;
}

function autoOrganizeIntoVault(opts: {
  questionIds: string[];
  folderId?: string | null;
  folderName?: string | null;
  fileId?: string | null;
  fileName?: string | null;
  originalFilename?: string | null;
  sourceType?: string | null;
  sourceExam?: string | null;
  sourceYear?: string | null;
  examDate?: string | null;
  shift?: string | null;
  tier?: string | null;
  languageMode?: string | null;
  linkedExamId?: string | null;
  totalMarks?: number | null;
  publishStatus?: string | null;
  startDatetime?: string | null;
  endDatetime?: string | null;
}): { folder: any; file: any; question_ids?: string[] } | null {
  const uniqueIds = Array.from(new Set((opts.questionIds || []).filter(Boolean)));
  if (uniqueIds.length === 0) return null;

  const now = new Date().toISOString();
  const hint = [
    opts.folderName,
    opts.sourceExam,
    opts.fileName,
    opts.originalFilename,
  ]
    .filter(Boolean)
    .join(' ');

  const folder = findOrCreateQuestionFolder({
    folderId: opts.folderId,
    folderName: opts.folderName,
    hintText: hint,
  });

  const explicitPublishStatus =
    opts.publishStatus && ['draft', 'scheduled', 'live'].includes(String(opts.publishStatus).toLowerCase())
      ? (String(opts.publishStatus).toLowerCase() as 'draft' | 'scheduled' | 'live')
      : null;
  const explicitTotalMarks =
    opts.totalMarks !== undefined && opts.totalMarks !== null && Number(opts.totalMarks) > 0
      ? Number(opts.totalMarks)
      : null;

  let file: any = opts.fileId
    ? dbGet<any>('SELECT * FROM question_files WHERE id = ?', [String(opts.fileId)])
    : null;

  if (!file) {
    const cleanedOriginal = cleanUploadedFilename(opts.originalFilename);
    const constructedFromMeta = [opts.sourceExam, opts.sourceYear, opts.examDate, opts.shift ? `(${opts.shift})` : '']
      .filter(Boolean)
      .join(' ')
      .trim();
    const resolvedFileName =
      String(opts.fileName || '').trim() ||
      constructedFromMeta ||
      cleanedOriginal ||
      `Question Set ${now.slice(0, 10)}`;

    const linkedExam = opts.linkedExamId
      ? dbGet<any>(
          'SELECT id, status, duration_minutes, positive_marks, negative_marks, total_marks, start_datetime, end_datetime FROM exams WHERE id = ?',
          [opts.linkedExamId]
        )
      : null;

    const resolvedStatus: 'draft' | 'scheduled' | 'live' =
      explicitPublishStatus ||
      (linkedExam ? normalizeVaultPublishStatus(linkedExam.status, linkedExam.status === 'live') : 'draft');
    const resolvedTotalMarks =
      explicitTotalMarks ??
      (linkedExam && Number(linkedExam.total_marks) > 0 ? Number(linkedExam.total_marks) : null);
    const resolvedStart = opts.startDatetime || linkedExam?.start_datetime || null;
    const resolvedEnd = opts.endDatetime || linkedExam?.end_datetime || null;

    const fileId = makeId('qfile');
    dbRun(
      `INSERT INTO question_files (
        id, folder_id, name, original_filename, source_type, exam_name, pyq_year, exam_date, shift, tier,
        description, is_published_to_students, published_exam_id,
        duration_minutes, positive_marks, negative_marks, total_marks, publish_status, start_datetime, end_datetime,
        language_mode, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        fileId,
        folder.id,
        resolvedFileName.slice(0, 200),
        opts.originalFilename || null,
        opts.sourceType || 'official_pyq',
        opts.sourceExam || folder.name,
        opts.sourceYear || null,
        opts.examDate || null,
        opts.shift || null,
        opts.tier || null,
        `${resolvedFileName} (${uniqueIds.length} questions)`,
        resolvedStatus === 'live' ? 1 : 0,
        linkedExam?.id || null,
        Number(linkedExam?.duration_minutes || folder.default_duration || Math.max(15, Math.min(180, uniqueIds.length))),
        Number(linkedExam?.positive_marks || folder.default_pos_marks || 2),
        Number(linkedExam?.negative_marks ?? folder.default_neg_marks ?? 0.5),
        resolvedTotalMarks,
        resolvedStatus,
        resolvedStart,
        resolvedEnd,
        opts.languageMode || 'bilingual',
        now,
        now,
      ]
    );
    file = dbGet<any>('SELECT * FROM question_files WHERE id = ?', [fileId]);
  } else {
    const nextPublishStatus =
      explicitPublishStatus || normalizeVaultPublishStatus(file.publish_status, file.is_published_to_students);
    const nextTotalMarks = explicitTotalMarks !== null ? explicitTotalMarks : file.total_marks ?? null;
    const nextStart = opts.startDatetime !== undefined ? opts.startDatetime : file.start_datetime ?? null;
    const nextEnd = opts.endDatetime !== undefined ? opts.endDatetime : file.end_datetime ?? null;
    const nextPublishedFlag = nextPublishStatus === 'live' ? 1 : 0;

    dbRun(
      `UPDATE question_files SET
        total_marks = ?, publish_status = ?, is_published_to_students = ?,
        start_datetime = ?, end_datetime = ?,
        published_exam_id = COALESCE(published_exam_id, ?),
        updated_at = ?
       WHERE id = ?`,
      [
        nextTotalMarks,
        nextPublishStatus,
        nextPublishedFlag,
        nextStart,
        nextEnd,
        opts.linkedExamId || null,
        now,
        file.id,
      ]
    );
    file = dbGet<any>('SELECT * FROM question_files WHERE id = ?', [file.id]);
  }

  const maxOrdRow = dbGet<{ m: number }>(
    'SELECT COALESCE(MAX(order_index), -1) as m FROM question_file_items WHERE file_id = ?',
    [file.id]
  );
  let nextOrd = (maxOrdRow?.m ?? -1) + 1;

  for (const qId of uniqueIds) {
    const exists = dbGet<{ id: string }>(
      'SELECT id FROM question_file_items WHERE file_id = ? AND question_id = ?',
      [file.id, qId]
    );
    if (!exists) {
      dbRun(
        'INSERT INTO question_file_items (id, file_id, question_id, order_index, created_at) VALUES (?, ?, ?, ?, ?)',
        [makeId('qfi'), file.id, qId, nextOrd++, now]
      );
    }
  }

  dbRun('UPDATE question_files SET updated_at = ? WHERE id = ?', [now, file.id]);
  const finalStatus = normalizeVaultPublishStatus(file.publish_status, file.is_published_to_students);
  if (file.published_exam_id || finalStatus !== 'draft') {
    syncPublishedExamForVaultFile(file.id);
    file = dbGet<any>('SELECT * FROM question_files WHERE id = ?', [file.id]);
  }

  const enriched = getEnrichedVaultFile(file.id) || { ...file, folder_name: folder.name };
  const allFileQIds = getVaultFileQuestionIds(file.id);
  return {
    folder,
    file: enriched,
    question_ids: allFileQIds,
  };
}

function ensureVaultFoldersAndBackfill() {
  const now = new Date().toISOString();

  // 1. Seed all primary Exam Categories (INSERT OR IGNORE keeps user customizations intact)
  const categorySeeds = [
    { id: 'fld_ssc', name: 'SSC', slug: 'ssc', description: 'SSC CGL, CHSL, MTS, CPO, GD, Selection Post, Steno, JE & Delhi Police', color: 'indigo', sort: 1 },
    { id: 'fld_railway', name: 'Railway (RRB)', slug: 'railway-rrb', description: 'RRB NTPC, Group D, ALP, Technician, RPF & RRB JE previous year papers', color: 'blue', sort: 2 },
    { id: 'fld_banking', name: 'Banking', slug: 'banking', description: 'IBPS PO/Clerk, SBI PO/Clerk, RRB Banking, RBI & LIC Insurance papers', color: 'emerald', sort: 3 },
    { id: 'fld_upsc', name: 'UPSC', slug: 'upsc', description: 'UPSC CSE (IAS Prelims), CDS, NDA, CAPF & EPFO papers', color: 'amber', sort: 4 },
    { id: 'fld_state', name: 'State Exams', slug: 'state-exams', description: 'BPSC, BSSC, UPPSC, UPSSSC PET, MPPSC & RPSC RAS papers', color: 'cyan', sort: 5 },
    { id: 'fld_defence', name: 'Police & Defence', slug: 'police-defence', description: 'Bihar Police, UP Police, Agniveer, BSF, CRPF & CISF papers', color: 'rose', sort: 6 },
    { id: 'fld_teaching', name: 'Teaching Exams', slug: 'teaching-exams', description: 'CTET, BPSC TRE, Bihar STET, UPTET, KVS & DSSSB papers', color: 'purple', sort: 7 },
    { id: 'fld_engineering', name: 'Engineering & Technical', slug: 'engineering-technical', description: 'GATE, ISRO/BARC/DRDO & State AE/JE papers', color: 'slate', sort: 8 },
    { id: 'fld_entrance', name: 'Entrance & Other Exams', slug: 'entrance-other-exams', description: 'CUET UG/PG, UGC NET/JRF & CLAT papers', color: 'indigo', sort: 9 },
    { id: 'fld_general', name: 'General Uploads', slug: 'general-uploads', description: 'General uploaded question banks & mixed sets', color: 'slate', sort: 99 },
  ];

  for (const f of categorySeeds) {
    dbRun(
      `INSERT OR IGNORE INTO question_folders (id, name, slug, parent_id, folder_type, description, color, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, NULL, 'category', ?, ?, ?, ?, ?)`,
      [f.id, f.name, f.slug, f.description, f.color, f.sort, now, now]
    );
  }
  dbRun("UPDATE question_folders SET folder_type = 'category' WHERE parent_id IS NULL AND (folder_type IS NULL OR folder_type = '')");

  // 2. Seed all competitive Sub-Exam Folders inside each Category (Testbook-style hierarchy)
  const subExamSeeds: Array<{
    id: string;
    parentId: string;
    name: string;
    slug: string;
    desc: string;
    dur: number;
    pos: number;
    neg: number;
    totQ: number;
    sort: number;
  }> = [
    // SSC
    { id: 'fld_ssc_cgl', parentId: 'fld_ssc', name: 'SSC CGL', slug: 'ssc-cgl', desc: 'Combined Graduate Level (Tier-I & Tier-II) Date & Shift-wise PYQs', dur: 60, pos: 2, neg: 0.5, totQ: 100, sort: 1 },
    { id: 'fld_ssc_chsl', parentId: 'fld_ssc', name: 'SSC CHSL (10+2)', slug: 'ssc-chsl', desc: 'Combined Higher Secondary Level (LDC / DEO / JSA) Shift Papers', dur: 60, pos: 2, neg: 0.5, totQ: 100, sort: 2 },
    { id: 'fld_ssc_mts', parentId: 'fld_ssc', name: 'SSC MTS & Havaldar', slug: 'ssc-mts', desc: 'Multi Tasking (Non-Technical) Staff & Havaldar CBT Papers', dur: 90, pos: 3, neg: 1, totQ: 90, sort: 3 },
    { id: 'fld_ssc_cpo', parentId: 'fld_ssc', name: 'SSC CPO (SI)', slug: 'ssc-cpo', desc: 'Sub-Inspector in Delhi Police & CAPFs Paper I & II', dur: 120, pos: 1, neg: 0.25, totQ: 200, sort: 4 },
    { id: 'fld_ssc_gd', parentId: 'fld_ssc', name: 'SSC GD Constable', slug: 'ssc-gd', desc: 'Constable (GD) in CAPFs, NIA, SSF & Rifleman Shift Papers', dur: 60, pos: 2, neg: 0.25, totQ: 80, sort: 5 },
    { id: 'fld_ssc_selpost', parentId: 'fld_ssc', name: 'SSC Selection Post', slug: 'ssc-selection-post', desc: 'Phase X / XI / XII Matriculation, HS & Graduate Level PYQs', dur: 60, pos: 2, neg: 0.5, totQ: 100, sort: 6 },
    { id: 'fld_ssc_steno', parentId: 'fld_ssc', name: 'SSC Stenographer', slug: 'ssc-stenographer', desc: 'Grade C & Grade D Computer Based Examination Papers', dur: 120, pos: 1, neg: 0.25, totQ: 200, sort: 7 },
    { id: 'fld_ssc_dp', parentId: 'fld_ssc', name: 'SSC Delhi Police Constable', slug: 'ssc-delhi-police', desc: 'Delhi Police Constable Executive Male & Female Shift Papers', dur: 90, pos: 1, neg: 0.25, totQ: 100, sort: 8 },
    { id: 'fld_ssc_je', parentId: 'fld_ssc', name: 'SSC JE', slug: 'ssc-je', desc: 'Junior Engineer (Civil, Mechanical, Electrical) Paper I & II', dur: 120, pos: 1, neg: 0.25, totQ: 200, sort: 9 },

    // Railway (RRB)
    { id: 'fld_rrb_ntpc', parentId: 'fld_railway', name: 'RRB NTPC', slug: 'rrb-ntpc', desc: 'Non-Technical Popular Categories (CBT-1 & CBT-2) Shift Papers', dur: 90, pos: 1, neg: 0.33, totQ: 100, sort: 1 },
    { id: 'fld_rrb_group_d', parentId: 'fld_railway', name: 'RRB Group D (Level 1)', slug: 'rrb-group-d', desc: 'Railway Level-1 Track Maintainer & Technical CBT Papers', dur: 90, pos: 1, neg: 0.33, totQ: 100, sort: 2 },
    { id: 'fld_rrb_alp', parentId: 'fld_railway', name: 'RRB ALP', slug: 'rrb-alp', desc: 'Assistant Loco Pilot (CBT-1 & CBT-2) Official Papers', dur: 60, pos: 1, neg: 0.33, totQ: 75, sort: 3 },
    { id: 'fld_rrb_tech', parentId: 'fld_railway', name: 'RRB Technician', slug: 'rrb-technician', desc: 'Technician Grade I Signal & Grade III CBT Papers', dur: 90, pos: 1, neg: 0.33, totQ: 100, sort: 4 },
    { id: 'fld_rrb_rpf_const', parentId: 'fld_railway', name: 'RPF Constable', slug: 'rpf-constable', desc: 'Railway Protection Force Constable CBT Papers', dur: 90, pos: 1, neg: 0.33, totQ: 120, sort: 5 },
    { id: 'fld_rrb_rpf_si', parentId: 'fld_railway', name: 'RPF SI', slug: 'rpf-si', desc: 'Railway Protection Force Sub-Inspector CBT Papers', dur: 90, pos: 1, neg: 0.33, totQ: 120, sort: 6 },
    { id: 'fld_rrb_je', parentId: 'fld_railway', name: 'RRB JE', slug: 'rrb-je', desc: 'Railway Junior Engineer CBT-1 & CBT-2 Papers', dur: 90, pos: 1, neg: 0.33, totQ: 100, sort: 7 },

    // Banking
    { id: 'fld_bank_ibps_po', parentId: 'fld_banking', name: 'IBPS PO', slug: 'ibps-po', desc: 'IBPS Probationary Officer Prelims & Mains PYQs', dur: 60, pos: 1, neg: 0.25, totQ: 100, sort: 1 },
    { id: 'fld_bank_ibps_clerk', parentId: 'fld_banking', name: 'IBPS Clerk', slug: 'ibps-clerk', desc: 'IBPS Clerical Cadre Prelims & Mains Shift Papers', dur: 60, pos: 1, neg: 0.25, totQ: 100, sort: 2 },
    { id: 'fld_bank_rrb_po', parentId: 'fld_banking', name: 'IBPS RRB PO (Officer Scale I)', slug: 'ibps-rrb-po', desc: 'Regional Rural Bank Officer Scale-I Prelims & Mains', dur: 45, pos: 1, neg: 0.25, totQ: 80, sort: 3 },
    { id: 'fld_bank_rrb_clerk', parentId: 'fld_banking', name: 'IBPS RRB Clerk (Office Asst)', slug: 'ibps-rrb-clerk', desc: 'Regional Rural Bank Office Assistant Multipurpose PYQs', dur: 45, pos: 1, neg: 0.25, totQ: 80, sort: 4 },
    { id: 'fld_bank_sbi_po', parentId: 'fld_banking', name: 'SBI PO', slug: 'sbi-po', desc: 'State Bank of India Probationary Officer Papers', dur: 60, pos: 1, neg: 0.25, totQ: 100, sort: 5 },
    { id: 'fld_bank_sbi_clerk', parentId: 'fld_banking', name: 'SBI Clerk (JA)', slug: 'sbi-clerk', desc: 'State Bank of India Junior Associate Prelims & Mains', dur: 60, pos: 1, neg: 0.25, totQ: 100, sort: 6 },
    { id: 'fld_bank_rbi_b', parentId: 'fld_banking', name: 'RBI Grade B', slug: 'rbi-grade-b', desc: 'Reserve Bank of India Grade B Officer Phase I & II', dur: 120, pos: 1, neg: 0.25, totQ: 200, sort: 7 },
    { id: 'fld_bank_rbi_asst', parentId: 'fld_banking', name: 'RBI Assistant', slug: 'rbi-assistant', desc: 'RBI Assistant Prelims & Mains Previous Papers', dur: 60, pos: 1, neg: 0.25, totQ: 100, sort: 8 },
    { id: 'fld_bank_lic', parentId: 'fld_banking', name: 'LIC AAO / ADO', slug: 'lic-aao-ado', desc: 'LIC Assistant Administrative & Apprentice Development Officer', dur: 60, pos: 1, neg: 0.25, totQ: 100, sort: 9 },

    // UPSC
    { id: 'fld_upsc_cse', parentId: 'fld_upsc', name: 'UPSC CSE (IAS Prelims)', slug: 'upsc-cse', desc: 'Civil Services Prelims GS Paper-I & CSAT Year-wise Papers', dur: 120, pos: 2, neg: 0.66, totQ: 100, sort: 1 },
    { id: 'fld_upsc_cds', parentId: 'fld_upsc', name: 'UPSC CDS', slug: 'upsc-cds', desc: 'Combined Defence Services (English, GK & Elementary Maths)', dur: 120, pos: 1, neg: 0.33, totQ: 100, sort: 2 },
    { id: 'fld_upsc_nda', parentId: 'fld_upsc', name: 'UPSC NDA', slug: 'upsc-nda', desc: 'National Defence Academy Maths & GAT Year-wise Papers', dur: 150, pos: 2.5, neg: 0.83, totQ: 120, sort: 3 },
    { id: 'fld_upsc_capf', parentId: 'fld_upsc', name: 'UPSC CAPF (AC)', slug: 'upsc-capf', desc: 'Central Armed Police Forces Assistant Commandant Paper I', dur: 120, pos: 2, neg: 0.66, totQ: 125, sort: 4 },
    { id: 'fld_upsc_epfo', parentId: 'fld_upsc', name: 'UPSC EPFO / APFC', slug: 'upsc-epfo', desc: 'Enforcement Officer & APFC Recruitment Test Papers', dur: 120, pos: 2.5, neg: 0.83, totQ: 120, sort: 5 },

    // State Exams
    { id: 'fld_state_bpsc', parentId: 'fld_state', name: 'BPSC CCE', slug: 'bpsc-cce', desc: 'Bihar Public Service Commission Combined Competitive Prelims', dur: 120, pos: 1, neg: 0.33, totQ: 150, sort: 1 },
    { id: 'fld_state_bssc', parentId: 'fld_state', name: 'BSSC Inter Level & CGL', slug: 'bssc-cgl', desc: 'Bihar Staff Selection Commission Inter Level & Sachivalaya Sahayak', dur: 135, pos: 4, neg: 1, totQ: 150, sort: 2 },
    { id: 'fld_state_uppsc', parentId: 'fld_state', name: 'UPPSC PCS', slug: 'uppsc-pcs', desc: 'Uttar Pradesh PCS Prelims GS-I & CSAT Papers', dur: 120, pos: 1.33, neg: 0.44, totQ: 150, sort: 3 },
    { id: 'fld_state_upsssc_pet', parentId: 'fld_state', name: 'UPSSSC PET', slug: 'upsssc-pet', desc: 'UP Preliminary Eligibility Test Date & Shift Papers', dur: 120, pos: 1, neg: 0.25, totQ: 100, sort: 4 },
    { id: 'fld_state_mppsc', parentId: 'fld_state', name: 'MPPSC Prelims', slug: 'mppsc-prelims', desc: 'Madhya Pradesh State Service Prelims Papers', dur: 120, pos: 2, neg: 0, totQ: 100, sort: 5 },
    { id: 'fld_state_ras', parentId: 'fld_state', name: 'RPSC RAS', slug: 'rpsc-ras', desc: 'Rajasthan Administrative Service Prelims PYQs', dur: 180, pos: 1.33, neg: 0.44, totQ: 150, sort: 6 },

    // Police & Defence
    { id: 'fld_def_bihar_const', parentId: 'fld_defence', name: 'Bihar Police Constable', slug: 'bihar-police-constable', desc: 'CSBC Bihar Police Constable Sipahi Bharti Papers', dur: 120, pos: 1, neg: 0, totQ: 100, sort: 1 },
    { id: 'fld_def_bihar_si', parentId: 'fld_defence', name: 'Bihar Police SI (Daroga)', slug: 'bihar-police-si', desc: 'BPSSC Sub-Inspector Prelims & Mains Shift Papers', dur: 120, pos: 2, neg: 0.2, totQ: 100, sort: 2 },
    { id: 'fld_def_up_const', parentId: 'fld_defence', name: 'UP Police Constable', slug: 'up-police-constable', desc: 'UPPBPB Constable Date & Shift-wise Question Papers', dur: 120, pos: 2, neg: 0.5, totQ: 150, sort: 3 },
    { id: 'fld_def_up_si', parentId: 'fld_defence', name: 'UP Police SI', slug: 'up-police-si', desc: 'Uttar Pradesh Sub-Inspector Online CBT Papers', dur: 120, pos: 2.5, neg: 0, totQ: 160, sort: 4 },
    { id: 'fld_def_agniveer', parentId: 'fld_defence', name: 'Agniveer (Army / Navy / AF)', slug: 'agniveer-defence', desc: 'Indian Army GD/Clerk, Navy SSR/MR & Airforce X/Y Group Papers', dur: 60, pos: 2, neg: 0.5, totQ: 50, sort: 5 },
    { id: 'fld_def_paramilitary', parentId: 'fld_defence', name: 'BSF / CRPF / CISF Constable', slug: 'bsf-crpf-cisf', desc: 'Paramilitary Tradesman & Head Constable Ministerial Papers', dur: 90, pos: 1, neg: 0.25, totQ: 100, sort: 6 },

    // Teaching
    { id: 'fld_teach_ctet', parentId: 'fld_teaching', name: 'CTET (Paper I & II)', slug: 'ctet', desc: 'Central Teacher Eligibility Test Date & Shift-wise Papers', dur: 150, pos: 1, neg: 0, totQ: 150, sort: 1 },
    { id: 'fld_teach_bpsctre', parentId: 'fld_teaching', name: 'BPSC TRE (PRT / TGT / PGT)', slug: 'bpsc-tre', desc: 'Bihar School Teacher Recruitment Exam 1.0 / 2.0 / 3.0 Papers', dur: 150, pos: 1, neg: 0, totQ: 150, sort: 2 },
    { id: 'fld_teach_bstet', parentId: 'fld_teaching', name: 'Bihar STET', slug: 'bihar-stet', desc: 'BSEB Secondary Teacher Eligibility Test Paper I & II', dur: 150, pos: 1, neg: 0, totQ: 150, sort: 3 },
    { id: 'fld_teach_uptet', parentId: 'fld_teaching', name: 'UPTET', slug: 'uptet', desc: 'Uttar Pradesh Teacher Eligibility Test Primary & Junior', dur: 150, pos: 1, neg: 0, totQ: 150, sort: 4 },
    { id: 'fld_teach_kvs', parentId: 'fld_teaching', name: 'KVS (PRT / TGT / PGT)', slug: 'kvs', desc: 'Kendriya Vidyalaya Sangathan CBT Question Papers', dur: 180, pos: 1, neg: 0, totQ: 180, sort: 5 },
    { id: 'fld_teach_dsssb', parentId: 'fld_teaching', name: 'DSSSB', slug: 'dsssb', desc: 'Delhi Subordinate Services Selection Board PRT/TGT/LDC Papers', dur: 120, pos: 1, neg: 0.25, totQ: 200, sort: 6 },

    // Engineering
    { id: 'fld_eng_gate', parentId: 'fld_engineering', name: 'GATE', slug: 'gate', desc: 'Graduate Aptitude Test in Engineering Branch-wise PYQs', dur: 180, pos: 2, neg: 0.66, totQ: 65, sort: 1 },
    { id: 'fld_eng_isro', parentId: 'fld_engineering', name: 'ISRO / BARC / DRDO', slug: 'isro-barc-drdo', desc: 'Technical Scientist / STA-B Recruitment Papers', dur: 90, pos: 3, neg: 1, totQ: 80, sort: 2 },
    { id: 'fld_eng_aeje', parentId: 'fld_engineering', name: 'State AE / JE', slug: 'state-ae-je', desc: 'State Assistant & Junior Engineer Technical PYQs', dur: 120, pos: 1, neg: 0.25, totQ: 100, sort: 3 },

    // Entrance
    { id: 'fld_ent_cuet_ug', parentId: 'fld_entrance', name: 'CUET UG', slug: 'cuet-ug', desc: 'Common University Entrance Test Domain, GT & Language Papers', dur: 60, pos: 5, neg: 1, totQ: 50, sort: 1 },
    { id: 'fld_ent_cuet_pg', parentId: 'fld_entrance', name: 'CUET PG', slug: 'cuet-pg', desc: 'Postgraduate University Entrance Subject Papers', dur: 105, pos: 4, neg: 1, totQ: 75, sort: 2 },
    { id: 'fld_ent_ugc_net', parentId: 'fld_entrance', name: 'UGC NET / JRF', slug: 'ugc-net-jrf', desc: 'NTA UGC NET Paper I & Subject-wise Shift Papers', dur: 180, pos: 2, neg: 0, totQ: 150, sort: 3 },
    { id: 'fld_ent_clat', parentId: 'fld_entrance', name: 'CLAT', slug: 'clat', desc: 'Common Law Admission Test Passage & Legal Reasoning Papers', dur: 120, pos: 1, neg: 0.25, totQ: 120, sort: 4 },
  ];

  for (const sub of subExamSeeds) {
    dbRun(
      `INSERT OR IGNORE INTO question_folders (
        id, name, slug, parent_id, folder_type, description, color, sort_order,
        default_duration, default_pos_marks, default_neg_marks, default_total_q, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'exam', ?, 'blue', ?, ?, ?, ?, ?, ?, ?)`,
      [sub.id, sub.name, sub.slug, sub.parentId, sub.desc, sub.sort, sub.dur, sub.pos, sub.neg, sub.totQ, now, now]
    );
  }

  const fileCount = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM question_files')?.c || 0;
  if (fileCount === 0) {
    const existingQs = dbAll<any>('SELECT id, exam_category, source_exam, pyq_year, source_year, source_type, language_mode FROM questions ORDER BY created_at ASC');
    if (existingQs.length > 0) {
      const grouped = new Map<string, { folderName: string; fileName: string; examName: string; year: string; sourceType: string; ids: string[] }>();
      for (const q of existingQs) {
        const examLabel = String(q.exam_category || q.source_exam || '').trim();
        const yr = String(q.pyq_year || q.source_year || '').trim();
        const folderName = detectCategoryFolderName(examLabel);
        const fileName = examLabel ? `${examLabel}${yr ? ` ${yr}` : ''}` : 'Imported Question Bank';
        const key = `${folderName}::${fileName}`;
        if (!grouped.has(key)) {
          grouped.set(key, {
            folderName,
            fileName,
            examName: examLabel || folderName,
            year: yr,
            sourceType: q.source_type || 'official_pyq',
            ids: [],
          });
        }
        grouped.get(key)!.ids.push(q.id);
      }
      for (const g of grouped.values()) {
        autoOrganizeIntoVault({
          questionIds: g.ids,
          fileName: g.fileName,
          sourceType: g.sourceType,
          sourceExam: g.examName,
          sourceYear: g.year || null,
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Auth & Request Middleware
// ---------------------------------------------------------------------------
interface AuthedRequest extends Request {
  auth?: AuthPayload;
}

function isApprovedAdminEmail(email: string | undefined | null): boolean {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return false;
  if (ADMIN_EMAILS.has(clean)) return true;
  const approved = dbGet<any>(
    'SELECT id FROM approved_admin_emails WHERE LOWER(email) = LOWER(?) AND is_active = 1',
    [clean]
  );
  return Boolean(approved);
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please log in again.' });
    return;
  }

  let payload = verifyToken(token);
  if (!payload && token.split('.').length === 3) {
    try {
      const fbUser = await verifyFirebaseIdToken(token);
      if (fbUser?.email) {
        const dbUser = dbGet<any>('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', [fbUser.email]);
        if (dbUser && dbUser.status !== 'inactive') {
          payload = {
            id: dbUser.id,
            email: dbUser.email,
            role: isApprovedAdminEmail(dbUser.email) ? 'admin' : 'student',
            name: dbUser.name,
            exp: Date.now() + 3600 * 1000,
          };
        }
      }
    } catch {
      // ignore fallback error
    }
  }

  if (!payload) {
    res.status(401).json({ error: 'Session expired or invalid token. Please log in again.' });
    return;
  }
  req.auth = payload;
  next();
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  void requireAuth(req, res, () => {
    if (req.auth?.role !== 'admin' || !isApprovedAdminEmail(req.auth?.email)) {
      res.status(403).json({
        error: 'Administrator privileges required. Your email must be approved in Admin Panel -> Admin Access Control.',
      });
      return;
    }
    next();
  });
}

// ---------------------------------------------------------------------------
// Multi-Email OTP Sender Pool & Failover Helpers
// ---------------------------------------------------------------------------
function getTodayIstDateStr(): string {
  // Use IST (UTC+5:30) so daily ~500 Gmail limits reset cleanly overnight
  return new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

function normalizeAppPassword(raw: unknown): string {
  return String(raw || '').replace(/\s+/g, '').trim();
}

function seedEmailSendersPool() {
  const today = getTodayIstDateStr();
  const now = new Date().toISOString();
  const defaultHost = getSetting('smtp_host', '') || process.env.SMTP_HOST || 'smtp.gmail.com';
  const defaultPort = parseInt(getSetting('smtp_port', '') || process.env.SMTP_PORT || '587', 10) || 587;

  const candidates: Array<{
    email: string;
    app_password: string;
    label?: string;
    smtp_host?: string;
    smtp_port?: number;
    daily_limit?: number;
    is_primary?: boolean;
    fromSecrets?: boolean;
  }> = [];

  // 1. Optional JSON pool from Secrets: SMTP_SENDERS_JSON='[{"email":"a@gmail.com","app_password":"..."}]'
  const rawJson = process.env.SMTP_SENDERS_JSON;
  if (rawJson && rawJson.trim()) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const email = String(item?.email || item?.user || '').trim().toLowerCase();
          const pass = normalizeAppPassword(item?.app_password || item?.appPassword || item?.pass);
          if (email && pass) {
            candidates.push({
              email,
              app_password: pass,
              label: item?.label ? String(item.label).trim() : undefined,
              smtp_host: item?.smtp_host ? String(item.smtp_host).trim() : defaultHost,
              smtp_port: Number(item?.smtp_port) || defaultPort,
              daily_limit: Math.min(2000, Math.max(10, Number(item?.daily_limit) || 480)),
              is_primary: Boolean(item?.is_primary),
              fromSecrets: true,
            });
          }
        }
      }
    } catch (err) {
      console.warn('[Mailer Seed] Invalid SMTP_SENDERS_JSON format:', err);
    }
  }

  // 2. Numbered env secrets (SMTP_USER + SMTP_PASS, SMTP_USER_2 + SMTP_PASS_2, etc.)
  const secretPairs: Array<[string | undefined, string | undefined, string, boolean]> = [
    [process.env.SMTP_USER, process.env.SMTP_PASS, 'Primary Sender', true],
    [process.env.SMTP_USER_2, process.env.SMTP_PASS_2, 'Backup Sender 2', false],
    [process.env.SMTP_USER_3, process.env.SMTP_PASS_3, 'Backup Sender 3', false],
    [process.env.SMTP_USER_4, process.env.SMTP_PASS_4, 'Backup Sender 4', false],
  ];
  for (const [u, p, label, isPri] of secretPairs) {
    const email = String(u || '').trim().toLowerCase();
    const pass = normalizeAppPassword(p);
    if (email && pass && !candidates.some((c) => c.email === email)) {
      candidates.push({
        email,
        app_password: pass,
        label,
        smtp_host: defaultHost,
        smtp_port: defaultPort,
        daily_limit: 480,
        is_primary: isPri,
        fromSecrets: true,
      });
    }
  }

  // 3. Fallback to DB settings if not already provided by Secrets
  const dbSmtpUser = String(getSetting('smtp_user', '')).trim().toLowerCase();
  const dbSmtpPass = normalizeAppPassword(getSetting('smtp_pass', ''));
  if (dbSmtpUser && dbSmtpPass && !candidates.some((c) => c.email === dbSmtpUser)) {
    candidates.push({
      email: dbSmtpUser,
      app_password: dbSmtpPass,
      label: 'Primary Sender',
      smtp_host: defaultHost,
      smtp_port: defaultPort,
      daily_limit: 480,
      is_primary: true,
      fromSecrets: false,
    });
  }

  let mutated = false;
  const hasAnyPrimary = Boolean(dbGet('SELECT id FROM email_senders WHERE is_primary = 1'));
  candidates.forEach((c, idx) => {
    const existing = dbGet<any>('SELECT * FROM email_senders WHERE LOWER(email) = LOWER(?)', [c.email]);
    if (!existing) {
      const makePrimary = !hasAnyPrimary && (c.is_primary || idx === 0) ? 1 : 0;
      dbRun(
        `INSERT INTO email_senders
         (id, label, email, app_password, smtp_host, smtp_port, daily_limit, sent_today, last_sent_date, is_primary, is_enabled, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 1, 'active', ?, ?)`,
        [
          makeId('snd'),
          c.label || (makePrimary ? 'Primary Sender' : 'Backup Sender'),
          c.email,
          c.app_password,
          c.smtp_host || defaultHost,
          c.smtp_port || defaultPort,
          c.daily_limit || 480,
          today,
          makePrimary,
          now,
          now,
        ]
      );
      if (makePrimary) {
        setSetting('smtp_user', c.email);
        setSetting('smtp_pass', c.app_password);
      }
      mutated = true;
    } else if (c.fromSecrets && c.app_password) {
      // Secrets always heal stale/broken DB passwords or auth_error rows on server boot
      if (
        normalizeAppPassword(existing.app_password) !== c.app_password ||
        existing.status === 'auth_error'
      ) {
        dbRun(
          `UPDATE email_senders
           SET app_password = ?, smtp_host = ?, smtp_port = ?, is_enabled = 1, status = 'active', last_error = NULL, updated_at = ?
           WHERE id = ?`,
          [c.app_password, c.smtp_host || defaultHost, c.smtp_port || defaultPort, now, existing.id]
        );
        if (existing.is_primary || c.is_primary) {
          setSetting('smtp_user', c.email);
          setSetting('smtp_pass', c.app_password);
        }
        mutated = true;
      }
    } else if (!normalizeAppPassword(existing.app_password) && c.app_password) {
      dbRun(
        `UPDATE email_senders SET app_password = ?, status = 'active', last_error = NULL, updated_at = ? WHERE id = ?`,
        [c.app_password, now, existing.id]
      );
      mutated = true;
    }
  });
  if (mutated) {
    persistDbImmediate();
  }
}

function refreshEmailSenderDailyQuotas() {
  const today = getTodayIstDateStr();
  dbRun(
    `UPDATE email_senders
     SET sent_today = 0,
         last_sent_date = ?,
         status = CASE WHEN status = 'limit_reached' THEN 'active' ELSE status END,
         last_error = CASE WHEN status = 'limit_reached' THEN NULL ELSE last_error END
     WHERE last_sent_date IS NULL OR last_sent_date != ?`,
    [today, today]
  );
}

function getOrderedCandidateSenders(): any[] {
  refreshEmailSenderDailyQuotas();
  return dbAll<any>(
    `SELECT * FROM email_senders
     WHERE is_enabled = 1
       AND status = 'active'
       AND COALESCE(sent_today, 0) < COALESCE(daily_limit, 480)
       AND LENGTH(TRIM(app_password)) > 0
     ORDER BY is_primary DESC, COALESCE(sent_today, 0) ASC, created_at ASC`
  );
}

function sanitizeEmailSenderRow(row: any) {
  const dailyLimit = Number(row.daily_limit) || 480;
  const sentToday = Number(row.sent_today) || 0;
  return {
    id: row.id,
    label: row.label || '',
    email: row.email,
    smtp_host: row.smtp_host || 'smtp.gmail.com',
    smtp_port: Number(row.smtp_port) || 587,
    daily_limit: dailyLimit,
    sent_today: sentToday,
    remaining_today: Math.max(0, dailyLimit - sentToday),
    last_sent_date: row.last_sent_date || getTodayIstDateStr(),
    is_primary: Boolean(row.is_primary),
    is_enabled: Boolean(row.is_enabled),
    status: row.status || 'active',
    last_error: row.last_error || null,
    has_password: Boolean(normalizeAppPassword(row.app_password)),
    created_at: row.created_at,
    updated_at: row.updated_at || row.created_at,
  };
}

function classifySmtpError(err: any): { kind: 'limit_reached' | 'auth_error' | 'transient'; message: string } {
  const raw = String(err?.response || err?.message || err || 'SMTP delivery failed');
  if (/550[\s.-]*5\.4\.5|421[\s.-]*4\.7\.0|daily user sending quota|daily sending limit|sending quota|exceeded|too many/i.test(raw)) {
    return {
      kind: 'limit_reached',
      message: 'Gmail daily 500 email sending limit reached for today.',
    };
  }
  if (/535|534|Username and Password not accepted|Invalid login|authentication failed|Application-specific password/i.test(raw)) {
    return {
      kind: 'auth_error',
      message: 'Invalid 16-digit Gmail App Password or 2-Step Verification missing.',
    };
  }
  return {
    kind: 'transient',
    message: raw.slice(0, 220),
  };
}

async function verifySmtpTransporter(params: {
  host: string;
  port: number;
  email: string;
  pass: string;
}): Promise<{ ok: true } | { ok: false; kind: 'auth_error' | 'transient'; message: string }> {
  try {
    const transporter = nodemailer.createTransport({
      host: params.host || 'smtp.gmail.com',
      port: Number(params.port) || 587,
      secure: Number(params.port) === 465,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 12000,
      auth: { user: params.email, pass: params.pass },
    });
    await transporter.verify();
    return { ok: true };
  } catch (err: any) {
    const classified = classifySmtpError(err);
    if (classified.kind === 'auth_error') {
      return {
        ok: false,
        kind: 'auth_error',
        message:
          'Gmail ne is password ko reject kar diya (Invalid Login). Normal Gmail password nahi chalega — Google Account -> Security -> 2-Step Verification ON karke 16-letter "App Password" banayein aur wahi dalein.',
      };
    }
    return {
      ok: false,
      kind: 'transient',
      message: `SMTP connection verify nahi ho paya (${classified.message}). Host/Port aur App Password check karke dubara try karein.`,
    };
  }
}

async function sendViaSingleSmtpSender(
  sender: any,
  params: { to: string; subject: string; html: string }
): Promise<{ sent: boolean; kind?: 'limit_reached' | 'auth_error' | 'transient'; message: string }> {
  const host = sender.smtp_host || 'smtp.gmail.com';
  const port = Number(sender.smtp_port) || 587;
  const pass = normalizeAppPassword(sender.app_password);
  const today = getTodayIstDateStr();
  const now = new Date().toISOString();

  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      auth: { user: sender.email, pass },
    });
    await transporter.sendMail({
      from: `"Begusarai Digital Center • Pariksha CBT" <${sender.email}>`,
      to: params.to,
      subject: params.subject,
      html: params.html,
    });

    const newSentCount = (Number(sender.sent_today) || 0) + 1;
    const limit = Number(sender.daily_limit) || 480;
    const nextStatus = newSentCount >= limit ? 'limit_reached' : 'active';
    dbRun(
      `UPDATE email_senders
       SET sent_today = ?, last_sent_date = ?, status = ?, last_error = NULL, updated_at = ?
       WHERE id = ?`,
      [newSentCount, today, nextStatus, now, sender.id]
    );
    persistDbImmediate();
    return {
      sent: true,
      message: `Live email delivered to ${params.to} via Gmail SMTP (${sender.email}).`,
    };
  } catch (smtpErr: any) {
    const classified = classifySmtpError(smtpErr);
    console.error(`[SMTP Dispatch Error - ${sender.email}]`, classified.kind, classified.message);
    if (classified.kind === 'limit_reached') {
      const limit = Number(sender.daily_limit) || 480;
      dbRun(
        `UPDATE email_senders
         SET status = 'limit_reached', sent_today = ?, last_sent_date = ?, last_error = ?, updated_at = ?
         WHERE id = ?`,
        [Math.max(Number(sender.sent_today) || 0, limit), today, classified.message, now, sender.id]
      );
    } else if (classified.kind === 'auth_error') {
      dbRun(
        `UPDATE email_senders SET status = 'auth_error', last_error = ?, updated_at = ? WHERE id = ?`,
        [classified.message, now, sender.id]
      );
    } else {
      dbRun(
        `UPDATE email_senders SET last_error = ?, updated_at = ? WHERE id = ?`,
        [classified.message, now, sender.id]
      );
    }
    persistDbImmediate();
    return { sent: false, kind: classified.kind, message: classified.message };
  }
}

async function dispatchEmail(params: {
  to: string;
  subject: string;
  html: string;
  googleToken?: string;
}): Promise<{ sent: boolean; method: string; message: string; senderEmail?: string }> {
  // 1. Try Google Workspace OAuth Gmail API if explicitly passed
  if (params.googleToken && params.googleToken.startsWith('ya29.')) {
    try {
      const encodedSubject = `=?utf-8?B?${Buffer.from(params.subject, 'utf-8').toString('base64')}?=`;
      const mimeMessage = [
        `To: ${params.to}`,
        `Subject: ${encodedSubject}`,
        'MIME-Version: 1.0',
        'Content-Type: text/html; charset="UTF-8"',
        '',
        params.html,
      ].join('\r\n');
      const raw = Buffer.from(mimeMessage, 'utf-8').toString('base64url');
      const gRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${params.googleToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw }),
      });
      if (gRes.ok) {
        const gData = (await gRes.json()) as any;
        return {
          sent: true,
          method: 'gmail_oauth',
          message: `Email sent via Google Workspace Gmail API (Message ID: ${gData.id || 'ok'}).`,
        };
      }
    } catch (err) {
      console.warn('[Gmail OAuth Dispatch Warning]', err);
    }
  }

  // 2. Try Multi-Email SMTP Pool with automatic 500-limit & error failover
  const poolSenders = getOrderedCandidateSenders();
  let hadLimitReached = false;
  let hadAuthError = false;
  let lastErrorMsg = '';

  for (const sender of poolSenders) {
    const attempt = await sendViaSingleSmtpSender(sender, params);
    if (attempt.sent) {
      return {
        sent: true,
        method: 'smtp',
        senderEmail: sender.email,
        message: attempt.message,
      };
    }
    if (attempt.kind === 'limit_reached') hadLimitReached = true;
    if (attempt.kind === 'auth_error') hadAuthError = true;
    lastErrorMsg = attempt.message;
  }

  // 3. Fallback to legacy single settings / process.env if not already in email_senders
  const smtpHost = getSetting('smtp_host', '') || process.env.SMTP_HOST || 'smtp.gmail.com';
  const smtpPort = parseInt(getSetting('smtp_port', '') || process.env.SMTP_PORT || '587', 10) || 587;
  const smtpUser = (getSetting('smtp_user', '') || process.env.SMTP_USER || '').trim().toLowerCase();
  const smtpPass = normalizeAppPassword(getSetting('smtp_pass', '') || process.env.SMTP_PASS || '');

  if (smtpUser && smtpPass && !poolSenders.some((s) => String(s.email).toLowerCase() === smtpUser)) {
    const existingRow = dbGet<any>('SELECT * FROM email_senders WHERE LOWER(email) = LOWER(?)', [smtpUser]);
    if (!existingRow) {
      try {
        const transporter = nodemailer.createTransport({
          host: smtpHost,
          port: smtpPort,
          secure: smtpPort === 465,
          connectionTimeout: 10000,
          greetingTimeout: 10000,
          socketTimeout: 15000,
          auth: { user: smtpUser, pass: smtpPass },
        });
        await transporter.sendMail({
          from: `"Begusarai Digital Center • Pariksha CBT" <${smtpUser}>`,
          to: params.to,
          subject: params.subject,
          html: params.html,
        });
        return {
          sent: true,
          method: 'smtp',
          senderEmail: smtpUser,
          message: `Live email delivered to ${params.to} via Gmail SMTP (${smtpUser}).`,
        };
      } catch (smtpErr: any) {
        const classified = classifySmtpError(smtpErr);
        if (classified.kind === 'limit_reached') hadLimitReached = true;
        if (classified.kind === 'auth_error') hadAuthError = true;
        lastErrorMsg = classified.message;
      }
    }
  }

  const allSendersCount = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM email_senders')?.c || 0;
  const limitReachedCount =
    dbGet<{ c: number }>("SELECT COUNT(*) as c FROM email_senders WHERE is_enabled = 1 AND (status = 'limit_reached' OR COALESCE(sent_today, 0) >= COALESCE(daily_limit, 480))")?.c || 0;

  if (allSendersCount > 0 && (hadLimitReached || limitReachedCount === allSendersCount)) {
    return {
      sent: false,
      method: 'limit_reached',
      message:
        'Saved Gmail account(s) ki aaj ki daily OTP limit (~500/day) poori ho chuki hai. Admin Panel -> Gmail Mailer mein ek aur backup Gmail add karein ya kal limit reset hone ka wait karein.',
    };
  }

  if (hadAuthError || lastErrorMsg) {
    return {
      sent: false,
      method: 'smtp_error',
      message:
        lastErrorMsg ||
        'Gmail SMTP authentication/delivery failed. Please verify the 16-digit Gmail App Password in Admin Panel -> Gmail Mailer.',
    };
  }

  return {
    sent: false,
    method: 'unconfigured',
    message: 'Direct email requires Gmail SMTP App Password (in Gmail Mailer tab) or Google Workspace OAuth authorization.',
  };
}

// ---------------------------------------------------------------------------
// AI Helpers using @google/genai ('gemini-4-hydrogen')
// ---------------------------------------------------------------------------
function stripBase64DataUrlPrefix(b64: string): string {
  const trimmed = String(b64 || '').trim();
  const idx = trimmed.indexOf('base64,');
  return idx >= 0 ? trimmed.slice(idx + 7).trim() : trimmed;
}

function formatReadableGeminiError(err: any): string {
  const raw = String(err?.message || err || 'Gemini API request failed');
  try {
    const parsed = JSON.parse(raw);
    const code = parsed?.error?.code;
    const status = parsed?.error?.status;
    const msg = parsed?.error?.message || raw;
    if (code === 503 || status === 'UNAVAILABLE') {
      return 'AI server is temporarily busy (503). Please wait a few seconds and try again.';
    }
    if (code === 429 || status === 'RESOURCE_EXHAUSTED') {
      return 'AI rate limit reached (429). Please retry in a few seconds or split large PDFs into smaller batches.';
    }
    if (code === 400 || status === 'INVALID_ARGUMENT') {
      return `AI could not read this document format: ${msg}`;
    }
    return String(msg);
  } catch {
    if (raw.includes('503') || raw.toLowerCase().includes('unavailable')) {
      return 'AI server is temporarily busy (503). Please retry in a moment.';
    }
    return raw;
  }
}

async function callGeminiWithRetry<T>(fn: (modelName: string) => Promise<T>): Promise<T> {
  const modelsToTry = [GEMINI_MODEL, GEMINI_MODEL, GEMINI_FALLBACK_MODEL];
  let lastErr: any;
  for (let idx = 0; idx < modelsToTry.length; idx++) {
    const modelName = modelsToTry[idx];
    try {
      return await fn(modelName);
    } catch (err: any) {
      lastErr = err;
      const msg = String(err?.message || '').toLowerCase();
      const status = err?.status || err?.code;
      const isTransient =
        status === 503 ||
        status === 504 ||
        status === 429 ||
        msg.includes('503') ||
        msg.includes('504') ||
        msg.includes('unavailable') ||
        msg.includes('resource_exhausted') ||
        msg.includes('high demand') ||
        msg.includes('timeout') ||
        msg.includes('aborted') ||
        msg.includes('econnreset') ||
        msg.includes('fetch failed');
      if (!isTransient || idx === modelsToTry.length - 1) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, idx === 0 ? 800 : 1200));
    }
  }
  throw lastErr;
}

function safeParseQuestionsJson(rawText: string): any[] {
  let cleaned = String(rawText || '').trim();
  if (!cleaned) return [];

  // Strip markdown code fences if present
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.questions)) return parsed.questions;
    return [];
  } catch {
    // Attempt partial recovery if JSON was truncated mid-stream on large PDFs
    const qArrayStart = cleaned.indexOf('[');
    if (qArrayStart >= 0) {
      const recovered: any[] = [];
      let depth = 0;
      let objStart = -1;
      let inString = false;
      let escape = false;
      for (let i = qArrayStart + 1; i < cleaned.length; i++) {
        const ch = cleaned[i];
        if (escape) {
          escape = false;
          continue;
        }
        if (ch === '\\' && inString) {
          escape = true;
          continue;
        }
        if (ch === '"') {
          inString = !inString;
          continue;
        }
        if (inString) continue;
        if (ch === '{') {
          if (depth === 0) objStart = i;
          depth++;
        } else if (ch === '}') {
          depth--;
          if (depth === 0 && objStart >= 0) {
            const slice = cleaned.slice(objStart, i + 1);
            try {
              const obj = JSON.parse(slice);
              if (obj && (obj.question_en || obj.question_hi)) {
                recovered.push(obj);
              }
            } catch {
              // skip broken object
            }
            objStart = -1;
          }
        }
      }
      if (recovered.length > 0) return recovered;
    }
    throw new Error('AI returned incomplete JSON while parsing this document. Please try fewer pages or smaller batches.');
  }
}

function parseStructuredPlainTextMcqs(rawText: string, examHint?: string, yearHint?: string): any[] {
  const normalized = String(rawText || '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const blocks: string[] = [];
  let current: string[] = [];

  for (const line of lines) {
    if (/^\s*(?:Q\.?\s*\d+|\d+\s*[.)])\s+\S/i.test(line) && current.length > 0) {
      blocks.push(current.join('\n').trim());
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) {
    blocks.push(current.join('\n').trim());
  }

  const parsed: any[] = [];
  for (const block of blocks) {
    if (!block) continue;

    let answerRaw = '';
    let explanationRaw = '';
    const contentLines: string[] = [];
    let inExplanation = false;

    for (const line of block.split('\n')) {
      if (inExplanation) {
        explanationRaw += (explanationRaw ? '\n' : '') + line.trim();
        continue;
      }
      const expLine = line.match(/^\s*(?:Explanation|Exp|Solution|Sol|स्पष्टीकरण)\s*[:.\-]\s*(.*)$/i);
      if (expLine) {
        inExplanation = true;
        if (expLine[1]?.trim()) explanationRaw = expLine[1].trim();
        continue;
      }
      const ansLine = line.match(/^\s*(?:Correct\s*Answer|Answer|Ans|Key|उत्तर)\s*[:.\-]\s*(.+)$/i);
      if (ansLine) {
        answerRaw = ansLine[1].trim();
        continue;
      }
      contentLines.push(line);
    }

    const body = contentLines.join('\n').trim();
    if (!body) continue;

    // Linear-time O(n) search for option markers A/B/C/D (e.g., "(A) ", "A) ", "A. ", "(1) ")
    const markerRegex = /(?:^|[\s\n])(\(([A-D1-4])\)\s*|([A-D1-4])[).]\s+)/gi;
    const markers: Array<{ letter: 'A' | 'B' | 'C' | 'D'; matchStart: number; contentStart: number }> = [];
    const expectedOrder: Array<'A' | 'B' | 'C' | 'D'> = ['A', 'B', 'C', 'D'];

    let m: RegExpExecArray | null;
    while ((m = markerRegex.exec(body)) !== null) {
      const token = (m[2] || m[3] || '').toUpperCase();
      const mapped: 'A' | 'B' | 'C' | 'D' | '' =
        token === '1' || token === 'A'
          ? 'A'
          : token === '2' || token === 'B'
            ? 'B'
            : token === '3' || token === 'C'
              ? 'C'
              : token === '4' || token === 'D'
                ? 'D'
                : '';
      if (!mapped) continue;

      const nextExpected = expectedOrder[markers.length];
      if (mapped === nextExpected) {
        const leadingSpaceLen = m[0].length - m[1].length;
        markers.push({
          letter: mapped,
          matchStart: m.index + leadingSpaceLen,
          contentStart: m.index + m[0].length,
        });
        if (markers.length === 4) break;
      }
    }

    if (markers.length < 4) continue;

    const qText = body
      .slice(0, markers[0].matchStart)
      .replace(/^\s*(?:Q\.?\s*\d+[).:]?|\d+\s*[.)])\s*/i, '')
      .trim();
    const optA = body.slice(markers[0].contentStart, markers[1].matchStart).trim();
    const optB = body.slice(markers[1].contentStart, markers[2].matchStart).trim();
    const optC = body.slice(markers[2].contentStart, markers[3].matchStart).trim();
    const optD = body.slice(markers[3].contentStart).trim();

    if (!qText || !optA || !optB || !optC || !optD) continue;

    parsed.push({
      question_en: qText,
      question_hi: '',
      option_a_en: optA,
      option_a_hi: '',
      option_b_en: optB,
      option_b_hi: '',
      option_c_en: optC,
      option_c_hi: '',
      option_d_en: optD,
      option_d_hi: '',
      correct_answer:
        normalizeAnswerLetter(answerRaw, { a: optA, b: optB, c: optC, d: optD }) || 'A',
      subject_name: 'General Studies',
      difficulty: 'medium',
      explanation_en: explanationRaw.trim(),
      explanation_hi: '',
      pyq_exam: examHint || 'General PYQ',
      pyq_year: yearHint || '2024',
      marks: 2,
      negative_marks: 0.5,
    });
  }
  return parsed;
}

async function generateQuestionsWithGemini(params: {
  promptText?: string;
  pdfBase64?: string;
  images?: Array<{ base64: string; mimeType: string }>;
  examHint?: string;
  yearHint?: string;
  shiftHint?: string;
  languageMode?: string;
  countHint?: number;
}): Promise<any[]> {
  const ai = getGeminiClient();
  if (!ai) {
    if (!params.pdfBase64 && (!params.images || params.images.length === 0) && params.promptText?.trim()) {
      const localParsed = parseStructuredPlainTextMcqs(params.promptText, params.examHint, params.yearHint);
      if (localParsed.length > 0) {
        return localParsed;
      }
    }
    throw new Error('GEMINI_API_KEY is not configured in server Secrets. Add a Gemini API key in Secrets for PDF/image OCR, or upload a CSV / Excel / JSON file directly.');
  }

  const parts: any[] = [];

  if (params.pdfBase64) {
    const cleanPdf = stripBase64DataUrlPrefix(params.pdfBase64);
    if (!cleanPdf) {
      throw new Error('Uploaded PDF data is empty or corrupted.');
    }
    parts.push({
      inlineData: {
        mimeType: 'application/pdf',
        data: cleanPdf,
      },
    });
  }

  if (params.images && params.images.length > 0) {
    for (const img of params.images) {
      const cleanImg = stripBase64DataUrlPrefix(img.base64);
      if (!cleanImg) continue;
      parts.push({
        inlineData: {
          mimeType: img.mimeType || 'image/jpeg',
          data: cleanImg,
        },
      });
    }
  }

  if (parts.length === 0 && !params.promptText?.trim()) {
    throw new Error('Please upload a PDF, scanned images, or paste question text.');
  }

  const countInstruction = params.countHint ? `Extract or synthesize up to ${params.countHint} questions.` : 'Extract all complete MCQ questions present.';

  const systemInstruction = `You are the Pariksha CBT Question Digitization & Bilingual Structuring Engine for Indian competitive exams (SSC CGL, Railway RRB NTPC, Group D, BSSC, Banking).
Rules:
1. ${countInstruction}
2. Every question MUST be clean Unicode text with both English (question_en, option_a_en..option_d_en) and Hindi Devanagari (question_hi, option_a_hi..option_d_hi) translations unless empty input prevents it.
3. Classify subject_name into one of: "Quantitative Aptitude", "Reasoning & Logic", "General Studies", "General Science", "English Comprehension".
4. Identify topic_name, difficulty ("easy"|"medium"|"hard"), correct_answer ("A"|"B"|"C"|"D"), brief explanation_en & explanation_hi, and set has_diagram=true with diagram_description if the question depends on a figure/chart.
5. Tag pyq_exam="${params.examHint || 'SSC CGL'}" and pyq_year="${params.yearHint || '2023'}"${params.shiftHint ? ` and pyq_shift="${params.shiftHint}"` : ''}.
6. Output strictly valid JSON matching the schema.`;

  const userPrompt = params.promptText?.trim()
    ? `${systemInstruction}\n\nINPUT MATERIAL / REQUEST:\n${params.promptText}`
    : `${systemInstruction}\n\nPlease perform deep OCR extraction from the attached question paper PDF/images and output complete bilingual MCQs.`;

  parts.push({ text: userPrompt });

  let response;
  try {
    response = await callGeminiWithRetry((modelName) =>
      ai.models.generateContent({
        model: modelName,
        contents: [{ role: 'user', parts }],
        config: {
          ...(modelName === GEMINI_MODEL ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              questions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    question_en: { type: Type.STRING },
                    question_hi: { type: Type.STRING },
                    option_a_en: { type: Type.STRING },
                    option_a_hi: { type: Type.STRING },
                    option_b_en: { type: Type.STRING },
                    option_b_hi: { type: Type.STRING },
                    option_c_en: { type: Type.STRING },
                    option_c_hi: { type: Type.STRING },
                    option_d_en: { type: Type.STRING },
                    option_d_hi: { type: Type.STRING },
                    correct_answer: { type: Type.STRING },
                    subject_name: { type: Type.STRING },
                    topic_name: { type: Type.STRING },
                    difficulty: { type: Type.STRING },
                    explanation_en: { type: Type.STRING },
                    explanation_hi: { type: Type.STRING },
                    pyq_exam: { type: Type.STRING },
                    pyq_year: { type: Type.STRING },
                    pyq_shift: { type: Type.STRING },
                    has_diagram: { type: Type.BOOLEAN },
                    diagram_description: { type: Type.STRING },
                    marks: { type: Type.NUMBER },
                    negative_marks: { type: Type.NUMBER },
                  },
                  required: ['question_en', 'option_a_en', 'option_b_en', 'option_c_en', 'option_d_en', 'correct_answer', 'subject_name'],
                },
              },
            },
            required: ['questions'],
          },
        },
      })
    );
  } catch (err: any) {
    throw new Error(formatReadableGeminiError(err));
  }

  const list = safeParseQuestionsJson(response.text || '{}');
  return list.map((q: any) => ({
    ...q,
    question_en: q.question_en || q.question_hi || '',
    question_hi: q.question_hi || '',
    option_a_en: q.option_a_en || q.option_a_hi || 'Option A',
    option_b_en: q.option_b_en || q.option_b_hi || 'Option B',
    option_c_en: q.option_c_en || q.option_c_hi || 'Option C',
    option_d_en: q.option_d_en || q.option_d_hi || 'Option D',
    correct_answer:
      normalizeAnswerLetter(q.correct_answer, {
        a: q.option_a_en,
        b: q.option_b_en,
        c: q.option_c_en,
        d: q.option_d_en,
        aHi: q.option_a_hi,
        bHi: q.option_b_hi,
        cHi: q.option_c_hi,
        dHi: q.option_d_hi,
      }) || 'A',
    difficulty: ['easy', 'medium', 'hard'].includes(String(q.difficulty || '').toLowerCase())
      ? String(q.difficulty).toLowerCase()
      : 'medium',
    explanation: q.explanation_en || q.explanation || '',
    marks: Number(q.marks) || 2,
    negative_marks: Number(q.negative_marks ?? 0.5),
  }));
}

async function parsePromptPlanWithGemini(prompt: string): Promise<{
  exam_name: string;
  total_questions: number;
  buckets: Array<{ exam_category: string; subject_name: string; count: number }>;
}> {
  const ai = getGeminiClient();
  if (!ai) {
    // Deterministic fallback parser
    const numMatch = prompt.match(/(\d+)\s*(?:q|qs|question|questions)/i);
    const total = numMatch ? Math.min(100, Math.max(5, parseInt(numMatch[1], 10))) : 25;
    return {
      exam_name: prompt.slice(0, 70),
      total_questions: total,
      buckets: [{ exam_category: 'SSC CGL', subject_name: 'General Studies', count: total }],
    };
  }

  const res = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: `Parse this CBT exam creation prompt into a clean exam title and section buckets.
Prompt: "${prompt}"
Allowed subject_name values: "Quantitative Aptitude", "Reasoning & Logic", "General Studies", "General Science", "English Comprehension".
Common exam_category values: "SSC CGL", "SSC CHSL", "Railway RRB NTPC", "Railway Group D", "BSSC CGL", "Banking IBPS PO".
Make sure the sum of bucket counts equals total_questions (between 5 and 100, default 25 if unspecified).`,
          },
        ],
      },
    ],
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          exam_name: { type: Type.STRING },
          total_questions: { type: Type.NUMBER },
          buckets: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                exam_category: { type: Type.STRING },
                subject_name: { type: Type.STRING },
                count: { type: Type.NUMBER },
              },
              required: ['exam_category', 'subject_name', 'count'],
            },
          },
        },
        required: ['exam_name', 'total_questions', 'buckets'],
      },
    },
  });

  const data = JSON.parse(res.text || '{}');
  return {
    exam_name: data.exam_name || 'AI Composed CBT Examination',
    total_questions: Math.max(1, Number(data.total_questions) || 25),
    buckets: Array.isArray(data.buckets) && data.buckets.length > 0
      ? data.buckets
      : [{ exam_category: 'SSC CGL', subject_name: 'General Studies', count: 25 }],
  };
}

// ---------------------------------------------------------------------------
// Express App Setup & Routes
// ---------------------------------------------------------------------------
async function isBlockedIp(ip: string): Promise<boolean> {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const norm = ip.toLowerCase();
    if (norm === '::1' || norm === '::' || norm.startsWith('fc') || norm.startsWith('fd') || norm.startsWith('fe80') || norm.startsWith('::ffff:')) {
      if (norm.startsWith('::ffff:')) {
        return isBlockedIp(norm.replace('::ffff:', ''));
      }
      return true;
    }
    return false;
  }
  return true;
}

async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only HTTP/HTTPS image URLs are allowed');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Blocked internal hostname');
  }
  if (net.isIP(host)) {
    if (await isBlockedIp(host)) throw new Error('Blocked private IP address');
    return parsed;
  }
  const resolved = await dns.lookup(host, { all: true });
  if (!resolved || resolved.length === 0) {
    throw new Error('Could not resolve host');
  }
  for (const entry of resolved) {
    if (await isBlockedIp(entry.address)) {
      throw new Error('Blocked private or loopback target');
    }
  }
  return parsed;
}

async function verifyFirebaseIdToken(idToken: string): Promise<{ uid: string; email: string; emailVerified: boolean; name?: string } | null> {
  if (!idToken || !firebaseCfg.apiKey) return null;
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseCfg.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(6000),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as any;
    const u = Array.isArray(data?.users) ? data.users[0] : null;
    if (!u?.email || !u?.localId) return null;
    return {
      uid: String(u.localId),
      email: String(u.email).trim().toLowerCase(),
      emailVerified: Boolean(u.emailVerified),
      name: u.displayName ? String(u.displayName) : undefined,
    };
  } catch {
    return null;
  }
}

async function verifyGoogleAccessToken(accessToken: string): Promise<{ email: string; emailVerified: boolean; name?: string } | null> {
  if (!accessToken) return null;
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as any;
    if (!data?.email) return null;
    return {
      email: String(data.email).trim().toLowerCase(),
      emailVerified: Boolean(data.email_verified),
      name: data.name ? String(data.name) : undefined,
    };
  } catch {
    return null;
  }
}

const authRateBuckets = new Map<string, number[]>();
function createAuthRateLimiter(maxRequests = 25, windowMs = 10 * 60 * 1000) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${req.path}:${ip}`;
    const now = Date.now();
    const recent = (authRateBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
    if (recent.length >= maxRequests) {
      res.status(429).json({ error: 'Too many authentication attempts. Please wait a few minutes and try again.' });
      return;
    }
    recent.push(now);
    authRateBuckets.set(key, recent);
    next();
  };
}
const authRateLimiter = createAuthRateLimiter();
const syncRateLimiter = createAuthRateLimiter(120, 10 * 60 * 1000);

async function createApp() {
  await initDatabase();

  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));
  app.use('/uploads', express.static(UPLOADS_DIR, { dotfiles: 'deny' }));

  const ALLOWED_IMAGE_EXTS: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif',
  };

  // Multer Uploader (strict image allowlist to prevent HTML/SVG XSS uploads)
  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    filename: (_req, file, cb) => {
      const safeExt = ALLOWED_IMAGE_EXTS[(file.mimetype || '').toLowerCase()] || '.png';
      cb(null, `upload_${Date.now()}_${crypto.randomBytes(6).toString('hex')}${safeExt}`);
    },
  });
  const upload = multer({
    storage,
    limits: { fileSize: 15 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const mime = (file.mimetype || '').toLowerCase();
      const ext = path.extname(file.originalname || '').toLowerCase();
      const validExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
      if (ALLOWED_IMAGE_EXTS[mime] && (!ext || validExts.has(ext))) {
        cb(null, true);
      } else {
        cb(new Error('Only PNG, JPG, JPEG, WEBP, and GIF image files are allowed.'));
      }
    },
  });

  // -------------------- UPLOADS & IMAGE PROXY --------------------
  app.post('/api/uploads', requireAuth, (req, res) => {
    upload.single('file')(req, res, (err: any) => {
      if (err) {
        res.status(400).json({ error: err.message || 'Invalid image upload' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'No file uploaded' });
        return;
      }
      const url = `/uploads/${req.file.filename}`;
      res.json({
        success: true,
        url,
        directUrl: url,
        filename: req.file.filename,
      });
    });
  });

  app.get('/api/image-proxy', async (req, res) => {
    const rawUrl = String(req.query.url || '').trim();
    if (!rawUrl || (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://'))) {
      res.status(400).json({ error: 'Invalid URL' });
      return;
    }
    try {
      let currentUrl = rawUrl;
      let upstream: globalThis.Response | null = null;
      const MAX_REDIRECTS = 4;

      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const safeUrl = await assertSafeExternalUrl(currentUrl);
        upstream = await fetch(safeUrl.toString(), {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          },
          redirect: 'manual',
          signal: AbortSignal.timeout(8000),
        });

        if (upstream.status >= 300 && upstream.status < 400) {
          const loc = upstream.headers.get('location');
          if (!loc || hop === MAX_REDIRECTS) {
            res.status(400).send('Invalid or too many redirects');
            return;
          }
          currentUrl = new URL(loc, safeUrl.toString()).toString();
          continue;
        }
        break;
      }

      if (!upstream || !upstream.ok) {
        res.status(upstream?.status || 502).send('Failed to fetch upstream image');
        return;
      }
      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      if (!contentType.startsWith('image/') || contentType.includes('svg')) {
        res.status(415).send('Upstream response is not a safe image');
        return;
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.length > 10 * 1024 * 1024) {
        res.status(413).send('Image too large');
        return;
      }
      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(buf);
    } catch {
      res.status(502).send('Image proxy fetch error or blocked target');
    }
  });

  // -------------------- AUTH & RECOVERY --------------------
  app.get('/api/auth/registration-config', (_req, res) => {
    const candidateSenders = getOrderedCandidateSenders();
    const smtpUser = (getSetting('smtp_user', '') || process.env.SMTP_USER || '').trim().toLowerCase();
    const smtpPass = normalizeAppPassword(getSetting('smtp_pass', '') || process.env.SMTP_PASS || '');
    const poolRow = smtpUser
      ? dbGet<any>('SELECT status, is_enabled FROM email_senders WHERE LOWER(email) = LOWER(?)', [smtpUser])
      : null;
    const legacyConfigured =
      Boolean(smtpUser && smtpPass) &&
      (!poolRow || (poolRow.is_enabled === 1 && poolRow.status === 'active'));
    const totalSenders = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM email_senders')?.c || 0;
    const authErrorSender = dbGet<any>("SELECT id FROM email_senders WHERE status = 'auth_error' LIMIT 1");
    res.json({
      allow_student_registration: getSetting('allow_student_registration', 'true') !== 'false',
      student_reg_otp_enabled: getSetting('student_reg_otp_enabled', 'true') !== 'false',
      quick_4field_reg_enabled: getSetting('quick_4field_reg_enabled', 'false') === 'true',
      student_approval_required: getSetting('student_approval_required', 'true') !== 'false',
      email_otp_delivery_configured: candidateSenders.length > 0 || legacyConfigured,
      has_auth_error: Boolean(authErrorSender && candidateSenders.length === 0),
      total_senders: totalSenders,
    });
  });

  app.post('/api/auth/firebase-sync', syncRateLimiter, async (req, res) => {
    try {
      const { uid, email, name, role: requestedRole, mobile, roll_number, email_verified, password, idToken } = req.body || {};
      if (!email || !idToken) {
        res.status(400).json({ error: 'Email and Firebase ID token are required' });
        return;
      }

      const verified = await verifyFirebaseIdToken(String(idToken));
      const cleanEmail = String(email).trim().toLowerCase();
      if (!verified || verified.email !== cleanEmail || (uid && verified.uid !== String(uid))) {
        res.status(401).json({ error: 'Invalid or expired Firebase authentication token.' });
        return;
      }

      const isAdminAllowed = isApprovedAdminEmail(cleanEmail);
      const existing = dbGet<any>('SELECT * FROM users WHERE LOWER(email) = ?', [cleanEmail]);
      const now = new Date().toISOString();

      if (!existing && !isAdminAllowed && getSetting('allow_student_registration', 'true') === 'false') {
        res.status(403).json({ error: 'New student self-registration is currently disabled by the administrator.' });
        return;
      }

      if (requestedRole === 'admin' && !isAdminAllowed) {
        res.status(403).json({
          error:
            'Admin login denied: Ye email Admin Panel ke liye authorized nahi hai. Sirf approved administrator accounts hi login kar sakte hain.',
        });
        return;
      }

      let userRecord: any;
      if (existing) {
        const finalRole: 'admin' | 'student' = isAdminAllowed ? 'admin' : 'student';
        const verifiedVal = verified.emailVerified || email_verified === true ? 1 : existing.email_verified;
        dbRun(
          `UPDATE users SET
            name = COALESCE(NULLIF(?, ''), name),
            mobile = COALESCE(NULLIF(?, ''), mobile),
            role = ?,
            email_verified = ?,
            password_hash = COALESCE(?, password_hash),
            updated_at = ?
          WHERE id = ?`,
          [
            name || verified.name || '',
            mobile || '',
            finalRole,
            verifiedVal,
            password ? hashPassword(String(password)) : null,
            now,
            existing.id,
          ]
        );
        userRecord = dbGet('SELECT * FROM users WHERE id = ?', [existing.id]);
      } else {
        const finalRole: 'admin' | 'student' = isAdminAllowed ? 'admin' : 'student';
        const newId = verified.uid || makeId('usr');
        const generatedRoll =
          roll_number ||
          (finalRole === 'admin'
            ? `ADMIN-${Date.now().toString().slice(-4)}`
            : `ROLL-${Date.now().toString().slice(-6)}`);

        dbRun(
          `INSERT INTO users (id, name, email, mobile, roll_number, password_hash, role, status, admit_card_enabled, email_verified, entry_token, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?, ?)`,
          [
            newId,
            name || verified.name || cleanEmail.split('@')[0],
            cleanEmail,
            mobile || '',
            generatedRoll,
            password ? hashPassword(String(password)) : null,
            finalRole,
            verified.emailVerified || email_verified !== false ? 1 : 0,
            `GATE-${generatedRoll.replace(/[^0-9]/g, '').slice(-6) || '100001'}`,
            now,
            now,
          ]
        );
        userRecord = dbGet('SELECT * FROM users WHERE id = ?', [newId]);
      }

      persistDbImmediate();
      const token = signToken({
        id: userRecord.id,
        email: userRecord.email,
        role: userRecord.role,
        name: userRecord.name,
      });

      res.json({ user: sanitizeUser(userRecord), token });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Firebase sync failed' });
    }
  });

  app.post('/api/auth/login', authRateLimiter, (req, res) => {
    try {
      const { identifier, email, password, role } = req.body || {};
      const cleanId = String(identifier || email || '').trim();
      const pass = String(password || '');

      if (!cleanId || !pass) {
        res.status(400).json({ error: 'Identifier and password are required' });
        return;
      }

      const user = dbGet<any>(
        'SELECT * FROM users WHERE LOWER(email) = LOWER(?) OR LOWER(roll_number) = LOWER(?)',
        [cleanId, cleanId]
      );

      if (role === 'admin') {
        const emailToCheck = user?.email || cleanId;
        if (!isApprovedAdminEmail(emailToCheck)) {
          res.status(403).json({
            error:
              'Admin login denied: Ye email Admin Panel ke liye authorized nahi hai. Sirf approved administrator accounts hi login kar sakte hain.',
          });
          return;
        }
      }

      if (!user) {
        if (role === 'admin' && isApprovedAdminEmail(cleanId)) {
          res.status(401).json({
            error:
              'Approved admin email mil gaya hai, lekin is account par password set nahi hai. "Sign In with Authorized Google Account" button se direct login karein (ya Admin Panel me iska password set karwayein).',
          });
          return;
        }
        res.status(401).json({
          error: 'No account found with this Email or Roll Number. Please register first under "New Registration" or use "Continue with Google".',
        });
        return;
      }

      const effectiveRole: 'admin' | 'student' = isApprovedAdminEmail(user.email) ? 'admin' : 'student';
      if (role === 'admin' && effectiveRole !== 'admin') {
        res.status(403).json({
          error:
            'Admin login denied: Ye email Admin Panel ke liye authorized nahi hai. Sirf approved administrator accounts hi login kar sakte hain.',
        });
        return;
      }

      if (user.status === 'inactive') {
        res.status(403).json({ error: 'Your account has been deactivated by the administrator.' });
        return;
      }

      if (user.status === 'pending' && effectiveRole !== 'admin') {
        res.status(403).json({
          error: 'Your profile is awaiting approval from the examination center. Please try again once approved.',
        });
        return;
      }

      if (user.password_hash && !verifyPassword(pass, user.password_hash)) {
        res.status(401).json({ error: 'Incorrect password. Please check your password or use "Forgot Password?".' });
        return;
      }

      if (!user.password_hash) {
        res.status(401).json({
          error: 'This Google account does not have a password set yet. Please click "Continue with Google" or use "Forgot Password?" to create a password.',
        });
        return;
      }

      if (user.role !== effectiveRole) {
        dbRun('UPDATE users SET role = ?, updated_at = ? WHERE id = ?', [
          effectiveRole,
          new Date().toISOString(),
          user.id,
        ]);
        persistDbImmediate();
        user.role = effectiveRole;
      }

      const token = signToken({
        id: user.id,
        email: user.email,
        role: effectiveRole,
        name: user.name,
      });

      res.json({ user: sanitizeUser({ ...user, role: effectiveRole }), token });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Login failed' });
    }
  });

  const hashRegOtp = (email: string, otp: string): string => {
    return crypto
      .createHmac('sha256', SESSION_SECRET)
      .update(`${email.trim().toLowerCase()}:${otp.trim()}`)
      .digest('hex');
  };

  const maskEmailAddress = (email: string): string => {
    const parts = email.split('@');
    const local = parts[0] || '';
    const domain = parts[1] || 'gmail.com';
    const prefix = local.slice(0, Math.min(2, local.length));
    return `${prefix}***@${domain}`;
  };

  const generateUniqueRollNumber = (): string => {
    for (let i = 0; i < 10; i++) {
      const candidate = `ROLL-${crypto.randomInt(100000, 1000000)}`;
      const exists = dbGet('SELECT id FROM users WHERE roll_number = ?', [candidate]);
      if (!exists) return candidate;
    }
    return `ROLL-${Date.now().toString().slice(-6)}`;
  };

  app.post('/api/auth/register/send-otp', authRateLimiter, async (req, res) => {
    try {
      if (getSetting('allow_student_registration', 'true') === 'false') {
        res.status(403).json({ error: 'New student self-registration is currently disabled by the administrator.' });
        return;
      }

      const { name, email, mobile, password, googleToken } = req.body || {};
      const cleanName = String(name || '').trim();
      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanMobile = String(mobile || '').trim();
      const pass = String(password || '');

      if (cleanName.length < 2 || cleanName.length > 120) {
        res.status(400).json({ error: 'Please enter your valid full name (at least 2 characters).' });
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'Please enter a valid Gmail or email address.' });
        return;
      }
      if (pass.length < 6 || pass.length > 128) {
        res.status(400).json({ error: 'Password must be between 6 and 128 characters.' });
        return;
      }

      const existing = dbGet<any>('SELECT id FROM users WHERE LOWER(email) = LOWER(?)', [cleanEmail]);
      if (existing) {
        res.status(409).json({
          error: 'This email is already registered. Please sign in from the "Candidate Login" tab or reset your password.',
        });
        return;
      }

      const otpCode = String(crypto.randomInt(100000, 1000000));
      const otpHash = hashRegOtp(cleanEmail, otpCode);
      const passHash = hashPassword(pass);
      const expiresAt = Date.now() + 10 * 60 * 1000;
      const now = new Date().toISOString();

      dbRun('UPDATE registration_otps SET used = 1 WHERE LOWER(email) = LOWER(?) AND used = 0', [cleanEmail]);
      dbRun(
        `INSERT INTO registration_otps (id, email, name, mobile, password_hash, otp_hash, attempts, expires_at, used, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?)`,
        [makeId('rotp'), cleanEmail, cleanName, cleanMobile, passHash, otpHash, expiresAt, now]
      );
      persistDbImmediate();

      const safeDisplayName = cleanName.replace(/[<>&"]/g, '');
      const html = `
        <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; background: #ffffff;">
          <div style="background: #0f172a; color: #ffffff; padding: 20px 24px;">
            <h2 style="margin: 0; font-size: 18px;">BEGUSARAI DIGITAL CENTER • Pariksha CBT</h2>
            <p style="margin: 4px 0 0; font-size: 12px; color: #94a3b8;">Candidate Registration Email Verification OTP</p>
          </div>
          <div style="padding: 24px; color: #1e293b;">
            <p style="margin-top: 0; font-size: 14px;">Dear <strong>${safeDisplayName}</strong>,</p>
            <p style="font-size: 13px; line-height: 1.6; color: #475569;">
              Enter this 6-digit verification OTP on the Registration screen to verify your email and activate your CBT Student account:
            </p>
            <div style="margin: 20px 0; padding: 16px; background: #eff6ff; border: 2px dashed #3b82f6; border-radius: 10px; text-align: center;">
              <span style="font-family: monospace; font-size: 30px; font-weight: 800; letter-spacing: 6px; color: #1d4ed8;">${otpCode}</span>
            </div>
            <p style="font-size: 12px; color: #64748b;">
              This OTP is valid for 10 minutes. Do not share this code with anyone.
            </p>
          </div>
        </div>
      `;

      const mailRes = await dispatchEmail({
        to: cleanEmail,
        subject: 'Begusarai Digital Center • Registration Verification OTP',
        html,
        googleToken: typeof googleToken === 'string' ? googleToken : undefined,
      });

      if (!mailRes.sent) {
        res.status(400).json({
          error:
            mailRes.method === 'limit_reached'
              ? 'Email verification limit is reached right now. Please continue with Google below or try again later.'
              : 'Email verification is temporarily unavailable. Please continue with Google below or contact the examination center.',
        });
        return;
      }

      const masked = maskEmailAddress(cleanEmail);
      res.json({
        sent: true,
        otp_required: true,
        email: cleanEmail,
        masked_email: masked,
        expires_in_seconds: 600,
        message: `6-digit verification OTP has been sent to ${masked}. Enter the OTP below to complete registration.`,
      });
    } catch (err: any) {
      console.error('[Registration Send OTP Error]', err);
      res.status(500).json({ error: err?.message || 'Failed to send registration OTP' });
    }
  });

  app.post('/api/auth/register/verify-otp', authRateLimiter, (req, res) => {
    try {
      if (getSetting('allow_student_registration', 'true') === 'false') {
        res.status(403).json({ error: 'New student self-registration is currently disabled by the administrator.' });
        return;
      }

      const { email, otp } = req.body || {};
      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanOtp = String(otp || '').trim();

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'Valid email address is required.' });
        return;
      }
      if (!/^\d{6}$/.test(cleanOtp)) {
        res.status(400).json({ error: 'Please enter a valid 6-digit numeric OTP code.' });
        return;
      }

      const otpRow = dbGet<any>(
        'SELECT * FROM registration_otps WHERE LOWER(email) = LOWER(?) AND used = 0 ORDER BY created_at DESC LIMIT 1',
        [cleanEmail]
      );
      if (!otpRow || Date.now() > Number(otpRow.expires_at)) {
        res.status(400).json({ error: 'OTP has expired or was not found. Please request a new OTP.' });
        return;
      }

      const attempts = Number(otpRow.attempts || 0);
      if (attempts >= 5) {
        dbRun('UPDATE registration_otps SET used = 1 WHERE id = ?', [otpRow.id]);
        persistDbImmediate();
        res.status(429).json({ error: 'Too many incorrect OTP attempts. Please request a new OTP.' });
        return;
      }

      const expectedHex = String(otpRow.otp_hash || '');
      const actualHex = hashRegOtp(cleanEmail, cleanOtp);
      const isMatch =
        expectedHex.length === actualHex.length &&
        crypto.timingSafeEqual(Buffer.from(expectedHex, 'hex'), Buffer.from(actualHex, 'hex'));

      if (!isMatch) {
        const nextAttempts = attempts + 1;
        dbRun('UPDATE registration_otps SET attempts = ?, used = ? WHERE id = ?', [
          nextAttempts,
          nextAttempts >= 5 ? 1 : 0,
          otpRow.id,
        ]);
        persistDbImmediate();
        const left = Math.max(0, 5 - nextAttempts);
        res.status(400).json({
          error:
            left > 0
              ? `Invalid OTP code. Please check your email inbox/spam (${left} attempt${left === 1 ? '' : 's'} remaining).`
              : 'Invalid OTP code. Maximum attempts reached — please request a new OTP.',
        });
        return;
      }

      const existing = dbGet<any>('SELECT id FROM users WHERE LOWER(email) = LOWER(?)', [cleanEmail]);
      if (existing) {
        dbRun('UPDATE registration_otps SET used = 1 WHERE id = ?', [otpRow.id]);
        persistDbImmediate();
        res.status(409).json({
          error: 'This email is already registered. Please sign in from the Candidate Login tab.',
        });
        return;
      }

      const now = new Date().toISOString();
      const newId = makeId('usr');
      const roll = generateUniqueRollNumber();
      const gateToken = `GATE-${roll.replace(/[^0-9]/g, '').slice(-6) || '100001'}`;

      db.run('BEGIN TRANSACTION;');
      try {
        db.run('UPDATE registration_otps SET used = 1 WHERE LOWER(email) = LOWER(?)', [cleanEmail]);
        db.run(
          `INSERT INTO users (id, name, email, mobile, roll_number, password_hash, role, status, admit_card_enabled, email_verified, entry_token, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'student', 'active', 1, 1, ?, ?, ?)`,
          [newId, otpRow.name, cleanEmail, otpRow.mobile || '', roll, otpRow.password_hash, gateToken, now, now]
        );
        db.run('COMMIT;');
      } catch (txErr) {
        try {
          db.run('ROLLBACK;');
        } catch {
          // ignore
        }
        throw txErr;
      }

      persistDbImmediate();
      const createdUser = dbGet<any>('SELECT * FROM users WHERE id = ?', [newId]);
      const token = signToken({
        id: createdUser.id,
        email: createdUser.email,
        role: createdUser.role,
        name: createdUser.name,
      });

      res.json({
        user: sanitizeUser(createdUser),
        token,
        message: 'Email verified via OTP! Your candidate account and Roll Number are now active.',
      });
    } catch (err: any) {
      console.error('[Registration Verify OTP Error]', err);
      res.status(500).json({ error: err?.message || 'OTP verification failed' });
    }
  });

  app.post('/api/auth/register/direct', authRateLimiter, (req, res) => {
    try {
      if (getSetting('allow_student_registration', 'true') === 'false') {
        res.status(403).json({ error: 'New student self-registration is currently disabled by the administrator.' });
        return;
      }
      if (getSetting('student_reg_otp_enabled', 'true') !== 'false') {
        res.status(403).json({ error: 'Email OTP verification is required to register.' });
        return;
      }

      const { name, email, mobile, password } = req.body || {};
      const cleanName = String(name || '').trim();
      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanMobile = String(mobile || '').trim();
      const pass = String(password || '');

      if (cleanName.length < 2 || cleanName.length > 120) {
        res.status(400).json({ error: 'Please enter your valid full name (at least 2 characters).' });
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'Please enter a valid email address.' });
        return;
      }
      if (pass.length < 6 || pass.length > 128) {
        res.status(400).json({ error: 'Password must be between 6 and 128 characters.' });
        return;
      }

      const existing = dbGet<any>('SELECT id FROM users WHERE LOWER(email) = LOWER(?)', [cleanEmail]);
      if (existing) {
        res.status(409).json({
          error: 'This email is already registered. Please sign in from the Candidate Login tab.',
        });
        return;
      }

      const now = new Date().toISOString();
      const newId = makeId('usr');
      const roll = generateUniqueRollNumber();
      const gateToken = `GATE-${roll.replace(/[^0-9]/g, '').slice(-6) || '100001'}`;

      dbRun(
        `INSERT INTO users (id, name, email, mobile, roll_number, password_hash, role, status, admit_card_enabled, email_verified, entry_token, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'student', 'active', 1, 1, ?, ?, ?)`,
        [newId, cleanName, cleanEmail, cleanMobile, roll, hashPassword(pass), gateToken, now, now]
      );
      persistDbImmediate();

      const createdUser = dbGet<any>('SELECT * FROM users WHERE id = ?', [newId]);
      const token = signToken({
        id: createdUser.id,
        email: createdUser.email,
        role: createdUser.role,
        name: createdUser.name,
      });

      res.json({
        user: sanitizeUser(createdUser),
        token,
        message: 'Candidate registered and activated successfully!',
      });
    } catch (err: any) {
      console.error('[Direct Registration Error]', err);
      res.status(500).json({ error: err?.message || 'Registration failed' });
    }
  });

  app.post('/api/auth/google', authRateLimiter, async (req, res) => {
    try {
      const { email, name, forceRole, idToken, googleToken, roll_number: hintRollNumber } = req.body || {};
      if (!email) {
        res.status(400).json({ error: 'Google account email missing' });
        return;
      }

      const cleanEmail = String(email).trim().toLowerCase();
      let tokenVerified = false;
      let verifiedName: string | undefined;
      let verifiedUid: string | undefined;

      if (idToken) {
        const fbVerified = await verifyFirebaseIdToken(String(idToken));
        if (fbVerified && fbVerified.email === cleanEmail) {
          tokenVerified = true;
          verifiedName = fbVerified.name;
          verifiedUid = fbVerified.uid;
        }
      }
      if (!tokenVerified && googleToken) {
        const gVerified = await verifyGoogleAccessToken(String(googleToken));
        if (gVerified && gVerified.email === cleanEmail) {
          tokenVerified = true;
          verifiedName = gVerified.name;
        }
      }

      if (!tokenVerified) {
        res.status(401).json({ error: 'Google sign-in token verification failed. Please sign in again.' });
        return;
      }

      const isAdminAllowed = isApprovedAdminEmail(cleanEmail);
      let user = dbGet<any>('SELECT * FROM users WHERE LOWER(email) = ?', [cleanEmail]);
      const now = new Date().toISOString();

      if (forceRole === 'admin' && !isAdminAllowed) {
        res.status(403).json({
          error:
            'Admin login denied: Ye Google account Admin Panel ke liye approved nahi hai. Sirf authorized administrator accounts hi login kar sakte hain.',
        });
        return;
      }

      if (user && user.status === 'inactive') {
        res.status(403).json({ error: 'Your account has been deactivated by the administrator.' });
        return;
      }

      if (user && user.status === 'pending' && !isAdminAllowed) {
        res.status(403).json({
          error: 'Your profile is awaiting approval from the examination center. Please try again once approved.',
        });
        return;
      }

      if (!user) {
        if (!isAdminAllowed && getSetting('allow_student_registration', 'true') === 'false') {
          res.status(403).json({ error: 'New student registration is currently disabled by the administrator.' });
          return;
        }
        const assignedRole: 'admin' | 'student' = isAdminAllowed ? 'admin' : 'student';
        const uidTaken = verifiedUid ? dbGet<any>('SELECT id FROM users WHERE id = ?', [verifiedUid]) : null;
        const newId = verifiedUid && !uidTaken ? verifiedUid : makeId('usr');
        const cleanHintRoll = typeof hintRollNumber === 'string' ? hintRollNumber.trim() : '';
        const hintRollTaken = cleanHintRoll
          ? dbGet<any>('SELECT id FROM users WHERE roll_number = ?', [cleanHintRoll])
          : null;
        const roll =
          cleanHintRoll && !hintRollTaken
            ? cleanHintRoll
            : assignedRole === 'admin'
            ? `ADMIN-${Date.now().toString().slice(-4)}`
            : generateUniqueRollNumber();
        dbRun(
          `INSERT INTO users (id, name, email, roll_number, role, status, admit_card_enabled, email_verified, entry_token, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'active', 1, 1, ?, ?, ?)`,
          [newId, name || verifiedName || cleanEmail.split('@')[0], cleanEmail, roll, assignedRole, `GATE-${roll.replace(/[^0-9]/g, '').slice(-6) || '100001'}`, now, now]
        );
        user = dbGet('SELECT * FROM users WHERE id = ?', [newId]);
      } else {
        const expectedRole: 'admin' | 'student' = isAdminAllowed ? 'admin' : 'student';
        if (user.role !== expectedRole) {
          dbRun('UPDATE users SET role = ?, email_verified = 1, updated_at = ? WHERE id = ?', [
            expectedRole,
            now,
            user.id,
          ]);
          user = dbGet('SELECT * FROM users WHERE id = ?', [user.id]);
        } else {
          dbRun('UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?', [now, user.id]);
          user.email_verified = 1;
        }
      }

      persistDbImmediate();
      const token = signToken({
        id: user.id,
        email: user.email,
        role: user.role,
        name: user.name,
      });

      res.json({ user: sanitizeUser(user), token });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Google login failed' });
    }
  });

  app.get('/api/auth/session', requireAuth, (req: AuthedRequest, res) => {
    const dbUser = req.auth?.id
      ? dbGet<any>('SELECT * FROM users WHERE id = ?', [req.auth.id])
      : req.auth?.email
        ? dbGet<any>('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', [req.auth.email])
        : null;
    if (!dbUser || dbUser.status === 'inactive') {
      res.status(401).json({ error: 'Session expired or invalid token. Please log in again.' });
      return;
    }
    const resolvedRole = isApprovedAdminEmail(dbUser.email) ? 'admin' : 'student';
    res.json({
      valid: true,
      user: sanitizeUser({ ...dbUser, role: resolvedRole }),
    });
  });

  app.post('/api/auth/forgot-password/otp', authRateLimiter, async (req, res) => {
    try {
      const { identifier, googleToken } = req.body || {};
      const clean = String(identifier || '').trim();
      if (!clean) {
        res.status(400).json({ error: 'Email or Roll Number is required' });
        return;
      }
      const user = dbGet<any>(
        'SELECT * FROM users WHERE LOWER(email) = LOWER(?) OR LOWER(roll_number) = LOWER(?)',
        [clean, clean]
      );
      if (!user) {
        res.status(404).json({ error: 'No registered candidate account found with that Email or Roll Number.' });
        return;
      }

      const otpCode = String(crypto.randomInt(100000, 1000000));
      const expiresAt = Date.now() + 10 * 60 * 1000;
      dbRun('UPDATE password_otps SET used = 1 WHERE LOWER(email) = LOWER(?) AND used = 0', [user.email]);
      dbRun(
        'INSERT INTO password_otps (id, email, otp_code, expires_at, used, created_at) VALUES (?, ?, ?, ?, 0, ?)',
        [makeId('otp'), user.email, otpCode, expiresAt, new Date().toISOString()]
      );
      persistDbImmediate();

      const parts = user.email.split('@');
      const masked = `${parts[0].slice(0, 2)}***@${parts[1] || 'gmail.com'}`;

      const esc = (v: unknown) =>
        String(v ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');

      const html = `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px;">
          <h2 style="color: #0f172a; margin-top: 0;">Pariksha CBT • Password Reset OTP</h2>
          <p>Dear <strong>${esc(user.name)}</strong> (${esc(user.roll_number)}),</p>
          <p>Your 6-digit password reset code is:</p>
          <div style="font-size: 28px; font-weight: bold; letter-spacing: 6px; color: #1d4ed8; background: #eff6ff; padding: 14px; text-align: center; border-radius: 8px;">${esc(otpCode)}</div>
          <p style="font-size: 12px; color: #64748b; margin-top: 16px;">Valid for 10 minutes.</p>
        </div>
      `;

      const mailRes = await dispatchEmail({
        to: user.email,
        subject: 'Pariksha CBT - Password Reset OTP Code',
        html,
        googleToken,
      });

      if (!mailRes.sent) {
        res.status(400).json({
          error:
            mailRes.method === 'limit_reached' || mailRes.method === 'smtp_error'
              ? mailRes.message
              : 'Email delivery is not configured on the server yet. Please contact the Administrator to reset your password or configure Gmail SMTP.',
        });
        return;
      }

      res.json({
        email: user.email,
        masked_email: masked,
        message: `A 6-digit verification OTP has been sent to ${masked}.`,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to send reset OTP' });
    }
  });

  app.post('/api/auth/forgot-password/verify', authRateLimiter, (req, res) => {
    try {
      const { email, otp, new_password } = req.body || {};
      if (!email || !otp || !new_password) {
        res.status(400).json({ error: 'Email, OTP, and new password are required' });
        return;
      }
      if (String(new_password).length < 6) {
        res.status(400).json({ error: 'New password must be at least 6 characters long' });
        return;
      }
      const otpRow = dbGet<any>(
        'SELECT * FROM password_otps WHERE LOWER(email) = LOWER(?) AND otp_code = ? AND used = 0 ORDER BY created_at DESC LIMIT 1',
        [String(email).trim(), String(otp).trim()]
      );
      if (!otpRow || Date.now() > otpRow.expires_at) {
        res.status(400).json({ error: 'Invalid or expired OTP code.' });
        return;
      }
      dbRun('UPDATE password_otps SET used = 1 WHERE LOWER(email) = LOWER(?) AND used = 0', [String(email).trim()]);
      dbRun('UPDATE users SET password_hash = ?, updated_at = ? WHERE LOWER(email) = LOWER(?)', [
        hashPassword(String(new_password)),
        new Date().toISOString(),
        String(email).trim(),
      ]);
      persistDbImmediate();
      res.json({ message: 'Password reset successfully! Please log in with your new password.' });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Password verification failed' });
    }
  });

  // -------------------- STUDENT PROFILE & PORTAL --------------------
  app.get('/api/students/:id/profile', requireAuth, (req: AuthedRequest, res) => {
    const id = String(req.params.id);
    if (req.auth?.role !== 'admin' && req.auth?.id !== id) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    const profile = dbGet<any>('SELECT * FROM users WHERE id = ?', [id]);
    if (!profile) {
      res.status(404).json({ error: 'Student not found' });
      return;
    }
    const results = dbAll<any>('SELECT percentage FROM results WHERE student_id = ?', [id]);
    const totalTests = results.length;
    const avgPct = totalTests > 0 ? Number((results.reduce((a, r) => a + Number(r.percentage || 0), 0) / totalTests).toFixed(1)) : 0;
    const bestPct = totalTests > 0 ? Math.max(...results.map((r) => Number(r.percentage || 0))) : 0;
    const verif = dbGet<any>('SELECT verification_status FROM candidate_verifications WHERE student_id = ? ORDER BY verified_at DESC LIMIT 1', [id]);

    res.json({
      profile: sanitizeUser(profile),
      stats: {
        total_tests: totalTests,
        avg_percentage: avgPct,
        best_percentage: bestPct,
        verification_status: verif?.verification_status || 'pending',
      },
    });
  });

  app.put('/api/students/:id/profile', requireAuth, (req: AuthedRequest, res) => {
    const id = String(req.params.id);
    if (req.auth?.role !== 'admin' && req.auth?.id !== id) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    const user = dbGet<any>('SELECT * FROM users WHERE id = ?', [id]);
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const {
      name,
      mobile,
      dob,
      gender,
      category,
      guardian_name,
      address,
      qualification,
      target_exam,
      current_password,
      new_password,
    } = req.body || {};

    if (new_password) {
      if (user.password_hash && current_password && !verifyPassword(String(current_password), user.password_hash)) {
        res.status(400).json({ error: 'Current password is incorrect' });
        return;
      }
      dbRun('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(String(new_password)), id]);
    }

    dbRun(
      `UPDATE users SET
        name = COALESCE(NULLIF(?, ''), name),
        mobile = ?,
        dob = ?,
        gender = ?,
        category = ?,
        guardian_name = ?,
        address = ?,
        qualification = ?,
        target_exam = ?,
        updated_at = ?
      WHERE id = ?`,
      [
        name || '',
        mobile ?? user.mobile ?? '',
        dob ?? user.dob ?? '',
        gender ?? user.gender ?? 'Male',
        category ?? user.category ?? 'General',
        guardian_name ?? user.guardian_name ?? '',
        address ?? user.address ?? '',
        qualification ?? user.qualification ?? '',
        target_exam ?? user.target_exam ?? '',
        new Date().toISOString(),
        id,
      ]
    );

    persistDbImmediate();
    const updated = dbGet('SELECT * FROM users WHERE id = ?', [id]);
    res.json({ user: sanitizeUser(updated), message: 'Profile updated successfully' });
  });

  app.get('/api/students/:id/results', requireAuth, (req: AuthedRequest, res) => {
    const studentId = String(req.params.id);
    if (req.auth?.role !== 'admin' && req.auth?.id !== studentId) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    const rows = dbAll<any>(
      `SELECT r.*, e.name as exam_name, e.total_marks as exam_total_marks, u.name as student_name, u.roll_number, u.email as student_email, u.mobile as student_mobile
       FROM results r
       LEFT JOIN exams e ON r.exam_id = e.id
       LEFT JOIN users u ON r.student_id = u.id
       WHERE r.student_id = ?
       ORDER BY r.created_at DESC`,
      [studentId]
    );
    res.json(rows);
  });

  // -------------------- EXAMS ENDPOINTS --------------------
  app.get('/api/exams', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const localActiveExamCount =
        dbGet<{ c: number }>("SELECT COUNT(*) as c FROM exams WHERE status IN ('live', 'scheduled') AND is_active != 0")?.c || 0;
      if (localActiveExamCount <= 1) {
        await autoBootstrapExamsFromFirestore();
      }
    } catch {
      // never fail /api/exams if remote Firestore is unreachable
    }
    promoteDueScheduledExams();
    const isAdminCaller = req.auth?.role === 'admin';
    const useStudentView = !isAdminCaller || String(req.query.role || '') === 'student';
    const studentId = isAdminCaller && req.query.student_id ? String(req.query.student_id) : req.auth!.id;
    const accessMode = getSetting('exam_access_mode', 'custom_or_open');
    const globalCalcEnabled = getSetting('student_calculator_enabled', 'true') !== 'false';

    let exams = dbAll<any>(
      `SELECT e.*, s.name as subject_name,
        (SELECT COUNT(*) FROM exam_questions eq WHERE eq.exam_id = e.id) as assigned_question_count,
        (SELECT COUNT(*) FROM exam_attempts ea WHERE ea.exam_id = e.id) as attempt_count
       FROM exams e
       LEFT JOIN subjects s ON e.subject_id = s.id
       ORDER BY e.created_at DESC`
    );

    if (useStudentView) {
      const student = studentId ? dbGet<any>('SELECT * FROM users WHERE id = ?', [studentId]) : null;
      const assignedExamId = student?.assigned_exam_id || null;

      if (accessMode === 'strict_assigned') {
        exams = assignedExamId ? exams.filter((e) => e.id === assignedExamId) : [];
      } else if (assignedExamId) {
        exams = exams.filter((e) => e.id === assignedExamId);
      }

      exams = exams.filter((e) => e.status !== 'draft' && e.status !== 'inactive' && e.is_active !== 0);

      exams = exams.map((e) => {
        const attempts = studentId
          ? dbAll<any>(
              'SELECT * FROM exam_attempts WHERE exam_id = ? AND student_id = ? ORDER BY created_at DESC',
              [e.id, studentId]
            )
          : [];
        const activeAttempt = attempts.find((a) => a.status === 'in_progress');
        const completedCount = attempts.filter((a) => a.status === 'completed').length;
        const latestAttempt = activeAttempt || attempts[0];
        const allowReattempt = e.allow_reattempt !== 0;
        const maxAtt = Number(e.max_attempts || 0);
        const canReattempt = allowReattempt && (maxAtt === 0 || completedCount < maxAtt);
        const verif = studentId
          ? dbGet<any>('SELECT verification_status, seat_number FROM candidate_verifications WHERE exam_id = ? AND student_id = ?', [
              e.id,
              studentId,
            ])
          : null;

        return {
          ...e,
          total_questions: e.assigned_question_count || e.total_questions || 0,
          question_count: e.assigned_question_count || e.total_questions || 0,
          student_attempt_status: activeAttempt
            ? 'in_progress'
            : completedCount > 0
            ? 'completed'
            : 'not_started',
          student_attempt_id: latestAttempt?.id || null,
          student_attempt_count: attempts.length,
          can_reattempt: canReattempt,
          is_assigned_to_student: assignedExamId === e.id,
          seat_number: verif?.seat_number || student?.seat_number || null,
          gate_verification_status: verif?.verification_status || 'pending',
          calculator_enabled: globalCalcEnabled && e.calculator_enabled !== 0 ? 1 : 0,
        };
      });
    } else {
      exams = exams.map((e) => ({
        ...e,
        question_count: e.assigned_question_count || e.total_questions || 0,
        calculator_enabled: e.calculator_enabled !== 0 ? 1 : 0,
        global_calculator_enabled: globalCalcEnabled,
      }));
    }

    res.json(exams);
  });

  app.get('/api/exams/:id', requireAuth, (req: AuthedRequest, res) => {
    promoteDueScheduledExams();
    const id = String(req.params.id);
    const isAdminCaller = req.auth?.role === 'admin';
    const exam = dbGet<any>(
      `SELECT e.*, s.name as subject_name
       FROM exams e
       LEFT JOIN subjects s ON e.subject_id = s.id
       WHERE e.id = ?`,
      [id]
    );
    if (!exam) {
      res.status(404).json({ error: 'Exam not found' });
      return;
    }

    if (!isAdminCaller && exam.status === 'draft') {
      res.status(403).json({ error: 'This examination is not published yet.' });
      return;
    }

    // Never expose correct_answer or explanations on /api/exams/:id to non-admin users
    const questionColumns = isAdminCaller
      ? 'q.*'
      : `q.id, q.question_id_code, q.subject_id, q.topic_id, q.question_en, q.question_hi,
         q.option_a_en, q.option_a_hi, q.option_b_en, q.option_b_hi,
         q.option_c_en, q.option_c_hi, q.option_d_en, q.option_d_hi,
         q.option_a_image_url, q.option_b_image_url, q.option_c_image_url, q.option_d_image_url,
         q.image_url, q.supporting_images_json, q.has_diagram, q.difficulty, q.marks, q.negative_marks, q.language_mode`;

    const rawExamQuestions = dbAll<any>(
      `SELECT ${questionColumns}, s.name as subject_name, t.name as topic_name, eq.order_index
       FROM exam_questions eq
       JOIN questions q ON eq.question_id = q.id
       LEFT JOIN subjects s ON q.subject_id = s.id
       LEFT JOIN topics t ON q.topic_id = t.id
       WHERE eq.exam_id = ?
       ORDER BY eq.order_index ASC, q.created_at ASC`,
      [id]
    );
    const questions = rawExamQuestions.map((q) => {
      let supportingImages: string[] = [];
      try {
        if (q.supporting_images_json) {
          const arr = JSON.parse(q.supporting_images_json);
          if (Array.isArray(arr)) supportingImages = arr.filter((u) => typeof u === 'string' && u.length > 0);
        }
      } catch {
        supportingImages = [];
      }
      return { ...q, supporting_images: supportingImages };
    });

    const globalCalcEnabled = getSetting('student_calculator_enabled', 'true') !== 'false';
    res.json({
      ...exam,
      calculator_enabled: isAdminCaller
        ? exam.calculator_enabled !== 0
          ? 1
          : 0
        : globalCalcEnabled && exam.calculator_enabled !== 0
        ? 1
        : 0,
      global_calculator_enabled: globalCalcEnabled,
      assigned_question_count: questions.length,
      questions,
    });
  });

  app.post('/api/exams', requireAdmin, (req, res) => {
    try {
      const b = req.body || {};
      const id = makeId('exam');
      const now = new Date().toISOString();
      const questionIds: string[] = Array.isArray(b.question_ids) ? b.question_ids : [];
      const totalQ = questionIds.length > 0 ? questionIds.length : Number(b.total_questions || 0);
      const totalMarks = Number(b.total_marks || totalQ * (Number(b.positive_marks) || 1));

      dbRun(
        `INSERT INTO exams (
          id, name, exam_code, exam_category, exam_type, description, subject_id,
          total_questions, total_marks, passing_marks, duration_minutes, positive_marks, negative_marks,
          language_mode, difficulty_level, exam_mode, start_datetime, end_datetime, status, instructions,
          is_active, results_published, admit_card_enabled, allow_reattempt, max_attempts, require_gate_verification, calculator_enabled, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          b.name || 'Untitled CBT Exam',
          b.exam_code || `CBT-${Date.now().toString().slice(-4)}`,
          b.exam_category || 'General',
          b.exam_type || 'Mock Test',
          b.description || '',
          b.subject_id || null,
          totalQ,
          totalMarks,
          Number(b.passing_marks ?? 33),
          Number(b.duration_minutes || 60),
          Number(b.positive_marks ?? 1),
          Number(b.negative_marks ?? 0.25),
          b.language_mode || 'bilingual',
          b.difficulty_level || 'Mixed',
          b.exam_mode || 'Full Test',
          b.start_datetime || now,
          b.end_datetime || new Date(Date.now() + 30 * 86400000).toISOString(),
          b.status || 'live',
          b.instructions || 'Standard CBT instructions apply.',
          b.show_result_immediately === false || b.results_published === 0 ? 0 : 1,
          b.admit_card_enabled === 0 || b.admit_card_enabled === false ? 0 : 1,
          b.allow_reattempt === 0 || b.allow_reattempt === false ? 0 : 1,
          Number(b.max_attempts || 0),
          b.require_gate_verification ? 1 : 0,
          b.calculator_enabled === 0 || b.calculator_enabled === false ? 0 : 1,
          now,
        ]
      );

      questionIds.forEach((qId, idx) => {
        dbRun('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
          makeId('eq'),
          id,
          qId,
          idx,
        ]);
      });

      persistDbImmediate();
      const created = dbGet('SELECT * FROM exams WHERE id = ?', [id]);
      res.status(201).json(created);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to create exam' });
    }
  });

  app.put('/api/exams/:id', requireAdmin, (req, res) => {
    try {
      const id = String(req.params.id);
      const existing = dbGet<any>('SELECT * FROM exams WHERE id = ?', [id]);
      if (!existing) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      const b = req.body || {};
      const questionIds: string[] | undefined = Array.isArray(b.question_ids) ? b.question_ids : undefined;

      if (questionIds) {
        dbRun('DELETE FROM exam_questions WHERE exam_id = ?', [id]);
        questionIds.forEach((qId, idx) => {
          dbRun('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
            makeId('eq'),
            id,
            qId,
            idx,
          ]);
        });
      }

      const finalQCount = questionIds ? questionIds.length : Number(b.total_questions ?? existing.total_questions);

      dbRun(
        `UPDATE exams SET
          name = ?, description = ?, subject_id = ?, total_questions = ?, total_marks = ?,
          duration_minutes = ?, negative_marks = ?, start_datetime = ?, end_datetime = ?,
          status = ?, is_active = ?, is_locked = ?, instructions = ?, results_published = ?, allow_reattempt = ?, max_attempts = ?, calculator_enabled = ?
        WHERE id = ?`,
        [
          b.name ?? existing.name,
          b.description ?? existing.description,
          b.subject_id !== undefined ? b.subject_id : existing.subject_id,
          finalQCount,
          Number(b.total_marks ?? existing.total_marks),
          Number(b.duration_minutes ?? existing.duration_minutes),
          Number(b.negative_marks ?? existing.negative_marks),
          b.start_datetime ?? existing.start_datetime,
          b.end_datetime ?? existing.end_datetime,
          b.status ?? existing.status,
          b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active ?? 1,
          b.is_locked !== undefined ? (b.is_locked ? 1 : 0) : existing.is_locked ?? 0,
          b.instructions ?? existing.instructions,
          b.results_published !== undefined ? (b.results_published ? 1 : 0) : existing.results_published,
          b.allow_reattempt !== undefined ? (b.allow_reattempt ? 1 : 0) : existing.allow_reattempt,
          Number(b.max_attempts ?? existing.max_attempts),
          b.calculator_enabled !== undefined ? (b.calculator_enabled ? 1 : 0) : existing.calculator_enabled ?? 1,
          id,
        ]
      );

      persistDbImmediate();
      res.json(dbGet('SELECT * FROM exams WHERE id = ?', [id]));
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to update exam' });
    }
  });

  app.delete('/api/exams/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    dbRun('DELETE FROM exam_questions WHERE exam_id = ?', [id]);
    dbRun('DELETE FROM candidate_verifications WHERE exam_id = ?', [id]);
    dbRun('DELETE FROM results WHERE exam_id = ?', [id]);
    dbRun('DELETE FROM exam_attempts WHERE exam_id = ?', [id]);
    dbRun('DELETE FROM exams WHERE id = ?', [id]);
    persistDbImmediate();
    res.json({ success: true });
  });

  app.post('/api/exams/:id/auto-assign', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const exam = dbGet<any>('SELECT * FROM exams WHERE id = ?', [id]);
    if (!exam) {
      res.status(404).json({ error: 'Exam not found' });
      return;
    }
    const count = Number(req.body?.count || exam.total_questions || 25);
    const subjectId = req.body?.subject_id;
    const qs = subjectId && subjectId !== 'all'
      ? dbAll<any>('SELECT id, marks FROM questions WHERE subject_id = ? ORDER BY RANDOM() LIMIT ?', [subjectId, count])
      : dbAll<any>('SELECT id, marks FROM questions ORDER BY RANDOM() LIMIT ?', [count]);

    dbRun('DELETE FROM exam_questions WHERE exam_id = ?', [id]);
    let totalMarks = 0;
    qs.forEach((q, idx) => {
      totalMarks += Number(q.marks) || 1;
      dbRun('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
        makeId('eq'),
        id,
        q.id,
        idx,
      ]);
    });

    dbRun('UPDATE exams SET total_questions = ?, total_marks = ? WHERE id = ?', [qs.length, totalMarks, id]);
    persistDbImmediate();
    res.json({ assigned_count: qs.length, total_marks: totalMarks, question_ids: qs.map((q) => q.id) });
  });

  app.post('/api/exams/:id/publish-results', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const publishVal = req.body?.publish !== false ? 1 : 0;
    if (id === 'all') {
      dbRun('UPDATE exams SET results_published = ?', [publishVal]);
      dbRun('UPDATE results SET is_published = ?', [publishVal]);
    } else {
      dbRun('UPDATE exams SET results_published = ? WHERE id = ?', [publishVal, id]);
      dbRun('UPDATE results SET is_published = ? WHERE exam_id = ?', [publishVal, id]);
    }
    persistDbImmediate();
    res.json({
      success: true,
      published: publishVal === 1,
      message: `Results ${publishVal === 1 ? 'published to students' : 'withheld from students'}.`,
    });
  });

  app.post('/api/exams/:id/admit-card', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const enabled = req.body?.enabled !== false ? 1 : 0;
    dbRun('UPDATE exams SET admit_card_enabled = ? WHERE id = ?', [enabled, id]);
    persistDbImmediate();
    res.json({ success: true, admit_card_enabled: enabled });
  });

  app.post('/api/exams/:id/reattempt', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const allow = req.body?.allow_reattempt !== false ? 1 : 0;
    const maxAttempts = Number(req.body?.max_attempts || 0);
    dbRun('UPDATE exams SET allow_reattempt = ?, max_attempts = ? WHERE id = ?', [allow, maxAttempts, id]);
    persistDbImmediate();
    res.json({ success: true, allow_reattempt: allow, max_attempts: maxAttempts });
  });

  app.post('/api/exams/:id/calculator', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const enabled = req.body?.enabled !== false && req.body?.enabled !== 0 ? 1 : 0;
    if (id === 'all') {
      dbRun('UPDATE exams SET calculator_enabled = ?', [enabled]);
    } else {
      dbRun('UPDATE exams SET calculator_enabled = ? WHERE id = ?', [enabled, id]);
    }
    persistDbImmediate();
    res.json({ success: true, calculator_enabled: enabled });
  });

  app.post('/api/exams/:id/access-control', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const existing = dbGet<any>('SELECT * FROM exams WHERE id = ?', [id]);
    if (!existing) {
      res.status(404).json({ error: 'Exam not found' });
      return;
    }
    const b = req.body || {};
    const nextIsActive = b.is_active !== undefined ? (b.is_active === false || b.is_active === 0 ? 0 : 1) : existing.is_active ?? 1;
    const nextIsLocked = b.is_locked !== undefined ? (b.is_locked === false || b.is_locked === 0 ? 0 : 1) : existing.is_locked ?? 0;
    const nextStatus =
      b.status && ['draft', 'scheduled', 'live', 'completed'].includes(String(b.status))
        ? String(b.status)
        : existing.status;
    const nextStart = b.start_datetime !== undefined ? (b.start_datetime ? String(b.start_datetime) : null) : existing.start_datetime;
    const nextEnd = b.end_datetime !== undefined ? (b.end_datetime ? String(b.end_datetime) : null) : existing.end_datetime;

    dbRun(
      'UPDATE exams SET is_active = ?, is_locked = ?, status = ?, start_datetime = ?, end_datetime = ? WHERE id = ?',
      [nextIsActive, nextIsLocked, nextStatus, nextStart, nextEnd, id]
    );
    persistDbImmediate();
    const updated = dbGet<any>('SELECT * FROM exams WHERE id = ?', [id]);
    res.json(updated);
  });

  app.post('/api/exams/manual-save', requireAdmin, (req, res) => {
    try {
      const { exam: examPayload, questions: qList, publish_now } = req.body || {};
      if (!examPayload?.name) {
        res.status(400).json({ error: 'Exam name is required' });
        return;
      }
      const now = new Date().toISOString();
      const targetExamId = examPayload.id && dbGet('SELECT id FROM exams WHERE id = ?', [examPayload.id])
        ? examPayload.id
        : makeId('exam');
      const finalStatus = publish_now ? 'live' : examPayload.status || 'draft';

      const qIds: string[] = [];
      let totalMarks = 0;

      for (const q of qList || []) {
        const sub = findOrCreateSubject(q.subject_name, undefined, q.subject_id);
        const topId = q.topic_id || null;
        const marksVal = Number(q.marks) || 1;
        const negVal = Number(q.negative_marks) || 0;
        totalMarks += marksVal;

        const normalizedImgUrl = persistOrSanitizeBulkImageUrl(q.image_url, true);
        const normalizedOptAImg = persistOrSanitizeBulkImageUrl(q.option_a_image_url, true);
        const normalizedOptBImg = persistOrSanitizeBulkImageUrl(q.option_b_image_url, true);
        const normalizedOptCImg = persistOrSanitizeBulkImageUrl(q.option_c_image_url, true);
        const normalizedOptDImg = persistOrSanitizeBulkImageUrl(q.option_d_image_url, true);
        const normalizedSolImg = persistOrSanitizeBulkImageUrl(q.solution_image_url, true);
        const hasDiag = [normalizedImgUrl, normalizedOptAImg, normalizedOptBImg, normalizedOptCImg, normalizedOptDImg, normalizedSolImg]
          .some((val) => typeof val === 'string' && val.trim().length > 0) ? 1 : 0;

        const existingQ = q.id && !String(q.id).startsWith('temp-')
          ? dbGet<any>('SELECT id FROM questions WHERE id = ?', [q.id])
          : null;

        const finalQId = existingQ ? existingQ.id : makeId('q');
        if (existingQ) {
          dbRun(
            `UPDATE questions SET
              subject_id = ?, topic_id = ?, subtopic = ?, question_en = ?, question_hi = ?,
              option_a_en = ?, option_a_hi = ?, option_b_en = ?, option_b_hi = ?,
              option_c_en = ?, option_c_hi = ?, option_d_en = ?, option_d_hi = ?,
              option_a_image_url = ?, option_b_image_url = ?, option_c_image_url = ?, option_d_image_url = ?,
              image_url = ?, has_diagram = ?, correct_answer = ?, difficulty = ?, marks = ?, negative_marks = ?,
              explanation = ?, explanation_en = ?, explanation_hi = ?, language_mode = ?
            WHERE id = ?`,
            [
              sub.id, topId, q.subtopic || null, q.question_en || q.question_hi || 'Question', q.question_hi || '',
              q.option_a_en || '', q.option_a_hi || '', q.option_b_en || '', q.option_b_hi || '',
              q.option_c_en || '', q.option_c_hi || '', q.option_d_en || '', q.option_d_hi || '',
              normalizedOptAImg, normalizedOptBImg, normalizedOptCImg, normalizedOptDImg,
              normalizedImgUrl, hasDiag, normalizeAnswerLetter(q.correct_answer) || 'A', q.difficulty || 'medium',
              marksVal, negVal, q.explanation || '', q.explanation || '', q.explanation_hi || '', q.language_mode || 'bilingual',
              finalQId,
            ]
          );
        } else {
          dbRun(
            `INSERT INTO questions (
              id, question_id_code, subject_id, topic_id, subtopic, question_en, question_hi,
              option_a_en, option_a_hi, option_b_en, option_b_hi,
              option_c_en, option_c_hi, option_d_en, option_d_hi,
              option_a_image_url, option_b_image_url, option_c_image_url, option_d_image_url,
              image_url, has_diagram, correct_answer, difficulty, marks, negative_marks,
              explanation, explanation_en, explanation_hi, source_type, verification_status,
              language_mode, exam_category, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', 'admin_verified', ?, ?, ?)`,
            [
              finalQId, q.question_id_code || getNextQuestionCode(), sub.id, topId, q.subtopic || null,
              q.question_en || q.question_hi || 'Question', q.question_hi || '',
              q.option_a_en || '', q.option_a_hi || '', q.option_b_en || '', q.option_b_hi || '',
              q.option_c_en || '', q.option_c_hi || '', q.option_d_en || '', q.option_d_hi || '',
              normalizedOptAImg, normalizedOptBImg, normalizedOptCImg, normalizedOptDImg,
              normalizedImgUrl, hasDiag, normalizeAnswerLetter(q.correct_answer) || 'A', q.difficulty || 'medium',
              marksVal, negVal, q.explanation || '', q.explanation || '', q.explanation_hi || '',
              q.language_mode || 'bilingual', examPayload.exam_category || 'General', now,
            ]
          );
        }
        qIds.push(finalQId);
      }

      const existsExam = dbGet<any>('SELECT * FROM exams WHERE id = ?', [targetExamId]);
      const manualCalcEnabled =
        examPayload.calculator_enabled !== undefined
          ? examPayload.calculator_enabled === 0 || examPayload.calculator_enabled === false
            ? 0
            : 1
          : existsExam
          ? existsExam.calculator_enabled ?? 1
          : 1;
      if (existsExam) {
        dbRun(
          `UPDATE exams SET
            name = ?, exam_code = ?, exam_category = ?, exam_type = ?, description = ?,
            duration_minutes = ?, total_questions = ?, total_marks = ?, passing_marks = ?,
            language_mode = ?, difficulty_level = ?, exam_mode = ?, negative_marks = ?,
            start_datetime = ?, end_datetime = ?, status = ?, instructions = ?, calculator_enabled = ?
          WHERE id = ?`,
          [
            examPayload.name, examPayload.exam_code || '', examPayload.exam_category || 'General', examPayload.exam_type || 'Mock Test',
            examPayload.description || '', Number(examPayload.duration_minutes) || 60, qIds.length, totalMarks || qIds.length,
            Number(examPayload.passing_marks) || 33, examPayload.language_mode || 'bilingual', examPayload.difficulty_level || 'Mixed',
            examPayload.exam_mode || 'Full Test', Number(examPayload.negative_marks) || 0,
            examPayload.start_datetime || now, examPayload.end_datetime || now, finalStatus, examPayload.instructions || '',
            manualCalcEnabled,
            targetExamId,
          ]
        );
      } else {
        dbRun(
          `INSERT INTO exams (
            id, name, exam_code, exam_category, exam_type, description,
            total_questions, total_marks, passing_marks, duration_minutes, negative_marks,
            language_mode, difficulty_level, exam_mode, start_datetime, end_datetime, status, instructions, calculator_enabled, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            targetExamId, examPayload.name, examPayload.exam_code || '', examPayload.exam_category || 'General',
            examPayload.exam_type || 'Mock Test', examPayload.description || '',
            qIds.length, totalMarks || qIds.length, Number(examPayload.passing_marks) || 33,
            Number(examPayload.duration_minutes) || 60, Number(examPayload.negative_marks) || 0,
            examPayload.language_mode || 'bilingual', examPayload.difficulty_level || 'Mixed',
            examPayload.exam_mode || 'Full Test', examPayload.start_datetime || now, examPayload.end_datetime || now,
            finalStatus, examPayload.instructions || '', manualCalcEnabled, now,
          ]
        );
      }

      dbRun('DELETE FROM exam_questions WHERE exam_id = ?', [targetExamId]);
      qIds.forEach((qid, idx) => {
        dbRun('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
          makeId('eq'),
          targetExamId,
          qid,
          idx,
        ]);
      });

      persistDbImmediate();
      const savedExam = dbGet('SELECT * FROM exams WHERE id = ?', [targetExamId]);
      const savedQuestions = dbAll<any>(
        `SELECT q.*, s.name as subject_name, t.name as topic_name, eq.order_index
         FROM exam_questions eq
         JOIN questions q ON eq.question_id = q.id
         LEFT JOIN subjects s ON q.subject_id = s.id
         LEFT JOIN topics t ON q.topic_id = t.id
         WHERE eq.exam_id = ?
         ORDER BY eq.order_index ASC`,
        [targetExamId]
      );
      res.json({ exam_id: targetExamId, status: finalStatus, exam: savedExam, questions: savedQuestions, question_ids: qIds });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to save manual exam' });
    }
  });

  app.get('/api/exams/:id/monitoring', requireAdmin, (req, res) => {
    const examId = String(req.params.id);
    const exam = dbGet<any>('SELECT * FROM exams WHERE id = ?', [examId]);
    const totalStudents = dbGet<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE role = 'student'")?.c || 0;
    const attempts = dbAll<any>(
      `SELECT ea.*, u.name as student_name, u.roll_number, u.email,
        (SELECT COUNT(*) FROM answers a WHERE a.attempt_id = ea.id AND a.selected_option IS NOT NULL) as answered_count,
        r.final_score
       FROM exam_attempts ea
       JOIN users u ON ea.student_id = u.id
       LEFT JOIN results r ON r.attempt_id = ea.id
       WHERE ea.exam_id = ?
       ORDER BY ea.start_time DESC`,
      [examId]
    ).map((a) => {
      const elapsedSec = Math.floor((Date.now() - new Date(a.start_time).getTime()) / 1000);
      const totalSec = (exam?.duration_minutes || 60) * 60;
      return {
        ...a,
        total_questions: exam?.total_questions || 0,
        remaining_seconds: a.status === 'in_progress' ? Math.max(0, totalSec - elapsedSec) : 0,
      };
    });

    const inProgress = attempts.filter((a) => a.status === 'in_progress').length;
    const completed = attempts.filter((a) => a.status === 'completed').length;
    const distinctAttempted = new Set(attempts.map((a) => a.student_id)).size;

    res.json({
      metrics: {
        totalStudents,
        inProgress,
        completed,
        notStarted: Math.max(0, totalStudents - distinctAttempted),
      },
      attempts,
    });
  });

  // -------------------- EXAM ATTEMPT ENGINE --------------------
  app.post('/api/attempts/start', requireAuth, (req: AuthedRequest, res) => {
    try {
      promoteDueScheduledExams();
      const { exam_id, student_id } = req.body || {};
      const targetStudentId = req.auth?.role === 'admin' && student_id ? student_id : req.auth!.id;

      const exam = dbGet<any>('SELECT * FROM exams WHERE id = ?', [exam_id]);
      if (!exam) {
        res.status(404).json({ error: 'Examination not found.' });
        return;
      }

      if (req.auth?.role !== 'admin') {
        if (exam.is_active === 0) {
          res.status(403).json({ error: 'This examination is currently hidden by the administrator.' });
          return;
        }
        if (exam.is_locked === 1) {
          res.status(403).json({ error: 'This examination is currently locked by the administrator. Please wait until it is unlocked.' });
          return;
        }
        if (exam.status === 'draft' || exam.status === 'scheduled') {
          res.status(403).json({
            error:
              exam.status === 'scheduled' && exam.start_datetime
                ? `This examination is scheduled to open on ${new Date(exam.start_datetime).toLocaleString('en-IN')}.`
                : 'This examination is not open for candidates yet.',
          });
          return;
        }
      }

      // Gate verification check
      const requireGate = getSetting('require_gate_verification', 'false') === 'true' || Boolean(exam.require_gate_verification);
      if (requireGate && req.auth?.role !== 'admin') {
        const verif = dbGet<any>(
          'SELECT verification_status FROM candidate_verifications WHERE exam_id = ? AND student_id = ?',
          [exam_id, targetStudentId]
        );
        if (!verif || verif.verification_status !== 'verified') {
          res.status(403).json({
            error: 'Center gate verification is required before entering this exam hall. Please verify at the gate desk.',
          });
          return;
        }
      }

      // Check existing in_progress attempt
      const existingInProgress = dbGet<any>(
        "SELECT * FROM exam_attempts WHERE exam_id = ? AND student_id = ? AND status = 'in_progress' ORDER BY start_time DESC LIMIT 1",
        [exam_id, targetStudentId]
      );

      let attempt = existingInProgress;
      if (!attempt) {
        const completedAttempts = dbAll<any>(
          "SELECT * FROM exam_attempts WHERE exam_id = ? AND student_id = ? AND status = 'completed' ORDER BY created_at DESC",
          [exam_id, targetStudentId]
        );

        const allowReattempt = exam.allow_reattempt !== 0;
        const maxAtt = Number(exam.max_attempts || 0);
        if (completedAttempts.length > 0 && (!allowReattempt || (maxAtt > 0 && completedAttempts.length >= maxAtt))) {
          res.json({
            already_completed: true,
            attempt_id: completedAttempts[0].id,
          });
          return;
        }

        const attemptId = makeId('att');
        const now = new Date().toISOString();
        dbRun(
          'INSERT INTO exam_attempts (id, exam_id, student_id, status, start_time, tab_switches, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)',
          [attemptId, exam_id, targetStudentId, 'in_progress', now, now]
        );
        persistDbImmediate();
        attempt = dbGet('SELECT * FROM exam_attempts WHERE id = ?', [attemptId]);
      }

      let rawQuestions = dbAll<any>(
        `SELECT q.id, q.question_id_code, q.subject_id, s.name as subject_name, q.topic_id, t.name as topic_name,
          q.question_en, q.question_hi,
          q.option_a_en, q.option_a_hi, q.option_b_en, q.option_b_hi,
          q.option_c_en, q.option_c_hi, q.option_d_en, q.option_d_hi,
          q.option_a_image_url, q.option_b_image_url, q.option_c_image_url, q.option_d_image_url,
          q.image_url, q.supporting_images_json, q.has_diagram, q.difficulty, q.marks, q.negative_marks, q.language_mode
         FROM exam_questions eq
         JOIN questions q ON eq.question_id = q.id
         LEFT JOIN subjects s ON q.subject_id = s.id
         LEFT JOIN topics t ON q.topic_id = t.id
         WHERE eq.exam_id = ?
         ORDER BY eq.order_index ASC`,
        [exam_id]
      );

      // Fallback if exam has 0 linked questions yet
      if (rawQuestions.length === 0) {
        rawQuestions = dbAll<any>(
          `SELECT q.id, q.question_id_code, q.subject_id, s.name as subject_name, q.topic_id, t.name as topic_name,
            q.question_en, q.question_hi,
            q.option_a_en, q.option_a_hi, q.option_b_en, q.option_b_hi,
            q.option_c_en, q.option_c_hi, q.option_d_en, q.option_d_hi,
            q.option_a_image_url, q.option_b_image_url, q.option_c_image_url, q.option_d_image_url,
            q.image_url, q.supporting_images_json, q.has_diagram, q.difficulty, q.marks, q.negative_marks, q.language_mode
           FROM questions q
           LEFT JOIN subjects s ON q.subject_id = s.id
           LEFT JOIN topics t ON q.topic_id = t.id
           LIMIT ?`,
          [Math.max(10, Number(exam.total_questions || 10))]
        );
      }

      const safeQuestions = rawQuestions.map((q) => {
        let supportingImages: string[] = [];
        try {
          if (q.supporting_images_json) {
            const arr = JSON.parse(q.supporting_images_json);
            if (Array.isArray(arr)) supportingImages = arr.filter((u) => typeof u === 'string' && u.length > 0);
          }
        } catch {
          supportingImages = [];
        }
        const { supporting_images_json: _ignored, ...rest } = q;
        return { ...rest, supporting_images: supportingImages };
      });

      const elapsedSec = Math.floor((Date.now() - new Date(attempt.start_time).getTime()) / 1000);
      const totalDurationSec = (Number(exam.duration_minutes) || 60) * 60;
      const remainingSeconds = Math.max(0, totalDurationSec - elapsedSec);

      const savedRows = dbAll<any>('SELECT * FROM answers WHERE attempt_id = ?', [attempt.id]);
      const savedAnswers: Record<string, any> = {};
      for (const r of savedRows) {
        savedAnswers[r.question_id] = {
          question_id: r.question_id,
          selected_option: r.selected_option,
          is_marked_for_review: Boolean(r.is_marked_for_review),
          is_visited: Boolean(r.is_visited),
        };
      }

      const globalCalcEnabled = getSetting('student_calculator_enabled', 'true') !== 'false';
      res.json({
        attempt_id: attempt.id,
        remaining_seconds: remainingSeconds,
        calculator_enabled: globalCalcEnabled && exam.calculator_enabled !== 0,
        questions: safeQuestions,
        saved_answers: savedAnswers,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to start exam attempt' });
    }
  });

  app.post('/api/attempts/answer', requireAuth, (req: AuthedRequest, res) => {
    const { attempt_id, exam_id, question_id, selected_option, is_marked_for_review, is_visited } = req.body || {};
    if (!attempt_id || !question_id) {
      res.status(400).json({ error: 'attempt_id and question_id required' });
      return;
    }

    let attempt = dbGet<any>('SELECT * FROM exam_attempts WHERE id = ?', [attempt_id]);
    if (!attempt && exam_id && req.auth?.id) {
      const existingExam = dbGet<any>('SELECT id FROM exams WHERE id = ?', [String(exam_id)]);
      if (existingExam) {
        const recNow = new Date().toISOString();
        dbRun(
          `INSERT OR IGNORE INTO exam_attempts (id, exam_id, student_id, status, start_time, tab_switches, created_at)
           VALUES (?, ?, ?, 'in_progress', ?, 0, ?)`,
          [attempt_id, String(exam_id), req.auth.id, recNow, recNow]
        );
        persistDbImmediate();
        attempt = dbGet<any>('SELECT * FROM exam_attempts WHERE id = ?', [attempt_id]);
      }
    }
    if (!attempt) {
      res.status(404).json({ error: 'Exam attempt not found' });
      return;
    }
    if (req.auth?.role !== 'admin' && attempt.student_id !== req.auth?.id) {
      res.status(403).json({ error: 'Forbidden: cannot modify another candidate attempt' });
      return;
    }
    if (attempt.status !== 'in_progress') {
      res.status(400).json({ error: 'This exam attempt has already been submitted.' });
      return;
    }

    // Server-side timer check (allow 60s network grace before hard lock)
    const exam = dbGet<any>('SELECT duration_minutes FROM exams WHERE id = ?', [attempt.exam_id]);
    const maxSec = (Number(exam?.duration_minutes) || 60) * 60;
    const elapsedSec = Math.floor((Date.now() - new Date(attempt.start_time).getTime()) / 1000);
    if (req.auth?.role !== 'admin' && elapsedSec > maxSec + 60) {
      res.status(400).json({ error: 'Examination time has expired. Please submit your attempt.' });
      return;
    }

    let normalizedOption: string | null = null;
    if (selected_option !== null && selected_option !== undefined && String(selected_option).trim() !== '') {
      const letter = normalizeAnswerLetter(selected_option);
      if (!letter) {
        res.status(400).json({ error: 'Invalid option selected. Must be A, B, C, or D.' });
        return;
      }
      normalizedOption = letter;
    }

    const now = new Date().toISOString();
    dbRun(
      `INSERT INTO answers (id, attempt_id, question_id, selected_option, is_marked_for_review, is_visited, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(attempt_id, question_id) DO UPDATE SET
         selected_option = excluded.selected_option,
         is_marked_for_review = excluded.is_marked_for_review,
         is_visited = excluded.is_visited,
         updated_at = excluded.updated_at`,
      [
        makeId('ans'),
        attempt_id,
        question_id,
        normalizedOption,
        is_marked_for_review ? 1 : 0,
        is_visited ? 1 : 0,
        now,
      ]
    );
    res.json({ success: true });
  });

  app.post('/api/attempts/:attemptId/tab-switch', requireAuth, (req: AuthedRequest, res) => {
    const attemptId = String(req.params.attemptId);
    const attempt = dbGet<any>('SELECT * FROM exam_attempts WHERE id = ?', [attemptId]);
    if (!attempt) {
      res.status(404).json({ error: 'Attempt not found' });
      return;
    }
    if (req.auth?.role !== 'admin' && attempt.student_id !== req.auth?.id) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    dbRun('UPDATE exam_attempts SET tab_switches = COALESCE(tab_switches, 0) + 1 WHERE id = ?', [attemptId]);
    const att = dbGet<{ tab_switches: number }>('SELECT tab_switches FROM exam_attempts WHERE id = ?', [attemptId]);
    res.json({ tab_switches: att?.tab_switches || 1 });
  });

  app.post('/api/attempts/:attemptId/submit', requireAuth, (req: AuthedRequest, res) => {
    try {
      const attemptId = String(req.params.attemptId);
      const bodyExamId = typeof req.body?.exam_id === 'string' ? req.body.exam_id.trim() : '';
      const clientAnswers: any[] = Array.isArray(req.body?.answers) ? req.body.answers : [];

      let attempt = dbGet<any>('SELECT * FROM exam_attempts WHERE id = ?', [attemptId]);
      if (!attempt && bodyExamId && req.auth?.id) {
        const recoveryExam = dbGet<any>('SELECT id FROM exams WHERE id = ?', [bodyExamId]);
        if (recoveryExam) {
          const recNow = new Date().toISOString();
          dbRun(
            'INSERT INTO exam_attempts (id, exam_id, student_id, status, start_time, tab_switches, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)',
            [attemptId, bodyExamId, req.auth.id, 'in_progress', recNow, recNow]
          );
          attempt = dbGet<any>('SELECT * FROM exam_attempts WHERE id = ?', [attemptId]);
        }
      }
      if (!attempt) {
        res.status(404).json({ error: 'Attempt not found' });
        return;
      }
      if (req.auth?.role !== 'admin' && attempt.student_id !== req.auth?.id) {
        res.status(403).json({ error: 'Forbidden: cannot submit another candidate attempt' });
        return;
      }

      const existingResult = dbGet<any>('SELECT * FROM results WHERE attempt_id = ?', [attemptId]);
      if (existingResult) {
        res.json({ result: existingResult });
        return;
      }

      // Sync any answers from the client backup snapshot that may have missed an individual save during a network drop
      if (clientAnswers.length > 0) {
        const ansNow = new Date().toISOString();
        for (const item of clientAnswers) {
          const qId = String(item?.question_id || '').trim();
          if (!qId) continue;
          const opt = item?.selected_option ? String(item.selected_option).trim().toUpperCase() : null;
          const safeOpt = opt && ['A', 'B', 'C', 'D'].includes(opt) ? opt : null;
          const isMarked = item?.is_marked_for_review ? 1 : 0;
          const isVisited = item?.is_visited !== false ? 1 : 0;
          const existingAns = dbGet<{ id: string }>(
            'SELECT id FROM answers WHERE attempt_id = ? AND question_id = ?',
            [attemptId, qId]
          );
          if (existingAns) {
            if (safeOpt !== null) {
              dbRun(
                'UPDATE answers SET selected_option = ?, is_marked_for_review = ?, is_visited = ?, updated_at = ? WHERE id = ?',
                [safeOpt, isMarked, isVisited, ansNow, existingAns.id]
              );
            }
          } else {
            dbRun(
              'INSERT INTO answers (id, attempt_id, question_id, selected_option, is_marked_for_review, is_visited, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
              [makeId('ans'), attemptId, qId, safeOpt, isMarked, isVisited, ansNow]
            );
          }
        }
      }

      const exam = dbGet<any>('SELECT * FROM exams WHERE id = ?', [attempt.exam_id]);
      let examQuestions = dbAll<any>(
        `SELECT q.* FROM exam_questions eq JOIN questions q ON eq.question_id = q.id WHERE eq.exam_id = ? ORDER BY eq.order_index ASC`,
        [attempt.exam_id]
      );
      if (examQuestions.length === 0) {
        examQuestions = dbAll<any>('SELECT * FROM questions LIMIT ?', [Math.max(10, Number(exam?.total_questions || 10))]);
      }

      const savedAnswers = dbAll<any>('SELECT * FROM answers WHERE attempt_id = ?', [attemptId]);
      const answerMap = new Map<string, any>();
      savedAnswers.forEach((a) => answerMap.set(a.question_id, a));

      let attempted = 0;
      let correct = 0;
      let wrong = 0;
      let unanswered = 0;
      let marksObtained = 0;
      let negativeDeducted = 0;
      let totalMaxMarks = 0;

      let hasPendingKey = false;
      for (const q of examQuestions) {
        const qMarks = Number(q.marks) || 1;
        const qNeg = Number(q.negative_marks ?? exam?.negative_marks ?? 0.25);
        totalMaxMarks += qMarks;
        const ans = answerMap.get(q.id);
        const selected = ans?.selected_option ? String(ans.selected_option).trim().toUpperCase() : null;
        const officialKey = String(q.correct_answer || '').trim().toUpperCase();
        if (!['A', 'B', 'C', 'D'].includes(officialKey)) {
          hasPendingKey = true;
        }
        if (!selected) {
          unanswered++;
        } else {
          attempted++;
          if (!['A', 'B', 'C', 'D'].includes(officialKey)) {
            continue;
          }
          if (selected === officialKey) {
            correct++;
            marksObtained += qMarks;
          } else {
            wrong++;
            negativeDeducted += qNeg;
          }
        }
      }

      const finalScore = Number((marksObtained - negativeDeducted).toFixed(2));
      const percentage = totalMaxMarks > 0 ? Number(((finalScore / totalMaxMarks) * 100).toFixed(1)) : 0;
      const accuracy = attempted > 0 ? Number(((correct / attempted) * 100).toFixed(1)) : 0;
      const now = new Date().toISOString();
      const maxDurationSec = (Number(exam?.duration_minutes) || 60) * 60;
      const rawElapsed = Math.max(1, Math.floor((Date.now() - new Date(attempt.start_time).getTime()) / 1000));
      const timeTaken = Math.min(rawElapsed, maxDurationSec + 60);

      dbRun("UPDATE exam_attempts SET status = 'completed', end_time = ? WHERE id = ?", [now, attemptId]);

      const isPublished =
        hasPendingKey || exam?.results_published === 0 || getSetting('show_result_immediately', 'true') === 'false' ? 0 : 1;

      const resultId = makeId('res');
      dbRun(
        `INSERT INTO results (
          id, attempt_id, exam_id, student_id, total_questions, total_marks, attempted,
          correct, wrong, unanswered, marks_obtained, negative_marks_deducted, final_score,
          percentage, accuracy, time_taken_seconds, rank, is_published, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          resultId, attemptId, attempt.exam_id, attempt.student_id, examQuestions.length, totalMaxMarks,
          attempted, correct, wrong, unanswered, Number(marksObtained.toFixed(2)), Number(negativeDeducted.toFixed(2)),
          finalScore, percentage, accuracy, timeTaken, isPublished, now,
        ]
      );

      // Recompute ranks for this exam
      const allExamRes = dbAll<{ id: string }>('SELECT id FROM results WHERE exam_id = ? ORDER BY final_score DESC, accuracy DESC', [
        attempt.exam_id,
      ]);
      allExamRes.forEach((r, idx) => {
        dbRun('UPDATE results SET rank = ? WHERE id = ?', [idx + 1, r.id]);
      });
      persistDbImmediate();

      const fullResult = dbGet<any>(
        `SELECT r.*, e.name as exam_name, u.name as student_name, u.roll_number, u.email as student_email
         FROM results r
         LEFT JOIN exams e ON r.exam_id = e.id
         LEFT JOIN users u ON r.student_id = u.id
         WHERE r.id = ?`,
        [resultId]
      );
      res.json({ result: fullResult });
    } catch (err: any) {
      console.error('[Submit Exam Error]', err);
      res.status(500).json({ error: err.message || 'Failed to submit exam' });
    }
  });

  app.get('/api/attempts/:attemptId/result', requireAuth, (req: AuthedRequest, res) => {
    const attemptId = String(req.params.attemptId);
    const result = dbGet<any>(
      `SELECT r.*, e.name as exam_name, e.passing_marks, e.results_published,
        u.name as student_name, u.roll_number, u.email as student_email, u.mobile as student_mobile,
        ea.tab_switches
       FROM results r
       LEFT JOIN exams e ON r.exam_id = e.id
       LEFT JOIN users u ON r.student_id = u.id
       LEFT JOIN exam_attempts ea ON r.attempt_id = ea.id
       WHERE r.attempt_id = ?`,
      [attemptId]
    );

    if (!result) {
      res.status(404).json({ error: 'Result not found for this attempt' });
      return;
    }

    if (req.auth?.role !== 'admin' && result.student_id !== req.auth?.id) {
      res.status(403).json({ error: 'Forbidden: you can only view your own scorecard' });
      return;
    }

    const isPublished = result.is_published !== 0 ? 1 : 0;
    if (isPublished === 0 && req.auth?.role !== 'admin') {
      res.json({ result, is_published: 0 });
      return;
    }

    let examQuestions = dbAll<any>(
      `SELECT q.*, s.name as subject_name, s.code as subject_code, t.name as topic_name, eq.order_index
       FROM exam_questions eq
       JOIN questions q ON eq.question_id = q.id
       LEFT JOIN subjects s ON q.subject_id = s.id
       LEFT JOIN topics t ON q.topic_id = t.id
       WHERE eq.exam_id = ?
       ORDER BY eq.order_index ASC`,
      [result.exam_id]
    );
    if (examQuestions.length === 0) {
      examQuestions = dbAll<any>(
        `SELECT q.*, s.name as subject_name, s.code as subject_code, t.name as topic_name
         FROM questions q LEFT JOIN subjects s ON q.subject_id = s.id LEFT JOIN topics t ON q.topic_id = t.id LIMIT 20`
      );
    }

    const ansRows = dbAll<any>('SELECT * FROM answers WHERE attempt_id = ?', [attemptId]);
    const ansMap = new Map(ansRows.map((a) => [a.question_id, a.selected_option]));

    const subjectMap = new Map<string, any>();
    const diffMap = new Map<string, any>();

    const breakdown = examQuestions.map((q, idx) => {
      const selected = ansMap.get(q.id) || null;
      const isCorrect = selected && selected === q.correct_answer;
      const status: 'correct' | 'wrong' | 'unanswered' = !selected ? 'unanswered' : isCorrect ? 'correct' : 'wrong';
      const qMarks = Number(q.marks) || 1;
      const qNeg = Number(q.negative_marks) || 0.25;
      const marksAwarded = status === 'correct' ? qMarks : status === 'wrong' ? -qNeg : 0;

      // Subject aggregation
      const subId = q.subject_id || 'general';
      const subName = q.subject_name || 'General';
      const subCode = q.subject_code || subName.replace(/[^a-zA-Z]/g, '').slice(0, 4).toUpperCase();
      if (!subjectMap.has(subId)) {
        subjectMap.set(subId, {
          subject_id: subId,
          subject_name: subName,
          subject_code: subCode,
          total: 0,
          total_questions: 0,
          attempted: 0,
          correct: 0,
          wrong: 0,
          unanswered: 0,
          score: 0,
          max_score: 0,
          marks_obtained: 0,
          negative_marks_deducted: 0,
          final_score: 0,
          max_marks: 0,
          percentage: 0,
          accuracy: 0,
        });
      }
      const sEntry = subjectMap.get(subId);
      sEntry.total += 1;
      sEntry.total_questions += 1;
      sEntry.max_score += qMarks;
      sEntry.max_marks += qMarks;
      if (status === 'unanswered') {
        sEntry.unanswered += 1;
      } else {
        sEntry.attempted += 1;
        if (status === 'correct') {
          sEntry.correct += 1;
          sEntry.marks_obtained = Number((sEntry.marks_obtained + qMarks).toFixed(2));
        } else {
          sEntry.wrong += 1;
          sEntry.negative_marks_deducted = Number((sEntry.negative_marks_deducted + qNeg).toFixed(2));
        }
      }
      sEntry.score = Number((sEntry.score + marksAwarded).toFixed(2));
      sEntry.final_score = sEntry.score;
      sEntry.percentage = sEntry.max_marks > 0 ? Number(((sEntry.final_score / sEntry.max_marks) * 100).toFixed(1)) : 0;
      sEntry.accuracy = sEntry.attempted > 0 ? Number(((sEntry.correct / sEntry.attempted) * 100).toFixed(1)) : 0;

      // Difficulty aggregation
      const diff = q.difficulty || 'medium';
      if (!diffMap.has(diff)) {
        diffMap.set(diff, { difficulty: diff, total: 0, attempted: 0, correct: 0, wrong: 0, unanswered: 0, accuracy: 0 });
      }
      const dEntry = diffMap.get(diff);
      dEntry.total += 1;
      if (status === 'unanswered') {
        dEntry.unanswered += 1;
      } else {
        dEntry.attempted += 1;
        if (status === 'correct') dEntry.correct += 1;
        else dEntry.wrong += 1;
      }
      dEntry.accuracy = dEntry.attempted > 0 ? Number(((dEntry.correct / dEntry.attempted) * 100).toFixed(1)) : 0;

      return {
        id: q.id,
        question_id: q.id,
        question_id_code: q.question_id_code || `Q-${idx + 1}`,
        sort_order: q.order_index ?? idx,
        question_en: q.question_en,
        question_hi: q.question_hi,
        option_a_en: q.option_a_en,
        option_a_hi: q.option_a_hi,
        option_b_en: q.option_b_en,
        option_b_hi: q.option_b_hi,
        option_c_en: q.option_c_en,
        option_c_hi: q.option_c_hi,
        option_d_en: q.option_d_en,
        option_d_hi: q.option_d_hi,
        image_url: q.image_url,
        supporting_images: (() => {
          try {
            const arr = q.supporting_images_json ? JSON.parse(q.supporting_images_json) : [];
            return Array.isArray(arr) ? arr.filter((u) => typeof u === 'string' && u.length > 0) : [];
          } catch {
            return [];
          }
        })(),
        option_a_image_url: q.option_a_image_url,
        option_b_image_url: q.option_b_image_url,
        option_c_image_url: q.option_c_image_url,
        option_d_image_url: q.option_d_image_url,
        selected_option: selected,
        student_answer: selected,
        correct_answer: q.correct_answer,
        status,
        marks: qMarks,
        negative_marks: qNeg,
        marks_awarded: Number(marksAwarded.toFixed(2)),
        subject_id: subId,
        subject_name: subName,
        topic_name: q.topic_name,
        difficulty: diff,
        explanation: q.explanation || q.explanation_en || '',
      };
    });

    const allScores = dbAll<{ final_score: number }>('SELECT final_score FROM results WHERE exam_id = ?', [result.exam_id]);
    const totalParticipants = allScores.length || 1;
    const topperScore = allScores.length > 0 ? Math.max(...allScores.map((s) => Number(s.final_score))) : result.final_score;
    const avgScore = allScores.length > 0 ? Number((allScores.reduce((a, b) => a + Number(b.final_score), 0) / totalParticipants).toFixed(2)) : result.final_score;
    const belowOrEqual = allScores.filter((s) => Number(s.final_score) <= Number(result.final_score)).length;
    const percentile = Number(((belowOrEqual / totalParticipants) * 100).toFixed(1));
    const avgTimePerQ = result.total_questions > 0 ? Math.round((result.time_taken_seconds || 0) / result.total_questions) : 0;

    const subjectList = Array.from(subjectMap.values());
    const sortedSubs = [...subjectList].sort((a, b) => b.percentage - a.percentage);
    const strongestSubject = sortedSubs[0]?.subject_name || 'General';
    const weakestSubject = sortedSubs.length > 1 ? sortedSubs[sortedSubs.length - 1]?.subject_name : sortedSubs[0]?.subject_name || 'None';
    const recommendations: string[] = [];
    if (Number(result.negative_marks_deducted || 0) > 0) {
      recommendations.push(`Focus on reducing negative marking — you lost ${Number(result.negative_marks_deducted).toFixed(2)} marks to wrong guesses.`);
    }
    if (sortedSubs.length > 0 && sortedSubs[sortedSubs.length - 1].percentage < 60) {
      recommendations.push(`Prioritize targeted practice in ${weakestSubject} (${sortedSubs[sortedSubs.length - 1].percentage}% score).`);
    }
    if (avgTimePerQ > 60) {
      recommendations.push(`Improve speed: your average time was ${avgTimePerQ}s per question; aim for under 45s in timed drills.`);
    } else {
      recommendations.push(`Strong pacing (${avgTimePerQ}s/question). Maintain accuracy on ${strongestSubject}.`);
    }

    res.json({
      result: { ...result, total_candidates: totalParticipants },
      is_published: isPublished,
      breakdown,
      subject_breakdown: subjectList,
      difficulty_breakdown: Array.from(diffMap.values()),
      analytics: {
        percentile,
        rank: result.rank,
        total_participants: totalParticipants,
        topper_score: topperScore,
        average_score: avgScore,
        avg_time_per_question: avgTimePerQ,
        avg_time_per_question_seconds: avgTimePerQ,
        strongest_subject: strongestSubject,
        weakest_subject: weakestSubject,
        recommendations,
        tab_switches: result.tab_switches || 0,
        pass_status: Number(result.percentage) >= Number(result.passing_marks || 33) ? 'PASS' : 'FAIL',
      },
    });
  });

  // -------------------- ADMIN OVERVIEW & SETTINGS --------------------
  app.get('/api/admin/stats', requireAdmin, (_req, res) => {
    const totalStudents = dbGet<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE role = 'student'")?.c || 0;
    const totalQuestions = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM questions')?.c || 0;
    const totalExams = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM exams')?.c || 0;
    const activeExams = dbGet<{ c: number }>("SELECT COUNT(*) as c FROM exams WHERE status = 'live'")?.c || 0;
    const completedAttempts = dbGet<{ c: number }>("SELECT COUNT(*) as c FROM exam_attempts WHERE status = 'completed'")?.c || 0;
    const totalPublishedResults = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM results WHERE is_published = 1')?.c || 0;
    const totalWithheldResults = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM results WHERE is_published = 0')?.c || 0;

    const recentExams = dbAll<any>(
      `SELECT e.*,
        (SELECT COUNT(*) FROM exam_questions eq WHERE eq.exam_id = e.id) as question_count,
        (SELECT COUNT(*) FROM exam_attempts ea WHERE ea.exam_id = e.id) as attempt_count
       FROM exams e ORDER BY e.created_at DESC LIMIT 5`
    );

    const recentResults = dbAll<any>(
      `SELECT r.*, e.name as exam_name, u.name as student_name, u.roll_number
       FROM results r
       LEFT JOIN exams e ON r.exam_id = e.id
       LEFT JOIN users u ON r.student_id = u.id
       ORDER BY r.created_at DESC LIMIT 8`
    );

    res.json({
      totalStudents,
      totalQuestions,
      totalExams,
      activeExams,
      completedAttempts,
      totalPublishedResults,
      totalWithheldResults,
      recentExams,
      recentResults,
    });
  });

  app.get('/api/settings', requireAdmin, (_req, res) => {
    const rows = dbAll<{ key: string; value: string }>('SELECT key, value FROM settings');
    const obj: Record<string, string> = {};
    rows.forEach((r) => {
      if (r.key !== 'smtp_pass') obj[r.key] = r.value;
    });
    res.json(obj);
  });

  app.put('/api/settings', requireAdmin, (req, res) => {
    const entries = Object.entries(req.body || {});
    for (const [k, v] of entries) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        setSetting(k, String(v));
      }
    }
    res.json({ success: true });
  });

  app.post('/api/settings/reg-otp', requireAdmin, (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    setSetting('student_reg_otp_enabled', enabled ? 'true' : 'false');
    res.json({ success: true, enabled });
  });

  app.post('/api/settings/calculator', requireAdmin, (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    setSetting('student_calculator_enabled', enabled ? 'true' : 'false');
    persistDbImmediate();
    res.json({ success: true, enabled });
  });

  app.post('/api/settings/quick-access', requireAdmin, (req, res) => {
    const body = req.body || {};
    if (typeof body.quick_4field_reg_enabled === 'boolean') {
      setSetting('quick_4field_reg_enabled', body.quick_4field_reg_enabled ? 'true' : 'false');
    }
    if (typeof body.student_approval_required === 'boolean') {
      setSetting('student_approval_required', body.student_approval_required ? 'true' : 'false');
    }
    persistDbImmediate();
    res.json({
      success: true,
      quick_4field_reg_enabled: getSetting('quick_4field_reg_enabled', 'false') === 'true',
      student_approval_required: getSetting('student_approval_required', 'true') !== 'false',
    });
  });

  app.post('/api/auth/quick-access', authRateLimiter, (req, res) => {
    try {
      if (getSetting('quick_4field_reg_enabled', 'false') !== 'true') {
        res.status(403).json({ error: 'Quick registration & login is currently disabled.' });
        return;
      }

      if (getSetting('allow_student_registration', 'true') === 'false') {
        res.status(403).json({ error: 'New registrations are currently closed.' });
        return;
      }

      const cleanName = String(req.body?.name || '').trim();
      const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
      const rawMobile = String(req.body?.mobile || '').trim();
      const mobileDigits = rawMobile.replace(/\D/g, '');
      const mobileTail = mobileDigits.slice(-10);
      const cleanTargetExam = String(req.body?.target_exam || '').trim().slice(0, 160);

      if (cleanName.length < 2 || cleanName.length > 120) {
        res.status(400).json({ error: 'Please enter your full name (at least 2 characters).' });
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'Please enter a valid email address.' });
        return;
      }
      if (mobileDigits.length < 10 || mobileDigits.length > 15) {
        res.status(400).json({ error: 'Please enter a valid 10-digit mobile number.' });
        return;
      }
      if (!cleanTargetExam) {
        res.status(400).json({ error: 'Please select your target exam.' });
        return;
      }

      if (isApprovedAdminEmail(cleanEmail)) {
        res.status(403).json({ error: 'Please use the standard administrator sign-in.' });
        return;
      }

      const existingEmail = dbGet<any>('SELECT id, status FROM users WHERE LOWER(email) = LOWER(?)', [cleanEmail]);
      if (existingEmail) {
        res.status(409).json({
          error: 'This email address is already registered. Please use Quick Login with your Name and Mobile Number.',
        });
        return;
      }

      const allMobileUsers = dbAll<{ id: string; mobile: string | null }>(
        "SELECT id, mobile FROM users WHERE mobile IS NOT NULL AND TRIM(mobile) != ''"
      );
      const duplicateMobile = allMobileUsers.find((u) => {
        const d = String(u.mobile || '').replace(/\D/g, '');
        return d.length >= 10 && d.slice(-10) === mobileTail;
      });
      if (duplicateMobile) {
        res.status(409).json({
          error: 'This mobile number is already registered. Please use Quick Login with your Name and Mobile Number.',
        });
        return;
      }

      const now = new Date().toISOString();
      const needsApproval = getSetting('student_approval_required', 'true') !== 'false';
      const newId = makeId('usr');
      const roll = generateUniqueRollNumber();
      const gateToken = `GATE-${roll.replace(/[^0-9]/g, '').slice(-6) || '100001'}`;
      const status = needsApproval ? 'pending' : 'active';

      dbRun(
        `INSERT INTO users (id, name, email, mobile, roll_number, password_hash, role, status, target_exam, assigned_exam_id, admit_card_enabled, email_verified, entry_token, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, 'student', ?, ?, NULL, 1, 1, ?, ?, ?)`,
        [newId, cleanName, cleanEmail, mobileTail, roll, status, cleanTargetExam, gateToken, now, now]
      );
      persistDbImmediate();
      const created = dbGet<any>('SELECT * FROM users WHERE id = ?', [newId]);

      if (needsApproval) {
        res.json({
          pending_approval: true,
          user: sanitizeUser(created),
          message: 'Registration submitted! Once approved, sign in from Quick Login using your Name and Mobile Number.',
        });
        return;
      }

      const token = signToken({
        id: created.id,
        email: created.email,
        role: 'student',
        name: created.name,
      });
      res.json({
        user: sanitizeUser(created),
        token,
        is_returning: false,
        pending_approval: false,
        message: 'Profile created and signed in successfully!',
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Unable to process your request.' });
    }
  });

  app.post('/api/auth/quick-login', authRateLimiter, (req, res) => {
    try {
      if (getSetting('quick_4field_reg_enabled', 'false') !== 'true') {
        res.status(403).json({ error: 'Quick login is currently disabled.' });
        return;
      }

      const cleanName = String(req.body?.name || '').trim();
      const rawMobile = String(req.body?.mobile || '').trim();
      const mobileDigits = rawMobile.replace(/\D/g, '');
      const mobileTail = mobileDigits.slice(-10);

      if (cleanName.length < 2 || cleanName.length > 120) {
        res.status(400).json({ error: 'Please enter your registered full name.' });
        return;
      }
      if (mobileDigits.length < 10 || mobileDigits.length > 15) {
        res.status(400).json({ error: 'Please enter your registered 10-digit mobile number.' });
        return;
      }

      const candidates = dbAll<any>(
        "SELECT * FROM users WHERE role = 'student' AND LOWER(TRIM(name)) = LOWER(?)",
        [cleanName]
      );
      const matched = candidates.find((u) => {
        if (isApprovedAdminEmail(u.email)) return false;
        const storedDigits = String(u.mobile || '').replace(/\D/g, '');
        return storedDigits.length >= 10 && storedDigits.slice(-10) === mobileTail;
      });

      if (!matched) {
        res.status(401).json({
          error: 'No student account found with this name and mobile number. Please register first.',
        });
        return;
      }

      if (matched.status === 'inactive') {
        res.status(403).json({ error: 'Your account has been deactivated by the center.' });
        return;
      }

      if (matched.status === 'pending') {
        res.json({
          pending_approval: true,
          message: 'Your profile is awaiting approval from the center. Please try again after approval.',
        });
        return;
      }

      const token = signToken({
        id: matched.id,
        email: matched.email,
        role: 'student',
        name: matched.name,
      });
      res.json({
        user: sanitizeUser(matched),
        token,
        is_returning: true,
        pending_approval: false,
        message: 'Welcome back! Signed in successfully.',
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Unable to sign in.' });
    }
  });

  // -------------------- SUBJECTS & TOPICS --------------------
  app.get('/api/subjects', requireAuth, (_req, res) => {
    const rows = dbAll<any>(
      `SELECT s.*, (SELECT COUNT(*) FROM questions q WHERE q.subject_id = s.id) as question_count
       FROM subjects s ORDER BY s.name ASC`
    );
    res.json(rows);
  });

  app.post('/api/subjects', requireAdmin, (req, res) => {
    const { name, code, description } = req.body || {};
    if (!name?.trim()) {
      res.status(400).json({ error: 'Subject name is required' });
      return;
    }
    const id = makeId('sub');
    const now = new Date().toISOString();
    dbRun('INSERT INTO subjects (id, name, code, description, created_at) VALUES (?, ?, ?, ?, ?)', [
      id,
      name.trim(),
      code || name.trim().slice(0, 4).toUpperCase(),
      description || '',
      now,
    ]);
    res.status(201).json(dbGet('SELECT * FROM subjects WHERE id = ?', [id]));
  });

  app.put('/api/subjects/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const { name, code, description } = req.body || {};
    dbRun('UPDATE subjects SET name = ?, code = ?, description = ? WHERE id = ?', [
      name || '',
      code || '',
      description || '',
      id,
    ]);
    res.json(dbGet('SELECT * FROM subjects WHERE id = ?', [id]));
  });

  app.delete('/api/subjects/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    dbRun('DELETE FROM topics WHERE subject_id = ?', [id]);
    dbRun('DELETE FROM subjects WHERE id = ?', [id]);
    res.json({ success: true });
  });

  app.get('/api/topics', requireAuth, (req, res) => {
    const subjectId = String(req.query.subject_id || '');
    const sql = subjectId
      ? `SELECT t.*, s.name as subject_name, (SELECT COUNT(*) FROM questions q WHERE q.topic_id = t.id) as question_count
         FROM topics t LEFT JOIN subjects s ON t.subject_id = s.id WHERE t.subject_id = ? ORDER BY t.name ASC`
      : `SELECT t.*, s.name as subject_name, (SELECT COUNT(*) FROM questions q WHERE q.topic_id = t.id) as question_count
         FROM topics t LEFT JOIN subjects s ON t.subject_id = s.id ORDER BY t.name ASC`;
    const rows = subjectId ? dbAll(sql, [subjectId]) : dbAll(sql);
    res.json(rows);
  });

  app.post('/api/topics', requireAdmin, (req, res) => {
    const { subject_id, name, description } = req.body || {};
    if (!subject_id || !name?.trim()) {
      res.status(400).json({ error: 'Subject and Topic name are required' });
      return;
    }
    const id = makeId('top');
    const now = new Date().toISOString();
    dbRun('INSERT INTO topics (id, subject_id, name, description, created_at) VALUES (?, ?, ?, ?, ?)', [
      id,
      subject_id,
      name.trim(),
      description || '',
      now,
    ]);
    res.status(201).json(dbGet('SELECT * FROM topics WHERE id = ?', [id]));
  });

  app.put('/api/topics/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const { name, description } = req.body || {};
    dbRun('UPDATE topics SET name = ?, description = ? WHERE id = ?', [name || '', description || '', id]);
    res.json(dbGet('SELECT * FROM topics WHERE id = ?', [id]));
  });

  app.delete('/api/topics/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    dbRun('DELETE FROM topics WHERE id = ?', [id]);
    res.json({ success: true });
  });

  // -------------------- QUESTION BANK --------------------
  app.get('/api/questions', requireAdmin, (req, res) => {
    const { subject_id, topic_id, difficulty, source_type, verification_status, search } = req.query;
    const clauses: string[] = [];
    const params: any[] = [];

    if (subject_id && subject_id !== 'all') {
      clauses.push('q.subject_id = ?');
      params.push(subject_id);
    }
    if (topic_id && topic_id !== 'all') {
      clauses.push('q.topic_id = ?');
      params.push(topic_id);
    }
    if (difficulty && difficulty !== 'all') {
      clauses.push('q.difficulty = ?');
      params.push(difficulty);
    }
    if (source_type && source_type !== 'all') {
      clauses.push('q.source_type = ?');
      params.push(source_type);
    }
    if (verification_status && verification_status !== 'all') {
      clauses.push('q.verification_status = ?');
      params.push(verification_status);
    }
    if (search) {
      clauses.push('(LOWER(q.question_en) LIKE ? OR LOWER(q.question_hi) LIKE ? OR LOWER(q.question_id_code) LIKE ?)');
      const term = `%${String(search).toLowerCase()}%`;
      params.push(term, term, term);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = dbAll<any>(
      `SELECT q.*, s.name as subject_name, t.name as topic_name
       FROM questions q
       LEFT JOIN subjects s ON q.subject_id = s.id
       LEFT JOIN topics t ON q.topic_id = t.id
       ${where}
       ORDER BY q.created_at DESC`,
      params
    ).map((r) => {
      let supporting_images: string[] = [];
      if (r.supporting_images_json) {
        try {
          const parsed = JSON.parse(r.supporting_images_json);
          if (Array.isArray(parsed)) supporting_images = parsed;
        } catch {
          supporting_images = [];
        }
      }
      return { ...r, supporting_images };
    });
    res.json(rows);
  });

  app.post('/api/questions', requireAdmin, (req, res) => {
    const b = req.body || {};
    const resolvedImgUrl = persistOrSanitizeBulkImageUrl(b.image_url, true);
    const resolvedOptAImg = persistOrSanitizeBulkImageUrl(b.option_a_image_url, true);
    const resolvedOptBImg = persistOrSanitizeBulkImageUrl(b.option_b_image_url, true);
    const resolvedOptCImg = persistOrSanitizeBulkImageUrl(b.option_c_image_url, true);
    const resolvedOptDImg = persistOrSanitizeBulkImageUrl(b.option_d_image_url, true);
    const resolvedSolImg = persistOrSanitizeBulkImageUrl(b.solution_image_url, true);
    const sub = findOrCreateSubject(b.subject_name, undefined, b.subject_id);
    const id = makeId('q');
    const now = new Date().toISOString();

    dbRun(
      `INSERT INTO questions (
        id, question_id_code, subject_id, topic_id, question_en, question_hi,
        option_a_en, option_a_hi, option_b_en, option_b_hi,
        option_c_en, option_c_hi, option_d_en, option_d_hi,
        option_a_image_url, option_b_image_url, option_c_image_url, option_d_image_url,
        image_url, solution_image_url,
        image_drive_file_id, option_a_drive_file_id, option_b_drive_file_id,
        option_c_drive_file_id, option_d_drive_file_id, solution_drive_file_id,
        has_diagram, correct_answer, difficulty, marks, negative_marks,
        explanation, explanation_en, explanation_hi, source_type, verification_status,
        source_exam, source_year, language_mode, exam_category, pyq_year, shift,
        source_document_id, original_filename, source_document_drive_id, source_page_number,
        question_origin_category, exam_pattern_id, translation_status, parent_question_id,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, b.question_id_code || getNextQuestionCode(), sub.id, b.topic_id || null,
        b.question_en || b.question_hi || '', b.question_hi || '',
        b.option_a_en || '', b.option_a_hi || '', b.option_b_en || '', b.option_b_hi || '',
        b.option_c_en || '', b.option_c_hi || '', b.option_d_en || '', b.option_d_hi || '',
        resolvedOptAImg, resolvedOptBImg, resolvedOptCImg, resolvedOptDImg,
        resolvedImgUrl, resolvedSolImg,
        b.image_drive_file_id || null, b.option_a_drive_file_id || null, b.option_b_drive_file_id || null,
        b.option_c_drive_file_id || null, b.option_d_drive_file_id || null, b.solution_drive_file_id || null,
        (resolvedImgUrl || resolvedOptAImg || resolvedOptBImg || resolvedOptCImg || resolvedOptDImg || resolvedSolImg) ? 1 : 0,
        normalizeAnswerLetter(b.correct_answer) || 'A',
        b.difficulty || 'medium', Number(b.marks) || 1, Number(b.negative_marks ?? 0.25),
        b.explanation || b.explanation_en || '', b.explanation_en || b.explanation || '', b.explanation_hi || '',
        b.source_type || 'manual', b.verification_status || 'admin_verified',
        b.source_exam || b.exam_category || null, b.source_year || b.pyq_year || null,
        b.language_mode || 'bilingual', b.exam_category || b.source_exam || null, b.pyq_year || b.source_year || null,
        b.shift || null,
        b.source_document_id || null, b.original_filename || null, b.source_document_drive_id || null,
        b.source_page_number !== undefined && b.source_page_number !== null ? Number(b.source_page_number) : null,
        b.question_origin_category || 'original_pyq', b.exam_pattern_id || null,
        b.translation_status || 'native_bilingual', b.parent_question_id || null,
        now,
      ]
    );
    persistDbImmediate();
    let vaultInfo: { folder: any; file: any; question_ids?: string[] } | null = null;
    if (b.folder_id || b.folder_name || b.file_id || b.file_name || b.source_exam || b.exam_category) {
      vaultInfo = autoOrganizeIntoVault({
        questionIds: [id],
        folderId: b.folder_id || null,
        folderName: b.folder_name || null,
        fileId: b.file_id || null,
        fileName: b.file_name || null,
        sourceType: b.source_type || 'manual',
        sourceExam: b.source_exam || b.exam_category || null,
        sourceYear: b.source_year || b.pyq_year || null,
        examDate: b.exam_date || null,
        shift: b.shift || null,
        tier: b.tier || null,
        languageMode: b.language_mode || 'bilingual',
      });
      persistDbImmediate();
    }
    const createdQ = dbGet<any>('SELECT q.*, s.name as subject_name FROM questions q LEFT JOIN subjects s ON q.subject_id = s.id WHERE q.id = ?', [id]);
    const linkedVaultExam = vaultInfo?.file?.published_exam_id
      ? dbGet<any>('SELECT * FROM exams WHERE id = ?', [vaultInfo.file.published_exam_id])
      : null;
    res.status(201).json(
      vaultInfo
        ? {
            ...createdQ,
            vault_folder: vaultInfo.folder,
            vault_file: vaultInfo.file,
            vault_exam: linkedVaultExam,
            vault_question_ids: vaultInfo.question_ids || [],
          }
        : createdQ
    );
  });

  app.put('/api/questions/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const existing = dbGet<any>('SELECT * FROM questions WHERE id = ?', [id]);
    if (!existing) {
      res.status(404).json({ error: 'Question not found' });
      return;
    }
    const b = req.body || {};
    const resolvedImageUrl = b.image_url !== undefined ? persistOrSanitizeBulkImageUrl(b.image_url, true) : existing.image_url;
    const resolvedOptAImg = b.option_a_image_url !== undefined ? persistOrSanitizeBulkImageUrl(b.option_a_image_url, true) : existing.option_a_image_url;
    const resolvedOptBImg = b.option_b_image_url !== undefined ? persistOrSanitizeBulkImageUrl(b.option_b_image_url, true) : existing.option_b_image_url;
    const resolvedOptCImg = b.option_c_image_url !== undefined ? persistOrSanitizeBulkImageUrl(b.option_c_image_url, true) : existing.option_c_image_url;
    const resolvedOptDImg = b.option_d_image_url !== undefined ? persistOrSanitizeBulkImageUrl(b.option_d_image_url, true) : existing.option_d_image_url;
    const resolvedSolImg = b.solution_image_url !== undefined ? persistOrSanitizeBulkImageUrl(b.solution_image_url, true) : existing.solution_image_url;
    dbRun(
      `UPDATE questions SET
        subject_id = ?, topic_id = ?, question_en = ?, question_hi = ?,
        option_a_en = ?, option_a_hi = ?, option_b_en = ?, option_b_hi = ?,
        option_c_en = ?, option_c_hi = ?, option_d_en = ?, option_d_hi = ?,
        option_a_image_url = ?, option_b_image_url = ?, option_c_image_url = ?, option_d_image_url = ?,
        image_url = ?, solution_image_url = ?,
        image_drive_file_id = ?, option_a_drive_file_id = ?, option_b_drive_file_id = ?,
        option_c_drive_file_id = ?, option_d_drive_file_id = ?, solution_drive_file_id = ?,
        has_diagram = ?, correct_answer = ?, difficulty = ?, marks = ?, negative_marks = ?,
        explanation = ?, explanation_en = ?, explanation_hi = ?, language_mode = ?,
        exam_pattern_id = ?, question_origin_category = ?
      WHERE id = ?`,
      [
        b.subject_id ?? existing.subject_id,
        b.topic_id !== undefined ? b.topic_id : existing.topic_id,
        b.question_en ?? existing.question_en,
        b.question_hi ?? existing.question_hi,
        b.option_a_en ?? existing.option_a_en, b.option_a_hi ?? existing.option_a_hi,
        b.option_b_en ?? existing.option_b_en, b.option_b_hi ?? existing.option_b_hi,
        b.option_c_en ?? existing.option_c_en, b.option_c_hi ?? existing.option_c_hi,
        b.option_d_en ?? existing.option_d_en, b.option_d_hi ?? existing.option_d_hi,
        resolvedOptAImg,
        resolvedOptBImg,
        resolvedOptCImg,
        resolvedOptDImg,
        resolvedImageUrl,
        resolvedSolImg,
        b.image_drive_file_id !== undefined ? b.image_drive_file_id : existing.image_drive_file_id,
        b.option_a_drive_file_id !== undefined ? b.option_a_drive_file_id : existing.option_a_drive_file_id,
        b.option_b_drive_file_id !== undefined ? b.option_b_drive_file_id : existing.option_b_drive_file_id,
        b.option_c_drive_file_id !== undefined ? b.option_c_drive_file_id : existing.option_c_drive_file_id,
        b.option_d_drive_file_id !== undefined ? b.option_d_drive_file_id : existing.option_d_drive_file_id,
        b.solution_drive_file_id !== undefined ? b.solution_drive_file_id : existing.solution_drive_file_id,
        (resolvedImageUrl || resolvedOptAImg || resolvedOptBImg || resolvedOptCImg || resolvedOptDImg || resolvedSolImg) ? 1 : 0,
        b.correct_answer ? normalizeAnswerLetter(b.correct_answer) : existing.correct_answer,
        b.difficulty ?? existing.difficulty,
        Number(b.marks ?? existing.marks),
        Number(b.negative_marks ?? existing.negative_marks),
        b.explanation ?? existing.explanation,
        b.explanation_en ?? b.explanation ?? existing.explanation_en,
        b.explanation_hi ?? existing.explanation_hi,
        b.language_mode ?? existing.language_mode,
        b.exam_pattern_id !== undefined ? b.exam_pattern_id : existing.exam_pattern_id,
        b.question_origin_category !== undefined ? b.question_origin_category : existing.question_origin_category,
        id,
      ]
    );
    persistDbImmediate();
    res.json(dbGet('SELECT q.*, s.name as subject_name FROM questions q LEFT JOIN subjects s ON q.subject_id = s.id WHERE q.id = ?', [id]));
  });

  app.delete('/api/questions/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    dbRun('DELETE FROM question_file_items WHERE question_id = ?', [id]);
    dbRun('DELETE FROM exam_questions WHERE question_id = ?', [id]);
    dbRun('DELETE FROM questions WHERE id = ?', [id]);
    persistDbImmediate();
    res.json({ success: true });
  });

  app.post('/api/questions/batch-delete', requireAdmin, (req, res) => {
    const ids: string[] = Array.isArray(req.body?.question_ids) ? req.body.question_ids : [];
    ids.forEach((id) => {
      dbRun('DELETE FROM question_file_items WHERE question_id = ?', [id]);
      dbRun('DELETE FROM exam_questions WHERE question_id = ?', [id]);
      dbRun('DELETE FROM questions WHERE id = ?', [id]);
    });
    persistDbImmediate();
    res.json({ success: true, deletedCount: ids.length });
  });

  app.post('/api/questions/batch-subject', requireAdmin, (req, res) => {
    const ids: string[] = Array.isArray(req.body?.question_ids) ? req.body.question_ids : [];
    const subjectId = String(req.body?.subject_id || '');
    ids.forEach((id) => {
      dbRun('UPDATE questions SET subject_id = ? WHERE id = ?', [subjectId, id]);
    });
    persistDbImmediate();
    res.json({ success: true, updatedCount: ids.length });
  });

  app.patch('/api/questions/:id/verify', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const status = String(req.body?.verification_status || 'admin_verified');
    dbRun('UPDATE questions SET verification_status = ? WHERE id = ?', [status, id]);
    res.json({ success: true, id, verification_status: status });
  });

  app.post('/api/questions/batch-verify', requireAdmin, (req, res) => {
    const ids: string[] = Array.isArray(req.body?.question_ids) ? req.body.question_ids : [];
    const status = String(req.body?.verification_status || 'admin_verified');
    ids.forEach((id) => dbRun('UPDATE questions SET verification_status = ? WHERE id = ?', [status, id]));
    res.json({ success: true, updatedCount: ids.length });
  });

  app.post('/api/questions/bulk-upload', requireAdmin, (req, res) => {
    try {
      const {
        rows,
        commit,
        exam_id,
        subject_id,
        language_mode,
        source_type,
        source_exam,
        source_year,
        attach_existing,
        folder_id,
        folder_name,
        file_id,
        file_name,
        original_filename,
        shift,
        exam_date,
        tier,
        total_marks,
        publish_status,
        start_datetime,
        end_datetime,
      } = req.body || {};
      const inputRows: any[] = Array.isArray(rows) ? rows : [];
      if (inputRows.length === 0) {
        res.status(400).json({ error: 'No rows provided in uploaded file or pasted input.' });
        return;
      }

      const errors: { row: number; reason: string }[] = [];
      const preview: any[] = [];
      const validItems: any[] = [];
      const existingMatches: Array<{ existingId: string; item: any }> = [];
      const subCounts = new Map<string, { subject_id: string; subject_name: string; count: number }>();

      const existingMap = new Map<string, string>();
      dbAll<{ id: string; question_en: string; question_hi: string }>(
        'SELECT id, question_en, question_hi FROM questions'
      ).forEach((r) => {
        const enKey = (r.question_en || '').trim().toLowerCase();
        const hiKey = (r.question_hi || '').trim().toLowerCase();
        if (enKey && !existingMap.has(enKey)) existingMap.set(enKey, r.id);
        if (hiKey && !existingMap.has(hiKey)) existingMap.set(hiKey, r.id);
      });

      const batchSeen = new Set<string>();
      const shouldAttachExisting = attach_existing !== false && Boolean(exam_id || file_id);
      let skippedDuplicatesCount = 0;
      let skippedInvalidCount = 0;

      inputRows.forEach((rawRow, idx) => {
        const m = buildNormalizedRowMap(rawRow);
        const qEn = getRowField(m, [
          'question_en', 'question en', 'question (en)', 'question english',
          'question', 'question text', 'q_en', 'q en', 'q', 'statement', 'ques', 'question statement', 'प्रश्न'
        ]);
        const qHi = getRowField(m, [
          'question_hi', 'question hi', 'question (hi)', 'question hindi',
          'q_hi', 'q hi', 'hindi question', 'प्रश्न (हिन्दी)', 'प्रश्न हिन्दी'
        ]);

        const optA = getRowField(m, ['option_a_en', 'option a en', 'option a', 'opt_a', 'opt a', 'a', 'option 1', 'option1', '(a)', 'choice a']);
        const optAHi = getRowField(m, ['option_a_hi', 'option a hi', 'option a hindi', 'opt_a_hi', 'a_hi', 'विकल्प a', 'विकल्प क']);
        const optB = getRowField(m, ['option_b_en', 'option b en', 'option b', 'opt_b', 'opt b', 'b', 'option 2', 'option2', '(b)', 'choice b']);
        const optBHi = getRowField(m, ['option_b_hi', 'option b hi', 'option b hindi', 'opt_b_hi', 'b_hi', 'विकल्प b', 'विकल्प ख']);
        const optC = getRowField(m, ['option_c_en', 'option c en', 'option c', 'opt_c', 'opt c', 'c', 'option 3', 'option3', '(c)', 'choice c']);
        const optCHi = getRowField(m, ['option_c_hi', 'option c hi', 'option c hindi', 'opt_c_hi', 'c_hi', 'विकल्प c', 'विकल्प ग']);
        const optD = getRowField(m, ['option_d_en', 'option d en', 'option d', 'opt_d', 'opt d', 'd', 'option 4', 'option4', '(d)', 'choice d']);
        const optDHi = getRowField(m, ['option_d_hi', 'option d hi', 'option d hindi', 'opt_d_hi', 'd_hi', 'विकल्प d', 'विकल्प घ']);

        const rawAns = getRowField(m, [
          'correct_answer', 'correct answer', 'answer', 'ans', 'right_answer', 'right answer',
          'correct_option', 'correct option', 'correct', 'key', 'answer key', 'उत्तर'
        ]);
        const ans = normalizeAnswerLetter(rawAns, {
          a: optA,
          b: optB,
          c: optC,
          d: optD,
          aHi: optAHi,
          bHi: optBHi,
          cHi: optCHi,
          dHi: optDHi,
        });

        const writeImgToDisk = Boolean(commit);
        const imgUrl = persistOrSanitizeBulkImageUrl(getRowField(m, ['image_url', 'image', 'diagram', 'diagram_url', 'question_image', 'question_image_url']), writeImgToDisk);
        const optAImg = persistOrSanitizeBulkImageUrl(getRowField(m, ['option_a_image_url', 'option a image url', 'opt_a_image', 'option_a_image', 'option a image', 'opt_a_img', 'option_a_img', 'opt a image', 'a_image', 'a_image_url']), writeImgToDisk);
        const optBImg = persistOrSanitizeBulkImageUrl(getRowField(m, ['option_b_image_url', 'option b image url', 'opt_b_image', 'option_b_image', 'option b image', 'opt_b_img', 'option_b_img', 'opt b image', 'b_image', 'b_image_url']), writeImgToDisk);
        const optCImg = persistOrSanitizeBulkImageUrl(getRowField(m, ['option_c_image_url', 'option c image url', 'opt_c_image', 'option_c_image', 'option c image', 'opt_c_img', 'option_c_img', 'opt c image', 'c_image', 'c_image_url']), writeImgToDisk);
        const optDImg = persistOrSanitizeBulkImageUrl(getRowField(m, ['option_d_image_url', 'option d image url', 'opt_d_image', 'option_d_image', 'option d image', 'opt_d_img', 'option_d_img', 'opt d image', 'd_image', 'd_image_url']), writeImgToDisk);

        if (!qEn && !qHi && !imgUrl) {
          skippedInvalidCount++;
          errors.push({ row: idx + 1, reason: 'Missing question text or question diagram (supported headers: question_en, question, image_url)' });
          return;
        }
        if (!ans) {
          skippedInvalidCount++;
          errors.push({
            row: idx + 1,
            reason: `Missing or invalid correct_answer "${rawAns || '(empty)'}" (use A/B/C/D, 1/2/3/4, Option A-D, or option text)`,
          });
          return;
        }

        const rawDedupText = (qEn || qHi).toLowerCase();
        const dedupKey = rawDedupText || (imgUrl ? `__img__:${imgUrl.toLowerCase()}` : '');
        const rowSubName = getRowField(m, ['subject', 'subject_name', 'subject name', 'section', 'category', 'विषय']);
        const rowSubId = getRowField(m, ['subject_id', 'sub_id']);
        const sub = findOrCreateSubject(rowSubName, subject_id, rowSubId, Boolean(commit));

        const diffRaw = getRowField(m, ['difficulty', 'level', 'difficulty_level']).toLowerCase();
        const difficulty = ['easy', 'medium', 'hard'].includes(diffRaw) ? diffRaw : 'medium';
        const marksRaw = Number(getRowField(m, ['marks', 'positive_marks', 'positive marks']));
        const negRaw = Number(getRowField(m, ['negative_marks', 'negative marks', 'neg_marks']));

        const expEn = getRowField(m, ['explanation', 'explanation_en', 'solution', 'rationale', 'details', 'स्पष्टीकरण']);
        const expHi = getRowField(m, ['explanation_hi', 'solution_hi']);

        const item = {
          rowIndex: idx,
          subId: sub.id,
          subjectName: sub.name,
          topicName: getRowField(m, ['topic', 'topic_name', 'topic name', 'chapter', 'subtopic']),
          question_en: qEn || qHi || '',
          question_hi: qHi,
          option_a_en: optA || optAHi || (optAImg ? '' : 'Option A'),
          option_a_hi: optAHi,
          option_b_en: optB || optBHi || (optBImg ? '' : 'Option B'),
          option_b_hi: optBHi,
          option_c_en: optC || optCHi || (optCImg ? '' : 'Option C'),
          option_c_hi: optCHi,
          option_d_en: optD || optDHi || (optDImg ? '' : 'Option D'),
          option_d_hi: optDHi,
          image_url: imgUrl,
          option_a_image_url: optAImg,
          option_b_image_url: optBImg,
          option_c_image_url: optCImg,
          option_d_image_url: optDImg,
          has_diagram: Boolean(imgUrl || optAImg || optBImg || optCImg || optDImg),
          correct_answer: ans,
          difficulty,
          marks: Number.isFinite(marksRaw) && marksRaw > 0 ? marksRaw : 1,
          negative_marks: Number.isFinite(negRaw) && negRaw >= 0 ? negRaw : 0.25,
          explanation: expEn,
          explanation_en: expEn,
          explanation_hi: expHi,
          is_duplicate: false,
          valid: true,
        };

        const existingId = dedupKey ? existingMap.get(dedupKey) : undefined;
        if (dedupKey && (existingId || batchSeen.has(dedupKey))) {
          skippedDuplicatesCount++;
          item.is_duplicate = true;
          preview.push(item);
          if (existingId && !batchSeen.has(dedupKey)) {
            existingMatches.push({ existingId, item });
            if (!subCounts.has(sub.id)) {
              subCounts.set(sub.id, { subject_id: sub.id, subject_name: sub.name, count: 0 });
            }
            if (shouldAttachExisting) {
              subCounts.get(sub.id)!.count += 1;
            }
          }
          batchSeen.add(dedupKey);
          return;
        }

        if (dedupKey) batchSeen.add(dedupKey);
        if (!subCounts.has(sub.id)) {
          subCounts.set(sub.id, { subject_id: sub.id, subject_name: sub.name, count: 0 });
        }
        subCounts.get(sub.id)!.count += 1;

        preview.push(item);
        validItems.push(item);
      });

      const importedIds: string[] = [];
      let attachedExistingCount = 0;

      if (commit) {
        const now = new Date().toISOString();
        const existingExamQIds = new Set(
          exam_id
            ? dbAll<{ question_id: string }>('SELECT question_id FROM exam_questions WHERE exam_id = ?', [exam_id]).map((r) => r.question_id)
            : []
        );
        let orderIdx = existingExamQIds.size;

        db.run('BEGIN TRANSACTION');
        try {
          validItems.forEach((item) => {
            const qId = makeId('q');
            const qCode = getNextQuestionCode();
            const topId = findOrCreateTopic(item.subId, item.topicName);
            db.run(
              `INSERT INTO questions (
                id, question_id_code, subject_id, topic_id, question_en, question_hi,
                option_a_en, option_a_hi, option_b_en, option_b_hi,
                option_c_en, option_c_hi, option_d_en, option_d_hi,
                image_url, option_a_image_url, option_b_image_url, option_c_image_url, option_d_image_url, has_diagram,
                correct_answer, difficulty, marks, negative_marks, explanation, explanation_en, explanation_hi,
                source_type, verification_status, source_exam, source_year, language_mode, exam_category, pyq_year, shift, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin_verified', ?, ?, ?, ?, ?, ?, ?)`,
              [
                qId, qCode, item.subId, topId, item.question_en, item.question_hi,
                item.option_a_en, item.option_a_hi, item.option_b_en, item.option_b_hi,
                item.option_c_en, item.option_c_hi, item.option_d_en, item.option_d_hi,
                item.image_url, item.option_a_image_url, item.option_b_image_url, item.option_c_image_url, item.option_d_image_url,
                item.has_diagram ? 1 : 0,
                item.correct_answer, item.difficulty, item.marks, item.negative_marks,
                item.explanation, item.explanation_en, item.explanation_hi,
                source_type || 'manual', source_exam || null, source_year || null,
                language_mode || 'bilingual', source_exam || null, source_year || null, shift || null, now,
              ]
            );
            importedIds.push(qId);

            if (exam_id && !existingExamQIds.has(qId)) {
              db.run('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
                makeId('eq'),
                exam_id,
                qId,
                orderIdx++,
              ]);
              existingExamQIds.add(qId);
            }
          });

          // If attaching to an exam or Vault file, also link matched existing questions from bank instead of leaving it empty
          if (exam_id && attach_existing !== false) {
            for (const match of existingMatches) {
              if (!existingExamQIds.has(match.existingId)) {
                db.run('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
                  makeId('eq'),
                  exam_id,
                  match.existingId,
                  orderIdx++,
                ]);
                existingExamQIds.add(match.existingId);
                importedIds.push(match.existingId);
                attachedExistingCount++;
              }
            }
          } else if (file_id && attach_existing !== false) {
            const existingFileQIds = new Set(
              dbAll<{ question_id: string }>('SELECT question_id FROM question_file_items WHERE file_id = ?', [file_id]).map(
                (r) => r.question_id
              )
            );
            for (const match of existingMatches) {
              if (!existingFileQIds.has(match.existingId)) {
                existingFileQIds.add(match.existingId);
                importedIds.push(match.existingId);
                attachedExistingCount++;
              }
            }
          }

          if (exam_id) {
            const agg = dbGet<{ c: number; m: number }>(
              `SELECT COUNT(*) as c, COALESCE(SUM(q.marks), COUNT(*)) as m
               FROM exam_questions eq JOIN questions q ON eq.question_id = q.id
               WHERE eq.exam_id = ?`,
              [exam_id]
            );
            const newCount = agg?.c || 0;
            const explicitBulkTotal = Number(total_marks) > 0 ? Number(total_marks) : null;
            const newMarks = explicitBulkTotal ?? (agg?.m || newCount);
            db.run('UPDATE exams SET total_questions = ?, total_marks = ? WHERE id = ?', [newCount, newMarks, exam_id]);
          }

          db.run('COMMIT');
          persistDbImmediate();
        } catch (txErr) {
          try {
            db.run('ROLLBACK');
          } catch {
            // ignore rollback error
          }
          throw txErr;
        }
      }

      const subjectBreakdown = Array.from(subCounts.values()).map((sc) => {
        const existingCnt = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM questions WHERE subject_id = ?', [sc.subject_id])?.c || 0;
        return {
          subject_id: sc.subject_id,
          subject_name: sc.subject_name,
          count: sc.count,
          existing_count: existingCnt,
          total_after: commit ? existingCnt : existingCnt + sc.count,
        };
      });

      const examQuestionCount = exam_id
        ? dbGet<{ c: number }>('SELECT COUNT(*) as c FROM exam_questions WHERE exam_id = ?', [exam_id])?.c || 0
        : undefined;

      const importedQuestions = commit ? fetchQuestionsByIds(importedIds) : [];
      const updatedExam = exam_id ? dbGet<any>('SELECT * FROM exams WHERE id = ?', [exam_id]) : null;
      let vaultInfo: { folder: any; file: any; question_ids?: string[] } | null = null;
      if (commit && importedIds.length > 0) {
        vaultInfo = autoOrganizeIntoVault({
          questionIds: importedIds,
          folderId: folder_id || null,
          folderName: folder_name || null,
          fileId: file_id || null,
          fileName: file_name || null,
          originalFilename: original_filename || null,
          sourceType: source_type || 'official_pyq',
          sourceExam: source_exam || updatedExam?.exam_category || updatedExam?.name || null,
          sourceYear: source_year || null,
          examDate: exam_date || null,
          shift: shift || null,
          tier: tier || null,
          languageMode: language_mode || 'bilingual',
          linkedExamId: exam_id || null,
          totalMarks: Number(total_marks) > 0 ? Number(total_marks) : null,
          publishStatus: publish_status || null,
          startDatetime: start_datetime || null,
          endDatetime: end_datetime || null,
        });
        persistDbImmediate();
      }

      const rawResolvedExamObj =
        updatedExam ||
        (vaultInfo?.file?.published_exam_id
          ? dbGet<any>('SELECT * FROM exams WHERE id = ?', [vaultInfo.file.published_exam_id])
          : null);
      const resolvedExamObj = rawResolvedExamObj
        ? {
            ...rawResolvedExamObj,
            question_ids: dbAll<{ question_id: string }>(
              'SELECT question_id FROM exam_questions WHERE exam_id = ? ORDER BY order_index ASC, rowid ASC',
              [rawResolvedExamObj.id]
            ).map((r) => r.question_id),
          }
        : null;

      res.json({
        importedCount: commit ? importedIds.length : validItems.length,
        totalRows: inputRows.length,
        validCount: validItems.length,
        existingMatchCount: existingMatches.length,
        attachedExistingCount,
        duplicateCount: skippedDuplicatesCount,
        skippedDuplicatesCount,
        errorCount: skippedInvalidCount,
        skippedInvalidCount,
        imported_question_ids: importedIds,
        matched_existing_ids: existingMatches.map((m) => m.existingId),
        questions: importedQuestions,
        exam: resolvedExamObj,
        vault_folder: vaultInfo?.folder || null,
        vault_file: vaultInfo?.file || null,
        vault_question_ids: vaultInfo?.question_ids || undefined,
        preview,
        errors,
        subject_breakdown: subjectBreakdown,
        exam_question_count: examQuestionCount,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Bulk upload processing failed' });
    }
  });

  app.post('/api/questions/ai-organize', requireAdmin, async (req, res) => {
    try {
      const { raw_text, raw_rows, target_subject_id } = req.body || {};
      const targetSub = target_subject_id
        ? dbGet<{ name: string }>('SELECT name FROM subjects WHERE id = ?', [target_subject_id])?.name
        : undefined;

      const allOrganized: any[] = [];
      let usedFastStructuring = false;

      if (Array.isArray(raw_rows) && raw_rows.length > 0) {
        const CHUNK = 20;
        const pendingAiSlices: Array<{ startIdx: number; cleanedSlice: any[]; stashedImages: any[] }> = [];
        const resolvedByIndex = new Map<number, any>();

        for (let i = 0; i < raw_rows.length; i++) {
          const orig = raw_rows[i] || {};
          const m = buildNormalizedRowMap(orig);
          const qEn = getRowField(m, ['question_en', 'question en', 'question', 'q_en', 'q']);
          const qHi = getRowField(m, ['question_hi', 'question hi', 'q_hi']);
          const optA = getRowField(m, ['option_a_en', 'option a en', 'option a', 'opt_a', 'a']);
          const optAHi = getRowField(m, ['option_a_hi', 'option a hi', 'opt_a_hi']);
          const optB = getRowField(m, ['option_b_en', 'option b en', 'option b', 'opt_b', 'b']);
          const optBHi = getRowField(m, ['option_b_hi', 'option b hi', 'opt_b_hi']);
          const optC = getRowField(m, ['option_c_en', 'option c en', 'option c', 'opt_c', 'c']);
          const optCHi = getRowField(m, ['option_c_hi', 'option c hi', 'opt_c_hi']);
          const optD = getRowField(m, ['option_d_en', 'option d en', 'option d', 'opt_d', 'd']);
          const optDHi = getRowField(m, ['option_d_hi', 'option d hi', 'opt_d_hi']);
          const rawAns = getRowField(m, ['correct_answer', 'correct answer', 'answer', 'ans', 'key']);
          const ans = normalizeAnswerLetter(rawAns, { a: optA, b: optB, c: optC, d: optD, aHi: optAHi, bHi: optBHi, cHi: optCHi, dHi: optDHi });
          const subName = getRowField(m, ['subject', 'subject_name', 'subject name', 'section', 'category']);

          const imgUrl = persistOrSanitizeBulkImageUrl(getRowField(m, ['image_url', 'image', 'diagram', 'diagram_url', 'question_image', 'question_image_url']), false);
          const optAImg = persistOrSanitizeBulkImageUrl(getRowField(m, ['option_a_image_url', 'option a image url', 'opt_a_image', 'option_a_image', 'option a image', 'opt_a_img', 'option_a_img', 'a_image', 'a_image_url']), false);
          const optBImg = persistOrSanitizeBulkImageUrl(getRowField(m, ['option_b_image_url', 'option b image url', 'opt_b_image', 'option_b_image', 'option b image', 'opt_b_img', 'option_b_img', 'b_image', 'b_image_url']), false);
          const optCImg = persistOrSanitizeBulkImageUrl(getRowField(m, ['option_c_image_url', 'option c image url', 'opt_c_image', 'option_c_image', 'option c image', 'opt_c_img', 'option_c_img', 'c_image', 'c_image_url']), false);
          const optDImg = persistOrSanitizeBulkImageUrl(getRowField(m, ['option_d_image_url', 'option d image url', 'opt_d_image', 'option_d_image', 'option d image', 'opt_d_img', 'option_d_img', 'd_image', 'd_image_url']), false);

          // Fast local organization for rows that already contain complete structured MCQ data (avoids timeouts on 100+ row files)
          const hasQContent = Boolean(qEn || qHi || imgUrl);
          const hasAllOpts = Boolean(
            (optA || optAHi || optAImg) &&
            (optB || optBHi || optBImg) &&
            (optC || optCHi || optCImg) &&
            (optD || optDHi || optDImg)
          );
          if (hasQContent && hasAllOpts && ans && (subName || targetSub)) {
            usedFastStructuring = true;
            const resolvedSub = findOrCreateSubject(subName || targetSub);
            const diffRaw = getRowField(m, ['difficulty', 'level', 'difficulty_level']).toLowerCase();
            const expFull = getRowField(m, ['explanation', 'explanation_en', 'solution', 'rationale']);
            const expHi = getRowField(m, ['explanation_hi', 'solution_hi']);
            resolvedByIndex.set(i, {
              question_en: qEn || qHi || '',
              question_hi: qHi || '',
              option_a_en: optA || optAHi || '',
              option_a_hi: optAHi || '',
              option_b_en: optB || optBHi || '',
              option_b_hi: optBHi || '',
              option_c_en: optC || optCHi || '',
              option_c_hi: optCHi || '',
              option_d_en: optD || optDHi || '',
              option_d_hi: optDHi || '',
              correct_answer: ans,
              subject_id: resolvedSub.id,
              subject_name: resolvedSub.name,
              topic_name: getRowField(m, ['topic', 'topic_name', 'chapter']) || undefined,
              difficulty: ['easy', 'medium', 'hard'].includes(diffRaw) ? diffRaw : 'medium',
              marks: Number(getRowField(m, ['marks', 'positive_marks'])) || 1,
              negative_marks: Number(getRowField(m, ['negative_marks', 'neg_marks'])) || 0.25,
              explanation: expFull,
              explanation_en: expFull,
              explanation_hi: expHi || '',
              image_url: imgUrl || undefined,
              option_a_image_url: optAImg || undefined,
              option_b_image_url: optBImg || undefined,
              option_c_image_url: optCImg || undefined,
              option_d_image_url: optDImg || undefined,
              has_diagram: Boolean(imgUrl || optAImg || optBImg || optCImg || optDImg),
              language: qEn && qHi ? 'bilingual' : qHi ? 'hi' : 'en',
            });
          } else {
            // Strip large data:image blobs before sending to Gemini, stash them safely to reattach after Gemini responds
            const stripped = { ...orig };
            for (const imgKey of [
              'image_url', 'image', 'diagram', 'diagram_url',
              'option_a_image_url', 'option_b_image_url', 'option_c_image_url', 'option_d_image_url',
              'opt_a_image', 'opt_b_image', 'opt_c_image', 'opt_d_image',
              'option_a_image', 'option_b_image', 'option_c_image', 'option_d_image',
            ]) {
              if (stripped[imgKey]) delete stripped[imgKey];
            }
            if (imgUrl) stripped.has_diagram = true;
            pendingAiSlices.push({
              startIdx: i,
              cleanedSlice: [stripped],
              stashedImages: [{ imgUrl, optAImg, optBImg, optCImg, optDImg }],
            });
          }
        }

        // Batch any incomplete rows into chunks of CHUNK and run with concurrency=2
        const mergedChunks: Array<{ indices: number[]; rows: any[]; stashed: any[] }> = [];
        for (let k = 0; k < pendingAiSlices.length; k += CHUNK) {
          const group = pendingAiSlices.slice(k, k + CHUNK);
          mergedChunks.push({
            indices: group.map((g) => g.startIdx),
            rows: group.flatMap((g) => g.cleanedSlice),
            stashed: group.flatMap((g) => g.stashedImages),
          });
        }

        const AI_CONCURRENCY = 2;
        for (let c = 0; c < mergedChunks.length; c += AI_CONCURRENCY) {
          const batchGroup = mergedChunks.slice(c, c + AI_CONCURRENCY);
          await Promise.all(
            batchGroup.map(async (chunk) => {
              const batchQs = await generateQuestionsWithGemini({
                promptText: `${targetSub ? `Preferred Subject: ${targetSub}\n` : ''}Organize and enrich all ${chunk.rows.length} MCQ rows below into full bilingual format:\n${JSON.stringify(chunk.rows)}`,
                languageMode: 'bilingual',
                countHint: chunk.rows.length,
              });
              batchQs.forEach((q, qIdx) => {
                const origIdx = chunk.indices[qIdx] ?? chunk.indices[chunk.indices.length - 1];
                const stash = chunk.stashed[qIdx];
                if (stash) {
                  if (stash.imgUrl && !q.image_url) q.image_url = stash.imgUrl;
                  if (stash.optAImg && !q.option_a_image_url) q.option_a_image_url = stash.optAImg;
                  if (stash.optBImg && !q.option_b_image_url) q.option_b_image_url = stash.optBImg;
                  if (stash.optCImg && !q.option_c_image_url) q.option_c_image_url = stash.optCImg;
                  if (stash.optDImg && !q.option_d_image_url) q.option_d_image_url = stash.optDImg;
                  if (q.image_url || q.option_a_image_url || q.option_b_image_url || q.option_c_image_url || q.option_d_image_url) {
                    q.has_diagram = true;
                  }
                }
                resolvedByIndex.set(origIdx, q);
              });
            })
          );
        }

        for (let i = 0; i < raw_rows.length; i++) {
          const item = resolvedByIndex.get(i);
          if (item) allOrganized.push(item);
        }
      } else {
        const rawStr = String(raw_text || '').trim();
        if (!rawStr) {
          res.status(400).json({ error: 'Input text or rows required for AI organization' });
          return;
        }
        // Strip inline base64 blobs from raw text so Gemini doesn't blow token limits on pasted CSVs
        const inputStr = rawStr.replace(/data:image\/[^"'\s,]+/gi, '[DIAGRAM_IMAGE]');
        const batchQs = await generateQuestionsWithGemini({
          promptText: `${targetSub ? `Preferred Subject: ${targetSub}\n` : ''}${inputStr}`,
          languageMode: 'bilingual',
        });
        allOrganized.push(...batchQs);
      }

      const subjectBreakdown: Record<string, number> = {};
      const difficultyBreakdown = { easy: 0, medium: 0, hard: 0 };
      allOrganized.forEach((q) => {
        const sn = q.subject_name || 'General Studies';
        subjectBreakdown[sn] = (subjectBreakdown[sn] || 0) + 1;
        if (q.difficulty in difficultyBreakdown) {
          difficultyBreakdown[q.difficulty as 'easy' | 'medium' | 'hard'] += 1;
        }
      });

      res.json({
        questions: allOrganized,
        subject_breakdown: subjectBreakdown,
        difficulty_breakdown: difficultyBreakdown,
        model_used: usedFastStructuring && allOrganized.length > 0 ? `${GEMINI_MODEL} + Direct Structuring` : GEMINI_MODEL,
      });
    } catch (err: any) {
      res.status(500).json({ error: formatReadableGeminiError(err) || 'AI Question Organization failed' });
    }
  });

  app.post('/api/questions/ai-save', requireAdmin, (req, res) => {
    try {
      const {
        questions,
        exam_id,
        create_exam,
        source_type,
        folder_id,
        folder_name,
        file_id,
        file_name,
        original_filename,
        source_exam,
        source_year,
        exam_date,
        shift,
        tier,
        total_marks,
        publish_status,
        start_datetime,
        end_datetime,
      } = req.body || {};
      const qList: any[] = Array.isArray(questions) ? questions : [];
      const now = new Date().toISOString();
      const savedIds: string[] = [];
      let skippedDuplicates = 0;

      const existingMap = new Map<string, string>();
      dbAll<{ id: string; question_en: string }>('SELECT id, question_en FROM questions').forEach((r) => {
        const key = (r.question_en || '').trim().toLowerCase();
        if (key && !existingMap.has(key)) existingMap.set(key, r.id);
      });

      const matchedExistingIds: string[] = [];
      let targetExamId = exam_id;
      let targetExamName = exam_id ? dbGet<{ name: string }>('SELECT name FROM exams WHERE id = ?', [exam_id])?.name : '';
      let examCreated = false;
      const explicitExamTotalMarks = Number(create_exam?.total_marks ?? total_marks) > 0
        ? Number(create_exam?.total_marks ?? total_marks)
        : null;

      db.run('BEGIN TRANSACTION');
      try {
        let totalQ = dbGet<{ cnt: number }>('SELECT COUNT(*) as cnt FROM questions')?.cnt || 0;
        for (const q of qList) {
          const key = String(q.question_en || q.question_hi || q.image_url || '').trim().toLowerCase();
          const hasAnyOpt = Boolean(
            q.option_a_en || q.option_a_hi || q.option_a_image_url ||
            q.option_b_en || q.option_b_hi || q.option_b_image_url ||
            q.option_c_en || q.option_c_hi || q.option_c_image_url ||
            q.option_d_en || q.option_d_hi || q.option_d_image_url
          );
          if (!key && !hasAnyOpt) continue;
          const dupId = key ? existingMap.get(key) : undefined;
          if (dupId) {
            skippedDuplicates++;
            matchedExistingIds.push(dupId);
            continue;
          }
          totalQ++;
          const qId = makeId('q');
          if (key) existingMap.set(key, qId);
          const sub = findOrCreateSubject(q.subject_name, undefined, q.subject_id);
          const topId = findOrCreateTopic(sub.id, q.topic_name);
          const imgUrl = persistOrSanitizeBulkImageUrl(q.image_url, true);
          const optAImg = persistOrSanitizeBulkImageUrl(q.option_a_image_url, true);
          const optBImg = persistOrSanitizeBulkImageUrl(q.option_b_image_url, true);
          const optCImg = persistOrSanitizeBulkImageUrl(q.option_c_image_url, true);
          const optDImg = persistOrSanitizeBulkImageUrl(q.option_d_image_url, true);
          db.run(
            `INSERT INTO questions (
              id, question_id_code, subject_id, topic_id, question_en, question_hi,
              option_a_en, option_a_hi, option_b_en, option_b_hi,
              option_c_en, option_c_hi, option_d_en, option_d_hi,
              image_url, option_a_image_url, option_b_image_url, option_c_image_url, option_d_image_url, has_diagram,
              correct_answer, difficulty, marks, negative_marks, explanation, explanation_en, explanation_hi,
              source_type, verification_status, language_mode, exam_category, pyq_year, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ai_verified', 'bilingual', ?, ?, ?)`,
            [
              qId, `BDC-Q${String(totalQ).padStart(4, '0')}`, sub.id, topId,
              q.question_en || q.question_hi || '', q.question_hi || '',
              q.option_a_en || '', q.option_a_hi || '', q.option_b_en || '', q.option_b_hi || '',
              q.option_c_en || '', q.option_c_hi || '', q.option_d_en || '', q.option_d_hi || '',
              imgUrl, optAImg, optBImg, optCImg, optDImg,
              (imgUrl || optAImg || optBImg || optCImg || optDImg || q.has_diagram) ? 1 : 0,
              normalizeAnswerLetter(q.correct_answer) || 'A', q.difficulty || 'medium',
              Number(q.marks) || 2, Number(q.negative_marks ?? 0.5),
              q.explanation || q.explanation_en || '', q.explanation_en || q.explanation || '', q.explanation_hi || '',
              source_type || 'ai_generated', q.pyq_exam || null, q.pyq_year || null, now,
            ]
          );
          savedIds.push(qId);
        }

        const examQuestionIds = [...savedIds, ...matchedExistingIds];

        if (create_exam && !targetExamId) {
          targetExamId = makeId('exam');
          targetExamName = create_exam.name || 'AI Generated CBT Assessment';
          db.run(
            `INSERT INTO exams (id, name, description, duration_minutes, total_questions, total_marks, negative_marks, start_datetime, end_datetime, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              targetExamId,
              targetExamName,
              create_exam.description || 'AI Organized Bilingual Exam',
              Number(create_exam.duration_minutes) || 60,
              examQuestionIds.length,
              explicitExamTotalMarks ?? examQuestionIds.length * 2,
              Number(create_exam.negative_marks ?? 0.5),
              create_exam.start_datetime || start_datetime || now,
              create_exam.end_datetime || end_datetime || new Date(Date.now() + 365 * 86400000).toISOString(),
              create_exam.status || publish_status || 'draft',
              now,
            ]
          );
          examCreated = true;
        }

        if (targetExamId && examQuestionIds.length > 0) {
          const existingEq = new Set(
            dbAll<{ question_id: string }>('SELECT question_id FROM exam_questions WHERE exam_id = ?', [targetExamId]).map((r) => r.question_id)
          );
          let startOrd = existingEq.size;
          examQuestionIds.forEach((qid) => {
            if (!existingEq.has(qid)) {
              db.run('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
                makeId('eq'),
                targetExamId,
                qid,
                startOrd++,
              ]);
              existingEq.add(qid);
            }
          });
          const agg = dbGet<{ c: number; m: number }>(
            `SELECT COUNT(*) as c, COALESCE(SUM(q.marks), COUNT(*)) as m
             FROM exam_questions eq JOIN questions q ON eq.question_id = q.id WHERE eq.exam_id = ?`,
            [targetExamId]
          );
          db.run('UPDATE exams SET total_questions = ?, total_marks = ? WHERE id = ?', [
            agg?.c || 0,
            explicitExamTotalMarks ?? (agg?.m || 0),
            targetExamId,
          ]);
        }
        db.run('COMMIT');
        persistDbImmediate();
      } catch (txErr) {
        try {
          db.run('ROLLBACK');
        } catch {
          // ignore
        }
        throw txErr;
      }

      const allSavedQuestionIds = [...savedIds, ...matchedExistingIds];
      const savedQuestions = fetchQuestionsByIds(allSavedQuestionIds);
      const vaultInfo = allSavedQuestionIds.length > 0
        ? autoOrganizeIntoVault({
            questionIds: allSavedQuestionIds,
            folderId: folder_id || null,
            folderName: folder_name || null,
            fileId: file_id || null,
            fileName: file_name || null,
            originalFilename: original_filename || null,
            sourceType: source_type || 'ai_generated',
            sourceExam: source_exam || qList[0]?.pyq_exam || create_exam?.name || null,
            sourceYear: source_year || qList[0]?.pyq_year || null,
            examDate: exam_date || null,
            shift: shift || null,
            tier: tier || null,
            linkedExamId: targetExamId || null,
            totalMarks: explicitExamTotalMarks,
            publishStatus: create_exam?.status || publish_status || null,
            startDatetime: create_exam?.start_datetime || start_datetime || null,
            endDatetime: create_exam?.end_datetime || end_datetime || null,
          })
        : null;
      if (vaultInfo) persistDbImmediate();
      const rawSavedExam = targetExamId
        ? dbGet<any>('SELECT * FROM exams WHERE id = ?', [targetExamId])
        : vaultInfo?.file?.published_exam_id
        ? dbGet<any>('SELECT * FROM exams WHERE id = ?', [vaultInfo.file.published_exam_id])
        : null;
      const savedExam = rawSavedExam
        ? {
            ...rawSavedExam,
            question_ids: dbAll<{ question_id: string }>(
              'SELECT question_id FROM exam_questions WHERE exam_id = ? ORDER BY order_index ASC, rowid ASC',
              [rawSavedExam.id]
            ).map((r) => r.question_id),
          }
        : null;

      res.json({
        saved_count: savedIds.length,
        skipped_duplicates: skippedDuplicates,
        exam_id: targetExamId || vaultInfo?.file?.published_exam_id || null,
        exam_name: targetExamName || savedExam?.name || null,
        exam_created: examCreated,
        exam: savedExam,
        vault_folder: vaultInfo?.folder || null,
        vault_file: vaultInfo?.file || null,
        vault_question_ids: vaultInfo?.question_ids || undefined,
        questions: savedQuestions,
        question_ids: allSavedQuestionIds,
        message: `Saved ${savedIds.length} new bilingual questions${matchedExistingIds.length && targetExamName ? ` (+ ${matchedExistingIds.length} linked from bank)` : ''}${targetExamName ? ` into "${targetExamName}"` : ''}.`,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to save AI organized questions' });
    }
  });

  // -------------------- STUDENT MANAGEMENT --------------------
  app.get('/api/students', requireAdmin, (req, res) => {
    const { search, status, admit_card } = req.query;
    const clauses = ["u.role = 'student'"];
    const params: any[] = [];

    if (status && status !== 'all') {
      clauses.push('u.status = ?');
      params.push(status);
    }
    if (admit_card === 'released') {
      clauses.push('u.admit_card_enabled = 1');
    } else if (admit_card === 'withheld') {
      clauses.push('u.admit_card_enabled = 0');
    }
    if (search) {
      clauses.push('(LOWER(u.name) LIKE ? OR LOWER(u.email) LIKE ? OR LOWER(u.roll_number) LIKE ? OR LOWER(u.mobile) LIKE ?)');
      const term = `%${String(search).toLowerCase()}%`;
      params.push(term, term, term, term);
    }

    const rows = dbAll(
      `SELECT u.id, u.name, u.email, u.mobile, u.roll_number, u.role, u.status, u.dob, u.gender, u.category,
        u.guardian_name, u.address, u.qualification, u.target_exam, u.admit_card_enabled, u.email_verified,
        u.assigned_exam_id, e.name as assigned_exam_name, u.seat_number, u.entry_token, u.created_at,
        (SELECT COUNT(*) FROM exam_attempts ea WHERE ea.student_id = u.id) as attempt_count
       FROM users u
       LEFT JOIN exams e ON u.assigned_exam_id = e.id
       WHERE ${clauses.join(' AND ')}
       ORDER BY u.created_at DESC`,
      params
    );
    res.json(rows);
  });

  app.post('/api/students', requireAdmin, (req, res) => {
    try {
      const { name, email, mobile, roll_number, password, status } = req.body || {};
      if (!name || !email) {
        res.status(400).json({ error: 'Name and Email are required' });
        return;
      }
      const cleanEmail = String(email).trim().toLowerCase();
      if (dbGet('SELECT id FROM users WHERE LOWER(email) = ?', [cleanEmail])) {
        res.status(400).json({ error: 'A student with this email already exists' });
        return;
      }
      const id = makeId('stu');
      const roll = roll_number || `ROLL-2026-${Math.floor(100 + Math.random() * 900)}`;
      const now = new Date().toISOString();
      dbRun(
        `INSERT INTO users (id, name, email, mobile, roll_number, password_hash, role, status, admit_card_enabled, email_verified, entry_token, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'student', ?, 1, 1, ?, ?, ?)`,
        [
          id,
          name.trim(),
          cleanEmail,
          mobile || '',
          roll,
          hashPassword(password || 'student123'),
          status || 'active',
          `GATE-${roll.replace(/[^0-9]/g, '').slice(-6) || '100001'}`,
          now,
          now,
        ]
      );
      res.status(201).json(sanitizeUser(dbGet('SELECT * FROM users WHERE id = ?', [id])));
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to register student' });
    }
  });

  app.put('/api/students/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const existing = dbGet<any>('SELECT * FROM users WHERE id = ?', [id]);
    if (!existing) {
      res.status(404).json({ error: 'Student not found' });
      return;
    }
    const { name, email, mobile, roll_number, status } = req.body || {};
    dbRun(
      'UPDATE users SET name = ?, email = ?, mobile = ?, roll_number = ?, status = ?, updated_at = ? WHERE id = ?',
      [
        name ?? existing.name,
        email ?? existing.email,
        mobile ?? existing.mobile,
        roll_number ?? existing.roll_number,
        status ?? existing.status,
        new Date().toISOString(),
        id,
      ]
    );
    res.json(sanitizeUser(dbGet('SELECT * FROM users WHERE id = ?', [id])));
  });

  app.post('/api/students/:id/reset-password', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const { new_password } = req.body || {};
    if (!new_password || String(new_password).length < 4) {
      res.status(400).json({ error: 'Password must be at least 4 characters' });
      return;
    }
    dbRun('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [
      hashPassword(String(new_password)),
      new Date().toISOString(),
      id,
    ]);
    res.json({ success: true });
  });

  app.delete('/api/students/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    dbRun('DELETE FROM candidate_verifications WHERE student_id = ?', [id]);
    dbRun('DELETE FROM results WHERE student_id = ?', [id]);
    dbRun('DELETE FROM exam_attempts WHERE student_id = ?', [id]);
    dbRun("DELETE FROM users WHERE id = ? AND role = 'student'", [id]);
    persistDbImmediate();
    res.json({ success: true });
  });

  app.post('/api/students/bulk-import', requireAdmin, (req, res) => {
    try {
      const { students, exam_id } = req.body || {};
      const list: any[] = Array.isArray(students) ? students : [];
      const now = new Date().toISOString();
      let importedCount = 0;
      let skippedCount = 0;
      const importedStudents: any[] = [];

      list.forEach((s, idx) => {
        const name = String(s.name || '').trim();
        if (!name) {
          skippedCount++;
          return;
        }
        const roll = String(s.roll_number || '').trim() || `ROLL-2026-${Math.floor(1000 + Math.random() * 9000)}`;
        const email = String(s.email || '').trim().toLowerCase() || `${roll.toLowerCase()}@pariksha.local`;
        const dup = dbGet('SELECT id FROM users WHERE LOWER(email) = ? OR LOWER(roll_number) = ?', [email, roll.toLowerCase()]);
        if (dup) {
          skippedCount++;
          return;
        }
        const id = makeId('stu');
        const seat = s.seat_number || `Desk-${idx + 1}`;
        const entryToken = `GATE-${roll.replace(/[^0-9]/g, '').slice(-6) || String(100001 + idx)}`;
        dbRun(
          `INSERT INTO users (
            id, name, email, mobile, roll_number, password_hash, role, status,
            dob, gender, category, guardian_name, admit_card_enabled, email_verified,
            assigned_exam_id, seat_number, entry_token, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'student', 'active', ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?)`,
          [
            id, name, email, s.mobile || '', roll, hashPassword(String(s.password || '123456')),
            s.dob || '', s.gender || 'Male', s.category || 'General', s.guardian_name || '',
            exam_id || null, seat, entryToken, now, now,
          ]
        );
        importedCount++;
        importedStudents.push(sanitizeUser(dbGet('SELECT * FROM users WHERE id = ?', [id])));
      });

      res.json({
        imported_count: importedCount,
        importedCount,
        skipped_count: skippedCount,
        students: importedStudents,
        message: `Successfully imported ${importedCount} candidates (${skippedCount} skipped).`,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Bulk student import failed' });
    }
  });

  app.get('/api/students/:id/performance', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const student = dbGet<any>('SELECT * FROM users WHERE id = ?', [id]);
    if (!student) {
      res.status(404).json({ error: 'Student not found' });
      return;
    }
    const results = dbAll<any>(
      `SELECT r.*, e.name as exam_name
       FROM results r LEFT JOIN exams e ON r.exam_id = e.id
       WHERE r.student_id = ? ORDER BY r.created_at DESC`,
      [id]
    );
    const totalAttempts = results.length;
    const avgScore = totalAttempts > 0 ? Number((results.reduce((a, r) => a + Number(r.final_score || 0), 0) / totalAttempts).toFixed(2)) : 0;
    const highestScore = totalAttempts > 0 ? Math.max(...results.map((r) => Number(r.final_score || 0))) : 0;
    const avgPercentage = totalAttempts > 0 ? Number((results.reduce((a, r) => a + Number(r.percentage || 0), 0) / totalAttempts).toFixed(1)) : 0;

    res.json({
      student: sanitizeUser(student),
      stats: { totalAttempts, avgScore, highestScore, avgPercentage },
      results,
    });
  });

  app.get('/api/admin/exam-access-mode', requireAdmin, (_req, res) => {
    res.json({ mode: getSetting('exam_access_mode', 'custom_or_open') });
  });

  app.post('/api/admin/exam-access-mode', requireAdmin, (req, res) => {
    const mode = req.body?.mode === 'strict_assigned' ? 'strict_assigned' : 'custom_or_open';
    setSetting('exam_access_mode', mode);
    res.json({
      mode,
      message: mode === 'strict_assigned'
        ? 'Strict Seat Mode enabled: Candidates can only see their assigned exam.'
        : 'Custom / Open Access Mode enabled.',
    });
  });

  app.post('/api/students/:id/assign-exam', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const { assigned_exam_id, seat_number } = req.body || {};
    dbRun('UPDATE users SET assigned_exam_id = ?, seat_number = COALESCE(?, seat_number), updated_at = ? WHERE id = ?', [
      assigned_exam_id || null,
      seat_number ?? null,
      new Date().toISOString(),
      id,
    ]);
    res.json({ success: true, message: 'Candidate exam and seat allocation saved.' });
  });

  app.post('/api/students/batch-assign-exam', requireAdmin, (req, res) => {
    const { student_ids, assigned_exam_id, seat_prefix } = req.body || {};
    const ids: string[] = Array.isArray(student_ids) ? student_ids : [];
    const now = new Date().toISOString();
    ids.forEach((id, idx) => {
      const seat = seat_prefix ? `${seat_prefix}${idx + 1}` : null;
      dbRun('UPDATE users SET assigned_exam_id = ?, seat_number = COALESCE(?, seat_number), updated_at = ? WHERE id = ?', [
        assigned_exam_id || null,
        seat,
        now,
        id,
      ]);
    });
    res.json({ success: true, message: `Assigned exam to ${ids.length} candidates.` });
  });

  app.get('/api/students/pending', requireAdmin, (_req, res) => {
    const rows = dbAll("SELECT * FROM users WHERE role = 'student' AND status = 'pending' ORDER BY created_at DESC");
    res.json(rows.map(sanitizeUser));
  });

  app.post('/api/students/approve-all', requireAdmin, (_req, res) => {
    const pendingCount =
      dbGet<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE role = 'student' AND status = 'pending'")?.c || 0;
    if (pendingCount === 0) {
      res.json({ success: true, approved_count: 0, message: 'No pending student registrations to approve.' });
      return;
    }
    dbRun("UPDATE users SET status = 'active', email_verified = 1, updated_at = ? WHERE role = 'student' AND status = 'pending'", [
      new Date().toISOString(),
    ]);
    persistDbImmediate();
    res.json({
      success: true,
      approved_count: pendingCount,
      message: `Approved & activated ${pendingCount} pending student${pendingCount === 1 ? '' : 's'}!`,
    });
  });

  app.post('/api/students/:id/approve', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    dbRun("UPDATE users SET status = 'active', email_verified = 1, updated_at = ? WHERE id = ?", [
      new Date().toISOString(),
      id,
    ]);
    persistDbImmediate();
    res.json({ success: true, message: 'Candidate registration approved & activated!' });
  });

  app.get('/api/students/admit-card-summary', requireAdmin, (_req, res) => {
    const total = dbGet<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE role = 'student'")?.c || 0;
    const released = dbGet<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE role = 'student' AND admit_card_enabled = 1")?.c || 0;
    res.json({
      total_students: total,
      released_count: released,
      withheld_count: Math.max(0, total - released),
      policy: released === total ? 'ALL_RELEASED' : released === 0 ? 'ALL_WITHHELD' : 'CUSTOM',
    });
  });

  app.post('/api/students/:id/admit-card', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const enabled = req.body?.enabled !== false ? 1 : 0;
    dbRun('UPDATE users SET admit_card_enabled = ? WHERE id = ?', [enabled, id]);
    res.json({ success: true, message: `Admit card ${enabled ? 'released' : 'withheld'}.` });
  });

  app.post('/api/students/batch-admit-card', requireAdmin, (req, res) => {
    const ids: string[] = Array.isArray(req.body?.student_ids) ? req.body.student_ids : [];
    const enabled = req.body?.enabled !== false ? 1 : 0;
    ids.forEach((id) => dbRun('UPDATE users SET admit_card_enabled = ? WHERE id = ?', [enabled, id]));
    res.json({ success: true, message: `Updated admit cards for ${ids.length} candidates.` });
  });

  app.post('/api/students/all-admit-card', requireAdmin, (req, res) => {
    const enabled = req.body?.enabled !== false ? 1 : 0;
    dbRun("UPDATE users SET admit_card_enabled = ? WHERE role = 'student'", [enabled]);
    res.json({ success: true, message: `Admit cards ${enabled ? 'released' : 'withheld'} for all students.` });
  });

  // -------------------- GATE VERIFICATION --------------------
  app.get('/api/verification/exams', requireAdmin, (_req, res) => {
    const exams = dbAll<any>(
      `SELECT e.*,
        (SELECT COUNT(*) FROM users u WHERE u.role = 'student') as total_candidates,
        (SELECT COUNT(*) FROM candidate_verifications cv WHERE cv.exam_id = e.id AND cv.verification_status = 'verified') as verified_count
       FROM exams e ORDER BY e.created_at DESC`
    ).map((e) => ({
      ...e,
      pending_count: Math.max(0, (e.total_candidates || 0) - (e.verified_count || 0)),
    }));
    res.json({
      exams,
      require_gate_verification: getSetting('require_gate_verification', 'false') === 'true',
    });
  });

  app.get('/api/verification/exams/:examId/candidates', requireAdmin, (req, res) => {
    const examId = String(req.params.examId);
    const search = String(req.query.search || '').toLowerCase();
    const statusFilter = String(req.query.status || 'all');

    const exam = dbGet<any>('SELECT name FROM exams WHERE id = ?', [examId]);
    const students = dbAll<any>("SELECT * FROM users WHERE role = 'student' ORDER BY created_at DESC");

    let candidates = students.map((s) => {
      const cv = dbGet<any>('SELECT * FROM candidate_verifications WHERE exam_id = ? AND student_id = ?', [examId, s.id]);
      const att = dbGet<any>('SELECT status FROM exam_attempts WHERE exam_id = ? AND student_id = ? ORDER BY start_time DESC LIMIT 1', [
        examId,
        s.id,
      ]);
      return {
        student_id: s.id,
        student_name: s.name,
        roll_number: s.roll_number,
        email: s.email,
        mobile: s.mobile,
        guardian_name: s.guardian_name,
        category: s.category,
        exam_id: examId,
        exam_name: exam?.name || 'CBT Examination',
        registration_status: s.status,
        verification_status: cv?.verification_status || 'pending',
        seat_number: cv?.seat_number || s.seat_number || null,
        entry_token: cv?.entry_token || s.entry_token || null,
        desk_notes: cv?.desk_notes || null,
        verified_at: cv?.verified_at || null,
        verified_by: cv?.verified_by || null,
        admit_card_enabled: s.admit_card_enabled,
        attempt_status: att?.status || 'not_started',
      };
    });

    const stats = {
      total: candidates.length,
      verified: candidates.filter((c) => c.verification_status === 'verified').length,
      pending: candidates.filter((c) => c.verification_status === 'pending').length,
      rejected: candidates.filter((c) => c.verification_status === 'rejected').length,
    };

    if (statusFilter !== 'all') {
      candidates = candidates.filter((c) => c.verification_status === statusFilter);
    }
    if (search) {
      candidates = candidates.filter(
        (c) =>
          (c.student_name || '').toLowerCase().includes(search) ||
          (c.roll_number || '').toLowerCase().includes(search) ||
          (c.email || '').toLowerCase().includes(search)
      );
    }

    res.json({
      candidates,
      stats,
      require_gate_verification: getSetting('require_gate_verification', 'false') === 'true',
    });
  });

  app.get('/api/verification/lookup', requireAdmin, (req, res) => {
    const examId = String(req.query.exam_id || '');
    const identifier = String(req.query.identifier || '').trim();
    if (!identifier) {
      res.status(400).json({ error: 'Search identifier required' });
      return;
    }

    let searchRoll = identifier;
    try {
      if (identifier.startsWith('{')) {
        const parsed = JSON.parse(identifier);
        searchRoll = parsed.roll_number || parsed.roll || parsed.email || identifier;
      }
    } catch {
      // plain string
    }

    const s = dbGet<any>(
      "SELECT * FROM users WHERE role = 'student' AND (LOWER(roll_number) = LOWER(?) OR LOWER(email) = LOWER(?) OR mobile = ? OR LOWER(entry_token) = LOWER(?))",
      [searchRoll, searchRoll, searchRoll, searchRoll]
    );
    if (!s) {
      res.status(404).json({ error: `No registered candidate found matching "${searchRoll}"` });
      return;
    }

    const targetExamId = examId || s.assigned_exam_id || '';
    const exam = targetExamId ? dbGet<any>('SELECT name FROM exams WHERE id = ?', [targetExamId]) : null;
    const cv = targetExamId
      ? dbGet<any>('SELECT * FROM candidate_verifications WHERE exam_id = ? AND student_id = ?', [targetExamId, s.id])
      : null;

    res.json({
      candidate: {
        student_id: s.id,
        student_name: s.name,
        roll_number: s.roll_number,
        email: s.email,
        mobile: s.mobile,
        guardian_name: s.guardian_name,
        category: s.category,
        exam_id: targetExamId,
        exam_name: exam?.name || 'General CBT Assessment',
        registration_status: s.status,
        verification_status: cv?.verification_status || 'pending',
        seat_number: cv?.seat_number || s.seat_number || null,
        entry_token: cv?.entry_token || s.entry_token || `GATE-${(s.roll_number || '').replace(/[^0-9]/g, '').slice(-6) || '000001'}`,
        desk_notes: cv?.desk_notes || null,
        verified_at: cv?.verified_at || null,
        verified_by: cv?.verified_by || null,
      },
    });
  });

  app.post('/api/verification/verify', requireAdmin, (req: AuthedRequest, res) => {
    const { exam_id, student_id, status, seat_number, desk_notes } = req.body || {};
    const now = new Date().toISOString();
    const stu = dbGet<any>('SELECT roll_number, seat_number, entry_token FROM users WHERE id = ?', [student_id]);
    const finalSeat = seat_number || stu?.seat_number || null;
    const finalToken = stu?.entry_token || `GATE-${(stu?.roll_number || '').replace(/[^0-9]/g, '').slice(-6) || '000001'}`;

    dbRun(
      `INSERT INTO candidate_verifications (id, exam_id, student_id, verification_status, seat_number, entry_token, desk_notes, verified_at, verified_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(exam_id, student_id) DO UPDATE SET
         verification_status = excluded.verification_status,
         seat_number = COALESCE(excluded.seat_number, candidate_verifications.seat_number),
         desk_notes = excluded.desk_notes,
         verified_at = excluded.verified_at,
         verified_by = excluded.verified_by`,
      [makeId('ver'), exam_id, student_id, status, finalSeat, finalToken, desk_notes || null, now, req.auth?.name || 'Invigilator', now]
    );

    if (finalSeat) {
      dbRun('UPDATE users SET seat_number = ? WHERE id = ?', [finalSeat, student_id]);
    }

    const updated = dbGet('SELECT * FROM candidate_verifications WHERE exam_id = ? AND student_id = ?', [exam_id, student_id]);
    res.json({
      verification: updated,
      message: `Candidate ${status === 'verified' ? 'verified & admitted' : `marked ${status}`}.`,
    });
  });

  app.post('/api/verification/bulk-verify', requireAdmin, (req: AuthedRequest, res) => {
    const { exam_id, student_ids, status } = req.body || {};
    const ids: string[] = Array.isArray(student_ids) ? student_ids : [];
    const now = new Date().toISOString();
    ids.forEach((sid) => {
      dbRun(
        `INSERT INTO candidate_verifications (id, exam_id, student_id, verification_status, verified_at, verified_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(exam_id, student_id) DO UPDATE SET verification_status = excluded.verification_status, verified_at = excluded.verified_at`,
        [makeId('ver'), exam_id, sid, status || 'verified', now, req.auth?.name || 'Admin', now]
      );
    });
    res.json({ success: true, updatedCount: ids.length });
  });

  app.post('/api/verification/policy', requireAdmin, (req, res) => {
    const required = Boolean(req.body?.require_gate_verification);
    setSetting('require_gate_verification', required ? 'true' : 'false');
    res.json({
      require_gate_verification: required,
      message: required ? 'Strict gate verification enabled.' : 'Open entry mode activated.',
    });
  });

  app.get('/api/verification/export/:examId', requireAdmin, (req, res) => {
    const examId = String(req.params.examId);
    const students = dbAll<any>("SELECT * FROM users WHERE role = 'student'");
    const lines = ['Roll Number,Candidate Name,Email,Mobile,Seat,Gate Status,Entry Token'];
    students.forEach((s) => {
      const cv = dbGet<any>('SELECT * FROM candidate_verifications WHERE exam_id = ? AND student_id = ?', [examId, s.id]);
      lines.push(
        `"${s.roll_number}","${s.name}","${s.email}","${s.mobile || ''}","${cv?.seat_number || s.seat_number || ''}","${cv?.verification_status || 'pending'}","${cv?.entry_token || s.entry_token || ''}"`
      );
    });
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="gate_verification_${examId}.csv"`);
    res.send(lines.join('\n'));
  });

  // -------------------- ADMIN RESULTS & MAILER & FIREBASE --------------------
  app.get('/api/admin/results', requireAdmin, (req, res) => {
    const examId = String(req.query.exam_id || '');
    const where = examId && examId !== 'all' ? 'WHERE r.exam_id = ?' : '';
    const params = examId && examId !== 'all' ? [examId] : [];
    const rows = dbAll(
      `SELECT r.*, e.name as exam_name, u.name as student_name, u.roll_number, u.email as student_email, u.mobile as student_mobile
       FROM results r
       LEFT JOIN exams e ON r.exam_id = e.id
       LEFT JOIN users u ON r.student_id = u.id
       ${where}
       ORDER BY r.created_at DESC`,
      params
    );
    res.json(rows);
  });

  app.post('/api/admin/results/:id/toggle-publish', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const row = dbGet<{ is_published: number }>('SELECT is_published FROM results WHERE id = ?', [id]);
    if (!row) {
      res.status(404).json({ error: 'Result not found' });
      return;
    }
    const nextVal = row.is_published === 0 ? 1 : 0;
    dbRun('UPDATE results SET is_published = ? WHERE id = ?', [nextVal, id]);
    res.json({ success: true, is_published: nextVal });
  });

  app.post('/api/admin/attempts/:attemptId/allow-reattempt', requireAdmin, (req, res) => {
    const attemptId = String(req.params.attemptId);
    const att = dbGet<any>('SELECT * FROM exam_attempts WHERE id = ?', [attemptId]);
    if (!att) {
      res.status(404).json({ error: 'Attempt not found' });
      return;
    }
    dbRun('UPDATE exams SET allow_reattempt = 1 WHERE id = ?', [att.exam_id]);
    dbRun('DELETE FROM results WHERE attempt_id = ?', [attemptId]);
    dbRun('DELETE FROM exam_attempts WHERE id = ?', [attemptId]);
    res.json({ success: true, message: 'Re-attempt granted! The candidate can now start a fresh attempt.' });
  });

  app.post('/api/admin/results/:id/send-email', requireAdmin, async (req, res) => {
    try {
      const id = String(req.params.id);
      const { googleToken } = req.body || {};
      const r = dbGet<any>(
        `SELECT r.*, e.name as exam_name, u.name as student_name, u.roll_number, u.email as student_email
         FROM results r LEFT JOIN exams e ON r.exam_id = e.id LEFT JOIN users u ON r.student_id = u.id WHERE r.id = ?`,
        [id]
      );
      if (!r || !r.student_email) {
        res.status(404).json({ sent: false, error: 'Candidate email not found' });
        return;
      }

      const esc = (v: unknown) =>
        String(v ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');

      const html = `
        <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; border: 1px solid #cbd5e1; border-radius: 12px; padding: 24px;">
          <h2 style="color: #0f172a; margin-top: 0;">Begusarai Digital Center • Official CBT Scorecard</h2>
          <p>Dear <strong>${esc(r.student_name)}</strong> (Roll No: <strong>${esc(r.roll_number)}</strong>),</p>
          <p>Your examination scorecard for <strong>${esc(r.exam_name)}</strong> is ready:</p>
          <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
            <tr><td style="padding: 8px; border: 1px solid #e2e8f0;">Final Score</td><td style="padding: 8px; border: 1px solid #e2e8f0;"><strong>${esc(r.final_score)} / ${esc(r.total_marks || r.total_questions)}</strong></td></tr>
            <tr><td style="padding: 8px; border: 1px solid #e2e8f0;">Percentage</td><td style="padding: 8px; border: 1px solid #e2e8f0;"><strong>${esc(r.percentage)}%</strong></td></tr>
            <tr><td style="padding: 8px; border: 1px solid #e2e8f0;">Accuracy</td><td style="padding: 8px; border: 1px solid #e2e8f0;"><strong>${esc(r.accuracy)}%</strong></td></tr>
            <tr><td style="padding: 8px; border: 1px solid #e2e8f0;">Merit Rank</td><td style="padding: 8px; border: 1px solid #e2e8f0;"><strong>#${esc(r.rank)}</strong></td></tr>
          </table>
        </div>
      `;

      const mailRes = await dispatchEmail({
        to: r.student_email,
        subject: `Official CBT Scorecard: ${r.exam_name} (${r.roll_number})`,
        html,
        googleToken,
      });

      res.json({ sent: mailRes.sent, recipient: r.student_email, message: mailRes.message });
    } catch (err: any) {
      res.status(500).json({ sent: false, message: err.message || 'Email dispatch failed' });
    }
  });

  function buildEmailSenderPoolSummary() {
    refreshEmailSenderDailyQuotas();
    const rows = dbAll<any>(
      'SELECT * FROM email_senders ORDER BY is_primary DESC, is_enabled DESC, created_at ASC'
    );
    const senders = rows.map(sanitizeEmailSenderRow);
    const activeSenders = senders.filter((s) => s.is_enabled);
    const readySenders = senders.filter(
      (s) => s.is_enabled && s.status === 'active' && s.has_password && s.remaining_today > 0
    );
    const totalCapacity = activeSenders.reduce((acc, s) => acc + s.daily_limit, 0);
    const totalSent = activeSenders.reduce((acc, s) => acc + s.sent_today, 0);
    const primary = readySenders[0] || activeSenders.find((s) => s.is_primary) || senders[0] || null;
    return {
      senders,
      summary: {
        total_senders: senders.length,
        active_senders: activeSenders.length,
        ready_senders: readySenders.length,
        total_sent_today: totalSent,
        total_capacity_today: totalCapacity,
        remaining_today: Math.max(0, totalCapacity - totalSent),
        active_primary_email: primary?.email || getSetting('smtp_user', '') || process.env.SMTP_USER || '',
      },
    };
  }

  app.get('/api/gmail/status', requireAdmin, (_req, res) => {
    const { summary } = buildEmailSenderPoolSummary();
    const legacyPass = Boolean(normalizeAppPassword(getSetting('smtp_pass', '') || process.env.SMTP_PASS || ''));
    const senderEmail = summary.active_primary_email || getSetting('smtp_user', '') || process.env.SMTP_USER || '';
    const hasPass = summary.ready_senders > 0 || (legacyPass && summary.total_senders === 0);
    const secretsConfigured =
      Boolean(String(process.env.SMTP_USER || '').trim() && normalizeAppPassword(process.env.SMTP_PASS)) ||
      Boolean(String(process.env.SMTP_SENDERS_JSON || '').trim());
    res.json({
      connected: hasPass || Boolean(senderEmail),
      has_smtp_password: hasPass,
      secrets_configured: secretsConfigured,
      senderEmail,
      scope: 'https://www.googleapis.com/auth/gmail.send',
      pool_summary: summary,
    });
  });

  app.get('/api/gmail/config', requireAdmin, (_req, res) => {
    refreshEmailSenderDailyQuotas();
    const primary = dbGet<any>('SELECT * FROM email_senders ORDER BY is_primary DESC, created_at ASC LIMIT 1');
    res.json({
      smtp_host: primary?.smtp_host || getSetting('smtp_host', '') || process.env.SMTP_HOST || 'smtp.gmail.com',
      smtp_port: String(primary?.smtp_port || getSetting('smtp_port', '') || process.env.SMTP_PORT || '587'),
      smtp_user: primary?.email || getSetting('smtp_user', '') || process.env.SMTP_USER || '',
      has_password: Boolean(normalizeAppPassword(primary?.app_password) || normalizeAppPassword(getSetting('smtp_pass', '') || process.env.SMTP_PASS || '')),
    });
  });

  app.post('/api/gmail/config', requireAdmin, async (req, res) => {
    try {
      const { smtp_host, smtp_port, smtp_user, smtp_pass } = req.body || {};
      const cleanHost = String(smtp_host || 'smtp.gmail.com').trim();
      const cleanPort = parseInt(String(smtp_port || '587'), 10) || 587;
      const cleanEmail = String(smtp_user || '').trim().toLowerCase();
      const cleanPass = normalizeAppPassword(smtp_pass);

      if (cleanEmail && cleanPass) {
        const check = await verifySmtpTransporter({
          host: cleanHost,
          port: cleanPort,
          email: cleanEmail,
          pass: cleanPass,
        });
        if (!check.ok) {
          res.status(400).json({ error: check.message });
          return;
        }
      }

      if (cleanHost) setSetting('smtp_host', cleanHost);
      if (cleanPort) setSetting('smtp_port', String(cleanPort));
      if (cleanEmail) setSetting('smtp_user', cleanEmail);
      if (cleanPass) setSetting('smtp_pass', cleanPass);

      // Sync into email_senders pool as primary sender
      if (cleanEmail) {
        const now = new Date().toISOString();
        const today = getTodayIstDateStr();
        const existing = dbGet<any>('SELECT * FROM email_senders WHERE LOWER(email) = LOWER(?)', [cleanEmail]);
        if (existing) {
          dbRun('UPDATE email_senders SET is_primary = 0 WHERE id != ?', [existing.id]);
          dbRun(
            `UPDATE email_senders
             SET smtp_host = ?, smtp_port = ?, is_primary = 1, is_enabled = 1,
                 app_password = CASE WHEN ? != '' THEN ? ELSE app_password END,
                 status = CASE WHEN ? != '' THEN 'active' ELSE status END,
                 last_error = CASE WHEN ? != '' THEN NULL ELSE last_error END,
                 updated_at = ?
             WHERE id = ?`,
            [cleanHost, cleanPort, cleanPass, cleanPass, cleanPass, cleanPass, now, existing.id]
          );
        } else if (cleanPass) {
          dbRun('UPDATE email_senders SET is_primary = 0', []);
          dbRun(
            `INSERT INTO email_senders
             (id, label, email, app_password, smtp_host, smtp_port, daily_limit, sent_today, last_sent_date, is_primary, is_enabled, status, created_at, updated_at)
             VALUES (?, 'Primary Sender', ?, ?, ?, ?, 480, 0, ?, 1, 1, 'active', ?, ?)`,
            [makeId('snd'), cleanEmail, cleanPass, cleanHost, cleanPort, today, now, now]
          );
        }
        persistDbImmediate();
      }

      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to save Gmail config' });
    }
  });

  app.get('/api/gmail/senders', requireAdmin, (_req, res) => {
    res.json(buildEmailSenderPoolSummary());
  });

  app.post('/api/gmail/senders', requireAdmin, async (req, res) => {
    try {
      const { id, label, email, app_password, smtp_host, smtp_port, daily_limit, is_primary, is_enabled } = req.body || {};
      const cleanEmail = String(email || '').trim().toLowerCase();
      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'Valid Gmail sender address is required.' });
        return;
      }

      const cleanPass = normalizeAppPassword(app_password);
      const cleanHost = String(smtp_host || 'smtp.gmail.com').trim() || 'smtp.gmail.com';
      const cleanPort = Math.min(65535, Math.max(1, parseInt(String(smtp_port || '587'), 10) || 587));
      const cleanLimit = Math.min(2000, Math.max(10, parseInt(String(daily_limit || '480'), 10) || 480));
      const cleanLabel = String(label || '').trim();
      const now = new Date().toISOString();
      const today = getTodayIstDateStr();

      const existing = id
        ? dbGet<any>('SELECT * FROM email_senders WHERE id = ?', [String(id)])
        : dbGet<any>('SELECT * FROM email_senders WHERE LOWER(email) = LOWER(?)', [cleanEmail]);

      if (existing) {
        const finalPass = cleanPass || normalizeAppPassword(existing.app_password);
        if (!finalPass) {
          res.status(400).json({ error: '16-digit Google App Password is required for this sender.' });
          return;
        }
        const conflict = dbGet<any>('SELECT id FROM email_senders WHERE LOWER(email) = LOWER(?) AND id != ?', [cleanEmail, existing.id]);
        if (conflict) {
          res.status(400).json({ error: 'Another sender entry already uses this email address.' });
          return;
        }

        if (cleanPass || cleanEmail !== String(existing.email).toLowerCase() || existing.status === 'auth_error') {
          if (!cleanPass && existing.status === 'auth_error') {
            res.status(400).json({
              error: 'Is sender par pehle se App Password error hai. Kripya naya 16-letter Google App Password enter karke save karein.',
            });
            return;
          }
          const check = await verifySmtpTransporter({
            host: cleanHost,
            port: cleanPort,
            email: cleanEmail,
            pass: finalPass,
          });
          if (!check.ok) {
            res.status(400).json({ error: check.message });
            return;
          }
        }

        const makePrimary = is_primary !== undefined ? (is_primary ? 1 : 0) : existing.is_primary;
        const nextEnabled = is_enabled !== undefined ? (is_enabled ? 1 : 0) : existing.is_enabled;
        if (makePrimary) {
          dbRun('UPDATE email_senders SET is_primary = 0 WHERE id != ?', [existing.id]);
          setSetting('smtp_user', cleanEmail);
          setSetting('smtp_host', cleanHost);
          setSetting('smtp_port', String(cleanPort));
          setSetting('smtp_pass', finalPass);
        }
        const resetStatus = nextEnabled ? 'active' : 'disabled';
        dbRun(
          `UPDATE email_senders
           SET label = ?, email = ?, app_password = ?, smtp_host = ?, smtp_port = ?, daily_limit = ?,
               is_primary = ?, is_enabled = ?, status = ?, last_error = NULL, updated_at = ?
           WHERE id = ?`,
          [
            cleanLabel || existing.label || 'Gmail Sender',
            cleanEmail,
            finalPass,
            cleanHost,
            cleanPort,
            cleanLimit,
            makePrimary,
            nextEnabled,
            resetStatus,
            now,
            existing.id,
          ]
        );
        persistDbImmediate();
        const updated = dbGet<any>('SELECT * FROM email_senders WHERE id = ?', [existing.id]);
        res.json({ success: true, sender: sanitizeEmailSenderRow(updated), ...buildEmailSenderPoolSummary() });
        return;
      }

      if (!cleanPass || cleanPass.length < 8) {
        res.status(400).json({ error: 'Please enter the 16-character Google App Password for this Gmail account.' });
        return;
      }

      // Verify credentials live against Gmail SMTP BEFORE saving to database so broken passwords never poison registration
      const check = await verifySmtpTransporter({
        host: cleanHost,
        port: cleanPort,
        email: cleanEmail,
        pass: cleanPass,
      });
      if (!check.ok) {
        res.status(400).json({ error: check.message });
        return;
      }

      const existingCount = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM email_senders')?.c || 0;
      const makePrimary = is_primary === true || existingCount === 0 ? 1 : 0;
      if (makePrimary) {
        dbRun('UPDATE email_senders SET is_primary = 0', []);
        setSetting('smtp_user', cleanEmail);
        setSetting('smtp_host', cleanHost);
        setSetting('smtp_port', String(cleanPort));
        setSetting('smtp_pass', cleanPass);
      }
      const newId = makeId('snd');
      dbRun(
        `INSERT INTO email_senders
         (id, label, email, app_password, smtp_host, smtp_port, daily_limit, sent_today, last_sent_date, is_primary, is_enabled, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'active', ?, ?)`,
        [
          newId,
          cleanLabel || (makePrimary ? 'Primary Sender' : `Backup Sender ${existingCount + 1}`),
          cleanEmail,
          cleanPass,
          cleanHost,
          cleanPort,
          cleanLimit,
          today,
          makePrimary,
          is_enabled === false ? 0 : 1,
          now,
          now,
        ]
      );
      persistDbImmediate();
      const created = dbGet<any>('SELECT * FROM email_senders WHERE id = ?', [newId]);
      res.json({ success: true, sender: sanitizeEmailSenderRow(created), ...buildEmailSenderPoolSummary() });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to save Gmail sender' });
    }
  });

  app.post('/api/gmail/senders/:id/set-primary', requireAdmin, (req, res) => {
    const sender = dbGet<any>('SELECT * FROM email_senders WHERE id = ?', [req.params.id]);
    if (!sender) {
      res.status(404).json({ error: 'Gmail sender not found.' });
      return;
    }
    const now = new Date().toISOString();
    dbRun('UPDATE email_senders SET is_primary = 0', []);
    dbRun(
      `UPDATE email_senders SET is_primary = 1, is_enabled = 1, status = CASE WHEN status = 'disabled' THEN 'active' ELSE status END, updated_at = ? WHERE id = ?`,
      [now, sender.id]
    );
    setSetting('smtp_user', sender.email);
    setSetting('smtp_host', sender.smtp_host || 'smtp.gmail.com');
    setSetting('smtp_port', String(sender.smtp_port || 587));
    if (normalizeAppPassword(sender.app_password)) {
      setSetting('smtp_pass', normalizeAppPassword(sender.app_password));
    }
    persistDbImmediate();
    res.json({ success: true, ...buildEmailSenderPoolSummary() });
  });

  app.post('/api/gmail/senders/:id/toggle', requireAdmin, (req, res) => {
    const sender = dbGet<any>('SELECT * FROM email_senders WHERE id = ?', [req.params.id]);
    if (!sender) {
      res.status(404).json({ error: 'Gmail sender not found.' });
      return;
    }
    const nextEnabled = req.body?.is_enabled !== undefined ? (req.body.is_enabled ? 1 : 0) : sender.is_enabled ? 0 : 1;
    const now = new Date().toISOString();
    const nextStatus = nextEnabled ? (sender.status === 'disabled' ? 'active' : sender.status) : 'disabled';
    dbRun('UPDATE email_senders SET is_enabled = ?, status = ?, updated_at = ? WHERE id = ?', [
      nextEnabled,
      nextStatus,
      now,
      sender.id,
    ]);
    persistDbImmediate();
    res.json({ success: true, ...buildEmailSenderPoolSummary() });
  });

  app.post('/api/gmail/senders/:id/reset-quota', requireAdmin, (req, res) => {
    const sender = dbGet<any>('SELECT * FROM email_senders WHERE id = ?', [req.params.id]);
    if (!sender) {
      res.status(404).json({ error: 'Gmail sender not found.' });
      return;
    }
    const now = new Date().toISOString();
    const today = getTodayIstDateStr();
    dbRun(
      `UPDATE email_senders
       SET sent_today = 0, last_sent_date = ?, status = CASE WHEN is_enabled = 1 THEN 'active' ELSE 'disabled' END, last_error = NULL, updated_at = ?
       WHERE id = ?`,
      [today, now, sender.id]
    );
    persistDbImmediate();
    res.json({ success: true, ...buildEmailSenderPoolSummary() });
  });

  app.post('/api/gmail/senders/:id/test', requireAdmin, async (req, res) => {
    try {
      const sender = dbGet<any>('SELECT * FROM email_senders WHERE id = ?', [req.params.id]);
      if (!sender) {
        res.status(404).json({ success: false, message: 'Gmail sender not found.' });
        return;
      }
      const to = String(req.body?.to || sender.email).trim();
      const attempt = await sendViaSingleSmtpSender(sender, {
        to,
        subject: `Pariksha CBT - Sender Test (${sender.email})`,
        html: `<p>Verification test email delivered cleanly from <strong>${sender.email}</strong> (${sender.label || 'Pool Sender'}).</p>`,
      });
      res.json({
        success: attempt.sent,
        message: attempt.message,
        ...buildEmailSenderPoolSummary(),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err?.message || 'Sender test failed' });
    }
  });

  app.delete('/api/gmail/senders/:id', requireAdmin, (req, res) => {
    const sender = dbGet<any>('SELECT * FROM email_senders WHERE id = ?', [req.params.id]);
    if (!sender) {
      res.status(404).json({ error: 'Gmail sender not found.' });
      return;
    }
    dbRun('DELETE FROM email_senders WHERE id = ?', [sender.id]);
    if (sender.is_primary) {
      const replacement = dbGet<any>(
        'SELECT * FROM email_senders ORDER BY is_enabled DESC, created_at ASC LIMIT 1'
      );
      if (replacement) {
        dbRun('UPDATE email_senders SET is_primary = 1 WHERE id = ?', [replacement.id]);
        setSetting('smtp_user', replacement.email);
        if (normalizeAppPassword(replacement.app_password)) {
          setSetting('smtp_pass', normalizeAppPassword(replacement.app_password));
        }
      }
    }
    persistDbImmediate();
    res.json({ success: true, ...buildEmailSenderPoolSummary() });
  });

  app.post('/api/gmail/test', requireAdmin, async (req, res) => {
    try {
      const { to, googleToken } = req.body || {};
      if (!to) {
        res.status(400).json({ success: false, message: 'Recipient email is required' });
        return;
      }
      const mailRes = await dispatchEmail({
        to,
        subject: 'Pariksha CBT - Live Mailer Connection Test',
        html: '<p>Your Pariksha CBT Gmail Mailer integration is configured and working properly.</p>',
        googleToken,
      });
      res.json({ success: mailRes.sent, message: mailRes.message, ...buildEmailSenderPoolSummary() });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message || 'Test dispatch failed' });
    }
  });

  // -------------------- ADMIN ACCESS CONTROL (APPROVED EMAILS) --------------------
  function buildApprovedAdminsPayload() {
    const rows = dbAll<any>('SELECT * FROM approved_admin_emails ORDER BY created_at DESC');
    const enriched = rows.map((r) => {
      const u = dbGet<any>('SELECT id, name, password_hash, status FROM users WHERE LOWER(email) = LOWER(?)', [r.email]);
      return {
        id: r.id,
        email: r.email,
        name: r.name || u?.name || '',
        notes: r.notes || '',
        is_active: Boolean(r.is_active),
        added_by: r.added_by || '',
        has_password: Boolean(u?.password_hash),
        created_at: r.created_at,
        updated_at: r.updated_at || r.created_at,
      };
    });
    return {
      direct_admins: Array.from(ADMIN_EMAILS),
      approved_admins: enriched,
    };
  }

  app.get('/api/admin/approved-emails', requireAdmin, (_req, res) => {
    res.json(buildApprovedAdminsPayload());
  });

  app.post('/api/admin/approved-emails', requireAdmin, (req: AuthedRequest, res) => {
    try {
      const { email, name, notes, password } = req.body || {};
      const cleanEmail = String(email || '').trim().toLowerCase();
      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'Valid Gmail / email address is required.' });
        return;
      }
      if (ADMIN_EMAILS.has(cleanEmail)) {
        res.status(400).json({
          error: `${cleanEmail} is already a permanent Direct Super Admin and always has Admin Panel access.`,
        });
        return;
      }
      const rawPassword = String(password || '').trim();
      if (rawPassword && rawPassword.length < 6) {
        res.status(400).json({ error: 'Optional login password must be at least 6 characters.' });
        return;
      }

      const now = new Date().toISOString();
      const cleanName = String(name || '').trim() || cleanEmail.split('@')[0];
      const cleanNotes = String(notes || '').trim();
      const addedBy = req.auth?.email || 'Super Admin';
      const existing = dbGet<any>('SELECT * FROM approved_admin_emails WHERE LOWER(email) = LOWER(?)', [cleanEmail]);

      if (existing) {
        dbRun(
          `UPDATE approved_admin_emails
           SET name = COALESCE(NULLIF(?, ''), name),
               notes = ?,
               is_active = 1,
               added_by = ?,
               updated_at = ?
           WHERE id = ?`,
          [cleanName, cleanNotes, addedBy, now, existing.id]
        );
      } else {
        dbRun(
          `INSERT INTO approved_admin_emails (id, email, name, notes, is_active, added_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
          [makeId('adm'), cleanEmail, cleanName, cleanNotes, addedBy, now, now]
        );
      }

      // Sync or create admin user account so Google Sign-In or optional password login works immediately
      const existingUser = dbGet<any>('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', [cleanEmail]);
      if (existingUser) {
        dbRun(
          `UPDATE users
           SET role = 'admin',
               status = 'active',
               email_verified = 1,
               name = COALESCE(NULLIF(?, ''), name),
               password_hash = COALESCE(?, password_hash),
               updated_at = ?
           WHERE id = ?`,
          [cleanName, rawPassword ? hashPassword(rawPassword) : null, now, existingUser.id]
        );
      } else if (rawPassword) {
        dbRun(
          `INSERT INTO users (id, name, email, roll_number, password_hash, role, status, admit_card_enabled, email_verified, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'admin', 'active', 1, 1, ?, ?)`,
          [makeId('usr'), cleanName, cleanEmail, `ADMIN-${Date.now().toString().slice(-4)}`, hashPassword(rawPassword), now, now]
        );
      }

      persistDbImmediate();
      res.json({
        success: true,
        message: `${cleanEmail} approved for Admin Panel login!`,
        ...buildApprovedAdminsPayload(),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to approve admin email' });
    }
  });

  app.post('/api/admin/approved-emails/:id/toggle', requireAdmin, (req, res) => {
    const row = dbGet<any>('SELECT * FROM approved_admin_emails WHERE id = ?', [req.params.id]);
    if (!row) {
      res.status(404).json({ error: 'Approved admin entry not found.' });
      return;
    }
    const nextActive = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : row.is_active ? 0 : 1;
    const now = new Date().toISOString();
    dbRun('UPDATE approved_admin_emails SET is_active = ?, updated_at = ? WHERE id = ?', [
      nextActive,
      now,
      row.id,
    ]);
    dbRun("UPDATE users SET role = ?, updated_at = ? WHERE LOWER(email) = LOWER(?)", [
      nextActive ? 'admin' : 'student',
      now,
      row.email,
    ]);
    persistDbImmediate();
    res.json({ success: true, ...buildApprovedAdminsPayload() });
  });

  app.post('/api/admin/approved-emails/:id/set-password', requireAdmin, (req, res) => {
    const row = dbGet<any>('SELECT * FROM approved_admin_emails WHERE id = ?', [req.params.id]);
    if (!row) {
      res.status(404).json({ error: 'Approved admin entry not found.' });
      return;
    }
    const pass = String(req.body?.password || '').trim();
    if (pass.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }
    const now = new Date().toISOString();
    const existingUser = dbGet<any>('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', [row.email]);
    if (existingUser) {
      dbRun(
        `UPDATE users SET password_hash = ?, role = ?, status = 'active', email_verified = 1, updated_at = ? WHERE id = ?`,
        [hashPassword(pass), row.is_active ? 'admin' : 'student', now, existingUser.id]
      );
    } else {
      dbRun(
        `INSERT INTO users (id, name, email, roll_number, password_hash, role, status, admit_card_enabled, email_verified, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', 1, 1, ?, ?)`,
        [
          makeId('usr'),
          row.name || row.email.split('@')[0],
          row.email,
          `ADMIN-${Date.now().toString().slice(-4)}`,
          hashPassword(pass),
          row.is_active ? 'admin' : 'student',
          now,
          now,
        ]
      );
    }
    persistDbImmediate();
    res.json({ success: true, ...buildApprovedAdminsPayload() });
  });

  app.delete('/api/admin/approved-emails/:id', requireAdmin, (req, res) => {
    const row = dbGet<any>('SELECT * FROM approved_admin_emails WHERE id = ?', [req.params.id]);
    if (!row) {
      res.status(404).json({ error: 'Approved admin entry not found.' });
      return;
    }
    const now = new Date().toISOString();
    dbRun('DELETE FROM approved_admin_emails WHERE id = ?', [row.id]);
    if (!ADMIN_EMAILS.has(String(row.email).toLowerCase())) {
      dbRun("UPDATE users SET role = 'student', updated_at = ? WHERE LOWER(email) = LOWER(?)", [now, row.email]);
    }
    persistDbImmediate();
    res.json({ success: true, ...buildApprovedAdminsPayload() });
  });

  function getLocalCollectionCounts() {
    return {
      users: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM users')?.c || 0,
      questions: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM questions')?.c || 0,
      exams: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM exams')?.c || 0,
      results: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM results')?.c || 0,
      subjects: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM subjects')?.c || 0,
      topics: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM topics')?.c || 0,
      exam_attempts: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM exam_attempts')?.c || 0,
      answers: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM answers')?.c || 0,
      settings: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM settings')?.c || 0,
      exam_patterns: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM exam_patterns')?.c || 0,
      pyq_documents: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM pyq_documents')?.c || 0,
    };
  }

  app.get('/api/firebase/status', requireAdmin, (_req, res) => {
    const localCounts = getLocalCollectionCounts();
    let lastSyncStats: any = null;
    try {
      const raw = getSetting('firebase_last_sync', '');
      if (raw) lastSyncStats = JSON.parse(raw);
    } catch {
      lastSyncStats = null;
    }

    res.json({
      connected: Boolean(firebaseCfg.projectId),
      projectId: firebaseCfg.projectId || '',
      authDomain: firebaseCfg.authDomain || '',
      storageBucket: firebaseCfg.storageBucket || '',
      firestoreDatabaseId: firebaseCfg.firestoreDatabaseId || '(default)',
      latencyMs: Number(getSetting('firebase_last_latency', '42')),
      localCounts,
      lastSyncStats: lastSyncStats || {
        totalSynced: Object.values(localCounts).reduce((a, b) => a + b, 0),
        lastSyncTime: new Date().toISOString(),
        breakdown: localCounts,
      },
    });
  });

  app.post('/api/firebase/test', requireAdmin, async (_req, res) => {
    const projectId = firebaseCfg.projectId;
    const dbId = firebaseCfg.firestoreDatabaseId || '(default)';
    const apiKey = firebaseCfg.apiKey;
    if (!projectId) {
      res.json({ connected: false, error: 'Firebase project is not configured.' });
      return;
    }
    const start = Date.now();
    try {
      const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(dbId)}/documents/test/connection${apiKey ? `?key=${encodeURIComponent(apiKey)}` : ''}`;
      const fRes = await fetch(url);
      const latencyMs = Date.now() - start;
      setSetting('firebase_last_latency', String(latencyMs));
      // 200 or 404 on test/connection confirms live reachability to Google Firestore API & deployed rules
      const connected = fRes.status === 200 || fRes.status === 404 || fRes.status < 500;
      res.json({ connected, latencyMs, projectId });
    } catch (err: any) {
      res.json({ connected: false, error: err.message || 'Network error reaching Firestore' });
    }
  });

  app.get('/api/firebase/export', requireAdmin, (_req, res) => {
    const subjects = dbAll<any>('SELECT id, name, code, description, created_at FROM subjects');
    const topics = dbAll<any>('SELECT id, subject_id, name, description, created_at FROM topics');
    const questions = dbAll<any>('SELECT * FROM questions');
    const rawExams = dbAll<any>('SELECT * FROM exams');
    const examQuestionRows = dbAll<{ exam_id: string; question_id: string; order_index: number }>(
      'SELECT exam_id, question_id, order_index FROM exam_questions ORDER BY exam_id ASC, order_index ASC, rowid ASC'
    );
    const eqByExam = new Map<string, string[]>();
    for (const row of examQuestionRows) {
      if (!eqByExam.has(row.exam_id)) eqByExam.set(row.exam_id, []);
      eqByExam.get(row.exam_id)!.push(row.question_id);
    }
    const exams = rawExams.map((e) => ({
      ...e,
      question_ids: eqByExam.get(e.id) || [],
    }));
    const users = dbAll<any>(
      `SELECT id, name, email, mobile, roll_number, role, status, email_verified, created_at, updated_at
       FROM users`
    ).map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      mobile: u.mobile || '',
      roll_number: u.roll_number || '',
      role: u.role === 'admin' ? 'admin' : 'student',
      status: u.status || 'active',
      emailVerified: Boolean(u.email_verified),
      created_at: u.created_at,
      updated_at: u.updated_at || u.created_at,
    }));
    const exam_attempts = dbAll<any>(
      `SELECT id, exam_id, student_id, start_time, end_time, status, tab_switches
       FROM exam_attempts`
    );
    const results = dbAll<any>(
      `SELECT id, attempt_id, exam_id, student_id, total_questions, total_marks, attempted,
        correct, wrong, unanswered, marks_obtained, negative_marks_deducted,
        final_score, percentage, accuracy, time_taken_seconds, rank, is_published, created_at
       FROM results`
    );
    const exam_patterns = dbAll<any>(
      `SELECT id, code, name, category, default_duration_minutes, default_positive_marks,
        default_negative_marks, total_questions_default, language_support, sections_json,
        is_active, created_at, updated_at
       FROM exam_patterns`
    );
    const pyq_documents = dbAll<any>(
      `SELECT id, exam_pattern_id, exam_name, exam_year, shift, original_filename,
        file_sha256, file_size_bytes, drive_folder_name, drive_file_id, drive_web_view_link,
        language_detected, pdf_type, page_count, ingestion_status, question_folder_id,
        uploaded_by, created_at, updated_at
       FROM pyq_documents`
    );
    const question_folders = dbAll<any>(
      `SELECT id, name, slug, parent_id, folder_type, description, color, sort_order,
        default_duration, default_pos_marks, default_neg_marks, default_total_q, created_at, updated_at
       FROM question_folders`
    );
    const rawQuestionFiles = dbAll<any>(
      `SELECT qf.id, qf.folder_id, qf.name, qf.original_filename, qf.source_type, qf.exam_name,
        qf.pyq_year, qf.exam_date, qf.shift, qf.tier, qf.description, qf.is_published_to_students,
        qf.published_exam_id, qf.duration_minutes, qf.positive_marks, qf.negative_marks,
        qf.total_marks, qf.publish_status, qf.start_datetime, qf.end_datetime, qf.language_mode,
        (SELECT COUNT(*) FROM question_file_items qfi WHERE qfi.file_id = qf.id) as question_count,
        qf.created_at, qf.updated_at
       FROM question_files qf`
    );
    const fileItemRows = dbAll<{ file_id: string; question_id: string; order_index: number }>(
      'SELECT file_id, question_id, order_index FROM question_file_items ORDER BY file_id ASC, order_index ASC, rowid ASC'
    );
    const qfiByFile = new Map<string, string[]>();
    for (const row of fileItemRows) {
      if (!qfiByFile.has(row.file_id)) qfiByFile.set(row.file_id, []);
      qfiByFile.get(row.file_id)!.push(row.question_id);
    }
    const question_files = rawQuestionFiles.map((qf) => ({
      ...qf,
      question_ids: qfiByFile.get(qf.id) || [],
    }));
    const settingsRows = dbAll<{ key: string; value: string }>(
      "SELECT key, value FROM settings WHERE key != 'smtp_pass' AND key != 'firebase_last_sync'"
    );
    const settingsObj: Record<string, string> = {};
    settingsRows.forEach((s) => {
      settingsObj[s.key] = s.value;
    });

    res.json({
      users,
      subjects,
      topics,
      questions,
      exams,
      exam_attempts,
      results,
      exam_patterns,
      pyq_documents,
      question_folders,
      question_files,
      settings: settingsObj,
    });
  });

  app.post('/api/firebase/sync', requireAdmin, (req, res) => {
    const localCounts = getLocalCollectionCounts();
    const { cloudSynced, totalSynced: clientTotal, breakdown: clientBreakdown } = req.body || {};
    const breakdown = clientBreakdown && typeof clientBreakdown === 'object' ? { ...localCounts, ...clientBreakdown } : localCounts;
    const totalSynced = typeof clientTotal === 'number' ? clientTotal : Object.values(localCounts).reduce((a, b) => a + b, 0);
    const syncSnapshot = {
      totalSynced,
      cloudSynced: Boolean(cloudSynced),
      lastSyncTime: new Date().toISOString(),
      breakdown,
    };
    setSetting('firebase_last_sync', JSON.stringify(syncSnapshot));
    persistDbImmediate();
    res.json({
      success: true,
      cloudSynced: Boolean(cloudSynced),
      totalSynced,
      breakdown,
    });
  });

  app.post('/api/firebase/hydrate', requireAdmin, (req, res) => {
    const body = req.body || {};
    const usersList: any[] = Array.isArray(body.users) ? body.users : [];
    const subjectsList: any[] = Array.isArray(body.subjects) ? body.subjects : [];
    const topicsList: any[] = Array.isArray(body.topics) ? body.topics : [];
    const questionsList: any[] = Array.isArray(body.questions) ? body.questions : [];
    const examsList: any[] = Array.isArray(body.exams) ? body.exams : [];
    const attemptsList: any[] = Array.isArray(body.exam_attempts) ? body.exam_attempts : [];
    const resultsList: any[] = Array.isArray(body.results) ? body.results : [];
    const foldersList: any[] = Array.isArray(body.question_folders) ? body.question_folders : [];
    const filesList: any[] = Array.isArray(body.question_files) ? body.question_files : [];
    const patternsList: any[] = Array.isArray(body.exam_patterns) ? body.exam_patterns : [];
    const docsList: any[] = Array.isArray(body.pyq_documents) ? body.pyq_documents : [];
    const settingsObj: Record<string, any> = body.settings && typeof body.settings === 'object' ? body.settings : {};

    const now = new Date().toISOString();
    const restoredCounts = {
      users: 0,
      subjects: 0,
      topics: 0,
      questions: 0,
      exams: 0,
      exam_questions: 0,
      exam_attempts: 0,
      results: 0,
      question_folders: 0,
      question_files: 0,
      exam_patterns: 0,
      pyq_documents: 0,
      settings: 0,
    };

    try {
      db.run('BEGIN TRANSACTION;');

      for (const s of subjectsList) {
        const sid = String(s?.id || '').trim();
        const sname = String(s?.name || '').trim();
        if (!sid || !sname) continue;
        db.run(
          `INSERT INTO subjects (id, name, code, description, created_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             code = COALESCE(excluded.code, subjects.code),
             description = COALESCE(excluded.description, subjects.description)`,
          [sid, sname, s.code || null, s.description || null, s.created_at || now]
        );
        restoredCounts.subjects++;
      }

      const fallbackSubjectId =
        dbGet<{ id: string }>('SELECT id FROM subjects ORDER BY rowid ASC LIMIT 1')?.id || 'sub_gs';

      for (const t of topicsList) {
        const tid = String(t?.id || '').trim();
        const sid = String(t?.subject_id || '').trim() || fallbackSubjectId;
        const tname = String(t?.name || '').trim();
        if (!tid || !tname) continue;
        db.run(
          `INSERT INTO topics (id, subject_id, name, description, created_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             subject_id = excluded.subject_id,
             name = excluded.name,
             description = COALESCE(excluded.description, topics.description)`,
          [tid, sid, tname, t.description || null, t.created_at || now]
        );
        restoredCounts.topics++;
      }

      for (const q of questionsList) {
        const qid = String(q?.id || '').trim();
        const ans = String(q?.correct_answer || '').trim().toUpperCase();
        const qEn = String(q?.question_en || q?.question_hi || '').trim();
        if (!qid || !qEn || !['A', 'B', 'C', 'D'].includes(ans)) continue;

        const cleanSupportingJson = (() => {
          if (!q.supporting_images_json && !Array.isArray(q.supporting_images)) return null;
          try {
            const arr = Array.isArray(q.supporting_images)
              ? q.supporting_images
              : JSON.parse(String(q.supporting_images_json));
            if (!Array.isArray(arr)) return null;
            const filtered = arr
              .map((u: any) => String(u || '').trim())
              .filter((u: string) => Boolean(u) && !u.toLowerCase().startsWith('data:'));
            return filtered.length > 0 ? JSON.stringify(filtered) : null;
          } catch {
            return null;
          }
        })();

        db.run(
          `INSERT INTO questions (
            id, question_id_code, subject_id, topic_id, subtopic,
            question_en, question_hi,
            option_a_en, option_a_hi, option_b_en, option_b_hi,
            option_c_en, option_c_hi, option_d_en, option_d_hi,
            option_a_image_url, option_b_image_url, option_c_image_url, option_d_image_url,
            image_url, supporting_images_json, solution_image_url,
            image_drive_file_id, option_a_drive_file_id, option_b_drive_file_id,
            option_c_drive_file_id, option_d_drive_file_id, solution_drive_file_id,
            has_diagram, correct_answer, difficulty, marks, negative_marks,
            explanation, explanation_en, explanation_hi,
            source_type, verification_status, language_mode,
            exam_category, pyq_year, shift,
            source_document_id, original_filename, source_document_drive_id, source_page_number,
            question_origin_category, exam_pattern_id, translation_status, parent_question_id,
            canonical_hash, content_hash,
            created_at
          ) VALUES (
            ?, ?, ?, ?, ?,
            ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?,
            ?
          )
          ON CONFLICT(id) DO UPDATE SET
            question_id_code = COALESCE(excluded.question_id_code, questions.question_id_code),
            subject_id = excluded.subject_id,
            topic_id = COALESCE(excluded.topic_id, questions.topic_id),
            subtopic = COALESCE(excluded.subtopic, questions.subtopic),
            question_en = excluded.question_en,
            question_hi = COALESCE(excluded.question_hi, questions.question_hi),
            option_a_en = COALESCE(excluded.option_a_en, questions.option_a_en),
            option_a_hi = COALESCE(excluded.option_a_hi, questions.option_a_hi),
            option_b_en = COALESCE(excluded.option_b_en, questions.option_b_en),
            option_b_hi = COALESCE(excluded.option_b_hi, questions.option_b_hi),
            option_c_en = COALESCE(excluded.option_c_en, questions.option_c_en),
            option_c_hi = COALESCE(excluded.option_c_hi, questions.option_c_hi),
            option_d_en = COALESCE(excluded.option_d_en, questions.option_d_en),
            option_d_hi = COALESCE(excluded.option_d_hi, questions.option_d_hi),
            option_a_image_url = COALESCE(excluded.option_a_image_url, questions.option_a_image_url),
            option_b_image_url = COALESCE(excluded.option_b_image_url, questions.option_b_image_url),
            option_c_image_url = COALESCE(excluded.option_c_image_url, questions.option_c_image_url),
            option_d_image_url = COALESCE(excluded.option_d_image_url, questions.option_d_image_url),
            image_url = COALESCE(excluded.image_url, questions.image_url),
            supporting_images_json = COALESCE(excluded.supporting_images_json, questions.supporting_images_json),
            solution_image_url = COALESCE(excluded.solution_image_url, questions.solution_image_url),
            has_diagram = excluded.has_diagram,
            correct_answer = excluded.correct_answer,
            difficulty = excluded.difficulty,
            marks = excluded.marks,
            negative_marks = excluded.negative_marks,
            explanation = COALESCE(excluded.explanation, questions.explanation),
            explanation_en = COALESCE(excluded.explanation_en, questions.explanation_en),
            explanation_hi = COALESCE(excluded.explanation_hi, questions.explanation_hi),
            source_type = excluded.source_type,
            verification_status = excluded.verification_status,
            language_mode = excluded.language_mode,
            exam_category = COALESCE(excluded.exam_category, questions.exam_category),
            pyq_year = COALESCE(excluded.pyq_year, questions.pyq_year),
            shift = COALESCE(excluded.shift, questions.shift),
            canonical_hash = COALESCE(excluded.canonical_hash, questions.canonical_hash),
            content_hash = COALESCE(excluded.content_hash, questions.content_hash)`,
          [
            qid,
            q.question_id_code || null,
            String(q.subject_id || '').trim() || fallbackSubjectId,
            q.topic_id || null,
            q.subtopic || null,
            qEn,
            q.question_hi || '',
            q.option_a_en || '',
            q.option_a_hi || '',
            q.option_b_en || '',
            q.option_b_hi || '',
            q.option_c_en || '',
            q.option_c_hi || '',
            q.option_d_en || '',
            q.option_d_hi || '',
            q.option_a_image_url || null,
            q.option_b_image_url || null,
            q.option_c_image_url || null,
            q.option_d_image_url || null,
            q.image_url || null,
            cleanSupportingJson,
            q.solution_image_url || null,
            q.image_drive_file_id || null,
            q.option_a_drive_file_id || null,
            q.option_b_drive_file_id || null,
            q.option_c_drive_file_id || null,
            q.option_d_drive_file_id || null,
            q.solution_drive_file_id || null,
            (q.has_diagram || cleanSupportingJson) ? 1 : 0,
            ans,
            q.difficulty || 'medium',
            Number(q.marks ?? 1),
            Number(q.negative_marks ?? 0.25),
            q.explanation || '',
            q.explanation_en || q.explanation || '',
            q.explanation_hi || '',
            q.source_type || 'manual',
            q.verification_status || 'admin_verified',
            q.language_mode || 'bilingual',
            q.exam_category || null,
            q.pyq_year || null,
            q.shift || null,
            q.source_document_id || null,
            q.original_filename || null,
            q.source_document_drive_id || null,
            q.source_page_number !== undefined && q.source_page_number !== null ? Number(q.source_page_number) : null,
            q.question_origin_category || null,
            q.exam_pattern_id || null,
            q.translation_status || 'verified',
            q.parent_question_id || null,
            q.content_hash || q.canonical_hash || null,
            q.content_hash || q.canonical_hash || null,
            q.created_at || now,
          ]
        );
        restoredCounts.questions++;
      }

      const examQuestionMap = new Map<string, string[]>();

      for (const e of examsList) {
        const eid = String(e?.id || '').trim();
        const ename = String(e?.name || '').trim();
        if (!eid || !ename) continue;

        const qIds: string[] = Array.isArray(e.question_ids)
          ? e.question_ids.map((x: any) => String(x || '').trim()).filter(Boolean)
          : [];
        if (qIds.length > 0) {
          examQuestionMap.set(eid, qIds);
        }

        const totalQ = qIds.length > 0 ? qIds.length : Number(e.total_questions || 0);
        db.run(
          `INSERT INTO exams (
            id, name, exam_code, exam_category, exam_type, sub_exam, pyq_year, exam_date, shift, tier,
            description, subject_id, total_questions, total_marks, passing_marks,
            duration_minutes, positive_marks, negative_marks, language_mode, difficulty_level, exam_mode,
            start_datetime, end_datetime, status, instructions,
            is_active, results_published, admit_card_enabled, allow_reattempt, max_attempts,
            require_gate_verification, calculator_enabled, created_at
          ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?
          )
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            exam_code = COALESCE(excluded.exam_code, exams.exam_code),
            exam_category = COALESCE(excluded.exam_category, exams.exam_category),
            exam_type = COALESCE(excluded.exam_type, exams.exam_type),
            sub_exam = COALESCE(excluded.sub_exam, exams.sub_exam),
            pyq_year = COALESCE(excluded.pyq_year, exams.pyq_year),
            exam_date = COALESCE(excluded.exam_date, exams.exam_date),
            shift = COALESCE(excluded.shift, exams.shift),
            tier = COALESCE(excluded.tier, exams.tier),
            description = COALESCE(excluded.description, exams.description),
            subject_id = COALESCE(excluded.subject_id, exams.subject_id),
            total_questions = CASE WHEN excluded.total_questions > 0 THEN excluded.total_questions ELSE exams.total_questions END,
            total_marks = CASE WHEN excluded.total_marks > 0 THEN excluded.total_marks ELSE exams.total_marks END,
            passing_marks = excluded.passing_marks,
            duration_minutes = excluded.duration_minutes,
            positive_marks = excluded.positive_marks,
            negative_marks = excluded.negative_marks,
            language_mode = excluded.language_mode,
            difficulty_level = excluded.difficulty_level,
            exam_mode = excluded.exam_mode,
            start_datetime = COALESCE(excluded.start_datetime, exams.start_datetime),
            end_datetime = COALESCE(excluded.end_datetime, exams.end_datetime),
            status = excluded.status,
            instructions = COALESCE(excluded.instructions, exams.instructions),
            is_active = excluded.is_active,
            results_published = excluded.results_published,
            admit_card_enabled = excluded.admit_card_enabled,
            allow_reattempt = excluded.allow_reattempt,
            max_attempts = excluded.max_attempts,
            require_gate_verification = excluded.require_gate_verification,
            calculator_enabled = excluded.calculator_enabled`,
          [
            eid,
            ename,
            e.exam_code || null,
            e.exam_category || 'General',
            e.exam_type || 'Mock Test',
            e.sub_exam || null,
            e.pyq_year || null,
            e.exam_date || null,
            e.shift || null,
            e.tier || null,
            e.description || '',
            e.subject_id || null,
            totalQ,
            Number(e.total_marks ?? totalQ),
            Number(e.passing_marks ?? 33),
            Number(e.duration_minutes || 60),
            Number(e.positive_marks ?? 1),
            Number(e.negative_marks ?? 0.25),
            e.language_mode || 'bilingual',
            e.difficulty_level || 'Mixed',
            e.exam_mode || 'Full Test',
            e.start_datetime || now,
            e.end_datetime || new Date(Date.now() + 365 * 86400000).toISOString(),
            e.status || 'live',
            e.instructions || 'Standard CBT instructions apply.',
            e.is_active === 0 || e.is_active === false ? 0 : 1,
            e.results_published === 0 || e.results_published === false ? 0 : 1,
            e.admit_card_enabled === 0 || e.admit_card_enabled === false ? 0 : 1,
            e.allow_reattempt === 0 || e.allow_reattempt === false ? 0 : 1,
            Number(e.max_attempts || 0),
            e.require_gate_verification ? 1 : 0,
            e.calculator_enabled === 0 || e.calculator_enabled === false ? 0 : 1,
            e.created_at || now,
          ]
        );
        restoredCounts.exams++;

        if (qIds.length > 0) {
          db.run('DELETE FROM exam_questions WHERE exam_id = ?', [eid]);
          qIds.forEach((qId, idx) => {
            db.run('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
              makeId('eq'),
              eid,
              qId,
              idx,
            ]);
            restoredCounts.exam_questions++;
          });
        }
      }

      for (const fld of foldersList) {
        const fldId = String(fld?.id || '').trim();
        const fldName = String(fld?.name || '').trim();
        if (!fldId || !fldName) continue;
        let slugVal: string | null = fld.slug ? String(fld.slug) : null;
        if (slugVal) {
          const slugConflict = dbGet<{ id: string }>(
            'SELECT id FROM question_folders WHERE slug = ? AND id != ?',
            [slugVal, fldId]
          );
          if (slugConflict) {
            slugVal = `${slugVal}_${fldId.slice(-4)}`;
          }
        }
        db.run(
          `INSERT INTO question_folders (
            id, name, slug, parent_id, folder_type, description, color, sort_order,
            default_duration, default_pos_marks, default_neg_marks, default_total_q, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            parent_id = COALESCE(excluded.parent_id, question_folders.parent_id),
            folder_type = excluded.folder_type,
            description = COALESCE(excluded.description, question_folders.description),
            color = excluded.color,
            sort_order = excluded.sort_order,
            default_duration = excluded.default_duration,
            default_pos_marks = excluded.default_pos_marks,
            default_neg_marks = excluded.default_neg_marks,
            default_total_q = excluded.default_total_q,
            updated_at = excluded.updated_at`,
          [
            fldId,
            fldName,
            slugVal,
            fld.parent_id || null,
            fld.folder_type === 'exam' ? 'exam' : 'category',
            fld.description || null,
            fld.color || 'indigo',
            Number(fld.sort_order || 0),
            Number(fld.default_duration || 60),
            Number(fld.default_pos_marks ?? 2),
            Number(fld.default_neg_marks ?? 0.5),
            Number(fld.default_total_q || 100),
            fld.created_at || now,
            fld.updated_at || now,
          ]
        );
        restoredCounts.question_folders++;
      }

      for (const fl of filesList) {
        const flId = String(fl?.id || '').trim();
        const folderId = String(fl?.folder_id || '').trim();
        const flName = String(fl?.name || '').trim();
        if (!flId || !folderId || !flName) continue;
        const flStatus = normalizeVaultPublishStatus(fl.publish_status, fl.is_published_to_students);
        db.run(
          `INSERT INTO question_files (
            id, folder_id, name, original_filename, source_type, exam_name, pyq_year, exam_date, shift, tier,
            description, is_published_to_students, published_exam_id, duration_minutes, positive_marks, negative_marks,
            total_marks, publish_status, start_datetime, end_datetime,
            language_mode, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            folder_id = excluded.folder_id,
            name = excluded.name,
            original_filename = COALESCE(excluded.original_filename, question_files.original_filename),
            source_type = excluded.source_type,
            exam_name = COALESCE(excluded.exam_name, question_files.exam_name),
            pyq_year = COALESCE(excluded.pyq_year, question_files.pyq_year),
            exam_date = COALESCE(excluded.exam_date, question_files.exam_date),
            shift = COALESCE(excluded.shift, question_files.shift),
            tier = COALESCE(excluded.tier, question_files.tier),
            description = COALESCE(excluded.description, question_files.description),
            is_published_to_students = excluded.is_published_to_students,
            published_exam_id = COALESCE(excluded.published_exam_id, question_files.published_exam_id),
            duration_minutes = excluded.duration_minutes,
            positive_marks = excluded.positive_marks,
            negative_marks = excluded.negative_marks,
            total_marks = COALESCE(excluded.total_marks, question_files.total_marks),
            publish_status = excluded.publish_status,
            start_datetime = COALESCE(excluded.start_datetime, question_files.start_datetime),
            end_datetime = COALESCE(excluded.end_datetime, question_files.end_datetime),
            language_mode = excluded.language_mode,
            updated_at = excluded.updated_at`,
          [
            flId,
            folderId,
            flName,
            fl.original_filename || null,
            fl.source_type || 'official_pyq',
            fl.exam_name || null,
            fl.pyq_year || null,
            fl.exam_date || null,
            fl.shift || null,
            fl.tier || null,
            fl.description || null,
            flStatus === 'live' ? 1 : 0,
            fl.published_exam_id || null,
            Number(fl.duration_minutes || 60),
            Number(fl.positive_marks ?? 2),
            Number(fl.negative_marks ?? 0.5),
            fl.total_marks !== undefined && fl.total_marks !== null && Number(fl.total_marks) > 0 ? Number(fl.total_marks) : null,
            flStatus,
            fl.start_datetime || null,
            fl.end_datetime || null,
            fl.language_mode || 'bilingual',
            fl.created_at || now,
            fl.updated_at || now,
          ]
        );
        restoredCounts.question_files++;

        // Restore question_file_items from explicit question_ids (supports Draft & Scheduled papers) or linked exam
        const linkedExamId = fl.published_exam_id ? String(fl.published_exam_id) : '';
        const explicitFileQIds: string[] = Array.isArray(fl.question_ids)
          ? fl.question_ids.map((x: any) => String(x || '').trim()).filter(Boolean)
          : [];
        const restoredFileQIds =
          explicitFileQIds.length > 0
            ? explicitFileQIds
            : linkedExamId
            ? examQuestionMap.get(linkedExamId) || []
            : [];
        if (restoredFileQIds.length > 0) {
          db.run('DELETE FROM question_file_items WHERE file_id = ?', [flId]);
          restoredFileQIds.forEach((qId, idx) => {
            db.run(
              `INSERT OR IGNORE INTO question_file_items (id, file_id, question_id, order_index, created_at)
               VALUES (?, ?, ?, ?, ?)`,
              [makeId('qfi'), flId, qId, idx, now]
            );
          });
        }
      }

      for (const pat of patternsList) {
        const pid = String(pat?.id || '').trim();
        const code = String(pat?.code || '').trim();
        const pname = String(pat?.name || '').trim();
        const cat = String(pat?.category || '').trim();
        if (!pid || !code || !pname || !cat) continue;
        const codeConflict = dbGet<{ id: string }>(
          'SELECT id FROM exam_patterns WHERE code = ? AND id != ?',
          [code, pid]
        );
        if (codeConflict) continue;
        db.run(
          `INSERT INTO exam_patterns (
            id, code, name, category, default_duration_minutes, default_positive_marks,
            default_negative_marks, total_questions_default, language_support, sections_json,
            is_active, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            category = excluded.category,
            default_duration_minutes = excluded.default_duration_minutes,
            default_positive_marks = excluded.default_positive_marks,
            default_negative_marks = excluded.default_negative_marks,
            total_questions_default = excluded.total_questions_default,
            language_support = excluded.language_support,
            sections_json = COALESCE(excluded.sections_json, exam_patterns.sections_json),
            is_active = excluded.is_active,
            updated_at = excluded.updated_at`,
          [
            pid,
            code,
            pname,
            cat,
            Number(pat.default_duration_minutes || 60),
            Number(pat.default_positive_marks ?? 2),
            Number(pat.default_negative_marks ?? 0.5),
            Number(pat.total_questions_default || 100),
            pat.language_support || 'bilingual',
            pat.sections_json || null,
            pat.is_active === 0 || pat.is_active === false ? 0 : 1,
            pat.created_at || now,
            pat.updated_at || now,
          ]
        );
        restoredCounts.exam_patterns++;
      }

      for (const d of docsList) {
        const did = String(d?.id || '').trim();
        if (!did || !d.exam_name || !d.original_filename || !d.file_sha256 || !d.drive_file_id || !d.drive_web_view_link) {
          continue;
        }
        db.run(
          `INSERT INTO pyq_documents (
            id, exam_pattern_id, exam_name, exam_year, shift, original_filename,
            file_sha256, file_size_bytes, drive_folder_name, drive_file_id, drive_web_view_link,
            language_detected, pdf_type, page_count, ingestion_status, question_folder_id,
            uploaded_by, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            ingestion_status = excluded.ingestion_status,
            question_folder_id = COALESCE(excluded.question_folder_id, pyq_documents.question_folder_id),
            updated_at = excluded.updated_at`,
          [
            did,
            d.exam_pattern_id || null,
            d.exam_name,
            d.exam_year || null,
            d.shift || null,
            d.original_filename,
            d.file_sha256,
            Number(d.file_size_bytes || 0),
            d.drive_folder_name || 'Pariksha CBT Source PDFs',
            d.drive_file_id,
            d.drive_web_view_link,
            d.language_detected || 'pending',
            d.pdf_type || 'pending',
            Number(d.page_count || 0),
            d.ingestion_status || 'archived_in_drive',
            d.question_folder_id || null,
            d.uploaded_by || null,
            d.notes || null,
            d.created_at || now,
            d.updated_at || now,
          ]
        );
        restoredCounts.pyq_documents++;
      }

      for (const u of usersList) {
        const uid = String(u?.id || '').trim();
        const uEmail = String(u?.email || '').trim().toLowerCase();
        const uName = String(u?.name || '').trim();
        if (!uid || !uEmail || !uName) continue;
        const resolvedRole: 'admin' | 'student' = isApprovedAdminEmail(uEmail) ? 'admin' : 'student';
        const existingByEmail = dbGet<any>('SELECT id, roll_number FROM users WHERE LOWER(email) = LOWER(?)', [uEmail]);
        if (existingByEmail && existingByEmail.id !== uid) {
          db.run(
            `UPDATE users SET
              name = COALESCE(NULLIF(?, ''), name),
              mobile = COALESCE(NULLIF(?, ''), mobile),
              role = ?,
              updated_at = ?
            WHERE id = ?`,
            [uName, u.mobile || '', resolvedRole, now, existingByEmail.id]
          );
          restoredCounts.users++;
          continue;
        }
        const rawRoll = u.roll_number ? String(u.roll_number).trim() : '';
        const rollConflict = rawRoll
          ? dbGet<any>('SELECT id FROM users WHERE roll_number = ? AND id != ?', [rawRoll, uid])
          : null;
        const safeRoll =
          rawRoll && !rollConflict
            ? rawRoll
            : existingByEmail?.roll_number ||
              (resolvedRole === 'admin' ? `ADMIN-${uid.slice(-4)}` : generateUniqueRollNumber());
        const gateToken = `GATE-${safeRoll.replace(/[^0-9]/g, '').slice(-6) || '100001'}`;
        db.run(
          `INSERT INTO users (
            id, name, email, mobile, roll_number, role, status,
            admit_card_enabled, email_verified, entry_token, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = COALESCE(NULLIF(excluded.name, ''), users.name),
            mobile = COALESCE(NULLIF(excluded.mobile, ''), users.mobile),
            roll_number = COALESCE(NULLIF(users.roll_number, ''), excluded.roll_number),
            role = excluded.role,
            status = excluded.status,
            email_verified = CASE WHEN users.email_verified = 1 THEN 1 ELSE excluded.email_verified END,
            updated_at = excluded.updated_at`,
          [
            uid,
            uName,
            uEmail,
            u.mobile || '',
            safeRoll,
            resolvedRole,
            u.status === 'inactive' ? 'inactive' : 'active',
            u.emailVerified === false || u.email_verified === 0 ? 0 : 1,
            gateToken,
            u.created_at || now,
            u.updated_at || now,
          ]
        );
        restoredCounts.users++;
      }

      for (const att of attemptsList) {
        const aid = String(att?.id || '').trim();
        const eid = String(att?.exam_id || '').trim();
        const sid = String(att?.student_id || '').trim();
        const st = String(att?.status || '').trim();
        if (!aid || !eid || !sid || !['in_progress', 'completed', 'submitted', 'terminated'].includes(st)) continue;
        const normStatus = st === 'submitted' ? 'completed' : st;
        db.run(
          `INSERT INTO exam_attempts (id, exam_id, student_id, status, start_time, end_time, tab_switches, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             status = CASE WHEN exam_attempts.status = 'completed' THEN 'completed' ELSE excluded.status END,
             end_time = COALESCE(exam_attempts.end_time, excluded.end_time),
             tab_switches = MAX(COALESCE(exam_attempts.tab_switches, 0), COALESCE(excluded.tab_switches, 0))`,
          [
            aid,
            eid,
            sid,
            normStatus,
            att.start_time || now,
            att.end_time || null,
            Number(att.tab_switches || 0),
            att.created_at || att.start_time || now,
          ]
        );
        restoredCounts.exam_attempts++;
      }

      for (const resRow of resultsList) {
        const rid = String(resRow?.id || '').trim();
        const aid = String(resRow?.attempt_id || '').trim();
        const eid = String(resRow?.exam_id || '').trim();
        const sid = String(resRow?.student_id || '').trim();
        if (!rid || !aid || !eid || !sid) continue;
        db.run(
          `INSERT OR IGNORE INTO results (
            id, attempt_id, exam_id, student_id, total_questions, total_marks, attempted,
            correct, wrong, unanswered, marks_obtained, negative_marks_deducted, final_score,
            percentage, accuracy, time_taken_seconds, rank, is_published, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            rid,
            aid,
            eid,
            sid,
            Number(resRow.total_questions || 0),
            Number(resRow.total_marks || 0),
            Number(resRow.attempted || 0),
            Number(resRow.correct || 0),
            Number(resRow.wrong || 0),
            Number(resRow.unanswered || 0),
            Number(resRow.marks_obtained ?? resRow.final_score ?? 0),
            Number(resRow.negative_marks_deducted || 0),
            Number(resRow.final_score ?? 0),
            Number(resRow.percentage ?? 0),
            Number(resRow.accuracy ?? 0),
            Number(resRow.time_taken_seconds || 0),
            Number(resRow.rank || 1),
            resRow.is_published === 0 || resRow.is_published === false ? 0 : 1,
            resRow.created_at || now,
          ]
        );
        restoredCounts.results++;
      }

      for (const [k, v] of Object.entries(settingsObj)) {
        if (!k || k === 'synced_at' || k.startsWith('smtp_') || k.startsWith('firebase_')) continue;
        if (v === undefined || v === null) continue;
        db.run(
          'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          [k, String(v)]
        );
        restoredCounts.settings++;
      }

      db.run('COMMIT;');
      persistDbImmediate();
      res.json({ success: true, restoredCounts });
    } catch (err: any) {
      try {
        db.run('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      console.error('[Firebase Hydrate Error]', err);
      res.status(500).json({ error: err?.message || 'Failed to restore cloud data into local database' });
    }
  });

  // -------------------- FIRESTORE PUBLIC AUTO-RESTORE & STARTUP BOOTSTRAP --------------------
  const fromFirestoreValue = (v: any): any => {
    if (!v || typeof v !== 'object') return null;
    if ('stringValue' in v) return String(v.stringValue);
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('booleanValue' in v) return Boolean(v.booleanValue);
    if ('nullValue' in v) return null;
    if ('timestampValue' in v) return String(v.timestampValue);
    if ('arrayValue' in v) {
      const vals = v.arrayValue?.values;
      return Array.isArray(vals) ? vals.map(fromFirestoreValue) : [];
    }
    if ('mapValue' in v) {
      const out: Record<string, any> = {};
      const fields = v.mapValue?.fields || {};
      for (const [k, fv] of Object.entries(fields)) {
        out[k] = fromFirestoreValue(fv);
      }
      return out;
    }
    return null;
  };

  const firestoreDocToObject = (doc: any): Record<string, any> | null => {
    if (!doc || typeof doc !== 'object' || !doc.name) return null;
    const id = String(doc.name).split('/').pop() || '';
    if (!id) return null;
    const out: Record<string, any> = { id };
    const fields = doc.fields || {};
    for (const [k, fv] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(fv);
    }
    return out;
  };

  const fetchWithTimeout = async (url: string, init: RequestInit, timeoutMs: number) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  const applyPublicRestoreToSqlite = (examsList: any[], questionsList: any[]) => {
    const now = new Date().toISOString();
    const restoredCounts = { exams: 0, questions: 0, exam_questions: 0 };

    db.run('BEGIN TRANSACTION;');
    try {
      const fallbackSubjectId =
        dbGet<{ id: string }>('SELECT id FROM subjects ORDER BY rowid ASC LIMIT 1')?.id || 'sub_gs';

      for (const q of questionsList) {
        const qid = String(q?.id || '').trim();
        const qEn = String(q?.question_en || q?.question_hi || '').trim();
        if (!qid || !qEn) continue;

        const existingQ = dbGet<{ id: string }>('SELECT id FROM questions WHERE id = ?', [qid]);
        if (existingQ) continue;

        const cleanSupportingJson = (() => {
          if (!q.supporting_images_json && !Array.isArray(q.supporting_images)) return null;
          try {
            const arr = Array.isArray(q.supporting_images)
              ? q.supporting_images
              : JSON.parse(String(q.supporting_images_json));
            if (!Array.isArray(arr)) return null;
            const filtered = arr
              .map((u: any) => String(u || '').trim())
              .filter((u: string) => Boolean(u) && !u.toLowerCase().startsWith('data:'));
            return filtered.length > 0 ? JSON.stringify(filtered) : null;
          } catch {
            return null;
          }
        })();

        db.run(
          `INSERT OR IGNORE INTO questions (
            id, question_id_code, subject_id, topic_id, subtopic,
            question_en, question_hi,
            option_a_en, option_a_hi, option_b_en, option_b_hi,
            option_c_en, option_c_hi, option_d_en, option_d_hi,
            option_a_image_url, option_b_image_url, option_c_image_url, option_d_image_url,
            image_url, supporting_images_json,
            image_drive_file_id, option_a_drive_file_id, option_b_drive_file_id,
            option_c_drive_file_id, option_d_drive_file_id,
            has_diagram, correct_answer, difficulty, marks, negative_marks,
            explanation, explanation_en, explanation_hi,
            source_type, verification_status, language_mode,
            exam_category, pyq_year, shift,
            source_document_id, original_filename, source_document_drive_id, source_page_number,
            question_origin_category, exam_pattern_id, translation_status, parent_question_id,
            content_hash, created_at
          ) VALUES (
            ?, ?, ?, ?, ?,
            ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?,
            ?, ?, ?,
            ?, ?,
            ?, 'PENDING', ?, ?, ?,
            '', '', '',
            ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?
          )`,
          [
            qid,
            q.question_id_code || null,
            String(q.subject_id || '').trim() || fallbackSubjectId,
            q.topic_id || null,
            q.subtopic || null,
            qEn,
            q.question_hi || '',
            q.option_a_en || '',
            q.option_a_hi || '',
            q.option_b_en || '',
            q.option_b_hi || '',
            q.option_c_en || '',
            q.option_c_hi || '',
            q.option_d_en || '',
            q.option_d_hi || '',
            q.option_a_image_url || null,
            q.option_b_image_url || null,
            q.option_c_image_url || null,
            q.option_d_image_url || null,
            q.image_url || null,
            cleanSupportingJson,
            q.image_drive_file_id || null,
            q.option_a_drive_file_id || null,
            q.option_b_drive_file_id || null,
            q.option_c_drive_file_id || null,
            q.option_d_drive_file_id || null,
            q.has_diagram || cleanSupportingJson ? 1 : 0,
            q.difficulty || 'medium',
            Number(q.marks ?? 1),
            Number(q.negative_marks ?? 0.25),
            q.source_type || 'manual',
            q.verification_status || 'admin_verified',
            q.language_mode || 'bilingual',
            q.exam_category || null,
            q.pyq_year || null,
            q.shift || null,
            q.source_document_id || null,
            q.original_filename || null,
            q.source_document_drive_id || null,
            q.source_page_number !== undefined && q.source_page_number !== null ? Number(q.source_page_number) : null,
            q.question_origin_category || null,
            q.exam_pattern_id || null,
            q.translation_status || null,
            q.parent_question_id || null,
            q.content_hash || null,
            q.created_at || now,
          ]
        );
        restoredCounts.questions++;
      }

      for (const e of examsList) {
        const eid = String(e?.id || '').trim();
        const ename = String(e?.name || '').trim();
        if (!eid || !ename) continue;
        if (!['live', 'scheduled'].includes(String(e.status || ''))) continue;

        const existingExam = dbGet<{ id: string }>('SELECT id FROM exams WHERE id = ?', [eid]);
        const qIds: string[] = Array.isArray(e.question_ids)
          ? e.question_ids.map((x: any) => String(x || '').trim()).filter(Boolean)
          : [];
        const totalQ = Number(e.total_questions || qIds.length || 0);

        if (!existingExam) {
          db.run(
            `INSERT OR IGNORE INTO exams (
              id, name, exam_code, exam_category, exam_type, description, subject_id,
              sub_exam, pyq_year, exam_date, shift, tier,
              total_questions, total_marks, passing_marks,
              duration_minutes, positive_marks, negative_marks, language_mode, difficulty_level,
              exam_mode, start_datetime, end_datetime, status, instructions, is_active, is_locked,
              results_published, admit_card_enabled, allow_reattempt, max_attempts,
              require_gate_verification, calculator_enabled, created_at
            ) VALUES (
              ?, ?, ?, ?, ?, ?, ?,
              ?, ?, ?, ?, ?,
              ?, ?, ?,
              ?, ?, ?, ?, ?,
              ?, ?, ?, ?, ?, ?, ?,
              ?, ?, ?, ?,
              ?, ?, ?
            )`,
            [
              eid,
              ename,
              e.exam_code || null,
              e.exam_category || e.category || null,
              e.exam_type || 'Mock Test',
              e.description || null,
              e.subject_id || null,
              e.sub_exam || null,
              e.pyq_year || null,
              e.exam_date || null,
              e.shift || null,
              e.tier || null,
              totalQ,
              Number(e.total_marks ?? totalQ),
              Number(e.passing_marks ?? 33),
              Number(e.duration_minutes || 60),
              Number(e.positive_marks ?? 1),
              Number(e.negative_marks ?? 0.25),
              e.language_mode || 'bilingual',
              e.difficulty_level || 'Mixed',
              e.exam_mode || 'Full Test',
              e.start_datetime || now,
              e.end_datetime || new Date(Date.now() + 365 * 86400000).toISOString(),
              e.status,
              e.instructions || 'Standard CBT instructions apply.',
              e.is_active === 0 || e.is_active === false ? 0 : 1,
              e.is_locked === 1 || e.is_locked === true ? 1 : 0,
              e.results_published === 0 || e.results_published === false ? 0 : 1,
              e.admit_card_enabled === 0 || e.admit_card_enabled === false ? 0 : 1,
              e.allow_reattempt === 0 || e.allow_reattempt === false ? 0 : 1,
              Number(e.max_attempts || 0),
              e.require_gate_verification ? 1 : 0,
              e.calculator_enabled === 0 || e.calculator_enabled === false ? 0 : 1,
              e.created_at || now,
            ]
          );
          restoredCounts.exams++;
        }

        const existingLinkCount =
          dbGet<{ c: number }>('SELECT COUNT(*) as c FROM exam_questions WHERE exam_id = ?', [eid])?.c || 0;
        if (qIds.length > 0 && existingLinkCount === 0) {
          qIds.forEach((qId, idx) => {
            const hasQ = dbGet<{ id: string }>('SELECT id FROM questions WHERE id = ?', [qId]);
            if (hasQ) {
              db.run(
                'INSERT OR IGNORE INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)',
                [makeId('eq'), eid, qId, idx]
              );
              restoredCounts.exam_questions++;
            }
          });
        }
      }

      db.run('COMMIT;');
      persistDbImmediate();
      return restoredCounts;
    } catch (err) {
      try {
        db.run('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  };

  let inFlightFirestoreBootstrap: Promise<void> | null = null;
  let lastBootstrapAttemptAt = 0;

  const autoBootstrapExamsFromFirestore = async (force = false): Promise<void> => {
    if (inFlightFirestoreBootstrap) {
      return inFlightFirestoreBootstrap;
    }
    if (!force && Date.now() - lastBootstrapAttemptAt < 10_000) {
      return;
    }
    lastBootstrapAttemptAt = Date.now();

    inFlightFirestoreBootstrap = (async () => {
      try {
        const localSetting = String(getSetting('student_auto_restore', 'true')).trim().toLowerCase();
        if (!force && (localSetting === 'false' || localSetting === 'inactive')) {
          return;
        }

        const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
        if (!fs.existsSync(configPath)) return;
        const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        const projectId = String(cfg?.projectId || '').trim();
        const databaseId = String(cfg?.firestoreDatabaseId || '(default)').trim() || '(default)';
        if (!projectId) return;

        const docsBase = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`;

        // 1. Check remote Admin toggle settings/public.student_auto_restore
        try {
          const settingsRes = await fetchWithTimeout(`${docsBase}/settings/public`, { method: 'GET' }, 6000);
          if (settingsRes.ok) {
            const settingsDoc = await settingsRes.json();
            const parsed = firestoreDocToObject(settingsDoc);
            const rawToggle = parsed?.student_auto_restore;
            if (rawToggle !== undefined && rawToggle !== null) {
              const toggleStr = String(rawToggle).trim().toLowerCase();
              if (rawToggle === false || toggleStr === 'false' || toggleStr === 'inactive') {
                setSetting('student_auto_restore', 'false');
                return;
              }
              setSetting('student_auto_restore', 'true');
            }
          }
        } catch {
          // If settings/public fetch fails transiently, continue safely if local isn't disabled
        }

        // 2. Query published exams via Firestore REST :runQuery (never exposes private collections)
        const examsRes = await fetchWithTimeout(
          `${docsBase}:runQuery`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: 'exams' }],
                limit: 500,
              },
            }),
          },
          10000
        );
        if (!examsRes.ok) {
          console.warn(`[Auto-Bootstrap] Firestore exams :runQuery failed with HTTP ${examsRes.status}`);
          return;
        }
        const examRows: any[] = await examsRes.json();
        const activeExams = examRows
          .map((row) => firestoreDocToObject(row?.document))
          .filter((e): e is Record<string, any> => Boolean(e && e.id && e.name))
          .filter((e) => ['live', 'scheduled'].includes(String(e.status || '')))
          .filter((e) => e.is_active !== 0 && e.is_active !== false);

        if (activeExams.length === 0) return;

        // 3. Only fetch public_exam_questions when at least one published exam is missing or unlinked locally
        const needsQuestions = activeExams.some((e) => {
          const exists = dbGet<{ id: string }>('SELECT id FROM exams WHERE id = ?', [e.id]);
          if (!exists) return true;
          const linkCount = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM exam_questions WHERE exam_id = ?', [e.id])?.c || 0;
          return linkCount === 0;
        });

        if (!needsQuestions) {
          return;
        }

        const qRes = await fetchWithTimeout(
          `${docsBase}:runQuery`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: 'public_exam_questions' }],
                limit: 5000,
              },
            }),
          },
          15000
        );
        if (!qRes.ok) {
          console.warn(`[Auto-Bootstrap] Firestore public_exam_questions :runQuery failed with HTTP ${qRes.status}`);
          return;
        }
        const qRows: any[] = await qRes.json();
        const publicQuestions = qRows
          .map((row) => firestoreDocToObject(row?.document))
          .filter((q): q is Record<string, any> => Boolean(q && q.id));

        const restoredCounts = applyPublicRestoreToSqlite(activeExams, publicQuestions);
        if (restoredCounts.exams > 0 || restoredCounts.questions > 0 || restoredCounts.exam_questions > 0) {
          console.log(
            `[Auto-Bootstrap] Restored ${restoredCounts.exams} exam(s), ${restoredCounts.questions} question(s), ${restoredCounts.exam_questions} link(s) from Firestore.`
          );
        }
      } catch (err: any) {
        console.warn('[Auto-Bootstrap] Startup restore skipped:', err?.message || err);
      } finally {
        inFlightFirestoreBootstrap = null;
      }
    })();

    return inFlightFirestoreBootstrap;
  };

  // Safe student-triggered auto-restore: only inserts missing published exams & sanitized questions
  // (never overwrites existing admin data; stores correct_answer = 'PENDING' until Admin hydrates real keys).
  app.post('/api/firebase/student-restore', requireAuth, (req, res) => {
    const body = req.body || {};
    const examsList: any[] = Array.isArray(body.exams) ? body.exams : [];
    const questionsList: any[] = Array.isArray(body.questions) ? body.questions : [];
    try {
      const restoredCounts = applyPublicRestoreToSqlite(examsList, questionsList);
      res.json({ success: true, restoredCounts });
    } catch (err: any) {
      console.error('[Student Restore Error]', err);
      res.status(500).json({ error: err?.message || 'Failed to auto-restore published exams' });
    }
  });

  // Restore the authenticated student's OWN attempts & scorecards from Firestore into local SQLite
  app.post('/api/firebase/student-restore-history', requireAuth, (req: AuthedRequest, res) => {
    const studentId = req.auth?.id;
    if (!studentId) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const body = req.body || {};
    const attemptsList: any[] = Array.isArray(body.exam_attempts) ? body.exam_attempts : [];
    const resultsList: any[] = Array.isArray(body.results) ? body.results : [];
    const now = new Date().toISOString();
    const restored = { exam_attempts: 0, results: 0 };

    try {
      db.run('BEGIN TRANSACTION;');
      for (const att of attemptsList) {
        const aid = String(att?.id || '').trim();
        const eid = String(att?.exam_id || '').trim();
        const attSid = String(att?.student_id || '').trim();
        const st = String(att?.status || '').trim();
        if (!aid || !eid || attSid !== studentId) continue;
        if (!['in_progress', 'completed', 'submitted', 'terminated'].includes(st)) continue;
        const normStatus = st === 'submitted' ? 'completed' : st;
        db.run(
          `INSERT OR IGNORE INTO exam_attempts (id, exam_id, student_id, status, start_time, end_time, tab_switches, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            aid,
            eid,
            studentId,
            normStatus,
            att.start_time || now,
            att.end_time || null,
            Number(att.tab_switches || 0),
            att.created_at || att.start_time || now,
          ]
        );
        restored.exam_attempts++;
      }

      for (const r of resultsList) {
        const rid = String(r?.id || '').trim();
        const aid = String(r?.attempt_id || '').trim();
        const eid = String(r?.exam_id || '').trim();
        const resSid = String(r?.student_id || '').trim();
        if (!rid || !aid || !eid || resSid !== studentId) continue;
        db.run(
          `INSERT OR IGNORE INTO results (
            id, attempt_id, exam_id, student_id, total_questions, total_marks, attempted,
            correct, wrong, unanswered, marks_obtained, negative_marks_deducted, final_score,
            percentage, accuracy, time_taken_seconds, rank, is_published, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            rid,
            aid,
            eid,
            studentId,
            Number(r.total_questions || 0),
            Number(r.total_marks || 0),
            Number(r.attempted || 0),
            Number(r.correct || 0),
            Number(r.wrong || 0),
            Number(r.unanswered || 0),
            Number(r.marks_obtained ?? r.final_score ?? 0),
            Number(r.negative_marks_deducted || 0),
            Number(r.final_score ?? 0),
            Number(r.percentage ?? 0),
            Number(r.accuracy ?? 0),
            Number(r.time_taken_seconds || 0),
            Number(r.rank || 1),
            r.is_published === 0 || r.is_published === false ? 0 : 1,
            r.created_at || now,
          ]
        );
        restored.results++;
      }

      db.run('COMMIT;');
      persistDbImmediate();
      res.json({ success: true, restored });
    } catch (err: any) {
      try {
        db.run('ROLLBACK;');
      } catch {
        // ignore
      }
      console.error('[Student History Restore Error]', err);
      res.status(500).json({ error: err?.message || 'Failed to restore candidate history' });
    }
  });

  // -------------------- LOCAL FULL BACKUP & RESTORE (100% FREE, 0 FIREBASE READS/WRITES) --------------------
  const csvEscape = (value: any): string => {
    if (value === null || value === undefined) return '';
    const str = String(value);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  app.get('/api/backup/stats', requireAdmin, (_req, res) => {
    try {
      res.json({
        subjects: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM subjects')?.c || 0,
        topics: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM topics')?.c || 0,
        questions: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM questions')?.c || 0,
        exams: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM exams')?.c || 0,
        exam_questions: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM exam_questions')?.c || 0,
        students: dbGet<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE role = 'student'")?.c || 0,
        exam_attempts: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM exam_attempts')?.c || 0,
        results: dbGet<{ c: number }>('SELECT COUNT(*) as c FROM results')?.c || 0,
        db_size_bytes: fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to read backup stats' });
    }
  });

  app.get('/api/backup/export-json', requireAdmin, (_req, res) => {
    try {
      const subjects = dbAll<any>('SELECT * FROM subjects ORDER BY created_at ASC');
      const topics = dbAll<any>('SELECT * FROM topics ORDER BY created_at ASC');
      const questions = dbAll<any>('SELECT * FROM questions ORDER BY created_at ASC');
      const exams = dbAll<any>('SELECT * FROM exams ORDER BY created_at ASC');
      const examQuestions = dbAll<any>('SELECT * FROM exam_questions ORDER BY exam_id ASC, order_index ASC');
      const users = dbAll<any>('SELECT * FROM users ORDER BY created_at ASC');
      const examAttempts = dbAll<any>('SELECT * FROM exam_attempts ORDER BY created_at ASC');
      const answers = dbAll<any>('SELECT * FROM answers ORDER BY updated_at ASC');
      const results = dbAll<any>('SELECT * FROM results ORDER BY created_at ASC');
      const candidateVerifications = dbAll<any>('SELECT * FROM candidate_verifications ORDER BY created_at ASC');
      const approvedAdminEmails = dbAll<any>('SELECT * FROM approved_admin_emails ORDER BY created_at ASC');

      const safeSettingKeys = new Set([
        'site_title',
        'default_exam_duration',
        'default_marks',
        'default_negative_marks',
        'allow_student_registration',
        'show_result_immediately',
        'student_calculator_enabled',
        'student_reg_otp_enabled',
        'student_auto_restore',
        'exam_access_mode',
        'require_gate_verification',
      ]);
      const allSettings = dbAll<{ key: string; value: string }>('SELECT key, value FROM settings');
      const settings: Record<string, string> = {};
      for (const row of allSettings) {
        if (safeSettingKeys.has(row.key)) {
          settings[row.key] = row.value;
        }
      }

      const payload = {
        backup_version: 2,
        exported_at: new Date().toISOString(),
        source: 'pariksha-cbt-local-sqlite',
        counts: {
          subjects: subjects.length,
          topics: topics.length,
          questions: questions.length,
          exams: exams.length,
          exam_questions: examQuestions.length,
          users: users.length,
          exam_attempts: examAttempts.length,
          answers: answers.length,
          results: results.length,
          candidate_verifications: candidateVerifications.length,
          approved_admin_emails: approvedAdminEmails.length,
        },
        subjects,
        topics,
        questions,
        exams,
        exam_questions: examQuestions,
        users,
        exam_attempts: examAttempts,
        answers,
        results,
        candidate_verifications: candidateVerifications,
        approved_admin_emails: approvedAdminEmails,
        settings,
      };

      const dateTag = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="pariksha-cbt-backup-${dateTag}.json"`);
      res.send(JSON.stringify(payload, null, 2));
    } catch (err: any) {
      console.error('[Backup Export JSON Error]', err);
      res.status(500).json({ error: err?.message || 'Failed to export JSON backup' });
    }
  });

  app.get('/api/backup/export-csv', requireAdmin, (_req, res) => {
    try {
      const rows = dbAll<any>(
        `SELECT q.*, s.name as subject_name, t.name as topic_name
         FROM questions q
         LEFT JOIN subjects s ON q.subject_id = s.id
         LEFT JOIN topics t ON q.topic_id = t.id
         ORDER BY q.created_at ASC`
      );

      const headers = [
        'id',
        'question_id_code',
        'subject_name',
        'topic_name',
        'exam_category',
        'pyq_year',
        'shift',
        'difficulty',
        'marks',
        'negative_marks',
        'question_en',
        'question_hi',
        'option_a_en',
        'option_a_hi',
        'option_b_en',
        'option_b_hi',
        'option_c_en',
        'option_c_hi',
        'option_d_en',
        'option_d_hi',
        'correct_answer',
        'explanation_en',
        'explanation_hi',
        'image_url',
        'option_a_image_url',
        'option_b_image_url',
        'option_c_image_url',
        'option_d_image_url',
        'source_type',
        'created_at',
      ];

      const lines = [headers.join(',')];
      for (const r of rows) {
        lines.push(headers.map((h) => csvEscape(r[h])).join(','));
      }

      const dateTag = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="pariksha-cbt-questions-${dateTag}.csv"`);
      // Prepend UTF-8 BOM so Hindi renders cleanly in Microsoft Excel
      res.send('\uFEFF' + lines.join('\r\n'));
    } catch (err: any) {
      console.error('[Backup Export CSV Error]', err);
      res.status(500).json({ error: err?.message || 'Failed to export CSV backup' });
    }
  });

  app.post('/api/backup/import-json', requireAdmin, (req, res) => {
    const body = req.body || {};
    const data = body.backup && typeof body.backup === 'object' ? body.backup : body;
    const overwrite = Boolean(body.overwrite);

    const subjectsList: any[] = Array.isArray(data.subjects) ? data.subjects : [];
    const topicsList: any[] = Array.isArray(data.topics) ? data.topics : [];
    const questionsList: any[] = Array.isArray(data.questions) ? data.questions : [];
    const examsList: any[] = Array.isArray(data.exams) ? data.exams : [];
    const examQuestionsList: any[] = Array.isArray(data.exam_questions) ? data.exam_questions : [];
    const usersList: any[] = Array.isArray(data.users) ? data.users : [];
    const attemptsList: any[] = Array.isArray(data.exam_attempts) ? data.exam_attempts : [];
    const answersList: any[] = Array.isArray(data.answers) ? data.answers : [];
    const resultsList: any[] = Array.isArray(data.results) ? data.results : [];
    const verifsList: any[] = Array.isArray(data.candidate_verifications) ? data.candidate_verifications : [];

    if (
      subjectsList.length === 0 &&
      topicsList.length === 0 &&
      questionsList.length === 0 &&
      examsList.length === 0 &&
      examQuestionsList.length === 0 &&
      usersList.length === 0 &&
      attemptsList.length === 0 &&
      resultsList.length === 0
    ) {
      res.status(400).json({ error: 'Invalid or empty backup file. No subjects, questions, exams, or student records found.' });
      return;
    }

    const now = new Date().toISOString();
    const restored = {
      subjects: 0,
      topics: 0,
      questions: 0,
      exams: 0,
      exam_questions: 0,
      users: 0,
      exam_attempts: 0,
      answers: 0,
      results: 0,
    };
    const insertVerb = overwrite ? 'INSERT OR REPLACE' : 'INSERT OR IGNORE';

    const getTableCols = (table: string): Set<string> => {
      try {
        const resCols = db.exec(`PRAGMA table_info(${table})`);
        const values = resCols?.[0]?.values || [];
        return new Set(values.map((r: any) => String(r[1])));
      } catch {
        return new Set();
      }
    };

    try {
      db.run('BEGIN TRANSACTION;');

      const subjectCols = getTableCols('subjects');
      for (const s of subjectsList) {
        const id = String(s?.id || '').trim();
        const name = String(s?.name || '').trim();
        if (!id || !name) continue;
        const cols = ['id', 'name', 'code', 'description', 'created_at'].filter((c) => subjectCols.has(c));
        const vals = cols.map((c) => {
          if (c === 'id') return id;
          if (c === 'name') return name;
          if (c === 'created_at') return s.created_at || now;
          return s[c] ?? null;
        });
        db.run(
          `${insertVerb} INTO subjects (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
          vals
        );
        restored.subjects++;
      }

      const topicCols = getTableCols('topics');
      for (const t of topicsList) {
        const id = String(t?.id || '').trim();
        const name = String(t?.name || '').trim();
        if (!id || !name) continue;
        const cols = ['id', 'subject_id', 'name', 'description', 'created_at'].filter((c) => topicCols.has(c));
        const vals = cols.map((c) => {
          if (c === 'id') return id;
          if (c === 'name') return name;
          if (c === 'created_at') return t.created_at || now;
          return t[c] ?? null;
        });
        db.run(
          `${insertVerb} INTO topics (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
          vals
        );
        restored.topics++;
      }

      const fallbackSubjectId =
        dbGet<{ id: string }>('SELECT id FROM subjects ORDER BY rowid ASC LIMIT 1')?.id || 'sub_gs';

      const questionCols = getTableCols('questions');
      for (const q of questionsList) {
        const id = String(q?.id || '').trim();
        const qText = String(q?.question_en || q?.question_hi || '').trim();
        if (!id || !qText) continue;
        const keys = Object.keys(q).filter((k) => questionCols.has(k));
        if (!keys.includes('id')) keys.unshift('id');
        const vals = keys.map((k) => {
          if (k === 'id') return id;
          if (k === 'subject_id') return String(q.subject_id || '').trim() || fallbackSubjectId;
          if (k === 'created_at') return q.created_at || now;
          const v = q[k];
          if (v === undefined) return null;
          if (typeof v === 'boolean') return v ? 1 : 0;
          if (v !== null && typeof v === 'object') return JSON.stringify(v);
          return v;
        });
        db.run(
          `${insertVerb} INTO questions (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
          vals
        );
        restored.questions++;
      }

      const examCols = getTableCols('exams');
      for (const e of examsList) {
        const id = String(e?.id || '').trim();
        const name = String(e?.name || '').trim();
        if (!id || !name) continue;
        const keys = Object.keys(e).filter((k) => examCols.has(k));
        if (!keys.includes('id')) keys.unshift('id');
        const vals = keys.map((k) => {
          if (k === 'id') return id;
          if (k === 'name') return name;
          if (k === 'created_at') return e.created_at || now;
          const v = e[k];
          if (v === undefined) return null;
          if (typeof v === 'boolean') return v ? 1 : 0;
          if (v !== null && typeof v === 'object') return JSON.stringify(v);
          return v;
        });
        db.run(
          `${insertVerb} INTO exams (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
          vals
        );
        restored.exams++;
      }

      for (const eq of examQuestionsList) {
        const examId = String(eq?.exam_id || '').trim();
        const questionId = String(eq?.question_id || '').trim();
        if (!examId || !questionId) continue;
        const eqId = String(eq?.id || '').trim() || makeId('eq');
        db.run(
          `${insertVerb} INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)`,
          [eqId, examId, questionId, Number(eq?.order_index ?? 0)]
        );
        restored.exam_questions++;
      }

      const approvedAdminsList: any[] = Array.isArray(data.approved_admin_emails) ? data.approved_admin_emails : [];
      for (const a of approvedAdminsList) {
        const email = String(a?.email || '').trim().toLowerCase();
        if (!email || ADMIN_EMAILS.has(email)) continue;
        db.run(
          `${insertVerb} INTO approved_admin_emails (id, email, name, notes, is_active, added_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            String(a?.id || '').trim() || makeId('adm'),
            email,
            a?.name || null,
            a?.notes || null,
            a?.is_active === false || a?.is_active === 0 ? 0 : 1,
            a?.added_by || 'Backup Restore',
            a?.created_at || now,
            a?.updated_at || now,
          ]
        );
      }

      const userCols = getTableCols('users');
      for (const u of usersList) {
        const id = String(u?.id || '').trim();
        const email = String(u?.email || '').trim().toLowerCase();
        const name = String(u?.name || '').trim();
        if (!id || !email || !name) continue;
        const resolvedRole = isApprovedAdminEmail(email) ? 'admin' : 'student';
        const keys = Object.keys(u).filter((k) => userCols.has(k));
        if (!keys.includes('id')) keys.unshift('id');
        if (!keys.includes('role')) keys.push('role');
        const vals = keys.map((k) => {
          if (k === 'id') return id;
          if (k === 'email') return email;
          if (k === 'role') return resolvedRole;
          if (k === 'created_at') return u.created_at || now;
          const v = u[k];
          if (v === undefined) return null;
          if (typeof v === 'boolean') return v ? 1 : 0;
          return v;
        });
        db.run(
          `${insertVerb} INTO users (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
          vals
        );
        restored.users++;
      }

      const attCols = getTableCols('exam_attempts');
      for (const att of attemptsList) {
        const id = String(att?.id || '').trim();
        const examId = String(att?.exam_id || '').trim();
        const studentId = String(att?.student_id || '').trim();
        if (!id || !examId || !studentId) continue;
        const keys = Object.keys(att).filter((k) => attCols.has(k));
        if (!keys.includes('id')) keys.unshift('id');
        const vals = keys.map((k) => (att[k] === undefined ? null : att[k]));
        db.run(
          `${insertVerb} INTO exam_attempts (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
          vals
        );
        restored.exam_attempts++;
      }

      const ansCols = getTableCols('answers');
      for (const ans of answersList) {
        const id = String(ans?.id || '').trim();
        const attemptId = String(ans?.attempt_id || '').trim();
        const questionId = String(ans?.question_id || '').trim();
        if (!id || !attemptId || !questionId) continue;
        const keys = Object.keys(ans).filter((k) => ansCols.has(k));
        if (!keys.includes('id')) keys.unshift('id');
        const vals = keys.map((k) => (ans[k] === undefined ? null : ans[k]));
        db.run(
          `${insertVerb} INTO answers (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
          vals
        );
        restored.answers++;
      }

      const resCols = getTableCols('results');
      for (const r of resultsList) {
        const id = String(r?.id || '').trim();
        const attemptId = String(r?.attempt_id || '').trim();
        const examId = String(r?.exam_id || '').trim();
        const studentId = String(r?.student_id || '').trim();
        if (!id || !attemptId || !examId || !studentId) continue;
        const keys = Object.keys(r).filter((k) => resCols.has(k));
        if (!keys.includes('id')) keys.unshift('id');
        const vals = keys.map((k) => (r[k] === undefined ? null : r[k]));
        db.run(
          `${insertVerb} INTO results (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
          vals
        );
        restored.results++;
      }

      const verifCols = getTableCols('candidate_verifications');
      for (const cv of verifsList) {
        const id = String(cv?.id || '').trim();
        const examId = String(cv?.exam_id || '').trim();
        const studentId = String(cv?.student_id || '').trim();
        if (!id || !examId || !studentId) continue;
        const keys = Object.keys(cv).filter((k) => verifCols.has(k));
        if (!keys.includes('id')) keys.unshift('id');
        const vals = keys.map((k) => (cv[k] === undefined ? null : cv[k]));
        db.run(
          `${insertVerb} INTO candidate_verifications (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
          vals
        );
      }

      db.run('COMMIT;');
      persistDbImmediate();
      res.json({ success: true, restored, overwrite });
    } catch (err: any) {
      try {
        db.run('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      console.error('[Backup Import JSON Error]', err);
      res.status(500).json({ error: err?.message || 'Failed to restore backup file' });
    }
  });

  // -------------------- AI PYQ MANAGER & MASTER QUESTION HUB --------------------
  app.get('/api/pyq/stats', requireAdmin, (_req, res) => {
    const totalQuestions = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM questions')?.c || 0;
    const totalPyq = dbGet<{ c: number }>("SELECT COUNT(*) as c FROM questions WHERE source_type = 'official_pyq' OR pyq_year IS NOT NULL")?.c || 0;
    const examRows = dbAll<{ ex: string }>('SELECT DISTINCT COALESCE(exam_category, source_exam) as ex FROM questions WHERE COALESCE(exam_category, source_exam) IS NOT NULL');
    const yearRows = dbAll<{ yr: string }>('SELECT DISTINCT COALESCE(pyq_year, source_year) as yr FROM questions WHERE COALESCE(pyq_year, source_year) IS NOT NULL ORDER BY yr DESC');
    const subBreakdown = dbAll<{ name: string; question_count: number }>(
      `SELECT s.name, COUNT(q.id) as question_count FROM subjects s LEFT JOIN questions q ON q.subject_id = s.id GROUP BY s.id ORDER BY question_count DESC`
    );

    res.json({
      total_questions: totalQuestions,
      total_pyq_questions: totalPyq,
      available_exams: examRows.map((r) => r.ex).filter(Boolean),
      available_years: yearRows.map((r) => parseInt(r.yr, 10)).filter((n) => !Number.isNaN(n)),
      subject_breakdown: subBreakdown,
    });
  });

  app.get('/api/pyq/questions', requireAdmin, (req, res) => {
    const { exam, year, subject_id, source_type, verification_status, search, limit } = req.query;
    const clauses: string[] = [];
    const params: any[] = [];

    if (exam && exam !== 'all') {
      clauses.push('(LOWER(COALESCE(q.exam_category, q.source_exam, \'\')) LIKE ?)');
      params.push(`%${String(exam).toLowerCase()}%`);
    }
    if (year && year !== 'all') {
      clauses.push('(COALESCE(q.pyq_year, q.source_year) = ?)');
      params.push(String(year));
    }
    if (subject_id && subject_id !== 'all') {
      clauses.push('(q.subject_id = ? OR LOWER(s.name) = LOWER(?))');
      params.push(String(subject_id), String(subject_id));
    }
    if (source_type && source_type !== 'all') {
      clauses.push('q.source_type = ?');
      params.push(String(source_type));
    }
    if (verification_status && verification_status !== 'all') {
      clauses.push('q.verification_status = ?');
      params.push(String(verification_status));
    }
    if (search) {
      clauses.push('(LOWER(q.question_en) LIKE ? OR LOWER(q.question_hi) LIKE ? OR LOWER(q.question_id_code) LIKE ?)');
      const term = `%${String(search).toLowerCase()}%`;
      params.push(term, term, term);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const lim = Math.min(250, Number(limit) || 100);
    const questions = dbAll(
      `SELECT q.*, s.name as subject_name, t.name as topic_name
       FROM questions q
       LEFT JOIN subjects s ON q.subject_id = s.id
       LEFT JOIN topics t ON q.topic_id = t.id
       ${where}
       ORDER BY q.created_at DESC
       LIMIT ?`,
      [...params, lim]
    );
    res.json({ questions });
  });

  app.post('/api/pyq/upload-pdf', requireAdmin, async (req, res) => {
    try {
      const { pdf_base64, images, raw_text, exam_hint, year_hint, shift_hint, language_mode } = req.body || {};
      const questions = await generateQuestionsWithGemini({
        promptText: raw_text,
        pdfBase64: pdf_base64,
        images,
        examHint: exam_hint,
        yearHint: year_hint,
        shiftHint: shift_hint,
        languageMode: language_mode,
      });

      const subjectBreakdown: Record<string, number> = {};
      const difficultyBreakdown = { easy: 0, medium: 0, hard: 0 };
      questions.forEach((q) => {
        const sn = q.subject_name || 'General Studies';
        subjectBreakdown[sn] = (subjectBreakdown[sn] || 0) + 1;
        if (q.difficulty in difficultyBreakdown) {
          difficultyBreakdown[q.difficulty as 'easy' | 'medium' | 'hard'] += 1;
        }
      });

      res.json({
        questions,
        total_count: questions.length,
        subject_breakdown: subjectBreakdown,
        difficulty_breakdown: difficultyBreakdown,
        language_breakdown: { bilingual: questions.length },
        model_used: GEMINI_MODEL,
      });
    } catch (err: any) {
      const readable = formatReadableGeminiError(err);
      const statusCode = readable.includes('(503)') ? 503 : readable.includes('(429)') ? 429 : 500;
      res.status(statusCode).json({ error: readable || 'PYQ OCR & extraction failed' });
    }
  });

  app.post('/api/pyq/save', requireAdmin, (req, res) => {
    try {
      const {
        questions,
        exam_category,
        pyq_year,
        exam_date,
        shift,
        tier,
        source_type,
        source_document_url,
        create_exam,
        folder_id,
        folder_name,
        file_id,
        file_name,
        original_filename,
        total_marks,
        publish_status,
        start_datetime,
        end_datetime,
      } = req.body || {};
      const qList: any[] = Array.isArray(questions) ? questions : [];
      if (qList.length === 0) {
        res.status(400).json({ error: 'No questions provided to save.' });
        return;
      }
      const now = new Date().toISOString();
      const savedIds: string[] = [];

      db.run('BEGIN TRANSACTION');
      try {
        for (const q of qList) {
          const sub = findOrCreateSubject(q.subject_name, undefined, q.subject_id);
          const topId = findOrCreateTopic(sub.id, q.topic_name);
          const qId = makeId('q');
          const exCat = q.pyq_exam || exam_category || 'General PYQ';
          const exYr = q.pyq_year || pyq_year || null;
          const imgUrl = persistOrSanitizeBulkImageUrl(q.image_url, true);
          const optAImg = persistOrSanitizeBulkImageUrl(q.option_a_image_url, true);
          const optBImg = persistOrSanitizeBulkImageUrl(q.option_b_image_url, true);
          const optCImg = persistOrSanitizeBulkImageUrl(q.option_c_image_url, true);
          const optDImg = persistOrSanitizeBulkImageUrl(q.option_d_image_url, true);

          db.run(
            `INSERT INTO questions (
              id, question_id_code, subject_id, topic_id, question_en, question_hi,
              option_a_en, option_a_hi, option_b_en, option_b_hi,
              option_c_en, option_c_hi, option_d_en, option_d_hi,
              image_url, option_a_image_url, option_b_image_url, option_c_image_url, option_d_image_url,
              has_diagram, correct_answer, difficulty, marks, negative_marks,
              explanation, explanation_en, explanation_hi,
              source_type, verification_status, source_exam, source_year, source_document_url,
              language_mode, exam_category, pyq_year, shift, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ai_verified', ?, ?, ?, 'bilingual', ?, ?, ?, ?)`,
            [
              qId, getNextQuestionCode(), sub.id, topId,
              q.question_en || q.question_hi || '', q.question_hi || '',
              q.option_a_en || q.option_a_hi || (optAImg ? '' : 'Option A'), q.option_a_hi || '',
              q.option_b_en || q.option_b_hi || (optBImg ? '' : 'Option B'), q.option_b_hi || '',
              q.option_c_en || q.option_c_hi || (optCImg ? '' : 'Option C'), q.option_c_hi || '',
              q.option_d_en || q.option_d_hi || (optDImg ? '' : 'Option D'), q.option_d_hi || '',
              imgUrl, optAImg, optBImg, optCImg, optDImg,
              (imgUrl || optAImg || optBImg || optCImg || optDImg || q.has_diagram) ? 1 : 0,
              normalizeAnswerLetter(q.correct_answer) || 'A', q.difficulty || 'medium',
              Number(q.marks) || 2, Number(q.negative_marks ?? 0.5),
              q.explanation || q.explanation_en || '', q.explanation_en || q.explanation || '', q.explanation_hi || '',
              source_type || 'official_pyq', exCat, exYr, source_document_url || null,
              exCat, exYr, shift || q.pyq_shift || null, now,
            ]
          );
          savedIds.push(qId);
        }

        const explicitPyqTotalMarks = Number(create_exam?.total_marks ?? total_marks) > 0
          ? Number(create_exam?.total_marks ?? total_marks)
          : null;
        let createdExamId: string | null = null;
        if (create_exam) {
          createdExamId = makeId('exam');
          db.run(
            `INSERT INTO exams (
              id, name, exam_category, description, duration_minutes, total_questions, total_marks,
              negative_marks, start_datetime, end_datetime, status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              createdExamId,
              create_exam.name || 'PYQ Mock Assessment',
              create_exam.exam_category || exam_category || 'PYQ',
              create_exam.description || 'Official PYQ Mock Paper',
              Number(create_exam.duration_minutes) || 60,
              savedIds.length,
              explicitPyqTotalMarks ?? savedIds.length * 2,
              Number(create_exam.negative_marks ?? 0.5),
              create_exam.start_datetime || start_datetime || now,
              create_exam.end_datetime || end_datetime || new Date(Date.now() + 365 * 86400000).toISOString(),
              create_exam.status || publish_status || 'draft',
              now,
            ]
          );
          savedIds.forEach((qid, idx) => {
            db.run('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
              makeId('eq'),
              createdExamId,
              qid,
              idx,
            ]);
          });
        }
        db.run('COMMIT');
        persistDbImmediate();

        const savedQuestions = fetchQuestionsByIds(savedIds);
        const vaultInfo = autoOrganizeIntoVault({
          questionIds: savedIds,
          folderId: folder_id || null,
          folderName: folder_name || null,
          fileId: file_id || null,
          fileName: file_name || null,
          originalFilename: original_filename || null,
          sourceType: source_type || 'official_pyq',
          sourceExam: exam_category || qList[0]?.pyq_exam || null,
          sourceYear: pyq_year || qList[0]?.pyq_year || null,
          examDate: exam_date || null,
          shift: shift || null,
          tier: tier || null,
          linkedExamId: createdExamId || null,
          totalMarks: explicitPyqTotalMarks,
          publishStatus: create_exam?.status || publish_status || null,
          startDatetime: create_exam?.start_datetime || start_datetime || null,
          endDatetime: create_exam?.end_datetime || end_datetime || null,
        });
        if (vaultInfo) persistDbImmediate();
        const rawSavedExam = createdExamId
          ? dbGet<any>('SELECT * FROM exams WHERE id = ?', [createdExamId])
          : vaultInfo?.file?.published_exam_id
          ? dbGet<any>('SELECT * FROM exams WHERE id = ?', [vaultInfo.file.published_exam_id])
          : null;
        const savedExam = rawSavedExam
          ? {
              ...rawSavedExam,
              question_ids: dbAll<{ question_id: string }>(
                'SELECT question_id FROM exam_questions WHERE exam_id = ? ORDER BY order_index ASC, rowid ASC',
                [rawSavedExam.id]
              ).map((r) => r.question_id),
            }
          : null;

        res.json({
          saved_count: savedIds.length,
          exam_id: createdExamId || vaultInfo?.file?.published_exam_id || null,
          exam: savedExam,
          vault_folder: vaultInfo?.folder || null,
          vault_file: vaultInfo?.file || null,
          vault_question_ids: vaultInfo?.question_ids || undefined,
          questions: savedQuestions,
          question_ids: savedIds,
          message: `Saved ${savedIds.length} bilingual questions into "${exam_category || 'PYQ'}" repository.`,
        });
      } catch (txErr) {
        try {
          db.run('ROLLBACK');
        } catch {
          // ignore
        }
        throw txErr;
      }
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to save PYQ questions' });
    }
  });

  app.post('/api/pyq/generate-exam', requireAdmin, async (req, res) => {
    try {
      const { prompt, exam_category, year, language_mode, question_count, duration_minutes, marks_per_question, negative_marks, auto_publish } = req.body || {};
      const targetCount = Math.min(100, Math.max(5, Number(question_count) || 25));
      const marks = Number(marks_per_question) || 2;
      const neg = Number(negative_marks) || 0.5;
      const dur = Number(duration_minutes) || 60;

      // 1. Pull matching questions from DB
      const clauses: string[] = [];
      const params: any[] = [];
      if (exam_category) {
        clauses.push('LOWER(COALESCE(exam_category, source_exam, \'\')) LIKE ?');
        params.push(`%${String(exam_category).toLowerCase()}%`);
      }
      if (year && year !== 'all') {
        clauses.push('COALESCE(pyq_year, source_year) = ?');
        params.push(String(year));
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const existing = dbAll<any>(`SELECT * FROM questions ${where} ORDER BY RANDOM() LIMIT ?`, [...params, targetCount]);

      const remaining = targetCount - existing.length;
      const synthesized: any[] = [];
      const now = new Date().toISOString();

      if (remaining > 0) {
        const aiQs = await generateQuestionsWithGemini({
          promptText: prompt || `Generate ${remaining} authentic bilingual competitive exam PYQs for ${exam_category || 'SSC CGL'} ${year || '2023'}.`,
          examHint: exam_category || 'SSC CGL',
          yearHint: year && year !== 'all' ? String(year) : '2023',
          languageMode: language_mode || 'bilingual',
          countHint: Math.min(remaining, 35),
        });

        for (const q of aiQs.slice(0, remaining)) {
          const sub = findOrCreateSubject(q.subject_name);
          const topId = findOrCreateTopic(sub.id, q.topic_name);
          const qId = makeId('q');
          dbRun(
            `INSERT INTO questions (
              id, question_id_code, subject_id, topic_id, question_en, question_hi,
              option_a_en, option_a_hi, option_b_en, option_b_hi,
              option_c_en, option_c_hi, option_d_en, option_d_hi,
              correct_answer, difficulty, marks, negative_marks, explanation, explanation_en, explanation_hi,
              source_type, verification_status, source_exam, source_year, language_mode, exam_category, pyq_year, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ai_generated', 'ai_verified', ?, ?, 'bilingual', ?, ?, ?)`,
            [
              qId, getNextQuestionCode(), sub.id, topId,
              q.question_en, q.question_hi || '',
              q.option_a_en, q.option_a_hi || '', q.option_b_en, q.option_b_hi || '',
              q.option_c_en, q.option_c_hi || '', q.option_d_en, q.option_d_hi || '',
              q.correct_answer, q.difficulty, marks, neg,
              q.explanation_en || '', q.explanation_en || '', q.explanation_hi || '',
              exam_category || 'SSC CGL', year !== 'all' ? year : '2023',
              exam_category || 'SSC CGL', year !== 'all' ? year : '2023', now,
            ]
          );
          synthesized.push(dbGet('SELECT * FROM questions WHERE id = ?', [qId]));
        }
      }

      const combined = [...existing, ...synthesized];
      const examId = makeId('exam');
      const examName = `${exam_category || 'PYQ'} ${year && year !== 'all' ? year : ''} AI Mock Test (${combined.length} Qs)`.trim();
      dbRun(
        `INSERT INTO exams (
          id, name, exam_category, description, duration_minutes, total_questions, total_marks,
          positive_marks, negative_marks, language_mode, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          examId, examName, exam_category || 'PYQ',
          prompt || `Generated CBT exam combining ${existing.length} vault questions and ${synthesized.length} AI questions.`,
          dur, combined.length, combined.length * marks, marks, neg, language_mode || 'bilingual',
          auto_publish === false ? 'draft' : 'live', now,
        ]
      );

      combined.forEach((q, idx) => {
        dbRun('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
          makeId('eq'),
          examId,
          q.id,
          idx,
        ]);
      });

      persistDbImmediate();
      res.json({
        exam: dbGet('SELECT * FROM exams WHERE id = ?', [examId]),
        total_questions: combined.length,
        source_summary: `${existing.length} from existing Question Bank + ${synthesized.length} newly synthesized with Gemini 4 Hydrogen.`,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to generate PYQ exam' });
    }
  });

  // -------------------- QUESTION VAULT & PYQ HIERARCHY (FOLDERS & FILES) --------------------
  app.get('/api/vault/folders', requireAdmin, (_req, res) => {
    const folders = dbAll<any>(
      `SELECT f.*,
        (SELECT COUNT(*) FROM question_folders ch WHERE ch.parent_id = f.id) as sub_folder_count,
        (
          (SELECT COUNT(*) FROM question_files qf WHERE qf.folder_id = f.id) +
          (SELECT COUNT(*) FROM question_files qf JOIN question_folders ch ON qf.folder_id = ch.id WHERE ch.parent_id = f.id)
        ) as file_count,
        (
          (SELECT COUNT(*) FROM question_files qf WHERE qf.folder_id = f.id AND qf.is_published_to_students = 1) +
          (SELECT COUNT(*) FROM question_files qf JOIN question_folders ch ON qf.folder_id = ch.id WHERE ch.parent_id = f.id AND qf.is_published_to_students = 1)
        ) as published_count,
        (
          (SELECT COUNT(*) FROM question_file_items qfi JOIN question_files qf2 ON qfi.file_id = qf2.id WHERE qf2.folder_id = f.id) +
          (SELECT COUNT(*) FROM question_file_items qfi JOIN question_files qf2 ON qfi.file_id = qf2.id JOIN question_folders ch ON qf2.folder_id = ch.id WHERE ch.parent_id = f.id)
        ) as question_count
       FROM question_folders f
       ORDER BY COALESCE(f.parent_id, ''), f.sort_order ASC, LOWER(f.name) ASC`
    );
    res.json(folders);
  });

  app.get('/api/pyq-hub/tree', requireAdmin, (_req, res) => {
    promoteDueScheduledExams();
    const folders = dbAll<any>(
      `SELECT f.*,
        (SELECT COUNT(*) FROM question_folders ch WHERE ch.parent_id = f.id) as sub_folder_count,
        (SELECT COUNT(*) FROM question_files qf WHERE qf.folder_id = f.id) as direct_file_count,
        (SELECT COUNT(*) FROM question_files qf WHERE qf.folder_id = f.id AND qf.is_published_to_students = 1) as direct_published_count,
        (SELECT COUNT(*) FROM question_file_items qfi JOIN question_files qf2 ON qfi.file_id = qf2.id WHERE qf2.folder_id = f.id) as direct_question_count
       FROM question_folders f
       ORDER BY f.sort_order ASC, LOWER(f.name) ASC`
    );

    const allFiles = dbAll<any>(
      `SELECT qf.*, f.name as folder_name, f.parent_id as parent_folder_id,
        pf.name as parent_folder_name, e.status as published_exam_status,
        (SELECT COUNT(*) FROM question_file_items qfi WHERE qfi.file_id = qf.id) as question_count
       FROM question_files qf
       LEFT JOIN question_folders f ON qf.folder_id = f.id
       LEFT JOIN question_folders pf ON f.parent_id = pf.id
       LEFT JOIN exams e ON qf.published_exam_id = e.id
       ORDER BY COALESCE(qf.pyq_year, '') DESC, COALESCE(qf.exam_date, '') DESC, qf.created_at DESC`
    );

    const filesByFolder = new Map<string, any[]>();
    for (const f of allFiles) {
      const fid = String(f.folder_id || '');
      if (!filesByFolder.has(fid)) filesByFolder.set(fid, []);
      filesByFolder.get(fid)!.push(f);
    }

    const categories = folders
      .filter((f) => !f.parent_id)
      .map((cat) => {
        const directFiles = filesByFolder.get(cat.id) || [];
        const subExams = folders
          .filter((ch) => ch.parent_id === cat.id)
          .map((sub) => {
            const subFiles = filesByFolder.get(sub.id) || [];
            const yearsMap = new Map<string, { year: string; file_count: number; live_count: number; question_count: number }>();
            for (const sf of subFiles) {
              const yr = String(sf.pyq_year || '').trim() || 'Other';
              if (!yearsMap.has(yr)) {
                yearsMap.set(yr, { year: yr, file_count: 0, live_count: 0, question_count: 0 });
              }
              const entry = yearsMap.get(yr)!;
              entry.file_count += 1;
              if (sf.is_published_to_students) entry.live_count += 1;
              entry.question_count += Number(sf.question_count || 0);
            }
            const years = Array.from(yearsMap.values()).sort((a, b) => {
              if (a.year === 'Other') return 1;
              if (b.year === 'Other') return -1;
              return b.year.localeCompare(a.year);
            });
            return {
              ...sub,
              file_count: subFiles.length,
              published_count: subFiles.filter((sf) => Boolean(sf.is_published_to_students)).length,
              question_count: subFiles.reduce((sum, sf) => sum + Number(sf.question_count || 0), 0),
              years,
            };
          });

        const totalSubFiles = subExams.reduce((sum, s) => sum + Number(s.file_count || 0), 0);
        const totalSubLive = subExams.reduce((sum, s) => sum + Number(s.published_count || 0), 0);
        const totalSubQs = subExams.reduce((sum, s) => sum + Number(s.question_count || 0), 0);

        return {
          ...cat,
          sub_folder_count: subExams.length,
          direct_file_count: directFiles.length,
          file_count: directFiles.length + totalSubFiles,
          published_count: directFiles.filter((df) => Boolean(df.is_published_to_students)).length + totalSubLive,
          question_count: directFiles.reduce((sum, df) => sum + Number(df.question_count || 0), 0) + totalSubQs,
          subExams,
        };
      });

    res.json({
      categories,
      total_categories: categories.length,
      total_sub_exams: folders.filter((f) => Boolean(f.parent_id)).length,
      total_files: allFiles.length,
      total_live_files: allFiles.filter((f) => Boolean(f.is_published_to_students)).length,
      total_scheduled_files: allFiles.filter((f) => normalizeVaultPublishStatus(f.publish_status, f.is_published_to_students) === 'scheduled').length,
      total_questions: allFiles.reduce((sum, f) => sum + Number(f.question_count || 0), 0),
    });
  });

  app.post('/api/vault/folders', requireAdmin, (req, res) => {
    const {
      name,
      description,
      color,
      parent_id,
      folder_type,
      default_duration,
      default_pos_marks,
      default_neg_marks,
      default_total_q,
    } = req.body || {};
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      res.status(400).json({ error: 'Folder name is required' });
      return;
    }
    const parentId = parent_id ? String(parent_id).trim() : null;
    if (parentId) {
      const parentExists = dbGet<any>('SELECT id FROM question_folders WHERE id = ?', [parentId]);
      if (!parentExists) {
        res.status(404).json({ error: 'Parent exam category folder not found' });
        return;
      }
    }
    const existing = parentId
      ? dbGet<any>('SELECT * FROM question_folders WHERE LOWER(name) = LOWER(?) AND parent_id = ?', [cleanName, parentId])
      : dbGet<any>('SELECT * FROM question_folders WHERE LOWER(name) = LOWER(?) AND parent_id IS NULL', [cleanName]);
    if (existing) {
      res.status(409).json({ error: `Folder "${existing.name}" already exists` });
      return;
    }
    const now = new Date().toISOString();
    const baseSlug = slugifyVaultName(cleanName);
    const conflict = dbGet<any>('SELECT id FROM question_folders WHERE slug = ?', [baseSlug]);
    const finalSlug = conflict ? `${baseSlug}-${Date.now().toString().slice(-4)}` : baseSlug;
    const id = `fld_${baseSlug.replace(/-/g, '_')}_${Date.now().toString().slice(-4)}`;
    const resolvedType = folder_type === 'exam' || Boolean(parentId) ? 'exam' : 'category';

    dbRun(
      `INSERT INTO question_folders (
        id, name, slug, parent_id, folder_type, description, color, sort_order,
        default_duration, default_pos_marks, default_neg_marks, default_total_q, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 20, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        cleanName.slice(0, 120),
        finalSlug,
        parentId,
        resolvedType,
        description ? String(description) : '',
        color || (resolvedType === 'exam' ? 'blue' : 'indigo'),
        Number(default_duration) || 60,
        Number(default_pos_marks) || 2,
        Number(default_neg_marks ?? 0.5),
        Number(default_total_q) || 100,
        now,
        now,
      ]
    );
    persistDbImmediate();
    res.status(201).json(dbGet('SELECT *, 0 as sub_folder_count, 0 as file_count, 0 as published_count, 0 as question_count FROM question_folders WHERE id = ?', [id]));
  });

  app.put('/api/vault/folders/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const existing = dbGet<any>('SELECT * FROM question_folders WHERE id = ?', [id]);
    if (!existing) {
      res.status(404).json({ error: 'Folder not found' });
      return;
    }
    const cleanName = String(req.body?.name ?? existing.name).trim();
    if (!cleanName) {
      res.status(400).json({ error: 'Folder name cannot be empty' });
      return;
    }
    const nextParentId = req.body?.parent_id !== undefined ? (req.body.parent_id ? String(req.body.parent_id) : null) : existing.parent_id;
    const now = new Date().toISOString();
    dbRun(
      `UPDATE question_folders SET
        name = ?, parent_id = ?, folder_type = ?, description = ?, color = ?,
        default_duration = ?, default_pos_marks = ?, default_neg_marks = ?, default_total_q = ?, updated_at = ?
       WHERE id = ?`,
      [
        cleanName.slice(0, 120),
        nextParentId,
        req.body?.folder_type ?? (nextParentId ? 'exam' : existing.folder_type || 'category'),
        req.body?.description ?? existing.description ?? '',
        req.body?.color ?? existing.color ?? 'indigo',
        Number(req.body?.default_duration ?? existing.default_duration ?? 60),
        Number(req.body?.default_pos_marks ?? existing.default_pos_marks ?? 2),
        Number(req.body?.default_neg_marks ?? existing.default_neg_marks ?? 0.5),
        Number(req.body?.default_total_q ?? existing.default_total_q ?? 100),
        now,
        id,
      ]
    );
    const linkedFiles = dbAll<{ id: string; published_exam_id: string | null }>('SELECT id, published_exam_id FROM question_files WHERE folder_id = ?', [id]);
    for (const lf of linkedFiles) {
      if (lf.published_exam_id) syncPublishedExamForVaultFile(lf.id);
    }
    persistDbImmediate();
    res.json(dbGet('SELECT * FROM question_folders WHERE id = ?', [id]));
  });

  app.delete('/api/vault/folders/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    if (id === 'fld_general') {
      res.status(400).json({ error: 'The default General Uploads folder cannot be deleted.' });
      return;
    }
    const existing = dbGet<any>('SELECT * FROM question_folders WHERE id = ?', [id]);
    if (!existing) {
      res.status(404).json({ error: 'Folder not found' });
      return;
    }
    const now = new Date().toISOString();
    const fallback = findOrCreateQuestionFolder({ folderId: existing.parent_id || 'fld_general', folderName: 'General Uploads' });
    const childFolderIds = dbAll<{ id: string }>('SELECT id FROM question_folders WHERE parent_id = ?', [id]).map((r) => r.id);
    const childFileIds = dbAll<{ id: string }>('SELECT id FROM question_files WHERE folder_id = ?', [id]).map((r) => r.id);

    dbRun('UPDATE question_folders SET parent_id = ?, updated_at = ? WHERE parent_id = ?', [fallback.id, now, id]);
    dbRun('UPDATE question_files SET folder_id = ?, updated_at = ? WHERE folder_id = ?', [fallback.id, now, id]);
    dbRun('DELETE FROM question_folders WHERE id = ?', [id]);

    const syncedExams: any[] = [];
    for (const fid of childFileIds) {
      const ex = syncPublishedExamForVaultFile(fid);
      if (ex) syncedExams.push(ex);
    }
    persistDbImmediate();

    const movedFolders = childFolderIds
      .map((cid) => dbGet<any>('SELECT * FROM question_folders WHERE id = ?', [cid]))
      .filter(Boolean);
    const movedFiles = childFileIds.map((fid) => getEnrichedVaultFile(fid)).filter(Boolean);

    res.json({
      success: true,
      moved_to_folder: fallback,
      moved_folders: movedFolders,
      moved_files: movedFiles,
      synced_exams: syncedExams,
    });
  });

  app.get('/api/vault/files', requireAdmin, (req, res) => {
    promoteDueScheduledExams();
    const { folder_id, include_children, published, year, search } = req.query;
    const clauses: string[] = [];
    const params: any[] = [];

    if (folder_id && folder_id !== 'all') {
      if (include_children === 'true') {
        clauses.push('(qf.folder_id = ? OR f.parent_id = ?)');
        params.push(String(folder_id), String(folder_id));
      } else {
        clauses.push('qf.folder_id = ?');
        params.push(String(folder_id));
      }
    }
    if (published === 'published') {
      clauses.push('qf.is_published_to_students = 1');
    } else if (published === 'scheduled') {
      clauses.push("(COALESCE(qf.publish_status, 'draft') = 'scheduled' OR e.status = 'scheduled')");
    } else if (published === 'hidden') {
      clauses.push("(qf.is_published_to_students = 0 AND COALESCE(qf.publish_status, 'draft') = 'draft')");
    }
    if (year && year !== 'all') {
      clauses.push('qf.pyq_year = ?');
      params.push(String(year));
    }
    if (search) {
      const term = `%${String(search).toLowerCase()}%`;
      clauses.push(
        '(LOWER(qf.name) LIKE ? OR LOWER(COALESCE(qf.exam_name, \'\')) LIKE ? OR LOWER(COALESCE(qf.original_filename, \'\')) LIKE ? OR LOWER(COALESCE(f.name, \'\')) LIKE ? OR LOWER(COALESCE(pf.name, \'\')) LIKE ? OR LOWER(COALESCE(qf.exam_date, \'\')) LIKE ? OR LOWER(COALESCE(qf.shift, \'\')) LIKE ?)'
      );
      params.push(term, term, term, term, term, term, term);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = dbAll<any>(
      `SELECT qf.*, f.name as folder_name, f.parent_id as parent_folder_id, pf.name as parent_folder_name,
        e.status as published_exam_status,
        (SELECT COUNT(*) FROM question_file_items qfi WHERE qfi.file_id = qf.id) as question_count
       FROM question_files qf
       LEFT JOIN question_folders f ON qf.folder_id = f.id
       LEFT JOIN question_folders pf ON f.parent_id = pf.id
       LEFT JOIN exams e ON qf.published_exam_id = e.id
       ${where}
       ORDER BY COALESCE(qf.pyq_year, '') DESC, COALESCE(qf.exam_date, '') DESC, qf.created_at DESC`,
      params
    );

    const enriched = rows.map((row) => {
      const subs = dbAll<{ name: string; count: number }>(
        `SELECT COALESCE(s.name, 'General') as name, COUNT(*) as count
         FROM question_file_items qfi
         JOIN questions q ON qfi.question_id = q.id
         LEFT JOIN subjects s ON q.subject_id = s.id
         WHERE qfi.file_id = ?
         GROUP BY s.id
         ORDER BY count DESC`,
        [row.id]
      );
      return { ...row, subject_summary: subs };
    });

    res.json(enriched);
  });

  app.post('/api/vault/files', requireAdmin, (req, res) => {
    const {
      folder_id,
      folder_name,
      name,
      exam_name,
      pyq_year,
      exam_date,
      shift,
      tier,
      description,
      duration_minutes,
      positive_marks,
      negative_marks,
      total_marks,
      publish_status,
      start_datetime,
      end_datetime,
      language_mode,
      question_ids,
    } = req.body || {};

    const cleanName = String(name || '').trim();
    if (!cleanName) {
      res.status(400).json({ error: 'File name is required' });
      return;
    }

    const qIds: string[] = Array.isArray(question_ids) ? question_ids : [];
    const requestedStatus = normalizeVaultPublishStatus(publish_status, false);
    if (requestedStatus === 'scheduled' && !start_datetime) {
      res.status(400).json({ error: 'Schedule upload date & time is required when scheduling a paper.' });
      return;
    }

    const effectiveStatus: 'draft' | 'scheduled' | 'live' = qIds.length > 0 ? requestedStatus : 'draft';
    const explicitTotalMarks =
      total_marks !== undefined && total_marks !== null && Number(total_marks) > 0
        ? Number(total_marks)
        : null;

    const folder = findOrCreateQuestionFolder({
      folderId: folder_id || null,
      folderName: folder_name || null,
      hintText: `${exam_name || ''} ${cleanName}`,
    });

    const now = new Date().toISOString();
    const id = makeId('qfile');
    dbRun(
      `INSERT INTO question_files (
        id, folder_id, name, original_filename, source_type, exam_name, pyq_year, exam_date, shift, tier,
        description, is_published_to_students, duration_minutes, positive_marks, negative_marks,
        total_marks, publish_status, start_datetime, end_datetime,
        language_mode, created_at, updated_at
      ) VALUES (?, ?, ?, NULL, 'official_pyq', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        folder.id,
        cleanName.slice(0, 200),
        exam_name || folder.name,
        pyq_year || null,
        exam_date || null,
        shift || null,
        tier || null,
        description || '',
        effectiveStatus === 'live' ? 1 : 0,
        Number(duration_minutes ?? folder.default_duration ?? 60),
        Number(positive_marks ?? folder.default_pos_marks ?? 2),
        Number(negative_marks ?? folder.default_neg_marks ?? 0.5),
        explicitTotalMarks,
        effectiveStatus,
        start_datetime || null,
        end_datetime || null,
        language_mode || 'bilingual',
        now,
        now,
      ]
    );

    qIds.forEach((qid, idx) => {
      dbRun(
        'INSERT OR IGNORE INTO question_file_items (id, file_id, question_id, order_index, created_at) VALUES (?, ?, ?, ?, ?)',
        [makeId('qfi'), id, qid, idx, now]
      );
    });

    const syncedExam = effectiveStatus !== 'draft' ? syncPublishedExamForVaultFile(id) : null;
    persistDbImmediate();
    const created = getEnrichedVaultFile(id);
    res.status(201).json({ file: created, folder, exam: syncedExam });
  });

  app.get('/api/vault/files/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const file = dbGet<any>(
      `SELECT qf.*, f.name as folder_name, f.parent_id as parent_folder_id, pf.name as parent_folder_name,
        e.status as published_exam_status
       FROM question_files qf
       LEFT JOIN question_folders f ON qf.folder_id = f.id
       LEFT JOIN question_folders pf ON f.parent_id = pf.id
       LEFT JOIN exams e ON qf.published_exam_id = e.id
       WHERE qf.id = ?`,
      [id]
    );
    if (!file) {
      res.status(404).json({ error: 'Question file not found' });
      return;
    }

    const questions = dbAll<any>(
      `SELECT q.*, s.name as subject_name, t.name as topic_name, qfi.order_index
       FROM question_file_items qfi
       JOIN questions q ON qfi.question_id = q.id
       LEFT JOIN subjects s ON q.subject_id = s.id
       LEFT JOIN topics t ON q.topic_id = t.id
       WHERE qfi.file_id = ?
       ORDER BY qfi.order_index ASC, q.created_at ASC`,
      [id]
    );

    res.json({
      file: { ...file, question_count: questions.length, question_ids: questions.map((q) => q.id) },
      questions,
    });
  });

  app.put('/api/vault/files/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const existing = dbGet<any>('SELECT * FROM question_files WHERE id = ?', [id]);
    if (!existing) {
      res.status(404).json({ error: 'Question file not found' });
      return;
    }

    const b = req.body || {};
    const folderId = b.folder_id ? String(b.folder_id) : existing.folder_id;
    const now = new Date().toISOString();

    const qCount = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM question_file_items WHERE file_id = ?', [id])?.c || 0;
    const nextPublishStatus =
      b.publish_status !== undefined
        ? normalizeVaultPublishStatus(b.publish_status, existing.is_published_to_students)
        : normalizeVaultPublishStatus(existing.publish_status, existing.is_published_to_students);

    if ((nextPublishStatus === 'live' || nextPublishStatus === 'scheduled') && qCount === 0) {
      res.status(400).json({ error: 'Add at least 1 question before scheduling or publishing this paper live.' });
      return;
    }

    const nextStartDatetime = b.start_datetime !== undefined ? b.start_datetime || null : existing.start_datetime || null;
    const nextEndDatetime = b.end_datetime !== undefined ? b.end_datetime || null : existing.end_datetime || null;
    if (nextPublishStatus === 'scheduled' && !nextStartDatetime) {
      res.status(400).json({ error: 'Please select a publish date & time for scheduled release.' });
      return;
    }

    const nextTotalMarks =
      b.total_marks !== undefined
        ? (b.total_marks !== null && b.total_marks !== '' && Number(b.total_marks) > 0 ? Number(b.total_marks) : null)
        : existing.total_marks ?? null;

    dbRun(
      `UPDATE question_files SET
        folder_id = ?, name = ?, exam_name = ?, pyq_year = ?, exam_date = ?, shift = ?, tier = ?, description = ?,
        duration_minutes = ?, positive_marks = ?, negative_marks = ?, total_marks = ?,
        publish_status = ?, is_published_to_students = ?, start_datetime = ?, end_datetime = ?,
        language_mode = ?, updated_at = ?
       WHERE id = ?`,
      [
        folderId,
        String(b.name ?? existing.name).trim().slice(0, 200) || existing.name,
        b.exam_name !== undefined ? b.exam_name : existing.exam_name,
        b.pyq_year !== undefined ? b.pyq_year : existing.pyq_year,
        b.exam_date !== undefined ? b.exam_date : existing.exam_date,
        b.shift !== undefined ? b.shift : existing.shift,
        b.tier !== undefined ? b.tier : existing.tier,
        b.description !== undefined ? b.description : existing.description,
        Number(b.duration_minutes ?? existing.duration_minutes ?? 60),
        Number(b.positive_marks ?? existing.positive_marks ?? 2),
        Number(b.negative_marks ?? existing.negative_marks ?? 0.5),
        nextTotalMarks,
        nextPublishStatus,
        nextPublishStatus === 'live' ? 1 : 0,
        nextStartDatetime,
        nextEndDatetime,
        b.language_mode ?? existing.language_mode ?? 'bilingual',
        now,
        id,
      ]
    );

    const syncedExam = syncPublishedExamForVaultFile(id);
    persistDbImmediate();

    const updated = getEnrichedVaultFile(id);
    res.json({ file: updated, exam: syncedExam });
  });

  app.post('/api/vault/files/:id/toggle-publish', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const file = dbGet<any>('SELECT * FROM question_files WHERE id = ?', [id]);
    if (!file) {
      res.status(404).json({ error: 'Question file not found' });
      return;
    }

    const currentStatus = normalizeVaultPublishStatus(file.publish_status, file.is_published_to_students);
    const targetStatus: 'draft' | 'scheduled' | 'live' = req.body?.publish_status
      ? normalizeVaultPublishStatus(req.body.publish_status, false)
      : req.body?.publish !== undefined
      ? (Boolean(req.body.publish) ? 'live' : 'draft')
      : currentStatus === 'live'
      ? 'draft'
      : 'live';

    const publish = targetStatus === 'live';
    const now = new Date().toISOString();
    const items = dbAll<{ question_id: string; marks: number }>(
      `SELECT qfi.question_id, q.marks
       FROM question_file_items qfi
       JOIN questions q ON qfi.question_id = q.id
       WHERE qfi.file_id = ?
       ORDER BY qfi.order_index ASC, qfi.created_at ASC`,
      [id]
    );

    if ((targetStatus === 'live' || targetStatus === 'scheduled') && items.length === 0) {
      res.status(400).json({ error: 'Cannot publish or schedule an empty paper. Add at least 1 question first.' });
      return;
    }

    const nextStartDatetime =
      req.body?.start_datetime !== undefined ? req.body.start_datetime || null : file.start_datetime || null;
    const nextEndDatetime =
      req.body?.end_datetime !== undefined ? req.body.end_datetime || null : file.end_datetime || null;

    if (targetStatus === 'scheduled' && !nextStartDatetime) {
      res.status(400).json({ error: 'Please choose a publish date and time to schedule this paper.' });
      return;
    }

    const durationMinutes = Number(req.body?.duration_minutes ?? file.duration_minutes ?? 60);
    const positiveMarks = Number(req.body?.positive_marks ?? file.positive_marks ?? 2);
    const negativeMarks = Number(req.body?.negative_marks ?? file.negative_marks ?? 0.5);
    const nextTotalMarks =
      req.body?.total_marks !== undefined
        ? (req.body.total_marks !== null && req.body.total_marks !== '' && Number(req.body.total_marks) > 0
            ? Number(req.body.total_marks)
            : null)
        : file.total_marks ?? null;
    const examTitle = String(req.body?.exam_name ?? file.name).trim() || file.name;

    dbRun(
      `UPDATE question_files SET
        is_published_to_students = ?, publish_status = ?, start_datetime = ?, end_datetime = ?,
        name = ?, duration_minutes = ?, positive_marks = ?, negative_marks = ?, total_marks = ?, updated_at = ?
       WHERE id = ?`,
      [
        publish ? 1 : 0,
        targetStatus,
        nextStartDatetime,
        nextEndDatetime,
        examTitle,
        durationMinutes,
        positiveMarks,
        negativeMarks,
        nextTotalMarks,
        now,
        id,
      ]
    );

    const syncedExam = syncPublishedExamForVaultFile(id);
    persistDbImmediate();

    const updatedFile = getEnrichedVaultFile(id);
    const questionIds = getVaultFileQuestionIds(id);
    const fileQuestions =
      questionIds.length > 0
        ? dbAll<any>(
            `SELECT q.* FROM question_file_items qfi
             JOIN questions q ON qfi.question_id = q.id
             WHERE qfi.file_id = ?
             ORDER BY qfi.order_index ASC, qfi.created_at ASC`,
            [id]
          )
        : [];

    const message =
      targetStatus === 'live'
        ? `"${examTitle}" is now LIVE in Student Portal.`
        : targetStatus === 'scheduled'
        ? `"${examTitle}" is scheduled for ${new Date(nextStartDatetime).toLocaleString('en-IN')}.`
        : `"${examTitle}" is saved as Draft (hidden from students).`;

    res.json({
      published: publish,
      publish_status: targetStatus,
      file: updatedFile,
      exam: syncedExam,
      question_ids: questionIds,
      questions: fileQuestions,
      message,
    });
  });

  app.post('/api/vault/files/:id/questions', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const file = dbGet<any>('SELECT * FROM question_files WHERE id = ?', [id]);
    if (!file) {
      res.status(404).json({ error: 'Question file not found' });
      return;
    }
    const qIds: string[] = Array.isArray(req.body?.question_ids) ? req.body.question_ids : [];
    const maxOrd = dbGet<{ m: number }>('SELECT COALESCE(MAX(order_index), -1) as m FROM question_file_items WHERE file_id = ?', [id])?.m ?? -1;
    let nextOrd = maxOrd + 1;
    const now = new Date().toISOString();
    let added = 0;

    for (const qid of qIds) {
      const exists = dbGet<{ id: string }>('SELECT id FROM question_file_items WHERE file_id = ? AND question_id = ?', [id, qid]);
      if (!exists) {
        dbRun('INSERT INTO question_file_items (id, file_id, question_id, order_index, created_at) VALUES (?, ?, ?, ?, ?)', [
          makeId('qfi'),
          id,
          qid,
          nextOrd++,
          now,
        ]);
        added++;
      }
    }

    dbRun('UPDATE question_files SET updated_at = ? WHERE id = ?', [now, id]);
    const syncedExam = syncPublishedExamForVaultFile(id);
    persistDbImmediate();
    res.json({
      added_count: added,
      file: getEnrichedVaultFile(id),
      exam: syncedExam,
      question_ids: getVaultFileQuestionIds(id),
    });
  });

  app.delete('/api/vault/files/:id/questions/:questionId', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const qId = String(req.params.questionId);
    dbRun('DELETE FROM question_file_items WHERE file_id = ? AND question_id = ?', [id, qId]);
    dbRun('UPDATE question_files SET updated_at = ? WHERE id = ?', [new Date().toISOString(), id]);
    const syncedExam = syncPublishedExamForVaultFile(id);
    persistDbImmediate();
    res.json({
      success: true,
      file: getEnrichedVaultFile(id),
      exam: syncedExam,
      question_ids: getVaultFileQuestionIds(id),
    });
  });

  app.post('/api/vault/files/:id/reorder', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const orderedIds: string[] = Array.isArray(req.body?.question_ids) ? req.body.question_ids : [];
    orderedIds.forEach((qid, idx) => {
      dbRun('UPDATE question_file_items SET order_index = ? WHERE file_id = ? AND question_id = ?', [idx, id, qid]);
    });
    dbRun('UPDATE question_files SET updated_at = ? WHERE id = ?', [new Date().toISOString(), id]);
    const syncedExam = syncPublishedExamForVaultFile(id);
    persistDbImmediate();
    res.json({
      success: true,
      file: getEnrichedVaultFile(id),
      exam: syncedExam,
      question_ids: getVaultFileQuestionIds(id),
    });
  });

  app.post('/api/vault/files/:id/transfer-questions', requireAdmin, (req, res) => {
    const sourceFileId = String(req.params.id);
    const { target_file_id, question_ids, mode } = req.body || {};
    const targetId = String(target_file_id || '');
    const qIds: string[] = Array.isArray(question_ids) ? question_ids : [];
    if (!targetId || qIds.length === 0) {
      res.status(400).json({ error: 'Target file and question_ids are required' });
      return;
    }
    const targetFile = dbGet<any>('SELECT * FROM question_files WHERE id = ?', [targetId]);
    if (!targetFile) {
      res.status(404).json({ error: 'Target question file not found' });
      return;
    }

    const now = new Date().toISOString();
    const maxOrd = dbGet<{ m: number }>('SELECT COALESCE(MAX(order_index), -1) as m FROM question_file_items WHERE file_id = ?', [targetId])?.m ?? -1;
    let nextOrd = maxOrd + 1;

    for (const qid of qIds) {
      const exists = dbGet<{ id: string }>('SELECT id FROM question_file_items WHERE file_id = ? AND question_id = ?', [targetId, qid]);
      if (!exists) {
        dbRun('INSERT INTO question_file_items (id, file_id, question_id, order_index, created_at) VALUES (?, ?, ?, ?, ?)', [
          makeId('qfi'),
          targetId,
          qid,
          nextOrd++,
          now,
        ]);
      }
      if (mode === 'move') {
        dbRun('DELETE FROM question_file_items WHERE file_id = ? AND question_id = ?', [sourceFileId, qid]);
      }
    }

    dbRun('UPDATE question_files SET updated_at = ? WHERE id IN (?, ?)', [now, sourceFileId, targetId]);
    const sourceExam = syncPublishedExamForVaultFile(sourceFileId);
    const targetExam = syncPublishedExamForVaultFile(targetId);
    persistDbImmediate();
    res.json({
      success: true,
      transferred_count: qIds.length,
      mode: mode === 'move' ? 'move' : 'copy',
      source_file: getEnrichedVaultFile(sourceFileId),
      target_file: getEnrichedVaultFile(targetId),
      source_exam: sourceExam,
      target_exam: targetExam,
      source_question_ids: getVaultFileQuestionIds(sourceFileId),
      target_question_ids: getVaultFileQuestionIds(targetId),
    });
  });

  app.post('/api/vault/files/:id/duplicate', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const orig = dbGet<any>('SELECT * FROM question_files WHERE id = ?', [id]);
    if (!orig) {
      res.status(404).json({ error: 'Question file not found' });
      return;
    }
    const now = new Date().toISOString();
    const newId = makeId('qfile');
    const newName = String(req.body?.name || `${orig.name} (Copy)`).trim().slice(0, 200);
    const targetFolderId = req.body?.folder_id ? String(req.body.folder_id) : orig.folder_id;

    dbRun(
      `INSERT INTO question_files (
        id, folder_id, name, original_filename, source_type, exam_name, pyq_year, exam_date, shift, tier,
        description, is_published_to_students, duration_minutes, positive_marks, negative_marks,
        total_marks, publish_status, language_mode, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
      [
        newId, targetFolderId, newName, orig.original_filename, orig.source_type,
        orig.exam_name, orig.pyq_year, orig.exam_date || null, orig.shift, orig.tier || null, orig.description,
        orig.duration_minutes, orig.positive_marks, orig.negative_marks, orig.total_marks ?? null,
        orig.language_mode, now, now,
      ]
    );

    const items = dbAll<{ question_id: string; order_index: number }>(
      'SELECT question_id, order_index FROM question_file_items WHERE file_id = ? ORDER BY order_index ASC',
      [id]
    );
    items.forEach((it) => {
      dbRun('INSERT INTO question_file_items (id, file_id, question_id, order_index, created_at) VALUES (?, ?, ?, ?, ?)', [
        makeId('qfi'),
        newId,
        it.question_id,
        it.order_index,
        now,
      ]);
    });

    persistDbImmediate();
    const created = getEnrichedVaultFile(newId);
    res.status(201).json(created);
  });

  app.delete('/api/vault/files/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const file = dbGet<any>('SELECT * FROM question_files WHERE id = ?', [id]);
    if (!file) {
      res.status(404).json({ error: 'Question file not found' });
      return;
    }
    const deleteQuestions = String(req.query.delete_questions || '') === 'true';

    let draftExam: any = null;
    if (file.published_exam_id) {
      dbRun("UPDATE exams SET status = 'draft' WHERE id = ?", [file.published_exam_id]);
      draftExam = dbGet<any>('SELECT * FROM exams WHERE id = ?', [file.published_exam_id]);
    }

    const deletedQuestionIds: string[] = [];
    if (deleteQuestions) {
      const qRows = dbAll<{ question_id: string }>('SELECT question_id FROM question_file_items WHERE file_id = ?', [id]);
      for (const r of qRows) {
        const otherRef = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM question_file_items WHERE question_id = ? AND file_id != ?', [r.question_id, id])?.c || 0;
        const examRef = dbGet<{ c: number }>('SELECT COUNT(*) as c FROM exam_questions WHERE question_id = ?', [r.question_id])?.c || 0;
        if (otherRef === 0 && examRef === 0) {
          dbRun('DELETE FROM questions WHERE id = ?', [r.question_id]);
          deletedQuestionIds.push(r.question_id);
        }
      }
    }

    dbRun('DELETE FROM question_file_items WHERE file_id = ?', [id]);
    dbRun('DELETE FROM question_files WHERE id = ?', [id]);
    persistDbImmediate();
    res.json({
      success: true,
      draft_exam: draftExam,
      deleted_question_ids: deletedQuestionIds,
    });
  });

  app.get('/api/master-hub', requireAdmin, (_req, res) => {
    const allQs = dbAll<any>(
      `SELECT q.*, s.name as subject_name, t.name as topic_name
       FROM questions q
       LEFT JOIN subjects s ON q.subject_id = s.id
       LEFT JOIN topics t ON q.topic_id = t.id
       ORDER BY q.created_at DESC`
    );

    const catMap = new Map<string, { id: string; name: string; count: number; subjects: Map<string, { name: string; count: number; topics: Map<string, number> }> }>();
    const subCountMap = new Map<string, number>();
    const yearCountMap = new Map<number, number>();

    allQs.forEach((q) => {
      const catName = q.exam_category || q.source_exam || 'General PYQ Bank';
      const subName = q.subject_name || 'General Studies';
      const topName = q.topic_name || 'Miscellaneous';

      subCountMap.set(subName, (subCountMap.get(subName) || 0) + 1);
      const yr = parseInt(q.pyq_year || q.source_year || '', 10);
      if (!Number.isNaN(yr)) yearCountMap.set(yr, (yearCountMap.get(yr) || 0) + 1);

      if (!catMap.has(catName)) {
        catMap.set(catName, { id: catName.toLowerCase().replace(/[^a-z0-9]/g, '_'), name: catName, count: 0, subjects: new Map() });
      }
      const cEntry = catMap.get(catName)!;
      cEntry.count += 1;

      if (!cEntry.subjects.has(subName)) {
        cEntry.subjects.set(subName, { name: subName, count: 0, topics: new Map() });
      }
      const sEntry = cEntry.subjects.get(subName)!;
      sEntry.count += 1;
      sEntry.topics.set(topName, (sEntry.topics.get(topName) || 0) + 1);
    });

    const categories = Array.from(catMap.values()).map((c) => ({
      id: c.id,
      name: c.name,
      count: c.count,
      subjects: Array.from(c.subjects.values()).map((s) => ({
        name: s.name,
        count: s.count,
        topics: Array.from(s.topics.entries()).map(([name, count]) => ({ name, count })),
      })),
    }));

    res.json({
      total_questions: allQs.length,
      categories,
      subject_breakdown: Array.from(subCountMap.entries()).map(([name, count]) => ({ name, count })),
      year_breakdown: Array.from(yearCountMap.entries()).map(([year, count]) => ({ year, count })).sort((a, b) => b.year - a.year),
      recent_questions: allQs.slice(0, 15),
    });
  });

  app.post('/api/master-hub/organize-existing', requireAdmin, (_req, res) => {
    const updated = dbAll<{ id: string }>('SELECT id FROM questions WHERE exam_category IS NULL OR exam_category = ""');
    updated.forEach((q) => {
      dbRun("UPDATE questions SET exam_category = COALESCE(source_exam, 'SSC CGL') WHERE id = ?", [q.id]);
    });
    res.json({ success: true, message: `Auto-clustered ${updated.length} questions into exam buckets.` });
  });

  async function fulfillBucketsAndCreateExam(params: {
    examName: string;
    description: string;
    buckets: Array<{ exam_category: string; subject_name: string; count: number }>;
    durationMinutes: number;
    marksPerQuestion: number;
    negativeMarks: number;
    autoPublish: boolean;
  }) {
    const now = new Date().toISOString();
    const collectedQuestions: any[] = [];
    const bucketsSummary: any[] = [];
    let totalFromDb = 0;
    let totalGenerated = 0;

    for (const bucket of params.buckets) {
      const sub = findOrCreateSubject(bucket.subject_name);
      const fromDb = dbAll<any>(
        `SELECT q.*, s.name as subject_name FROM questions q LEFT JOIN subjects s ON q.subject_id = s.id
         WHERE q.subject_id = ? AND (LOWER(COALESCE(q.exam_category, q.source_exam, '')) LIKE ? OR 1=1)
         ORDER BY CASE WHEN LOWER(COALESCE(q.exam_category, q.source_exam, '')) LIKE ? THEN 0 ELSE 1 END, RANDOM()
         LIMIT ?`,
        [sub.id, `%${bucket.exam_category.toLowerCase()}%`, `%${bucket.exam_category.toLowerCase()}%`, bucket.count]
      );

      const usedIds = new Set(collectedQuestions.map((q) => q.id));
      const uniqueDb = fromDb.filter((q) => !usedIds.has(q.id));
      const missing = Math.max(0, bucket.count - uniqueDb.length);
      const generatedHere: any[] = [];

      if (missing > 0) {
        const aiQs = await generateQuestionsWithGemini({
          promptText: `Generate ${missing} authentic bilingual competitive exam MCQs for ${bucket.exam_category} - Subject: ${sub.name}.`,
          examHint: bucket.exam_category,
          yearHint: '2024',
          languageMode: 'bilingual',
          countHint: Math.min(missing, 30),
        });

        for (const q of aiQs.slice(0, missing)) {
          const topId = findOrCreateTopic(sub.id, q.topic_name);
          const qId = makeId('q');
          dbRun(
            `INSERT INTO questions (
              id, question_id_code, subject_id, topic_id, question_en, question_hi,
              option_a_en, option_a_hi, option_b_en, option_b_hi,
              option_c_en, option_c_hi, option_d_en, option_d_hi,
              correct_answer, difficulty, marks, negative_marks, explanation, explanation_en, explanation_hi,
              source_type, verification_status, source_exam, source_year, language_mode, exam_category, pyq_year, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ai_generated', 'ai_verified', ?, '2024', 'bilingual', ?, '2024', ?)`,
            [
              qId, getNextQuestionCode(), sub.id, topId,
              q.question_en, q.question_hi || '',
              q.option_a_en, q.option_a_hi || '', q.option_b_en, q.option_b_hi || '',
              q.option_c_en, q.option_c_hi || '', q.option_d_en, q.option_d_hi || '',
              q.correct_answer, q.difficulty, params.marksPerQuestion, params.negativeMarks,
              q.explanation_en || '', q.explanation_en || '', q.explanation_hi || '',
              bucket.exam_category, bucket.exam_category, now,
            ]
          );
          const inserted = dbGet('SELECT q.*, s.name as subject_name FROM questions q LEFT JOIN subjects s ON q.subject_id = s.id WHERE q.id = ?', [qId]);
          if (inserted) generatedHere.push(inserted);
        }
      }

      const combinedBucket = [...uniqueDb, ...generatedHere];
      collectedQuestions.push(...combinedBucket);
      totalFromDb += uniqueDb.length;
      totalGenerated += generatedHere.length;

      bucketsSummary.push({
        exam_category: bucket.exam_category,
        subject_name: sub.name,
        total: combinedBucket.length,
        count_from_db: uniqueDb.length,
        count_generated: generatedHere.length,
      });
    }

    const examId = makeId('exam');
    dbRun(
      `INSERT INTO exams (
        id, name, exam_category, description, duration_minutes, total_questions, total_marks,
        positive_marks, negative_marks, language_mode, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'bilingual', ?, ?)`,
      [
        examId,
        params.examName,
        params.buckets[0]?.exam_category || 'Combined',
        params.description,
        params.durationMinutes,
        collectedQuestions.length,
        collectedQuestions.length * params.marksPerQuestion,
        params.marksPerQuestion,
        params.negativeMarks,
        params.autoPublish ? 'live' : 'draft',
        now,
      ]
    );

    collectedQuestions.forEach((q, idx) => {
      dbRun('INSERT INTO exam_questions (id, exam_id, question_id, order_index) VALUES (?, ?, ?, ?)', [
        makeId('eq'),
        examId,
        q.id,
        idx,
      ]);
    });

    persistDbImmediate();
    return {
      exam: dbGet('SELECT * FROM exams WHERE id = ?', [examId]),
      total_questions: collectedQuestions.length,
      buckets_summary: bucketsSummary,
      source_summary: `${totalFromDb} from central vault + ${totalGenerated} synthesized via Gemini 4 Hydrogen.`,
      questions: collectedQuestions,
    };
  }

  app.post('/api/master-hub/compose-prompt', requireAdmin, async (req, res) => {
    try {
      const { prompt, duration_minutes, marks_per_question, negative_marks, auto_publish } = req.body || {};
      if (!prompt?.trim()) {
        res.status(400).json({ error: 'Prompt is required' });
        return;
      }
      const plan = await parsePromptPlanWithGemini(prompt);
      const result = await fulfillBucketsAndCreateExam({
        examName: plan.exam_name,
        description: `Composed via Natural Language Architect: "${prompt}"`,
        buckets: plan.buckets,
        durationMinutes: Number(duration_minutes) || 40,
        marksPerQuestion: Number(marks_per_question) || 2,
        negativeMarks: Number(negative_marks) || 0.5,
        autoPublish: auto_publish !== false,
      });
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to compose exam from prompt' });
    }
  });

  app.post('/api/master-hub/compose-buckets', requireAdmin, async (req, res) => {
    try {
      const { exam_name, duration_minutes, marks_per_question, negative_marks, buckets, auto_publish } = req.body || {};
      if (!Array.isArray(buckets) || buckets.length === 0) {
        res.status(400).json({ error: 'At least one bucket must be selected' });
        return;
      }
      const result = await fulfillBucketsAndCreateExam({
        examName: exam_name || 'Mixed Bucket CBT Mock Test',
        description: 'Built using Manual Bucket Mixer across multi-exam sections.',
        buckets,
        durationMinutes: Number(duration_minutes) || 45,
        marksPerQuestion: Number(marks_per_question) || 2,
        negativeMarks: Number(negative_marks) || 0.5,
        autoPublish: auto_publish !== false,
      });
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to compose exam from buckets' });
    }
  });

  app.get('/api/master-hub/download', requireAdmin, (req, res) => {
    const format = String(req.query.format || 'json');
    const questions = dbAll<any>(
      `SELECT q.*, s.name as subject_name, t.name as topic_name
       FROM questions q LEFT JOIN subjects s ON q.subject_id = s.id LEFT JOIN topics t ON q.topic_id = t.id ORDER BY q.created_at DESC`
    );

    if (format === 'csv') {
      const esc = (v: any) => `"${String(v || '').replace(/"/g, '""')}"`;
      const header = 'Code,Exam Category,Year,Subject,Topic,Question EN,Question HI,Option A,Option B,Option C,Option D,Correct Answer,Difficulty,Explanation';
      const lines = questions.map((q) =>
        [
          esc(q.question_id_code), esc(q.exam_category || q.source_exam), esc(q.pyq_year || q.source_year),
          esc(q.subject_name), esc(q.topic_name), esc(q.question_en), esc(q.question_hi),
          esc(q.option_a_en), esc(q.option_b_en), esc(q.option_c_en), esc(q.option_d_en),
          esc(q.correct_answer), esc(q.difficulty), esc(q.explanation),
        ].join(',')
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="cbt_question_database.csv"');
      res.send([header, ...lines].join('\n'));
      return;
    }

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="cbt_question_database.json"');
    res.send(JSON.stringify(questions, null, 2));
  });

  // Phase 1 & Phase 2 AI PYQ Intelligence (Drive PDF Archive + Resumable Extraction Queue)
  const pyqQueueManager = createPyqQueueManager({
    dbAll,
    dbGet,
    dbRun,
    persistDbImmediate,
    makeId,
    dataDir: DATA_DIR,
    getGeminiClient,
  });

  app.use(
    '/api/ai-pyq',
    createPhase1Router({
      dbAll,
      dbGet,
      dbRun,
      getSetting,
      persistDbImmediate,
      makeId,
      requireAdmin,
      firebaseCfg,
      geminiConfigured: () => Boolean(getGeminiClient()),
    })
  );

  app.use(
    '/api/ai-pyq',
    createPhase2Router({
      dbAll,
      dbGet,
      dbRun,
      persistDbImmediate,
      makeId,
      requireAdmin,
      queueManager: pyqQueueManager,
    })
  );

  // Advanced Visual PDF Intelligence & Bilingual PYQ Extraction Studio
  const visualPdfWorker = createVisualPdfWorker({
    dbAll,
    dbGet,
    dbRun,
    persistDbImmediate,
    makeId,
    dataDir: DATA_DIR,
    getGeminiClient,
    getGeminiClients,
  });

  app.use(
    '/api/visual-pdf',
    createVisualPdfRouter({
      dbAll,
      dbGet,
      dbRun,
      persistDbImmediate,
      makeId,
      requireAdmin,
      verifyToken,
      dataDir: DATA_DIR,
      uploadsDir: UPLOADS_DIR,
      getGeminiClient,
      getGeminiClients,
      findOrCreateSubject,
      findOrCreateTopic,
      getNextQuestionCode,
      autoOrganizeIntoVault,
      worker: visualPdfWorker,
    })
  );

  // -------------------- VITE MIDDLEWARE / PRODUCTION STATIC --------------------
  let viteServer: Awaited<ReturnType<typeof createViteServer>> | null = null;
  if (process.env.NODE_ENV !== 'production') {
    viteServer = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(viteServer.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Pariksha CBT server listening on http://0.0.0.0:${PORT}`);
    const resumeSummary = pyqQueueManager.resumeOnStartup();
    if (resumeSummary.resumedJobs > 0 || resumeSummary.pausedJobs > 0) {
      console.log(
        `[AI PYQ Queue] Startup recovery: ${resumeSummary.resumedJobs} resumed, ${resumeSummary.pausedJobs} paused awaiting PDF.`
      );
    }
    const visualResume = visualPdfWorker.resumeOnStartup();
    if (visualResume.resumedJobs > 0) {
      console.log(`[Visual PDF Worker] Startup recovery: ${visualResume.resumedJobs} job(s) resumed.`);
    }
    void autoBootstrapExamsFromFirestore(true);
  });

  server.on('error', (err) => {
    console.error('Server error:', err);
    process.exit(1);
  });

  const handleShutdown = async () => {
    try {
      persistDbImmediate();
    } catch {
      // ignore flush errors during shutdown
    }
    if (viteServer) {
      await viteServer.close().catch(() => {});
    }
    server.closeAllConnections?.();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.once('SIGINT', () => void handleShutdown());
  process.once('SIGTERM', () => void handleShutdown());
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Promise Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});

createApp().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
