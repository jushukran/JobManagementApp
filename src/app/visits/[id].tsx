import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Badge, Button, Card, Empty, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useAuth } from '@/lib/auth';
import { formatDay } from '@/lib/format';
import { ISSUE_LABEL } from '@/lib/property-info';
import { supabase } from '@/lib/supabase';
import type { PropertyHistory } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

function duration(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
}

/** Owner, or a cleaner with any job at this property (property_history refuses everyone else). */
export default function PreviousVisits() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { profile } = useAuth();
  const [supplies, setSupplies] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const { data, error, loading, reload } = useLoad<PropertyHistory>(
    async () => must(await supabase.rpc('property_history', { p_property_id: id, p_limit: 10 })) as PropertyHistory,
    [id],
  );

  async function save() {
    setBusy(true);
    setSaveError(null);
    const { error } = await supabase.rpc('set_property_supplies', { p_property_id: id, p_text: supplies ?? '' });
    if (error) {
      console.error('[visits] set_property_supplies failed', error);
      setSaveError(error.message);
    } else {
      setSupplies(null);
      await reload();
    }
    setBusy(false);
  }

  if (!data) {
    return <Screen>{loading ? <Loading /> : <ErrorText>{error ?? 'Not found.'}</ErrorText>}</Screen>;
  }

  const p = data.property;
  const editing = supplies !== null;

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Stack.Screen options={{ title: `Previous visits · ${p.label}` }} />
      <ThemedText type="small" themeColor="textSecondary">
        {p.address}
      </ThemedText>

      <Card>
        <ThemedText type="smallBold">Already on site</ThemedText>
        {editing ? (
          <>
            <Field
              label="Supplies and equipment here"
              hint="e.g. vacuum in hall closet, mop and bucket under sink"
              value={supplies}
              onChangeText={setSupplies}
              multiline
              maxLength={500}
            />
            <View style={styles.row}>
              <View style={styles.flex}>
                <Button title="Save" busy={busy} onPress={save} />
              </View>
              <View style={styles.flex}>
                <Button title="Cancel" variant="secondary" onPress={() => setSupplies(null)} />
              </View>
            </View>
            <ErrorText>{saveError}</ErrorText>
          </>
        ) : (
          <>
            <ThemedText type="small">{p.onsite_supplies ?? 'Nothing listed yet.'}</ThemedText>
            {p.client_vacuum === true ? <ThemedText type="small">Client has a vacuum.</ThemedText> : null}
            {p.client_mop === true ? <ThemedText type="small">Client has a mop and bucket.</ThemedText> : null}
            {p.onsite_supplies_updated_at ? (
              <ThemedText type="small" themeColor="textSecondary">
                Updated {formatDay(p.onsite_supplies_updated_at)}
              </ThemedText>
            ) : null}
            <Button title="Edit list" icon="pencil" variant="secondary" onPress={() => setSupplies(p.onsite_supplies ?? '')} />
          </>
        )}
      </Card>

      <Card>
        <ThemedText type="smallBold">Time per visit</ThemedText>
        <ThemedText type="subtitle">{data.avg_minutes != null ? duration(data.avg_minutes) : '—'}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Average labour time over {data.timed_visits} visit{data.timed_visits === 1 ? '' : 's'} (all cleaners added up)
          {data.estimated_visits ? `; ${data.estimated_visits} auto-checked-out visit${data.estimated_visits === 1 ? '' : 's'} left out` : ''}.
        </ThemedText>
      </Card>

      <Heading>Last {data.visits.length} visits</Heading>
      {data.visits.length === 0 ? <Empty icon="history">No completed visits yet.</Empty> : null}
      {data.visits.map((v) => (
        <Card
          key={v.job_id}
          onPress={profile?.role === 'owner' ? () => router.push(`/job/${v.job_id}`) : undefined}>
          <View style={styles.between}>
            <ThemedText type="smallBold">{formatDay(v.completed_at ?? v.scheduled_start)}</ThemedText>
            {v.minutes != null ? (
              <Badge label={v.estimated ? `${duration(v.minutes)} (estimated)` : duration(v.minutes)} tone={v.estimated ? 'warning' : 'neutral'} />
            ) : null}
          </View>
          <ThemedText type="small" themeColor="textSecondary">
            {v.cleaners.join(', ') || 'No cleaner recorded'} · {v.title}
          </ThemedText>
          {v.job_notes ? <ThemedText type="small">Office: {v.job_notes}</ThemedText> : null}
          {v.client_note ? <ThemedText type="small">Client: {v.client_note}</ThemedText> : null}
          {v.notes.map((n, i) => (
            <ThemedText key={i} type="small">
              {n.by} ({n.kind === 'check_in' ? 'arrival' : 'leaving'}): {n.text}
            </ThemedText>
          ))}
          {v.issues.map((i, k) => (
            <ThemedText key={k} type="small" themeColor="warning">
              Problem · {ISSUE_LABEL[i.kind]}{i.note ? `: ${i.note}` : ''}{i.resolved ? ' (resolved)' : ''}
            </ThemedText>
          ))}
          {v.checklist_skipped.length ? (
            <ThemedText type="small" themeColor="textSecondary">
              Not ticked: {v.checklist_skipped.join(', ')}
            </ThemedText>
          ) : null}
          {v.photo_count ? (
            <ThemedText type="small" themeColor="textSecondary">
              {v.photo_count} photo{v.photo_count === 1 ? '' : 's'}
            </ThemedText>
          ) : null}
        </Card>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: Spacing.two },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.two },
  flex: { flex: 1 },
});
