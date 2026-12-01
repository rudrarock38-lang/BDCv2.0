import { initializeApp, FirebaseApp } from 'firebase/app';
import {
  getAuth,
  Auth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  updateProfile,
} from 'firebase/auth';
import {
  getFirestore,
  Firestore,
  doc,
  setDoc,
  getDoc,
  getDocFromServer,
} from 'firebase/firestore';
import firebaseConfigJson from '../../firebase-applet-config.json';

export const firebaseConfig = firebaseConfigJson as typeof firebaseConfigJson & { firestoreDatabaseId?: string };

export const firebaseApp: FirebaseApp = initializeApp(firebaseConfig);
export const firestoreDb: Firestore = firebaseConfig.firestoreDatabaseId
  ? getFirestore(firebaseApp, firebaseConfig.firestoreDatabaseId)
  : getFirestore(firebaseApp);
export const firebaseAuth: Auth = getAuth(firebaseApp);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: firebaseAuth.currentUser?.uid,
      email: firebaseAuth.currentUser?.email,
      emailVerified: firebaseAuth.currentUser?.emailVerified,
      isAnonymous: firebaseAuth.currentUser?.isAnonymous,
      tenantId: firebaseAuth.currentUser?.tenantId,
      providerInfo:
        firebaseAuth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(firestoreDb, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

testConnection();

export function formatFirebaseError(err: any): string {
  const code = err?.code || '';
  const msg = err?.message || '';
  if (code === 'auth/email-already-in-use') {
    return 'This email address is already registered. Please sign in or reset your password.';
  }
  if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
    return 'Invalid email or password. Please check your credentials and try again.';
  }
  if (code === 'auth/user-not-found') {
    return 'No account found with this email address.';
  }
  if (code === 'auth/weak-password') {
    return 'Password should be at least 6 characters long.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Too many attempts. Please wait a few minutes and try again.';
  }
  if (code === 'auth/popup-closed-by-user') {
    return 'Google sign-in popup was closed before completion.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'This preview domain is not authorized for Google Sign-In popup yet.';
  }
  return msg || 'Authentication failed. Please try again.';
}

export async function registerWithFirebaseEmail(params: {
  email: string;
  password: string;
  name: string;
  role: 'admin' | 'student';
  mobile?: string;
  roll_number?: string;
  sendVerification?: boolean;
}) {
  const cred = await createUserWithEmailAndPassword(firebaseAuth, params.email, params.password);
  if (params.name) {
    await updateProfile(cred.user, { displayName: params.name });
  }
  if (params.sendVerification !== false && !cred.user.emailVerified) {
    await sendEmailVerification(cred.user).catch(() => {});
  }
  const idToken = await cred.user.getIdToken();
  const rollNumber = params.roll_number || `ROLL-${Date.now().toString().slice(-6)}`;

  try {
    await setDoc(
      doc(firestoreDb, 'users', cred.user.uid),
      {
        id: cred.user.uid,
        name: params.name,
        email: params.email,
        mobile: params.mobile || '',
        roll_number: rollNumber,
        role: 'student',
        status: 'active',
        emailVerified: cred.user.emailVerified,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('[Firestore] User profile non-blocking sync:', err);
  }

  return {
    idToken,
    emailVerified: cred.user.emailVerified,
    profile: {
      uid: cred.user.uid,
      email: cred.user.email || params.email,
      name: params.name,
      role: params.role,
      mobile: params.mobile,
      roll_number: rollNumber,
    },
  };
}

export async function loginWithFirebaseEmail(
  email: string,
  password: string,
  expectedRole?: 'admin' | 'student'
) {
  const cred = await signInWithEmailAndPassword(firebaseAuth, email, password);
  const idToken = await cred.user.getIdToken();
  let storedProfile: Record<string, any> = {};
  try {
    const snap = await getDoc(doc(firestoreDb, 'users', cred.user.uid));
    if (snap.exists()) {
      storedProfile = snap.data() || {};
    }
  } catch {
    // fallback to backend sync
  }

  return {
    idToken,
    emailVerified: cred.user.emailVerified,
    profile: {
      uid: cred.user.uid,
      email: cred.user.email || email,
      name: storedProfile.name || cred.user.displayName || email.split('@')[0],
      role: (expectedRole || storedProfile.role || 'student') as 'admin' | 'student',
      mobile: storedProfile.mobile || '',
      roll_number: storedProfile.roll_number || '',
    },
  };
}

export async function resendFirebaseEmailVerification(): Promise<void> {
  if (!firebaseAuth.currentUser) {
    throw new Error('Please sign in or register first so we can send a verification email.');
  }
  await sendEmailVerification(firebaseAuth.currentUser);
}

export async function checkFirebaseEmailVerificationStatus(): Promise<{
  verified: boolean;
  email: string;
  idToken?: string;
}> {
  if (!firebaseAuth.currentUser) {
    return { verified: false, email: '' };
  }
  await firebaseAuth.currentUser.reload();
  const idToken = await firebaseAuth.currentUser.getIdToken(true);
  return {
    verified: Boolean(firebaseAuth.currentUser.emailVerified),
    email: firebaseAuth.currentUser.email || '',
    idToken,
  };
}

export async function sendFirebasePasswordReset(email: string, continueUrl?: string): Promise<void> {
  if (continueUrl) {
    await sendPasswordResetEmail(firebaseAuth, email, { url: continueUrl }).catch(() =>
      sendPasswordResetEmail(firebaseAuth, email)
    );
  } else {
    await sendPasswordResetEmail(firebaseAuth, email);
  }
}

export async function waitForFirebaseUser(timeoutMs = 2500) {
  try {
    if (typeof firebaseAuth.authStateReady === 'function') {
      await Promise.race([
        firebaseAuth.authStateReady(),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    }
  } catch {
    // ignore hydration errors
  }
  return firebaseAuth.currentUser;
}
