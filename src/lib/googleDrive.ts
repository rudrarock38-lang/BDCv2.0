import {
  getGoogleAccessToken,
  clearGoogleAccessToken,
  hasGoogleDriveToken,
  connectGoogleDrive,
} from './googleAuth';
import { getAuthToken } from '../api/client';

export interface DriveUploadResult {
  success: boolean;
  fileId: string;
  directUrl: string;
  webViewLink: string;
  provider: 'google_drive' | 'local_server';
  folderName?: string;
  folderPath?: string;
  folderId?: string | null;
}

export const DRIVE_EXAM_IMAGES_ROOT = 'Pariksha CBT Exam Images';
export const DRIVE_SOURCE_PDF_FOLDER_NAME = 'Pariksha CBT Source PDFs';

const ALLOWED_RASTER_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
]);

export function sanitizeDriveFolderSegment(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[/\\:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, 80);
}

export function resolveExamSubjectFolderSegments(examName?: string | null, subjectName?: string | null): string[] {
  const segments: string[] = [DRIVE_EXAM_IMAGES_ROOT];
  const cleanExam = sanitizeDriveFolderSegment(examName);
  const cleanSubject = sanitizeDriveFolderSegment(subjectName);

  if (cleanExam && cleanExam.toLowerCase() !== DRIVE_EXAM_IMAGES_ROOT.toLowerCase()) {
    segments.push(cleanExam);
  }
  if (cleanSubject && cleanSubject.toLowerCase() !== DRIVE_EXAM_IMAGES_ROOT.toLowerCase()) {
    if (!cleanExam || cleanSubject.toLowerCase() !== cleanExam.toLowerCase()) {
      segments.push(cleanSubject);
    }
  }
  return segments;
}

export function formatDriveFolderPath(examName?: string | null, subjectName?: string | null): string {
  return resolveExamSubjectFolderSegments(examName, subjectName).join(' / ');
}

async function rasterizeSvgDataUrlToPngFile(dataUrl: string, filenameBase = 'diagram'): Promise<File> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = Math.max(img.naturalWidth || img.width || 600, 400);
        const h = Math.max(img.naturalHeight || img.height || 420, 280);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable'));
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob((blob) => {
          if (!blob) {
            reject(new Error('Failed to rasterize SVG diagram'));
            return;
          }
          resolve(new File([blob], `${filenameBase}.png`, { type: 'image/png' }));
        }, 'image/png');
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => reject(new Error('Could not decode SVG diagram for rasterization'));
    img.src = dataUrl;
  });
}

export async function dataUrlToUploadableFile(dataUrl: string, filenameBase = 'diagram'): Promise<File> {
  const match = dataUrl.match(/^data:([^;,]+)(;base64)?,(.*)$/is);
  if (!match) {
    throw new Error('Invalid data URL image');
  }
  const mime = match[1].toLowerCase();
  if (mime === 'image/svg+xml') {
    try {
      return await rasterizeSvgDataUrlToPngFile(dataUrl, filenameBase);
    } catch {
      const res = await fetch(dataUrl);
      const blob = await res.blob();
      return new File([blob], `${filenameBase}.svg`, { type: 'image/svg+xml' });
    }
  }
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  const ext = mime.includes('png')
    ? 'png'
    : mime.includes('webp')
    ? 'webp'
    : mime.includes('gif')
    ? 'gif'
    : 'jpg';
  return new File([blob], `${filenameBase}.${ext}`, { type: mime });
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const clean = result.includes('base64,') ? result.split('base64,')[1] : result;
      resolve(clean);
    };
    reader.onerror = () => reject(new Error('Failed to read file as base64'));
    reader.readAsDataURL(file);
  });
}

