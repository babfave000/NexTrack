import React, { createContext, useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { Session as SupabaseSession, User as SupabaseUser } from '@supabase/supabase-js';
import { db } from '../db/dexie';
import type { User, Session, UserProfile } from '../db/dexie';
import { initializeDatabase } from '../utils/dataMigration';
import { isSupabaseConfigured, requireSupabase } from '../lib/supabase';

interface AuthContextType {
  user: User | null;
  session: Session | null;
  isLoading: boolean;
  authMode: 'supabase' | 'unknown';
  login: (email: string, password: string) => Promise<{ success: boolean; message: string }>;
  register: (userData: Omit<User, 'id' | 'createdAt' | 'updatedAt'>) => Promise<{ success: boolean; message: string; requiresEmailConfirmation?: boolean }>;
  logout: () => Promise<void>;
  checkSession: () => Promise<boolean>;
  sendPasswordResetEmail: (email: string) => Promise<{ success: boolean; message: string }>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
}

async function ensureDbOpen() {
  if (!db.isOpen()) await db.open();
}

async function provisionLocalProfile(authUser: SupabaseUser): Promise<User> {
  await ensureDbOpen();
  const email = authUser.email;
  if (!email) throw new Error('Your Supabase account does not have an email address.');

  const now = new Date();
  const displayName =
    (typeof authUser.user_metadata?.full_name === 'string' && authUser.user_metadata.full_name.trim()) ||
    email.split('@')[0] ||
    'User';

  let localUser = await db.users.where('email').equals(email).first();
  if (localUser?.id) {
    const patch: Partial<User> = {
      uuid: authUser.id,
      name: displayName,
      updatedAt: now,
      password: '',
    };
    await db.users.update(localUser.id, patch);
    localUser = { ...localUser, ...patch };
  } else {
    const userDraft: Omit<User, 'id'> = {
      email,
      password: '',
      name: displayName,
      role: 'user',
      uuid: authUser.id,
      createdAt: now,
      updatedAt: now,
    };
    const id = await db.users.add(userDraft as User);
    localUser = { ...userDraft, id } as User;

    const organizationId = await db.organizations.add({
      name: `${displayName}'s Business`,
      ownerId: id,
      createdAt: now,
      updatedAt: now,
    });
    await db.userOrganizations.add({
      userId: id,
      organizationId,
      role: 'user',
      joinedAt: now,
    });
  }

  const profile: UserProfile = {
    id: `profile-${localUser.id}`,
    businessName: `${displayName}'s Business`,
    email,
    lowStockThreshold: 0,
    showLowStockWarnings: true,
    autoBackupFrequency: 24,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    userId: localUser.id!,
  };
  await db.userProfile.put(profile);
  return localUser;
}

function toLocalSession(authSession: SupabaseSession, userId: number): Session {
  return {
    userId,
    token: authSession.access_token,
    expiresAt: new Date((authSession.expires_at ?? Math.floor(Date.now() / 1000) + 3600) * 1000),
    createdAt: new Date(),
  };
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [dbInitialized, setDbInitialized] = useState(false);

  const applyAuthSession = useCallback(async (authSession: SupabaseSession | null) => {
    if (!authSession?.user) {
      setUser(null);
      setSession(null);
      return false;
    }

    const localUser = await provisionLocalProfile(authSession.user);
    setUser(localUser);
    setSession(toLocalSession(authSession, localUser.id!));
    return true;
  }, []);

  const checkSession = useCallback(async (): Promise<boolean> => {
    if (!dbInitialized) return false;
    try {
      setIsLoading(true);
      const client = requireSupabase();
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      return await applyAuthSession(data.session);
    } catch (error) {
      console.error('Supabase session check failed:', error);
      setUser(null);
      setSession(null);
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [applyAuthSession, dbInitialized]);

  useEffect(() => {
    let active = true;
    initializeDatabase()
      .catch((error) => console.error('Failed to initialize local database:', error))
      .finally(() => {
        if (active) setDbInitialized(true);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!dbInitialized) return;
    let active = true;
    if (!isSupabaseConfigured) {
      setIsLoading(false);
      console.error('Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.');
      return () => { active = false; };
    }
    const client = requireSupabase();
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, authSession) => {
      if (!active) return;
      // Defer IndexedDB work out of the auth callback to avoid blocking Supabase's
      // internal event processing and to prevent auth callback deadlocks.
      window.setTimeout(() => {
        if (!active) return;
        void applyAuthSession(authSession).catch((error) => {
          console.error('Failed to hydrate local user profile:', error);
          setUser(null);
          setSession(null);
        }).finally(() => {
          if (active) setIsLoading(false);
        });
      }, 0);
    });
    void checkSession();
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [applyAuthSession, checkSession, dbInitialized]);

  const login = async (email: string, password: string) => {
    try {
      setIsLoading(true);
      const client = requireSupabase();
      const { data, error } = await client.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });
      if (error) throw error;
      if (!data.session) {
        return { success: false, message: 'Sign-in completed without an active session. Check your email confirmation and try again.' };
      }
      await applyAuthSession(data.session);
      return { success: true, message: 'Login successful! Redirecting to dashboard...' };
    } catch (error) {
      console.error('Supabase login failed:', error);
      return { success: false, message: error instanceof Error ? error.message : 'Unable to sign in. Please try again.' };
    } finally {
      setIsLoading(false);
    }
  };

  const register = async (userData: Omit<User, 'id' | 'createdAt' | 'updatedAt'>) => {
    try {
      setIsLoading(true);
      const client = requireSupabase();
      const { data, error } = await client.auth.signUp({
        email: userData.email.trim().toLowerCase(),
        password: userData.password,
        options: {
          data: { full_name: userData.name.trim() },
          emailRedirectTo: `${window.location.origin}/login`,
        },
      });
      if (error) throw error;
      if (data.session) {
        await applyAuthSession(data.session);
        return { success: true, message: 'Account created successfully! Redirecting to dashboard...' };
      }
      return {
        success: true,
        requiresEmailConfirmation: true,
        message: 'Account created. Check your email to confirm your address, then sign in.',
      };
    } catch (error) {
      console.error('Supabase registration failed:', error);
      return { success: false, message: error instanceof Error ? error.message : 'Registration failed. Please try again.' };
    } finally {
      setIsLoading(false);
    }
  };

  const logout = async () => {
    try {
      setIsLoading(true);
      const client = requireSupabase();
      const { error } = await client.auth.signOut();
      if (error) throw error;
    } catch (error) {
      console.error('Supabase sign-out failed:', error);
    } finally {
      setUser(null);
      setSession(null);
      setIsLoading(false);
    }
  };

  const sendPasswordResetEmail = async (email: string) => {
    try {
      const client = requireSupabase();
      const { error } = await client.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) throw error;
      return { success: true, message: `If an account exists for ${email}, a password reset email has been sent.` };
    } catch (error) {
      console.error('Supabase password reset request failed:', error);
      return { success: false, message: error instanceof Error ? error.message : 'Unable to send password reset email.' };
    }
  };

  const value: AuthContextType = {
    user,
    session,
    isLoading,
    authMode: user ? 'supabase' : 'unknown',
    login,
    register,
    logout,
    checkSession,
    sendPasswordResetEmail,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export default AuthContext;
