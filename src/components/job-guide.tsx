import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Linking, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { householdArgs, HouseholdFields, householdLines, pickHousehold } from '@/components/household';
import { ThemedText } from '@/components/themed-text';
import { AboveKeyboard, Button, Card, ErrorText, Field, Icon, KeyboardScroll, Notice, type IconName } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { JobListRow } from '@/lib/jobs';
import { ISSUE_OPTIONS, KIND_LABEL } from '@/lib/property-info';
import { formatTime } from '@/lib/format';
import { supabase } from '@/lib/supabase';
import type { IssueKind } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

// ───────────────────────── Directions ─────────────────────────

type MapsApp = 'apple' | 'google' | 'waze';
const MAPS_KEY = 'cleanops.directionsApp';

const MAPS_APPS: { value: MapsApp; label: string }[] = [
  ...(Platform.OS === 'ios' ? [{ value: 'apple' as const, label: 'Apple Maps' }] : []),
  { value: 'google', label: 'Google Maps' },
  { value: 'waze', label: 'Waze' },
];

/** Universal links: each opens the installed app with driving directions, or the website if it isn't installed. */
function directionsUrl(app: MapsApp, address: string) {
  const q = encodeURIComponent(address);
  if (app === 'apple') return `https://maps.apple.com/?daddr=${q}&dirflg=d`;
  if (app === 'waze') return `https://waze.com/ul?q=${q}&navigate=yes`;
  return `https://www.google.com/maps/dir/?api=1&destination=${q}&travelmode=driving`;
}

function open(url: string) {
  Linking.openURL(url).catch((e) => console.error('[guide] could not open', url, e));
}

export function DirectionsButton({ address }: { address: string }) {
  const theme = useTheme();
  const [app, setApp] = useState<MapsApp | null>(null);
  const [choosing, setChoosing] = useState(false);

  useEffect(() => {
    AsyncStorage.getItem(MAPS_KEY)
      .then((v) => {
        if (v && MAPS_APPS.some((m) => m.value === v)) setApp(v as MapsApp);
      })
      .catch((e) => console.error('[guide] reading the maps preference failed', e));
  }, []);

  function choose(next: MapsApp) {
    setApp(next);
    setChoosing(false);
    AsyncStorage.setItem(MAPS_KEY, next).catch((e) => console.error('[guide] saving the maps preference failed', e));
    open(directionsUrl(next, address));
  }

  const label = MAPS_APPS.find((m) => m.value === app)?.label;
  return (
    <View style={styles.gap}>
      <Button
        title={label ? `Directions · ${label}` : 'Directions'}
        icon="navigation"
        onPress={() => (app ? open(directionsUrl(app, address)) : setChoosing(true))}
      />
      {app ? (
        <Pressable accessibilityRole="button" onPress={() => setChoosing(true)} style={styles.center}>
          <ThemedText type="small" style={{ color: theme.tint }}>
            Use a different maps app
          </ThemedText>
        </Pressable>
      ) : null}
      <Sheet visible={choosing} onClose={() => setChoosing(false)} title="Open directions in">
        {MAPS_APPS.map((m) => (
          <Button key={m.value} title={m.label} variant="secondary" onPress={() => choose(m.value)} />
        ))}
      </Sheet>
    </View>
  );
}

// ───────────────────────── Before you go ─────────────────────────

function Line({ icon, tone, children }: { icon: IconName; tone?: 'warning'; children: ReactNode }) {
  const theme = useTheme();
  const color = tone === 'warning' ? theme.warning : theme.textSecondary;
  return (
    <View style={styles.line}>
      <View style={styles.lineIcon}>
        <Icon name={icon} size={16} color={color} />
      </View>
      <ThemedText type="small" style={[styles.flex, tone === 'warning' && { color: theme.warning, fontWeight: 700 }]}>
        {children}
      </ThemedText>
    </View>
  );
}

