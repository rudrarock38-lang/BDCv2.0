import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';

/**
 * Normalized bounding box in 0..1000 page coordinates [ymin, xmin, ymax, xmax]
 */
export type NormBox1000 = [number, number, number, number];

export interface PixelCropResult {
  filePath: string;
  width: number;
  height: number;
  sha256: string;
  visualQualityStatus: 'HIGH' | 'MEDIUM' | 'LOW' | 'NEEDS_REVIEW';
  isCleaned: boolean;
  greenTickScore: number;
  redCrossScore: number;
  hasResponseMarksOnEdge: boolean;
}

export function clampNormBox(box: unknown): NormBox1000 | null {
  if (!box) return null;
  if (Array.isArray(box) && box.length === 4) {
    const nums = box.map((v) => Number(v));
    if (nums.some((n) => !Number.isFinite(n))) return null;
    // Detect if normalized 0..1 vs 0..1000
    const maxVal = Math.max(...nums);
    const scale = maxVal <= 1.05 ? 1000 : 1;
    let [ymin, xmin, ymax, xmax] = nums.map((n) => n * scale);
    if (ymax - ymin < 6 || xmax - xmin < 6) return null;
    ymin = Math.max(0, Math.min(999, Math.round(ymin)));
    xmin = Math.max(0, Math.min(999, Math.round(xmin)));
    ymax = Math.max(ymin + 4, Math.min(1000, Math.round(ymax)));
    xmax = Math.max(xmin + 4, Math.min(1000, Math.round(xmax)));
    return [ymin, xmin, ymax, xmax];
  }
  if (typeof box === 'object') {
    const b = box as Record<string, any>;
    if (
      b.x !== undefined &&
      b.y !== undefined &&
      (b.width !== undefined || b.w !== undefined) &&
      (b.height !== undefined || b.h !== undefined)
    ) {
      const x = Number(b.x);
      const y = Number(b.y);
      const w = Number(b.width ?? b.w);
      const h = Number(b.height ?? b.h);
      if ([x, y, w, h].some((n) => !Number.isFinite(n))) return null;
      const maxVal = Math.max(x + w, y + h);
      const scale = maxVal <= 1.05 ? 1000 : 1;
      return clampNormBox([y * scale, x * scale, (y + h) * scale, (x + w) * scale]);
    }
    if (b.ymin !== undefined && b.xmin !== undefined && b.ymax !== undefined && b.xmax !== undefined) {
      return clampNormBox([b.ymin, b.xmin, b.ymax, b.xmax]);
    }
  }
  return null;
}

export function computeBboxIoU(a: NormBox1000 | null | undefined, b: NormBox1000 | null | undefined): number {
  if (!a || !b) return 0;
  const interY1 = Math.max(a[0], b[0]);
  const interX1 = Math.max(a[1], b[1]);
  const interY2 = Math.min(a[2], b[2]);
  const interX2 = Math.min(a[3], b[3]);
  const interH = Math.max(0, interY2 - interY1);
  const interW = Math.max(0, interX2 - interX1);
  const interArea = interH * interW;
  if (interArea <= 0) return 0;
  const areaA = Math.max(1, (a[2] - a[0]) * (a[3] - a[1]));
  const areaB = Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
  return interArea / Math.max(1, areaA + areaB - interArea);
}

export function normBoxToPixels(
  box: NormBox1000,
  pageWidth: number,
  pageHeight: number,
  padPx = 6
): { left: number; top: number; width: number; height: number } {
  const [ymin, xmin, ymax, xmax] = box;
  const rawLeft = Math.floor((xmin / 1000) * pageWidth) - padPx;
  const rawTop = Math.floor((ymin / 1000) * pageHeight) - padPx;
  const rawRight = Math.ceil((xmax / 1000) * pageWidth) + padPx;
  const rawBottom = Math.ceil((ymax / 1000) * pageHeight) + padPx;

  const left = Math.max(0, Math.min(pageWidth - 4, rawLeft));
  const top = Math.max(0, Math.min(pageHeight - 4, rawTop));
  const right = Math.max(left + 4, Math.min(pageWidth, rawRight));
  const bottom = Math.max(top + 4, Math.min(pageHeight, rawBottom));

  return {
    left,
    top,
    width: Math.max(4, right - left),
    height: Math.max(4, bottom - top),
  };
}