const folderIdCache = new Map<string, string>();
const folderPromiseCache = new Map<string, Promise<string | null>>();
let lastFolderCacheToken: string | null = null;

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function getOrCreateDriveFolder(
  folderName: string,
  token: string,
  parentId?: string | null
): Promise<string | null> {
  if (lastFolderCacheToken !== token) {
    folderIdCache.clear();
    folderPromiseCache.clear();
    lastFolderCacheToken = token;
  }
  const cleanName = sanitizeDriveFolderSegment(folderName) || DRIVE_EXAM_IMAGES_ROOT;
  const cacheKey = `${parentId || 'root'}:${cleanName.toLowerCase()}`;
  const cached = folderIdCache.get(cacheKey);
  if (cached) return cached;

  const inflight = folderPromiseCache.get(cacheKey);
  if (inflight) return inflight;

  const promise = (async (): Promise<string | null> => {
    try {
      const escapedName = escapeDriveQueryValue(cleanName);
      const parentClause = parentId ? `'${escapeDriveQueryValue(parentId)}' in parents and ` : '';
      const query = encodeURIComponent(
        `${parentClause}name = '${escapedName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
      );
      const searchRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name,parents)&orderBy=createdTime`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (searchRes.status === 401) {
        clearGoogleAccessToken();
        const err: any = new Error('Google Drive session expired. Please reconnect Google Drive and try again.');
        err.code = 'DRIVE_AUTH_REQUIRED';
        throw err;
      }
      if (searchRes.ok) {
        const data = await searchRes.json();
        if (data.files && data.files.length > 0) {
          const existingId = data.files[0].id as string;
          folderIdCache.set(cacheKey, existingId);
          return existingId;
        }
      }

      const body: Record<string, any> = {
        name: cleanName,
        mimeType: 'application/vnd.google-apps.folder',
      };
      if (parentId) {
        body.parents = [parentId];
      }

      const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      if (createRes.status === 401) {
        clearGoogleAccessToken();
        const err: any = new Error('Google Drive session expired. Please reconnect Google Drive and try again.');
        err.code = 'DRIVE_AUTH_REQUIRED';
        throw err;
      }
      if (!createRes.ok) return null;
      const folder = await createRes.json();
      if (folder.id) {
        folderIdCache.set(cacheKey, folder.id);
      }
      return folder.id || null;
    } finally {
      folderPromiseCache.delete(cacheKey);
    }
  })();

  folderPromiseCache.set(cacheKey, promise);
  return promise;
}

async function ensureDriveFolderPath(
  folderOrSegments: string | string[],
  token: string
): Promise<{ folderId: string | null; folderName: string; folderPath: string }> {
  const rawSegments = Array.isArray(folderOrSegments) ? folderOrSegments : [folderOrSegments];
  const segments = rawSegments.map((s) => sanitizeDriveFolderSegment(s)).filter(Boolean);
  if (segments.length === 0) {
    segments.push(DRIVE_EXAM_IMAGES_ROOT);
  }

  let currentParentId: string | null = null;
  for (const seg of segments) {
    const nextId = await getOrCreateDriveFolder(seg, token, currentParentId);
    if (!nextId) {
      return {
        folderId: currentParentId,
        folderName: segments[segments.length - 1],
        folderPath: segments.join(' / '),
      };
    }
    currentParentId = nextId;
  }

  return {
    folderId: currentParentId,
    folderName: segments[segments.length - 1],
    folderPath: segments.join(' / '),
  };
}

export async function uploadFileToDrive(
  file: File,
  folderOrSegments: string | string[] = DRIVE_EXAM_IMAGES_ROOT,
  options: { strictDrive?: boolean; autoConnect?: boolean } = {}
): Promise<DriveUploadResult> {
  const strictDrive = options.strictDrive === true;
  let uploadFile = file;
  const isImage = file.type.startsWith('image/') || file.name.toLowerCase().endsWith('.svg');

  if (isImage && file.type && !ALLOWED_RASTER_IMAGE_TYPES.has(file.type.toLowerCase()) && !file.name.toLowerCase().endsWith('.svg')) {
    throw new Error('Only PNG, JPG, WEBP, GIF, or SVG images are supported for exam diagrams.');
  }

  // Convert SVG images to PNG so Google Drive lh3 thumbnails render everywhere cleanly
  if (file.type.toLowerCase() === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg')) {
    try {
      const svgDataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read SVG file'));
        reader.readAsDataURL(file);
      });
      uploadFile = await rasterizeSvgDataUrlToPngFile(svgDataUrl, file.name.replace(/\.svg$/i, '') || 'diagram');
    } catch {
      uploadFile = file;
    }
  }

  let googleToken = await getGoogleAccessToken();
  if (!googleToken && options.autoConnect) {
    googleToken = await connectGoogleDrive();
  }

  if (!googleToken && strictDrive) {
    const err: any = new Error(
      'Google Drive is not connected yet. Click "Connect Google Drive" so question diagrams automatically upload to Google Drive (not Firebase).'
    );
    err.code = 'DRIVE_AUTH_REQUIRED';
    throw err;
  }

  if (googleToken) {
    try {
      const resolvedFolder = await ensureDriveFolderPath(folderOrSegments, googleToken);
      if (strictDrive && !resolvedFolder.folderId) {
        throw new Error(
          `Could not locate or create Google Drive folder "${resolvedFolder.folderPath}". Please reconnect Google Drive and try again.`
        );
      }
      const metadata: Record<string, any> = {
        name: `${Date.now()}_${uploadFile.name}`,
        mimeType:
          uploadFile.type ||
          (uploadFile.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream'),
      };
      if (resolvedFolder.folderId) {
        metadata.parents = [resolvedFolder.folderId];
      }

      const form = new FormData();
      form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
      form.append('file', uploadFile);

      const uploadRes = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,parents,webViewLink,webContentLink',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${googleToken}` },
          body: form,
        }
      );

      if (uploadRes.status === 401) {
        clearGoogleAccessToken();
        const err: any = new Error('Google Drive session expired. Please reconnect Google Drive and upload again.');
        err.code = 'DRIVE_AUTH_REQUIRED';
        throw err;
      }

      if (!uploadRes.ok) {
        const errJson = await uploadRes.json().catch(() => ({}));
        const msg = errJson?.error?.message || `Google Drive upload failed (HTTP ${uploadRes.status})`;
        if (strictDrive) {
          throw new Error(msg);
        }
      } else {
        const uploaded = await uploadRes.json();
        const fileId = uploaded.id;

        let permOk = false;
        for (let attempt = 0; attempt < 2 && !permOk; attempt++) {
          try {
            const permRes = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}/permissions`, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${googleToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ role: 'reader', type: 'anyone' }),
            });
            permOk = permRes.ok;
          } catch {
            // retry once
          }
          if (!permOk && attempt === 0) {
            await new Promise((r) => setTimeout(r, 300));
          }
        }

        const webViewLink = uploaded.webViewLink || `https://drive.google.com/file/d/${fileId}/view`;
        const directUrl = isImage
          ? `https://drive.google.com/thumbnail?id=${fileId}&sz=w1600`
          : uploaded.webContentLink || webViewLink;

        return {
          success: true,
          fileId,
          directUrl,
          webViewLink,
          provider: 'google_drive',
          folderName: resolvedFolder.folderName,
          folderPath: resolvedFolder.folderPath,
          folderId: resolvedFolder.folderId,
        };
      }
    } catch (err: any) {
      if (strictDrive || err?.code === 'DRIVE_AUTH_REQUIRED') {
        throw err;
      }
      console.warn('[Google Drive] Falling back to local portal upload:', err);
    }
  }

  // Only reached when strictDrive is explicitly false (non-diagram documents)
  const formData = new FormData();
  formData.append('file', uploadFile);
  const authToken = getAuthToken();
  const res = await fetch('/api/uploads', {
    method: 'POST',
    headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
    body: formData,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Upload failed' }));
    throw new Error(err.error || 'Failed to upload file');
  }

  const data = await res.json();
  return {
    success: true,
    fileId: data.fileId || data.filename,
    directUrl: data.url,
    webViewLink: data.url,
    provider: 'local_server',
  };
}

