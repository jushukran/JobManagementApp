import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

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
type NeedsNote = { action: Action; kind: 'no_location' | 'outside_geofence'; message: string };

const OTHER = 'Other';

/** Preset reasons, so cleaners tap instead of type; the chosen label is stored as the entry's note. */
function reasonsFor(n: NeedsNote): string[] {
  if (n.kind === 'no_location') {
    return ['GPS not working on my phone', 'Weak signal indoors', 'Phone location is turned off'];
  }
  return n.action.kind === 'in'
    ? ['Parked nearby, walking in', 'Map pin for this address is wrong', 'Large property or building', 'GPS is inaccurate here']
    : ['Already left the property', 'Map pin for this address is wrong', 'GPS is inaccurate here'];
}

export function CheckInPanel({ jobId, jobStatus, entries, onChanged }: Props) {
  const theme = useTheme();
  const [busy, setBusy] = useState<Action['kind'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [needsNote, setNeedsNote] = useState<NeedsNote | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [other, setOther] = useState('');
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
      setChoice(null);
      setOther('');
      const where =
        result.within === null
          ? `${action.kind === 'in' ? 'Checked in' : 'Checked out'}. This location couldn't be verified.`
          : `${action.kind === 'in' ? 'Checked in' : 'Checked out'} ${formatDistance(result.distance_m)} from the property.`;
      setInfo(
        result.waiting_for
          ? `${where} The job will be completed when ${result.waiting_for} checks out.`
          : where,
      );
      await onChanged();
      return;
    }

    switch (result.reason) {
      case 'outside_geofence':
        setNeedsNote({
          action,
          kind: 'outside_geofence',
          message: `You're ${formatDistance(result.distance_m)} from the property (limit ${result.geofence_m} m). Move closer and try again, or pick why you need to ${verb} from here.`,
        });
        break;
      case 'no_location':
        setNeedsNote({
          action,
          kind: 'no_location',
          message: blocked
            ? `If you can't turn location on right now, pick why you need to ${verb} without it.`
            : `Couldn't get your location${fixError ? `: ${fixError.replace(/\.$/, '')}` : ''}. Try again, or pick why you need to ${verb} without it.`,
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
      case 'after_photo_required':
        setError(
          'This property needs an After photo before the job can be completed. Add one below, or check out without completing.',
        );
        break;
      case 'job_closed':
        setError('This job is already closed.');
        await onChanged();
        break;
    }
  }

  const note = choice === OTHER ? other.trim() : (choice ?? '');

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
          <ThemedText type="smallBold">Reason</ThemedText>
          <View accessibilityRole="radiogroup" style={styles.choices}>
            {[...reasonsFor(needsNote), OTHER].map((r) => {
              const selected = choice === r;
              return (
                <Pressable
                  key={r}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  aria-checked={selected}
                  onPress={() => setChoice(r)}
                  style={[
                    styles.choice,
                    { borderColor: selected ? theme.tint : theme.border, backgroundColor: selected ? theme.tintSoft : theme.surface },
                  ]}>
                  <View style={[styles.radio, { borderColor: selected ? theme.tint : theme.textSecondary }]}>
                    {selected ? <View style={[styles.radioDot, { backgroundColor: theme.tint }]} /> : null}
                  </View>
                  <ThemedText type={selected ? 'smallBold' : 'small'} style={styles.flex}>
                    {r}
                  </ThemedText>
                </Pressable>
              );
            })}
          </View>
          {choice === OTHER ? (
            <Field label="Other reason" value={other} onChangeText={setOther} placeholder="A few words" autoFocus />
          ) : null}
          <Button
            title={needsNote.action.kind === 'in' ? 'Check in anyway' : 'Check out anyway'}
            disabled={!note || busy !== null}
            busy={busy !== null}
            onPress={() => clock(needsNote.action, note)}
          />
          <Button
            title="Cancel"
            variant="secondary"
            onPress={() => {
              setNeedsNote(null);
              setChoice(null);
              setOther('');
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
  choices: { gap: 8 },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1.5, borderRadius: 14, padding: 14 },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 10, height: 10, borderRadius: 5 },
});