/**
 * Pixel-level anti-clip + outer-whitespace refinement for AI-predicted diagram boxes:
 * 1) If dark diagram ink touches any boundary edge of the predicted region (indicating a
 *    slightly clipped arrowhead, vertex letter, or frame line), steps outward up to 24px
 *    (bounded within guardBoundaryBox if provided) until a 3px whitespace gap is reached.
 * 2) Trims excess empty blank paper margin on the outside while keeping a clean 8px margin.
 */
async function refineDiagramRegionPixels(params: {
  pageImagePath: string;
  pageWidth: number;
  pageHeight: number;
  initialRegion: { left: number; top: number; width: number; height: number };
  guardRegion?: { left: number; top: number; width: number; height: number } | null;
}): Promise<{ left: number; top: number; width: number; height: number }> {
  const { pageImagePath, pageWidth, pageHeight, initialRegion, guardRegion } = params;
  const maxExpand = 26;

  const boundLeft = guardRegion
    ? Math.max(0, Math.min(guardRegion.left, initialRegion.left))
    : 0;
  const boundTop = guardRegion
    ? Math.max(0, Math.min(guardRegion.top, initialRegion.top))
    : 0;
  const boundRight = guardRegion
    ? Math.min(pageWidth, Math.max(guardRegion.left + guardRegion.width, initialRegion.left + initialRegion.width))
    : pageWidth;
  const boundBottom = guardRegion
    ? Math.min(pageHeight, Math.max(guardRegion.top + guardRegion.height, initialRegion.top + initialRegion.height))
    : pageHeight;

  const workLeft = Math.max(boundLeft, initialRegion.left - maxExpand);
  const workTop = Math.max(boundTop, initialRegion.top - maxExpand);
  const workRight = Math.min(boundRight, initialRegion.left + initialRegion.width + maxExpand);
  const workBottom = Math.min(boundBottom, initialRegion.top + initialRegion.height + maxExpand);
  const workW = Math.max(8, workRight - workLeft);
  const workH = Math.max(8, workBottom - workTop);

  const { data, info } = await sharp(pageImagePath)
    .extract({ left: workLeft, top: workTop, width: workW, height: workH })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const ch = info.channels;

  // Local coordinates of the initial predicted box inside work rectangle
  let rLeft = Math.max(0, initialRegion.left - workLeft);
  let rTop = Math.max(0, initialRegion.top - workTop);
  let rRight = Math.min(w - 1, rLeft + initialRegion.width - 1);
  let rBottom = Math.min(h - 1, rTop + initialRegion.height - 1);

  const isInkPixel = (x: number, y: number): boolean => {
    const idx = (y * w + x) * ch;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const minC = Math.min(r, g, b);
    // Ignore light watermark gray / blank white; keep real dark strokes & colored chart ink
    return minC < 215 && (r + g + b) / 3 < 236;
  };

  const rowHasEdgeInk = (y: number, xStart: number, xEnd: number): boolean => {
    let count = 0;
    const span = Math.max(1, xEnd - xStart + 1);
    for (let x = xStart; x <= xEnd; x++) {
      if (isInkPixel(x, y)) count++;
    }
    return count >= Math.max(2, Math.floor(span * 0.015));
  };

  const colHasEdgeInk = (x: number, yStart: number, yEnd: number): boolean => {
    let count = 0;
    const span = Math.max(1, yEnd - yStart + 1);
    for (let y = yStart; y <= yEnd; y++) {
      if (isInkPixel(x, y)) count++;
    }
    return count >= Math.max(2, Math.floor(span * 0.015));
  };

  // Step 1: Anti-clip outward expansion (expand while edge has ink, up to work bounds)
  let gap = 0;
  while (rTop > 0 && gap < 3) {
    if (rowHasEdgeInk(rTop, rLeft, rRight)) {
      rTop--;
      gap = 0;
    } else if (rTop > 1 && rowHasEdgeInk(rTop - 1, rLeft, rRight)) {
      rTop--;
      gap = 0;
    } else {
      gap++;
      if (gap < 3 && rTop > 0) rTop--;
    }
  }
  gap = 0;
  while (rBottom < h - 1 && gap < 3) {
    if (rowHasEdgeInk(rBottom, rLeft, rRight)) {
      rBottom++;
      gap = 0;
    } else if (rBottom < h - 2 && rowHasEdgeInk(rBottom + 1, rLeft, rRight)) {
      rBottom++;
      gap = 0;
    } else {
      gap++;
      if (gap < 3 && rBottom < h - 1) rBottom++;
    }
  }
  gap = 0;
  while (rLeft > 0 && gap < 3) {
    if (colHasEdgeInk(rLeft, rTop, rBottom)) {
      rLeft--;
      gap = 0;
    } else if (rLeft > 1 && colHasEdgeInk(rLeft - 1, rTop, rBottom)) {
      rLeft--;
      gap = 0;
    } else {
      gap++;
      if (gap < 3 && rLeft > 0) rLeft--;
    }
  }
  gap = 0;
  while (rRight < w - 1 && gap < 3) {
    if (colHasEdgeInk(rRight, rTop, rBottom)) {
      rRight++;
      gap = 0;
    } else if (rRight < w - 2 && colHasEdgeInk(rRight + 1, rTop, rBottom)) {
      rRight++;
      gap = 0;
    } else {
      gap++;
      if (gap < 3 && rRight < w - 1) rRight++;
    }
  }

  // Step 2: Trim excess outer pure-blank margin (without encroaching on ink!)
  let inkMinY = rBottom;
  let inkMaxY = rTop;
  let inkMinX = rRight;
  let inkMaxX = rLeft;
  let foundInk = false;

  for (let y = rTop; y <= rBottom; y++) {
    for (let x = rLeft; x <= rRight; x++) {
      if (isInkPixel(x, y)) {
        foundInk = true;
        if (y < inkMinY) inkMinY = y;
        if (y > inkMaxY) inkMaxY = y;
        if (x < inkMinX) inkMinX = x;
        if (x > inkMaxX) inkMaxX = x;
      }
    }
  }

  if (foundInk && inkMaxX - inkMinX >= 12 && inkMaxY - inkMinY >= 12) {
    const cleanPad = 8;
    const finalLeft = Math.max(0, workLeft + inkMinX - cleanPad);
    const finalTop = Math.max(0, workTop + inkMinY - cleanPad);
    const finalRight = Math.min(pageWidth, workLeft + inkMaxX + 1 + cleanPad);
    const finalBottom = Math.min(pageHeight, workTop + inkMaxY + 1 + cleanPad);
    if (finalRight - finalLeft >= 12 && finalBottom - finalTop >= 12) {
      return {
        left: finalLeft,
        top: finalTop,
        width: finalRight - finalLeft,
        height: finalBottom - finalTop,
      };
    }
  }

  return {
    left: workLeft + rLeft,
    top: workTop + rTop,
    width: Math.max(8, rRight - rLeft + 1),
    height: Math.max(8, rBottom - rTop + 1),
  };
}