export interface DriveSubjectFolderInfo {
  id: string;
  name: string;
  webViewLink: string;
  imageCount: number;
}

export interface DriveExamFolderInfo {
  id: string;
  name: string;
  webViewLink: string;
  subjects: DriveSubjectFolderInfo[];
  directImageCount: number;
}

export interface DriveStructureSummary {
  rootFolderId: string | null;
  rootWebViewLink: string | null;
  examFolders: DriveExamFolderInfo[];
  totalFolders: number;
  totalImages: number;
}

export interface DriveConnectionTestResult {
  connected: boolean;
  latencyMs: number;
  email: string | null;
  displayName?: string | null;
  rootFolderId?: string | null;
  rootWebViewLink?: string | null;
  error?: string;
}

export async function testGoogleDriveConnection(): Promise<DriveConnectionTestResult> {
  const token = await getGoogleAccessToken();
  if (!token) {
    return {
      connected: false,
      latencyMs: 0,
      email: null,
      error: 'No active Google Drive Gmail session. Click "Connect Gmail" to authorize.',
    };
  }

  const startedAt = Date.now();
  const rootQuery = encodeURIComponent(
    `name = '${escapeDriveQueryValue(DRIVE_EXAM_IMAGES_ROOT)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${rootQuery}&fields=files(id,name,webViewLink)&pageSize=5`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  const latencyMs = Date.now() - startedAt;

  if (res.status === 401) {
    clearGoogleAccessToken();
    return {
      connected: false,
      latencyMs,
      email: null,
      error: 'Google Drive session expired. Please reconnect your Gmail account.',
    };
  }

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    return {
      connected: false,
      latencyMs,
      email: null,
      error: errJson?.error?.message || `Google Drive API returned HTTP ${res.status}`,
    };
  }

  const data = await res.json();
  const rootFolder = data.files?.[0] || null;

  let email: string | null = null;
  let displayName: string | null = null;
  try {
    const aboutRes = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (aboutRes.ok) {
      const aboutData = await aboutRes.json();
      email = aboutData?.user?.emailAddress || null;
      displayName = aboutData?.user?.displayName || null;
    }
  } catch {
    // non-fatal if Drive about metadata is unavailable
  }

  return {
    connected: true,
    latencyMs,
    email,
    displayName,
    rootFolderId: rootFolder?.id || null,
    rootWebViewLink: rootFolder?.webViewLink || (rootFolder?.id ? `https://drive.google.com/drive/folders/${rootFolder.id}` : null),
  };
}

