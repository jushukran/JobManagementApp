import { router } from 'expo-router';
import { Fragment } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Card, Empty, Heading, StatusBadge } from '@/components/ui';
import { formatDay, formatRange, localDateKey } from '@/lib/format';
import { displayName, type JobListRow } from '@/lib/jobs';

type Props = {
  jobs: JobListRow[];
  showCleaners?: boolean;
  emptyText: string;
};

export function JobList({ jobs, showCleaners, emptyText }: Props) {
  if (jobs.length === 0) return <Empty>{emptyText}</Empty>;

  const todayKey = localDateKey(new Date());
  const dayKeys = jobs.map((job) => localDateKey(new Date(job.scheduled_start)));

  return (
    <View style={styles.list}>
      {jobs.map((job, i) => {
        const key = dayKeys[i];
        const header = i === 0 || key !== dayKeys[i - 1];
        const cleaners = job.job_assignments.map((a) => displayName(a.cleaner));
        return (
          <Fragment key={job.id}>
            {header && <Heading>{key === todayKey ? `Today · ${formatDay(job.scheduled_start)}` : formatDay(job.scheduled_start)}</Heading>}
            <Card onPress={() => router.push(`/job/${job.id}`)}>
              <View style={styles.row}>
                <ThemedText type="smallBold">{formatRange(job.scheduled_start, job.scheduled_end)}</ThemedText>
                <StatusBadge status={job.status} />
              </View>
              <ThemedText>{job.property?.client?.name ?? job.title}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {job.title} · {job.property?.address ?? 'No address'}
              </ThemedText>
              {showCleaners && (
                <ThemedText type="small" themeColor={cleaners.length ? 'textSecondary' : 'warning'}>
                  {cleaners.length ? cleaners.join(', ') : 'No cleaner assigned'}
                </ThemedText>
              )}
            </Card>
          </Fragment>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 10 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
});
