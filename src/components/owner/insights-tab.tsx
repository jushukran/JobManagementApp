import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Card, ErrorText, Heading, Loading, Screen, Segmented } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatDate } from '@/lib/documents';
import { addDays, localDateKey } from '@/lib/format';
import { formatMoney } from '@/lib/money';
import { ISSUE_LABEL } from '@/lib/property-info';
import { supabase } from '@/lib/supabase';
import type { IssueKind } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Period = 'this-month' | 'last-month' | 'last-90';
const PERIODS = [
  { value: 'this-month', label: 'This month' },
  { value: 'last-month', label: 'Last month' },
  { value: 'last-90', label: '90 days' },
] as const;

type Core = { invoiced_cents: number; collected_cents: number; revenue_done_cents: number; jobs_done: number; minutes: number };
type Insights = {
  current: Core;
  previous: Core;
  outstanding_cents: number;
  overdue_cents: number;
  top_clients: { name: string; cents: number }[];
  jobs: { done: number; cancelled: number; open: number; unpriced_done: number; recurring: number; not_cancelled: number };
  labour: { cost_cents: number; done_minutes: number; missing_rate_entries: number };
  timing: { measured: number; late_starts: number; avg_overrun_min: number | null };
  cleaners: { name: string; minutes: number; jobs: number; late: number; no_gps: number; outside: number; issues: number }[];
  growth: { new_clients: number; requests: number; requests_booked: number; requests_quoted: number };
  problems: Partial<Record<IssueKind, number>>;
  weekly: { week: string; revenue_cents: number; jobs: number }[];
};

/** [from, to) as local calendar dates (the database reads them as Toronto dates). */
function range(p: Period, today: Date): { from: string; to: string } {
  const first = new Date(today.getFullYear(), today.getMonth(), 1);
  if (p === 'this-month') return { from: localDateKey(first), to: localDateKey(addDays(today, 1)) };
  if (p === 'last-month') {
    return { from: localDateKey(new Date(today.getFullYear(), today.getMonth() - 1, 1)), to: localDateKey(first) };
  }
  return { from: localDateKey(addDays(today, -89)), to: localDateKey(addDays(today, 1)) };
}

