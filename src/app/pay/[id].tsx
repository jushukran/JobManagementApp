import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Badge, Button, Card, Chips, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { formatDate, MANUAL_METHODS, METHOD_LABEL } from '@/lib/documents';
import { formatDay, formatTime } from '@/lib/format';
import { displayName } from '@/lib/jobs';
import { formatMoney } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import { entryMinutes, formatHours } from '@/lib/timesheet';
import type { PaymentMethod, PayStatement, Profile, TimeEntry } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Detail = {
  statement: PayStatement & { cleaner: Pick<Profile, 'full_name' | 'email'> | null };
  entries: (TimeEntry & { job: { title: string; property: { address: string } | null } | null })[];
};

/** Owner and the statement's own cleaner (RLS) see this. */
export default function PayStatementScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { profile } = useAuth();
  const isOwner = profile?.role === 'owner';
  const [method, setMethod] = useState<PaymentMethod>('etransfer');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const { data, error, loading, reload } = useLoad<Detail>(async () => {
    const [s, entries] = await Promise.all([
      supabase.from('pay_statements').select('*, cleaner:profiles(full_name, email)').eq('id', id).single(),
      supabase
        .from('time_entries')
        .select('*, job:jobs(title, property:properties(address))')
        .eq('pay_statement_id', id)
        .order('check_in_at'),
    ]);
    return {
      statement: must(s) as Detail['statement'],
      entries: must(entries) as unknown as Detail['entries'],
    };
  }, [id]);

  async function run(label: string, fn: () => PromiseLike<{ error: { message: string } | null }>) {
    setBusy(label);
    setActionError(null);
    const { error } = await fn();
    setBusy(null);
    if (error) {
      console.error(`[pay] ${label} failed`, error);
      setActionError(error.message);
      return false;
    }
    return true;
  }

  if (!data) {
    return <Screen>{loading ? <Loading /> : <ErrorText>{error ?? 'Statement not found.'}</ErrorText>}</Screen>;
  }
  const { statement: s, entries } = data;

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Stack.Screen options={{ title: s.number }} />
      <Card>
        <View style={styles.between}>
          <ThemedText type="smallBold">{s.number}</ThemedText>
          <Badge label={s.status === 'paid' ? 'Paid' : 'To pay'} tone={s.status === 'paid' ? 'success' : 'warning'} />
        </View>
        <ThemedText>{displayName(s.cleaner)}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {formatDate(s.period_start)} – {formatDate(s.period_end)}
        </ThemedText>
        <ThemedText type="subtitle">{formatMoney(s.total_cents)}</ThemedText>
        <ThemedText type="small">
          {formatHours(s.total_minutes)} × {formatMoney(s.hourly_rate_cents)}/h
        </ThemedText>
        {s.notes ? <ThemedText type="small">{s.notes}</ThemedText> : null}
        {s.status === 'paid' ? (
          <ThemedText type="small" themeColor="success">
            Paid {s.paid_at ? formatDay(s.paid_at) : ''} by {s.paid_method ? METHOD_LABEL[s.paid_method] : '—'}
            {s.paid_reference ? ` · ${s.paid_reference}` : ''}
          </ThemedText>
        ) : null}
      </Card>
      <ErrorText>{error ?? actionError}</ErrorText>

      {isOwner && s.status === 'issued' && (
        <Card>
          <ThemedText type="smallBold">Mark as paid</ThemedText>
          <Chips options={MANUAL_METHODS} value={method} onChange={setMethod} />
          <Field label="Reference" value={reference} onChangeText={setReference} placeholder="e.g. e-Transfer confirmation" />
          <Button
            title={`Paid ${formatMoney(s.total_cents)}`}
            busy={busy === 'paid'}
            onPress={async () => {
              if (await run('paid', () => supabase.rpc('mark_pay_statement_paid', { p_id: s.id, p_method: method, p_reference: reference })))
                await reload();
            }}
          />
          <Button
            title="Withdraw statement"
            variant="danger"
            busy={busy === 'withdraw'}
            onPress={async () => {
              if (await run('withdraw', () => supabase.rpc('delete_pay_statement', { p_id: s.id }))) router.back();
            }}
          />
          <ThemedText type="small" themeColor="textSecondary">
            Withdrawing unlocks these hours so you can correct them and issue a new statement.
          </ThemedText>
        </Card>
      )}

      <Heading>Visits ({entries.length})</Heading>
      {entries.map((e) => (
        <Card key={e.id}>
          <View style={styles.between}>
            <ThemedText type="smallBold">{formatDay(e.check_in_at)}</ThemedText>
            <ThemedText type="small">{formatHours(entryMinutes(e))}</ThemedText>
          </View>
          <ThemedText type="small">
            {formatTime(e.check_in_at)} – {e.check_out_at ? formatTime(e.check_out_at) : '—'} · {e.job?.title}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {e.job?.property?.address}
          </ThemedText>
        </Card>
      ))}
      <ThemedText type="small" themeColor="textSecondary">
        Per-visit hours are rounded for display; the total is calculated once from the exact minutes.
      </ThemedText>
    </Screen>
  );
}

const styles = StyleSheet.create({
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
});
