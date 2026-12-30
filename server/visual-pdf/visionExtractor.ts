import crypto from 'crypto';
import fs from 'fs';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import sharp from 'sharp';
import { clampNormBox, computeBboxIoU, type NormBox1000 } from './imageCropper.js';

const GEMINI_PRIMARY_MODEL = 'gemini-4-hydrogen';
const GEMINI_FALLBACK_MODEL = 'gemini-3.5-flash-lite';

export interface VisualOptionExtract {
  option_key: 'A' | 'B' | 'C' | 'D';
  option_index: 1 | 2 | 3 | 4;
  text_en: string;
  text_hi: string;
  has_visual_figure: boolean;
  option_image_box: NormBox1000 | null;
}

export interface VisualQuestionExtract {
  question_number_raw: string;
  full_block_box: NormBox1000 | null;
  question_text_box: NormBox1000 | null;
  question_en: string;
  question_hi: string;
  question_text_raw: string;
  detected_language: 'en' | 'hi' | 'bilingual';
  translation_status: 'NATIVE_BILINGUAL' | 'EN_ONLY' | 'HI_ONLY' | 'AI_TRANSLATED';
  has_stem_diagram: boolean;
  main_diagram_box: NormBox1000 | null;
  supporting_diagram_boxes: NormBox1000[];
  shared_diagram_box: NormBox1000 | null;
  diagram_description: string;
  options: VisualOptionExtract[];
  printed_answer_key: 'A' | 'B' | 'C' | 'D' | '';
  response_sheet_evidence: {
    is_response_sheet: boolean;
    chosen_option: 'A' | 'B' | 'C' | 'D' | '';
    green_tick_option: 'A' | 'B' | 'C' | 'D' | '';
    red_cross_options: Array<'A' | 'B' | 'C' | 'D'>;
    status_label: string;
    evidence_snippet: string;
    confidence: number;
  };
  explanation_en: string;
  explanation_hi: string;
  subject_name: string;
  topic_name: string;
  difficulty: 'easy' | 'medium' | 'hard';
  cleaning_notes: string;
  confidence_score: number;
  raw_json: string;
}

export interface AnswerKeyEntryExtract {
  question_number_raw: string;
  normalized_num: string;
  correct_option: 'A' | 'B' | 'C' | 'D';
}

export type PdfPageType = 'QUESTION_PAGE' | 'ANSWER_KEY_PAGE' | 'MIXED' | 'COVER';

export interface PageVisualExtractionResult {
  raw_page_text: string;
  page_type: PdfPageType;
  is_response_sheet_page: boolean;
  answer_key_entries: AnswerKeyEntryExtract[];
  questions: VisualQuestionExtract[];
}

export function normalizeOptLetter(val: unknown): 'A' | 'B' | 'C' | 'D' | '' {
  const s = String(val ?? '').trim();
  if (!s) return '';
  const up = s.toUpperCase();
  if (up === '1' || up === 'A' || up.startsWith('OPTION 1') || up.startsWith('OPTION A') || s === 'अ' || s === 'क') return 'A';
  if (up === '2' || up === 'B' || up.startsWith('OPTION 2') || up.startsWith('OPTION B') || s === 'ब' || s === 'ख') return 'B';
  if (up === '3' || up === 'C' || up.startsWith('OPTION 3') || up.startsWith('OPTION C') || s === 'स' || s === 'ग') return 'C';
  if (up === '4' || up === 'D' || up.startsWith('OPTION 4') || up.startsWith('OPTION D') || s === 'द' || s === 'घ') return 'D';
  const m = up.match(/^[\(\[]?([ABCD1234])[\)\]\.\s:]?/);
  if (m) return normalizeOptLetter(m[1]);
  const hiMatch = s.match(/^[\(\[]?([अकबखसगदघ])[\)\]\.\s:]?/);
  if (hiMatch) return normalizeOptLetter(hiMatch[1]);
  return '';
}

export function normalizeQuestionNumKey(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const m = s.match(/(\d{1,4})/);
  if (m) return String(Number(m[1]));
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function cleanResponseSheetText(text: string): { cleaned: string; removedArtifacts: string[] } {
  const removed: string[] = [];
  let s = String(text || '').replace(/\r\n/g, '\n').trim();
  const patterns: Array<[RegExp, string]> = [
    [/Chosen\s*Option\s*[:\-]?\s*(?:--|[A-D1-4])?/gi, 'Chosen Option label'],
    [/Question\s*ID\s*[:\-]?\s*\d+/gi, 'Question ID metadata'],
    [/Option\s*[1-4]\s*ID\s*[:\-]?\s*\d+/gi, 'Option ID metadata'],
    [/Status\s*[:\-]?\s*(?:Answered|Not\s*Answered|Marked\s*for\s*Review|Not\s*Visited)/gi, 'Status metadata'],
    [/^[✓✔✗✘❌✅☑×]\s*/gm, 'Tick/Cross symbol'],
    [/\s*[✓✔✗✘❌✅☑]+$/gm, 'Trailing Tick/Cross symbol'],
  ];
  for (const [re, label] of patterns) {
    if (re.test(s)) {
      removed.push(label);
      s = s.replace(re, '');
    }
  }
  // Preserve intentional line breaks (Assertion-Reason, Statements I/II, Match List-I/II, Directions)
  s = s
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && arr[idx - 1].length > 0))
    .join('\n')
    .trim();
  return { cleaned: s, removedArtifacts: removed };
}

/**
 * Detects Page-1 Candidate Details, Roll No / Admit Info tables, Section Title banners,
 * and General Instructions blocks so they are NEVER cropped or saved as questions.
 */
export function isNonQuestionMetadataBlock(params: {
  questionText: string;
  optionTexts?: string[];
  hasQuestionPrefix?: boolean;
  hasVisualOptions?: boolean;
  isCroppedRegion?: boolean;
}): boolean {
  const qText = String(params.questionText || '').trim();
  const optList = (params.optionTexts || []).map((t) => String(t || '').trim());
  const nonEmptyOptCount = optList.filter((t) => t.length > 0).length;
  const combined = [qText, ...optList].filter(Boolean).join('\n');
  if (!combined) return true;

  const metaFieldPatterns: RegExp[] = [
    /\b(?:roll\s*(?:no\.?|number)|registration\s*(?:no\.?|number)|reg\.?\s*no\.?|application\s*(?:no\.?|id)|hall\s*ticket|admit\s*card|अनुक्रमांक)\b/i,
    /\b(?:participant\s*(?:id|name)|candidate\s*(?:name|id)|user\s*id|student\s*name|father'?s\s*name|mother'?s\s*name|परीक्षार्थी\s*का\s*नाम)\b/i,
    /\b(?:test\s*cent(?:er|re)\s*(?:name)?|exam\s*cent(?:er|re)|venue\s*(?:name|of\s*exam)?)\b/i,
    /\b(?:test\s*date|exam\s*date|test\s*time|shift\s*timing|reporting\s*time|gate\s*closing)\b/i,
    /^\s*(?:subject|section|part|module)\s*[:\-]\s*[A-Za-z\u0900-\u097F]/im,
    /\b(?:general\s*instructions?|important\s*instructions?|instructions?\s*(?:to|for)\s*candidates?|सामान्य\s*निर्देश|महत्वपूर्ण\s*निर्देश)\b/i,
    /\b(?:tcs\s*ion|digialm\.com|staff\s*selection\s*commission|railway\s*recruitment\s*board)\b/i,
  ];

  let metaHits = 0;
  for (const re of metaFieldPatterns) {
    if (re.test(combined)) metaHits++;
  }

  // 1) Two or more distinct Candidate / Roll No / Test Center / Exam Header metadata fields -> definitely header table
  if (metaHits >= 2) {
    return true;
  }

  // 2) Exam instructions list pretending to be Question + numbered Options (e.g. "1. All questions... 2. Negative marking...")
  const instructionPhraseMatches = [
    /\ball\s+questions\s+are\s+compulsory\b/i,
    /\beach\s+question\s+carries\b/i,
    /\bnegative\s+marking\b/i,
    /\bdo\s+not\s+open\b/i,
    /\bblack\s+or\s+blue\s+ball/i,
    /\buse\s+of\s+(?:calculator|mobile|electronic)\b/i,
    /\bmaximum\s+marks\b/i,
    /\btotal\s+time\s+allowed\b/i,
    /\bसभी\s+प्रश्न\s+अनिवार्य\b/,
    /\bनकारात्मक\s+अंकन\b/,
  ].filter((re) => re.test(combined)).length;

  if (instructionPhraseMatches >= 2 || (metaHits >= 1 && instructionPhraseMatches >= 1)) {
    return true;
  }

  // 3) Optionless block (no text options and no option artwork) containing metadata/header/URL/instruction signals
  if (nonEmptyOptCount < 2 && !params.hasVisualOptions) {
    if (metaHits >= 1) {
      return true;
    }
    if (
      /^\s*(?:https?:\/\/|printed\s*on|page\s+\d+\s+of\s+\d+|duration\s*[:\-]|total\s*(?:marks|questions)\s*[:\-]|note\s*[:\-])/i.test(
        qText
      )
    ) {
      return true;
    }
    if (
      !params.isCroppedRegion &&
      !params.hasQuestionPrefix &&
      nonEmptyOptCount === 0 &&
      !/[?？]/.test(qText) &&
      qText.length < 220 &&
      /\b(?:exam|paper|shift|date|time|roll|candidate|participant|section|subject|center|centre|venue|instructions)\b/i.test(
        qText
      )
    ) {
      return true;
    }
  }

  return false;
}

