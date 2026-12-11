import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { AgreementGate } from '@/components/agreement-gate';
import { Handbook } from '@/components/handbook';
import { JobList } from '@/components/job-list';
import { ThemedText } from '@/components/themed-text';
import { TimesheetView } from '@/components/timesheet-view';
import { Badge, Button, Card, Empty, ErrorText, Loading, Screen, TabBar, type TabItem } from '@/components/ui';
import { SubscriptionBanner } from '@/components/subscription';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import { addDays, startOfToday } from '@/lib/format';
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
        {tab === 'hours' && <TimesheetView mode="cleaner" />}
        {tab === 'pay' && <MyPay />}
        {tab === 'guide' && <Handbook />}
      </View>
      <TabBar items={TABS} value={tab} onChange={setTab} />
    </View>
  );
}

function MyJobs() {
  const { signOut } = useAuth();
  // RLS limits this to jobs the cleaner is assigned to.
  const { data, error, loading, reload } = useLoad(
    () => fetchJobsBetween(startOfToday(), addDays(startOfToday(), 14)),
    [],
  );

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <ErrorText>{error}</ErrorText>
      {data ? (
        <JobList jobs={data} emptyText="No jobs assigned to you in the next two weeks." />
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