/**
 * Inspects a cropped RGBA buffer for response-sheet artifacts (green ticks / red crosses)
 * and strips isolated peripheral green/red indicator icons on the outer left/right border
 * WITHOUT altering the core diagram geometry or grayscale/black artwork.
 */
async function analyzeAndCleanCropBuffer(
  pngBuffer: Buffer,
  options: { cleanPeripheralResponseMarks?: boolean }
): Promise<{
  finalBuffer: Buffer;
  width: number;
  height: number;
  quality: 'HIGH' | 'MEDIUM' | 'LOW' | 'NEEDS_REVIEW';
  isCleaned: boolean;
  greenTickScore: number;
  redCrossScore: number;
  hasResponseMarksOnEdge: boolean;
}> {
  const { data, info } = await sharp(pngBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const ch = info.channels; // 4 (RGBA)

  let nonWhitePixels = 0;
  const totalPixels = w * h;
  let greenPixels = 0;
  let redPixels = 0;
  let edgeMarkPixels = 0;

  // Detect response sheet green/red pixels
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * ch;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      if (r < 242 || g < 242 || b < 242) {
        nonWhitePixels++;
      }

      const isGreenTickColor = g >= 115 && g - r >= 38 && g - b >= 28;
      const isRedCrossColor = r >= 155 && r - g >= 48 && r - b >= 48;

      if (isGreenTickColor) greenPixels++;
      if (isRedCrossColor) redPixels++;

      const inOuterMargin = x < Math.max(12, Math.floor(w * 0.16)) || x > w - Math.max(8, Math.floor(w * 0.08));
      if (inOuterMargin && (isGreenTickColor || isRedCrossColor)) {
        edgeMarkPixels++;
      }
    }
  }

  let outBuf = pngBuffer;
  let isCleaned = false;

  // Safely mask isolated green-tick / red-cross marks ONLY in outer left/right margin band
  // when explicitly enabled (e.g. option artwork crop where SSC puts ✓/✗ + "1." to the left).
  const marginBandRatio = 0.16;
  const maxCleanWidth = Math.floor(w * marginBandRatio);
  if (options.cleanPeripheralResponseMarks && edgeMarkPixels >= 12 && w >= 60 && h >= 24) {
    const cleanedData = Buffer.from(data);
    let modified = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x > maxCleanWidth && x < w - Math.floor(w * 0.05)) continue;
        const idx = (y * w + x) * ch;
        const r = cleanedData[idx];
        const g = cleanedData[idx + 1];
        const b = cleanedData[idx + 2];
        const isGreen = g >= 110 && g - r >= 34 && g - b >= 24;
        const isRed = r >= 150 && r - g >= 44 && r - b >= 44;
        if (isGreen || isRed) {
          cleanedData[idx] = 255;
          cleanedData[idx + 1] = 255;
          cleanedData[idx + 2] = 255;
          cleanedData[idx + 3] = 255;
          modified++;
        }
      }
    }
    if (modified >= 10) {
      outBuf = await sharp(cleanedData, {
        raw: { width: w, height: h, channels: ch as 4 },
      })
        .png({ compressionLevel: 3 })
        .toBuffer();
      isCleaned = true;
    }
  }

  const inkRatio = totalPixels > 0 ? nonWhitePixels / totalPixels : 0;
  const greenTickScore = Number(Math.min(1, greenPixels / Math.max(30, totalPixels * 0.015)).toFixed(3));
  const redCrossScore = Number(Math.min(1, redPixels / Math.max(30, totalPixels * 0.015)).toFixed(3));
  const hasResponseMarksOnEdge = edgeMarkPixels >= 12;

  let quality: 'HIGH' | 'MEDIUM' | 'LOW' | 'NEEDS_REVIEW' = 'HIGH';
  if (w < 24 || h < 24 || inkRatio < 0.002) {
    quality = 'LOW';
  } else if (greenPixels > 60 || redPixels > 60) {
    // If prominent colored tick/cross still remains inside crop, mark for visual check
    quality = isCleaned ? 'MEDIUM' : 'NEEDS_REVIEW';
  } else if (w < 75 || h < 50) {
    quality = 'MEDIUM';
  }

  return {
    finalBuffer: outBuf,
    width: w,
    height: h,
    quality,
    isCleaned,
    greenTickScore,
    redCrossScore,
    hasResponseMarksOnEdge,
  };
}