export function computeQuestionContentHash(parts: {
  questionEn?: string | null;
  questionHi?: string | null;
  options?: Array<{ text_en?: string | null; text_hi?: string | null }>;
  assetShaList?: string[];
}): string {
  const norm = (v?: string | null) =>
    String(v || '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  const payload = JSON.stringify({
    en: norm(parts.questionEn),
    hi: norm(parts.questionHi),
    opts: (parts.options || []).map((o) => `${norm(o.text_en)}|${norm(o.text_hi)}`),
    assets: (parts.assetShaList || []).filter(Boolean).sort(),
  });
  return crypto.createHash('sha256').update(payload).digest('hex').toLowerCase();
}

const exhaustedModelKeyUntil = new Map<string, number>();

export function resetQuotaCooldowns() {
  exhaustedModelKeyUntil.clear();
}

export function isGeminiQuotaRateLimited(clientCount: number): boolean {
  if (clientCount <= 0) return true;
  const now = Date.now();
  for (let idx = 0; idx < clientCount; idx++) {
    const primaryUntil = exhaustedModelKeyUntil.get(`${idx}:${GEMINI_PRIMARY_MODEL}`) || 0;
    const liteUntil = exhaustedModelKeyUntil.get(`${idx}:${GEMINI_FALLBACK_MODEL}`) || 0;
    if (primaryUntil <= now || liteUntil <= now) return false;
  }
  return true;
}

function resolveClientsList(
  getGeminiClient: () => GoogleGenAI | null,
  getGeminiClients?: () => GoogleGenAI[]
): GoogleGenAI[] {
  if (getGeminiClients) {
    const list = getGeminiClients();
    if (list.length > 0) return list;
  }
  const single = getGeminiClient();
  return single ? [single] : [];
}

async function callGeminiWithKeyPool<T>(
  getGeminiClient: () => GoogleGenAI | null,
  getGeminiClients: (() => GoogleGenAI[]) | undefined,
  fn: (ai: GoogleGenAI, model: string) => Promise<T>,
  options?: { preferLiteFirst?: boolean }
): Promise<T> {
  const clients = resolveClientsList(getGeminiClient, getGeminiClients);
  if (clients.length === 0) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY (and optional GEMINI_API_KEY_2) in Secrets.'
    );
  }

  const models = options?.preferLiteFirst
    ? [GEMINI_FALLBACK_MODEL, GEMINI_PRIMARY_MODEL]
    : [GEMINI_PRIMARY_MODEL, GEMINI_FALLBACK_MODEL];

  const now = Date.now();
  const candidates: Array<{ client: GoogleGenAI; clientIdx: number; model: string }> = [];
  for (const model of models) {
    for (let idx = 0; idx < clients.length; idx++) {
      const cooldownUntil = exhaustedModelKeyUntil.get(`${idx}:${model}`) || 0;
      if (cooldownUntil <= now) {
        candidates.push({ client: clients[idx], clientIdx: idx, model });
      }
    }
  }

  if (candidates.length === 0) {
    throw new Error('429 RESOURCE_EXHAUSTED: All configured Gemini API keys hit free-tier quota cooldown.');
  }

  let lastErr: any;
  for (let i = 0; i < candidates.length; i++) {
    const { client, clientIdx, model } = candidates[i];
    try {
      return await fn(client, model);
    } catch (err: any) {
      lastErr = err;
      const msg = String(err?.message || '').toLowerCase();
      const status = err?.status || err?.code;
      const isQuota =
        status === 429 ||
        msg.includes('429') ||
        msg.includes('resource_exhausted') ||
        msg.includes('quota');
      const transient =
        isQuota ||
        status === 503 ||
        status === 504 ||
        msg.includes('503') ||
        msg.includes('504') ||
        msg.includes('unavailable') ||
        msg.includes('timeout') ||
        msg.includes('econnreset');

      if (isQuota) {
        exhaustedModelKeyUntil.set(`${clientIdx}:${model}`, Date.now() + 5 * 60_000);
      }
      if (!transient || i === candidates.length - 1) throw err;
      await new Promise((r) => setTimeout(r, isQuota ? 250 : 1200));
    }
  }
  throw lastErr;
}

function parseJsonSafe(rawText: string): any {
  let cleaned = String(rawText || '').trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) cleaned = fence[1].trim();
  return JSON.parse(cleaned || '{}');
}

