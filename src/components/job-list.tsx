import { router } from 'expo-router';
import { Fragment } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Card, Empty, Heading, Icon, StatusBadge } from '@/components/ui';
import { useTheme } from '@/hooks/use-theme';
import { formatDay, formatTime, localDateKey } from '@/lib/format';
import { displayName, type JobListRow } from '@/lib/jobs';

type Props = {
  jobs: JobListRow[];
  showCleaners?: boolean;
  emptyText: string;
};

export function JobList({ jobs, showCleaners, emptyText }: Props) {
  const theme = useTheme();
  if (jobs.length === 0) return <Empty icon="calendar-days">{emptyText}</Empty>;

  const todayKey = localDateKey(new Date());
  const dayKeys = jobs.map((job) => localDateKey(new Date(job.scheduled_start)));

  return (
    <View style={styles.list}>
      {jobs.map((job, i) => {
        const key = dayKeys[i];
        const header = i === 0 || key !== dayKeys[i - 1];
        const cleaners = job.job_assignments.map((a) => displayName(a.cleaner));
        const dim = job.status === 'cancelled' || job.status === 'completed';
        return (
          <Fragment key={job.id}>
            {header && <Heading>{key === todayKey ? `Today · ${formatDay(job.scheduled_start)}` : formatDay(job.scheduled_start)}</Heading>}
            <Card onPress={() => router.push(`/job/${job.id}`)}>
              <View style={styles.row}>
                <View style={[styles.time, { borderRightColor: theme.border }]}>
                  <ThemedText type="smallBold" style={{ color: dim ? theme.textSecondary : theme.tint }}>
                    {formatTime(job.scheduled_start)}
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {formatTime(job.scheduled_end)}
                  </ThemedText>
                </View>
                <View style={styles.body}>
                  <View style={styles.titleRow}>
                    <ThemedText type="smallBold" style={styles.title} numberOfLines={1}>
                      {job.property?.client?.name ?? job.title}
                    </ThemedText>
                    <StatusBadge status={job.status} />
                  </View>
                  <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                    {job.title}
                  </ThemedText>
                  <View style={styles.meta}>
                    <Icon name="map-pin" size={14} color={theme.textSecondary} />
                    <ThemedText type="small" themeColor="textSecondary" style={styles.flex} numberOfLines={1}>
                      {job.property?.address ?? 'No address'}
                    </ThemedText>
                  </View>
                  {showCleaners && (
                    <View style={styles.meta}>
                      <Icon name="users" size={14} color={cleaners.length ? theme.textSecondary : theme.warning} />
                      <ThemedText type="small" themeColor={cleaners.length ? 'textSecondary' : 'warning'} style={styles.flex}>
                        {cleaners.length ? cleaners.join(', ') : 'No cleaner assigned'}
                      </ThemedText>
                    </View>
                  )}
                </View>
                <Icon name="chevron-right" size={18} color={theme.textSecondary} />
              </View>
            </Card>
          </Fragment>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  list: { gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  time: { width: 64, borderRightWidth: StyleSheet.hairlineWidth, paddingRight: 10, gap: 2 },
  body: { flex: 1, gap: 3 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { flex: 1, fontSize: 16, lineHeight: 22 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
});
