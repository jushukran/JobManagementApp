import { Stack } from 'expo-router';

import { JobList } from '@/components/job-list';
import { Button, ErrorText, Loading, Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { addDays, startOfToday } from '@/lib/format';
import { fetchJobsBetween } from '@/lib/jobs';
import { useLoad } from '@/lib/use-load';

export default function CleanerHome() {
  const { profile, signOut } = useAuth();
  // RLS limits this to jobs the cleaner is assigned to.
  const { data, error, loading, reload } = useLoad(
    () => fetchJobsBetween(startOfToday(), addDays(startOfToday(), 14)),
    [],
  );

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Stack.Screen options={{ title: profile?.full_name ? `Hi, ${profile.full_name.split(' ')[0]}` : 'My jobs' }} />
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
