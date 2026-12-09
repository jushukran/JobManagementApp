import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { LocationHelp } from '@/components/location-help';
import { Button, Card, ErrorText, Field, Icon, Notice, type IconName } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatTime } from '@/lib/format';
import { formatDistance, getFix } from '@/lib/location';
import { supabase } from '@/lib/supabase';
import type { ClockResult, JobStatus, TimeEntry } from '@/lib/types';

type Action = { kind: 'in' } | { kind: 'out'; complete: boolean };

type Props = {
  jobId: string;
  jobStatus: JobStatus;
  /** This cleaner's entries for this job, newest first. */
  entries: TimeEntry[];
  onChanged: () => Promise<void>;
};

/** A refusal the cleaner can override by explaining themselves. */
type NeedsNote = { action: Action; message: string };

export function CheckInPanel({ jobId, jobStatus, entries, onChanged }: Props) {
  const theme = useTheme();
  const [busy, setBusy] = useState<Action['kind'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [needsNote, setNeedsNote] = useState<NeedsNote | null>(null);
  const [note, setNote] = useState('');
  const [elsewhereJobId, setElsewhereJobId] = useState<string | null>(null);
  const [locationBlocked, setLocationBlocked] = useState(false);

  const open = entries.find((e) => e.check_out_at === null) ?? null;
  const closed = jobStatus === 'completed' || jobStatus === 'cancelled';

  async function clock(action: Action, withNote?: string) {
    setBusy(action.kind);
    setError(null);
    setInfo(null);
    setElsewhereJobId(null);

    const { fix, error: fixError, blocked } = await getFix();
    setLocationBlocked(!!blocked);
    const args = {
      p_job_id: jobId,
      p_lat: fix?.lat ?? null,
      p_lng: fix?.lng ?? null,
      p_accuracy_m: fix?.accuracy ?? null,
      p_note: withNote ?? null,
    };
    const { data, error } =
      action.kind === 'in'
        ? await supabase.rpc('check_in', args)
        : await supabase.rpc('check_out', { ...args, p_complete: action.complete });
    setBusy(null);

    if (error) {
      console.error(`[clock] check_${action.kind} failed`, error);
      setError(error.message);
      return;
    }

    const result = data as ClockResult;
    const verb = action.kind === 'in' ? 'check in' : 'check out';
    if (result.ok) {
      setNeedsNote(null);
      setNote('');
      setInfo(
        result.within === null
          ? `${action.kind === 'in' ? 'Checked in' : 'Checked out'}. This location couldn't be verified.`
          : `${action.kind === 'in' ? 'Checked in' : 'Checked out'} ${formatDistance(result.distance_m)} from the property.`,
      );
      await onChanged();
      return;
    }

    switch (result.reason) {
      case 'outside_geofence':
        setNeedsNote({
          action,
          message: `You're ${formatDistance(result.distance_m)} from the property (limit ${result.geofence_m} m). Move closer and try again, or say why you need to ${verb} from here.`,
        });
        break;
      case 'no_location':
        setNeedsNote({
          action,
          message: blocked
            ? `If you can't turn location on right now, say why you need to ${verb} without it.`
            : `Couldn't get your location${fixError ? `: ${fixError.replace(/\.$/, '')}` : ''}. Try again, or say why you need to ${verb} without it.`,
        });
        break;
      case 'checked_in_elsewhere':
        setElsewhereJobId(result.job_id);
        setError('You are still checked in at another job. Check out there first.');
        break;
      case 'already_checked_in':
      case 'not_checked_in':
        await onChanged();
        break;
      case 'agreement_required':
        setError('Sign the contractor agreement before checking in. Go back to your job list to read and sign it.');
        break;
      case 'job_closed':
        setError('This job is already closed.');
        await onChanged();
        break;
    }
  }

  const status: { icon: IconName; color: string; bg: string; text: string } = open
    ? { icon: 'timer', color: theme.success, bg: theme.successSoft, text: `On the clock since ${formatTime(open.check_in_at)}` }
    : entries.length > 0
      ? { icon: 'circle-check', color: theme.tint, bg: theme.tintSoft, text: `Checked out at ${formatTime(entries[0].check_out_at!)}` }
      : { icon: 'clock', color: theme.textSecondary, bg: theme.backgroundElement, text: 'Not checked in' };

  return (
    <Card>
      <View style={styles.status}>
        <View style={[styles.statusIcon, { backgroundColor: status.bg }]}>
          <Icon name={status.icon} size={20} color={status.color} />
        </View>
        <View style={styles.flex}>
          <ThemedText type="smallBold" style={styles.statusText}>
            {status.text}
          </ThemedText>
          {!closed && !open ? (
            <ThemedText type="small" themeColor="textSecondary">
              Your location is checked when you check in and out.
            </ThemedText>
          ) : null}
        </View>
      </View>

      {!closed && !open && !needsNote && (
        <Button
          title="Check in"
          icon="map-pin"
          busy={busy === 'in'}
          disabled={busy !== null}
          onPress={() => clock({ kind: 'in' })}
        />
      )}
      {open && !needsNote && (
        <View style={styles.actions}>
          <Button
            title="Check out & complete job"
            icon="circle-check"
            busy={busy === 'out'}
            disabled={busy !== null}
            onPress={() => clock({ kind: 'out', complete: true })}
          />
          <Button
            title="Check out (job not finished)"
            variant="secondary"
            disabled={busy !== null}
            onPress={() => clock({ kind: 'out', complete: false })}
          />
        </View>
      )}

      {needsNote && (
        <View style={styles.actions}>
          {locationBlocked ? (
            <LocationHelp busy={busy !== null} onRetry={() => clock(needsNote.action)} />
          ) : null}
          <Notice tone="warning">{needsNote.message}</Notice>
          {!locationBlocked ? (
            <Button
              title="Try again"
              variant="secondary"
              busy={busy !== null}
              onPress={() => clock(needsNote.action)}
            />
          ) : null}
          <Field label="Reason" value={note} onChangeText={setNote} placeholder="e.g. GPS is wrong inside this building" />
          <Button
            title={needsNote.action.kind === 'in' ? 'Check in anyway' : 'Check out anyway'}
            disabled={!note.trim() || busy !== null}
            onPress={() => clock(needsNote.action, note)}
          />
          <Button
            title="Cancel"
            variant="secondary"
            onPress={() => {
              setNeedsNote(null);
              setNote('');
            }}
          />
          <ThemedText type="small" themeColor="textSecondary">
            The owner sees your reason and the distance on the timesheet.
          </ThemedText>
        </View>
      )}

      {info ? <Notice tone="success">{info}</Notice> : null}
      <ErrorText>{error}</ErrorText>
      {elsewhereJobId ? (
        <Button title="Open that job" variant="secondary" onPress={() => router.push(`/job/${elsewhereJobId}`)} />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  actions: { gap: Spacing.two, marginTop: Spacing.two },
  status: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: Spacing.two },
  statusIcon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  statusText: { fontSize: 16, lineHeight: 22 },
});
