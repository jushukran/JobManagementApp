import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { JobList } from '@/components/job-list';
import { ThemedText } from '@/components/themed-text';
import { Button, Chips, ErrorText, Loading, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { addDays, localDateKey, startOfToday } from '@/lib/format';
import { fetchJobsBetween } from '@/lib/jobs';
import { supabase } from '@/lib/supabase';
import { useLoad } from '@/lib/use-load';

const RANGES = [
  { value: 1, label: 'Today' },
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
] as const;

/** How far ahead recurring schedules are turned into real jobs. */
const GENERATE_WEEKS = 8;

export function ScheduleTab() {
  const [days, setDays] = useState<number>(7);
  const [generating, setGenerating] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const { data, error, loading, reload } = useLoad(
    () => fetchJobsBetween(startOfToday(), addDays(startOfToday(), days)),
    [days],
  );

  async function generate() {
    setGenerating(true);
    setMessage(null);
    setActionError(null);
    const until = localDateKey(addDays(startOfToday(), GENERATE_WEEKS * 7));
    const { data: count, error } = await supabase.rpc('generate_recurring_jobs', { p_until: until });
    if (error) {
      console.error('[schedule] generate_recurring_jobs failed', error);
      setActionError(error.message);
    } else {
      setMessage(count ? `Added ${count} job${count === 1 ? '' : 's'} from recurring schedules.` : 'Recurring jobs are already up to date.');
      await reload();
    }
    setGenerating(false);
  }

  const unassigned = data?.filter((j) => j.status !== 'cancelled' && j.job_assignments.length === 0).length ?? 0;

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Chips options={RANGES} value={days} onChange={setDays} />
      <View style={styles.actions}>
        <View style={styles.flex}>
          <Button title="+ Job" onPress={() => router.push('/owner/jobs/new')} />
        </View>
        <View style={styles.flex}>
          <Button title={`Fill next ${GENERATE_WEEKS} weeks`} variant="secondary" busy={generating} onPress={generate} />
        </View>
      </View>
      {message ? <ThemedText type="small">{message}</ThemedText> : null}
      <ErrorText>{error ?? actionError}</ErrorText>
      {unassigned > 0 ? (
        <ThemedText type="small" themeColor="warning">
          {unassigned} job{unassigned === 1 ? '' : 's'} with no cleaner assigned.
        </ThemedText>
      ) : null}
      {data ? (
        <JobList jobs={data} showCleaners emptyText="Nothing scheduled. Add a job or a recurring schedule from a client." />
      ) : loading ? (
        <Loading />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  actions: { flexDirection: 'row', gap: Spacing.two },
});
