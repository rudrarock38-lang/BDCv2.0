import React, { useState, useRef, useEffect } from 'react';
import {
  uploadImageToDrive,
  uploadDataUrlImageToDrive,
  formatDriveFolderPath,
} from '../../lib/googleDrive';
import {
  connectGoogleDrive,
  switchGoogleDriveAccount,
  disconnectGoogleDrive,
  hasGoogleDriveToken,
  getGoogleDriveUserEmail,
  subscribeGoogleAuth,
} from '../../lib/googleAuth';
import { normalizeImageUrl, isGoogleDriveLink } from '../../lib/imageUtils';
import { formatFirebaseError } from '../../lib/firebase';
import { SafeImage } from './SafeImage';
import {
  Upload,
  Image as ImageIcon,
  CheckCircle2,
  AlertCircle,
  X,
  ExternalLink,
  Loader2,
  HardDrive,
  Eye,
  Info,
  FolderTree,
  RefreshCw,
} from 'lucide-react';

interface DriveImageUploaderProps {
  label?: string;
  value: string;
  onChange: (url: string) => void;
  helperText?: string;
  compact?: boolean;
  examName?: string;
  subjectName?: string;
}

export const DriveImageUploader: React.FC<DriveImageUploaderProps> = ({
  label = 'Question Diagram / Image',
  value,
  onChange,
  helperText,
  compact = false,
  examName,
  subjectName,
}) => {
  const [uploading, setUploading] = useState(false);
  const [connectingDrive, setConnectingDrive] = useState(false);
  const [switchingGmail, setSwitchingGmail] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [driveConnected, setDriveConnected] = useState<boolean>(hasGoogleDriveToken());
  const [driveEmail, setDriveEmail] = useState<string | null>(getGoogleDriveUserEmail());
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [showEnlargedModal, setShowEnlargedModal] = useState(false);
  const [hasPendingFile, setHasPendingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingFileRef = useRef<File | null>(null);

  const targetFolderPath = formatDriveFolderPath(examName, subjectName);

  useEffect(() => {
    return subscribeGoogleAuth((connected, email) => {
      setDriveConnected(connected);
      setDriveEmail(email);
    });
  }, []);

  const uploadFileAndAutoPaste = async (file: File) => {
    if (!file.type.startsWith('image/') && !file.name.toLowerCase().endsWith('.svg')) {
      setError('Please provide a valid image file (PNG, JPG, WEBP, GIF, or SVG).');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError('Image file size must be less than 15MB.');
      return;
    }

    setError(null);
    setStatusMsg(null);
    setUploading(true);
    pendingFileRef.current = file;
    setHasPendingFile(true);

    try {
      const result = await uploadImageToDrive(file, {
        examName,
        subjectName,
        autoConnect: true,
      });
      pendingFileRef.current = null;
      setHasPendingFile(false);
      const directUrl = normalizeImageUrl(result.directUrl);
      onChange(directUrl);
      const activeAccount = getGoogleDriveUserEmail();
      setStatusMsg(
        `Uploaded to "${result.folderPath || targetFolderPath}"${activeAccount ? ` (${activeAccount})` : ''} — URL auto-pasted!`
      );
    } catch (err: any) {
      setError(
        err?.message ||
          'Failed to upload image to Google Drive. Click "Complete Upload" or "Connect Gmail" to retry.'
      );
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const uploadDataUrlAndAutoPaste = async (dataUrl: string) => {
    setError(null);
    setStatusMsg(null);
    setUploading(true);
    try {
      const result = await uploadDataUrlImageToDrive(dataUrl, {
        examName,
        subjectName,
        autoConnect: true,
        filenameBase: 'pasted_diagram',
      });
      pendingFileRef.current = null;
      setHasPendingFile(false);
      const directUrl = normalizeImageUrl(result.directUrl);
      onChange(directUrl);
      const activeAccount = getGoogleDriveUserEmail();
      setStatusMsg(
        `Uploaded pasted diagram to "${result.folderPath || targetFolderPath}"${activeAccount ? ` (${activeAccount})` : ''} — URL auto-pasted!`
      );
    } catch (err: any) {
      setError(
        err?.message ||
          'Could not upload pasted diagram to Google Drive. Please connect Google Drive and try pasting again.'
      );
    } finally {
      setUploading(false);
    }
  };

  const handleConnectDrive = async (): Promise<boolean> => {
    setError(null);
    setConnectingDrive(true);
    try {
      await connectGoogleDrive();
      setDriveConnected(true);
      const email = getGoogleDriveUserEmail();
      setDriveEmail(email);
      setStatusMsg(
        `Google Drive connected${email ? ` (${email})` : ''}! Diagrams will auto-save into "${targetFolderPath}".`
      );
      if (pendingFileRef.current) {
        const pending = pendingFileRef.current;
        await uploadFileAndAutoPaste(pending);
      }
      return true;
    } catch (err: any) {
      setError(formatFirebaseError(err));
      return false;
    } finally {
      setConnectingDrive(false);
    }
  };

  const handleSwitchGmail = async () => {
    setError(null);
    setSwitchingGmail(true);
    try {
      const res = await switchGoogleDriveAccount();
      setDriveConnected(true);
      setDriveEmail(res.email);
      setStatusMsg(
        `Switched Google Drive account to ${res.email || 'selected Gmail'}. Diagrams will now save there.`
      );
      if (pendingFileRef.current) {
        const pending = pendingFileRef.current;
        await uploadFileAndAutoPaste(pending);
      }
    } catch (err: any) {
      setError(formatFirebaseError(err));
    } finally {
      setSwitchingGmail(false);
    }
  };

  const handleDisconnectGmail = async () => {
    await disconnectGoogleDrive();
    setStatusMsg('Disconnected Google Drive account.');
    setError(null);
  };

  const handleUploadButtonClick = async () => {
    setError(null);
    if (!hasGoogleDriveToken()) {
      const ok = await handleConnectDrive();
      if (!ok) return;
      try {
        fileInputRef.current?.click();
      } catch {
        // user can click Upload again now that Drive is connected
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await uploadFileAndAutoPaste(file);
  };

  const handleUrlChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawVal = e.target.value;
    setError(null);

    if (!rawVal.trim()) {
      onChange('');
      setStatusMsg(null);
      return;
    }

    if (/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,/i.test(rawVal.trim())) {
      void uploadDataUrlAndAutoPaste(rawVal.trim());
      return;
    }

    if (rawVal.trim().toLowerCase().startsWith('data:')) {
      setError('Unsupported Base64 data format. Paste an image or use "Upload to Google Drive".');
      return;
    }

    const normalized = normalizeImageUrl(rawVal);
    onChange(normalized);

    if (
      isGoogleDriveLink(rawVal) &&
      (normalized.includes('drive.google.com/thumbnail') || normalized.includes('lh3.googleusercontent.com'))
    ) {
      setStatusMsg('Converted Google Drive share link to direct high-res display format!');
    } else {
      setStatusMsg(null);
    }
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLDivElement>) => {
    const items = e.clipboardData?.items;
    if (items && items.length > 0) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const blobFile = item.getAsFile();
          if (blobFile) {
            e.preventDefault();
            e.stopPropagation();
            const ext = blobFile.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
            const namedFile = new File([blobFile], `clipboard_diagram_${Date.now()}.${ext}`, {
              type: blobFile.type || 'image/png',
            });
            await uploadFileAndAutoPaste(namedFile);
            return;
          }
        }
      }
    }

    const pastedText = e.clipboardData?.getData('text/plain')?.trim();
    if (pastedText && /^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,/i.test(pastedText)) {
      e.preventDefault();
      e.stopPropagation();
      await uploadDataUrlAndAutoPaste(pastedText);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const droppedFile = e.dataTransfer?.files?.[0];
    if (droppedFile && (droppedFile.type.startsWith('image/') || droppedFile.name.toLowerCase().endsWith('.svg'))) {
      await uploadFileAndAutoPaste(droppedFile);
    }
  };

  const defaultHelperText = `Auto-saves into Gmail Drive folder: "${targetFolderPath}". Upload, drop, or press Ctrl+V to paste any diagram — URL fills automatically.`;

  return (
    <div
      onPaste={handlePaste}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
      className={`space-y-2 text-xs rounded-xl transition ${
        isDragging ? 'ring-2 ring-indigo-500 bg-indigo-50/40 p-2 -m-2' : ''
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <label className="font-bold text-slate-700 flex items-center space-x-1.5">
          <ImageIcon className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
          <span>{label}</span>
        </label>
        <div className="flex flex-wrap items-center gap-1.5">
          {driveConnected ? (
            <>
              <span
                className="inline-flex items-center space-x-1 text-[10px] font-bold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200 max-w-[200px]"
                title={driveEmail ? `Uploading to Gmail Drive: ${driveEmail}` : 'Google Drive Auto-Upload Active'}
              >
                <HardDrive className="w-3 h-3 text-emerald-600 shrink-0" />
                <span className="truncate">{driveEmail || 'Drive Connected'}</span>
              </span>
              <button
                type="button"
                onClick={handleSwitchGmail}
                disabled={switchingGmail || uploading}
                className="inline-flex items-center space-x-1 text-[10px] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-2 py-0.5 rounded-full border border-indigo-200 transition cursor-pointer disabled:opacity-50"
                title="Choose another Gmail account for Google Drive uploads"
              >
                <RefreshCw className={`w-2.5 h-2.5 ${switchingGmail ? 'animate-spin' : ''}`} />
                <span>{switchingGmail ? 'Switching...' : 'Switch Gmail'}</span>
              </button>
              {!compact && (
                <button
                  type="button"
                  onClick={handleDisconnectGmail}
                  className="text-[10px] font-bold text-slate-500 hover:text-rose-600 px-1.5 py-0.5 rounded-full hover:bg-rose-50 transition cursor-pointer"
                  title="Disconnect current Drive Gmail"
                >
                  Disconnect
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              onClick={handleConnectDrive}
              disabled={connectingDrive}
              className="inline-flex items-center space-x-1.5 text-[10px] font-bold text-slate-700 bg-white hover:bg-slate-50 px-2.5 py-1 rounded-full border border-slate-300 shadow-2xs transition cursor-pointer disabled:opacity-50"
            >
              <svg className="w-3 h-3 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
              </svg>
              <span>{connectingDrive ? 'Connecting...' : 'Connect Gmail Drive'}</span>
            </button>
          )}
        </div>
      </div>

      {!compact && (
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-indigo-800 bg-indigo-50/70 px-2.5 py-1 rounded-lg border border-indigo-100">
          <FolderTree className="w-3 h-3 text-indigo-600 shrink-0" />
          <span className="font-semibold">Drive Folder:</span>
          <span className="font-mono font-bold truncate">{targetFolderPath}</span>
        </div>
      )}

      {(helperText || !compact) && !compact && (
        <p className="text-[11px] text-slate-500 leading-relaxed">
          {helperText || defaultHelperText}
        </p>
      )}

      <div className="space-y-2">
        <div className="flex flex-col xs:flex-row xs:items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg"
            onChange={handleFileChange}
            className="hidden"
          />

          <button
            type="button"
            onClick={handleUploadButtonClick}
            disabled={uploading || connectingDrive || switchingGmail}
            className="px-3.5 py-2 min-h-[38px] bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white rounded-xl font-bold text-xs shadow-2xs transition flex items-center justify-center space-x-1.5 cursor-pointer disabled:opacity-50 shrink-0"
          >
            {uploading || connectingDrive ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{connectingDrive ? 'Connecting Gmail...' : 'Uploading to Drive...'}</span>
              </>
            ) : (
              <>
                <Upload className="w-3.5 h-3.5" />
                <span>{driveConnected ? 'Upload / Drop Image' : 'Connect & Auto-Upload'}</span>
              </>
            )}
          </button>

          <div className="flex items-center gap-2 flex-1 min-w-0">
            <input
              type="text"
              value={value}
              onChange={handleUrlChange}
              placeholder="Auto-filled Drive URL (or press Ctrl+V to paste image/screenshot)..."
              className="flex-1 min-w-0 w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white focus:ring-2 focus:ring-indigo-500 outline-hidden font-mono"
            />

            {value && (
              <button
                type="button"
                onClick={() => {
                  onChange('');
                  setStatusMsg(null);
                  setError(null);
                }}
                className="p-2 text-rose-600 hover:bg-rose-50 rounded-xl border border-rose-200 transition cursor-pointer shrink-0"
                title="Remove image"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {!value && !compact && (
          <div className="flex items-start space-x-1.5 text-[11px] text-slate-500 bg-slate-50 p-2 rounded-lg border border-slate-200">
            <Info className="w-3.5 h-3.5 text-indigo-500 shrink-0 mt-0.5" />
            <div>
              <span>
                <strong>Auto-Organize &amp; Paste:</strong> Upload, drag-and-drop, or press <kbd className="px-1 py-0.5 bg-white border border-slate-300 rounded text-[10px] font-mono">Ctrl+V</kbd> on any copied diagram. It auto-saves inside <strong>{targetFolderPath}</strong> on your chosen Gmail Drive and auto-pastes the URL here.
              </span>
            </div>
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-[11px] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center space-x-2 min-w-0">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{error}</span>
            </div>
            {hasPendingFile && pendingFileRef.current && (
              <button
                type="button"
                onClick={() => pendingFileRef.current && uploadFileAndAutoPaste(pendingFileRef.current)}
                className="px-2.5 py-1 bg-rose-700 hover:bg-rose-800 text-white rounded-lg font-bold text-[10px] cursor-pointer shrink-0"
              >
                Complete Auto-Upload
              </button>
            )}
          </div>
        )}

        {statusMsg && (
          <div className="p-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] flex items-center space-x-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span className="font-semibold">{statusMsg}</span>
          </div>
        )}

        {value && (
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2 shadow-2xs">
            <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
              <div className="flex items-center space-x-3 min-w-0 flex-1 overflow-hidden">
                <div
                  onClick={() => setShowEnlargedModal(true)}
                  className="w-16 h-16 rounded-lg border border-slate-300 bg-white overflow-hidden shrink-0 flex items-center justify-center cursor-pointer hover:ring-2 hover:ring-indigo-400 transition"
                  title="Click to preview large"
                >
                  <SafeImage
                    src={value}
                    alt="Diagram Preview"
                    className="max-h-16 max-w-16 object-contain"
                    fallbackLabel="Not loading"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="font-mono text-[11px] text-slate-800 font-bold truncate block">
                    {value}
                  </span>
                  <span className="text-[10px] text-emerald-700 font-semibold flex items-center gap-1 mt-0.5">
                    <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                    <span className="truncate">
                      {isGoogleDriveLink(value)
                        ? `Stored in Drive (${targetFolderPath}) • Ready for Exam & Firebase`
                        : 'Live Preview Active • Ready for Exam'}
                    </span>
                  </span>
                </div>
              </div>

              <div className="flex items-center space-x-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowEnlargedModal(true)}
                  className="px-2.5 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg text-[10px] font-bold text-indigo-700 flex items-center space-x-1 transition cursor-pointer"
                  title="Enlarge preview"
                >
                  <Eye className="w-3 h-3" />
                  <span>Preview</span>
                </button>
                <a
                  href={value}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg text-[10px] font-bold text-slate-700 flex items-center space-x-1 transition"
                  title="Open in new browser tab"
                >
                  <ExternalLink className="w-3 h-3 text-slate-400" />
                </a>
              </div>
            </div>
          </div>
        )}
      </div>

      {showEnlargedModal && value && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setShowEnlargedModal(false)}
        >
          <div
            className="bg-white rounded-2xl max-w-2xl w-full p-4 space-y-3 shadow-2xl relative"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <h3 className="font-bold text-slate-900 text-sm flex items-center space-x-2">
                <ImageIcon className="w-4 h-4 text-indigo-600" />
                <span>Diagram / Image Preview</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowEnlargedModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="max-h-[70vh] flex items-center justify-center p-2 bg-slate-50 rounded-xl overflow-auto border border-slate-200">
              <SafeImage
                src={value}
                alt="Diagram Preview"
                className="max-h-[65vh] object-contain rounded-lg"
              />
            </div>
            <div className="flex items-center justify-between pt-1 text-[11px] text-slate-500 font-mono truncate">
              <span className="truncate">{value}</span>
              <button
                type="button"
                onClick={() => setShowEnlargedModal(false)}
                className="px-3 py-1 bg-slate-800 text-white rounded-lg font-bold cursor-pointer shrink-0 ml-2"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
