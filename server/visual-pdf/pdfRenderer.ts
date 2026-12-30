import crypto from 'crypto';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';

const execFileAsync = promisify(execFile);

export interface PdfInspectionResult {
  totalPages: number;
  sha256: string;
  fileSizeBytes: number;
  pageDimensions: Array<{ pageNumber: number; widthPt: number; heightPt: number }>;
}

export interface RenderedPageResult {
  pageNumber: number;
  imagePath: string;
  width: number;
  height: number;
  dpi: number;
}

export function isValidPdfBytes(buf: Buffer): boolean {
  if (!buf || buf.length < 8) return false;
  const head = buf.subarray(0, 1024).toString('latin1');
  return head.includes('%PDF-');
}

export async function inspectSourcePdf(filePath: string): Promise<PdfInspectionResult> {
  if (!fs.existsSync(filePath)) {
    throw new Error('Source PDF file not found on server storage.');
  }
  const buf = fs.readFileSync(filePath);
  if (!isValidPdfBytes(buf)) {
    throw new Error('Invalid PDF file: missing %PDF- header signature.');
  }

  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await PDFDocument.load(buf, { ignoreEncryption: false });
  } catch (err: any) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('encrypt') || msg.includes('password')) {
      throw new Error('PDF is password-protected or encrypted. Please unlock the PDF before uploading.');
    }
    throw new Error(`Corrupted or unreadable PDF: ${err?.message || 'PDFDocument load failed'}`);
  }

  const totalPages = pdfDoc.getPageCount();
  if (!totalPages || totalPages < 1) {
    throw new Error('PDF contains 0 pages.');
  }

  const pageDimensions = pdfDoc.getPages().map((page, idx) => {
    const { width, height } = page.getSize();
    return {
      pageNumber: idx + 1,
      widthPt: Math.round(width),
      heightPt: Math.round(height),
    };
  });

  const sha256 = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
  return {
    totalPages,
    sha256,
    fileSizeBytes: buf.length,
    pageDimensions,
  };
}

export function computeAdaptiveDpi(widthPt: number, heightPt: number, targetDpi = 300): number {
  const maxPt = Math.max(widthPt || 612, heightPt || 792);
  // Allow crisp 300-360 DPI renders on standard A4/Letter pages; cap giant sheets at 4200px max edge
  const projectedMaxPx = (maxPt / 72) * targetDpi;
  if (projectedMaxPx <= 4200) return targetDpi;
  return Math.max(150, Math.floor((4200 * 72) / maxPt));
}

/**
 * Generates an OCR-enhanced contrast-normalized + sharpened PNG buffer
 * for scanned, skewed, watermarked, or faint-ink PDF pages without modifying
 * the original rendered PNG used for diagram cropping.
 */
export async function enhancePageImageForOcr(pageImagePath: string): Promise<Buffer> {
  return sharp(pageImagePath)
    .flatten({ background: '#ffffff' })
    .normalize()
    .sharpen({ sigma: 1.15 })
    .png({ compressionLevel: 3 })
    .toBuffer();
}

export async function renderPdfPageToPng(params: {
  pdfPath: string;
  pageNumber: number;
  outputPngPath: string;
  dpi?: number;
  widthPt?: number;
  heightPt?: number;
}): Promise<RenderedPageResult> {
  const outDir = path.dirname(params.outputPngPath);
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const effectiveDpi =
    params.dpi || computeAdaptiveDpi(params.widthPt || 612, params.heightPt || 792, 300);

  const args = [
    '-dSAFER',
    '-dBATCH',
    '-dNOPAUSE',
    '-sDEVICE=png16m',
    '-dTextAlphaBits=4',
    '-dGraphicsAlphaBits=4',
    `-r${effectiveDpi}`,
    `-dFirstPage=${params.pageNumber}`,
    `-dLastPage=${params.pageNumber}`,
    `-sOutputFile=${params.outputPngPath}`,
    params.pdfPath,
  ];

  try {
    await execFileAsync('gs', args, { timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
  } catch (err: any) {
    throw new Error(
      `Ghostscript failed rendering page ${params.pageNumber}: ${err?.stderr || err?.message || 'gs execution error'}`
    );
  }

  if (!fs.existsSync(params.outputPngPath)) {
    throw new Error(`Rendered image missing after Ghostscript completed page ${params.pageNumber}.`);
  }

  const meta = await sharp(params.outputPngPath).metadata();
  const width = Number(meta.width || 0);
  const height = Number(meta.height || 0);
  if (width < 50 || height < 50) {
    throw new Error(`Rendered page ${params.pageNumber} produced invalid dimensions (${width}x${height}).`);
  }

  return {
    pageNumber: params.pageNumber,
    imagePath: params.outputPngPath,
    width,
    height,
    dpi: effectiveDpi,
  };
}

export async function extractSinglePagePdfBuffer(
  pdfPath: string,
  pageNumber: number
): Promise<Buffer | null> {
  try {
    const srcBytes = fs.readFileSync(pdfPath);
    const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
    const zeroIdx = pageNumber - 1;
    if (zeroIdx < 0 || zeroIdx >= srcDoc.getPageCount()) return null;
    const singleDoc = await PDFDocument.create();
    const [copied] = await singleDoc.copyPages(srcDoc, [zeroIdx]);
    singleDoc.addPage(copied);
    const bytes = await singleDoc.save();
    return Buffer.from(bytes);
  } catch {
    return null;
  }
}