export async function extractVisualQuestionsFromPage(params: {
  getGeminiClient: () => GoogleGenAI | null;
  getGeminiClients?: () => GoogleGenAI[];
  pageImagePath: string;
  enhancedImageBuffer?: Buffer | null;
  singlePagePdfBuffer?: Buffer | null;
  pageNumber: number;
  originalFilename: string;
  examNameHint?: string | null;
  preferLiteModel?: boolean;
  isCroppedRegion?: boolean;
}): Promise<PageVisualExtractionResult> {
  const pagePngB64 = params.enhancedImageBuffer
    ? params.enhancedImageBuffer.toString('base64')
    : fs.readFileSync(params.pageImagePath).toString('base64');

  const prompt = `You are the BDC CBT Advanced PDF Visual Intelligence & Bilingual PYQ Extraction Engine.
You are inspecting ${
    params.isCroppedRegion
      ? `a ADMIN-SELECTED CROPPED REGION from Page ${params.pageNumber}`
      : `Page ${params.pageNumber}`
  } of PDF "${params.originalFilename}" (Exam hint: ${params.examNameHint || 'Auto-detect'}).

I have provided the HIGH-RESOLUTION PNG IMAGE.
CRITICAL COORDINATE & SEPARATION RULES:
- ALL bounding boxes MUST use normalized 0..1000 integer coordinates relative strictly to THIS PNG image: [ymin, xmin, ymax, xmax] where 0 is top/left edge and 1000 is bottom/right edge. Always verify ymin < ymax and xmin < xmax.
- **STRICT ONE-QUESTION-PER-OBJECT RULE (DO NOT MERGE QUESTIONS!)**: If this image shows 2, 3, 4, or more questions (e.g., Q.1, Q.2, Q.3 — or Q.2 & Q.3), you MUST output a SEPARATE entry inside "questions" for EACH individual question with its exact printed "question_number_raw" (e.g. "Q.2", "Q.3"). NEVER merge multiple questions on a page into 1 giant question, and NEVER stretch "full_block_box" across neighboring questions!
- **STRICT IGNORE METADATA / ROLL NO / HEADER / INSTRUCTIONS RULE**: NEVER extract Page-1 or top-of-page Candidate Details, Admit/Response Sheet Info boxes (Roll No, Roll Number, Registration No, Participant ID, Candidate Name, Application No, Test Center/Venue, Test Date/Time, Shift, Subject, Exam Title), Section Title banners (e.g. "Section : General Intelligence and Reasoning"), or "General Instructions" / exam rules as a question or crop them into "full_block_box"! Skip all metadata/header boxes completely and start ONLY at actual exam MCQs (e.g. Q.1).

HANDLE ALL COMPETITIVE EXAM FORMATS & EDGE CASES WITH EXTREME PRECISION:
1. READING ORDER & MULTI-COLUMN LAYOUTS:
   - For 2-column or 3-column question papers (SSC, UPSC, UPPSC, NEET, JEE, Railway, State PCS): strictly extract column 1 from top to bottom FIRST, then column 2 from top to bottom, etc. NEVER interleave left and right columns!
   - Detect "page_type":
     - "QUESTION_PAGE": contains MCQ questions.
     - "ANSWER_KEY_PAGE": dedicated answer-key table/grid page (e.g. "1. (b)  2. (d)  3. (a)...").
     - "MIXED": contains questions PLUS an answer-key footer/strip or solved explanations.
     - "COVER": title/syllabus/instructions page with zero questions and zero answer keys.
   - If the page has ANY printed Answer Key table or bottom/footer Answer Key list (or solved-paper "Ans. (B)" key), extract every entry into "answer_key_entries": [{"question_number_raw": "1", "correct_option": "B"}]. (NEVER put a student response-sheet "Chosen Option" into answer_key_entries!)

2. COMPLEX QUESTION TYPES (CRITICAL):
   - **Assertion & Reason (A & R)**: Keep both "Assertion (A): ..." and "Reason (R): ..." cleanly separated with newlines (\\n) inside "question_en" / "question_hi". Extract the 4 code choices ((a) Both A and R are true...) into options A-D.
   - **Statement I / II / III Questions**: Keep numbered/Roman statements ("Statement I: ...", "1. ...", "2. ...") inside "question_en" / "question_hi" with clean newlines (\\n) — NEVER mistake statements for options A-D! Put the actual answer choices ("Only 1", "Both 1 and 2", etc.) in options A-D.
   - **Match List-I with List-II Matrices**: Format List-I and List-II pairs clearly inside "question_en" / "question_hi" using structured lines ("List-I vs List-II:\\nA. ... — 1. ...\\n...") or markdown table, OR crop the printed matrix into "main_diagram_box" if heavily tabular/graphical. Put code options (e.g., "A-2, B-1, C-4, D-3") in options A-D.
   - **Data Interpretation (DI), Caselets & Reading Comprehension**: When a shared Passage, Directions ("Directions Q.1–5"), Bar/Pie/Line chart, or Data Table applies to multiple questions on this page:
     - Include a concise "[Passage / Directions]: ..." context prefix inside "question_en" / "question_hi" for each linked sub-question so every question is self-contained.
     - Set "shared_diagram_box": [ymin, xmin, ymax, xmax] to the shared chart/table/diagram box so each linked question receives that shared visual asset automatically!
   - **Mathematics, Physics & Organic Chemistry**: Preserve exact equations, fractions (e.g. "3/4"), roots ("√(x² + 1)"), superscripts ("x², 10⁻⁶"), subscripts ("H₂SO₄, log₁₀"), Greek letters ("θ, π, α, β, Δ, Ω"), and vectors/reaction arrows ("→, ⇌") cleanly in Unicode.

3. DETECT COMPLETE QUESTION BLOCKS & ULTRA-ACCURATE DIAGRAM CROPS:
   - "full_block_box": MUST always be populated — covers the entire question block (Q.no, stem, diagrams, options, Chosen Option box).
   - "question_text_box": MUST always be populated — covers ONLY the question text/stem lines (excluding any diagram below/beside it and excluding Options A-D).
   - "has_stem_diagram": set TRUE whenever the question stem itself has a problem figure, diagram, circuit, geometry figure, Venn/dice/cube/clock/mirror/paper-fold/embedded figure, matrix, chart, graph, or data table — EVEN IF Options A-D ALSO contain images!
   - "main_diagram_box": REQUIRED whenever "has_stem_diagram" is true (unless it is strictly a shared multi-question DI figure in "shared_diagram_box"). Tightly wrap ONLY the question's problem figure/graph/chart/matrix + its immediate vertex letters (A,B,C,D), arrows, dice faces, or axis labels. NEVER skip "main_diagram_box" just because the options also have images! DO NOT include the question paragraph text above it OR the A/B/C/D option boxes below it OR neighboring column text! Leave a tiny 4-6 unit margin around strokes so edge letters/arrows are never clipped.
   - "supporting_diagram_boxes": any additional separate question-stem figures (NOT option figures).

4. OPTIONS (A-D) & TIGHT INDIVIDUAL OPTION ARTWORK:
   - Map options cleanly: 1/A/a/अ/क -> A, 2/B/b/ब/ख -> B, 3/C/c/स/ग -> C, 4/D/d/द/घ -> D.
   - Strip leading bullets ("1.", "(a)", "(क)", "✓", "✗") from option text.
   - If an option contains or IS a visual figure/diagram (embedded figures, mirrors, folded paper, shapes, dice nets, reaction structures):
     - Set "has_visual_figure": true and "option_image_box": [ymin, xmin, ymax, xmax] wrapping ONLY THAT SINGLE OPTION'S artwork box! NEVER mix the question's main problem diagram into any option box.
     - If the 4 option figures sit in a 2x2 grid or horizontal row, each option A/B/C/D MUST have its OWN distinct non-overlapping sub-box (top-left, top-right, bottom-left, bottom-right OR col 1..4). NEVER return the entire 4-option block for a single option, and exclude left "✓"/"✗"/"(a)"/"1." markers!

5. RESPONSE-SHEET CLEANING & PRINTED SOLUTIONS:
   - Strip all "Chosen Option", "Question ID", "Status : Answered", ✓, and ✗ artifacts from question text and options.
   - Record TCS/response-sheet evidence strictly inside "response_sheet_evidence". NEVER treat "chosen_option" as the correct answer!
   - If this is a solved paper showing printed Solutions/Explanations, put English explanation in "explanation_en", Hindi explanation in "explanation_hi", and set "printed_answer_key" ONLY if an official printed answer ("Ans: (b)" / "Answer: C") is explicitly shown for that question.

6. BILINGUAL FIDELITY & ZERO NOISE:
   - Extract faithful "question_en" (English printed on page) and "question_hi" (Hindi Devanagari printed on page). Preserve formatting newlines (\\n) where helpful. Leave the unprinted language blank here (a dedicated translation step handles missing languages cleanly).
   - IGNORE page numbers, headers/footers, diagonal watermarks, coaching logos, website URLs, and roll-number tables — NEVER put them into questions, options, or diagram boxes.
   - NEVER invent, guess, or fabricate text or options that are not clearly visible on the page. If a diagram box is uncertain or contains only plain text/numbers, set "main_diagram_box": null or "option_image_box": null.

Return clean JSON matching the schema.`;

  // Send strictly the high-DPI PNG image so [ymin, xmin, ymax, xmax] coordinates map 1:1 with crop pixels
  const parts: any[] = [
    {
      inlineData: {
        mimeType: 'image/png',
        data: pagePngB64,
      },
    },
    { text: prompt },
  ];

  const boxSchema = {
    type: Type.ARRAY,
    items: { type: Type.INTEGER },
    description: '[ymin, xmin, ymax, xmax] normalized 0..1000',
  };

  const response = await callGeminiWithKeyPool(
    params.getGeminiClient,
    params.getGeminiClients,
    (ai, modelName) =>
      ai.models.generateContent({
        model: modelName,
        contents: [{ role: 'user', parts }],
        config: {
          temperature: 0.1,
          ...(modelName === GEMINI_PRIMARY_MODEL
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM } }
            : {}),
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            raw_page_text: { type: Type.STRING },
            page_type: { type: Type.STRING },
            is_response_sheet_page: { type: Type.BOOLEAN },
            answer_key_entries: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  question_number_raw: { type: Type.STRING },
                  correct_option: { type: Type.STRING },
                },
                required: ['question_number_raw', 'correct_option'],
              },
            },
            questions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  question_number_raw: { type: Type.STRING },
                  full_block_box: boxSchema,
                  question_text_box: boxSchema,
                  question_en: { type: Type.STRING },
                  question_hi: { type: Type.STRING },
                  question_text_raw: { type: Type.STRING },
                  detected_language: { type: Type.STRING },
                  has_stem_diagram: { type: Type.BOOLEAN },
                  main_diagram_box: boxSchema,
                  supporting_diagram_boxes: {
                    type: Type.ARRAY,
                    items: boxSchema,
                  },
                  shared_diagram_box: boxSchema,
                  diagram_description: { type: Type.STRING },
                  printed_answer_key: { type: Type.STRING },
                  options: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        option_key: { type: Type.STRING },
                        option_index: { type: Type.INTEGER },
                        text_en: { type: Type.STRING },
                        text_hi: { type: Type.STRING },
                        has_visual_figure: { type: Type.BOOLEAN },
                        option_image_box: boxSchema,
                      },
                      required: ['option_key'],
                    },
                  },
                  response_sheet_evidence: {
                    type: Type.OBJECT,
                    properties: {
                      is_response_sheet: { type: Type.BOOLEAN },
                      chosen_option: { type: Type.STRING },
                      green_tick_option: { type: Type.STRING },
                      red_cross_options: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                      status_label: { type: Type.STRING },
                      evidence_snippet: { type: Type.STRING },
                      confidence: { type: Type.NUMBER },
                    },
                  },
                  explanation_en: { type: Type.STRING },
                  explanation_hi: { type: Type.STRING },
                  subject_name: { type: Type.STRING },
                  topic_name: { type: Type.STRING },
                  difficulty: { type: Type.STRING },
                  confidence_score: { type: Type.NUMBER },
                },
                required: ['question_text_raw', 'options'],
              },
            },
          },
          required: ['is_response_sheet_page', 'questions'],
        },
      },
    }),
    { preferLiteFirst: params.preferLiteModel }
  );

  const parsed = parseJsonSafe(response.text || '{}');
  return normalizeParsedPageResult(parsed, { isCroppedRegion: params.isCroppedRegion });
}