export async function listDriveExamFoldersSummary(): Promise<DriveStructureSummary> {
  const token = await getGoogleAccessToken();
  if (!token) {
    return {
      rootFolderId: null,
      rootWebViewLink: null,
      examFolders: [],
      totalFolders: 0,
      totalImages: 0,
    };
  }

  const rootQuery = encodeURIComponent(
    `name = '${escapeDriveQueryValue(DRIVE_EXAM_IMAGES_ROOT)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const rootRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${rootQuery}&fields=files(id,name,webViewLink)&pageSize=5`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (rootRes.status === 401) {
    clearGoogleAccessToken();
    const err: any = new Error('Google Drive session expired. Please reconnect Gmail.');
    err.code = 'DRIVE_AUTH_REQUIRED';
    throw err;
  }
  if (!rootRes.ok) {
    throw new Error(`Failed to read Google Drive folders (HTTP ${rootRes.status})`);
  }

  const rootData = await rootRes.json();
  const rootFolder = rootData.files?.[0];
  if (!rootFolder?.id) {
    return {
      rootFolderId: null,
      rootWebViewLink: null,
      examFolders: [],
      totalFolders: 0,
      totalImages: 0,
    };
  }

  const rootId = String(rootFolder.id);
  const childrenQuery = encodeURIComponent(
    `'${escapeDriveQueryValue(rootId)}' in parents and trashed = false`
  );
  const childrenRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${childrenQuery}&fields=files(id,name,mimeType,webViewLink)&pageSize=100&orderBy=name`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (childrenRes.status === 401) {
    clearGoogleAccessToken();
    const err: any = new Error('Google Drive session expired.');
    err.code = 'DRIVE_AUTH_REQUIRED';
    throw err;
  }
  const childrenData = childrenRes.ok ? await childrenRes.json() : { files: [] };
  const childItems: any[] = Array.isArray(childrenData.files) ? childrenData.files : [];

  const folderMime = 'application/vnd.google-apps.folder';
  const subFoldersRaw = childItems.filter((f) => f.mimeType === folderMime).slice(0, 25);
  let totalImages = childItems.filter((f) => f.mimeType !== folderMime).length;
  let totalFolders = subFoldersRaw.length;

  const examFolders: DriveExamFolderInfo[] = await Promise.all(
    subFoldersRaw.map(async (ef) => {
      const efQuery = encodeURIComponent(
        `'${escapeDriveQueryValue(String(ef.id))}' in parents and trashed = false`
      );
      const efRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${efQuery}&fields=files(id,name,mimeType,webViewLink)&pageSize=100&orderBy=name`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const efData = efRes.ok ? await efRes.json() : { files: [] };
      const efItems: any[] = Array.isArray(efData.files) ? efData.files : [];
      const subjectDirs = efItems.filter((item) => item.mimeType === folderMime).slice(0, 20);
      const directImageCount = efItems.filter((item) => item.mimeType !== folderMime).length;
      totalImages += directImageCount;
      totalFolders += subjectDirs.length;

      const subjects: DriveSubjectFolderInfo[] = await Promise.all(
        subjectDirs.map(async (sf) => {
          const sfQuery = encodeURIComponent(
            `'${escapeDriveQueryValue(String(sf.id))}' in parents and mimeType != '${folderMime}' and trashed = false`
          );
          const sfRes = await fetch(
            `https://www.googleapis.com/drive/v3/files?q=${sfQuery}&fields=files(id)&pageSize=100`,
            { headers: { Authorization: `Bearer ${token}` } }
          );
          const sfData = sfRes.ok ? await sfRes.json() : { files: [] };
          const imgCount = Array.isArray(sfData.files) ? sfData.files.length : 0;
          totalImages += imgCount;
          return {
            id: String(sf.id),
            name: String(sf.name),
            webViewLink: sf.webViewLink || `https://drive.google.com/drive/folders/${sf.id}`,
            imageCount: imgCount,
          };
        })
      );

      return {
        id: String(ef.id),
        name: String(ef.name),
        webViewLink: ef.webViewLink || `https://drive.google.com/drive/folders/${ef.id}`,
        subjects,
        directImageCount,
      };
    })
  );

  return {
    rootFolderId: rootId,
    rootWebViewLink: rootFolder.webViewLink || `https://drive.google.com/drive/folders/${rootId}`,
    examFolders,
    totalFolders,
    totalImages,
  };
}

