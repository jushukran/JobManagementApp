import { useState } from 'react';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chips, Empty, ErrorText, Heading, Loading, Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { displayName } from '@/lib/jobs';
import { supabase } from '@/lib/supabase';
import type { Profile, UserRole } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

// 'client' is assigned automatically when a signup's email matches a client record,
// and 'owner' is never handed out from here.
const ASSIGNABLE = [
  { value: 'cleaner', label: 'Cleaner' },
  { value: 'pending', label: 'No access' },
] as const;

export function TeamTab() {
  const { profile: me, signOut } = useAuth();
  const [actionError, setActionError] = useState<string | null>(null);
  const { data, error, loading, reload } = useLoad(
    async () => must(await supabase.from('profiles').select('*').order('created_at')) as Profile[],
    [],
  );

  async function setRole(p: Profile, role: UserRole) {
    setActionError(null);
    const { error } = await supabase.from('profiles').update({ role }).eq('id', p.id);
    if (error) {
      console.error('[team] role change failed', error);
      setActionError(error.message);
    }
    await reload();
  }

  const pending = data?.filter((p) => p.role === 'pending') ?? [];
  const cleaners = data?.filter((p) => p.role === 'cleaner') ?? [];
  const others = data?.filter((p) => p.role === 'owner' || p.role === 'client') ?? [];

  const editable = (p: Profile) => (
    <Card key={p.id}>
      <ThemedText>{displayName(p)}</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {p.email}
        {p.phone ? ` · ${p.phone}` : ''}
      </ThemedText>
      <Chips options={ASSIGNABLE} value={p.role === 'cleaner' || p.role === 'pending' ? p.role : null} onChange={(r) => setRole(p, r)} />
    </Card>
  );

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <ErrorText>{error ?? actionError}</ErrorText>
      {!data && loading ? <Loading /> : null}

      <Heading>Waiting for access</Heading>
      {pending.length === 0 ? (
        <Empty>Nobody waiting. New cleaners appear here after they create an account.</Empty>
      ) : (
        pending.map(editable)
      )}

      <Heading>Cleaners</Heading>
      {cleaners.length === 0 ? <Empty>No cleaners yet.</Empty> : cleaners.map(editable)}

      <Heading>Owner and clients</Heading>
      {others.map((p) => (
        <Card key={p.id}>
          <ThemedText>
            {displayName(p)}
            {p.id === me?.id ? ' (you)' : ''}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {p.email} · {p.role === 'owner' ? 'Owner' : 'Client'}
          </ThemedText>
        </Card>
      ))}

      <Button title="Sign out" variant="secondary" onPress={signOut} />
    </Screen>
  );
}