function normalizeParsedPageResult(
  parsed: any,
  opts?: { isCroppedRegion?: boolean }
): PageVisualExtractionResult {
  const rawPageType = String(parsed?.page_type || 'QUESTION_PAGE').toUpperCase();
  const pageType: PdfPageType =
    rawPageType === 'ANSWER_KEY_PAGE' || rawPageType === 'MIXED' || rawPageType === 'COVER'
      ? (rawPageType as PdfPageType)
      : 'QUESTION_PAGE';

  const answerKeyEntries: AnswerKeyEntryExtract[] = [];
  if (Array.isArray(parsed?.answer_key_entries)) {
    for (const ak of parsed.answer_key_entries) {
      const normNum = normalizeQuestionNumKey(ak?.question_number_raw);
      const ans = normalizeOptLetter(ak?.correct_option);
      if (normNum && ans) {
        answerKeyEntries.push({
          question_number_raw: String(ak.question_number_raw).trim(),
          normalized_num: normNum,
          correct_option: ans,
        });
      }
    }
  }

  const rawQuestions = Array.isArray(parsed?.questions) ? parsed.questions : [];
  const questions: VisualQuestionExtract[] = [];

  for (let i = 0; i < rawQuestions.length; i++) {
    const rq = rawQuestions[i] || {};
    const qRawClean = cleanResponseSheetText(String(rq.question_text_raw || rq.question_en || rq.question_hi || ''));
    const qEnClean = cleanResponseSheetText(String(rq.question_en || ''));
    const qHiClean = cleanResponseSheetText(String(rq.question_hi || ''));
    const removedList = new Set([
      ...qRawClean.removedArtifacts,
      ...qEnClean.removedArtifacts,
      ...qHiClean.removedArtifacts,
    ]);

    const hasEn = qEnClean.cleaned.length > 0;
    const hasHi = qHiClean.cleaned.length > 0;
    let detectedLanguage: 'en' | 'hi' | 'bilingual' = 'en';
    let translationStatus: 'NATIVE_BILINGUAL' | 'EN_ONLY' | 'HI_ONLY' = 'EN_ONLY';
    if (hasEn && hasHi) {
      detectedLanguage = 'bilingual';
      translationStatus = 'NATIVE_BILINGUAL';
    } else if (hasHi) {
      detectedLanguage = 'hi';
      translationStatus = 'HI_ONLY';
    } else {
      detectedLanguage = 'en';
      translationStatus = 'EN_ONLY';
    }

    const keys: Array<'A' | 'B' | 'C' | 'D'> = ['A', 'B', 'C', 'D'];
    const rawOpts = Array.isArray(rq.options) ? rq.options : [];
    const options: VisualOptionExtract[] = keys.map((k, idx) => {
      const found =
        rawOpts.find((o: any) => normalizeOptLetter(o?.option_key || o?.option_index) === k) ||
        rawOpts[idx] ||
        {};
      const tEn = cleanResponseSheetText(String(found.text_en || '')).cleaned;
      const tHi = cleanResponseSheetText(String(found.text_hi || '')).cleaned;
      const optBox = clampNormBox(found.option_image_box);
      return {
        option_key: k,
        option_index: (idx + 1) as 1 | 2 | 3 | 4,
        text_en: tEn,
        text_hi: tHi,
        has_visual_figure: Boolean(found.has_visual_figure || optBox),
        option_image_box: optBox,
      };
    });

    const hasExplicitQPrefix = /^(?:Q|Que|Question|प्र|प्रश्न)\b/i.test(
      String(rq.question_number_raw || '').trim()
    );
    const hasVisualOptions = options.some((o) => Boolean(o.option_image_box));
    if (
      isNonQuestionMetadataBlock({
        questionText: qEnClean.cleaned || qHiClean.cleaned || qRawClean.cleaned,
        optionTexts: options.map((o) => o.text_en || o.text_hi),
        hasQuestionPrefix: hasExplicitQPrefix,
        hasVisualOptions,
        isCroppedRegion: opts?.isCroppedRegion,
      })
    ) {
      continue;
    }

    // Guard against coarse/duplicated option boxes where AI accidentally boxed the whole 2x2 grid into multiple options
    for (let a = 0; a < options.length; a++) {
      const boxA = options[a].option_image_box;
      if (!boxA) continue;
      const boxW = boxA[3] - boxA[1];
      const boxH = boxA[2] - boxA[0];
      if (boxW > 650 && boxH > 320) {
        options[a].option_image_box = null;
        continue;
      }
      for (let b = a + 1; b < options.length; b++) {
        const boxB = options[b].option_image_box;
        if (!boxB) continue;
        if (computeBboxIoU(boxA, boxB) > 0.72) {
          options[b].option_image_box = null;
        }
      }
    }

    const evRaw = rq.response_sheet_evidence || {};
    const chosenOpt = normalizeOptLetter(evRaw.chosen_option);
    const greenOpt = normalizeOptLetter(evRaw.green_tick_option);
    const redOpts: Array<'A' | 'B' | 'C' | 'D'> = Array.isArray(evRaw.red_cross_options)
      ? Array.from(
          new Set<'A' | 'B' | 'C' | 'D'>(
            evRaw.red_cross_options
              .map((v: any) => normalizeOptLetter(v))
              .filter((v: string): v is 'A' | 'B' | 'C' | 'D' => Boolean(v))
          )
        )
      : [];

    const supportingBoxes: NormBox1000[] = Array.isArray(rq.supporting_diagram_boxes)
      ? rq.supporting_diagram_boxes
          .map((b: any) => clampNormBox(b))
          .filter((b: NormBox1000 | null): b is NormBox1000 => b !== null)
      : [];

    let mainDiagramBox = clampNormBox(rq.main_diagram_box);
    const sharedDiagramBox = clampNormBox(rq.shared_diagram_box);
    const qTextBox = clampNormBox(rq.question_text_box);
    if (!mainDiagramBox && supportingBoxes.length > 0) {
      mainDiagramBox = supportingBoxes.shift() || null;
    }

    // Reject invalid/garbage AI stem diagram boxes (too tiny, full-page, or mostly identical to text box)
    if (mainDiagramBox) {
      const mw = mainDiagramBox[3] - mainDiagramBox[1];
      const mh = mainDiagramBox[2] - mainDiagramBox[0];
      if (mw < 28 || mh < 24 || (mw > 930 && mh > 840)) {
        mainDiagramBox = null;
      } else if (qTextBox && computeBboxIoU(mainDiagramBox, qTextBox) > 0.65) {
        mainDiagramBox = null;
      }
    }

    // Reject option image boxes that accidentally overlap the main stem diagram or are too tiny/long prose
    if (mainDiagramBox) {
      for (const opt of options) {
        if (!opt.option_image_box) continue;
        const ow = opt.option_image_box[3] - opt.option_image_box[1];
        const oh = opt.option_image_box[2] - opt.option_image_box[0];
        if (ow < 22 || oh < 20 || computeBboxIoU(opt.option_image_box, mainDiagramBox) > 0.45) {
          opt.option_image_box = null;
          opt.has_visual_figure = false;
        }
      }
    }

    const printedKey = normalizeOptLetter(rq.printed_answer_key);
    if (printedKey && rq.question_number_raw) {
      const normNum = normalizeQuestionNumKey(rq.question_number_raw);
      if (normNum && !answerKeyEntries.some((a) => a.normalized_num === normNum)) {
        answerKeyEntries.push({
          question_number_raw: String(rq.question_number_raw).trim(),
          normalized_num: normNum,
          correct_option: printedKey,
        });
      }
    }

    const diffRaw = String(rq.difficulty || 'medium').toLowerCase();
    const difficulty: 'easy' | 'medium' | 'hard' =
      diffRaw === 'easy' || diffRaw === 'hard' ? diffRaw : 'medium';

    questions.push({
      question_number_raw: String(rq.question_number_raw || `Q.${i + 1}`).trim(),
      full_block_box: clampNormBox(rq.full_block_box),
      question_text_box: clampNormBox(rq.question_text_box),
      question_en: qEnClean.cleaned || (!hasHi ? qRawClean.cleaned : ''),
      question_hi: qHiClean.cleaned,
      question_text_raw: qRawClean.cleaned || qEnClean.cleaned || qHiClean.cleaned,
      detected_language: detectedLanguage,
      translation_status: translationStatus,
      has_stem_diagram: Boolean(rq.has_stem_diagram || mainDiagramBox || supportingBoxes.length > 0 || sharedDiagramBox),
      main_diagram_box: mainDiagramBox,
      supporting_diagram_boxes: supportingBoxes,
      shared_diagram_box: sharedDiagramBox,
      diagram_description: String(rq.diagram_description || '').trim(),
      options,
      printed_answer_key: printedKey,
      response_sheet_evidence: {
        is_response_sheet: Boolean(evRaw.is_response_sheet ?? parsed?.is_response_sheet_page),
        chosen_option: chosenOpt,
        green_tick_option: greenOpt,
        red_cross_options: redOpts,
        status_label: String(evRaw.status_label || '').trim(),
        evidence_snippet: String(evRaw.evidence_snippet || '').trim(),
        confidence: Number.isFinite(Number(evRaw.confidence))
          ? Math.max(0, Math.min(1, Number(evRaw.confidence)))
          : greenOpt
          ? 0.85
          : 0.5,
      },
      explanation_en: String(rq.explanation_en || '').trim(),
      explanation_hi: String(rq.explanation_hi || '').trim(),
      subject_name: String(rq.subject_name || '').trim(),
      topic_name: String(rq.topic_name || '').trim(),
      difficulty,
      cleaning_notes:
        removedList.size > 0
          ? `Cleaned: ${Array.from(removedList).join(', ')}`
          : evRaw.is_response_sheet
          ? 'Response-sheet layout separated from student question'
          : '',
      confidence_score: Number.isFinite(Number(rq.confidence_score))
        ? Math.max(0, Math.min(1, Number(rq.confidence_score)))
        : 0.85,
      raw_json: JSON.stringify(rq),
    });
  }

  return {
    raw_page_text: String(parsed?.raw_page_text || '').trim(),
    page_type: pageType,
    is_response_sheet_page: Boolean(parsed?.is_response_sheet_page),
    answer_key_entries: answerKeyEntries,
    questions,
  };
}

