import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Badge, Button, Card, Chips, Empty, ErrorText, Heading, Loading, Notice, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { addDays, formatDay, formatTime, localDateKey, startOfToday } from '@/lib/format';
import { formatDate } from '@/lib/documents';
import { formatMoney } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import { entryFlags, formatHours, payPeriodRange, startOfWeek } from '@/lib/timesheet';
import type { BusinessSettings, MyHours, MyHoursEntry } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Choice = 'this-week' | 'last-week' | 'this-pay' | 'last-pay' | 'month';

const CHOICES = [
  { value: 'this-week', label: 'This week' },
  { value: 'last-week', label: 'Last week' },
  { value: 'this-pay', label: 'This pay period' },
  { value: 'last-pay', label: 'Last pay period' },
  { value: 'month', label: 'Month' },
] as const;

const monthFmt = new Intl.DateTimeFormat('en-CA', { month: 'long', year: 'numeric' });

type PaySetting = Pick<BusinessSettings, 'pay_period' | 'pay_period_anchor'>;

function rangeFor(choice: Choice, monthOffset: number, pay: PaySetting) {
  const today = startOfToday();
  if (choice === 'this-week') return { from: startOfWeek(today), to: addDays(startOfWeek(today), 6) };
  if (choice === 'last-week') return { from: addDays(startOfWeek(today), -7), to: addDays(startOfWeek(today), -1) };
  if (choice === 'this-pay') return payPeriodRange(pay.pay_period, pay.pay_period_anchor, 0);
  if (choice === 'last-pay') return payPeriodRange(pay.pay_period, pay.pay_period_anchor, -1);
  const from = new Date(today.getFullYear(), today.getMonth() + monthOffset, 1);
  return { from, to: new Date(from.getFullYear(), from.getMonth() + 1, 0) };
}

