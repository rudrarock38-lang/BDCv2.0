import React, { useState, useEffect, useRef, useCallback } from 'react';
import { normalizeImageUrl, getProxyImageUrl } from '../../lib/imageUtils';
import { ImageOff, ExternalLink, Loader2, ZoomIn } from 'lucide-react';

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
  const normalizedInitial = normalizeImageUrl(src);
  const [currentSrc, setCurrentSrc] = useState<string>(normalizedInitial);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>(normalizedInitial ? 'loading' : 'error');
  
  // Use ref to synchronously track whether proxy has been attempted.
  // This prevents any possibility of infinite loops when image fails immediately.
  const hasAttemptedProxyRef = useRef<boolean>(false);
  const currentSrcRef = useRef<string>(normalizedInitial);
  currentSrcRef.current = currentSrc;

  // Reset state when src prop changes
  useEffect(() => {
    const nextNorm = normalizeImageUrl(src);
    hasAttemptedProxyRef.current = false;
    currentSrcRef.current = nextNorm;
    setCurrentSrc(nextNorm);
    setStatus(nextNorm ? 'loading' : 'error');
  }, [src]);

  const handleError = useCallback(() => {
    const activeUrl = currentSrcRef.current;
    // If we haven't tried the backend proxy yet and it's a remote URL, try proxying it once
    if (
      !hasAttemptedProxyRef.current &&
      activeUrl &&
      !activeUrl.startsWith('data:') &&
      !activeUrl.startsWith('blob:') &&
      !activeUrl.startsWith('/api/image-proxy')
    ) {
      hasAttemptedProxyRef.current = true;
      const proxiedUrl = getProxyImageUrl(activeUrl);
      if (proxiedUrl && proxiedUrl !== activeUrl) {
        currentSrcRef.current = proxiedUrl;
        setCurrentSrc(proxiedUrl);
        setStatus('loading');
        return;
      }
    }

    // Otherwise mark as error to remove the img tag from DOM and show fallback
    setStatus('error');
  }, []);

  const handleLoad = useCallback(() => {
    setStatus('loaded');
  }, []);

  if (!src || !normalizedInitial) {
    return null;
  }

  return (
    <div
      className={`relative inline-block overflow-hidden ${containerClassName} ${aspectRatioClass || ''}`}
      onClick={onEnlarge}
    >
      {/* Loading Skeleton */}
      {status === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-100 rounded-lg animate-pulse min-h-[60px] min-w-[60px] z-0">
          <Loader2 className="w-5 h-5 text-indigo-500 animate-spin" />
        </div>
      )}

      {/* Main Image */}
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
        /* Friendly Error Fallback Container */
        <div className="p-3 bg-amber-50/80 border border-amber-200 rounded-xl text-center space-y-1.5 max-w-sm">
          <div className="flex items-center justify-center space-x-1.5 text-amber-800 text-xs font-semibold">
            <ImageOff className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{fallbackLabel || 'Image preview unavailable'}</span>
          </div>
          <p className="text-[10px] text-slate-500 leading-tight">
            The image host may be restricted or link may need public sharing.
          </p>
          <a
            href={src}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center space-x-1 text-[11px] font-bold text-indigo-600 hover:text-indigo-800 bg-white px-2 py-0.5 rounded border border-indigo-200 shadow-2xs"
          >
            <span>Open Link in New Tab</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      )}

      {/* Optional Hover Zoom Icon */}
      {showEnlargeIcon && status === 'loaded' && (
        <div className="absolute bottom-1.5 right-1.5 bg-black/60 hover:bg-black/80 text-white p-1 rounded-md transition shadow-xs pointer-events-none">
          <ZoomIn className="w-3.5 h-3.5" />
        </div>
      )}
    </div>
  );
};
