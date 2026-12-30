import fs from 'fs';
import { PDFDocument } from 'pdf-lib';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

export interface ExtractedCandidateItem {
  page_number: number;
  candidate_index_on_page: number;
  exam_name: string;
  exam_year: string;
  shift: string;
  question_text_raw: string;
  question_en: string;
  question_hi: string;
  option_a: string;
  option_b: string;
  option_c: string;
  option_d: string;
  correct_answer: string;
  explanation_raw: string;
  subject_name: string;
  topic_name: string;
  detected_language: 'en' | 'hi' | 'bilingual' | 'mixed';
  has_diagram_hint: boolean;
  diagram_description: string;
  confidence_score: number;
  raw_json: string;
}

export interface BatchExtractionResult {
  candidates: ExtractedCandidateItem[];
  batchLanguage: 'en' | 'hi' | 'bilingual' | 'mixed';
  pdfType: 'text' | 'scanned' | 'mixed';
  pageLanguages: Map<number, string>;
}

const GEMINI_PRIMARY_MODEL = 'gemini-4-hydrogen';
const GEMINI_FALLBACK_MODEL = 'gemini-3.1-flash-lite';

export function isValidPdfHeader(buf: Buffer): boolean {
  if (!buf || buf.length < 8) return false;
  // Allow slight leading whitespace before %PDF-
  const head = buf.subarray(0, 1024).toString('latin1');
  return head.includes('%PDF-');
}

export async function inspectPdfBuffer(buf: Buffer): Promise<{ totalPages: number }> {
  if (!isValidPdfHeader(buf)) {
    throw new Error('Invalid PDF file: missing %PDF- header signature.');
  }
  try {
    const pdfDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
    const totalPages = pdfDoc.getPageCount();
    if (!totalPages || totalPages < 1) {
      throw new Error('PDF contains 0 pages.');
    }
    return { totalPages };
  } catch (err: any) {
    throw new Error(`Corrupted or unreadable PDF: ${err?.message || 'PDFDocument load failed'}`);
  }
}

export async function inspectPdfFile(filePath: string): Promise<{ totalPages: number }> {
  const buf = fs.readFileSync(filePath);
  return inspectPdfBuffer(buf);
}

/**
 * Slices exact 1-based pageNumbers (e.g. [1, 2] or [5, 6]) from a PDF file on disk
 * into an isolated mini-PDF Buffer ready for Gemini multimodal OCR.
 */
export async function extractPdfPagesSlice(
  pdfPath: string,
  pageNumbers: number[]
): Promise<Buffer> {
  const srcBytes = fs.readFileSync(pdfPath);
  if (!isValidPdfHeader(srcBytes)) {
    throw new Error('Temp PDF file is missing valid %PDF- header.');
  }
  const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  const zeroIndices = pageNumbers
    .map((p) => p - 1)
    .filter((idx) => idx >= 0 && idx < totalPages);

  if (zeroIndices.length === 0) {
    throw new Error(`Requested pages [${pageNumbers.join(', ')}] out of bounds (1..${totalPages}).`);
  }

  const sliceDoc = await PDFDocument.create();
  const copiedPages = await sliceDoc.copyPages(srcDoc, zeroIndices);
  for (const page of copiedPages) {
    sliceDoc.addPage(page);
  }
  const sliceBytes = await sliceDoc.save();
  return Buffer.from(sliceBytes);
}

function formatReadableExtractionError(err: any): string {
  const raw = String(err?.message || err || 'Gemini OCR request failed');
  try {
    const parsed = JSON.parse(raw);
    const code = parsed?.error?.code;
    const status = parsed?.error?.status;
    const msg = parsed?.error?.message || raw;
    if (code === 503 || status === 'UNAVAILABLE') {
      return 'AI server temporarily busy (503). Retry this job to resume.';
    }
    if (code === 429 || status === 'RESOURCE_EXHAUSTED') {
      return 'AI rate limit reached (429). Retry after a few seconds.';
    }
    return String(msg);
  } catch {
    return raw;
  }
}

async function callWithModelRetry<T>(fn: (modelName: string) => Promise<T>): Promise<T> {
  const models = [GEMINI_PRIMARY_MODEL, GEMINI_PRIMARY_MODEL, GEMINI_FALLBACK_MODEL];
  let lastErr: any;
  for (let i = 0; i < models.length; i++) {
    try {
      return await fn(models[i]);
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
        msg.includes('429') ||
        msg.includes('unavailable') ||
        msg.includes('resource_exhausted') ||
        msg.includes('timeout') ||
        msg.includes('fetch failed') ||
        msg.includes('econnreset');
      if (!isTransient || i === models.length - 1) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, i === 0 ? 900 : 1500));
    }
  }
  throw lastErr;
}

