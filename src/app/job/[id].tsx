import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';

import { ChangeRequest } from '@/components/booking/change-request';
import { CheckInPanel } from '@/components/check-in-panel';
import { petWarnings } from '@/components/household';
import { BeforeYouGo, ClientNotesEditor, FromTheClient, ReportProblem, TeamOnJob } from '@/components/job-guide';
import { CLEANERS_NEEDED } from '@/components/owner/job-options';
import { JobTimesEditor } from '@/components/owner/job-times-editor';
import { JobChat } from '@/components/job-chat';
import { JobPhotos } from '@/components/job-photos';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chips, Empty, ErrorText, Field, Heading, Icon, Loading, Notice, Screen, StatusBadge, type IconName } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import { formatDay, formatRange, formatTime } from '@/lib/format';
import { signedPhotoUrls } from '@/lib/photos';
import { displayName, JOB_LIST_SELECT, withCleanerClients, type JobListRow } from '@/lib/jobs';
import { entryFlags } from '@/lib/timesheet';
import { centsToInput, formatMoney, parseMoney } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import type { ChecklistTemplate, JobChecklistItem, JobPhoto, JobStatus, Profile, TimeEntry } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Detail = {
  job: JobListRow;
  items: JobChecklistItem[];
  cleaners: Pick<Profile, 'id' | 'full_name' | 'email' | 'ok_with_dogs' | 'ok_with_cats'>[];
  templates: ChecklistTemplate[];
  entries: (TimeEntry & { cleaner: Pick<Profile, 'id' | 'full_name' | 'email'> | null })[];
  photos: JobPhoto[];
  photoUrls: Record<string, string>;
  officePhone: string | null;
};

