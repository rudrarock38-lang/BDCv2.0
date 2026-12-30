export function isGoogleDriveLink(url?: string | null): boolean {
  if (!url) return false;
  return (
    url.includes('drive.google.com') ||
    url.includes('docs.google.com') ||
    url.includes('lh3.googleusercontent.com')
  );
}

export function extractGoogleDriveFileId(rawUrl?: string | null): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const patterns = [
    /drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i,
    /docs\.google\.com\/[^/]+\/d\/([a-zA-Z0-9_-]+)/i,
    /lh3\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]+)/i,
    /drive\.google\.com\/(?:open|uc|thumbnail)\?[^#]*[?&]id=([a-zA-Z0-9_-]+)/i,
    /drive\.google\.com\/thumbnail\?id=([a-zA-Z0-9_-]+)/i,
    /drive\.google\.com\/uc\?id=([a-zA-Z0-9_-]+)/i,
    /drive\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/i,
  ];

  for (const regex of patterns) {
    const match = trimmed.match(regex);
    if (match && match[1]) return match[1];
  }
  return null;
}

export function normalizeImageUrl(rawUrl?: string | null): string {
  if (!rawUrl) return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:') || trimmed.startsWith('/')) {
    return trimmed;
  }

  // Google Drive formats -> most reliable official thumbnail CDN URL
  const driveFileId = extractGoogleDriveFileId(trimmed);
  if (driveFileId) {
    return `https://drive.google.com/thumbnail?id=${driveFileId}&sz=w1600`;
  }

  // Dropbox share link -> direct raw link
  if (trimmed.includes('dropbox.com/')) {
    return trimmed.replace('www.dropbox.com', 'dl.dropboxusercontent.com').replace(/[?&]dl=0/, '');
  }

  return trimmed;
}

export function getProxyImageUrl(url: string): string {
  if (!url) return '';
  return `/api/image-proxy?url=${encodeURIComponent(url)}`;
}

/**
 * Returns an ordered list of direct + server-proxied URLs to try for rendering an image.
 * For Google Drive links, tries Drive's thumbnail CDN, lh3 CDN, uc?export=view,
 * and server-side multi-hop proxy variants before giving up.
 */
export function getImageCandidateUrls(rawUrl?: string | null): string[] {
  if (!rawUrl) return [];
  const trimmed = rawUrl.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:') || trimmed.startsWith('/')) {
    return [trimmed];
  }

  const driveFileId = extractGoogleDriveFileId(trimmed);
  if (driveFileId) {
    const thumb = `https://drive.google.com/thumbnail?id=${driveFileId}&sz=w1600`;
    const lh3 = `https://lh3.googleusercontent.com/d/${driveFileId}=s1600`;
    const uc = `https://drive.google.com/uc?export=view&id=${driveFileId}`;
    return [
      thumb,
      lh3,
      uc,
      getProxyImageUrl(thumb),
      getProxyImageUrl(lh3),
      getProxyImageUrl(uc),
    ];
  }

  const normalized = normalizeImageUrl(trimmed);
  const candidates: string[] = [normalized];
  if (normalized.startsWith('http://') || normalized.startsWith('https://')) {
    candidates.push(getProxyImageUrl(normalized));
  }
  return Array.from(new Set(candidates.filter(Boolean)));
}

