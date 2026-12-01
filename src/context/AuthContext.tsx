import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { User } from '../types';
import { api, setAuthToken, getAuthToken } from '../api/client';
import { googleSignIn, googleLogout, initGoogleAuth } from '../lib/googleAuth';
import {
  firestoreDb,
  firebaseAuth,
  firebaseConfig,
  registerWithFirebaseEmail,
  loginWithFirebaseEmail,
  resendFirebaseEmailVerification,
  checkFirebaseEmailVerificationStatus,
  formatFirebaseError
} from '../lib/firebase';
import { doc, setDoc } from 'firebase/firestore';

export interface RegisterResult {
  email_verification_required?: boolean;
  email?: string;
  message?: string;
  user?: User;
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  activePanel: 'student' | 'admin';
  setActivePanel: (panel: 'student' | 'admin') => void;
  firebaseProjectId: string;
  sessionNotice: string | null;
  expiredRoleHint: 'admin' | 'student' | null;
  clearSessionNotice: () => void;
  login: (identifier: string, pass: string, role?: string) => Promise<void>;
  loginWithGoogle: (forceRole?: 'admin' | 'student') => Promise<User>;
  register: (payload: {
    name: string;
    email: string;
    mobile?: string;
    roll_number?: string;
    password: string;
  }) => Promise<RegisterResult>;
  resendVerificationEmail: () => Promise<void>;
  checkEmailVerified: () => Promise<{ verified: boolean; user?: User }>;
  updateUserProfile: (updatedUser: User) => void;
  logout: () => void;
}

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

const LOCAL_STORAGE_KEY = 'pariksha_cbt_auth_user';
const ACTIVE_PANEL_KEY = 'pariksha_cbt_active_panel';
const FIREBASE_PROJECT_ID = firebaseConfig.projectId;

function isValidUser(val: unknown): val is User {
  if (!val || typeof val !== 'object') return false;
  const u = val as Record<string, unknown>;
  return (
    typeof u.id === 'string' &&
    u.id.length > 0 &&
    typeof u.email === 'string' &&
    u.email.length > 0 &&
    (u.role === 'admin' || u.role === 'student')
  );
}

