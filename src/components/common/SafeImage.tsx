import React, { useState, useEffect, useRef, useCallback } from 'react';
import { extractGoogleDriveFileId, getImageCandidateUrls } from '../../lib/imageUtils';
import { getGoogleAccessToken, hasGoogleDriveToken } from '../../lib/googleAuth';
import { ImageOff, ExternalLink, Loader2, ZoomIn, RotateCw } from 'lucide-react';

interface SafeImageProps extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  src?: string | null;
  alt?: string;
  className?: string;
  containerClassName?: string;
  fallbackLabel?: string;
  showEnlargeIcon?: boolean;
  onEnlarge?: () => void;
  aspectRatioClass?: string;
}

export const SafeImage: React.FC<SafeImageProps> = ({
  src,
  alt = 'Image',
  className = '',
  containerClassName = '',
  fallbackLabel,
  showEnlargeIcon = false,
  onEnlarge,
  aspectRatioClass,
  ...rest
}) => {
  const candidatesRef = useRef<string[]>(getImageCandidateUrls(src));
  const candidateIndexRef = useRef<number>(0);
  const triedDriveAuthRef = useRef<boolean>(false);
  const blobUrlRef = useRef<string | null>(null);

  const initialSrc = candidatesRef.current[0] || '';
  const [currentSrc, setCurrentSrc] = useState<string>(initialSrc);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>(initialSrc ? 'loading' : 'error');

  const revokeBlob = useCallback(() => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
  }, []);

  const resetAndLoad = useCallback(() => {
    revokeBlob();
    const list = getImageCandidateUrls(src);
    candidatesRef.current = list;
    candidateIndexRef.current = 0;
    triedDriveAuthRef.current = false;
    const first = list[0] || '';
    const nextStatus = first ? 'loading' : 'error';
    setCurrentSrc((prev) => (prev === first ? prev : first));
    setStatus((prev) => (prev === nextStatus ? prev : nextStatus));
  }, [src, revokeBlob]);

  useEffect(() => {
    resetAndLoad();
    return () => {
      revokeBlob();
    };
  }, [resetAndLoad, revokeBlob]);

  const tryAuthenticatedDriveFetch = useCallback(async (fileId: string): Promise<boolean> => {
    try {
      if (!hasGoogleDriveToken()) return false;
      const token = await getGoogleAccessToken();
      if (!token) return false;
      const resp = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (!resp.ok) return false;
      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      if (!contentType.startsWith('image/')) return false;
      const blob = await resp.blob();
      if (!blob || blob.size === 0) return false;
      revokeBlob();
      const objUrl = URL.createObjectURL(blob);
      blobUrlRef.current = objUrl;
      setCurrentSrc(objUrl);
      setStatus('loading');
      return true;
    } catch {
      return false;
    }
  }, [revokeBlob]);

  const handleError = useCallback(() => {
    const nextIdx = candidateIndexRef.current + 1;
    if (nextIdx < candidatesRef.current.length) {
      candidateIndexRef.current = nextIdx;
      const nextUrl = candidatesRef.current[nextIdx];
      setCurrentSrc(nextUrl);
      setStatus('loading');
      return;
    }

    const driveFileId = extractGoogleDriveFileId(src);
    if (driveFileId && !triedDriveAuthRef.current) {
      triedDriveAuthRef.current = true;
      void tryAuthenticatedDriveFetch(driveFileId).then((ok) => {
        if (!ok) {
          setStatus('error');
        }
      });
      return;
    }

    setStatus('error');
  }, [src, tryAuthenticatedDriveFetch]);

  const handleLoad = useCallback(() => {
    setStatus('loaded');
  }, []);

  if (!src || !candidatesRef.current.length) {
    return null;
  }

  return (
    <div
      className={`relative inline-block overflow-hidden ${containerClassName} ${aspectRatioClass || ''}`}
      onClick={onEnlarge}
    >
      {status === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-100 rounded-lg animate-pulse min-h-[60px] min-w-[60px] z-0">
          <Loader2 className="w-5 h-5 text-indigo-500 animate-spin" />
        </div>
      )}

      {status !== 'error' ? (
        <img
          src={currentSrc}
          alt={alt}
          onLoad={handleLoad}
          onError={handleError}
          referrerPolicy="no-referrer"
          loading="lazy"
          className={`${className} ${status === 'loading' ? 'opacity-0' : 'opacity-100'} transition-opacity duration-200`}
          {...rest}
        />
      ) : (
        <div className="p-3 bg-amber-50/80 border border-amber-200 rounded-xl text-center space-y-1.5 max-w-sm">
          <div className="flex items-center justify-center space-x-1.5 text-amber-800 text-xs font-semibold">
            <ImageOff className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{fallbackLabel || 'Image preview unavailable'}</span>
          </div>
          <p className="text-[10px] text-slate-500 leading-tight">
            Google Drive file public sharing off ho sakta hai ("Anyone with the link" check karein).
          </p>
          <div className="flex items-center justify-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                resetAndLoad();
              }}
              className="inline-flex items-center space-x-1 text-[11px] font-bold text-slate-700 hover:text-slate-900 bg-white px-2 py-0.5 rounded border border-slate-200 shadow-2xs cursor-pointer"
            >
              <RotateCw className="w-3 h-3" />
              <span>Retry</span>
            </button>
            <a
              href={src}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center space-x-1 text-[11px] font-bold text-indigo-600 hover:text-indigo-800 bg-white px-2 py-0.5 rounded border border-indigo-200 shadow-2xs"
            >
              <span>Open Link in New Tab</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
      )}

      {showEnlargeIcon && status === 'loaded' && (
        <div className="absolute bottom-1.5 right-1.5 bg-black/60 hover:bg-black/80 text-white p-1 rounded-md transition shadow-xs pointer-events-none">
          <ZoomIn className="w-3.5 h-3.5" />
        </div>
      )}
    </div>
  );
};

