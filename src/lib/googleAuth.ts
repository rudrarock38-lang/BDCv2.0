import {
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  User as FirebaseUser,
} from 'firebase/auth';
import { firebaseAuth } from './firebase';

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/drive.file',
];

const provider = new GoogleAuthProvider();
SCOPES.forEach((scope) => provider.addScope(scope));
provider.setCustomParameters({ prompt: 'select_account' });

type AuthListener = (connected: boolean, email: string | null) => void;
const listeners = new Set<AuthListener>();

let isSigningIn = false;
// Access tokens are kept strictly in memory (never localStorage/sessionStorage)
let cachedAccessToken: string | null = null;
let cachedTokenExpiresAt = 0;
let cachedDriveEmail: string | null = null;
let initialized = false;

function notifyListeners() {
  const connected = hasGoogleDriveToken();
  const email = connected ? cachedDriveEmail || firebaseAuth.currentUser?.email || null : null;
  listeners.forEach((fn) => {
    try {
      fn(connected, email);
    } catch {
      // ignore listener errors
    }
  });
}

export const hasGoogleDriveToken = (): boolean => {
  return Boolean(cachedAccessToken && Date.now() < cachedTokenExpiresAt);
};

export const getGoogleDriveUserEmail = (): string | null => {
  return hasGoogleDriveToken() ? cachedDriveEmail || firebaseAuth.currentUser?.email || null : null;
};

export const subscribeGoogleAuth = (listener: AuthListener): (() => void) => {
  listeners.add(listener);
  listener(hasGoogleDriveToken(), getGoogleDriveUserEmail());
  return () => {
    listeners.delete(listener);
  };
};

export const initGoogleAuth = (
  onAuthSuccess?: (user: FirebaseUser, token: string) => void,
  onAuthFailure?: () => void
) => {
  if (initialized) return () => {};
  initialized = true;
  return onAuthStateChanged(firebaseAuth, (user: FirebaseUser | null) => {
    if (user) {
      if (hasGoogleDriveToken() && cachedAccessToken) {
        cachedDriveEmail = user.email || cachedDriveEmail;
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        cachedTokenExpiresAt = 0;
        cachedDriveEmail = null;
        onAuthFailure?.();
      }
    } else {
      cachedAccessToken = null;
      cachedTokenExpiresAt = 0;
      cachedDriveEmail = null;
      onAuthFailure?.();
    }
    notifyListeners();
  });
};

export const googleSignIn = async (): Promise<{
  user: { uid: string; email: string; name: string; photoURL?: string | null };
  idToken: string;
  accessToken: string | null;
}> => {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(firebaseAuth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken || null;
    if (accessToken) {
      cachedAccessToken = accessToken;
      // Google OAuth access tokens typically last 60m; refresh cleanly after 50m
      cachedTokenExpiresAt = Date.now() + 50 * 60 * 1000;
      cachedDriveEmail = result.user.email || null;
    }
    const idToken = await result.user.getIdToken();
    notifyListeners();
    return {
      user: {
        uid: result.user.uid,
        email: result.user.email || '',
        name: result.user.displayName || result.user.email?.split('@')[0] || 'Candidate',
        photoURL: result.user.photoURL,
      },
      idToken,
      accessToken,
    };
  } finally {
    isSigningIn = false;
    notifyListeners();
  }
};

export const connectGoogleDrive = async (): Promise<string> => {
  const existing = await getGoogleAccessToken();
  if (existing) return existing;
  const res = await googleSignIn();
  if (!res.accessToken) {
    throw new Error('Google Drive permission was not granted. Please allow Google Drive access to upload diagrams.');
  }
  return res.accessToken;
};

export const getGoogleAccessToken = async (): Promise<string | null> => {
  if (!hasGoogleDriveToken()) {
    cachedAccessToken = null;
    cachedTokenExpiresAt = 0;
    return null;
  }
  return cachedAccessToken;
};

export const clearGoogleAccessToken = (): void => {
  cachedAccessToken = null;
  cachedTokenExpiresAt = 0;
  cachedDriveEmail = null;
  notifyListeners();
};

export const googleLogout = async (): Promise<void> => {
  cachedAccessToken = null;
  cachedTokenExpiresAt = 0;
  cachedDriveEmail = null;
  await firebaseAuth.signOut();
  notifyListeners();
};