export interface ImageDriveUploadOptions {
  examName?: string | null;
  subjectName?: string | null;
  folderSegments?: string[];
  autoConnect?: boolean;
}

export async function uploadImageToDrive(
  file: File,
  options?: ImageDriveUploadOptions
): Promise<DriveUploadResult> {
  const segments =
    options?.folderSegments && options.folderSegments.length > 0
      ? options.folderSegments
      : resolveExamSubjectFolderSegments(options?.examName, options?.subjectName);

  return uploadFileToDrive(file, segments, {
    strictDrive: true,
    autoConnect: options?.autoConnect !== false,
  });
}

export async function uploadDataUrlImageToDrive(
  dataUrl: string,
  options?: ImageDriveUploadOptions & { filenameBase?: string }
): Promise<DriveUploadResult> {
  const file = await dataUrlToUploadableFile(dataUrl, options?.filenameBase || 'pasted_diagram');
  return uploadImageToDrive(file, options);
}

export async function uploadSourcePdfToDrive(file: File): Promise<DriveUploadResult> {
  const isPdf =
    file.type.toLowerCase() === 'application/pdf' ||
    file.name.toLowerCase().endsWith('.pdf');
  if (!isPdf) {
    throw new Error('Only PDF (.pdf) documents are supported for Source PYQ PDF Archival.');
  }
  return uploadFileToDrive(file, DRIVE_SOURCE_PDF_FOLDER_NAME, { strictDrive: true });
}

const IMAGE_FIELD_KEYS = [
  'image_url',
  'image',
  'diagram',
  'diagram_url',
  'option_a_image_url',
  'option_b_image_url',
  'option_c_image_url',
  'option_d_image_url',
  'opt_a_image',
  'opt_b_image',
  'opt_c_image',
  'opt_d_image',
  'option_a_image',
  'option_b_image',
  'option_c_image',
  'option_d_image',
];

const DATA_IMAGE_REGEX = /^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,/i;

export function hasEmbeddedDiagramsInRows(rows: Record<string, any>[]): boolean {
  if (!Array.isArray(rows) || rows.length === 0) return false;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    for (const key of IMAGE_FIELD_KEYS) {
      const val = row[key];
      if (typeof val === 'string' && DATA_IMAGE_REGEX.test(val.trim())) {
        return true;
      }
    }
  }
  return false;
}

export interface BulkDiagramResolutionOptions {
  examName?: string | null;
  resolveExamName?: (row: Record<string, any>) => string | undefined | null;
  resolveSubjectName?: (row: Record<string, any>) => string | undefined | null;
  autoConnect?: boolean;
  onProgress?: (completed: number, total: number) => void;
}

/**
 * Automatically uploads any embedded data:image/... diagrams in bulk CSV/JSON/AI rows
 * to Google Drive inside "Pariksha CBT Exam Images / <Exam Name> / <Subject Name>",
 * auto-connecting Google Drive first if needed, so clean Drive URLs are pasted into rows.
 */