function normalizeLanguageTag(val: unknown): 'en' | 'hi' | 'bilingual' | 'mixed' {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'hi' || s === 'hindi') return 'hi';
  if (s === 'en' || s === 'english') return 'en';
  if (s === 'bilingual' || s === 'hi+en' || s === 'hindi+english') return 'bilingual';
  if (s === 'mixed') return 'mixed';
  return 'en';
}

function normalizePdfType(val: unknown): 'text' | 'scanned' | 'mixed' {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'scanned' || s === 'image') return 'scanned';
  if (s === 'mixed') return 'mixed';
  return 'text';
}

function normalizeSourceOnlyAnswer(val: unknown): string {
  const s = String(val || '').trim().toUpperCase();
  if (!s) return '';
  if (['A', 'B', 'C', 'D'].includes(s)) return s;
  const m = s.match(/^(?:OPTION\s*)?([A-D])$/i);
  if (m) return m[1].toUpperCase();
  if (s === '1') return 'A';
  if (s === '2') return 'B';
  if (s === '3') return 'C';
  if (s === '4') return 'D';
  return '';
}

function hasDevanagari(text: string): boolean {
  return /[\u0900-\u097F]/.test(text);
}

function hasLatinLetters(text: string): boolean {
  return /[A-Za-z]/.test(text);
}

function parseBatchExtractionJson(rawText: string): {
  batch_language?: string;
  pdf_type?: string;
  questions?: any[];
} {
  let cleaned = String(rawText || '').trim();
  if (!cleaned) return { questions: [] };
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) cleaned = fenceMatch[1].trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return { questions: parsed };
    return {
      batch_language: parsed?.batch_language,
      pdf_type: parsed?.pdf_type,
      questions: Array.isArray(parsed?.questions) ? parsed.questions : [],
    };
  } catch {
    return { questions: [] };
  }
}