function readStoredPanel(userRole?: string): 'student' | 'admin' {
  if (userRole !== 'admin') return 'student';
  try {
    return localStorage.getItem(ACTIVE_PANEL_KEY) === 'admin' ? 'admin' : 'student';
  } catch {
    return 'student';
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const userRef = useRef<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [activePanel, setActivePanelState] = useState<'student' | 'admin'>(() => {
    try {
      const rawUser = localStorage.getItem(LOCAL_STORAGE_KEY);
      const parsed = rawUser ? JSON.parse(rawUser) : null;
      if (isValidUser(parsed) && parsed.role === 'admin' && localStorage.getItem(ACTIVE_PANEL_KEY) === 'admin') {
        return 'admin';
      }
    } catch {
      // ignore
    }
    return 'student';
  });
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [expiredRoleHint, setExpiredRoleHint] = useState<'admin' | 'student' | null>(null);

  const setActivePanel = (panel: 'student' | 'admin') => {
    const activeRole = userRef.current?.role;
    const effective: 'student' | 'admin' = panel === 'admin' && activeRole === 'admin' ? 'admin' : 'student';
    setActivePanelState(effective);
    try {
      localStorage.setItem(ACTIVE_PANEL_KEY, effective);
    } catch {
      // ignore
    }
  };

  const persistSession = (nextUser: User, token?: string, targetPortal?: 'student' | 'admin') => {
    if (!isValidUser(nextUser)) return;
    if (token) setAuthToken(token);
    userRef.current = nextUser;
    setUser(nextUser);
    setSessionNotice(null);
    setExpiredRoleHint(null);
    const resolvedPanel: 'student' | 'admin' =
      nextUser.role === 'admin'
        ? targetPortal ?? readStoredPanel(nextUser.role)
        : 'student';
    setActivePanelState(resolvedPanel);
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(nextUser));
      localStorage.setItem(ACTIVE_PANEL_KEY, resolvedPanel);
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    let cancelled = false;
    initGoogleAuth();

    const handleSessionRefreshed = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (isValidUser(detail?.user)) {
        userRef.current = detail.user;
        setUser(detail.user);
        setSessionNotice(null);
        setExpiredRoleHint(null);
        setActivePanelState(readStoredPanel(detail.user.role));
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(detail.user));
        } catch {
          // ignore storage errors
        }
      }
    };

    const handleSessionExpired = () => {
      let prevHint: 'admin' | 'student' | null = null;
      try {
        const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
        const prevPanel = localStorage.getItem(ACTIVE_PANEL_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.role === 'admin' && prevPanel === 'admin') {
            prevHint = 'admin';
          } else if (parsed?.role === 'admin' || parsed?.role === 'student') {
            prevHint = 'student';
          }
        }
      } catch {
        // ignore
      }
      setAuthToken(null);
      userRef.current = null;
      setUser(null);
      setActivePanelState('student');
      try {
        localStorage.removeItem(LOCAL_STORAGE_KEY);
        localStorage.removeItem(ACTIVE_PANEL_KEY);
      } catch {
        // ignore
      }
      if (prevHint) setExpiredRoleHint(prevHint);
      setSessionNotice('Your previous session expired. Please sign in again to continue.');
    };

    window.addEventListener('pariksha:session-refreshed', handleSessionRefreshed);
    window.addEventListener('pariksha:session-expired', handleSessionExpired);

    (async () => {
      try {
        const stored = localStorage.getItem(LOCAL_STORAGE_KEY);
        const token = getAuthToken();
        if (stored && token) {
          const parsedUser = JSON.parse(stored);
          if (!isValidUser(parsedUser)) {
            localStorage.removeItem(LOCAL_STORAGE_KEY);
            localStorage.removeItem(ACTIVE_PANEL_KEY);
            setAuthToken(null);
            userRef.current = null;
            if (!cancelled) {
              setUser(null);
              setActivePanelState('student');
            }
            return;
          }
          userRef.current = parsedUser;
          setUser(parsedUser);
          setActivePanelState(readStoredPanel(parsedUser.role));
          try {
            const sessionRes = await api.checkSession();
            if (!cancelled && sessionRes?.valid && isValidUser(sessionRes?.user)) {
              userRef.current = sessionRes.user;
              setUser(sessionRes.user);
              setActivePanelState(readStoredPanel(sessionRes.user.role));
              try {
                localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(sessionRes.user));
              } catch {
                // ignore storage errors
              }
            }
          } catch {
            // If checkSession returned 401 and couldn't refresh, handleSessionExpired already cleared it.
            // If it was a transient network hiccup (server still restarting), keep cached user temporarily;
            // any subsequent API call also auto-refreshes via authFetchWithRetry.
          }
        } else {
          localStorage.removeItem(LOCAL_STORAGE_KEY);
          localStorage.removeItem(ACTIVE_PANEL_KEY);
          setAuthToken(null);
          userRef.current = null;
          if (!cancelled) {
            setUser(null);
            setActivePanelState('student');
          }
        }
      } catch {
        try {
          localStorage.removeItem(LOCAL_STORAGE_KEY);
          localStorage.removeItem(ACTIVE_PANEL_KEY);
        } catch {
          // ignore
        }
        setAuthToken(null);
        userRef.current = null;
        if (!cancelled) {
          setUser(null);
          setActivePanelState('student');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      window.removeEventListener('pariksha:session-refreshed', handleSessionRefreshed);
      window.removeEventListener('pariksha:session-expired', handleSessionExpired);
    };
  }, []);

  const login = async (identifier: string, pass: string, role?: string) => {
    const cleanId = identifier.trim();
    const targetPortal: 'student' | 'admin' = role === 'admin' ? 'admin' : 'student';

    if (cleanId.includes('@')) {
      try {
        const fbRes = await loginWithFirebaseEmail(cleanId, pass, role as 'admin' | 'student' | undefined);
        const syncRes = await api.firebaseSync({
          uid: fbRes.profile.uid,
          email: fbRes.profile.email,
          name: fbRes.profile.name,
          role: targetPortal,
          mobile: fbRes.profile.mobile,
          roll_number: fbRes.profile.roll_number,
          email_verified: fbRes.emailVerified,
          idToken: fbRes.idToken,
        });

        if (targetPortal === 'admin' && syncRes?.user?.role !== 'admin') {
          throw new Error('Access denied: Administrator privileges required.');
        }

        persistSession(syncRes.user, syncRes.token, targetPortal);
        return;
      } catch (fbErr: any) {
        if (fbErr?.status === 403 || String(fbErr?.message || '').includes('Administrator privileges')) {
          throw fbErr;
        }
        console.warn('[Firebase Auth] Falling back to backend verification if roll/legacy account:', fbErr?.code || fbErr?.message);
      }
    }

    const data = await api.login(cleanId, pass, role);
    if (targetPortal === 'admin' && data?.user?.role !== 'admin') {
      throw new Error('Access denied: Administrator privileges required.');
    }
    persistSession(data.user, data.token, targetPortal);

    if (
      firebaseAuth.currentUser &&
      (firebaseAuth.currentUser.uid === data.user.id || firebaseAuth.currentUser.email === data.user.email)
    ) {
      try {
        await setDoc(
          doc(firestoreDb, 'users', firebaseAuth.currentUser.uid),
          {
            id: data.user.id,
            name: data.user.name,
            email: data.user.email,
            mobile: data.user.mobile || '',
            roll_number: data.user.roll_number || '',
            role: data.user.role,
            status: data.user.status || 'active',
            updated_at: new Date().toISOString(),
          },
          { merge: true }
        );
      } catch (e) {
        console.warn('[Firestore] Non-blocking client sync note:', e);
      }
    }
  };

  const loginWithGoogle = async (forceRole?: 'admin' | 'student'): Promise<User> => {
    const targetPortal: 'student' | 'admin' = forceRole === 'admin' ? 'admin' : 'student';
    try {
      const googleResult = await googleSignIn();
      if (!googleResult?.user?.email) {
        throw new Error('Google account email could not be verified.');
      }

      const data = await api.googleLogin({
        email: googleResult.user.email,
        name: googleResult.user.name || undefined,
        idToken: googleResult.idToken,
        googleToken: googleResult.accessToken,
        forceRole,
      });

      if (targetPortal === 'admin' && data?.user?.role !== 'admin') {
        throw new Error('This Google account does not have administrator privileges.');
      }

      const verifiedUser: User = {
        ...data.user,
        email_verified: 1,
        emailVerified: true,
      };
      persistSession(verifiedUser, data.token, targetPortal);

      if (firebaseAuth.currentUser) {
        try {
          await setDoc(
            doc(firestoreDb, 'users', firebaseAuth.currentUser.uid),
            {
              id: data.user.id,
              name: data.user.name,
              email: data.user.email,
              role: data.user.role,
              roll_number: data.user.roll_number,
              status: data.user.status || 'active',
              emailVerified: true,
              updated_at: new Date().toISOString(),
            },
            { merge: true }
          );
        } catch {
          // Non-blocking Firestore sync
        }
      }

      return verifiedUser;
    } catch (err: any) {
      throw new Error(formatFirebaseError(err));
    }
  };

  const register = async (payload: {
    name: string;
    email: string;
    mobile?: string;
    roll_number?: string;
    password: string;
  }): Promise<RegisterResult> => {
    let otpRequired = true;
    try {
      const cfg = await api.getRegistrationConfig();
      otpRequired = cfg.student_reg_otp_enabled !== false;
    } catch {
      otpRequired = true;
    }

    try {
      const fbRes = await registerWithFirebaseEmail({
        email: payload.email,
        password: payload.password,
        name: payload.name,
        role: 'student',
        mobile: payload.mobile,
        roll_number: payload.roll_number,
        sendVerification: otpRequired,
      });

      const syncRes = await api.firebaseSync({
        uid: fbRes.profile.uid,
        email: fbRes.profile.email,
        name: fbRes.profile.name,
        role: 'student',
        mobile: fbRes.profile.mobile,
        roll_number: fbRes.profile.roll_number,
        email_verified: otpRequired ? fbRes.emailVerified : true,
        idToken: fbRes.idToken,
        password: payload.password,
      });

      const registeredUser: User = {
        ...syncRes.user,
        email_verified: otpRequired ? (fbRes.emailVerified ? 1 : 0) : 1,
        emailVerified: otpRequired ? fbRes.emailVerified : true,
      };

      persistSession(registeredUser, syncRes.token, 'student');

      return {
        email_verification_required: otpRequired && !fbRes.emailVerified,
        email: fbRes.profile.email,
        message:
          otpRequired && !fbRes.emailVerified
            ? 'Verification email sent. Please check your inbox and spam folder.'
            : 'Candidate registered and activated successfully!',
        user: registeredUser,
      };
    } catch (fbErr: any) {
      throw new Error(formatFirebaseError(fbErr));
    }
  };

  const resendVerificationEmail = async (): Promise<void> => {
    try {
      await resendFirebaseEmailVerification();
    } catch (err: any) {
      throw new Error(formatFirebaseError(err));
    }
  };

  const checkEmailVerified = async (): Promise<{ verified: boolean; user?: User }> => {
    const status = await checkFirebaseEmailVerificationStatus();
    if (status.verified) {
      const activeUser =
        user ||
        (firebaseAuth.currentUser
          ? {
              id: firebaseAuth.currentUser.uid,
              name: firebaseAuth.currentUser.displayName || status.email.split('@')[0],
              email: status.email,
              roll_number: `ROLL-${Date.now().toString().slice(-6)}`,
              role: 'student' as const,
              status: 'active' as const,
              created_at: new Date().toISOString(),
            }
          : null);

      if (activeUser) {
        const updatedUser: User = {
          ...activeUser,
          email_verified: 1,
          emailVerified: true,
          status: 'active',
        };

        try {
          const syncRes = await api.firebaseSync({
            uid: updatedUser.id,
            email: updatedUser.email,
            name: updatedUser.name,
            role: updatedUser.role,
            roll_number: updatedUser.roll_number,
            email_verified: true,
            idToken: status.idToken,
          });
          persistSession({ ...syncRes.user, email_verified: 1, emailVerified: true }, syncRes.token, 'student');
          return { verified: true, user: syncRes.user };
        } catch (e) {
          console.warn('[Firebase Sync] verification update error:', e);
          persistSession(updatedUser, undefined, 'student');
          return { verified: true, user: updatedUser };
        }
      }
    }

    return { verified: false };
  };

  const updateUserProfile = (updatedUser: User) => {
    persistSession(updatedUser);
  };

  const clearSessionNotice = () => {
    setSessionNotice(null);
    setExpiredRoleHint(null);
  };

  const logout = () => {
    googleLogout().catch(() => {});
    setAuthToken(null);
    userRef.current = null;
    setUser(null);
    setActivePanelState('student');
    setSessionNotice(null);
    setExpiredRoleHint(null);
    try {
      localStorage.removeItem(LOCAL_STORAGE_KEY);
      localStorage.removeItem(ACTIVE_PANEL_KEY);
    } catch {
      // ignore
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        activePanel,
        setActivePanel,
        firebaseProjectId: FIREBASE_PROJECT_ID,
        sessionNotice,
        expiredRoleHint,
        clearSessionNotice,
        login,
        loginWithGoogle,
        register,
        resendVerificationEmail,
        checkEmailVerified,
        updateUserProfile,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
};