/**
 * Extracts 2-5 PDF pages in ONE Gemini multimodal call using lightweight resized PNGs
 * while mapping 0..1000 bounding boxes directly back to each page's high-DPI PNG.
 * Cuts API RPD consumption by 3-5x on Free Tier!
 */
export async function extractVisualQuestionsFromPageBatch(params: {
  getGeminiClient: () => GoogleGenAI | null;
  getGeminiClients?: () => GoogleGenAI[];
  pages: Array<{ pageNumber: number; pageImagePath: string }>;
  originalFilename: string;
  examNameHint?: string | null;
}): Promise<Map<number, PageVisualExtractionResult>> {
  const resultMap = new Map<number, PageVisualExtractionResult>();
  if (!params.pages.length) return resultMap;

  if (params.pages.length === 1) {
    const p = params.pages[0];
    const single = await extractVisualQuestionsFromPage({
      getGeminiClient: params.getGeminiClient,
      getGeminiClients: params.getGeminiClients,
      pageImagePath: p.pageImagePath,
      pageNumber: p.pageNumber,
      originalFilename: params.originalFilename,
      examNameHint: params.examNameHint,
      preferLiteModel: true,
    });
    resultMap.set(p.pageNumber, single);
    return resultMap;
  }

  const parts: any[] = [];
  for (const pg of params.pages) {
    const compactPng = await sharp(pg.pageImagePath)
      .resize({ width: 1450, withoutEnlargement: true })
      .png({ compressionLevel: 4 })
      .toBuffer();
    parts.push({ text: `=== PAGE ${pg.pageNumber} START ===` });
    parts.push({
      inlineData: {
        mimeType: 'image/png',
        data: compactPng.toString('base64'),
      },
    });
  }

  const pageNumbersList = params.pages.map((p) => p.pageNumber).join(', ');
  const prompt = `You are the BDC CBT Multi-Page Batch Visual PDF Extractor.
You are inspecting ${params.pages.length} consecutive pages (Page numbers: ${pageNumbersList}) from "${params.originalFilename}" (Exam hint: ${params.examNameHint || 'Auto-detect'}).

CRITICAL RULES:
1. Return one entry inside "pages" for EACH page number provided (${pageNumbersList}). Set "page_number" accurately.
2. Coordinates [ymin, xmin, ymax, xmax] for every question on Page N MUST be normalized 0..1000 strictly relative to Page N's own image.
3. **ONE OBJECT PER QUESTION (NEVER MERGE!)**: If Page N contains 2, 3, or more questions (e.g. Q.1, Q.2, Q.3), extract EVERY SINGLE QUESTION as its own separate object inside "questions" with exact printed "question_number_raw" (e.g. "Q.1", "Q.2", "Q.3") and tight per-question "full_block_box" (NEVER stretch one question's box across the whole page!).
4. **IGNORE METADATA / ROLL NO / INSTRUCTIONS**: NEVER extract Page-1 Candidate Info / Roll No / Participant ID / Registration No / Test Center / Test Date / Shift tables, Section banners ("Section : ..."), or General Instructions as a question or crop them into "full_block_box". Skip headers and start ONLY at actual MCQ questions.
5. Preserve column-by-column reading order (Col 1 top-to-bottom, then Col 2).
6. Set "has_stem_diagram": true and exact "main_diagram_box" whenever the question stem has a diagram/figure/chart/matrix EVEN IF options A-D also contain images.
7. For image options A-D, return separate tight non-overlapping "option_image_box" boxes excluding ✓/✗/1./2. markers.
8. Clean SSC/TCS artifacts ("Chosen Option", "Question ID", "Status", ✓, ✗) from question/option text; put response-sheet Chosen/GreenTick/RedCross evidence inside "response_sheet_evidence". Never put Chosen Option into "printed_answer_key".
9. Put English in "question_en"/"text_en" and Hindi in "question_hi"/"text_hi". Return clean JSON.`;
  parts.push({ text: prompt });

  const boxSchema = {
    type: Type.ARRAY,
    items: { type: Type.INTEGER },
  };

  const response = await callGeminiWithKeyPool(
    params.getGeminiClient,
    params.getGeminiClients,
    (ai, modelName) =>
      ai.models.generateContent({
        model: modelName,
        contents: [{ role: 'user', parts }],
        config: {
          ...(modelName === GEMINI_PRIMARY_MODEL
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              pages: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    page_number: { type: Type.INTEGER },
                    raw_page_text: { type: Type.STRING },
                    page_type: { type: Type.STRING },
                    is_response_sheet_page: { type: Type.BOOLEAN },
                    answer_key_entries: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          question_number_raw: { type: Type.STRING },
                          correct_option: { type: Type.STRING },
                        },
                        required: ['question_number_raw', 'correct_option'],
                      },
                    },
                    questions: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          question_number_raw: { type: Type.STRING },
                          full_block_box: boxSchema,
                          question_text_box: boxSchema,
                          question_en: { type: Type.STRING },
                          question_hi: { type: Type.STRING },
                          question_text_raw: { type: Type.STRING },
                          detected_language: { type: Type.STRING },
                          has_stem_diagram: { type: Type.BOOLEAN },
                          main_diagram_box: boxSchema,
                          supporting_diagram_boxes: { type: Type.ARRAY, items: boxSchema },
                          shared_diagram_box: boxSchema,
                          diagram_description: { type: Type.STRING },
                          printed_answer_key: { type: Type.STRING },
                          options: {
                            type: Type.ARRAY,
                            items: {
                              type: Type.OBJECT,
                              properties: {
                                option_key: { type: Type.STRING },
                                option_index: { type: Type.INTEGER },
                                text_en: { type: Type.STRING },
                                text_hi: { type: Type.STRING },
                                has_visual_figure: { type: Type.BOOLEAN },
                                option_image_box: boxSchema,
                              },
                              required: ['option_key'],
                            },
                          },
                          response_sheet_evidence: {
                            type: Type.OBJECT,
                            properties: {
                              is_response_sheet: { type: Type.BOOLEAN },
                              chosen_option: { type: Type.STRING },
                              green_tick_option: { type: Type.STRING },
                              red_cross_options: { type: Type.ARRAY, items: { type: Type.STRING } },
                              status_label: { type: Type.STRING },
                              evidence_snippet: { type: Type.STRING },
                              confidence: { type: Type.NUMBER },
                            },
                          },
                          explanation_en: { type: Type.STRING },
                          explanation_hi: { type: Type.STRING },
                          subject_name: { type: Type.STRING },
                          topic_name: { type: Type.STRING },
                          difficulty: { type: Type.STRING },
                          confidence_score: { type: Type.NUMBER },
                        },
                        required: ['question_text_raw', 'options'],
                      },
                    },
                  },
                  required: ['page_number', 'is_response_sheet_page', 'questions'],
                },
              },
            },
            required: ['pages'],
          },
        },
      }),
    { preferLiteFirst: true }
  );

  const parsed = parseJsonSafe(response.text || '{}');
  const rawPages = Array.isArray(parsed?.pages) ? parsed.pages : [];
  for (const rp of rawPages) {
    const pNum = Number(rp?.page_number || 0);
    if (pNum > 0) {
      resultMap.set(pNum, normalizeParsedPageResult(rp));
    }
  }
  return resultMap;
}

