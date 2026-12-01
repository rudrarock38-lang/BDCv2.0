import { getGoogleAccessToken, clearGoogleAccessToken, hasGoogleDriveToken } from './googleAuth';
import { getAuthToken } from '../api/client';

export interface DriveUploadResult {
  success: boolean;
  fileId: string;
  directUrl: string;
  webViewLink: string;
  provider: 'google_drive' | 'local_server';
}

const ALLOWED_RASTER_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
]);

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

async function dataUrlToUploadableFile(dataUrl: string, filenameBase = 'diagram'): Promise<File> {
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

async function getOrCreateDriveFolder(folderName: string, token: string): Promise<string | null> {
  const cacheKey = `${token.slice(-16)}:${folderName}`;
  const cached = folderIdCache.get(cacheKey);
  if (cached) return cached;

  const inflight = folderPromiseCache.get(cacheKey);
  if (inflight) return inflight;

  const promise = (async (): Promise<string | null> => {
    try {
      const query = encodeURIComponent(
        `name = '${folderName.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
      );
      const searchRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name)`,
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

      const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: folderName,
          mimeType: 'application/vnd.google-apps.folder',
        }),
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

export async function uploadFileToDrive(
  file: File,
  folderName: string = 'Pariksha CBT Exam Images',
  options: { strictDrive?: boolean } = {}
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

  const googleToken = await getGoogleAccessToken();

  if (!googleToken && strictDrive) {
    const err: any = new Error(
      'Google Drive is not connected yet. Click "Connect Google Drive" so question diagrams automatically upload to Google Drive (not Firebase).'
    );
    err.code = 'DRIVE_AUTH_REQUIRED';
    throw err;
  }

  if (googleToken) {
    try {
      const folderId = await getOrCreateDriveFolder(folderName, googleToken);
      const metadata: Record<string, any> = {
        name: `${Date.now()}_${uploadFile.name}`,
        mimeType: uploadFile.type || 'application/octet-stream',
      };
      if (folderId) {
        metadata.parents = [folderId];
      }

      const form = new FormData();
      form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
      form.append('file', uploadFile);

      const uploadRes = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink,webContentLink',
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

        await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}/permissions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${googleToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ role: 'reader', type: 'anyone' }),
        }).catch(() => {});

        const directUrl = isImage
          ? `https://lh3.googleusercontent.com/d/${fileId}=s1600`
          : uploaded.webViewLink || `https://drive.google.com/file/d/${fileId}/view`;

        return {
          success: true,
          fileId,
          directUrl,
          webViewLink: uploaded.webViewLink || `https://drive.google.com/file/d/${fileId}/view`,
          provider: 'google_drive',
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

export async function uploadImageToDrive(file: File): Promise<DriveUploadResult> {
  return uploadFileToDrive(file, 'Pariksha CBT Exam Images', { strictDrive: true });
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

/**
 * When Google Drive is connected, automatically uploads any embedded data:image/...
 * diagrams in bulk CSV/JSON rows to Google Drive ("Pariksha CBT Exam Images") so
 * Drive URLs (not base64) are stored in SQLite + Firestore.
 * If Drive is not connected or an upload hits an auth error, returns rows cleanly
 * so the backend persists safe local /uploads/diag_*.ext URLs instead of dropping them.
 */
export async function resolveDiagramUrlsForBulkRows<T extends Record<string, any>>(
  rows: T[],
  onProgress?: (completed: number, total: number) => void
): Promise<{ rows: T[]; uploadedCount: number; failedCount: number }> {
  if (!Array.isArray(rows) || rows.length === 0 || !hasGoogleDriveToken()) {
    return { rows, uploadedCount: 0, failedCount: 0 };
  }

  const uniqueDataUrls: string[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    for (const key of IMAGE_FIELD_KEYS) {
      const val = row[key];
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,/i.test(trimmed) && !seen.has(trimmed)) {
          seen.add(trimmed);
          uniqueDataUrls.push(trimmed);
        }
      }
    }
  }

  if (uniqueDataUrls.length === 0) {
    return { rows, uploadedCount: 0, failedCount: 0 };
  }

  const resolvedMap = new Map<string, string>();
  let uploadedCount = 0;
  let failedCount = 0;
  let completed = 0;
  let authAborted = false;

  const CONCURRENCY = 3;
  let cursor = 0;

  async function worker() {
    while (cursor < uniqueDataUrls.length && !authAborted) {
      const idx = cursor++;
      const dataUrl = uniqueDataUrls[idx];
      try {
        const file = await dataUrlToUploadableFile(dataUrl, `cbt_diagram_${idx + 1}`);
        let res: DriveUploadResult | null = null;
        try {
          res = await uploadImageToDrive(file);
        } catch (firstErr: any) {
          if (firstErr?.code === 'DRIVE_AUTH_REQUIRED') {
            throw firstErr;
          }
          await new Promise((r) => setTimeout(r, 350));
          res = await uploadImageToDrive(file);
        }
        if (res.success && res.directUrl) {
          resolvedMap.set(dataUrl, res.directUrl);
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
        onProgress?.(completed, uniqueDataUrls.length);
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, uniqueDataUrls.length) }, () => worker())
  );

  if (resolvedMap.size === 0) {
    return { rows, uploadedCount, failedCount };
  }

  const nextRows = rows.map((row) => {
    if (!row || typeof row !== 'object') return row;
    let mutated = false;
    const copy: Record<string, any> = { ...row };
    for (const key of IMAGE_FIELD_KEYS) {
      const val = copy[key];
      if (typeof val === 'string') {
        const mapped = resolvedMap.get(val.trim());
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