/** What the cleaner should know before leaving: directions, key, equipment, the arrival guide and calls. */
export function BeforeYouGo({ job, officePhone }: { job: JobListRow; officePhone: string | null }) {
  const p = job.property;
  if (!p) return null;
  const clientPhone = p.client?.phone ?? null;
  return (
    <Card>
      <ThemedText type="smallBold" style={styles.title}>
        Before you go
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {KIND_LABEL[p.kind]} · {p.address}
      </ThemedText>
      <DirectionsButton address={p.address} />
      {householdLines(p).map((l) => (
        <Line key={l.icon} icon={l.icon} tone={l.warn ? 'warning' : undefined}>
          {l.text}
        </Line>
      ))}
      {p.key_required ? <Line icon="key-round" tone="warning">Pick up the key at the office first.</Line> : null}
      <Line icon="wind">
        {p.client_vacuum === true
          ? 'Client has a vacuum.'
          : p.client_vacuum === false
            ? 'Bring the company vacuum.'
            : 'Not sure if they have a vacuum: bring ours.'}
      </Line>
      <Line icon="paint-bucket">
        {p.client_mop === true
          ? 'Client has a mop and bucket.'
          : p.client_mop === false
            ? 'No mop and bucket on site: bring the Swiffer.'
            : 'Not sure about a mop and bucket: bring the Swiffer.'}
      </Line>
      {p.onsite_supplies ? <Line icon="package">Already on site: {p.onsite_supplies}</Line> : null}
      {p.photo_rule === 'none' ? <Line icon="camera-off">No photos at this property.</Line> : null}
      {p.photo_rule === 'required' ? (
        <Line icon="camera" tone="warning">
          Take before and after photos. The job can&apos;t be completed without an after photo.
        </Line>
      ) : null}
      {p.arrival_guide ? (
        <View style={styles.guide}>
          <ThemedText type="smallBold">Getting in</ThemedText>
          <ThemedText type="small">{p.arrival_guide}</ThemedText>
        </View>
      ) : null}
      {p.access_notes ? <Line icon="lock-keyhole">{p.access_notes}</Line> : null}
      <View style={styles.row}>
        {officePhone ? (
          <View style={styles.flex}>
            <Button title="Call office" icon="building-2" variant="secondary" onPress={() => open(`tel:${officePhone}`)} />
          </View>
        ) : null}
        {clientPhone ? (
          <View style={styles.flex}>
            <Button title="Call client" icon="phone" variant="secondary" onPress={() => open(`tel:${clientPhone}`)} />
          </View>
        ) : null}
      </View>
    </Card>
  );
}

/** The client's own words: standing instructions for the property and a note for this visit. */
export function FromTheClient({ job }: { job: JobListRow }) {
  const theme = useTheme();
  const instructions = job.property?.client_instructions;
  if (!instructions && !job.client_note) return null;
  return (
    <View style={[styles.fromClient, { backgroundColor: theme.tintSoft }]}>
      <View style={styles.line}>
        <Icon name="message-square-text" size={18} color={theme.tint} />
        <ThemedText type="smallBold" style={{ color: theme.tint }}>
          From the client
        </ThemedText>
      </View>
      {job.client_note ? (
        <ThemedText type="small">
          <ThemedText type="smallBold">This visit: </ThemedText>
          {job.client_note}
        </ThemedText>
      ) : null}
      {instructions ? <ThemedText type="small">{instructions}</ThemedText> : null}
    </View>
  );
}

// ───────────────────────── Buddy shifts ─────────────────────────

type Teammate = { cleaner_id: string; name: string; on_clock_since: string | null; last_check_out: string | null };

