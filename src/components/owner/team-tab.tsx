import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chips, Empty, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { formatDay } from '@/lib/format';
import { displayName } from '@/lib/jobs';
import { centsToInput, formatMoney, parseMoney } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import type { OrgInvite, Profile, UserRole } from '@/lib/types';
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
  const { data, error, loading, reload } = useLoad(async () => {
    const [profiles, signedIds] = await Promise.all([
      supabase.from('org_people').select('*').order('created_at'),
      // ids of cleaners who signed the current agreement; null when none is published
      supabase.rpc('current_agreement_id').then(async ({ data: agreementId, error }) => {
        if (error) throw new Error(error.message);
        if (!agreementId) return null;
        const rows = must(
          await supabase.from('agreement_acceptances').select('cleaner_id').eq('agreement_id', agreementId as string),
        ) as { cleaner_id: string }[];
        return new Set(rows.map((r) => r.cleaner_id));
      }),
    ]);
    return { profiles: must(profiles) as Profile[], signedIds };
  }, []);
  const profiles = data?.profiles;

  async function setRole(p: Profile, role: UserRole) {
    setActionError(null);
    const { error } = await supabase.from('profiles').update({ role }).eq('id', p.id);
    if (error) {
      console.error('[team] role change failed', error);
      setActionError(error.message);
    }
    await reload();
  }

  async function setPetComfort(p: Profile, which: 'dogs' | 'cats') {
    setActionError(null);
    const patch = which === 'dogs' ? { ok_with_dogs: !p.ok_with_dogs } : { ok_with_cats: !p.ok_with_cats };
    const { error } = await supabase.from('profiles').update(patch).eq('id', p.id);
    if (error) {
      console.error('[team] pet preference change failed', error);
      setActionError(error.message);
    }
    await reload();
  }

  const pending = profiles?.filter((p) => p.role === 'pending') ?? [];
  const cleaners = profiles?.filter((p) => p.role === 'cleaner' && !p.deactivated_at) ?? [];
  const former = profiles?.filter((p) => p.role === 'cleaner' && p.deactivated_at) ?? [];
  const others = profiles?.filter((p) => p.role === 'owner' || p.role === 'client') ?? [];

  const editable = (p: Profile) => (
    <Card key={p.id}>
      <ThemedText>{displayName(p)}</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {p.email}
        {p.phone ? ` · ${p.phone}` : ''}
      </ThemedText>
      <Chips options={ASSIGNABLE} value={p.role === 'cleaner' || p.role === 'pending' ? p.role : null} onChange={(r) => setRole(p, r)} />
      {p.role === 'cleaner' && (
        <>
          <RateEditor profile={p} onSaved={reload} onError={setActionError} />
          <ThemedText type="small" themeColor="textSecondary">
            Comfortable with pets
          </ThemedText>
          <Chips
            options={[
              { value: 'dogs', label: `${p.ok_with_dogs ? '✓ ' : ''}Dogs` },
              { value: 'cats', label: `${p.ok_with_cats ? '✓ ' : ''}Cats` },
            ]}
            value={null}
            onChange={(which) => setPetComfort(p, which)}
          />
          {data?.signedIds ? (
            <ThemedText type="small" themeColor={data.signedIds.has(p.id) ? 'success' : 'warning'}>
              {data.signedIds.has(p.id) ? 'Signed the current contractor agreement' : 'Has not signed the current agreement yet'}
            </ThemedText>
          ) : null}
        </>
      )}
    </Card>
  );

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <ErrorText>{error ?? actionError}</ErrorText>
      {!profiles && loading ? <Loading /> : null}

      <InviteCleaners />

      <Heading>Waiting for access</Heading>
      {pending.length === 0 ? (
        <Empty>Nobody waiting. New cleaners appear here after they create an account.</Empty>
      ) : (
        pending.map(editable)
      )}

      <Heading>Cleaners</Heading>
      {cleaners.length === 0 ? <Empty>No cleaners yet.</Empty> : cleaners.map(editable)}

      {former.length > 0 ? (
        <>
          <Heading>Former cleaners</Heading>
          {former.map((p) => (
            <Card key={p.id}>
              <ThemedText>{displayName(p)}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Deleted their account {formatDay(p.deactivated_at!)}. Their hours and pay records are kept; you can
                still pay outstanding hours.
              </ThemedText>
            </Card>
          ))}
        </>
      ) : null}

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

