import { router } from 'expo-router';
import { Linking, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Badge, Card, Heading, Icon, type Tone } from '@/components/ui';
import { useTheme } from '@/hooks/use-theme';
import { formatTime } from '@/lib/format';
import { displayName } from '@/lib/jobs';
import { formatDistance, mapsUrl } from '@/lib/location';
import { supabase } from '@/lib/supabase';
import { entryMinutes } from '@/lib/timesheet';
import type { Profile, TimeEntry } from '@/lib/types';
import { must } from '@/lib/use-load';

/** Open entries older than this are probably a forgotten check-out (same rule as the timesheet flag). */
const STALE_OPEN_HOURS = 12;

export type WorkingEntry = TimeEntry & {
  cleaner: Pick<Profile, 'id' | 'full_name' | 'email'> | null;
  job: { id: string; title: string; property: { address: string; client: { name: string } | null } | null } | null;
};

/** Everyone currently checked in (owner RLS sees all entries). Uses only check-in data; nothing is tracked live. */
export async function fetchWorkingNow(): Promise<WorkingEntry[]> {
  return must(
    await supabase
      .from('time_entries')
      .select(
        '*, cleaner:profiles!time_entries_cleaner_id_fkey(id, full_name, email), job:jobs(id, title, property:properties(address, client:clients(name)))',
      )
      .is('check_out_at', null)
      .order('check_in_at'),
  ) as WorkingEntry[];
}

function where(e: TimeEntry): { label: string; tone: Tone } {
  if (e.check_in_within === true) return { label: `At the property · ${formatDistance(e.check_in_distance_m)}`, tone: 'success' };
  if (e.check_in_within === false) return { label: `${formatDistance(e.check_in_distance_m)} from the property`, tone: 'warning' };
  if (e.check_in_lat === null) return { label: 'No GPS at check-in', tone: 'warning' };
  return { label: 'Location not verified', tone: 'neutral' };
}

const formatElapsed = (minutes: number) =>
  minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;

export function WorkingNow({ entries }: { entries: WorkingEntry[] }) {
  const theme = useTheme();
  const now = new Date();
  return (
    <>
      <Heading>Working now{entries.length ? ` · ${entries.length}` : ''}</Heading>
      {entries.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          Nobody is checked in right now.
        </ThemedText>
      ) : null}
      {entries.map((e) => {
        const minutes = entryMinutes(e, now);
        const stale = minutes > STALE_OPEN_HOURS * 60;
        const place = where(e);
        return (
          <Card key={e.id} onPress={e.job ? () => router.push(`/job/${e.job!.id}`) : undefined}>
            <View style={styles.row}>
              <View style={[styles.dot, { backgroundColor: stale ? theme.warning : theme.success }]} />
              <ThemedText type="smallBold" style={styles.name} numberOfLines={1}>
                {displayName(e.cleaner)}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {formatElapsed(minutes)}
              </ThemedText>
            </View>
            <ThemedText type="small" numberOfLines={1}>
              {e.job?.property?.client?.name ?? 'Unknown client'} · {e.job?.title ?? 'Job'}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              Checked in at {formatTime(e.check_in_at)}
            </ThemedText>
            <View style={styles.row}>
              <Badge label={place.label} tone={place.tone} />
              {e.check_in_lat !== null && e.check_in_lng !== null ? (
                <Pressable
                  accessibilityRole="link"
                  onPress={() => Linking.openURL(mapsUrl(e.check_in_lat!, e.check_in_lng!))}
                  style={styles.map}>
                  <Icon name="map-pin" size={14} color={theme.tint} />
                  <ThemedText type="smallBold" style={{ color: theme.tint }}>
                    Map
                  </ThemedText>
                </Pressable>
              ) : null}
            </View>
            {e.check_in_note ? (
              <ThemedText type="small" themeColor="textSecondary">
                Reason given: “{e.check_in_note}”
              </ThemedText>
            ) : null}
            {stale ? (
              <ThemedText type="small" themeColor="warning">
                On the clock over {STALE_OPEN_HOURS} h; probably forgot to check out.
              </ThemedText>
            ) : null}
          </Card>
        );
      })}
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  name: { flex: 1, fontSize: 16, lineHeight: 22 },
  map: { flexDirection: 'row', alignItems: 'center', gap: 4 },
});
