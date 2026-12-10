import type { Session } from '@supabase/supabase-js';
import { createContext, use, useCallback, useEffect, useState, type PropsWithChildren } from 'react';

import { supabase } from '@/lib/supabase';
import type { Profile } from '@/lib/types';

type AuthState = {
  session: Session | null;
  profile: Profile | null;
  /** True until the stored session (and its profile) has been read once. */
  loading: boolean;
  profileError: string | null;
  refreshProfile: () => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function useAuth() {
  const value = use(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>');
  return value;
}

export function AuthProvider({ children }: PropsWithChildren) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileError, setProfileError] = useState<string | null>(null);

  const loadProfile = useCallback(async (userId: string | undefined) => {
    if (!userId) {
      setProfile(null);
      setProfileError(null);
      return;
    }
    const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).single();
    if (error) {
      console.error('[auth] loading profile failed', error);
      setProfileError(error.message);
      setProfile(null);
    } else {
      setProfileError(null);
      setProfile(data as Profile);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    supabase.auth.getSession().then(async ({ data, error }) => {
      if (error) console.error('[auth] reading stored session failed', error);
      if (cancelled) return;
      setSession(data.session);
      await loadProfile(data.session?.user.id);
      if (!cancelled) setLoading(false);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((event, next) => {
      setSession(next);
      // Token refreshes keep the same user; only reload the profile when the user changes.
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') {
        // Supabase deadlocks if another auth call is awaited inside this callback; defer it.
        setTimeout(() => loadProfile(next?.user.id), 0);
      }
    });

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [loadProfile]);

  const refreshProfile = useCallback(() => loadProfile(session?.user.id), [loadProfile, session]);

  const signOut = useCallback(async () => {
    // 'local': sign out this device only. supabase-js defaults to 'global', which ended the owner's
    // session everywhere whenever they signed out on their phone.
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) console.error('[auth] sign out failed', error);
  }, []);

  return (
    <AuthContext value={{ session, profile, loading, profileError, refreshProfile, signOut }}>
      {children}
    </AuthContext>
  );
}
