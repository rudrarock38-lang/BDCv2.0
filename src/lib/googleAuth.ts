import { initializeApp, getApps } from 'firebase/app';
import {
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  initializeAuth,
  getAuth,
  inMemoryPersistence,
  browserPopupRedirectResolver,
  Auth,
  User as FirebaseUser,
} from 'firebase/auth';
import { firebaseAuth, firebaseConfig } from './firebase';

const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/drive.file',
];

const DRIVE_ONLY_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
];

function createBasicGoogleProvider(): GoogleAuthProvider {
  const p = new GoogleAuthProvider();
  p.setCustomParameters({ prompt: 'select_account' });
  return p;
}

function createGoogleProvider(promptMode: string = 'select_account'): GoogleAuthProvider {
  const p = new GoogleAuthProvider();
  WORKSPACE_SCOPES.forEach((scope) => p.addScope(scope));
  p.setCustomParameters({ prompt: promptMode });
  return p;
}

function createDriveOnlyProvider(forceConsent = false): GoogleAuthProvider {
  const p = new GoogleAuthProvider();
  DRIVE_ONLY_SCOPES.forEach((scope) => p.addScope(scope));
  p.setCustomParameters({ prompt: forceConsent ? 'select_account consent' : 'select_account' });
  return p;
}

const primaryBasicProvider = createBasicGoogleProvider();
const primaryWorkspaceProvider = createGoogleProvider('select_account consent');

// Dedicated secondary in-memory Firebase Auth instance for Google Drive OAuth so
// switching to any Gmail for Google Drive uploads NEVER signs out or overwrites
// the primary Firebase Admin session used for Firestore writes.
const DRIVE_AUTH_APP_NAME = 'pariksha-drive-oauth';
let cachedDriveAuth: Auth | null = null;

function getDriveFirebaseAuth(): Auth {
  if (cachedDriveAuth) return cachedDriveAuth;
  const driveApp =
    getApps().find((app) => app.name === DRIVE_AUTH_APP_NAME) ||
    initializeApp(firebaseConfig, DRIVE_AUTH_APP_NAME);
  try {
    cachedDriveAuth = initializeAuth(driveApp, {
      persistence: inMemoryPersistence,
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    cachedDriveAuth = getAuth(driveApp);
  }
  return cachedDriveAuth;
}

type AuthListener = (connected: boolean, email: string | null) => void;
const listeners = new Set<AuthListener>();

let isSigningIn = false;
// Access tokens are kept strictly in memory (never localStorage/sessionStorage)
let cachedAccessToken: string | null = null;
let cachedTokenExpiresAt = 0;
let cachedDriveEmail: string | null = null;
let cachedTokenSource: 'primary' | 'drive' | null = null;
let initialized = false;

function notifyListeners() {
  const connected = hasGoogleDriveToken();
  const email = connected
    ? cachedDriveEmail || (cachedTokenSource === 'primary' ? firebaseAuth.currentUser?.email || null : null)
    : null;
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
  if (!hasGoogleDriveToken()) return null;
  return cachedDriveEmail || (cachedTokenSource === 'primary' ? firebaseAuth.currentUser?.email || null : null);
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
        if (cachedTokenSource === 'primary') {
          cachedDriveEmail = user.email || cachedDriveEmail;
        }
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn && cachedTokenSource === 'primary') {
        cachedAccessToken = null;
        cachedTokenExpiresAt = 0;
        cachedDriveEmail = null;
        cachedTokenSource = null;
        onAuthFailure?.();
      }
    } else if (!isSigningIn && cachedTokenSource === 'primary') {
      cachedAccessToken = null;
      cachedTokenExpiresAt = 0;
      cachedDriveEmail = null;
      cachedTokenSource = null;
      onAuthFailure?.();
    }
    notifyListeners();
  });
};

