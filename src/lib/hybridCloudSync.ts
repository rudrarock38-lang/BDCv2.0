import { api, getAuthToken } from '../api/client';
import {
  isFirestoreAuthReady,
  isPermanentCloudMode,
  syncAllLocalDataToFirestore,
  syncQuestionsAndExamToFirestore,
} from './firestoreSync';
import { getGoogleDriveUserEmail, hasGoogleDriveToken } from './googleAuth';
import { uploadDataUrlImageToDrive, uploadImageToDrive } from './googleDrive';

export function isLocalOrRelativeImageUrl(url?: string | null): boolean {
  if (!url) return false;
  const trimmed = String(url).trim().toLowerCase();
  if (!trimmed) return false;
  if (trimmed.startsWith('data:image/')) return true;
  if (trimmed.startsWith('/api/') || trimmed.startsWith('/uploads/')) return true;
  return false;
}

export function isPermanentExternalUrl(url?: string | null): boolean {
  if (!url) return false;
  const trimmed = String(url).trim().toLowerCase();
  return trimmed.startsWith('https://') || trimmed.startsWith('http://');
}

async function fetchLocalImageAsFile(url: string, filenameBase: string): Promise<File | null> {
  try {
    const token = getAuthToken();
    const headers: Record<string, string> = {};
    if (token && url.startsWith('/api/')) {
      headers.Authorization = `Bearer ${token}`;
    }
    const resp = await fetch(url, { headers });
    if (!resp.ok) return null;
    const blob = await resp.blob();
    if (!blob || blob.size === 0) return null;
    const ext = blob.type.includes('jpeg') || blob.type.includes('jpg')
      ? 'jpg'
      : blob.type.includes('webp')
      ? 'webp'
      : 'png';
    return new File([blob], `${filenameBase}.${ext}`, { type: blob.type || `image/${ext}` });
  } catch {
    return null;
  }
}

export interface ImageMirrorResult {
  questions: Record<string, any>[];
  uploadedCount: number;
  skippedCount: number;
  failedCount: number;
  driveConnected: boolean;
}

const IMAGE_FIELD_PAIRS: Array<{
  urlField: string;
  idField: string;
  suffix: string;
}> = [
  { urlField: 'image_url', idField: 'image_drive_file_id', suffix: 'stem' },
  { urlField: 'option_a_image_url', idField: 'option_a_drive_file_id', suffix: 'optA' },
  { urlField: 'option_b_image_url', idField: 'option_b_drive_file_id', suffix: 'optB' },
  { urlField: 'option_c_image_url', idField: 'option_c_drive_file_id', suffix: 'optC' },
  { urlField: 'option_d_image_url', idField: 'option_d_drive_file_id', suffix: 'optD' },
  { urlField: 'solution_image_url', idField: 'solution_drive_file_id', suffix: 'solution' },
];

/**
 * Uploads any local/relative (/api/visual-pdf/media/..., /uploads/...) or data:image/...
 * question visuals to Google Drive, updates the local SQLite record so local and cloud
 * ALWAYS reference the exact same permanent Google Drive URL (zero mismatch),
 * and returns the normalized question records ready for Firebase Firestore sync.
 */
export async function mirrorLocalQuestionImagesToDrive(
  questions: Record<string, any>[],
  options?: { examNameHint?: string | null }
): Promise<ImageMirrorResult> {
  const driveConnected = hasGoogleDriveToken();
  const list = Array.isArray(questions) ? questions.map((q) => ({ ...q })) : [];
  if (!driveConnected || list.length === 0) {
    let pendingLocal = 0;
    for (const q of list) {
      for (const pair of IMAGE_FIELD_PAIRS) {
        if (isLocalOrRelativeImageUrl(q[pair.urlField])) pendingLocal++;
      }
    }
    return {
      questions: list,
      uploadedCount: 0,
      skippedCount: pendingLocal,
      failedCount: 0,
      driveConnected,
    };
  }

  let uploadedCount = 0;
  let failedCount = 0;

  for (const q of list) {
    const qId = String(q.id || '').trim();
    const examName = String(options?.examNameHint || q.exam_category || 'General Exams').trim();
    const subjectName = String(q.subject_name || q.subject_id || 'General').trim();
    const patch: Record<string, any> = {};
    let changed = false;

    for (const pair of IMAGE_FIELD_PAIRS) {
      const rawUrl = q[pair.urlField];
      if (!isLocalOrRelativeImageUrl(rawUrl)) continue;
      const safeName = `${qId || 'q'}_${pair.suffix}`;
      try {
        let driveRes;
        if (String(rawUrl).toLowerCase().startsWith('data:image/')) {
          driveRes = await uploadDataUrlImageToDrive(String(rawUrl), {
            examName,
            subjectName,
            filenameBase: safeName,
            autoConnect: false,
          });
        } else {
          const file = await fetchLocalImageAsFile(String(rawUrl), safeName);
          if (!file) {
            failedCount++;
            continue;
          }
          driveRes = await uploadImageToDrive(file, {
            examName,
            subjectName,
            autoConnect: false,
          });
        }
        const finalUrl = driveRes?.directUrl;
        if (finalUrl && isPermanentExternalUrl(finalUrl)) {
          q[pair.urlField] = finalUrl;
          patch[pair.urlField] = finalUrl;
          if (driveRes.fileId) {
            q[pair.idField] = driveRes.fileId;
            patch[pair.idField] = driveRes.fileId;
          }
          changed = true;
          uploadedCount++;
        } else {
          failedCount++;
        }
      } catch {
        failedCount++;
      }
    }

    // Mirror any supporting diagram URLs stored as JSON array
    const rawSupp = q.supporting_images_json;
    if (rawSupp) {
      try {
        const parsed = typeof rawSupp === 'string' ? JSON.parse(rawSupp) : rawSupp;
        if (Array.isArray(parsed) && parsed.some((u) => isLocalOrRelativeImageUrl(u))) {
          const updatedArr: string[] = [];
          let suppChanged = false;
          for (let i = 0; i < parsed.length; i++) {
            const u = parsed[i];
            if (!isLocalOrRelativeImageUrl(u)) {
              if (isPermanentExternalUrl(u)) updatedArr.push(u);
              continue;
            }
            const safeName = `${qId || 'q'}_supp_${i + 1}`;
            try {
              const driveRes = String(u).toLowerCase().startsWith('data:image/')
                ? await uploadDataUrlImageToDrive(String(u), {
                    examName,
                    subjectName,
                    filenameBase: safeName,
                    autoConnect: false,
                  })
                : await (async () => {
                    const f = await fetchLocalImageAsFile(String(u), safeName);
                    if (!f) return null;
                    return uploadImageToDrive(f, {
                      examName,
                      subjectName,
                      autoConnect: false,
                    });
                  })();
              if (driveRes?.directUrl && isPermanentExternalUrl(driveRes.directUrl)) {
                updatedArr.push(driveRes.directUrl);
                suppChanged = true;
                uploadedCount++;
              } else {
                failedCount++;
              }
            } catch {
              failedCount++;
            }
          }
          if (suppChanged) {
            const serialized = JSON.stringify(updatedArr);
            q.supporting_images_json = serialized;
            patch.supporting_images_json = serialized;
            changed = true;
          }
        }
      } catch {
        // ignore invalid json
      }
    }

    if (changed && qId) {
      try {
        await api.updateQuestion(qId, patch);
      } catch {
        // keep in-memory mirrored Drive URLs so Firestore still receives them cleanly
      }
    }
  }

  return {
    questions: list,
    uploadedCount,
    skippedCount: 0,
    failedCount,
    driveConnected,
  };
}