export async function repairVisualQuestionWithAI(params: {
  getGeminiClient: () => GoogleGenAI | null;
  getGeminiClients?: () => GoogleGenAI[];
  pageImagePath?: string | null;
  blockImagePath?: string | null;
  questionNumberRaw?: string | null;
  currentQuestionEn?: string | null;
  currentQuestionHi?: string | null;
  currentOptions: Array<{ option_key: string; text_en?: string; text_hi?: string; has_image?: boolean | number }>;
  examNameHint?: string | null;
}): Promise<{
  question_en: string;
  question_hi: string;
  options: Record<'A' | 'B' | 'C' | 'D', { text_en: string; text_hi: string }>;
  explanation_en: string;
  explanation_hi: string;
  subject_name: string;
  topic_name: string;
  difficulty: 'easy' | 'medium' | 'hard';
  main_diagram_box: NormBox1000 | null;
  shared_diagram_box: NormBox1000 | null;
  option_image_boxes: Partial<Record<'A' | 'B' | 'C' | 'D', NormBox1000>>;
  printed_answer_key: 'A' | 'B' | 'C' | 'D' | '';
  repair_notes: string;
}> {

  const parts: any[] = [];
  if (params.blockImagePath && fs.existsSync(params.blockImagePath)) {
    parts.push({
      inlineData: {
        mimeType: 'image/png',
        data: fs.readFileSync(params.blockImagePath).toString('base64'),
      },
    });
  }
  if (params.pageImagePath && fs.existsSync(params.pageImagePath)) {
    parts.push({
      inlineData: {
        mimeType: 'image/png',
        data: fs.readFileSync(params.pageImagePath).toString('base64'),
      },
    });
  }

  const prompt = `You are repairing & deeply fixing ONE competitive exam MCQ extracted from "${params.examNameHint || 'Exam PDF'}" (${params.questionNumberRaw || 'Question'}).
Compare the provided question-block crop and FULL PAGE PNG IMAGE carefully against the current OCR draft:
Current Question EN: ${params.currentQuestionEn || '(empty)'}
Current Question HI: ${params.currentQuestionHi || '(empty)'}
Current Options: ${JSON.stringify(params.currentOptions)}

REPAIR TASKS:
1. Fix any broken multi-column text, truncated words, garbled OCR Hindi/English characters, dropped lines, or mangled math/chemistry formulas (use clean Unicode like x², H₂SO₄, √, 3/4, θ, →).
2. If Assertion-Reason, Statement I/II, or Match List-I / List-II rows got mixed into options or squashed into one line, restore clean newlines (\\n) in "question_en" / "question_hi" and ensure "options" A-D contain ONLY the 4 true answer choices (strip leading 1./A./(क)/✓/✗).
3. ALWAYS ensure BOTH "question_en" AND "question_hi" and ALL text options in English + Hindi are populated! If the PDF only printed one language, faithfully translate into the missing language (Devanagari Hindi or English) while keeping math symbols/numbers intact.
4. Keep "text_en"/"text_hi" empty strings for options that are pure visual images (do not invent fake text for image options).
5. DIAGRAM & PICTURE CROP CORRECTION (0..1000 coordinates relative strictly to the FULL PAGE PNG IMAGE):
   - If this question has a stem diagram/chart/table (or its current diagram crop is clipped or wrong), return precise "main_diagram_box": [ymin, xmin, ymax, xmax] tightly around ONLY the figure + labels (never including question text or A-D options).
   - If a shared DI chart/passage figure belongs to this question, return "shared_diagram_box": [ymin, xmin, ymax, xmax].
   - If options A, B, C, D contain visual figures/pictures (or were cropped wrong), return individual tight non-overlapping sub-boxes inside "option_image_boxes": { "option_a_box": [...], "option_b_box": [...], "option_c_box": [...], "option_d_box": [...] } excluding any ✓/✗/(a)/1. marker.
6. Set "printed_answer_key" ONLY if an official printed answer ("Ans. B" / green tick ✓) is explicitly visible; NEVER guess or use student "Chosen Option".
7. Fill accurate "subject_name", "topic_name", "difficulty", and concise "explanation_en"/"explanation_hi".`;

  parts.push({ text: prompt });

  const boxSchema = {
    type: Type.ARRAY,
    items: { type: Type.INTEGER },
  };

  const response = await callGeminiWithKeyPool(
    params.getGeminiClient,
    params.getGeminiClients,
    (ai, modelName) =>
      ai.models.generateContent({
        model: modelName,
        contents: [{ role: 'user', parts }],
        config: {
          ...(modelName === GEMINI_PRIMARY_MODEL
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH } }
            : {}),
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            question_en: { type: Type.STRING },
            question_hi: { type: Type.STRING },
            options: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  option_key: { type: Type.STRING },
                  text_en: { type: Type.STRING },
                  text_hi: { type: Type.STRING },
                },
                required: ['option_key'],
              },
            },
            explanation_en: { type: Type.STRING },
            explanation_hi: { type: Type.STRING },
            subject_name: { type: Type.STRING },
            topic_name: { type: Type.STRING },
            difficulty: { type: Type.STRING },
            main_diagram_box: boxSchema,
            shared_diagram_box: boxSchema,
            option_image_boxes: {
              type: Type.OBJECT,
              properties: {
                option_a_box: boxSchema,
                option_b_box: boxSchema,
                option_c_box: boxSchema,
                option_d_box: boxSchema,
              },
            },
            printed_answer_key: { type: Type.STRING },
            repair_notes: { type: Type.STRING },
          },
          required: ['question_en', 'options'],
        },
      },
    })
  );

  const parsed = parseJsonSafe(response.text || '{}');
  const qEn = cleanResponseSheetText(String(parsed.question_en || params.currentQuestionEn || '')).cleaned;
  const qHi = cleanResponseSheetText(String(parsed.question_hi || params.currentQuestionHi || '')).cleaned;
  const outOpts: Record<'A' | 'B' | 'C' | 'D', { text_en: string; text_hi: string }> = {
    A: { text_en: '', text_hi: '' },
    B: { text_en: '', text_hi: '' },
    C: { text_en: '', text_hi: '' },
    D: { text_en: '', text_hi: '' },
  };
  const rawOpts = Array.isArray(parsed.options) ? parsed.options : [];
  for (const k of ['A', 'B', 'C', 'D'] as const) {
    const found = rawOpts.find((o: any) => normalizeOptLetter(o?.option_key) === k);
    const cur = params.currentOptions.find((o) => o.option_key === k);
    outOpts[k] = {
      text_en: cleanResponseSheetText(String(found?.text_en ?? cur?.text_en ?? '')).cleaned,
      text_hi: cleanResponseSheetText(String(found?.text_hi ?? cur?.text_hi ?? '')).cleaned,
    };
  }
  const diffRaw = String(parsed.difficulty || 'medium').toLowerCase();
  const difficulty: 'easy' | 'medium' | 'hard' =
    diffRaw === 'easy' || diffRaw === 'hard' ? diffRaw : 'medium';

  const optBoxesRaw = parsed.option_image_boxes || {};
  const optionImageBoxes: Partial<Record<'A' | 'B' | 'C' | 'D', NormBox1000>> = {};
  const boxMap: Array<['A' | 'B' | 'C' | 'D', any]> = [
    ['A', optBoxesRaw.option_a_box],
    ['B', optBoxesRaw.option_b_box],
    ['C', optBoxesRaw.option_c_box],
    ['D', optBoxesRaw.option_d_box],
  ];
  for (const [k, rawB] of boxMap) {
    const c = clampNormBox(rawB);
    if (c) optionImageBoxes[k] = c;
  }

  return {
    question_en: qEn,
    question_hi: qHi,
    options: outOpts,
    explanation_en: String(parsed.explanation_en || '').trim(),
    explanation_hi: String(parsed.explanation_hi || '').trim(),
    subject_name: String(parsed.subject_name || '').trim(),
    topic_name: String(parsed.topic_name || '').trim(),
    difficulty,
    main_diagram_box: clampNormBox(parsed.main_diagram_box),
    shared_diagram_box: clampNormBox(parsed.shared_diagram_box),
    option_image_boxes: optionImageBoxes,
    printed_answer_key: normalizeOptLetter(parsed.printed_answer_key),
    repair_notes: String(parsed.repair_notes || 'AI Deep Fix applied').trim(),
  };
}

