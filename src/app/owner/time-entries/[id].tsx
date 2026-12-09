import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatDay, formatTime, localDateKey, parseLocalDateTime } from '@/lib/format';
import { displayName } from '@/lib/jobs';
import { formatDistance, mapsUrl } from '@/lib/location';
import { supabase } from '@/lib/supabase';
import { entryFlags, entryMinutes, formatHours } from '@/lib/timesheet';
import type { Profile, TimeEntry } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Row = TimeEntry & {
  cleaner: Pick<Profile, 'full_name' | 'email'> | null;
  job: { id: string; title: string; property: { address: string; geofence_m: number } | null } | null;
};

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

export default function TimeEntryEditor() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [inDate, setInDate] = useState('');
  const [inTime, setInTime] = useState('');
  const [outDate, setOutDate] = useState('');
  const [outTime, setOutTime] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data, error: loadError, loading } = useLoad(async () => {
    const row = must(
      await supabase
        .from('time_entries')
        .select(
          '*, cleaner:profiles!time_entries_cleaner_id_fkey(full_name, email), ' +
            'job:jobs(id, title, property:properties(address, geofence_m))',
        )
        .eq('id', id)
        .single(),
    ) as unknown as Row;
    const inAt = new Date(row.check_in_at);
    setInDate(localDateKey(inAt));
    setInTime(hhmm(inAt));
    const outAt = row.check_out_at ? new Date(row.check_out_at) : null;
    setOutDate(outAt ? localDateKey(outAt) : localDateKey(inAt));
    setOutTime(outAt ? hhmm(outAt) : '');
    return row;
  }, [id]);

  const inAt = parseLocalDateTime(inDate, inTime);
  const outAt = outTime.trim() ? parseLocalDateTime(outDate, outTime) : null;
  const outInvalid = outTime.trim() !== '' && outAt === null;
  const orderInvalid = inAt && outAt && outAt <= inAt;

  async function save() {
    if (!inAt) return;
    setBusy(true);
    setError(null);
    const { error } = await supabase
      .from('time_entries')
      .update({ check_in_at: inAt.toISOString(), check_out_at: outAt?.toISOString() ?? null })
      .eq('id', id);
    setBusy(false);
    if (error) {
      console.error('[time-entry] save failed', error);
      setError(error.message);
      return;
    }
    router.back();
  }

  if (!data) {
    return <Screen>{loading ? <Loading /> : <ErrorText>{loadError ?? 'Entry not found.'}</ErrorText>}</Screen>;
  }

  const flags = entryFlags(data);

  return (
    <Screen>
      <Card>
        <ThemedText>{displayName(data.cleaner)}</ThemedText>
        <ThemedText type="small">
          {data.job?.title} · {data.job?.property?.address}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {formatDay(data.check_in_at)} · {data.check_out_at ? formatHours(entryMinutes(data)) : 'on the clock'}
        </ThemedText>
        {flags.map((f) => (
          <ThemedText key={f} type="small" themeColor="warning">
            {f}
          </ThemedText>
        ))}
      </Card>
      {data.job ? (
        <Button title="Open job" variant="secondary" onPress={() => router.push(`/job/${data.job!.id}`)} />
      ) : null}

      <Heading>GPS record</Heading>
      {/* check-in and check-out render identically from their own columns */}
      <GpsSide
        label="Check-in"
        at={data.check_in_at}
        lat={data.check_in_lat}
        lng={data.check_in_lng}
        accuracy={data.check_in_accuracy_m}
        distance={data.check_in_distance_m}
        within={data.check_in_within}
        note={data.check_in_note}
        fence={data.job?.property?.geofence_m}
      />
      <GpsSide
        label="Check-out"
        at={data.check_out_at}
        lat={data.check_out_lat}
        lng={data.check_out_lng}
        accuracy={data.check_out_accuracy_m}
        distance={data.check_out_distance_m}
        within={data.check_out_within}
        note={data.check_out_note}
        fence={data.job?.property?.geofence_m}
      />

      <Heading>Correct the times</Heading>
      <ThemedText type="small" themeColor="textSecondary">
        Corrections are marked as edited on the timesheet. The original GPS readings above are kept.
      </ThemedText>
      <View style={styles.row}>
        <View style={styles.flex}>
          <Field label="In date" value={inDate} onChangeText={setInDate} placeholder="YYYY-MM-DD" autoCapitalize="none" />
        </View>
        <View style={styles.flex}>
          <Field label="In time" value={inTime} onChangeText={setInTime} placeholder="HH:MM" autoCapitalize="none" />
        </View>
      </View>
      <View style={styles.row}>
        <View style={styles.flex}>
          <Field label="Out date" value={outDate} onChangeText={setOutDate} placeholder="YYYY-MM-DD" autoCapitalize="none" />
        </View>
        <View style={styles.flex}>
          <Field label="Out time" value={outTime} onChangeText={setOutTime} placeholder="HH:MM (blank = open)" autoCapitalize="none" />
        </View>
      </View>
      {!inAt || outInvalid ? <ErrorText>Use YYYY-MM-DD and 24-hour HH:MM.</ErrorText> : null}
      {orderInvalid ? <ErrorText>Check-out must be after check-in.</ErrorText> : null}
      <ErrorText>{error}</ErrorText>
      <Button title="Save times" disabled={!inAt || outInvalid || !!orderInvalid} busy={busy} onPress={save} />
    </Screen>
  );
}

function GpsSide(props: {
  label: string;
  at: string | null;
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  distance: number | null;
  within: boolean | null;
  note: string | null;
  fence: number | undefined;
}) {
  const theme = useTheme();
  const { label, at, lat, lng, accuracy, distance, within, note, fence } = props;
  if (!at) {
    return (
      <Card>
        <ThemedText type="smallBold">{label}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Not yet
        </ThemedText>
      </Card>
    );
  }
  return (
    <Card>
      <ThemedText type="smallBold">
        {label} · {formatTime(at)}
      </ThemedText>
      <ThemedText type="small" themeColor={within === false ? 'warning' : within ? 'success' : 'textSecondary'}>
        {within === true
          ? `Inside the ${fence} m radius (${formatDistance(distance)} away)`
          : within === false
            ? `Outside the ${fence} m radius (${formatDistance(distance)} away)`
            : lat === null
              ? 'No location from the device'
              : 'Not verified: property has no location'}
        {accuracy != null ? ` · GPS ±${formatDistance(accuracy)}` : ''}
      </ThemedText>
      {note ? <ThemedText type="small">Reason given: “{note}”</ThemedText> : null}
      {lat !== null && lng !== null ? (
        <Pressable accessibilityRole="link" onPress={() => Linking.openURL(mapsUrl(lat, lng))}>
          <ThemedText type="small" style={{ color: theme.tint }}>
            Where they were · view on map
          </ThemedText>
        </Pressable>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: Spacing.two },
});