export default function JobDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { profile } = useAuth();
  const theme = useTheme();
  const isOwner = profile?.role === 'owner';
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [newItem, setNewItem] = useState('');
  const [price, setPrice] = useState<string | null>(null);

  const { data, error, loading, reload } = useLoad<Detail>(async () => {
    const [job, items, cleaners, templates, entries, photos, settings] = await Promise.all([
      supabase.from('jobs').select(JOB_LIST_SELECT).eq('id', id).single(),
      supabase.from('job_checklist_items').select('*').eq('job_id', id).order('position'),
      isOwner
        ? supabase
            .from('org_people')
            .select('id, full_name, email, ok_with_dogs, ok_with_cats')
            .eq('role', 'cleaner')
            .is('deactivated_at', null)
            .order('full_name')
        : Promise.resolve({ data: [], error: null }),
      isOwner
        ? supabase.from('checklist_templates').select('*').order('name')
        : Promise.resolve({ data: [], error: null }),
      // RLS: owner sees every cleaner's time, a cleaner only their own, a client none.
      profile?.role === 'client'
        ? Promise.resolve({ data: [], error: null })
        : supabase
            .from('time_entries')
            .select('*, cleaner:profiles!time_entries_cleaner_id_fkey(id, full_name, email)')
            .eq('job_id', id)
            .order('check_in_at', { ascending: false }),
      supabase.from('job_photos').select('*').eq('job_id', id).order('created_at'),
      supabase.from('business_settings').select('phone').maybeSingle(),
    ]);
    const photoRows = must(photos) as JobPhoto[];
    return {
      job: (await withCleanerClients([must(job) as unknown as JobListRow]))[0],
      items: must(items) as JobChecklistItem[],
      cleaners: must(cleaners) as Detail['cleaners'],
      templates: must(templates) as ChecklistTemplate[],
      entries: must(entries) as Detail['entries'],
      photos: photoRows,
      photoUrls: await signedPhotoUrls(photoRows.map((p) => p.storage_path)),
      officePhone: (must(settings) as { phone: string | null } | null)?.phone ?? null,
    };
  }, [id, isOwner, profile?.role]);

  // Every action reports its own failure and reloads, so the screen always reflects the database.
  async function run(label: string, fn: () => PromiseLike<{ error: { message: string } | null }>) {
    setBusy(label);
    setActionError(null);
    const { error } = await fn();
    if (error) {
      console.error(`[job] ${label} failed`, error);
      setActionError(error.message);
    }
    await reload();
    setBusy(null);
  }

  if (!data) {
    return (
      <Screen>
        {loading ? <Loading /> : <ErrorText>{error ?? 'Job not found.'}</ErrorText>}
      </Screen>
    );
  }

  const { job, items } = data;
  const assignedIds = new Set(job.job_assignments.map((a) => a.cleaner?.id).filter(Boolean));
  const isCleaner = profile?.role === 'cleaner';
  const canWork = isOwner || (isCleaner && assignedIds.has(profile!.id));
  const photoRule = job.property?.photo_rule ?? 'none';
  const canTick = canWork && job.status !== 'cancelled';
  const doneCount = items.filter((i) => i.done).length;
  const address = job.property?.address;

  const setStatus = (status: JobStatus) =>
    run(status, () => supabase.rpc('set_job_status', { p_job_id: job.id, p_status: status }));

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Stack.Screen options={{ title: job.property?.client?.name ?? job.title }} />

      <Card>
        <View style={styles.row}>
          <ThemedText type="small" themeColor="textSecondary">
            {formatDay(job.scheduled_start)}
          </ThemedText>
          <StatusBadge status={job.status} />
        </View>
        <ThemedText type="subtitle">{formatRange(job.scheduled_start, job.scheduled_end)}</ThemedText>
        <ThemedText themeColor="textSecondary">{job.title}</ThemedText>
        {isOwner && (job.status === 'scheduled' || job.status === 'in_progress') ? (
          <JobTimesEditor key={`${job.scheduled_start}|${job.scheduled_end}`} job={job} onSaved={reload} />
        ) : null}
      </Card>

      <ErrorText>{error ?? actionError}</ErrorText>

      {profile?.role === 'client' && job.status === 'scheduled' && new Date(job.scheduled_start) > new Date() && (
        <ChangeRequest jobId={job.id} />
      )}

      {isCleaner && canWork ? <BeforeYouGo job={job} officePhone={data.officePhone} /> : null}
      {isCleaner && canWork && job.cleaners_needed > 1 ? <TeamOnJob jobId={job.id} me={profile!.id} /> : null}
      {isCleaner || isOwner ? <FromTheClient job={job} /> : null}
      {(isOwner || (isCleaner && canWork)) && job.property ? (
        <Button
          title="Previous visits"
          icon="history"
          variant="secondary"
          onPress={() => router.push(`/visits/${job.property!.id}`)}
        />
      ) : null}
      {profile?.role === 'client' ? <ClientNotesEditor job={job} onSaved={reload} /> : null}
      {isOwner || canWork || profile?.role === 'client' ? (
        <JobChat
          jobId={job.id}
          role={isOwner ? 'owner' : isCleaner ? 'cleaner' : 'client'}
          live={job.status === 'scheduled' || job.status === 'in_progress'}
        />
      ) : null}

      {!isOwner && canWork && (
        <CheckInPanel jobId={job.id} jobStatus={job.status} entries={data.entries} onChanged={reload} />
      )}

      {isOwner && (
        <View style={styles.actions}>
          {job.status === 'scheduled' && (
            <Button title="Start job" busy={busy === 'in_progress'} onPress={() => setStatus('in_progress')} />
          )}
          {job.status === 'in_progress' && (
            <Button
              title={doneCount < items.length ? `Complete job (${items.length - doneCount} items left)` : 'Complete job'}
              busy={busy === 'completed'}
              onPress={() => setStatus('completed')}
            />
          )}
          {isOwner && (job.status === 'completed' || job.status === 'cancelled') && (
            <Button title="Reopen" variant="secondary" busy={busy === 'scheduled'} onPress={() => setStatus('scheduled')} />
          )}
          {isOwner && job.status !== 'cancelled' && job.status !== 'completed' && (
            <Button title="Cancel job" variant="danger" busy={busy === 'cancelled'} onPress={() => setStatus('cancelled')} />
          )}
        </View>
      )}

      {!isCleaner ? <Heading>Where</Heading> : null}
      {!isCleaner ? (
      <Card>
        <ThemedText type="smallBold" style={styles.clientName}>
          {job.property?.client?.name}
        </ThemedText>
        {address ? (
          <InfoRow
            icon="map-pin"
            link
            onPress={() => Linking.openURL(`https://maps.google.com/?q=${encodeURIComponent(address)}`)}>
            {address}
          </InfoRow>
        ) : null}
        {job.property?.client?.phone ? (
          <InfoRow icon="phone" link onPress={() => Linking.openURL(`tel:${job.property?.client?.phone}`)}>
            {job.property.client.phone}
          </InfoRow>
        ) : null}
        {job.property?.access_notes ? <InfoRow icon="key-round">Access: {job.property.access_notes}</InfoRow> : null}
        {job.notes ? <InfoRow icon="sticky-note">Notes: {job.notes}</InfoRow> : null}
      </Card>
      ) : null}
      {isCleaner && job.notes ? <Notice tone="info">From the office: {job.notes}</Notice> : null}

      {isOwner && (
        <View style={styles.addRow}>
          <View style={styles.flex}>
            <Field
              label="Price before tax ($)"
              value={price ?? centsToInput(job.price_cents)}
              onChangeText={setPrice}
              keyboardType="decimal-pad"
              placeholder="not set"
              hint={job.price_cents == null ? 'Unpriced jobs are invoiced at $0 until you set this.' : `Currently ${formatMoney(job.price_cents)}`}
            />
          </View>
          <Button
            title="Save"
            variant="secondary"
            disabled={price === null || (price.trim() !== '' && parseMoney(price) === null)}
            busy={busy === 'price'}
            onPress={() =>
              run('price', async () => {
                const res = await supabase
                  .from('jobs')
                  .update({ price_cents: price!.trim() === '' ? null : parseMoney(price!) })
                  .eq('id', job.id);
                if (!res.error) setPrice(null);
                return res;
              })
            }
          />
        </View>
      )}

      <Heading>
        Checklist{items.length ? ` · ${doneCount}/${items.length}` : ''}
      </Heading>
      {items.length > 0 ? (
        <View style={[styles.progress, { backgroundColor: theme.backgroundElement }]}>
          <View
            style={[
              styles.progressFill,
              { backgroundColor: theme.success, width: `${Math.round((doneCount / items.length) * 100)}%` },
            ]}
          />
        </View>
      ) : null}
      {items.length === 0 ? <Empty icon="list-checks">No checklist for this job.</Empty> : null}
      {items.map((item) => (
        <Pressable
          key={item.id}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: item.done, disabled: !canTick }}
          aria-checked={item.done}
          disabled={!canTick || busy !== null}
          onPress={() =>
            run(`item:${item.id}`, () =>
              supabase.rpc('set_checklist_item', { p_item_id: item.id, p_done: !item.done }),
            )
          }
          style={({ pressed }) => [
            styles.item,
            { backgroundColor: theme.surface, borderColor: theme.border, opacity: pressed ? 0.8 : 1 },
          ]}>
          <View
            style={[
              styles.box,
              { borderColor: item.done ? theme.success : theme.border },
              item.done && { backgroundColor: theme.success },
            ]}>
            {item.done ? <Icon name="check" size={16} color="#FFFFFF" /> : null}
          </View>
          <ThemedText style={[styles.flex, item.done && { color: theme.textSecondary, textDecorationLine: 'line-through' }]}>
            {item.label}
          </ThemedText>
        </Pressable>
      ))}

      {isOwner && (
        <>
          <View style={styles.addRow}>
            <View style={styles.flex}>
              <Field label="Add checklist item" value={newItem} onChangeText={setNewItem} placeholder="e.g. Inside fridge" />
            </View>
            <Button
              title="Add"
              variant="secondary"
              disabled={!newItem.trim()}
              busy={busy === 'add-item'}
              onPress={() =>
                run('add-item', async () => {
                  const res = await supabase.from('job_checklist_items').insert({
                    job_id: job.id,
                    label: newItem.trim(),
                    position: (items.at(-1)?.position ?? 0) + 1,
                  });
                  if (!res.error) setNewItem('');
                  return res;
                })
              }
            />
          </View>
          {data.templates.length > 0 && (
            <>
              <ThemedText type="small" themeColor="textSecondary">
                Add items from a template
              </ThemedText>
              <Chips
                options={data.templates.map((t) => ({ value: t.id, label: t.name }))}
                value={null}
                onChange={(templateId) =>
                  run('template', () =>
                    supabase.rpc('apply_checklist_template', { p_job_id: job.id, p_template_id: templateId }),
                  )
                }
              />
            </>
          )}

          <Heading>Cleaners · {assignedIds.size} of {job.cleaners_needed}</Heading>
          <Chips
            options={CLEANERS_NEEDED}
            value={job.cleaners_needed}
            onChange={(n) =>
              run('needed', () => supabase.from('jobs').update({ cleaners_needed: n }).eq('id', job.id))
            }
          />
          {data.cleaners.length === 0 ? (
            <Empty icon="users">No cleaners yet. Give someone the cleaner role from the Team tab.</Empty>
          ) : (
            <View style={styles.chips}>
              {data.cleaners.map((c) => {
                const on = assignedIds.has(c.id);
                return (
                  <Chips
                    key={c.id}
                    options={[{ value: c.id, label: `${on ? '✓ ' : ''}${displayName(c)}` }]}
                    value={on ? c.id : null}
                    onChange={() =>
                      run(`assign:${c.id}`, () =>
                        on
                          ? supabase.from('job_assignments').delete().match({ job_id: job.id, cleaner_id: c.id })
                          : supabase.from('job_assignments').insert({ job_id: job.id, cleaner_id: c.id }),
                      )
                    }
                  />
                );
              })}
            </View>
          )}
          {petWarnings(
            data.cleaners.filter((c) => assignedIds.has(c.id)).map((c) => ({ ...c, name: displayName(c) })),
            job.property,
          ).map((w) => (
            <Notice key={w} tone="warning">
              {w}
            </Notice>
          ))}

          <Heading
            right={
              <Button
                title="Add time"
                variant="secondary"
                icon="plus"
                onPress={() => router.push(`/owner/time-entries/new?jobId=${job.id}`)}
              />
            }>
            Time on this job
          </Heading>
          {data.entries.length === 0 ? <Empty icon="clock">Nobody has checked in yet.</Empty> : null}
          {data.entries.map((e) => (
            <Card key={e.id} onPress={() => router.push(`/owner/time-entries/${e.id}`)}>
              <ThemedText>{displayName(e.cleaner)}</ThemedText>
              <ThemedText type="small">
                {formatTime(e.check_in_at)} – {e.check_out_at ? formatTime(e.check_out_at) : 'on the clock'}
              </ThemedText>
              {entryFlags(e).map((flag) => (
                <ThemedText key={flag} type="small" themeColor="warning">
                  {flag}
                </ThemedText>
              ))}
            </Card>
          ))}
        </>
      )}

      {profile && (
        <JobPhotos
          jobId={job.id}
          photos={data.photos}
          urls={data.photoUrls}
          canAdd={canWork && job.status !== 'cancelled' && (isOwner || photoRule !== 'none')}
          userId={profile.id}
          isOwner={isOwner}
          onChanged={reload}
        />
      )}
      {isCleaner && canWork ? <ReportProblem jobId={job.id} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  actions: { gap: Spacing.two },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
  },
  box: { width: 26, height: 26, borderRadius: 8, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  clientName: { fontSize: 16, lineHeight: 22 },
  progress: { height: 6, borderRadius: 3, overflow: 'hidden' },
  progressFill: { height: 6, borderRadius: 3 },
  info: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  infoIcon: { paddingTop: 2 },
  addRow: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.two },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
});

function InfoRow({
  icon,
  link,
  onPress,
  children,
}: {
  icon: IconName;
  link?: boolean;
  onPress?: () => void;
  children: ReactNode;
}) {
  const theme = useTheme();
  const body = (
    <View style={styles.info}>
      <View style={styles.infoIcon}>
        <Icon name={icon} size={16} color={link ? theme.tint : theme.textSecondary} />
      </View>
      <ThemedText type="small" style={[styles.flex, { color: link ? theme.tint : theme.text }]}>
        {children}
      </ThemedText>
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable accessibilityRole="link" onPress={onPress}>
      {body}
    </Pressable>
  );
}
