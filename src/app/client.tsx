import { JobList } from '@/components/job-list';
import { Button, ErrorText, Heading, Loading, Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { addDays, startOfToday } from '@/lib/format';
import { fetchJobsBetween } from '@/lib/jobs';
import { useLoad } from '@/lib/use-load';

export default function ClientHome() {
  const { signOut } = useAuth();
  // RLS limits this to jobs at the client's own properties.
  const { data, error, loading, reload } = useLoad(async () => {
    const [upcoming, recent] = await Promise.all([
      fetchJobsBetween(startOfToday(), addDays(startOfToday(), 60)),
      fetchJobsBetween(addDays(startOfToday(), -30), startOfToday()),
    ]);
    return { upcoming, recent: recent.reverse() };
  }, []);

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <ErrorText>{error}</ErrorText>
      {!data && loading ? <Loading /> : null}
      {data && (
        <>
          <Heading>Upcoming</Heading>
          <JobList jobs={data.upcoming} emptyText="No cleanings booked yet." />
          {data.recent.length > 0 && (
            <>
              <Heading>Last 30 days</Heading>
              <JobList jobs={data.recent} emptyText="" />
            </>
          )}
        </>
      )}
      <Button title="Sign out" variant="secondary" onPress={signOut} />
    </Screen>
  );
}
