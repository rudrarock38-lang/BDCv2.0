import * as XLSX from 'xlsx';

function cleanRowObject(row: Record<string, any>): Record<string, any> {
  const cleaned: Record<string, any> = {};
  for (const [rawKey, val] of Object.entries(row || {})) {
    const key = String(rawKey).replace(/^\uFEFF/, '').trim();
    if (!key) continue;
    cleaned[key] = typeof val === 'string' ? val.trim() : val;
  }
  return cleaned;
}

function isRowNonEmpty(row: Record<string, any>): boolean {
  return Object.values(row).some((v) => String(v ?? '').trim().length > 0);
}

/**
 * Parses CSV, TSV, XLSX, XLS, or JSON question/student files while preserving
 * UTF-8 Hindi Devanagari characters and stripping BOMs / empty trailing rows.
 */
export async function parseSpreadsheetFile(file: File): Promise<Record<string, any>[]> {
  const lowerName = file.name.toLowerCase();

  if (lowerName.endsWith('.json')) {
    const text = (await file.text()).replace(/^\uFEFF/, '').trim();
    if (!text) return [];
    const parsed = JSON.parse(text);
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.questions)
      ? parsed.questions
      : Array.isArray(parsed?.rows)
      ? parsed.rows
      : [parsed];
    return arr.map((r: any) => cleanRowObject(r)).filter(isRowNonEmpty);
  }

  let workbook: XLSX.WorkBook;
  if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv') || lowerName.endsWith('.txt')) {
    // Read as UTF-8 text with raw: true so Devanagari, percentages ("12.5%"), and fractions ("3/4") stay verbatim strings
    const rawText = (await file.text()).replace(/^\uFEFF/, '');
    if (!rawText.trim()) return [];
    workbook = XLSX.read(rawText, { type: 'string', raw: true });
  } else {
    const buf = await file.arrayBuffer();
    workbook = XLSX.read(buf, { type: 'array', cellDates: false });
  }

  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];
  const worksheet = workbook.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json<Record<string, any>>(worksheet, { defval: '', raw: false });
  return rows.map(cleanRowObject).filter(isRowNonEmpty);
}

export function fileToCleanBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf('base64,');
      resolve(idx >= 0 ? res.slice(idx + 7) : res);
    };
    reader.onerror = () => reject(new Error(`Failed to read file "${file.name}".`));
    reader.readAsDataURL(file);
  });
}
