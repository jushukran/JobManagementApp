import { router } from 'expo-router';
import { useState } from 'react';

import { BookingForm } from '@/components/booking/booking-form';
import { RequestList, type RequestRow } from '@/components/booking/request-list';
import { InviteCards, useMyInvites } from '@/components/invites';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, ErrorText, Heading, Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { must, useLoad } from '@/lib/use-load';

/**
 * Signed in without a role: either a new customer (who can request a cleaning right away)
 * or a cleaner waiting for the owner to give them access.
 */
export default function Pending() {
  const { session, profile, profileError, refreshProfile, signOut } = useAuth();
  const [checking, setChecking] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const { invites, reload: reloadInvites } = useMyInvites();

  // RLS: only this user's own requests.
  const { data, error, loading, reload } = useLoad(
    async () =>
      must(
        await supabase.from('booking_requests').select('*, property:properties(label, address)').order('created_at', { ascending: false }),
      ) as RequestRow[],
    [],
  );

  async function checkAgain() {
    setChecking(true);
    await refreshProfile();
    await Promise.all([reload(), reloadInvites()]);
    setChecking(false);
  }

  return (
    <Screen refreshing={loading} onRefresh={checkAgain}>
      <ThemedText type="smallBold">Signed in as {profile?.email ?? session?.user.email}</ThemedText>
      <ErrorText>{profileError ? `Couldn't load your profile: ${profileError}` : null}</ErrorText>
      <InviteCards invites={invites} />
      <Card>
        <ThemedText type="smallBold">Run a cleaning business?</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Start your own on JobOps: 14 days free, no card. Your account stays the same.
        </ThemedText>
        <Button title="Start my business" icon="sparkles" variant="secondary" onPress={() => router.push('/new-business')} />
      </Card>

      <Heading>Need a cleaning?</Heading>
      {showForm ? (
        <BookingForm
          defaultName={profile?.full_name}
          onSubmitted={async () => {
            setShowForm(false);
            await reload();
          }}
          onCancel={() => setShowForm(false)}
        />
      ) : (
        <Button title="Request a cleaning or quote" onPress={() => setShowForm(true)} />
      )}
      <ErrorText>{error}</ErrorText>
      {data && data.length > 0 && (
        <>
          <Heading>Your requests</Heading>
          <RequestList requests={data} mode="requester" emptyText="" onChanged={reload} />
        </>
      )}

      <Heading>Joining the cleaning team?</Heading>
      <Card>
        <ThemedText>
          Your account is waiting for the owner to give you access. Once they do, tap “Check again”.
        </ThemedText>
      </Card>
      <Button title="Check again" variant="secondary" busy={checking} onPress={checkAgain} />
      <Button title="Sign out" variant="secondary" onPress={signOut} />
    </Screen>
  );
}