export async function getImageFileDimensions(
  imagePath: string
): Promise<{ width: number; height: number } | null> {
  try {
    const meta = await sharp(imagePath).metadata();
    const w = Number(meta.width || 0);
    const h = Number(meta.height || 0);
    if (w >= 4 && h >= 4) return { width: w, height: h };
    return null;
  } catch {
    return null;
  }
}

export async function cropRegionFromPageImage(params: {
  pageImagePath: string;
  pageWidth: number;
  pageHeight: number;
  bbox: NormBox1000;
  outputPath: string;
  padPx?: number;
  cleanPeripheralResponseMarks?: boolean;
  smartRefineDiagram?: boolean;
  guardBoundaryBox?: NormBox1000 | null;
}): Promise<PixelCropResult> {
  const outDir = path.dirname(params.outputPath);
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  let effectiveWidth = Number(params.pageWidth || 0);
  let effectiveHeight = Number(params.pageHeight || 0);
  const actualDims = await getImageFileDimensions(params.pageImagePath);
  if (actualDims) {
    effectiveWidth = actualDims.width;
    effectiveHeight = actualDims.height;
  }
  if (effectiveWidth < 10 || effectiveHeight < 10) {
    throw new Error('Rendered PDF page image dimensions are invalid or corrupted.');
  }

  let region = normBoxToPixels(
    params.bbox,
    effectiveWidth,
    effectiveHeight,
    params.padPx ?? 6
  );

  if (params.smartRefineDiagram) {
    try {
      const guardRegion = params.guardBoundaryBox
        ? normBoxToPixels(params.guardBoundaryBox, effectiveWidth, effectiveHeight, 12)
        : null;
      region = await refineDiagramRegionPixels({
        pageImagePath: params.pageImagePath,
        pageWidth: effectiveWidth,
        pageHeight: effectiveHeight,
        initialRegion: region,
        guardRegion,
      });
    } catch {
      // fallback cleanly to initial padded region
    }
  }

  const rawCropPng = await sharp(params.pageImagePath)
    .extract(region)
    .png({ compressionLevel: 3 })
    .toBuffer();

  const inspected = await analyzeAndCleanCropBuffer(rawCropPng, {
    cleanPeripheralResponseMarks: Boolean(params.cleanPeripheralResponseMarks),
  });

  fs.writeFileSync(params.outputPath, inspected.finalBuffer);
  const sha256 = crypto.createHash('sha256').update(inspected.finalBuffer).digest('hex').toLowerCase();

  return {
    filePath: params.outputPath,
    width: inspected.width,
    height: inspected.height,
    sha256,
    visualQualityStatus: inspected.quality,
    isCleaned: inspected.isCleaned,
    greenTickScore: inspected.greenTickScore,
    redCrossScore: inspected.redCrossScore,
    hasResponseMarksOnEdge: inspected.hasResponseMarksOnEdge,
  };
}

