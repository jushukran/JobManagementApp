import { router, Stack } from 'expo-router';
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { AgreementGate } from '@/components/agreement-gate';
import { MyHoursView } from '@/components/cleaner/my-hours';
import { DayStrip } from '@/components/day-strip';
import { Handbook } from '@/components/handbook';
import { JobList } from '@/components/job-list';
import { ThemedText } from '@/components/themed-text';
import { Badge, Button, Card, Empty, ErrorText, Loading, Screen, TabBar, type TabItem } from '@/components/ui';
import { SubscriptionBanner } from '@/components/subscription';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import { addDays, localDateKey, startOfToday } from '@/lib/format';
import { fetchJobsBetween } from '@/lib/jobs';
import { formatDate } from '@/lib/documents';
import { formatMoney } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import { formatHours } from '@/lib/timesheet';
import type { ContractorAgreement, PayStatement } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

const TABS = [
  { value: 'jobs', label: 'Jobs', icon: 'calendar-check' },
  { value: 'hours', label: 'My hours', icon: 'clock' },
  { value: 'pay', label: 'Pay', icon: 'wallet' },
  { value: 'guide', label: 'Guide', icon: 'book-open' },
] as const satisfies readonly TabItem<string>[];

export default function CleanerHome() {
  const { profile } = useAuth();
  const theme = useTheme();
  const [tab, setTab] = useState<'jobs' | 'hours' | 'pay' | 'guide'>('jobs');

  const gate = useLoad(async () => {
    const { data: needs, error } = await supabase.rpc('needs_agreement', { p_cleaner_id: profile!.id });
    if (error) throw new Error(error.message);
    if (!needs) return null;
    return must(
      await supabase.from('contractor_agreements').select('*').order('version', { ascending: false }).limit(1).single(),
    ) as ContractorAgreement;
  }, [profile?.id]);

  if (gate.loading && gate.data === null && !gate.error) return <Loading />;
  if (gate.data) return <AgreementGate agreement={gate.data} onSigned={gate.reload} />;

  return (
    <View style={[styles.flex, { backgroundColor: theme.background }]}>
      <Stack.Screen options={{ title: profile?.full_name ? `Hi, ${profile.full_name.split(' ')[0]}` : 'My jobs' }} />
      {gate.error ? (
        <View style={styles.gateError}>
          <ErrorText>{gate.error}</ErrorText>
        </View>
      ) : null}
      <SubscriptionBanner />
      <View style={styles.flex}>
        {tab === 'jobs' && <MyJobs />}
        {tab === 'hours' && <MyHoursView />}
        {tab === 'pay' && <MyPay />}
        {tab === 'guide' && <Handbook />}
      </View>
      <TabBar items={TABS} value={tab} onChange={setTab} />
    </View>
  );
}

/** The calendar covers two weeks back (records) to four weeks ahead (planning). */
const DAYS_BACK = 14;
const DAYS_AHEAD = 28;

function MyJobs() {
  const { signOut } = useAuth();
  const [selected, setSelected] = useState(() => localDateKey(new Date()));
  const stripDays = useMemo(
    () => Array.from({ length: DAYS_BACK + DAYS_AHEAD + 1 }, (_, i) => addDays(startOfToday(), i - DAYS_BACK)),
    [],
  );
  // RLS limits this to jobs the cleaner is assigned to.
  const { data, error, loading, reload } = useLoad(
    () => fetchJobsBetween(addDays(startOfToday(), -DAYS_BACK), addDays(startOfToday(), DAYS_AHEAD + 1)),
    [],
  );

  const counts: Record<string, number> = {};
  for (const j of data ?? []) {
    if (j.status === 'cancelled') continue;
    const key = localDateKey(new Date(j.scheduled_start));
    counts[key] = (counts[key] ?? 0) + 1;
  }
  const dayJobs = (data ?? []).filter((j) => localDateKey(new Date(j.scheduled_start)) === selected);

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <DayStrip days={stripDays} selected={selected} counts={counts} onSelect={setSelected} />
      <ErrorText>{error}</ErrorText>
      {data ? (
        <JobList jobs={dayJobs} emptyText="No jobs for you on this day." />
      ) : loading ? (
        <Loading />
      ) : null}
      <Button title="Sign out" variant="secondary" icon="log-out" onPress={signOut} />
    </Screen>
  );
}

// RLS limits this to the cleaner's own statements.
function MyPay() {
  const { data, error, loading, reload } = useLoad(
    async () => must(await supabase.from('pay_statements').select('*').order('issued_at', { ascending: false })) as PayStatement[],
    [],
  );
  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <ErrorText>{error}</ErrorText>
      {!data && loading ? <Loading /> : null}
      {data?.length === 0 ? <Empty icon="wallet">No pay statements yet.</Empty> : null}
      {data?.map((s) => (
        <Card key={s.id} onPress={() => router.push(`/pay/${s.id}`)}>
          <View style={styles.between}>
            <ThemedText type="smallBold">{s.number}</ThemedText>
            <Badge label={s.status === 'paid' ? 'Paid' : 'Coming'} tone={s.status === 'paid' ? 'success' : 'info'} />
          </View>
          <View style={styles.between}>
            <ThemedText type="small">
              {formatDate(s.period_start)} – {formatDate(s.period_end)}
            </ThemedText>
            <ThemedText>{formatMoney(s.total_cents)}</ThemedText>
          </View>
          <ThemedText type="small" themeColor="textSecondary">
            {formatHours(s.total_minutes)} at {formatMoney(s.hourly_rate_cents)}/h
          </ThemedText>
        </Card>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  flex: { flex: 1 },
  gateError: { paddingHorizontal: Spacing.three, paddingTop: Spacing.two },
});