/** Who else is on this job and whether they've arrived (job_team: names and times only). */
export function TeamOnJob({ jobId, me }: { jobId: string; me: string }) {
  const theme = useTheme();
  const { data, error } = useLoad(
    async () => must(await supabase.rpc('job_team', { p_job_id: jobId })) as Teammate[],
    [jobId],
  );
  const others = (data ?? []).filter((t) => t.cleaner_id !== me);
  if (error) return <ErrorText>{error}</ErrorText>;
  if (!data) return null;
  return (
    <Card>
      <View style={styles.line}>
        <Icon name="users" size={18} color={theme.tint} />
        <ThemedText type="smallBold" style={styles.title}>
          Working with
        </ThemedText>
      </View>
      {others.length === 0 ? (
        <ThemedText type="small" themeColor="warning">
          No teammate assigned yet. The office knows this job needs more than one cleaner.
        </ThemedText>
      ) : (
        others.map((t) => (
          <View key={t.cleaner_id} style={styles.line}>
            <View
              style={[
                styles.dot,
                { backgroundColor: t.on_clock_since ? theme.success : t.last_check_out ? theme.textSecondary : theme.warning },
              ]}
            />
            <ThemedText type="small" style={styles.flex}>
              <ThemedText type="smallBold">{t.name}</ThemedText>
              {t.on_clock_since
                ? ` · on the clock since ${formatTime(t.on_clock_since)}`
                : t.last_check_out
                  ? ` · checked out at ${formatTime(t.last_check_out)}`
                  : ' · not checked in yet'}
            </ThemedText>
          </View>
        ))
      )}
      <ThemedText type="small" themeColor="textSecondary">
        The job is completed when the last of you checks out.
      </ThemedText>
    </Card>
  );
}

// ───────────────────────── Client: instructions and visit note ─────────────────────────