/**
 * Fallback pixel detector for questions where AI extracted the question block and/or option figures,
 * but missed emitting `main_diagram_box` for the stem problem figure sitting between the question text
 * and options (or beside the question text in narrow layouts).
 */
export async function detectMissingStemDiagramBox(params: {
  pageImagePath: string;
  pageWidth: number;
  pageHeight: number;
  fullBlockBox: NormBox1000;
  questionTextBox?: NormBox1000 | null;
  optionImageBoxes?: NormBox1000[];
  forceHint?: boolean;
}): Promise<NormBox1000 | null> {
  const { pageImagePath, pageWidth, pageHeight, fullBlockBox, questionTextBox, forceHint } = params;
  const optBoxes = (params.optionImageBoxes || []).filter((b) => Array.isArray(b) && b.length === 4);
  if (!pageImagePath || pageWidth < 100 || pageHeight < 100) return null;

  const [bY1, bX1, bY2, bX2] = fullBlockBox;
  const optMinY = optBoxes.length > 0 ? Math.min(...optBoxes.map((b) => b[0])) : null;

  const candidateZones: NormBox1000[] = [];

  if (questionTextBox) {
    const [tY1, tX1, tY2, tX2] = questionTextBox;
    // Zone 1: Directly below question text and strictly above option image rows (or upper-mid block)
    const belowBottom = optMinY !== null ? optMinY - 4 : forceHint ? bY1 + Math.round((bY2 - bY1) * 0.72) : 0;
    if (belowBottom - (tY2 + 4) >= 36) {
      candidateZones.push([tY2 + 4, bX1 + 2, belowBottom, bX2 - 2]);
    }
    // Zone 2: Beside question text (to the right of narrow stem text)
    if (bX2 - (tX2 + 6) >= 95) {
      const sideBottom = optMinY !== null ? optMinY - 3 : Math.max(tY2 + 12, bY1 + Math.round((bY2 - bY1) * 0.68));
      if (sideBottom - (bY1 + 4) >= 42) {
        candidateZones.push([bY1 + 4, tX2 + 6, sideBottom, bX2 - 2]);
      }
    }
    // Zone 3: Beside question text (to the left of narrow stem text)
    if (tX1 - 6 - (bX1 + 2) >= 95) {
      const sideBottom = optMinY !== null ? optMinY - 3 : Math.max(tY2 + 12, bY1 + Math.round((bY2 - bY1) * 0.68));
      if (sideBottom - (bY1 + 4) >= 42) {
        candidateZones.push([bY1 + 4, bX1 + 2, sideBottom, tX1 - 6]);
      }
    }
    // Avoid unused warning for tY1 if lint checks
    void tY1;
  } else if (optMinY !== null && forceHint) {
    // If questionTextBox wasn't provided but we know a figure is expected and options start below middle
    const estTextBottom = bY1 + Math.round((optMinY - bY1) * 0.42);
    if (optMinY - 4 - estTextBottom >= 45) {
      candidateZones.push([estTextBottom, bX1 + 2, optMinY - 4, bX2 - 2]);
    }
  }

  for (const zoneNorm of candidateZones) {
    const pxZone = normBoxToPixels(zoneNorm, pageWidth, pageHeight, 0);
    if (pxZone.width < 56 || pxZone.height < 42) continue;

    try {
      const { data, info } = await sharp(pageImagePath)
        .extract(pxZone)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

      const w = info.width;
      const h = info.height;
      const ch = info.channels;

      let minX = w;
      let minY = h;
      let maxX = -1;
      let maxY = -1;
      let inkCount = 0;

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * ch;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          if (Math.min(r, g, b) < 208 && (r + g + b) / 3 < 232) {
            inkCount++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }

      if (maxX <= minX || maxY <= minY) continue;
      const boxW = maxX - minX + 1;
      const boxH = maxY - minY + 1;
      const area = boxW * boxH;
      const density = inkCount / Math.max(1, area);

      // Must represent a substantive graphic/diagram (not stray single-line underline or speck)
      if (boxW < 48 || boxH < 40 || inkCount < 140 || density < 0.01 || boxW / boxH > 10 || boxH / boxW > 10) {
        continue;
      }

      const absMinX = Math.max(0, pxZone.left + minX - 6);
      const absMinY = Math.max(0, pxZone.top + minY - 6);
      const absMaxX = Math.min(pageWidth, pxZone.left + maxX + 7);
      const absMaxY = Math.min(pageHeight, pxZone.top + maxY + 7);

      const candidateNorm = clampNormBox([
        Math.round((absMinY / pageHeight) * 1000),
        Math.round((absMinX / pageWidth) * 1000),
        Math.round((absMaxY / pageHeight) * 1000),
        Math.round((absMaxX / pageWidth) * 1000),
      ]);
      if (!candidateNorm) continue;

      // Never collide with existing option boxes or question text box
      if (optBoxes.some((ob) => computeBboxIoU(candidateNorm, ob) > 0.15)) continue;
      if (questionTextBox && computeBboxIoU(candidateNorm, questionTextBox) > 0.25) continue;

      return candidateNorm;
    } catch {
      // continue checking next zone
    }
  }

  return null;
}

export async function saveUploadedImageAsset(params: {
  sourceBuffer: Buffer;
  outputPath: string;
}): Promise<{ filePath: string; width: number; height: number; sha256: string }> {
  const outDir = path.dirname(params.outputPath);
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }
  const pngBuffer = await sharp(params.sourceBuffer).rotate().png({ compressionLevel: 3 }).toBuffer();
  const meta = await sharp(pngBuffer).metadata();
  fs.writeFileSync(params.outputPath, pngBuffer);
  const sha256 = crypto.createHash('sha256').update(pngBuffer).digest('hex').toLowerCase();
  return {
    filePath: params.outputPath,
    width: Number(meta.width || 0),
    height: Number(meta.height || 0),
    sha256,
  };
}
