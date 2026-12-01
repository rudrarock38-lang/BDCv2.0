import React, { useState, useRef, useEffect } from 'react';
import { uploadImageToDrive } from '../../lib/googleDrive';
import {
  connectGoogleDrive,
  hasGoogleDriveToken,
  subscribeGoogleAuth,
} from '../../lib/googleAuth';
import { normalizeImageUrl, isGoogleDriveLink } from '../../lib/imageUtils';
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
} from 'lucide-react';

interface DriveImageUploaderProps {
  label?: string;
  value: string;
  onChange: (url: string) => void;
  helperText?: string;
  compact?: boolean;
}

export const DriveImageUploader: React.FC<DriveImageUploaderProps> = ({
  label = 'Question Diagram / Image',
  value,
  onChange,
  helperText = 'Diagram images automatically upload directly to your Google Drive folder "Pariksha CBT Exam Images" (never Firebase Storage).',
  compact = false,
}) => {
  const [uploading, setUploading] = useState(false);
  const [connectingDrive, setConnectingDrive] = useState(false);
  const [driveConnected, setDriveConnected] = useState<boolean>(hasGoogleDriveToken());
  const [driveEmail, setDriveEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [showEnlargedModal, setShowEnlargedModal] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return subscribeGoogleAuth((connected, email) => {
      setDriveConnected(connected);
      setDriveEmail(email);
    });
  }, []);

  const handleConnectDrive = async (): Promise<boolean> => {
    setError(null);
    setConnectingDrive(true);
    try {
      await connectGoogleDrive();
      setDriveConnected(true);
      setStatusMsg('Google Drive connected! You can now upload diagrams directly to Google Drive.');
      return true;
    } catch (err: any) {
      setError(err?.message || 'Could not connect Google Drive. Please allow Google Drive permission.');
      return false;
    } finally {
      setConnectingDrive(false);
    }
  };

  const handleUploadButtonClick = async () => {
    setError(null);
    if (!hasGoogleDriveToken()) {
      const ok = await handleConnectDrive();
      if (!ok) return;
      // Trigger file picker immediately; if browser blocks programmatic click after popup delay,
      // statusMsg guides the user to tap Upload Image once more.
      try {
        fileInputRef.current?.click();
      } catch {
        // user can click again now that Drive is connected
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/') && !file.name.toLowerCase().endsWith('.svg')) {
      setError('Please select a valid image file (PNG, JPG, WEBP, GIF, or SVG)');
      return;
    }

    if (file.size > 15 * 1024 * 1024) {
      setError('Image file size must be less than 15MB');
      return;
    }

    setError(null);
    setStatusMsg(null);
    setUploading(true);

    try {
      const result = await uploadImageToDrive(file);
      const directUrl = normalizeImageUrl(result.directUrl);
      onChange(directUrl);
      setStatusMsg(
        'Uploaded to Google Drive ("Pariksha CBT Exam Images")! Link saved — question text & Drive URL will sync to Firebase.'
      );
    } catch (err: any) {
      setError(err.message || 'Failed to upload image to Google Drive. Please connect Google Drive and try again.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleUrlChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawVal = e.target.value;
    setError(null);

    if (!rawVal.trim()) {
      onChange('');
      setStatusMsg(null);
      return;
    }

    if (rawVal.trim().toLowerCase().startsWith('data:')) {
      setError('Base64 image data cannot be stored in Firebase. Please click "Upload to Google Drive" instead.');
      return;
    }

    const normalized = normalizeImageUrl(rawVal);
    onChange(normalized);

    if (isGoogleDriveLink(rawVal) && normalized.includes('lh3.googleusercontent.com')) {
      setStatusMsg('✓ Converted Google Drive share link to direct high-res display format!');
    } else {
      setStatusMsg(null);
    }
  };

  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <label className="font-bold text-slate-700 flex items-center space-x-1.5">
          <ImageIcon className="w-3.5 h-3.5 text-indigo-600" />
          <span>{label}</span>
        </label>
        <div className="flex items-center gap-1.5">
          {driveConnected ? (
            <span
              className="inline-flex items-center space-x-1 text-[10px] font-bold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200"
              title={driveEmail ? `Connected as ${driveEmail}` : 'Google Drive Auto-Upload Active'}
            >
              <HardDrive className="w-3 h-3 text-emerald-600" />
              <span>Google Drive Connected</span>
            </span>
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
              <span>{connectingDrive ? 'Connecting...' : 'Connect Google Drive'}</span>
            </button>
          )}
        </div>
      </div>

      {helperText && !compact && (
        <p className="text-[11px] text-slate-500 leading-relaxed">
          {helperText}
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
            disabled={uploading || connectingDrive}
            className="px-3.5 py-2 min-h-[38px] bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white rounded-xl font-bold text-xs shadow-2xs transition flex items-center justify-center space-x-1.5 cursor-pointer disabled:opacity-50 shrink-0"
          >
            {uploading || connectingDrive ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{connectingDrive ? 'Connecting Drive...' : 'Uploading to Drive...'}</span>
              </>
            ) : (
              <>
                <Upload className="w-3.5 h-3.5" />
                <span>{driveConnected ? 'Upload to Google Drive' : 'Connect & Upload to Drive'}</span>
              </>
            )}
          </button>

          <div className="flex items-center gap-2 flex-1 min-w-0">
            <input
              type="text"
              value={value}
              onChange={handleUrlChange}
              placeholder="Paste Google Drive link or direct image URL..."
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
                <strong>Auto-Routing Active:</strong> Uploaded files go straight to <strong>Google Drive</strong> (&quot;Pariksha CBT Exam Images&quot;). Only the clean Drive image URL is stored with the question in <strong>Firebase Firestore</strong>.
              </span>
            </div>
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-[11px] flex items-center space-x-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{error}</span>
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
                        ? 'Stored in Google Drive • Ready for Exam & Firebase Sync'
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