/** Lets a client tell the cleaner things; both saves go through RPCs that check it's their property/visit. */
export function ClientNotesEditor({ job, onSaved }: { job: JobListRow; onSaved: () => Promise<void> }) {
  const [instructions, setInstructions] = useState(job.property?.client_instructions ?? '');
  const [visitNote, setVisitNote] = useState(job.client_note ?? '');
  const [household, setHousehold] = useState(() => pickHousehold(job.property!));
  const [busy, setBusy] = useState<'instructions' | 'note' | 'household' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const canNote = job.status === 'scheduled';

  async function save(which: 'instructions' | 'note' | 'household') {
    setBusy(which);
    setError(null);
    setSaved(null);
    const { error } =
      which === 'instructions'
        ? await supabase.rpc('set_property_instructions', { p_property_id: job.property!.id, p_text: instructions })
        : which === 'household'
          ? await supabase.rpc('set_property_household', { p_property_id: job.property!.id, ...householdArgs(household) })
          : await supabase.rpc('set_job_client_note', { p_job_id: job.id, p_text: visitNote });
    setBusy(null);
    if (error) {
      console.error(`[guide] saving client ${which} failed`, error);
      setError(error.message);
      return;
    }
    setSaved(which === 'instructions' ? 'Instructions saved.' : which === 'household' ? 'Pets and children saved.' : 'Note saved.');
    await onSaved();
  }

  if (!job.property) return null;
  return (
    <Card>
      <ThemedText type="smallBold" style={styles.title}>
        Tell your cleaner
      </ThemedText>
      <Field
        label={`Instructions for ${job.property.label}`}
        value={instructions}
        onChangeText={setInstructions}
        multiline
        placeholder="e.g. Cat stays inside. Skip the office. Use the side door."
        hint="Shown to your cleaner on every visit to this property."
      />
      <Button
        title="Save instructions"
        variant="secondary"
        busy={busy === 'instructions'}
        disabled={busy !== null || instructions === (job.property.client_instructions ?? '')}
        onPress={() => save('instructions')}
      />
      <ThemedText type="smallBold">Pets and children</ThemedText>
      <HouseholdFields value={household} onChange={setHousehold} />
      <Button
        title="Save pets and children"
        variant="secondary"
        busy={busy === 'household'}
        disabled={busy !== null}
        onPress={() => save('household')}
      />
      {canNote ? (
        <>
          <Field
            label="Note for this visit"
            value={visitNote}
            onChangeText={setVisitNote}
            multiline
            placeholder="e.g. Guests arrive at 3 p.m. Please change all linens."
            hint="Only for this cleaning. You can change it until the visit starts."
          />
          <Button
            title="Save note"
            variant="secondary"
            busy={busy === 'note'}
            disabled={busy !== null || visitNote === (job.client_note ?? '')}
            onPress={() => save('note')}
          />
        </>
      ) : null}
      {saved ? <Notice tone="success">{saved}</Notice> : null}
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

// ───────────────────────── Report a problem ─────────────────────────

export function ReportProblem({ jobId }: { jobId: string }) {
  const theme = useTheme();
  const [open_, setOpen] = useState(false);
  const [kind, setKind] = useState<IssueKind | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  function close() {
    setOpen(false);
    setKind(null);
    setNote('');
    setError(null);
  }

  async function send() {
    if (!kind) return;
    setBusy(true);
    setError(null);
    const { error } = await supabase.rpc('report_issue', { p_job_id: jobId, p_kind: kind, p_note: note });
    setBusy(false);
    if (error) {
      console.error('[guide] report_issue failed', error);
      setError(error.message);
      return;
    }
    setSent(true);
    close();
  }

  return (
    <View style={styles.gap}>
      {sent ? <Notice tone="success">Sent to the office. They&apos;ll follow up.</Notice> : null}
      <Button title="Report a problem" icon="triangle-alert" variant="secondary" onPress={() => setOpen(true)} />
      <Sheet visible={open_} onClose={close} title="What's the problem?">
        {ISSUE_OPTIONS.map((o) => {
          const selected = kind === o.value;
          return (
            <Pressable
              key={o.value}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              aria-checked={selected}
              onPress={() => setKind(o.value)}
              style={[
                styles.choice,
                { borderColor: selected ? theme.tint : theme.border, backgroundColor: selected ? theme.tintSoft : theme.surface },
              ]}>
              <ThemedText type={selected ? 'smallBold' : 'small'}>{o.label}</ThemedText>
            </Pressable>
          );
        })}
        <AboveKeyboard gap={Spacing.two}>
          <Field label="Details (optional)" value={note} onChangeText={setNote} placeholder="A few words" />
          <ErrorText>{error}</ErrorText>
          <Button title="Send to office" icon="send" disabled={!kind} busy={busy} onPress={send} />
        </AboveKeyboard>
      </Sheet>
    </View>
  );
}

// ───────────────────────── Bottom sheet ─────────────────────────

/** As tall as its content, but never up to the clock: a strip to tap stays free above it, and the part under the title scrolls. */
function Sheet({
  visible,
  onClose,
  title,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal transparent visible={visible} animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.overlay, { paddingTop: insets.top + Spacing.five, backgroundColor: `rgba(${theme.shade}, 0.4)` }]}>
        {/* Behind the sheet, never around it: a pressable hides everything inside it from screen readers. */}
        <Pressable accessibilityRole="button" accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: theme.surface }]}>
          <View style={[styles.grabber, { backgroundColor: theme.border }]} />
          <ThemedText type="smallBold" style={styles.title}>
            {title}
          </ThemedText>
          <KeyboardScroll style={styles.sheetScroll} contentContainerStyle={styles.sheetContent} alwaysBounceVertical={false}>
            {children}
            <Button title="Cancel" variant="secondary" onPress={onClose} />
          </KeyboardScroll>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  gap: { gap: Spacing.two },
  center: { alignSelf: 'center', paddingVertical: 2 },
  row: { flexDirection: 'row', gap: Spacing.two, marginTop: Spacing.one },
  title: { fontSize: 16, lineHeight: 22 },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  lineIcon: { paddingTop: 2 },
  guide: { gap: 2, marginTop: Spacing.one },
  fromClient: { borderRadius: Radius.md, padding: 14, gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 6 },
  choice: { borderWidth: 1.5, borderRadius: 14, padding: 14 },
  overlay: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: Spacing.four,
    paddingBottom: 0,
    gap: Spacing.two,
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
    flexShrink: 1,
  },
  sheetScroll: { flexGrow: 0, flexShrink: 1 },
  sheetContent: { gap: Spacing.two, paddingBottom: Spacing.five },
  grabber: { width: 40, height: 5, borderRadius: 3, alignSelf: 'center', marginBottom: Spacing.two },
});
