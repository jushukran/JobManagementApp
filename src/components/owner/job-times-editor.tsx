import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, ErrorText, Field } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { localDateKey, parseLocalDateTime } from '@/lib/format';
import { supabase } from '@/lib/supabase';

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** Owner moves a visit (device local time, like new one-off jobs). Moved visits survive later schedule edits. */
export function JobTimesEditor({
  job,
  onSaved,
}: {
  job: { id: string; scheduled_start: string; scheduled_end: string; recurrence_id: string | null };
  onSaved: () => void;
}) {
  const start = new Date(job.scheduled_start);
  const end = new Date(job.scheduled_end);
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(localDateKey(start));
  const [from, setFrom] = useState(hhmm(start));
  const [to, setTo] = useState(hhmm(end));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return <Button title="Change time" icon="clock" variant="secondary" onPress={() => setOpen(true)} />;

  const newStart = parseLocalDateTime(date, from);
  const newEnd = parseLocalDateTime(date, to);
  const problem =
    !newStart || !newEnd
      ? 'Use YYYY-MM-DD and HH:MM (24-hour).'
      : newEnd <= newStart
        ? 'The end must be after the start, on the same day.'
        : null;

  async function save() {
    if (!newStart || !newEnd) return;
    setBusy(true);
    setError(null);
    const { error } = await supabase.rpc('set_job_times', {
      p_job_id: job.id,
      p_start: newStart.toISOString(),
      p_end: newEnd.toISOString(),
    });
    setBusy(false);
    if (error) {
      console.error('[job] set_job_times failed', error);
      setError(error.message);
      return;
    }
    setOpen(false);
    onSaved();
  }

  return (
    <View style={styles.box}>
      <Field label="Date" value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" autoCapitalize="none" />
      <View style={styles.row}>
        <View style={styles.flex}>
          <Field label="Start" value={from} onChangeText={setFrom} placeholder="HH:MM" autoCapitalize="none" />
        </View>
        <View style={styles.flex}>
          <Field label="End" value={to} onChangeText={setTo} placeholder="HH:MM" autoCapitalize="none" />
        </View>
      </View>
      {job.recurrence_id ? (
        <ThemedText type="small" themeColor="textSecondary">
          Only this visit moves. Later edits to its schedule leave it where you put it.
        </ThemedText>
      ) : null}
      <ErrorText>{problem ?? error}</ErrorText>
      <View style={styles.row}>
        <View style={styles.flex}>
          <Button title="Save time" disabled={!!problem} busy={busy} onPress={save} />
        </View>
        <View style={styles.flex}>
          <Button title="Cancel" variant="secondary" disabled={busy} onPress={() => setOpen(false)} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: Spacing.two },
  row: { flexDirection: 'row', gap: Spacing.two },
  flex: { flex: 1 },
});
