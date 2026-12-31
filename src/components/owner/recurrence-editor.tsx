import { router } from 'expo-router';
import { useState } from 'react';

import { CLEANERS_NEEDED, DURATIONS, fetchJobOptions } from '@/components/owner/job-options';
import { ThemedText } from '@/components/themed-text';
import { Button, Chips, ConfirmButton, Empty, ErrorText, Field, Heading, Loading, Notice, Screen } from '@/components/ui';
import { useUnsavedGuard } from '@/components/unsaved-guard';
import { addDays, isValidDate, isValidTime, localDateKey, startOfToday, WEEKDAYS } from '@/lib/format';
import { centsToInput, parseMoney } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import type { Recurrence, RecurrenceFreq } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

const FREQS = [
  { value: 'weekly', label: 'Weekly' },
  { value: 'biweekly', label: 'Every 2 weeks' },
  { value: 'monthly', label: 'Monthly' },
] as const;

/** Keep in step with GENERATE_WEEKS on the schedule tab. */
const GENERATE_DAYS = 56;

/** What update_recurrence / set_recurrence_active / delete_recurrence did to the calendar. */
type JobChange = { removed: number; kept: number; added?: number };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function describeChange(c: JobChange) {
  const parts: string[] = [];
  if (c.removed) parts.push(`${plural(c.removed, 'upcoming visit')} removed`);
  if (c.added) parts.push(`${plural(c.added, 'visit')} added`);
  if (c.kept) {
    parts.push(
      `${plural(c.kept, 'upcoming visit')} kept as ${c.kept === 1 ? 'it was' : 'they were'} (moved, assigned by hand, ` +
        'or with a client note, chat, photos or time); change or cancel those on the job page',
    );
  }
  return parts.length ? `${parts.join('; ')}.` : 'No upcoming visits changed.';
}

export type RecurrencePrefill = {
  propertyId: string;
  requestId?: string;
  freq?: RecurrenceFreq;
  startDate?: string;
  time?: string;
  title?: string;
};