export interface BatchTranslationInputItem {
  id: string;
  need_hi: boolean;
  need_en: boolean;
  question_en: string;
  question_hi: string;
  option_a_en: string;
  option_a_hi: string;
  option_b_en: string;
  option_b_hi: string;
  option_c_en: string;
  option_c_hi: string;
  option_d_en: string;
  option_d_hi: string;
  explanation_en: string;
  explanation_hi: string;
}

export interface BatchTranslationOutputItem {
  id: string;
  question_en: string;
  question_hi: string;
  option_a_en: string;
  option_a_hi: string;
  option_b_en: string;
  option_b_hi: string;
  option_c_en: string;
  option_c_hi: string;
  option_d_en: string;
  option_d_hi: string;
  explanation_en: string;
  explanation_hi: string;
}

/**
 * Translates missing Hindi or English text across multiple extracted questions in ONE
 * fast structured Gemini call, leaving already-bilingual fields and image-only options untouched.
 */
export async function batchTranslatePageQuestions(params: {
  getGeminiClient: () => GoogleGenAI | null;
  getGeminiClients?: () => GoogleGenAI[];
  items: BatchTranslationInputItem[];
}): Promise<Map<string, BatchTranslationOutputItem>> {
  const resultMap = new Map<string, BatchTranslationOutputItem>();
  if (!params.items.length) return resultMap;

  const clients = resolveClientsList(params.getGeminiClient, params.getGeminiClients);
  if (clients.length === 0 || isGeminiQuotaRateLimited(clients.length)) return resultMap;

  const CHUNK_SIZE = 20;
  for (let i = 0; i < params.items.length; i += CHUNK_SIZE) {
    const batch = params.items.slice(i, i + CHUNK_SIZE);
    const payload = batch.map((it) => ({
      id: it.id,
      translate_to: it.need_hi && it.need_en ? 'both' : it.need_hi ? 'hi' : 'en',
      question_en: it.question_en,
      question_hi: it.question_hi,
      option_a_en: it.option_a_en,
      option_a_hi: it.option_a_hi,
      option_b_en: it.option_b_en,
      option_b_hi: it.option_b_hi,
      option_c_en: it.option_c_en,
      option_c_hi: it.option_c_hi,
      option_d_en: it.option_d_en,
      option_d_hi: it.option_d_hi,
      explanation_en: it.explanation_en,
      explanation_hi: it.explanation_hi,
    }));

    const prompt = `You are a competitive exam bilingual translator (English <-> pure Devanagari Hindi).
For each MCQ item below:
- If translate_to is "hi", keep existing non-empty "*_en" fields untouched and translate every missing "*_hi" field accurately into clean Hindi (Devanagari script).
- If translate_to is "en", keep existing non-empty "*_hi" fields untouched and translate every missing "*_en" field accurately into clean English.
- If translate_to is "both", fill any empty "*_en" or "*_hi" field from the non-empty counterpart.
- Preserve ALL mathematical formulas, numbers, symbols (x², √, θ, π, H₂SO₄, →), variable letters (X, Y, A, B), units, blanks, and intentional newlines (\\n) verbatim.
- If an option has empty source text in both languages (e.g. an image-only option), keep both "*_en" and "*_hi" as empty strings "".

Items:
${JSON.stringify(payload)}`;

    try {
      const response = await callGeminiWithKeyPool(
        params.getGeminiClient,
        params.getGeminiClients,
        (ai, modelName) =>
          ai.models.generateContent({
            model: modelName,
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            config: {
              ...(modelName === GEMINI_PRIMARY_MODEL
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      id: { type: Type.STRING },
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
                      explanation_en: { type: Type.STRING },
                      explanation_hi: { type: Type.STRING },
                    },
                    required: ['id'],
                  },
                },
              },
              required: ['items'],
            },
          },
        })
      );

      const parsed = parseJsonSafe(response.text || '{}');
      const outItems = Array.isArray(parsed?.items) ? parsed.items : [];
      for (const row of outItems) {
        const id = String(row?.id || '').trim();
        if (!id) continue;
        resultMap.set(id, {
          id,
          question_en: String(row.question_en || '').trim(),
          question_hi: String(row.question_hi || '').trim(),
          option_a_en: String(row.option_a_en || '').trim(),
          option_a_hi: String(row.option_a_hi || '').trim(),
          option_b_en: String(row.option_b_en || '').trim(),
          option_b_hi: String(row.option_b_hi || '').trim(),
          option_c_en: String(row.option_c_en || '').trim(),
          option_c_hi: String(row.option_c_hi || '').trim(),
          option_d_en: String(row.option_d_en || '').trim(),
          option_d_hi: String(row.option_d_hi || '').trim(),
          explanation_en: String(row.explanation_en || '').trim(),
          explanation_hi: String(row.explanation_hi || '').trim(),
        });
      }
    } catch {
      // If a batch chunk fails transiently, skip silently so extraction never aborts
    }
  }

  return resultMap;
}

