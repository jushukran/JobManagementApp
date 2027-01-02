import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chips, Empty, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { useUnsavedGuard } from '@/components/unsaved-guard';
import { Spacing } from '@/constants/theme';
import { addDays, isValidDate, localDateKey } from '@/lib/format';
import { displayName } from '@/lib/jobs';
import { formatMoney } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import { formatHours, startOfWeek } from '@/lib/timesheet';
import type { PayPreview, Profile } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Cleaner = Pick<Profile, 'id' | 'full_name' | 'email' | 'hourly_rate_cents' | 'deactivated_at'>;

const PRESETS = [
  { value: 'last-week', label: 'Last week' },
  { value: 'last-2-weeks', label: 'Last 2 weeks' },
  { value: 'this-week', label: 'This week' },
] as const;

function presetRange(p: (typeof PRESETS)[number]['value']) {
  const thisMonday = startOfWeek(new Date());
  if (p === 'this-week') return { from: localDateKey(thisMonday), to: localDateKey(addDays(thisMonday, 6)) };
  if (p === 'last-week') return { from: localDateKey(addDays(thisMonday, -7)), to: localDateKey(addDays(thisMonday, -1)) };
  return { from: localDateKey(addDays(thisMonday, -14)), to: localDateKey(addDays(thisMonday, -1)) };
}

export default function NewPayStatement() {
  const [cleanerId, setCleanerId] = useState<string | null>(null);
  const initial = presetRange('last-week');
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [notes, setNotes] = useState('');
  const [preview, setPreview] = useState<PayPreview | null>(null);
  const [busy, setBusy] = useState<'preview' | 'create' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const guard = useUnsavedGuard([cleanerId, from, to, notes]);

  const cleaners = useLoad(
    async () =>
      must(
        await supabase.from('org_people').select('id, full_name, email, hourly_rate_cents, deactivated_at').eq('role', 'cleaner').order('full_name'),
      ) as Cleaner[],
    [],
  );

  const rangeValid = isValidDate(from) && isValidDate(to) && from <= to;

  async function runPreview(cid = cleanerId, f = from, t = to) {
    setPreview(null);
    setError(null);
    if (!cid || !(isValidDate(f) && isValidDate(t) && f <= t)) return;
    setBusy('preview');
    const { data, error } = await supabase.rpc('preview_pay', { p_cleaner_id: cid, p_from: f, p_to: t });
    setBusy(null);
    if (error) {
      console.error('[pay] preview failed', error);
      setError(error.message);
      return;
    }
    setPreview(data as PayPreview);
  }

  async function create() {
    if (!cleanerId) return;
    setBusy('create');
    setError(null);
    const { data, error } = await supabase.rpc('create_pay_statement', {
      p_cleaner_id: cleanerId,
      p_from: from,
      p_to: to,
      p_notes: notes,
    });
    setBusy(null);
    if (error) {
      console.error('[pay] create failed', error);
      setError(error.message);
      return;
    }
    guard.leave(() => router.replace(`/pay/${data as string}`));
  }

  if (!cleaners.data) {
    return <Screen>{cleaners.loading ? <Loading /> : <ErrorText>{cleaners.error}</ErrorText>}</Screen>;
  }

  return (
    <Screen>
      <Heading>Cleaner</Heading>
      {cleaners.data.length === 0 ? <Empty>No cleaners yet.</Empty> : null}
      <Chips
        options={cleaners.data.map((c) => ({
          value: c.id,
          label: `${displayName(c)}${c.hourly_rate_cents == null ? ' · no rate' : ` · ${formatMoney(c.hourly_rate_cents)}/h`}${c.deactivated_at ? ' · account deleted' : ''}`,
        }))}
        value={cleanerId}
        onChange={(v) => {
          setCleanerId(v);
          runPreview(v);
        }}
      />

      <Heading>Period</Heading>
      <Chips
        options={PRESETS}
        value={null}
        onChange={(p) => {
          const r = presetRange(p);
          setFrom(r.from);
          setTo(r.to);
          runPreview(cleanerId, r.from, r.to);
        }}
      />
      <View style={styles.row}>
        <View style={styles.flex}>
          <Field label="From" value={from} onChangeText={setFrom} onBlur={() => runPreview()} autoCapitalize="none" />
        </View>
        <View style={styles.flex}>
          <Field label="To (inclusive)" value={to} onChangeText={setTo} onBlur={() => runPreview()} autoCapitalize="none" />
        </View>
      </View>
      {!rangeValid ? <ErrorText>Dates as YYYY-MM-DD, with From on or before To.</ErrorText> : null}

      {busy === 'preview' ? <Loading /> : null}
      {preview && (
        <Card>
          <ThemedText type="smallBold">
            {preview.entries} visit{preview.entries === 1 ? '' : 's'} · {formatHours(preview.minutes)}
          </ThemedText>
          {preview.hourly_rate_cents == null ? (
            <ThemedText type="small" themeColor="warning">
              This cleaner has no hourly rate. Set it on the Team tab first.
            </ThemedText>
          ) : (
            <ThemedText type="subtitle">{formatMoney(preview.total_cents)}</ThemedText>
          )}
          {preview.open_entries > 0 ? (
            <ThemedText type="small" themeColor="warning">
              {preview.open_entries} check-in{preview.open_entries === 1 ? ' is' : 's are'} still open in this period and
              won&apos;t be included. Close {preview.open_entries === 1 ? 'it' : 'them'} on the Hours tab first if
              needed.
            </ThemedText>
          ) : null}
          <ThemedText type="small" themeColor="textSecondary">
            Only checked-out time not already on a statement is counted. Review flagged entries on the Hours tab before
            issuing.
          </ThemedText>
        </Card>
      )}

      <Field label="Notes (optional)" value={notes} onChangeText={setNotes} placeholder="e.g. Week 49" />
      <ErrorText>{error}</ErrorText>
      <Button
        title={preview?.total_cents != null ? `Issue statement for ${formatMoney(preview.total_cents)}` : 'Issue statement'}
        disabled={!cleanerId || !rangeValid || !preview || preview.entries === 0 || preview.hourly_rate_cents == null}
        busy={busy === 'create'}
        onPress={create}
      />
      {guard.prompt}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: Spacing.two },
});