const hours = (min: number) => `${(min / 60).toFixed(1)} h`;
const pct = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 100)}%` : '–');

function change(now: number, before: number) {
  if (before === 0) return now === 0 ? null : 'new';
  const p = Math.round(((now - before) / before) * 100);
  return `${p >= 0 ? '+' : ''}${p}%`;
}

export function InsightsTab() {
  const theme = useTheme();
  const [today] = useState(() => new Date());
  const [period, setPeriod] = useState<Period>('this-month');
  const { from, to } = range(period, today);
  const { data, error, loading, reload } = useLoad(
    async () => must(await supabase.rpc('owner_insights', { p_from: from, p_to: to })) as Insights,
    [from, to],
  );

  const c = data?.current;
  const revenuePerHour =
    data && data.labour.done_minutes > 0 ? (data.current.revenue_done_cents / data.labour.done_minutes) * 60 : null;
  const maxWeek = Math.max(1, ...(data?.weekly ?? []).map((w) => w.revenue_cents));

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Segmented options={PERIODS} value={period} onChange={setPeriod} />
      <ThemedText type="small" themeColor="textSecondary">
        {formatDate(from)} – {formatDate(localDateKey(addDays(new Date(`${to}T12:00:00`), -1)))} · compared with the
        period before
      </ThemedText>
      <ErrorText>{error}</ErrorText>
      {!data && loading ? <Loading /> : null}

      {data && c ? (
        <>
          <Heading>Money</Heading>
          <View style={styles.grid}>
            <Tile label="Revenue (jobs done)" value={formatMoney(c.revenue_done_cents)} delta={change(c.revenue_done_cents, data.previous.revenue_done_cents)} />
            <Tile label="Invoiced" value={formatMoney(c.invoiced_cents)} delta={change(c.invoiced_cents, data.previous.invoiced_cents)} />
            <Tile label="Collected" value={formatMoney(c.collected_cents)} delta={change(c.collected_cents, data.previous.collected_cents)} />
            <Tile
              label="Outstanding now"
              value={formatMoney(data.outstanding_cents)}
              note={data.overdue_cents > 0 ? `${formatMoney(data.overdue_cents)} overdue` : 'Nothing overdue'}
              warn={data.overdue_cents > 0}
            />
          </View>

          <Heading>Profit drivers</Heading>
          <View style={styles.grid}>
            <Tile
              label="Cleaner pay (est.)"
              value={formatMoney(data.labour.cost_cents)}
              note={`${pct(data.labour.cost_cents, c.revenue_done_cents)} of revenue`}
              warn={c.revenue_done_cents > 0 && data.labour.cost_cents / c.revenue_done_cents > 0.5}
            />
            <Tile label="Revenue per hour worked" value={revenuePerHour === null ? '–' : formatMoney(Math.round(revenuePerHour))} note={hours(data.labour.done_minutes)} />
          </View>
          {data.labour.missing_rate_entries > 0 || data.jobs.unpriced_done > 0 ? (
            <ThemedText type="small" themeColor="warning">
              {data.jobs.unpriced_done > 0 ? `${data.jobs.unpriced_done} completed job(s) have no price. ` : ''}
              {data.labour.missing_rate_entries > 0 ? 'Some cleaners have no pay rate set.' : ''}
            </ThemedText>
          ) : null}

          <Heading>Jobs</Heading>
          <View style={styles.grid}>
            <Tile label="Done" value={String(data.jobs.done)} delta={change(c.jobs_done, data.previous.jobs_done)} />
            <Tile label="Cancelled" value={String(data.jobs.cancelled)} warn={data.jobs.cancelled > 0} />
            <Tile
              label="Late starts"
              value={data.timing.measured ? `${data.timing.late_starts} of ${data.timing.measured}` : '–'}
              note="Check-in 10+ min after start"
              warn={data.timing.late_starts > 0}
            />
            <Tile
              label="Time vs booked"
              value={data.timing.avg_overrun_min === null ? '–' : `${data.timing.avg_overrun_min >= 0 ? '+' : ''}${data.timing.avg_overrun_min} min`}
              note="Average per completed job"
              warn={(data.timing.avg_overrun_min ?? 0) > 15}
            />
            <Tile label="Recurring share" value={pct(data.jobs.recurring, data.jobs.not_cancelled)} />
            <Tile label="Hours worked" value={hours(c.minutes)} delta={change(c.minutes, data.previous.minutes)} />
          </View>

          {data.weekly.length > 0 ? (
            <>
              <Heading>Revenue by week</Heading>
              <Card>
                {data.weekly.map((w) => (
                  <View key={w.week} style={styles.barRow}>
                    <ThemedText type="small" themeColor="textSecondary" style={styles.barLabel}>
                      {formatDate(w.week)}
                    </ThemedText>
                    <View style={[styles.barTrack, { backgroundColor: theme.backgroundElement }]}>
                      <View
                        style={[styles.bar, { backgroundColor: theme.primary, width: `${Math.max(2, (w.revenue_cents / maxWeek) * 100)}%` }]}
                      />
                    </View>
                    <ThemedText type="small" style={styles.barValue}>
                      {formatMoney(w.revenue_cents)}
                    </ThemedText>
                  </View>
                ))}
              </Card>
            </>
          ) : null}

          {data.top_clients.length > 0 ? (
            <>
              <Heading>Top clients (invoiced)</Heading>
              <Card>
                {data.top_clients.map((t) => (
                  <View key={t.name} style={styles.row}>
                    <ThemedText type="small" style={styles.flex} numberOfLines={1}>
                      {t.name}
                    </ThemedText>
                    <ThemedText type="smallBold">{formatMoney(t.cents)}</ThemedText>
                  </View>
                ))}
              </Card>
            </>
          ) : null}

          {data.cleaners.length > 0 ? (
            <>
              <Heading>Cleaners</Heading>
              {data.cleaners.map((cl) => (
                <Card key={cl.name}>
                  <View style={styles.row}>
                    <ThemedText type="smallBold" style={styles.flex}>
                      {cl.name}
                    </ThemedText>
                    <ThemedText type="small">
                      {hours(cl.minutes)} · {cl.jobs} job{cl.jobs === 1 ? '' : 's'}
                    </ThemedText>
                  </View>
                  <ThemedText type="small" themeColor={cl.late + cl.no_gps + cl.outside + cl.issues > 0 ? 'warning' : 'textSecondary'}>
                    {cl.late} late · {cl.no_gps} without GPS · {cl.outside} outside the area · {cl.issues} problem
                    report{cl.issues === 1 ? '' : 's'}
                  </ThemedText>
                </Card>
              ))}
            </>
          ) : null}

          <Heading>Growth</Heading>
          <View style={styles.grid}>
            <Tile label="New clients" value={String(data.growth.new_clients)} />
            <Tile label="Booking requests" value={String(data.growth.requests)} />
            <Tile
              label="Requests booked"
              value={pct(data.growth.requests_booked, data.growth.requests)}
              note={`${data.growth.requests_quoted} quoted`}
            />
          </View>

          {Object.keys(data.problems).length > 0 ? (
            <>
              <Heading>Problems reported</Heading>
              <Card>
                {(Object.entries(data.problems) as [IssueKind, number][]).map(([k, n]) => (
                  <View key={k} style={styles.row}>
                    <ThemedText type="small" style={styles.flex}>
                      {ISSUE_LABEL[k]}
                    </ThemedText>
                    <ThemedText type="smallBold">{n}</ThemedText>
                  </View>
                ))}
              </Card>
            </>
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}

function Tile({ label, value, delta, note, warn }: { label: string; value: string; delta?: string | null; note?: string; warn?: boolean }) {
  const theme = useTheme();
  const up = delta?.startsWith('+') || delta === 'new';
  return (
    <View style={[styles.tile, { backgroundColor: theme.surface, borderColor: theme.border }]}>
      <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
        {label}
      </ThemedText>
      <ThemedText style={[styles.value, warn && { color: theme.warning }]} numberOfLines={1}>
        {value}
      </ThemedText>
      {delta ? (
        <ThemedText type="small" style={{ color: up ? theme.success : theme.danger }}>
          {delta}
        </ThemedText>
      ) : note ? (
        <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
          {note}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  tile: { flexGrow: 1, flexBasis: '45%', borderWidth: StyleSheet.hairlineWidth, borderRadius: Radius.lg, padding: 12, gap: 2 },
  value: { fontSize: 20, lineHeight: 26, fontWeight: 800 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 2 },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  barLabel: { width: 70 },
  barTrack: { flex: 1, height: 10, borderRadius: 5, overflow: 'hidden' },
  bar: { height: 10, borderRadius: 5 },
  barValue: { width: 72, textAlign: 'right' },
});