/** The cleaner's own records: hours, jobs and an estimate of pay (`my_hours`, scoped to the caller). */
export function MyHoursView() {
  const [choice, setChoice] = useState<Choice>('this-week');
  const [monthOffset, setMonthOffset] = useState(0);

  const pay = useLoad(
    async () =>
      must(await supabase.from('business_settings').select('pay_period, pay_period_anchor').single()) as PaySetting,
    [],
  );

  const range = pay.data ? rangeFor(choice, monthOffset, pay.data) : null;
  const fromKey = range ? localDateKey(range.from) : null;
  const toKey = range ? localDateKey(range.to) : null;

  const { data, error, loading, reload } = useLoad(async () => {
    if (!fromKey || !toKey) return null;
    const { data, error } = await supabase.rpc('my_hours', { p_from: fromKey, p_to: toKey });
    if (error) {
      console.error('[my-hours] my_hours failed', error);
      throw new Error(error.message);
    }
    return data as MyHours;
  }, [fromKey, toKey]);

  const days = new Map<string, MyHoursEntry[]>();
  for (const e of data?.entries ?? []) {
    const key = localDateKey(new Date(e.check_in_at));
    days.set(key, [...(days.get(key) ?? []), e]);
  }
  const paidMinutes = (data?.minutes ?? 0) - (data?.unpaid_minutes ?? 0);

  return (
    <Screen
      refreshing={loading || pay.loading}
      onRefresh={() => {
        pay.reload();
        reload();
      }}>
      <Chips options={CHOICES} value={choice} onChange={setChoice} />
      {choice === 'month' && range ? (
        <View style={styles.between}>
          <Button title="Previous" variant="secondary" icon="chevron-left" onPress={() => setMonthOffset((m) => m - 1)} />
          <ThemedText type="smallBold">{monthFmt.format(range.from)}</ThemedText>
          <Button
            title="Next"
            variant="secondary"
            icon="chevron-right"
            disabled={monthOffset >= 0}
            onPress={() => setMonthOffset((m) => m + 1)}
          />
        </View>
      ) : null}
      <ErrorText>{pay.error ?? error}</ErrorText>
      {!data && (loading || pay.loading) ? <Loading /> : null}

      {data && range ? (
        <>
          <Card>
            <ThemedText type="small" themeColor="textSecondary">
              {formatDate(data.from)} – {formatDate(data.to)}
            </ThemedText>
            <ThemedText type="subtitle">{formatHours(data.minutes)}</ThemedText>
            <ThemedText type="small">
              {data.jobs} {data.jobs === 1 ? 'job' : 'jobs'} done
              {data.open_entries ? ` · ${data.open_entries} still on the clock (not counted)` : ''}
            </ThemedText>
            <View style={styles.between}>
              <ThemedText type="smallBold">Estimated pay</ThemedText>
              <ThemedText type="smallBold">{formatMoney(data.estimate_cents)}</ThemedText>
            </View>
            <ThemedText type="small" themeColor="textSecondary">
              {data.hourly_rate_cents == null
                ? 'Your hourly rate isn’t set yet; ask the office.'
                : `Estimate: ${formatHours(data.minutes)} at ${formatMoney(data.hourly_rate_cents)}/h, rounded once for the period. Your pay statement is what counts.`}
            </ThemedText>
          </Card>

          {data.minutes > 0 || data.statements.length > 0 ? (
            <Card>
              <View style={styles.between}>
                <ThemedText type="small">Not yet paid: {formatHours(data.unpaid_minutes)}</ThemedText>
                <ThemedText type="small">≈ {formatMoney(data.unpaid_estimate_cents)}</ThemedText>
              </View>
              {paidMinutes > 0 ? (
                <ThemedText type="small" themeColor="textSecondary">
                  {formatHours(paidMinutes)} already on pay statements
                </ThemedText>
              ) : null}
              {data.statements.map((s) => (
                <View key={s.id} style={styles.between}>
                  <ThemedText type="small" onPress={() => router.push(`/pay/${s.id}`)}>
                    {s.number} · {formatDate(s.period_start)} – {formatDate(s.period_end)}
                  </ThemedText>
                  <View style={styles.row}>
                    <ThemedText type="small">{formatMoney(s.total_cents)}</ThemedText>
                    <Badge label={s.status === 'paid' ? 'Paid' : 'Coming'} tone={s.status === 'paid' ? 'success' : 'info'} />
                  </View>
                </View>
              ))}
            </Card>
          ) : null}

          {data.entries.length === 0 ? <Empty icon="clock">No time recorded in this period.</Empty> : null}
          {[...days.entries()].map(([key, entries]) => (
            <View key={key} style={styles.group}>
              <Heading
                right={
                  <ThemedText type="smallBold">
                    {formatHours(entries.reduce((sum, e) => sum + (e.minutes ?? 0), 0))}
                  </ThemedText>
                }>
                {formatDay(entries[0].check_in_at)}
              </Heading>
              {entries.map((e) => (
                <EntryCard key={e.id} entry={e} />
              ))}
            </View>
          ))}
          {data.entries.some((e) => entryFlags(e).length > 0) ? (
            <Notice tone="warning">Flagged entries may be checked by the office before you’re paid.</Notice>
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}

function EntryCard({ entry: e }: { entry: MyHoursEntry }) {
  const flags = entryFlags(e);
  const status = !e.check_out_at
    ? null
    : e.statement_status === 'paid'
      ? { label: 'Paid', tone: 'success' as const }
      : e.statement_status === 'issued'
        ? { label: 'On statement', tone: 'info' as const }
        : { label: 'Not yet paid', tone: 'neutral' as const };
  return (
    <Card onPress={() => router.push(`/job/${e.job_id}`)}>
      <View style={styles.between}>
        <ThemedText type="smallBold">
          {formatTime(e.check_in_at)} – {e.check_out_at ? formatTime(e.check_out_at) : 'now'}
        </ThemedText>
        <ThemedText type="smallBold">{e.minutes == null ? 'On the clock' : `${e.minutes} min`}</ThemedText>
      </View>
      <ThemedText type="small">{e.job_title}</ThemedText>
      {e.address ? (
        <ThemedText type="small" themeColor="textSecondary">
          {e.address}
        </ThemedText>
      ) : null}
      {status ? <Badge label={e.statement_number ? `${status.label} · ${e.statement_number}` : status.label} tone={status.tone} /> : null}
      {flags.map((f) => (
        <ThemedText key={f} type="small" themeColor="warning">
          {f}
        </ThemedText>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.two },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  group: { gap: 10 },
});
