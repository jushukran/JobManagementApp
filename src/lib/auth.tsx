import type { Session } from '@supabase/supabase-js';
import { createContext, use, useCallback, useEffect, useRef, useState, type PropsWithChildren } from 'react';

import { supabase } from '@/lib/supabase';
import { logTwoStep } from '@/lib/two-step';
import type { Organization, Profile, UserRole } from '@/lib/types';

export type Membership = {
  org_id: string;
  role: UserRole;
  hourly_rate_cents: number | null;
  deactivated_at: string | null;
  organization: Organization;
};

type AuthState = {
  /** Null until sign-in is complete, the two-step code included. */
  session: Session | null;
  /** The password was right, but the code from the authenticator app is still to come. */
  needsCode: boolean;
  /** Role, rate and deactivated_at come from the membership of the active org, not the profile's own columns. */
  profile: Profile | null;
  /** The org the user acts in (profiles.active_org_id), or null when they are no longer a member of it. */
  org: Organization | null;
  memberships: Membership[];
  switchOrg: (orgId: string) => Promise<void>;
  /** True until the stored session (and its profile) has been read once. */
  loading: boolean;
  /** False from sign-in until this user's profile and memberships are read (or failed): role and org mean nothing yet. */
  profileReady: boolean;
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

/** The active org's branding source; null outside the provider or before sign-in. */
export function useActiveOrg() {
  return use(AuthContext)?.org ?? null;
}

export function AuthProvider({ children }: PropsWithChildren) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [needsCode, setNeedsCode] = useState(false);
  const latestLoad = useRef(0);

  const loadProfile = useCallback(async (userId: string | undefined) => {
    const load = ++latestLoad.current;
    if (!userId) {
      setLoadedFor(null);
      setProfile(null);
      setMemberships([]);
      setProfileError(null);
      setNeedsCode(false);
      return;
    }
    const [codeRes, profileRes, membersRes] = await Promise.all([
      supabase.rpc('needs_code'),
      supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
      supabase
        .from('org_members')
        .select('org_id, role, hourly_rate_cents, deactivated_at, organization:organizations(*)')
        .eq('user_id', userId),
    ]);
    // A slower answer for an earlier user or request must not replace a newer one.
    if (load !== latestLoad.current) return;
    setLoadedFor(userId);
    // Without the code the database shows this session nothing, so the other two answers are empty.
    setNeedsCode(codeRes.data === true);
    const error = codeRes.error ?? profileRes.error ?? membersRes.error;
    if (error || !profileRes.data) {
      if (!codeRes.data) console.error('[auth] loading profile failed', error);
      setProfileError(codeRes.data ? null : (error?.message ?? 'Your profile is missing.'));
      setProfile(null);
      setMemberships([]);
      return;
    }
    const own = profileRes.data as Profile;
    const list = (membersRes.data ?? []) as unknown as Membership[];
    const active = list.find((m) => m.org_id === own.active_org_id);
    setProfileError(null);
    setMemberships(list);
    // The access log covers owners' sign-in only.
    if (list.some((m) => m.role === 'owner')) logTwoStep();
    // profiles.role mirrors only one org; the membership of the active org is the truth.
    setProfile({
      ...own,
      role: active?.role ?? 'pending',
      hourly_rate_cents: active ? active.hourly_rate_cents : own.hourly_rate_cents,
      deactivated_at: active ? active.deactivated_at : own.deactivated_at,
    });
  }, []);

  const checkCode = useCallback(async () => {
    const { data, error } = await supabase.rpc('needs_code');
    if (error) console.error('[auth] needs_code failed', error);
    else setNeedsCode(data === true);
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
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED' || event === 'MFA_CHALLENGE_VERIFIED') {
        // Supabase deadlocks if another auth call is awaited inside this callback; defer it.
        setTimeout(() => loadProfile(next?.user.id), 0);
      } else if (event === 'TOKEN_REFRESHED') {
        // Two-step sign-in may have been changed on another device.
        setTimeout(checkCode, 0);
      }
    });

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [loadProfile, checkCode]);

  const refreshProfile = useCallback(() => loadProfile(session?.user.id), [loadProfile, session]);

  const switchOrg = useCallback(
    async (orgId: string) => {
      const { error } = await supabase.rpc('switch_org', { p_org: orgId });
      if (error) {
        console.error('[auth] switch_org failed', error);
        throw new Error(error.message);
      }
      await loadProfile(session?.user.id);
    },
    [loadProfile, session],
  );

  const org = memberships.find((m) => m.org_id === profile?.active_org_id)?.organization ?? null;

  const signOut = useCallback(async () => {
    // 'local': sign out this device only. supabase-js defaults to 'global', which ended the owner's
    // session everywhere whenever they signed out on their phone.
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) console.error('[auth] sign out failed', error);
  }, []);

  const profileReady = !!session && loadedFor === session.user.id;

  return (
    <AuthContext
      value={{
        session: needsCode ? null : session,
        needsCode: !!session && needsCode,
        profile,
        org,
        memberships,
        switchOrg,
        loading,
        profileReady,
        profileError,
        refreshProfile,
        signOut,
      }}>
      {children}
    </AuthContext>
  );
}
