import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chips, ErrorText, Field, Heading, Loading, Notice, Screen } from '@/components/ui';
import { useUnsavedGuard } from '@/components/unsaved-guard';
import { Spacing } from '@/constants/theme';
import { formatDay, formatTime, localDateKey, parseLocalDateTime } from '@/lib/format';
import { displayName } from '@/lib/jobs';
import { supabase } from '@/lib/supabase';
import { formatHours } from '@/lib/timesheet';
import type { Job, Profile } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type JobRow = Pick<Job, 'id' | 'title' | 'scheduled_start' | 'scheduled_end'> & {
  job_assignments: { cleaner: Pick<Profile, 'id' | 'full_name' | 'email'> | null }[];
};

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** Owner records time a cleaner worked without checking in. add_time_entry enforces every rule shown here. */
export default function AddTimeEntry() {
  const { jobId } = useLocalSearchParams<{ jobId: string }>();
  const [cleanerId, setCleanerId] = useState<string | null>(null);
  const [inDate, setInDate] = useState('');
  const [inTime, setInTime] = useState('');
  const [outDate, setOutDate] = useState('');
  const [outTime, setOutTime] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data, error: loadError, loading } = useLoad(async () => {
    const job = must(
      await supabase
        .from('jobs')
        .select('id, title, scheduled_start, scheduled_end, job_assignments(cleaner:profiles(id, full_name, email))')
        .eq('id', jobId)
        .single(),
    ) as unknown as JobRow;
    const start = new Date(job.scheduled_start);
    const end = new Date(job.scheduled_end);
    setInDate(localDateKey(start));
    setInTime(hhmm(start));
    setOutDate(localDateKey(end));
    setOutTime(hhmm(end));
    const assigned = job.job_assignments.map((a) => a.cleaner).filter((c) => c !== null);
    if (assigned.length === 1) setCleanerId(assigned[0].id);
    return { job, assigned };
  }, [jobId]);
  const guard = useUnsavedGuard([cleanerId, inDate, inTime, outDate, outTime, reason], !!data);

  const inAt = parseLocalDateTime(inDate, inTime);
  const outAt = parseLocalDateTime(outDate, outTime);
  const orderInvalid = inAt && outAt && outAt <= inAt;
  const future = outAt && outAt > new Date();
  const minutes = inAt && outAt && !orderInvalid ? Math.round((outAt.getTime() - inAt.getTime()) / 60_000) : null;
  const canSave = !!cleanerId && !!inAt && !!outAt && !orderInvalid && !future && reason.trim() !== '';

  async function save() {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    const { error } = await supabase.rpc('add_time_entry', {
      p_job_id: jobId,
      p_cleaner_id: cleanerId,
      p_check_in: inAt!.toISOString(),
      p_check_out: outAt!.toISOString(),
      p_reason: reason,
    });
    setBusy(false);
    if (error) {
      console.error('[time-entry] add failed', error);
      setError(error.message);
      return;
    }
    guard.leave(() => router.back());
  }

  if (!data) {
    return <Screen>{loading ? <Loading /> : <ErrorText>{loadError ?? 'Job not found.'}</ErrorText>}</Screen>;
  }

  const { job, assigned } = data;

  return (
    <Screen>
      <Card>
        <ThemedText>{job.title}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Scheduled {formatDay(job.scheduled_start)} · {formatTime(job.scheduled_start)} – {formatTime(job.scheduled_end)}
        </ThemedText>
      </Card>
      <ThemedText type="small" themeColor="textSecondary">
        For work done without a check-in. The entry has no GPS record and is marked as added by you on the timesheet.
      </ThemedText>

      <Heading>Cleaner</Heading>
      {assigned.length === 0 ? (
        <Notice tone="warning">Assign a cleaner to this job first.</Notice>
      ) : (
        <Chips
          options={assigned.map((c) => ({ value: c.id, label: displayName(c) }))}
          value={cleanerId}
          onChange={setCleanerId}
        />
      )}

      <Heading>Times</Heading>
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
          <Field label="Out time" value={outTime} onChangeText={setOutTime} placeholder="HH:MM" autoCapitalize="none" />
        </View>
      </View>
      {!inAt || !outAt ? <ErrorText>Use YYYY-MM-DD and 24-hour HH:MM.</ErrorText> : null}
      {orderInvalid ? <ErrorText>Check-out must be after check-in.</ErrorText> : null}
      {future ? <ErrorText>Time can only be added for work already done.</ErrorText> : null}
      {minutes !== null ? (
        <ThemedText type="small" themeColor="textSecondary">
          {formatHours(minutes)}
        </ThemedText>
      ) : null}

      <Field
        label="Reason"
        value={reason}
        onChangeText={setReason}
        placeholder="e.g. phone died, forgot to check in"
        hint="Shown on the timesheet and to the cleaner."
      />
      <ErrorText>{error}</ErrorText>
      <Button title="Add time" disabled={!canSave} busy={busy} onPress={save} />
      {guard.prompt}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: Spacing.two },
});