/** New schedule (prefill) or an existing one (editId). */
export function RecurrenceEditor({ prefill, editId }: { prefill?: RecurrencePrefill; editId?: string }) {
  const requestedStart = prefill?.startDate && isValidDate(prefill.startDate) ? prefill.startDate : null;
  const [title, setTitle] = useState(prefill?.title || 'Standard clean');
  const [freq, setFreq] = useState<RecurrenceFreq>(prefill?.freq ?? 'weekly');
  const [weekday, setWeekday] = useState<number>(
    requestedStart ? new Date(`${requestedStart}T12:00:00`).getDay() : new Date().getDay(),
  );
  const [dayOfMonth, setDayOfMonth] = useState('1');
  const [startDate, setStartDate] = useState(requestedStart ?? localDateKey(new Date()));
  const [endDate, setEndDate] = useState('');
  const [time, setTime] = useState(prefill?.time || '09:00');
  const [savedId, setSavedId] = useState<string | null>(null);
  const [duration, setDuration] = useState<number>(120);
  const [cleanerId, setCleanerId] = useState<string | null>(null);
  const [buddyId, setBuddyId] = useState<string | null>(null);
  const [needed, setNeeded] = useState<number>(1);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [price, setPrice] = useState('');
  const [busy, setBusy] = useState<'save' | 'pause' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const options = useLoad(fetchJobOptions, []);
  const existing = useLoad(async () => {
    if (!editId) return null;
    const r = must(await supabase.from('recurrences').select('*').eq('id', editId).single()) as Recurrence;
    setTitle(r.title);
    setFreq(r.freq);
    if (r.weekday != null) setWeekday(r.weekday);
    if (r.day_of_month != null) setDayOfMonth(String(r.day_of_month));
    setStartDate(r.start_date);
    setEndDate(r.end_date ?? '');
    setTime(r.start_time.slice(0, 5));
    setDuration(r.duration_min);
    setCleanerId(r.default_cleaner_id);
    setBuddyId(r.buddy_cleaner_id);
    setNeeded(r.cleaners_needed);
    setTemplateId(r.checklist_template_id);
    setPrice(centsToInput(r.price_cents));
    return r;
  }, [editId]);
  const guard = useUnsavedGuard(
    [title, freq, weekday, dayOfMonth, startDate, endDate, time, duration, cleanerId, buddyId, needed, templateId, price],
    !editId || !!existing.data,
  );

  const propertyId = existing.data?.property_id ?? prefill?.propertyId;
  const dom = Number(dayOfMonth);
  const domValid = Number.isInteger(dom) && dom >= 1 && dom <= 28;
  const priceCents = price.trim() === '' ? null : parseMoney(price);
  const priceInvalid = price.trim() !== '' && priceCents === null;
  const endValid = endDate.trim() === '' || (isValidDate(endDate.trim()) && endDate.trim() >= startDate);
  const valid =
    isValidDate(startDate) && isValidTime(time) && (freq !== 'monthly' || domValid) && !priceInvalid && endValid;
  const startTime = time.length === 4 ? `0${time}` : time;
  const buddy = needed > 1 && buddyId && buddyId !== cleanerId ? buddyId : null;

  async function create() {
    setBusy('save');
    setError(null);
    const { data: saved, error } = await supabase.from('recurrences').insert({
      property_id: propertyId,
      title: title.trim() || 'Clean',
      freq,
      weekday: freq === 'monthly' ? null : weekday,
      day_of_month: freq === 'monthly' ? dom : null,
      start_date: startDate,
      end_date: endDate.trim() || null,
      start_time: startTime,
      duration_min: duration,
      default_cleaner_id: cleanerId,
      buddy_cleaner_id: buddy,
      cleaners_needed: needed,
      checklist_template_id: templateId,
      price_cents: priceCents,
    }).select('id').single();
    if (error) {
      console.error('[recurrences] create failed', error);
      setError(error.message);
      setBusy(null);
      return;
    }
    // From here the schedule exists; a retry must not save it twice.
    setSavedId(saved.id);
    guard.saved();
    const problems: string[] = [];
    // Put the new schedule's jobs on the calendar straight away.
    const { error: genError } = await supabase.rpc('generate_recurring_jobs', {
      p_until: localDateKey(addDays(startOfToday(), GENERATE_DAYS)),
    });
    if (genError) {
      console.error('[recurrences] generate_recurring_jobs failed', genError);
      problems.push(`jobs weren't generated (${genError.message}); use “Fill next 8 weeks” on the schedule`);
    }
    if (prefill?.requestId) {
      const { error: closeError } = await supabase.rpc('close_request', {
        p_request_id: prefill.requestId,
        p_outcome: 'scheduled',
        p_response: null,
        p_job_id: null,
        p_recurrence_id: saved.id,
      });
      if (closeError) {
        console.error('[recurrences] closing the booking request failed', closeError);
        problems.push(`the request wasn't marked booked (${closeError.message})`);
      }
    }
    setBusy(null);
    if (problems.length) {
      setError(`Schedule saved, but ${problems.join(' and ')}.`);
      return;
    }
    guard.leave(() => router.back());
  }

  async function update() {
    setBusy('save');
    setError(null);
    setNotice(null);
    const { data, error } = await supabase.rpc('update_recurrence', {
      p_id: editId,
      p_title: title,
      p_freq: freq,
      p_weekday: freq === 'monthly' ? null : weekday,
      p_day_of_month: freq === 'monthly' ? dom : null,
      p_start_time: startTime,
      p_duration_min: duration,
      p_cleaners_needed: needed,
      p_default_cleaner_id: cleanerId,
      p_buddy_cleaner_id: buddy,
      p_checklist_template_id: templateId,
      p_price_cents: priceCents,
      p_end_date: endDate.trim() || null,
    });
    setBusy(null);
    if (error) {
      console.error('[recurrences] update_recurrence failed', error);
      setError(error.message);
      return;
    }
    setNotice(`Schedule saved. ${describeChange(data as JobChange)}`);
    await existing.reload();
    guard.saved();
  }

  async function setActive(active: boolean) {
    setBusy('pause');
    setError(null);
    setNotice(null);
    const { data, error } = await supabase.rpc('set_recurrence_active', { p_id: editId, p_active: active });
    setBusy(null);
    if (error) {
      console.error('[recurrences] set_recurrence_active failed', error);
      setError(error.message);
      return;
    }
    setNotice(`${active ? 'Resumed' : 'Paused'}. ${describeChange(data as JobChange)}`);
    await existing.reload();
    guard.saved();
  }

  async function remove() {
    setBusy('delete');
    setError(null);
    setNotice(null);
    const { data, error } = await supabase.rpc('delete_recurrence', { p_id: editId });
    setBusy(null);
    if (error) {
      console.error('[recurrences] delete_recurrence failed', error);
      setError(error.message);
      return;
    }
    const change = data as JobChange;
    // Nothing kept: nothing for the owner to follow up here.
    if (!change.kept) {
      guard.leave(() => router.back());
      return;
    }
    setSavedId(editId ?? null);
    guard.saved();
    setNotice(`Schedule deleted. ${describeChange(change)}`);
  }

  if (!options.data || (editId && !existing.data)) {
    const loadError = options.error ?? existing.error;
    return <Screen>{loadError ? <ErrorText>{loadError}</ErrorText> : <Loading />}</Screen>;
  }
  const { cleaners, templates, properties } = options.data;
  const property = properties.find((p) => p.id === propertyId);
  const active = existing.data?.active ?? true;

  return (
    <Screen>
      <ThemedText>
        {property ? `${property.client?.name} · ${property.address}` : 'Unknown property'}
      </ThemedText>
      {editId && !active ? <Notice tone="warning">Paused: no visits are being added.</Notice> : null}
      <Field label="Title" value={title} onChangeText={setTitle} />

      <Heading>Repeats</Heading>
      <Chips options={FREQS} value={freq} onChange={setFreq} />
      {freq === 'monthly' ? (
        <Field
          label="Day of month"
          value={dayOfMonth}
          onChangeText={setDayOfMonth}
          keyboardType="number-pad"
          hint="1–28, so it lands in every month."
        />
      ) : (
        <Chips options={WEEKDAYS.map((d, i) => ({ value: i, label: d }))} value={weekday} onChange={setWeekday} />
      )}

      {editId ? (
        <ThemedText type="small" themeColor="textSecondary">
          Started {startDate}
          {freq === 'biweekly' ? '; the first matching day on or after it was week one.' : '.'}
        </ThemedText>
      ) : (
        <Field
          label="Starting from"
          value={startDate}
          onChangeText={setStartDate}
          placeholder="YYYY-MM-DD"
          autoCapitalize="none"
          hint={freq === 'biweekly' ? 'The first matching day on or after this date is week one.' : undefined}
        />
      )}
      <Field
        label="Ends on (optional)"
        value={endDate}
        onChangeText={setEndDate}
        placeholder="YYYY-MM-DD"
        autoCapitalize="none"
        hint={endValid ? 'Leave blank to keep repeating.' : 'Use YYYY-MM-DD, on or after the start date.'}
      />
      <Field label="Start time" value={time} onChangeText={setTime} placeholder="HH:MM (24-hour)" autoCapitalize="none" />
      {!valid ? <ErrorText>Check the dates (YYYY-MM-DD), time (HH:MM) and day of month.</ErrorText> : null}

      <Heading>Duration</Heading>
      <Chips options={DURATIONS} value={duration} onChange={setDuration} />

      <Heading>Cleaners</Heading>
      <Chips options={CLEANERS_NEEDED} value={needed} onChange={setNeeded} />
      {cleaners.length === 0 ? (
        <Empty>No cleaners yet. You can assign them job by job later.</Empty>
      ) : (
        <>
          <ThemedText type="small" themeColor="textSecondary">
            Default cleaner
          </ThemedText>
          <Chips options={[{ value: '', label: 'None' }, ...cleaners]} value={cleanerId ?? ''} onChange={(v) => setCleanerId(v || null)} />
          {needed > 1 ? (
            <>
              <ThemedText type="small" themeColor="textSecondary">
                Buddy (second cleaner)
              </ThemedText>
              <Chips
                options={[{ value: '', label: 'None' }, ...cleaners.filter((c) => c.value !== cleanerId)]}
                value={buddyId ?? ''}
                onChange={(v) => setBuddyId(v || null)}
              />
            </>
          ) : null}
        </>
      )}

      <Heading>Checklist</Heading>
      {templates.length === 0 ? (
        <Empty>No checklist templates yet.</Empty>
      ) : (
        <Chips options={[{ value: '', label: 'None' }, ...templates]} value={templateId ?? ''} onChange={(v) => setTemplateId(v || null)} />
      )}

      <Field
        label="Price per visit before tax ($)"
        value={price}
        onChangeText={setPrice}
        keyboardType="decimal-pad"
        placeholder="optional, e.g. 140"
        hint={priceInvalid ? 'Enter an amount like 140 or 140.00.' : 'Copied onto each generated job for invoicing.'}
      />

      <ErrorText>{error}</ErrorText>
      {notice ? <Notice tone="success">{notice}</Notice> : null}
      {savedId ? (
        <Button title="Done" onPress={() => router.back()} />
      ) : editId ? (
        <>
          <Button title="Save changes" disabled={!valid || busy !== null} busy={busy === 'save'} onPress={update} />
          <ThemedText type="small" themeColor="textSecondary">
            Saving replaces upcoming visits that nobody has touched yet with ones that follow the new settings.
          </ThemedText>
          <Button
            title={active ? 'Pause schedule' : 'Resume schedule'}
            icon={active ? 'pause' : 'play'}
            variant="secondary"
            disabled={busy !== null}
            busy={busy === 'pause'}
            onPress={() => setActive(!active)}
          />
          <ConfirmButton
            title="Delete schedule"
            effect="Upcoming visits nobody has touched are removed. Past visits and anything with work, notes or photos stay on the calendar."
            busy={busy === 'delete'}
            onConfirm={remove}
          />
        </>
      ) : (
        <Button title="Save schedule" disabled={!valid || !propertyId} busy={busy === 'save'} onPress={create} />
      )}
      {guard.prompt}
    </Screen>
  );
}
