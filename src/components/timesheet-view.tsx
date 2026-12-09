import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Card, Chips, Empty, ErrorText, Heading, Loading, Screen } from '@/components/ui';
import { formatDay, formatTime } from '@/lib/format';
import { displayName } from '@/lib/jobs';
import { supabase } from '@/lib/supabase';
import { entryFlags, entryMinutes, formatHours, PERIODS, periodRange, type Period } from '@/lib/timesheet';
import type { Client, Job, Profile, Property, TimeEntry } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Row = TimeEntry & {
  cleaner: Pick<Profile, 'id' | 'full_name' | 'email'> | null;
  job: (Pick<Job, 'id' | 'title'> & {
    property: (Pick<Property, 'address'> & { client: Pick<Client, 'name'> | null }) | null;
  }) | null;
};

/**
 * Owner: every cleaner's time, grouped by cleaner, entries open the editor.
 * Cleaner: their own time (RLS filters), entries open the job.
 */
export function TimesheetView({ mode }: { mode: 'owner' | 'cleaner' }) {
  const [period, setPeriod] = useState<Period>('this-week');

  const { data, error, loading, reload } = useLoad(async () => {
    const { from, to } = periodRange(period);
    return must(
      await supabase
        .from('time_entries')
        .select(
          '*, cleaner:profiles!time_entries_cleaner_id_fkey(id, full_name, email), ' +
            'job:jobs(id, title, property:properties(address, client:clients(name)))',
        )
        .gte('check_in_at', from.toISOString())
        .lt('check_in_at', to.toISOString())
        .order('check_in_at'),
    ) as unknown as Row[];
  }, [period]);

  const byCleaner = new Map<string, Row[]>();
  for (const row of data ?? []) {
    const list = byCleaner.get(row.cleaner_id) ?? [];
    list.push(row);
    byCleaner.set(row.cleaner_id, list);
  }
  const groups = [...byCleaner.values()].sort((a, b) =>
    displayName(a[0].cleaner).localeCompare(displayName(b[0].cleaner)),
  );

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Chips options={PERIODS} value={period} onChange={setPeriod} />
      <ErrorText>{error}</ErrorText>
      {!data && loading ? <Loading /> : null}
      {data?.length === 0 ? <Empty>No time recorded in this period.</Empty> : null}

      {groups.map((rows) => {
        const closed = rows.filter((r) => r.check_out_at);
        const total = closed.reduce((sum, r) => sum + entryMinutes(r), 0);
        const flagged = rows.filter((r) => entryFlags(r).length > 0).length;
        const open = rows.length - closed.length;
        return (
          <View key={rows[0].cleaner_id} style={styles.group}>
            <Heading>{mode === 'owner' ? displayName(rows[0].cleaner) : 'Your time'}</Heading>
            <Card>
              <ThemedText type="subtitle">{formatHours(total)}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {closed.length} completed {closed.length === 1 ? 'visit' : 'visits'}
                {open ? ` · ${open} still on the clock (not counted)` : ''}
              </ThemedText>
              {flagged ? (
                <ThemedText type="small" themeColor="warning">
                  {flagged} {flagged === 1 ? 'entry needs' : 'entries need'} review
                </ThemedText>
              ) : null}
            </Card>
            {rows.map((r) => {
              const flags = entryFlags(r);
              return (
                <Card
                  key={r.id}
                  onPress={() =>
                    mode === 'owner' ? router.push(`/owner/time-entries/${r.id}`) : router.push(`/job/${r.job_id}`)
                  }>
                  <View style={styles.row}>
                    <ThemedText type="smallBold">{formatDay(r.check_in_at)}</ThemedText>
                    <ThemedText type="smallBold">
                      {r.check_out_at ? formatHours(entryMinutes(r)) : 'On the clock'}
                    </ThemedText>
                  </View>
                  <ThemedText type="small">
                    {formatTime(r.check_in_at)} – {r.check_out_at ? formatTime(r.check_out_at) : 'now'} ·{' '}
                    {r.job?.property?.client?.name ?? r.job?.title}
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {r.job?.property?.address}
                  </ThemedText>
                  {flags.map((f) => (
                    <ThemedText key={f} type="small" themeColor="warning">
                      {f}
                    </ThemedText>
                  ))}
                </Card>
              );
            })}
          </View>
        );
      })}
    </Screen>
  );
}

const styles = StyleSheet.create({
  group: { gap: 10 },
  row: { flexDirection: 'row', justifyContent: 'space-between' },
});
