import React, { createContext, useContext, useState, useEffect } from 'react';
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
  firebaseProjectId: string;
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
const FIREBASE_PROJECT_ID = firebaseConfig.projectId;

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(LOCAL_STORAGE_KEY);
      const token = getAuthToken();
      if (stored && token) {
        setUser(JSON.parse(stored));
      } else {
        localStorage.removeItem(LOCAL_STORAGE_KEY);
        setAuthToken(null);
        setUser(null);
      }
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }

    initGoogleAuth();
  }, []);

  const persistSession = (nextUser: User, token?: string) => {
    if (token) setAuthToken(token);
    setUser(nextUser);
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(nextUser));
  };

  const login = async (identifier: string, pass: string, role?: string) => {
    const cleanId = identifier.trim();

    if (cleanId.includes('@')) {
      try {
        const fbRes = await loginWithFirebaseEmail(cleanId, pass, role as 'admin' | 'student' | undefined);
        const syncRes = await api.firebaseSync({
          uid: fbRes.profile.uid,
          email: fbRes.profile.email,
          name: fbRes.profile.name,
          role: fbRes.profile.role,
          mobile: fbRes.profile.mobile,
          roll_number: fbRes.profile.roll_number,
          email_verified: fbRes.emailVerified,
          idToken: fbRes.idToken,
        });

        persistSession(syncRes.user, syncRes.token);
        return;
      } catch (fbErr: any) {
        console.warn('[Firebase Auth] Falling back to backend verification if roll/legacy account:', fbErr?.code || fbErr?.message);
      }
    }

    const data = await api.login(cleanId, pass, role);
    persistSession(data.user, data.token);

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

      const verifiedUser: User = {
        ...data.user,
        email_verified: 1,
        emailVerified: true,
      };
      persistSession(verifiedUser, data.token);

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

      persistSession(registeredUser, syncRes.token);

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
          persistSession({ ...syncRes.user, email_verified: 1, emailVerified: true }, syncRes.token);
          return { verified: true, user: syncRes.user };
        } catch (e) {
          console.warn('[Firebase Sync] verification update error:', e);
          persistSession(updatedUser);
          return { verified: true, user: updatedUser };
        }
      }
    }

    return { verified: false };
  };

  const updateUserProfile = (updatedUser: User) => {
    persistSession(updatedUser);
  };

  const logout = () => {
    googleLogout().catch(() => {});
    setAuthToken(null);
    setUser(null);
    localStorage.removeItem(LOCAL_STORAGE_KEY);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        firebaseProjectId: FIREBASE_PROJECT_ID,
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
