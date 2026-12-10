import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { DayStrip } from '@/components/day-strip';
import { JobList } from '@/components/job-list';
import { fetchOpenIssues, IssuesList } from '@/components/owner/issues-list';
import { fetchWorkingNow, WorkingNow } from '@/components/owner/working-now';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, ErrorText, Heading, Loading, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { addDays, localDateKey, startOfToday } from '@/lib/format';
import { fetchJobsBetween } from '@/lib/jobs';
import { supabase } from '@/lib/supabase';
import { useLoad } from '@/lib/use-load';

/** The calendar strip covers last week through 10 days ahead. */
const DAYS_BACK = 7;
const DAYS_AHEAD = 10;

/** How far ahead recurring schedules are turned into real jobs. */
const GENERATE_WEEKS = 8;

export function ScheduleTab({ onOpenRequests }: { onOpenRequests: () => void }) {
  const [selected, setSelected] = useState(() => localDateKey(new Date()));
  const stripDays = useMemo(
    () => Array.from({ length: DAYS_BACK + DAYS_AHEAD + 1 }, (_, i) => addDays(startOfToday(), i - DAYS_BACK)),
    [],
  );
  const [generating, setGenerating] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const { data, error, loading, reload } = useLoad(
    () => fetchJobsBetween(addDays(startOfToday(), -DAYS_BACK), addDays(startOfToday(), DAYS_AHEAD + 1)),
    [],
  );
  const working = useLoad(fetchWorkingNow, []);
  const issues = useLoad(fetchOpenIssues, []);
  const requests = useLoad(async () => {
    const { count, error } = await supabase
      .from('booking_requests')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'new');
    if (error) throw new Error(error.message);
    return count ?? 0;
  }, []);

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

  const counts: Record<string, number> = {};
  for (const j of data ?? []) {
    if (j.status === 'cancelled') continue;
    const key = localDateKey(new Date(j.scheduled_start));
    counts[key] = (counts[key] ?? 0) + 1;
  }
  const dayJobs = (data ?? []).filter((j) => localDateKey(new Date(j.scheduled_start)) === selected);
  // Upcoming = from today on; stripDays[DAYS_BACK] is today. Keys compare as dates (YYYY-MM-DD).
  const todayKey = localDateKey(stripDays[DAYS_BACK]);
  const unassigned =
    data?.filter(
      (j) =>
        j.status !== 'cancelled' &&
        j.job_assignments.length < j.cleaners_needed &&
        localDateKey(new Date(j.scheduled_start)) >= todayKey,
    ).length ?? 0;

  return (
    <Screen
      refreshing={loading || working.loading || issues.loading}
      onRefresh={() => {
        reload();
        working.reload();
        issues.reload();
      }}>
      {requests.data ? (
        <Card onPress={onOpenRequests}>
          <ThemedText type="smallBold" themeColor="warning">
            {requests.data} new booking request{requests.data === 1 ? '' : 's'}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Tap to review
          </ThemedText>
        </Card>
      ) : null}
      <ErrorText>{requests.error}</ErrorText>
      {issues.data ? <IssuesList issues={issues.data} onChanged={issues.reload} /> : null}
      <ErrorText>{issues.error}</ErrorText>
      {working.data ? <WorkingNow entries={working.data} /> : null}
      <ErrorText>{working.error}</ErrorText>
      <Heading>Schedule</Heading>
      <DayStrip days={stripDays} selected={selected} counts={counts} onSelect={setSelected} />
      <View style={styles.actions}>
        <View style={styles.flex}>
          <Button title="Job" icon="plus" onPress={() => router.push('/owner/jobs/new')} />
        </View>
        <View style={styles.flex}>
          <Button title={`Fill next ${GENERATE_WEEKS} weeks`} variant="secondary" busy={generating} onPress={generate} />
        </View>
      </View>
      {message ? <ThemedText type="small">{message}</ThemedText> : null}
      <ErrorText>{error ?? actionError}</ErrorText>
      {unassigned > 0 ? (
        <ThemedText type="small" themeColor="warning">
          {unassigned} upcoming job{unassigned === 1 ? '' : 's'} short of cleaners.
        </ThemedText>
      ) : null}
      {data ? (
        <JobList jobs={dayJobs} showCleaners emptyText="No visits on this day." />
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
