import { Stack } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { JobList } from '@/components/job-list';
import { TimesheetView } from '@/components/timesheet-view';
import { Button, Chips, ErrorText, Loading, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import { addDays, startOfToday } from '@/lib/format';
import { fetchJobsBetween } from '@/lib/jobs';
import { useLoad } from '@/lib/use-load';

const TABS = [
  { value: 'jobs', label: 'Jobs' },
  { value: 'hours', label: 'My hours' },
] as const;

export default function CleanerHome() {
  const { profile } = useAuth();
  const theme = useTheme();
  const [tab, setTab] = useState<'jobs' | 'hours'>('jobs');

  return (
    <View style={[styles.flex, { backgroundColor: theme.background }]}>
      <Stack.Screen options={{ title: profile?.full_name ? `Hi, ${profile.full_name.split(' ')[0]}` : 'My jobs' }} />
      <View style={styles.tabs}>
        <Chips options={TABS} value={tab} onChange={setTab} />
      </View>
      <View style={styles.flex}>{tab === 'jobs' ? <MyJobs /> : <TimesheetView mode="cleaner" />}</View>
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
      <Button title="Sign out" variant="secondary" onPress={signOut} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  tabs: { paddingHorizontal: Spacing.three, paddingTop: Spacing.two },
});
