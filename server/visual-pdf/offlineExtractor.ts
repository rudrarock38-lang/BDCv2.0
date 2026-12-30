import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { createWorker, type Worker } from 'tesseract.js';
import { clampNormBox, type NormBox1000 } from './imageCropper.js';
import {
  cleanResponseSheetText,
  isNonQuestionMetadataBlock,
  normalizeOptLetter,
  normalizeQuestionNumKey,
  type AnswerKeyEntryExtract,
  type PageVisualExtractionResult,
  type PdfPageType,
  type VisualOptionExtract,
  type VisualQuestionExtract,
} from './visionExtractor.js';

interface OcrLineItem {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  confidence: number;
}

interface ColorMarkCluster {
  cx: number;
  cy: number;
  count: number;
  kind: 'green' | 'red';
}

let ocrWorkerPromise: Promise<Worker> | null = null;
let ocrWorkerLangKey = '';
let ocrMutex: Promise<void> = Promise.resolve();

async function withOcrLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = ocrMutex;
  let release!: () => void;
  ocrMutex = new Promise<void>((res) => {
    release = res;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function getOcrWorker(dataDir: string, langs = 'eng'): Promise<Worker> {
  const tessCacheDir = path.join(dataDir, 'tessdata');
  if (!fs.existsSync(tessCacheDir)) {
    fs.mkdirSync(tessCacheDir, { recursive: true });
  }
  if (ocrWorkerPromise && ocrWorkerLangKey === langs) {
    return ocrWorkerPromise;
  }
  if (ocrWorkerPromise) {
    try {
      const old = await ocrWorkerPromise;
      await old.terminate();
    } catch {
      // ignore terminate error
    }
    ocrWorkerPromise = null;
  }
  ocrWorkerLangKey = langs;
  ocrWorkerPromise = createWorker(langs, 1, {
    cachePath: tessCacheDir,
    logger: () => {
      // suppress verbose progress logs
    },
  });
  return ocrWorkerPromise;
}

function toNormBox(
  yminPx: number,
  xminPx: number,
  ymaxPx: number,
  xmaxPx: number,
  width: number,
  height: number
): NormBox1000 | null {
  if (width <= 0 || height <= 0) return null;
  return clampNormBox([
    Math.round((yminPx / height) * 1000),
    Math.round((xminPx / width) * 1000),
    Math.round((ymaxPx / height) * 1000),
    Math.round((xmaxPx / width) * 1000),
  ]);
}

function inferSubjectFromText(text: string): string {
  const s = text.toLowerCase();
  if (
    /\b(triangle|circle|chord|radius|diameter|sin|cos|tan|cot|sec|cosec|algebra|polynomial|ratio|percentage|profit|loss|compound interest|simple interest|average|lcm|hcf|remainder|speed|distance|area|volume|perimeter)\b/.test(
      s
    )
  ) {
    return 'Quantitative Aptitude';
  }
  if (
    /\b(synonym|antonym|idiom|phrase|spelling|correctly spelt|grammatical error|active voice|passive voice|indirect speech|direct speech|cloze|one word substitution|fill in the blank|meaning of the given idiom)\b/.test(
      s
    )
  ) {
    return 'English Comprehension';
  }
  if (
    /\b(mirror|water image|paper.*fold|unfolded|embedded|dice|cube|syllogism|venn diagram|coding|decoding|analogy|odd one out|figure series|number series|paternal|maternal|grandfather|grandson|brother of|sister of|father of)\b/.test(
      s
    )
  ) {
    return 'General Intelligence & Reasoning';
  }
  return 'General Awareness';
}

function detectColorMarksAndHorizontalBorders(
  raw: Buffer,
  width: number,
  height: number,
  channels: number
): {
  greenMarks: ColorMarkCluster[];
  redMarks: ColorMarkCluster[];
} {
  const greenPoints: Array<{ x: number; y: number }> = [];
  const redPoints: Array<{ x: number; y: number }> = [];

  const step = 2;
  const xMin = Math.max(8, Math.floor(width * 0.04));
  const xMax = Math.min(width - 8, Math.ceil(width * 0.78));
  for (let y = Math.floor(height * 0.04); y < Math.floor(height * 0.94); y += step) {
    for (let x = xMin; x < xMax; x += step) {
      // Skip middle prose zone in 1-col or right prose zone in 2-col where ticks never live
      if (x > width * 0.34 && x < width * 0.48) continue;
      const idx = (y * width + x) * channels;
      const r = raw[idx];
      const g = raw[idx + 1];
      const b = raw[idx + 2];

      // Vivid SSC/TCS green tick & dark green option numeral
      if (g - r > 32 && g - b > 26 && g > 75) {
        greenPoints.push({ x, y });
      } else if (r - g > 50 && r - b > 42 && r > 95) {
        // Vivid SSC/TCS red cross & dark red option numeral (filters out faint warm anti-aliasing)
        redPoints.push({ x, y });
      }
    }
  }

  const mergeDistX = Math.max(60, Math.round(width * 0.032));
  const mergeDistY = Math.max(28, Math.round(height * 0.0125));

  const clusterPoints = (
    pts: Array<{ x: number; y: number }>,
    kind: 'green' | 'red'
  ): ColorMarkCluster[] => {
    const clusters: ColorMarkCluster[] = [];
    for (const pt of pts) {
      const existing = clusters.find(
        (c) => Math.abs(c.cx - pt.x) < mergeDistX && Math.abs(c.cy - pt.y) < mergeDistY
      );
      if (existing) {
        existing.cx = Math.round((existing.cx * existing.count + pt.x) / (existing.count + 1));
        existing.cy = Math.round((existing.cy * existing.count + pt.y) / (existing.count + 1));
        existing.count++;
      } else {
        clusters.push({ cx: pt.x, cy: pt.y, count: 1, kind });
      }
    }
    return clusters.filter((c) => c.count >= 6);
  };

  return {
    greenMarks: clusterPoints(greenPoints, 'green'),
    redMarks: clusterPoints(redPoints, 'red'),
  };
}

/**
 * Finds tight dark-ink bounding boxes within a vertical band [yminPx..ymaxPx] and horizontal band [xminPx..xmaxPx].
 */
function findInkRectInRegion(
  raw: Buffer,
  width: number,
  height: number,
  channels: number,
  yminPx: number,
  xminPx: number,
  ymaxPx: number,
  xmaxPx: number
): { ymin: number; xmin: number; ymax: number; xmax: number; darkPixels: number } | null {
  const y0 = Math.max(0, Math.floor(yminPx));
  const y1 = Math.min(height - 1, Math.ceil(ymaxPx));
  const x0 = Math.max(0, Math.floor(xminPx));
  const x1 = Math.min(width - 1, Math.ceil(xmaxPx));
  if (y1 - y0 < 20 || x1 - x0 < 20) return null;

  let minY = y1;
  let minX = x1;
  let maxY = y0;
  let maxX = x0;
  let darkPixels = 0;

  for (let y = y0; y <= y1; y += 2) {
    for (let x = x0; x <= x1; x += 2) {
      const idx = (y * width + x) * channels;
      const lum = (raw[idx] + raw[idx + 1] + raw[idx + 2]) / 3;
      if (lum < 150) {
        darkPixels++;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }

  if (darkPixels < 25 || maxY - minY < 24 || maxX - minX < 24) {
    return null;
  }

  return {
    ymin: Math.max(0, minY - 8),
    xmin: Math.max(0, minX - 8),
    ymax: Math.min(height, maxY + 8),
    xmax: Math.min(width, maxX + 8),
    darkPixels,
  };
}

/**
 * Validates that a candidate ink rectangle is likely a real diagram/figure rather than
 * a horizontal rule/divider, a stray text word, watermark speck, or full-column prose line.
 */
function isLikelyRealDiagramRect(
  rect: { ymin: number; xmin: number; ymax: number; xmax: number; darkPixels: number },
  colWidth: number,
  pageHeight: number
): boolean {
  const rw = rect.xmax - rect.xmin;
  const rh = rect.ymax - rect.ymin;
  if (rw < 48 || rh < 44) return false;
  // Reject thin horizontal divider lines / underlines / page borders
  const aspect = rw / Math.max(1, rh);
  if (aspect > 6.5 && rh < pageHeight * 0.045) return false;
  // Reject razor-thin vertical column dividers
  if (aspect < 0.14 && rw < colWidth * 0.08) return false;
  // Compute sampled ink density (step=2 => area / 4 sample points)
  const sampleArea = Math.max(1, (rw * rh) / 4);
  const density = rect.darkPixels / sampleArea;
  // Reject nearly-blank boxes (faint watermarks/noise specks) and solid black bars
  if (density < 0.015 || density > 0.85) return false;
  // Reject tiny single-word/page-number specks
  if (rect.darkPixels < 90) return false;
  return true;
}

function extractPrintedAnswerKeysFromText(text: string): AnswerKeyEntryExtract[] {
  const entries: AnswerKeyEntryExtract[] = [];
  const seen = new Set<string>();
  const re =
    /(?:^|[\s|,;])(?:Q\.?\s*)?(\d{1,3})\s*[\.\)\:\-]\s*\(?([A-Da-d1-4])\)?(?=\s|$|[,;|])/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const rawNum = m[1];
    const opt = normalizeOptLetter(m[2]);
    const normNum = normalizeQuestionNumKey(rawNum);
    if (!opt || !normNum || seen.has(normNum)) continue;
    seen.add(normNum);
    entries.push({
      question_number_raw: rawNum,
      normalized_num: normNum,
      correct_option: opt,
    });
  }
  return entries;
}

function isReadableProseLine(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  const alphaWords = clean.match(/[a-zA-Z\u0900-\u097F]{2,}/g) || [];
  if (alphaWords.length >= 2) return true;
  if (/[=+×÷*/√^]/.test(clean) && clean.length >= 6) return true;
  if (clean.length <= 16 && /^[\[\]\\\/|()0-9\s.,:;“”"'oO\-]+$/.test(clean)) return false;
  return clean.length >= 16 && alphaWords.length >= 1;
}

function cleanOcrOptionText(raw: string): string {
  let s = String(raw || '').trim();
  s = s.replace(/^(?:Ans\.?\s*[:\-]?\s*)/i, '').trim();
  // Strip explicit tick/cross glyphs + option label like "✓ (1)", "✗ 2.", "(a)", "(क)", "A)"
  s = s.replace(/^(?:[✓✔✗✘❌✅☑×*]{1,2}\s*)?(?:[\(\[]?(?:[1-4A-Da-d]|[अकबखसगदघ])[\)\.\:]\s+)/, '').trim();
  // Strip ONLY unmistakable OCR tick/cross + digit combos (e.g. "X1 ", "V2 ", "✓3 ") — NEVER strip real English words like Value, Vitamin, King!
  s = s.replace(/^(?:[✗✘✓✔☑❌×]|(?:[XVxKv]\s*[1-4][\.\)]?))\s+(?=\S)/, '').trim();
  return cleanResponseSheetText(s).cleaned;
}

function isPageHeaderOrCandidateMetaLine(text: string): boolean {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  if (
    /^(?:staff\s*selection|railway\s*recruitment|ibps|upsc|ssc\b|rrb\b|tcs\s*ion|digialm|https?:\/\/|printed\s*on)/i.test(
      clean
    )
  ) {
    return true;
  }
  if (
    /^(?:participant\s*(?:id|name)|candidate\s*(?:id|name)|roll\s*(?:no\.?|number)|registration\s*(?:no\.?|number)|reg\.?\s*no\.?|application\s*(?:no\.?|id)|hall\s*ticket|admit\s*card|user\s*id|student\s*name|father'?s\s*name|mother'?s\s*name|date\s*of\s*birth|dob\s*[:\-]|अनुक्रमांक|परीक्षार्थी\s*का\s*नाम)/i.test(
      clean
    )
  ) {
    return true;
  }
  if (
    /^(?:test\s*cent(?:er|re)|exam\s*cent(?:er|re)|venue|test\s*date|test\s*time|exam\s*date|exam\s*time|exam\s*name|shift\s*[:\-]|reporting\s*time|gate\s*closing|subject\s*[:\-]|section\s*[:\-]|part\s*[-–:]|module\s*[:\-]|paper\s*code|booklet\s*(?:series|code)|set\s*[:\-]|maximum\s*marks|total\s*(?:marks|questions|time)|time\s*allowed|duration\s*[:\-])/i.test(
      clean
    )
  ) {
    return true;
  }
  if (
    /^(?:general\s*instructions?|important\s*instructions?|instructions?\s*(?:to|for)\s*candidates?|read\s+the\s+following\s+instructions|सामान्य\s*निर्देश|महत्वपूर्ण\s*निर्देश)/i.test(
      clean
    )
  ) {
    return true;
  }
  if (
    /\b(?:participant\s*id|participant\s*name|candidate\s*name|roll\s*number|roll\s*no\.?|test\s*cent(?:er|re)\s*name|test\s*date|test\s*time|application\s*no\.?)\b/i.test(
      clean
    ) &&
    clean.length < 180 &&
    !/[?？]/.test(clean)
  ) {
    return true;
  }
  return false;
}

export async function extractVisualQuestionsOffline(params: {
  pageImagePath: string;
  enhancedImageBuffer?: Buffer | null;
  pageNumber: number;
  dataDir: string;
  langs?: string;
  isSingleRegionCrop?: boolean;
}): Promise<PageVisualExtractionResult> {
  if (!fs.existsSync(params.pageImagePath)) {
    throw new Error(`Page ${params.pageNumber} PNG image missing on disk for offline OCR.`);
  }

  const { data: rawPixels, info } = await sharp(params.pageImagePath)
    .flatten({ background: '#ffffff' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = Number(info.width || 0);
  const height = Number(info.height || 0);
  const channels = Number(info.channels || 3);

  const ocrInput = params.enhancedImageBuffer || params.pageImagePath;
  const ocrResult = await withOcrLock(async () => {
    const worker = await getOcrWorker(params.dataDir, params.langs || 'eng');
    return worker.recognize(ocrInput, undefined, { text: true, blocks: true });
  });

  const rawPageText = String(ocrResult?.data?.text || '').trim();
  const lines: OcrLineItem[] = [];
  for (const blk of ocrResult?.data?.blocks || []) {
    for (const para of blk.paragraphs || []) {
      for (const ln of para.lines || []) {
        const txt = String(ln.text || '').replace(/\s+/g, ' ').trim();
        if (!txt) continue;
        const conf = Number(ln.confidence || 0);
        // Drop ultra-low-confidence watermark/noise fragments unless they contain Devanagari or math symbols
        const hasImportantGlyph = /[\u0900-\u097F=+×÷√^θπαβΔΩ°]/.test(txt);
        if (conf > 0 && conf < 22 && !hasImportantGlyph && txt.length < 18) continue;
        lines.push({
          text: txt,
          x0: Number(ln.bbox?.x0 || 0),
          y0: Number(ln.bbox?.y0 || 0),
          x1: Number(ln.bbox?.x1 || width),
          y1: Number(ln.bbox?.y1 || height),
          confidence: conf,
        });
      }
    }
  }
  // Detect 2-column layout so Col 1 is read top-to-bottom before Col 2 (prevents interleaving & merging)
  const contentLines = lines.filter((l) => l.y0 >= height * 0.05 && l.y1 <= height * 0.94);
  const leftColLines = contentLines.filter((l) => l.x1 <= width * 0.52);
  const rightColLines = contentLines.filter((l) => l.x0 >= width * 0.48);
  const wideSpanLines = contentLines.filter((l) => l.x0 < width * 0.35 && l.x1 > width * 0.65);
  const isTwoColumn =
    leftColLines.length >= 4 &&
    rightColLines.length >= 4 &&
    wideSpanLines.length <= Math.max(2, Math.floor(contentLines.length * 0.15));

  if (isTwoColumn) {
    const col1 = lines.filter((l) => l.x0 < width * 0.48).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    const col2 = lines.filter((l) => l.x0 >= width * 0.48).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    lines.length = 0;
    lines.push(...col1, ...col2);
  } else {
    lines.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  }

  const { greenMarks, redMarks } = detectColorMarksAndHorizontalBorders(
    rawPixels,
    width,
    height,
    channels
  );

  // Check if page is primarily an Answer Key table
  const akEntries = extractPrintedAnswerKeysFromText(rawPageText);
  const isResponseSheetPage =
    /Question\s*ID\s*[:\-]|Chosen\s*Option\s*[:\-]|Status\s*[:\-]\s*(?:Answered|Not\s*Answered)/i.test(
      rawPageText
    ) ||
    greenMarks.length > 0 ||
    redMarks.length > 0;

  if (akEntries.length >= 8 && lines.length <= akEntries.length * 2 + 6 && !isResponseSheetPage) {
    return {
      raw_page_text: rawPageText,
      page_type: 'ANSWER_KEY_PAGE',
      is_response_sheet_page: false,
      answer_key_entries: akEntries,
      questions: [],
    };
  }

  // Group OCR lines into individual Question Blocks (supports Q.n, Que n, प्र. n, प्रश्न n, (n), n. with numeric/Hindi/English starts, & 2-col margins)
  const qStartRe = /^(?:Q\.?\s*(?:No\.?\s*)?(\d{1,3})|Que\.?\s*(\d{1,3})|Question\s*(\d{1,3})|प्र\.?\s*(\d{1,3})|प्रश्न\s*(\d{1,3}))(?:\s|$|[\.\:\)\-])/i;
  const qNumberedRe = /^(?:\((\d{1,3})\)|(\d{1,3})\s*[\.\)\:])\s+(?=[A-Za-z0-9\u0900-\u097F"'(\[₹$√])/;
  const optStartNumRe = /^(?:Ans\.?\s+)?(?:[XKvV✓✔✗✘❌✅☑×*]{1,2}\s*)?[\(\[]?([1-4A-Da-d])[\)\.\:]\s*/;

  interface LineGroup {
    qNumRaw: string;
    hasExplicitQPrefix: boolean;
    hasAutoFallbackNum: boolean;
    colSide: 'left' | 'right';
    lines: OcrLineItem[];
    sawFooterMetadata: boolean;
    sawAnsLine: boolean;
    optionMarkerNums: number[];
    firstOptionLineY: number | null;
  }
  const groups: LineGroup[] = [];
  let currentGroup: LineGroup | null = null;
  let inInstructionsHeader = false;

  const trackLineOptions = (grp: LineGroup, ln: OcrLineItem, isMetaLine: boolean) => {
    if (isMetaLine) return;
    // Detect both single option per line and inline multi-options like "(a) 10 (b) 20"
    const inlineRe = /(?:^|\s{2,}|\s)[\(\[]?([1-4A-Da-d])[\)\.\:]\s+(?=\S)/g;
    let m: RegExpExecArray | null;
    const foundKeys: number[] = [];
    while ((m = inlineRe.exec(ln.text)) !== null) {
      const val = m[1].toUpperCase();
      const numVal = val === 'A' ? 1 : val === 'B' ? 2 : val === 'C' ? 3 : val === 'D' ? 4 : Number(val);
      if (numVal >= 1 && numVal <= 4) foundKeys.push(numVal);
    }
    if (foundKeys.length === 0) {
      const mOpt = ln.text.match(optStartNumRe);
      if (mOpt) {
        const val = mOpt[1].toUpperCase();
        const numVal = val === 'A' ? 1 : val === 'B' ? 2 : val === 'C' ? 3 : val === 'D' ? 4 : Number(val);
        if (numVal >= 1 && numVal <= 4) foundKeys.push(numVal);
      }
    }
    if (foundKeys.length > 0) {
      for (const nv of foundKeys) {
        if (!grp.optionMarkerNums.includes(nv)) {
          grp.optionMarkerNums.push(nv);
        }
      }
      if (grp.firstOptionLineY === null) {
        grp.firstOptionLineY = ln.y0;
      }
    }
  };

  for (const ln of lines) {
    if (/^\d{1,2}\/\d{1,2}\/\d{2,4}/.test(ln.text) && ln.y0 < height * 0.06) continue;
    if (/^(?:\.\.\.\s*)?\d{1,3}\/\d{1,3}$/.test(ln.text) && ln.y0 > height * 0.92) continue;

    if (!params.isSingleRegionCrop && isPageHeaderOrCandidateMetaLine(ln.text)) {
      if (groups.length === 0 && /instructions?|निर्देश/i.test(ln.text)) {
        inInstructionsHeader = true;
      }
      if (
        currentGroup &&
        (currentGroup.sawFooterMetadata || currentGroup.optionMarkerNums.length >= 2)
      ) {
        groups.push(currentGroup);
        currentGroup = null;
      }
      continue;
    }

    const lineCol: 'left' | 'right' = isTwoColumn && ln.x0 >= width * 0.48 ? 'right' : 'left';
    const colBaseX = lineCol === 'right' ? width * 0.48 : 0;
    const nearColStart = ln.x0 - colBaseX < width * (isTwoColumn ? 0.16 : 0.24);
    const isMetaLine = /^(?:Question\s*ID\s*:|Option\s*[1-4]\s*ID\s*:|Status\s*:|Chosen\s*Option\s*:)/i.test(ln.text);
    const prevLine = currentGroup?.lines[currentGroup.lines.length - 1];
    const switchedColumn = Boolean(currentGroup && isTwoColumn && currentGroup.colSide !== lineCol);

    const mQ = nearColStart || isTwoColumn ? ln.text.match(qStartRe) : null;
    const mNum = !mQ && nearColStart && !isMetaLine ? ln.text.match(qNumberedRe) : null;

    if (mQ) {
      inInstructionsHeader = false;
    } else if (inInstructionsHeader) {
      if (mNum && /[?？]/.test(ln.text)) {
        inInstructionsHeader = false;
      } else {
        continue;
      }
    }

    let isNewQuestion = false;
    let detectedQNum = '';
    let hasExplicitQPrefix = false;
    let hasAutoFallbackNum = false;

    if (mQ) {
      isNewQuestion = true;
      hasExplicitQPrefix = true;
      detectedQNum = `Q.${mQ[1] || mQ[2] || mQ[3] || mQ[4] || mQ[5]}`;
    } else if (mNum) {
      const n = Number(mNum[1] || mNum[2]);
      if (n > 4) {
        isNewQuestion = true;
        detectedQNum = `Q.${n}`;
      } else if (n >= 1 && n <= 4) {
        const prevOpts = currentGroup?.optionMarkerNums || [];
        const verticalJump = prevLine ? ln.y0 - prevLine.y1 > height * 0.03 : false;
        const alreadyCompletedPrevQ =
          !currentGroup ||
          switchedColumn ||
          currentGroup.sawFooterMetadata ||
          (currentGroup.sawAnsLine && prevOpts.length >= 2 && (n === 1 || n <= prevOpts[prevOpts.length - 1])) ||
          (prevOpts.length >= 3 && (n === 1 || n === groups.length + 1 || verticalJump)) ||
          (prevOpts.length === 0 && ln.text.length >= 38 && !currentGroup.sawAnsLine);
        if (alreadyCompletedPrevQ) {
          isNewQuestion = true;
          detectedQNum = `Q.${n}`;
        }
      }
    } else if (
      currentGroup &&
      !isMetaLine &&
      (switchedColumn ||
        (currentGroup.sawFooterMetadata &&
          !/^Ans\b/i.test(ln.text) &&
          isReadableProseLine(ln.text)))
    ) {
      // Footer metadata from previous question ended, or crossed into column 2 without explicit Q prefix
      isNewQuestion = true;
      hasAutoFallbackNum = true;
      detectedQNum = `Q.${groups.length + 2}`;
    }

    if (isNewQuestion) {
      if (currentGroup) groups.push(currentGroup);
      currentGroup = {
        qNumRaw: detectedQNum || `Q.${groups.length + 1}`,
        hasExplicitQPrefix,
        hasAutoFallbackNum,
        colSide: lineCol,
        lines: [ln],
        sawFooterMetadata: isMetaLine,
        sawAnsLine: /^Ans\b/i.test(ln.text),
        optionMarkerNums: [],
        firstOptionLineY: null,
      };
    } else if (currentGroup) {
      currentGroup.lines.push(ln);
      if (isMetaLine) currentGroup.sawFooterMetadata = true;
      if (/^Ans\b/i.test(ln.text)) currentGroup.sawAnsLine = true;
      trackLineOptions(currentGroup, ln, isMetaLine);
    } else if (
      (params.isSingleRegionCrop || (params.pageNumber > 1 && isReadableProseLine(ln.text))) &&
      !/^(?:SSC|Test|Section|Candidate|Participant)/i.test(ln.text)
    ) {
      currentGroup = {
        qNumRaw: `Q.${groups.length + 1}`,
        hasExplicitQPrefix: false,
        hasAutoFallbackNum: true,
        colSide: lineCol,
        lines: [ln],
        sawFooterMetadata: isMetaLine,
        sawAnsLine: /^Ans\b/i.test(ln.text),
        optionMarkerNums: [],
        firstOptionLineY: null,
      };
    }
  }
  if (currentGroup) groups.push(currentGroup);

  const questions: VisualQuestionExtract[] = [];

  for (let gi = 0; gi < groups.length; gi++) {
    const grp = groups[gi];
    const nextGrp = gi + 1 < groups.length ? groups[gi + 1] : null;
    const sameColNext = Boolean(nextGrp && (!isTwoColumn || nextGrp.colSide === grp.colSide));
    const nextGroupFirstY = sameColNext && nextGrp
      ? nextGrp.lines[0].y0 - 12
      : Math.round(height * 0.94);

    const blockTop = Math.max(0, grp.lines[0].y0 - 16);
    const blockLastLineY = grp.lines[grp.lines.length - 1].y1;
    const maxTrailingPad = Math.round(height * (grp.sawFooterMetadata ? 0.04 : 0.1));
    const blockBottom = Math.min(
      height,
      Math.max(blockLastLineY + 14, Math.min(nextGroupFirstY, blockLastLineY + maxTrailingPad))
    );
    const blockLeft = isTwoColumn
      ? grp.colSide === 'right'
        ? Math.round(width * 0.48)
        : Math.round(width * 0.04)
      : Math.round(width * 0.05);
    const blockRight = isTwoColumn
      ? grp.colSide === 'right'
        ? Math.round(width * 0.96)
        : Math.round(width * 0.51)
      : Math.round(width * 0.95);
    const fullBlockBox = toNormBox(
      blockTop,
      blockLeft,
      blockBottom,
      blockRight,
      width,
      height
    );

    const fullText = grp.lines.map((l) => l.text).join('\n');
    const chosenMatch = fullText.match(/Chosen\s*Option\s*[:\-]?\s*([A-D1-4])/i);
    const chosenOpt = chosenMatch ? normalizeOptLetter(chosenMatch[1]) : '';
    const statusMatch = fullText.match(
      /Status\s*[:\-]?\s*(Answered|Not\s*Answered|Marked\s*for\s*Review|Not\s*Visited)/i
    );

    const metadataLineRe =
      /^(?:Question\s*ID\s*:|Option\s*[1-4]\s*ID\s*:|Status\s*:|Chosen\s*Option\s*:)/i;
    const footerLine = grp.lines.find((l) => /^Question\s*ID\s*:/i.test(l.text));
    const optionsUpperFloor = footerLine ? footerLine.y0 - 12 : blockBottom;
    const ansLine = grp.lines.find((l) => /^Ans\b/i.test(l.text));
    const marksFloorY = ansLine ? ansLine.y0 - 10 : blockTop + 40;

    // Gather left-margin color marks inside this question block (column-aware, deduplicated per option row)
    const markMinX = isTwoColumn && grp.colSide === 'right' ? width * 0.48 : width * 0.04;
    const markMaxX = isTwoColumn && grp.colSide === 'right' ? width * 0.78 : width * 0.34;
    const rawBlockMarks = [...greenMarks, ...redMarks]
      .filter(
        (m) =>
          m.cx >= markMinX &&
          m.cx <= markMaxX &&
          m.cy >= marksFloorY &&
          m.cy <= optionsUpperFloor
      )
      .sort((a, b) => a.cy - b.cy);

    const blockMarks: ColorMarkCluster[] = [];
    for (const mk of rawBlockMarks) {
      const prev = blockMarks[blockMarks.length - 1];
      if (prev && Math.abs(prev.cy - mk.cy) < Math.round(height * 0.015)) {
        // Keep the stronger/green mark if same row splits slightly
        if (mk.kind === 'green' || mk.count > prev.count) {
          blockMarks[blockMarks.length - 1] = {
            cx: Math.min(prev.cx, mk.cx),
            cy: Math.round((prev.cy + mk.cy) / 2),
            count: prev.count + mk.count,
            kind: mk.kind === 'green' || prev.kind === 'green' ? 'green' : 'red',
          };
        }
      } else {
        blockMarks.push({ ...mk });
      }
    }

    const optionMarkerRe =
      /^(?:Ans\.?\s+)?(?:[XKvV✓✔✗✘❌✅☑×*]{1,2}\s*)?[\(\[]?([1-4A-Da-d])[\)\.\:]\s*(.*)$/;

    // Identify clean stem lines (stop before "Ans", first color option mark, or first printed option row)
    const firstMarkY = blockMarks.length > 0 ? blockMarks[0].cy - 36 : Infinity;
    const firstOptY = grp.firstOptionLineY !== null ? grp.firstOptionLineY : Infinity;
    const stemCeilingY = Math.min(ansLine ? ansLine.y0 : Infinity, firstMarkY, firstOptY);

    const rawStemCandidates = grp.lines.filter(
      (l) => !metadataLineRe.test(l.text) && !/^Ans\b/i.test(l.text) && l.y0 < stemCeilingY
    );
    // Drop non-prose OCR artifacts inside diagram zones after the initial question stem
    const stemLines: OcrLineItem[] = [];
    for (let li = 0; li < rawStemCandidates.length; li++) {
      const ln = rawStemCandidates[li];
      if (
        li === 0 ||
        (isReadableProseLine(ln.text) &&
          (stemLines.length === 0 || ln.y0 - stemLines[stemLines.length - 1].y1 < height * 0.055))
      ) {
        stemLines.push(ln);
      }
    }

    const stemRaw = stemLines
      .map((l, idx) =>
        idx === 0
          ? l.text.replace(/^(?:Q\.?\s*(?:No\.?\s*)?\d{1,3}|Que\.?\s*\d{1,3}|Question\s*\d{1,3}|प्र\.?\s*\d{1,3}|प्रश्न\s*\d{1,3}|\d{1,3}\s*[\.\)])\s*/i, '')
          : l.text
      )
      .join('\n')
      // Fix broken end-of-line word hyphenation from scanned PDFs (e.g. "electro-\nmagnetic")
      .replace(/([A-Za-z])-\n([a-z])/g, '$1$2');
    const cleanStem = cleanResponseSheetText(stemRaw);

    // Build Option Anchors:
    // Priority 1: Exact 2..4 left-margin response-sheet ticks/crosses sorted top->bottom (A, B, C, D)
    // Priority 2: Text option marker lines (1./2./3./4. or A./B./C./D.)
    const keys: Array<'A' | 'B' | 'C' | 'D'> = ['A', 'B', 'C', 'D'];
    interface ResolvedOptRow {
      key: 'A' | 'B' | 'C' | 'D';
      cy: number;
      xLeft: number;
      text: string;
      markKind?: 'green' | 'red';
    }
    const resolvedOpts: ResolvedOptRow[] = [];

    if (blockMarks.length >= 2 && blockMarks.length <= 4) {
      const stemSet = new Set(stemLines);
      const avgGapMarks =
        (blockMarks[blockMarks.length - 1].cy - blockMarks[0].cy) /
        Math.max(1, blockMarks.length - 1);
      const rowMatchTol = Math.min(
        Math.round(height * 0.04),
        Math.max(Math.round(height * 0.014), Math.round(avgGapMarks * 0.48))
      );

      const assignedByMark: OcrLineItem[][] = blockMarks.map(() => []);
      for (const ln of grp.lines) {
        if (stemSet.has(ln) || metadataLineRe.test(ln.text)) continue;
        let bestIdx = -1;
        let bestDist = Infinity;
        for (let oi = 0; oi < blockMarks.length; oi++) {
          const cy = blockMarks[oi].cy;
          // Distance from mark cy to vertical interval [ln.y0 - 4, ln.y1 + 4]
          const d = cy < ln.y0 ? ln.y0 - cy : cy > ln.y1 ? cy - ln.y1 : 0;
          if (d <= rowMatchTol && d < bestDist && ln.x0 >= blockMarks[oi].cx - 160) {
            bestDist = d;
            bestIdx = oi;
          }
        }
        if (bestIdx >= 0) {
          assignedByMark[bestIdx].push(ln);
        }
      }

      for (let oi = 0; oi < blockMarks.length; oi++) {
        const mk = blockMarks[oi];
        const key = keys[oi];
        const joined = assignedByMark[oi]
          .map((l) => cleanOcrOptionText(l.text))
          .filter(Boolean)
          .join(' ')
          .trim();
        resolvedOpts.push({
          key,
          cy: mk.cy,
          xLeft: mk.cx + 48,
          text: joined,
          markKind: mk.kind,
        });
      }
    } else {
      for (const ln of grp.lines) {
        if (metadataLineRe.test(ln.text)) continue;
        // Support multiple inline options per line: "(a) 12   (b) 15" or "A. Foo   B. Bar" (ignore decimals like "3.5")
        const splitRe = /(?:^|\s)([(\[]?(?:[1-4A-Da-d]|[अकबखसगदघ])[\)\.\:])\s+(?!$)/g;
        const matches: Array<{ idx: number; tokenEnd: number; key: 'A' | 'B' | 'C' | 'D' }> = [];
        let sm: RegExpExecArray | null;
        while ((sm = splitRe.exec(ln.text)) !== null) {
          const letter = sm[1].replace(/[\[\(\)\.\:]/g, '');
          const k = normalizeOptLetter(letter);
          if (k) {
            matches.push({ idx: sm.index, tokenEnd: sm.index + sm[0].length, key: k });
          }
        }
        if (matches.length >= 2) {
          for (let mi = 0; mi < matches.length; mi++) {
            const cur = matches[mi];
            const nxt = matches[mi + 1];
            const slice = ln.text.slice(cur.tokenEnd, nxt ? nxt.idx : ln.text.length).trim();
            if (!resolvedOpts.some((r) => r.key === cur.key)) {
              resolvedOpts.push({
                key: cur.key,
                cy: (ln.y0 + ln.y1) / 2,
                xLeft: ln.x0 + 48,
                text: cleanOcrOptionText(slice),
              });
            }
          }
          continue;
        }

        const mOpt = ln.text.match(optionMarkerRe);
        if (mOpt) {
          const key = normalizeOptLetter(mOpt[1]);
          if (key && !resolvedOpts.some((r) => r.key === key)) {
            resolvedOpts.push({
              key,
              cy: (ln.y0 + ln.y1) / 2,
              xLeft: ln.x0 + 48,
              text: cleanOcrOptionText(mOpt[2] || ln.text),
            });
          }
        }
      }
    }

    if (!params.isSingleRegionCrop) {
      const hasQuestionMark = /[?？]/.test(cleanStem.cleaned);
      if (
        (!cleanStem.cleaned && resolvedOpts.length < 2) ||
        (resolvedOpts.length < 2 && !grp.hasExplicitQPrefix && !hasQuestionMark)
      ) {
        continue;
      }
      if (
        isNonQuestionMetadataBlock({
          questionText: cleanStem.cleaned,
          optionTexts: resolvedOpts.map((o) => o.text),
          hasQuestionPrefix: grp.hasExplicitQPrefix,
          hasVisualOptions: resolvedOpts.length >= 2 && resolvedOpts.some((o) => Boolean(o.markKind)),
          isCroppedRegion: false,
        })
      ) {
        continue;
      }
    } else if (!cleanStem.cleaned && resolvedOpts.length < 2) {
      continue;
    }

    const stemBottomY = stemLines.length > 0 ? stemLines[stemLines.length - 1].y1 : blockTop + 40;
    const firstOptBandTop =
      resolvedOpts.length > 0
        ? resolvedOpts[0].cy - Math.round(height * 0.025)
        : optionsUpperFloor;
    const diagramCeilingY = ansLine
      ? Math.min(firstOptBandTop, ansLine.y0 - 4)
      : firstOptBandTop;

    // Detect Stem Diagram strictly between stemBottomY and Ans / Option A, scoped to THIS column
    let mainDiagramBox: NormBox1000 | null = null;
    const colWidthPx = Math.max(100, blockRight - blockLeft);
    if (diagramCeilingY - stemBottomY > Math.round(height * 0.05)) {
      const inkRect = findInkRectInRegion(
        rawPixels,
        width,
        height,
        channels,
        stemBottomY + 12,
        Math.max(Math.round(width * 0.04), blockLeft + 8),
        diagramCeilingY - 8,
        Math.min(Math.round(width * 0.96), blockRight - 8)
      );
      if (inkRect && isLikelyRealDiagramRect(inkRect, colWidthPx, height)) {
        mainDiagramBox = toNormBox(
          inkRect.ymin,
          inkRect.xmin,
          inkRect.ymax,
          inkRect.xmax,
          width,
          height
        );
      }
    }

    // Green tick / Red cross options
    let greenTickOpt: 'A' | 'B' | 'C' | 'D' | '' = '';
    const redCrossOpts: Array<'A' | 'B' | 'C' | 'D'> = [];
    for (const ro of resolvedOpts) {
      if (ro.markKind === 'green' && !greenTickOpt) greenTickOpt = ro.key;
      if (ro.markKind === 'red' && !redCrossOpts.includes(ro.key)) redCrossOpts.push(ro.key);
    }

    // Detect Option Images vs Text Options
    const avgMarkGap =
      resolvedOpts.length >= 2
        ? (resolvedOpts[resolvedOpts.length - 1].cy - resolvedOpts[0].cy) / (resolvedOpts.length - 1)
        : Math.round(height * 0.04);
    const hasTallImageOptions = avgMarkGap >= Math.round(height * 0.055);

    const options: VisualOptionExtract[] = keys.map((k, idx) => {
      const ro = resolvedOpts.find((o) => o.key === k);
      const nextRo = ro ? resolvedOpts.find((o) => o.cy > ro.cy + 15) : undefined;
      let optionImageBox: NormBox1000 | null = null;

      // NEVER replace short real text/numeric options (like "12", "0", "45", "Yes") with an image crop!
      // Only probe for an option artwork figure when the row is tall enough to hold a figure AND text is blank/symbol-only.
      const hasReadableOptionText = ro ? /[A-Za-z0-9\u0900-\u097F]/.test(ro.text) && ro.text.trim().length >= 1 : false;
      const shouldProbeOptionImage =
        Boolean(ro) && (hasTallImageOptions || !hasReadableOptionText);

      if (ro && shouldProbeOptionImage) {
        const halfGap = Math.round(Math.min(avgMarkGap * 0.5, height * 0.072));
        const rowTop = Math.max(ansLine ? ansLine.y0 : blockTop, Math.round(ro.cy - halfGap));
        const rowBottom = nextRo
          ? Math.min(optionsUpperFloor, Math.round((ro.cy + nextRo.cy) / 2) - 6)
          : Math.min(optionsUpperFloor, Math.round(ro.cy + halfGap));
        if (rowBottom - rowTop >= Math.round(height * 0.045)) {
          const optMinX = Math.max(blockLeft + 8, Math.round(width * 0.14), ro.xLeft + 24);
          const optMaxX = Math.min(blockRight - 8, Math.round(width * 0.92));
          const ink = findInkRectInRegion(
            rawPixels,
            width,
            height,
            channels,
            rowTop,
            optMinX,
            rowBottom,
            optMaxX
          );
          if (
            ink &&
            isLikelyRealDiagramRect(ink, Math.max(80, optMaxX - optMinX), height) &&
            ink.ymax - ink.ymin >= Math.round(height * 0.04) &&
            ink.xmax - ink.xmin >= Math.round(width * 0.04)
          ) {
            optionImageBox = toNormBox(ink.ymin, ink.xmin, ink.ymax, ink.xmax, width, height);
          }
        }
      }

      return {
        option_key: k,
        option_index: (idx + 1) as 1 | 2 | 3 | 4,
        text_en: optionImageBox ? '' : ro?.text || '',
        text_hi: '',
        has_visual_figure: Boolean(optionImageBox),
        option_image_box: optionImageBox,
      };
    });

    const isHindiDominant =
      /[\u0900-\u097F]/.test(cleanStem.cleaned) && !/[a-zA-Z]{5,}/.test(cleanStem.cleaned);
    const stemBox =
      stemLines.length > 0
        ? toNormBox(
            Math.max(0, stemLines[0].y0 - 6),
            Math.max(0, Math.min(...stemLines.map((l) => l.x0)) - 6),
            Math.min(height, stemBottomY + 6),
            Math.min(width, Math.max(...stemLines.map((l) => l.x1)) + 6),
            width,
            height
          )
        : null;

    questions.push({
      question_number_raw: grp.hasAutoFallbackNum ? `Q.${questions.length + 1}` : grp.qNumRaw,
      full_block_box: fullBlockBox,
      question_text_box: stemBox,
      question_en: isHindiDominant ? '' : cleanStem.cleaned,
      question_hi: isHindiDominant ? cleanStem.cleaned : '',
      question_text_raw: cleanStem.cleaned,
      detected_language: isHindiDominant ? 'hi' : 'en',
      translation_status: isHindiDominant ? 'HI_ONLY' : 'EN_ONLY',
      has_stem_diagram: Boolean(mainDiagramBox),
      main_diagram_box: mainDiagramBox,
      supporting_diagram_boxes: [],
      shared_diagram_box: null,
      diagram_description: mainDiagramBox ? 'Offline-detected stem diagram' : '',
      options,
      printed_answer_key: '',
      response_sheet_evidence: {
        is_response_sheet: isResponseSheetPage,
        chosen_option: chosenOpt,
        green_tick_option: greenTickOpt,
        red_cross_options: redCrossOpts,
        status_label: statusMatch ? statusMatch[1] : '',
        evidence_snippet:
          greenTickOpt || chosenOpt
            ? `Offline OCR: GreenTick=${greenTickOpt || 'None'}, Chosen=${chosenOpt || 'None'}`
            : 'Extracted via 100% Free Offline OCR Engine',
        confidence: greenTickOpt ? 0.88 : 0.68,
      },
      explanation_en: '',
      explanation_hi: '',
      subject_name: inferSubjectFromText(cleanStem.cleaned),
      topic_name: '',
      difficulty: 'medium',
      cleaning_notes:
        'Extracted locally using 100% Free Offline Tesseract OCR + Pixel Color/Ink Auto-Crop',
      confidence_score: 0.8,
      raw_json: JSON.stringify({ engine: 'offline_tesseract', page: params.pageNumber }),
    });
  }

  const pageType: PdfPageType =
    akEntries.length > 0 && questions.length > 0
      ? 'MIXED'
      : akEntries.length > 0 && questions.length === 0
      ? 'ANSWER_KEY_PAGE'
      : questions.length === 0
      ? 'COVER'
      : 'QUESTION_PAGE';

  return {
    raw_page_text: rawPageText,
    page_type: pageType,
    is_response_sheet_page: isResponseSheetPage,
    answer_key_entries: akEntries,
    questions,
  };
}