function RateEditor({
  profile,
  onSaved,
  onError,
}: {
  profile: Profile;
  onSaved: () => Promise<void>;
  onError: (message: string | null) => void;
}) {
  const [value, setValue] = useState(centsToInput(profile.hourly_rate_cents));
  const [busy, setBusy] = useState(false);
  const cents = value.trim() === '' ? null : parseMoney(value);
  const changed = cents !== profile.hourly_rate_cents;
  const invalid = value.trim() !== '' && cents === null;

  async function save() {
    setBusy(true);
    onError(null);
    const { error } = await supabase.from('profiles').update({ hourly_rate_cents: cents }).eq('id', profile.id);
    setBusy(false);
    if (error) {
      console.error('[team] rate change failed', error);
      onError(error.message);
      return;
    }
    await onSaved();
  }

  return (
    <View style={styles.rateRow}>
      <View style={styles.flex}>
        <Field
          label="Hourly rate ($)"
          value={value}
          onChangeText={setValue}
          keyboardType="decimal-pad"
          placeholder="e.g. 25.50"
          hint={
            invalid
              ? 'Enter an amount like 25 or 25.50.'
              : profile.hourly_rate_cents == null
                ? 'Needed for pay statements.'
                : `Current: ${formatMoney(profile.hourly_rate_cents)}/h. Changes apply to new statements only.`
          }
        />
      </View>
      <Button title="Save" variant="secondary" disabled={!changed || invalid} busy={busy} onPress={save} />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  rateRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginTop: 8 },
});

/**
 * Invite by email (create_invite). The person sees it in the app once they sign up or sign in with that email;
 * nothing is emailed yet, so tell them yourself.
 */
function InviteCleaners() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const { data, error, reload } = useLoad(
    async () =>
      must(
        await supabase
          .from('org_invites')
          .select('*')
          .is('accepted_at', null)
          .gt('expires_at', new Date().toISOString())
          .order('created_at'),
      ) as OrgInvite[],
    [],
  );
  const valid = /^[^@\s]+@[^@\s]+$/.test(email.trim());

  async function run(key: string, call: PromiseLike<{ error: { message: string } | null }>) {
    setBusy(key);
    setActionError(null);
    const { error } = await call;
    if (error) {
      console.error(`[team] ${key} failed`, error);
      setActionError(error.message);
    } else if (key === 'invite') {
      setEmail('');
    }
    setBusy(null);
    await reload();
  }

  return (
    <>
      <Heading>Invite a cleaner</Heading>
      <Card>
        <Field
          label="Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          placeholder="cleaner@example.com"
          hint="They sign up (or sign in) with this email and accept the invite in the app. Nothing is emailed: send them the app link yourself."
        />
        <Button
          title="Invite"
          icon="user-plus"
          disabled={!valid || busy !== null}
          busy={busy === 'invite'}
          onPress={() => run('invite', supabase.rpc('create_invite', { p_email: email.trim(), p_role: 'cleaner' }))}
        />
      </Card>
      <ErrorText>{error ?? actionError}</ErrorText>
      {data?.map((i) => (
        <Card key={i.id}>
          <ThemedText>{i.email}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Invited as {i.role === 'client' ? 'client' : 'cleaner'} · expires {formatDay(i.expires_at)}
          </ThemedText>
          <Button
            title="Cancel invite"
            variant="secondary"
            busy={busy === i.id}
            disabled={busy !== null}
            onPress={() => run(i.id, supabase.rpc('revoke_invite', { p_invite: i.id }))}
          />
        </Card>
      ))}
    </>
  );
}
