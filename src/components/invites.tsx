import { router } from 'expo-router';
import { useState } from 'react';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, ErrorText } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { formatDay } from '@/lib/format';
import { supabase } from '@/lib/supabase';
import type { MyInvite } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

const AS: Record<MyInvite['role'], string> = { cleaner: 'a cleaner', client: 'a client' };

/** Open invites for the signed-in user's email (my_invites matches on the auth email server-side). */
export function useMyInvites() {
  const { session } = useAuth();
  const userId = session?.user.id;
  const { data, error, reload } = useLoad(
    async () => (userId ? (must(await supabase.rpc('my_invites')) as MyInvite[]) : []),
    [userId],
  );
  return { invites: data ?? [], error, reload };
}

/** One card per invite; accepting joins that business, switches to it and starts over at its home. */
export function InviteCards({ invites, onAccepted }: { invites: MyInvite[]; onAccepted?: () => void }) {
  const { refreshProfile } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function accept(id: string) {
    setBusy(id);
    setError(null);
    const { error } = await supabase.rpc('accept_invite', { p_invite: id });
    if (error) {
      console.error('[invites] accept_invite failed', error);
      setError(error.message);
      setBusy(null);
      return;
    }
    await refreshProfile();
    setBusy(null);
    onAccepted?.();
    router.replace('/');
  }

  return (
    <>
      {invites.map((i) => (
        <Card key={i.id}>
          <ThemedText type="smallBold">
            {i.org_name} invited you as {AS[i.role]}.
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Accepting adds {i.org_name} to your account; you can switch businesses from the account menu. Expires{' '}
            {formatDay(i.expires_at)}.
          </ThemedText>
          <Button title="Accept invite" icon="check" busy={busy === i.id} disabled={busy !== null} onPress={() => accept(i.id)} />
        </Card>
      ))}
      <ErrorText>{error}</ErrorText>
    </>
  );
}