export async function translateBilingualQuestionFields(params: {
  getGeminiClient: () => GoogleGenAI | null;
  getGeminiClients?: () => GoogleGenAI[];
  targetLang: 'hi' | 'en';
  questionText: string;
  options: Array<{ key: string; text: string }>;
  explanation?: string;
}): Promise<{
  question: string;
  options: Record<string, string>;
  explanation: string;
}> {
  const targetName = params.targetLang === 'hi' ? 'Hindi (Devanagari script)' : 'English';
  const prompt = `Translate the following competitive exam MCQ faithfully into ${targetName}.
Preserve all mathematical numbers, formulas, symbols, variable letters (X, Y, A, B), units, newlines, and blanks verbatim. Do NOT translate image-empty options (keep empty strings empty).

Question: ${params.questionText}
Options: ${JSON.stringify(params.options)}
Explanation: ${params.explanation || ''}`;

  const response = await callGeminiWithKeyPool(
    params.getGeminiClient,
    params.getGeminiClients,
    (ai, modelName) =>
      ai.models.generateContent({
        model: modelName,
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              question: { type: Type.STRING },
              option_a: { type: Type.STRING },
              option_b: { type: Type.STRING },
              option_c: { type: Type.STRING },
              option_d: { type: Type.STRING },
              explanation: { type: Type.STRING },
            },
            required: ['question'],
          },
        },
      }),
    { preferLiteFirst: true }
  );

  const parsed = parseJsonSafe(response.text || '{}');
  return {
    question: String(parsed.question || '').trim(),
    options: {
      A: String(parsed.option_a || '').trim(),
      B: String(parsed.option_b || '').trim(),
      C: String(parsed.option_c || '').trim(),
      D: String(parsed.option_d || '').trim(),
    },
    explanation: String(parsed.explanation || '').trim(),
  };
}

export async function generateCleanDiagramSvgFromCrop(params: {
  getGeminiClient: () => GoogleGenAI | null;
  getGeminiClients?: () => GoogleGenAI[];
  cropImagePath: string;
  diagramDescription?: string;
}): Promise<string> {
  const b64 = fs.readFileSync(params.cropImagePath).toString('base64');
  const prompt = `Reconstruct this exam diagram/figure as a crisp, clean black-and-white vector SVG for a digital CBT screen.
Context: ${params.diagramDescription || 'Competitive exam diagram/figure'}
STRICT RULES:
1. Return ONLY raw valid <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">...</svg> markup (no markdown fences, no scripts).
2. Replicate EVERY line segment, vertex, angle, dot, dice face, dashed fold line, letter label, or symbol faithfully. Do NOT alter geometry counts or invent random shapes.
3. Strip any green checkmark, red cross, or scan noise. White background (#ffffff) or transparent with crisp black strokes (#111827).`;

  const response = await callGeminiWithKeyPool(
    params.getGeminiClient,
    params.getGeminiClients,
    (ai, modelName) =>
      ai.models.generateContent({
        model: modelName,
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: { mimeType: 'image/png', data: b64 } },
              { text: prompt },
            ],
          },
        ],
      }),
    { preferLiteFirst: true }
  );

  const raw = String(response.text || '').trim();
  const match = raw.match(/<svg[\s\S]*<\/svg>/i);
  if (!match) {
    throw new Error('AI did not return valid SVG markup for diagram reconstruction.');
  }
  const cleanSvg = match[0]
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  return cleanSvg;
}