export async function extractQuestionsFromPdfBatch(params: {
  getGeminiClient: () => GoogleGenAI | null;
  pdfPath: string;
  pageNumbers: number[];
  originalFilename: string;
  examNameHint?: string | null;
  examYearHint?: string | null;
  shiftHint?: string | null;
}): Promise<BatchExtractionResult> {
  const ai = params.getGeminiClient();
  if (!ai) {
    throw new Error(
      'GEMINI_API_KEY is missing or unconfigured on server. Add GEMINI_API_KEY in server Secrets to run AI PYQ PDF extraction.'
    );
  }

  const sliceBuffer = await extractPdfPagesSlice(params.pdfPath, params.pageNumbers);
  const base64Pdf = sliceBuffer.toString('base64');

  const pageMappingDesc = params.pageNumbers
    .map((absPage, idx) => `attached slice page ${idx + 1} = original PDF page ${absPage}`)
    .join('; ');

  const prompt = `You are the BDC AI PYQ Extraction Engine (Phase 2: Pure Extraction & Staging ONLY).
Attached is a ${params.pageNumbers.length}-page PDF slice from "${params.originalFilename}".
Page mapping: ${pageMappingDesc}.
Metadata hints (use only as fallback if not printed on the page):
- Exam Name hint: ${params.examNameHint || 'Detect if printed'}
- Exam Year hint: ${params.examYearHint || 'Detect if printed'}
- Shift hint: ${params.shiftHint || 'Detect if printed'}

STRICT PHASE 2 EXTRACTION RULES:
1. Extract EVERY MCQ question printed on these pages faithfully. Supports text-based AND scanned PDFs (read carefully using vision OCR, preserving math formulas/tables cleanly in readable text or LaTeX-friendly notation).
2. PRESERVE ORIGINAL TEXT FAITHFULLY. DO NOT TRANSLATE!
   - Put exact verbatim question text in "question_text_raw".
   - If the source prints English text for the question, populate "question_en" with the English text; otherwise leave "question_en" as "".
   - If the source prints Hindi Devanagari text for the question, populate "question_hi" with the Hindi text; otherwise leave "question_hi" as "".
   - NEVER translate Hindi to English or English to Hindi.
3. DO NOT INVENT OR GUESS MISSING DATA!
   - Only populate option_a, option_b, option_c, option_d from what is printed. If an option is missing or image-only, leave "".
   - Only populate "correct_answer" ("A", "B", "C", or "D") if the correct answer is EXPLICITLY indicated on the page (e.g., answer key, checkmark, highlighted option, "Ans: B"). If NOT shown in source, leave "correct_answer" as "". NEVER solve the question to guess an answer.
   - Only populate "explanation_raw" if an explanation/solution is printed on the page. Otherwise leave "".
4. Set "slice_page_number" (1 to ${params.pageNumbers.length}) accurately indicating which page of THIS attached PDF slice the question appears on.
5. Detect "detected_language" ("en", "hi", "bilingual", or "mixed"), "pdf_type" ("text", "scanned", or "mixed"), "subject_name" (if identifiable, else ""), "topic_name" (if identifiable, else ""), "has_diagram_hint" (true if the question or options reference/contain a figure, geometry diagram, chart, graph, or image), "diagram_description" (brief note if has_diagram_hint=true, else ""), and "confidence_score" (0.0 to 1.0).
6. If a page contains only cover/instructions/blank space with zero questions, return an empty questions array [].`;

  let response;
  try {
    response = await callWithModelRetry((modelName) =>
      ai.models.generateContent({
        model: modelName,
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: 'application/pdf',
                  data: base64Pdf,
                },
              },
              { text: prompt },
            ],
          },
        ],
        config: {
          ...(modelName === GEMINI_PRIMARY_MODEL
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              batch_language: { type: Type.STRING },
              pdf_type: { type: Type.STRING },
              questions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    slice_page_number: { type: Type.INTEGER },
                    exam_name: { type: Type.STRING },
                    exam_year: { type: Type.STRING },
                    shift: { type: Type.STRING },
                    question_text_raw: { type: Type.STRING },
                    question_en: { type: Type.STRING },
                    question_hi: { type: Type.STRING },
                    option_a: { type: Type.STRING },
                    option_b: { type: Type.STRING },
                    option_c: { type: Type.STRING },
                    option_d: { type: Type.STRING },
                    correct_answer: { type: Type.STRING },
                    explanation_raw: { type: Type.STRING },
                    subject_name: { type: Type.STRING },
                    topic_name: { type: Type.STRING },
                    detected_language: { type: Type.STRING },
                    has_diagram_hint: { type: Type.BOOLEAN },
                    diagram_description: { type: Type.STRING },
                    confidence_score: { type: Type.NUMBER },
                  },
                  required: ['slice_page_number', 'question_text_raw', 'detected_language'],
                },
              },
            },
            required: ['batch_language', 'pdf_type', 'questions'],
          },
        },
      })
    );
  } catch (err: any) {
    throw new Error(formatReadableExtractionError(err));
  }

  const parsed = parseBatchExtractionJson(response.text || '{}');
  const rawQuestions = parsed.questions || [];

  const pageCounters = new Map<number, number>();
  const pageLanguages = new Map<number, string>();
  const candidates: ExtractedCandidateItem[] = [];

  for (const item of rawQuestions) {
    const rawText = String(item?.question_text_raw || item?.question_en || item?.question_hi || '').trim();
    if (!rawText) continue;

    const sliceIdxRaw = Number(item?.slice_page_number || 1);
    const clampedSliceIdx = Math.max(1, Math.min(params.pageNumbers.length, Math.round(sliceIdxRaw)));
    const absPageNumber = params.pageNumbers[clampedSliceIdx - 1];

    const nextIdx = (pageCounters.get(absPageNumber) || 0) + 1;
    pageCounters.set(absPageNumber, nextIdx);

    const qEn = String(item?.question_en || '').trim();
    const qHi = String(item?.question_hi || '').trim();

    let detectedLang = normalizeLanguageTag(item?.detected_language);
    if (!item?.detected_language) {
      if (hasDevanagari(rawText) && hasLatinLetters(rawText)) detectedLang = 'bilingual';
      else if (hasDevanagari(rawText)) detectedLang = 'hi';
      else detectedLang = 'en';
    }
    if (!pageLanguages.has(absPageNumber)) {
      pageLanguages.set(absPageNumber, detectedLang);
    }

    const conf = Number(item?.confidence_score);
    const safeConfidence = Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : 0.85;

    candidates.push({
      page_number: absPageNumber,
      candidate_index_on_page: nextIdx,
      exam_name: String(item?.exam_name || params.examNameHint || '').trim(),
      exam_year: String(item?.exam_year || params.examYearHint || '').trim(),
      shift: String(item?.shift || params.shiftHint || '').trim(),
      question_text_raw: rawText,
      question_en: qEn,
      question_hi: qHi,
      option_a: String(item?.option_a || '').trim(),
      option_b: String(item?.option_b || '').trim(),
      option_c: String(item?.option_c || '').trim(),
      option_d: String(item?.option_d || '').trim(),
      correct_answer: normalizeSourceOnlyAnswer(item?.correct_answer),
      explanation_raw: String(item?.explanation_raw || '').trim(),
      subject_name: String(item?.subject_name || '').trim(),
      topic_name: String(item?.topic_name || '').trim(),
      detected_language: detectedLang,
      has_diagram_hint: Boolean(item?.has_diagram_hint),
      diagram_description: String(item?.diagram_description || '').trim(),
      confidence_score: safeConfidence,
      raw_json: JSON.stringify(item),
    });
  }

  return {
    candidates,
    batchLanguage: normalizeLanguageTag(parsed.batch_language),
    pdfType: normalizePdfType(parsed.pdf_type),
    pageLanguages,
  };
}