export const googleSignIn = async (options?: {
  includeWorkspaceScopes?: boolean;
}): Promise<{
  user: { uid: string; email: string; name: string; photoURL?: string | null };
  idToken: string;
  accessToken: string | null;
}> => {
  try {
    isSigningIn = true;
    const provider = options?.includeWorkspaceScopes ? primaryWorkspaceProvider : primaryBasicProvider;
    const result = await signInWithPopup(firebaseAuth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken || null;
    if (accessToken && options?.includeWorkspaceScopes) {
      cachedAccessToken = accessToken;
      // Google OAuth access tokens typically last 60m; refresh cleanly after 50m
      cachedTokenExpiresAt = Date.now() + 50 * 60 * 1000;
      cachedDriveEmail = result.user.email || result.user.providerData?.[0]?.email || null;
      cachedTokenSource = 'primary';
    }
    const idToken = await result.user.getIdToken();
    const resolvedEmail =
      result.user.email ||
      result.user.providerData?.find((p) => Boolean(p?.email))?.email ||
      '';
    notifyListeners();
    return {
      user: {
        uid: result.user.uid,
        email: resolvedEmail,
        name: result.user.displayName || resolvedEmail.split('@')[0] || 'Candidate',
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

async function fetchGoogleEmailFromAccessToken(token: string): Promise<string | null> {
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as any;
    return typeof data?.email === 'string' && data.email.trim() ? data.email.trim() : null;
  } catch {
    return null;
  }
}

export const connectGoogleDrive = async (options?: { forceSelectAccount?: boolean }): Promise<string> => {
  if (!options?.forceSelectAccount) {
    const existing = await getGoogleAccessToken();
    if (existing) return existing;
  }

  try {
    isSigningIn = true;
    const driveProvider = createDriveOnlyProvider(Boolean(options?.forceSelectAccount));
    let accessToken: string | null = null;
    let resolvedEmail: string | null = null;

    try {
      const result = await signInWithPopup(getDriveFirebaseAuth(), driveProvider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      accessToken = credential?.accessToken || null;
      resolvedEmail =
        result.user.email ||
        result.user.providerData?.find((p) => Boolean(p?.email))?.email ||
        null;
    } catch (popupErr: any) {
      // If the chosen Gmail exists in Firebase with Email/Password only, Google's OAuth
      // accessToken may still be present on the credential attached to the error.
      if (popupErr?.code === 'auth/account-exists-with-different-credential') {
        const fallbackCred = GoogleAuthProvider.credentialFromError(popupErr);
        if (fallbackCred?.accessToken) {
          accessToken = fallbackCred.accessToken;
          resolvedEmail =
            (popupErr?.customData?.email as string | undefined) ||
            (await fetchGoogleEmailFromAccessToken(accessToken));
        } else {
          throw popupErr;
        }
      } else {
        throw popupErr;
      }
    }

    if (!accessToken) {
      throw new Error('Google Drive permission was not granted. Please allow Google Drive access when choosing your Gmail account.');
    }

    if (!resolvedEmail) {
      resolvedEmail = await fetchGoogleEmailFromAccessToken(accessToken);
    }

    cachedAccessToken = accessToken;
    cachedTokenExpiresAt = Date.now() + 50 * 60 * 1000;
    cachedDriveEmail = resolvedEmail;
    cachedTokenSource = 'drive';
    notifyListeners();
    return accessToken;
  } finally {
    isSigningIn = false;
    notifyListeners();
  }
};

export const switchGoogleDriveAccount = async (): Promise<{
  accessToken: string;
  email: string | null;
}> => {
  const accessToken = await connectGoogleDrive({ forceSelectAccount: true });
  return {
    accessToken,
    email: cachedDriveEmail,
  };
};

export const disconnectGoogleDrive = async (): Promise<void> => {
  cachedAccessToken = null;
  cachedTokenExpiresAt = 0;
  cachedDriveEmail = null;
  cachedTokenSource = null;
  if (cachedDriveAuth) {
    await cachedDriveAuth.signOut().catch(() => {});
  }
  notifyListeners();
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
  cachedTokenSource = null;
  notifyListeners();
};

export const googleLogout = async (): Promise<void> => {
  cachedAccessToken = null;
  cachedTokenExpiresAt = 0;
  cachedDriveEmail = null;
  cachedTokenSource = null;
  if (cachedDriveAuth) {
    await cachedDriveAuth.signOut().catch(() => {});
  }
  await firebaseAuth.signOut();
  notifyListeners();
};
