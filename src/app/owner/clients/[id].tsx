import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chips, Empty, ErrorText, Heading, Loading, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { WEEKDAYS } from '@/lib/format';
import { supabase } from '@/lib/supabase';
import type { Client, Property, Recurrence } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Detail = Client & { properties: (Property & { recurrences: Recurrence[] })[] };

function describe(r: Recurrence) {
  const time = r.start_time.slice(0, 5);
  if (r.freq === 'monthly') return `Monthly on day ${r.day_of_month} at ${time}`;
  const day = WEEKDAYS[r.weekday ?? 0];
  return `${r.freq === 'weekly' ? 'Every' : 'Every other'} ${day} at ${time}`;
}

export default function ClientDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [actionError, setActionError] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [invited, setInvited] = useState(false);
  const { data, error, loading, reload } = useLoad(
    async () =>
      must(
        await supabase
          .from('clients')
          .select('*, properties(*, recurrences(*))')
          .eq('id', id)
          .order('created_at', { referencedTable: 'properties' })
          .single(),
      ) as Detail,
    [id],
  );

  async function setSharePhone(share: boolean) {
    setActionError(null);
    const { error } = await supabase.from('clients').update({ share_phone: share }).eq('id', id);
    if (error) {
      console.error('[client] share_phone update failed', error);
      setActionError(error.message);
    }
    await reload();
  }

  /** For a client who already uses the app with another business: plain sign-up would not link them. */
  async function inviteToApp() {
    if (!data?.email) return;
    setActionError(null);
    setInviting(true);
    const { error } = await supabase.rpc('create_invite', { p_email: data.email, p_role: 'client', p_client_id: data.id });
    setInviting(false);
    if (error) {
      console.error('[client] create_invite failed', error);
      setActionError(error.message);
      return;
    }
    setInvited(true);
  }

  async function toggleRecurrence(r: Recurrence) {
    setActionError(null);
    const { error } = await supabase.from('recurrences').update({ active: !r.active }).eq('id', r.id);
    if (error) {
      console.error('[client] toggle recurrence failed', error);
      setActionError(error.message);
    }
    await reload();
  }

  if (!data) {
    return <Screen>{loading ? <Loading /> : <ErrorText>{error ?? 'Client not found.'}</ErrorText>}</Screen>;
  }

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Stack.Screen options={{ title: data.name }} />
      <Card>
        <ThemedText>{data.name}</ThemedText>
        {data.email ? <ThemedText type="small">{data.email}</ThemedText> : null}
        {data.phone ? <ThemedText type="small">{data.phone}</ThemedText> : null}
        {data.notes ? (
          <ThemedText type="small" themeColor="textSecondary">
            {data.notes}
          </ThemedText>
        ) : null}
        <ThemedText type="small" themeColor={data.profile_id ? 'success' : 'textSecondary'}>
          {data.profile_id
            ? 'Has portal login'
            : data.email
              ? 'No portal login yet. They can sign up with the email above.'
              : 'Add an email to give them portal access.'}
        </ThemedText>
        {!data.profile_id && data.email ? (
          invited ? (
            <ThemedText type="small" themeColor="success">
              Invited. They accept it in the app after signing in with {data.email}.
            </ThemedText>
          ) : (
            <Button title="Invite to the app" icon="user-plus" variant="secondary" busy={inviting} onPress={inviteToApp} />
          )
        ) : null}
      </Card>
      {data.phone ? (
        <Card>
          <ThemedText type="smallBold">Cleaners can call this client</ThemedText>
          <Chips
            options={[
              { value: 'no', label: 'No, they call the office' },
              { value: 'yes', label: 'Yes, client agreed' },
            ]}
            value={data.share_phone ? 'yes' : 'no'}
            onChange={(v) => setSharePhone(v === 'yes')}
          />
          <ThemedText type="small" themeColor="textSecondary">
            Only turn this on if the client agreed. Cleaners can always call the office.
          </ThemedText>
        </Card>
      ) : null}
      <View style={styles.actions}>
        <View style={styles.flex}>
          <Button
            title="Quote" icon="plus"
            variant="secondary"
            onPress={() => router.push(`/owner/new-document?kind=quote&clientId=${data.id}`)}
          />
        </View>
        <View style={styles.flex}>
          <Button
            title="Invoice" icon="plus"
            variant="secondary"
            onPress={() => router.push(`/owner/new-document?kind=invoice&clientId=${data.id}`)}
          />
        </View>
      </View>
      <ErrorText>{error ?? actionError}</ErrorText>

      <Heading
        right={
          <Button title="Property" icon="plus" variant="secondary" onPress={() => router.push(`/owner/properties/new?clientId=${data.id}`)} />
        }>
        Properties
      </Heading>
      {data.properties.length === 0 ? <Empty>No properties yet.</Empty> : null}
      {data.properties.map((p) => (
        <Card key={p.id}>
          <View style={styles.recurrence}>
            <ThemedText type="smallBold" style={styles.flex}>
              {p.label}
            </ThemedText>
            <Button title="Edit" variant="secondary" onPress={() => router.push(`/owner/properties/${p.id}`)} />
          </View>
          <ThemedText>{p.address}</ThemedText>
          <ThemedText type="small" themeColor={p.latitude == null ? 'warning' : 'textSecondary'}>
            {p.latitude == null
              ? 'No check-in location set; check-ins can’t be verified.'
              : `Check-in radius ${p.geofence_m} m`}
          </ThemedText>
          {p.access_notes ? (
            <ThemedText type="small" themeColor="textSecondary">
              Access: {p.access_notes}
            </ThemedText>
          ) : null}

          {p.recurrences.map((r) => (
            <View key={r.id} style={styles.recurrence}>
              <View style={styles.flex}>
                <ThemedText type="small" themeColor={r.active ? 'text' : 'textSecondary'}>
                  {r.title}: {describe(r)}
                </ThemedText>
                {!r.active ? (
                  <ThemedText type="small" themeColor="textSecondary">
                    Paused
                  </ThemedText>
                ) : null}
              </View>
              <Button title={r.active ? 'Pause' : 'Resume'} variant="secondary" onPress={() => toggleRecurrence(r)} />
            </View>
          ))}

          <View style={styles.actions}>
            <View style={styles.flex}>
              <Button title="One-off job" icon="plus" onPress={() => router.push(`/owner/jobs/new?propertyId=${p.id}`)} />
            </View>
            <View style={styles.flex}>
              <Button
                title="Recurring" icon="plus"
                variant="secondary"
                onPress={() => router.push(`/owner/recurrences/new?propertyId=${p.id}`)}
              />
            </View>
          </View>
        </Card>
      ))}
      <ThemedText type="small" themeColor="textSecondary">
        Pausing a schedule stops new jobs being generated; jobs already on the calendar stay until you cancel them.
      </ThemedText>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  recurrence: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, marginTop: Spacing.two },
  actions: { flexDirection: 'row', gap: Spacing.two, marginTop: Spacing.two },
});