export async function resolveDiagramUrlsForBulkRows<T extends Record<string, any>>(
  rows: T[],
  optionsOrCallback?: BulkDiagramResolutionOptions | ((completed: number, total: number) => void)
): Promise<{ rows: T[]; uploadedCount: number; failedCount: number }> {
  const options: BulkDiagramResolutionOptions =
    typeof optionsOrCallback === 'function' ? { onProgress: optionsOrCallback } : optionsOrCallback || {};

  if (!Array.isArray(rows) || rows.length === 0) {
    return { rows, uploadedCount: 0, failedCount: 0 };
  }

  interface PendingDiagramTask {
    cacheKey: string;
    dataUrl: string;
    examName?: string | null;
    subjectName?: string | null;
  }

  const tasks: PendingDiagramTask[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const rowExam =
      options.resolveExamName?.(row) ||
      options.examName ||
      row.source_exam ||
      row.exam_name ||
      row.exam ||
      '';
    const rowSubject =
      options.resolveSubjectName?.(row) ||
      row.subjectName ||
      row.subject_name ||
      row.subject ||
      '';
    const folderPath = formatDriveFolderPath(rowExam, rowSubject);

    for (const key of IMAGE_FIELD_KEYS) {
      const val = row[key];
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (DATA_IMAGE_REGEX.test(trimmed)) {
          const cacheKey = `${folderPath}::${trimmed}`;
          if (!seen.has(cacheKey)) {
            seen.add(cacheKey);
            tasks.push({
              cacheKey,
              dataUrl: trimmed,
              examName: rowExam,
              subjectName: rowSubject,
            });
          }
        }
      }
    }
  }

  if (tasks.length === 0) {
    return { rows, uploadedCount: 0, failedCount: 0 };
  }

  if (!hasGoogleDriveToken()) {
    if (options.autoConnect !== false) {
      try {
        await connectGoogleDrive();
      } catch {
        return { rows, uploadedCount: 0, failedCount: tasks.length };
      }
    } else {
      return { rows, uploadedCount: 0, failedCount: 0 };
    }
  }

  const resolvedMap = new Map<string, string>();
  let uploadedCount = 0;
  let failedCount = 0;
  let completed = 0;
  let authAborted = false;

  const CONCURRENCY = 3;
  let cursor = 0;

  async function worker() {
    while (cursor < tasks.length && !authAborted) {
      const idx = cursor++;
      const task = tasks[idx];
      try {
        const file = await dataUrlToUploadableFile(task.dataUrl, `cbt_diagram_${idx + 1}`);
        let res: DriveUploadResult | null = null;
        const uploadOpts: ImageDriveUploadOptions = {
          examName: task.examName,
          subjectName: task.subjectName,
          autoConnect: false,
        };
        try {
          res = await uploadImageToDrive(file, uploadOpts);
        } catch (firstErr: any) {
          if (firstErr?.code === 'DRIVE_AUTH_REQUIRED') {
            throw firstErr;
          }
          await new Promise((r) => setTimeout(r, 350));
          res = await uploadImageToDrive(file, uploadOpts);
        }
        if (res.success && res.directUrl) {
          resolvedMap.set(task.cacheKey, res.directUrl);
          uploadedCount++;
        } else {
          failedCount++;
        }
      } catch (err: any) {
        failedCount++;
        if (err?.code === 'DRIVE_AUTH_REQUIRED') {
          authAborted = true;
        }
      } finally {
        completed++;
        options.onProgress?.(completed, tasks.length);
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, () => worker())
  );

  if (resolvedMap.size === 0) {
    return { rows, uploadedCount, failedCount };
  }

  const nextRows = rows.map((row) => {
    if (!row || typeof row !== 'object') return row;
    const rowExam =
      options.resolveExamName?.(row) ||
      options.examName ||
      row.source_exam ||
      row.exam_name ||
      row.exam ||
      '';
    const rowSubject =
      options.resolveSubjectName?.(row) ||
      row.subjectName ||
      row.subject_name ||
      row.subject ||
      '';
    const folderPath = formatDriveFolderPath(rowExam, rowSubject);

    let mutated = false;
    const copy: Record<string, any> = { ...row };
    for (const key of IMAGE_FIELD_KEYS) {
      const val = copy[key];
      if (typeof val === 'string') {
        const mapped = resolvedMap.get(`${folderPath}::${val.trim()}`);
        if (mapped) {
          copy[key] = mapped;
          mutated = true;
        }
      }
    }
    return (mutated ? copy : row) as T;
  });

  return { rows: nextRows, uploadedCount, failedCount };
}