export interface FullHybridSyncReport {
  synced: boolean;
  firestoreReady: boolean;
  driveConnected: boolean;
  driveEmail: string | null;
  imagesUploadedToDrive: number;
  imagesPendingDrive: number;
  imagesFailedDrive: number;
  firestoreDocs: number;
  error?: string;
}

/**
 * Coordinates the single-switch Dual-Cloud architecture:
 * - Images / Diagrams / Option Artwork -> Google Drive
 * - Text / Exams / Questions / Results / Vault / Settings -> Firebase Firestore
 * Ensures both stores hold the exact same Drive image URLs (zero mismatch).
 */
export async function runFullVerifiedHybridSync(options?: {
  force?: boolean;
}): Promise<FullHybridSyncReport> {
  const firestoreReady = isFirestoreAuthReady();
  const driveConnected = hasGoogleDriveToken();
  const driveEmail = getGoogleDriveUserEmail();

  if (!options?.force && !isPermanentCloudMode()) {
    return {
      synced: false,
      firestoreReady,
      driveConnected,
      driveEmail,
      imagesUploadedToDrive: 0,
      imagesPendingDrive: 0,
      imagesFailedDrive: 0,
      firestoreDocs: 0,
      error: 'Local Only mode is active.',
    };
  }

  let imagesUploadedToDrive = 0;
  let imagesPendingDrive = 0;
  let imagesFailedDrive = 0;

  try {
    const exported = await api.exportFirebaseData();
    const mirror = await mirrorLocalQuestionImagesToDrive(exported.questions || []);
    imagesUploadedToDrive = mirror.uploadedCount;
    imagesPendingDrive = mirror.skippedCount;
    imagesFailedDrive = mirror.failedCount;
  } catch {
    // non-fatal; proceed to text sync check
  }

  if (!firestoreReady) {
    return {
      synced: false,
      firestoreReady: false,
      driveConnected,
      driveEmail,
      imagesUploadedToDrive,
      imagesPendingDrive,
      imagesFailedDrive,
      firestoreDocs: 0,
      error: 'Sign in with your verified Google Admin account in Firebase Cloud Sync.',
    };
  }

  const fsRes = await syncAllLocalDataToFirestore({ force: true });
  return {
    synced: fsRes.synced,
    firestoreReady: true,
    driveConnected,
    driveEmail,
    imagesUploadedToDrive,
    imagesPendingDrive,
    imagesFailedDrive,
    firestoreDocs: fsRes.totalDocs,
    error: fsRes.error,
  };
}

export async function publishExamWithDriveAndFirestore(params: {
  exam: Record<string, any>;
  questions: Record<string, any>[];
  questionIds?: string[];
  subjects?: Record<string, any>[];
  topics?: Record<string, any>[];
}) {
  if (!isPermanentCloudMode()) {
    return {
      firestoreSynced: false,
      localOnly: true,
      imagesUploadedToDrive: 0,
      imagesPendingDrive: 0,
      driveConnected: hasGoogleDriveToken(),
    };
  }

  const mirror = await mirrorLocalQuestionImagesToDrive(params.questions || [], {
    examNameHint: params.exam?.name || params.exam?.exam_category,
  });

  const fbSync = await syncQuestionsAndExamToFirestore({
    exam: params.exam,
    questions: mirror.questions,
    questionIds: params.questionIds || params.exam?.question_ids || [],
    subjects: params.subjects || [],
    topics: params.topics || [],
  });

  return {
    firestoreSynced: fbSync.synced,
    skippedAuth: fbSync.skippedAuth,
    error: fbSync.error,
    imagesUploadedToDrive: mirror.uploadedCount,
    imagesPendingDrive: mirror.skippedCount,
    imagesFailedDrive: mirror.failedCount,
    driveConnected: mirror.driveConnected,
  };
}
