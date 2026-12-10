import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { CLEANERS_NEEDED, DURATIONS, fetchJobOptions } from '@/components/owner/job-options';
import { ThemedText } from '@/components/themed-text';
import { Button, Chips, Empty, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { addDays, isValidDate, isValidTime, localDateKey, startOfToday, WEEKDAYS } from '@/lib/format';
import { parseMoney } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import type { RecurrenceFreq } from '@/lib/types';
import { useLoad } from '@/lib/use-load';

const FREQS = [
  { value: 'weekly', label: 'Weekly' },
  { value: 'biweekly', label: 'Every 2 weeks' },
  { value: 'monthly', label: 'Monthly' },
] as const;

/** Keep in step with GENERATE_WEEKS on the schedule tab. */
const GENERATE_DAYS = 56;

export default function NewRecurrence() {
  // requestId and the prefill values come from a booking request (owner/requests/[id]).
  const params = useLocalSearchParams<{
    propertyId: string;
    requestId?: string;
    freq?: RecurrenceFreq;
    startDate?: string;
    time?: string;
    title?: string;
  }>();
  const { propertyId } = params;
  const requestedStart = params.startDate && isValidDate(params.startDate) ? params.startDate : null;
  const [title, setTitle] = useState(params.title || 'Standard clean');
  const [freq, setFreq] = useState<RecurrenceFreq>(params.freq ?? 'weekly');
  const [weekday, setWeekday] = useState<number>(
    requestedStart ? new Date(`${requestedStart}T12:00:00`).getDay() : new Date().getDay(),
  );
  const [dayOfMonth, setDayOfMonth] = useState('1');
  const [startDate, setStartDate] = useState(requestedStart ?? localDateKey(new Date()));
  const [time, setTime] = useState(params.time || '09:00');
  const [savedId, setSavedId] = useState<string | null>(null);
  const [duration, setDuration] = useState<number>(120);
  const [cleanerId, setCleanerId] = useState<string | null>(null);
  const [buddyId, setBuddyId] = useState<string | null>(null);
  const [needed, setNeeded] = useState<number>(1);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [price, setPrice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const options = useLoad(fetchJobOptions, []);

  const dom = Number(dayOfMonth);
  const domValid = Number.isInteger(dom) && dom >= 1 && dom <= 28;
  const priceCents = price.trim() === '' ? null : parseMoney(price);
  const priceInvalid = price.trim() !== '' && priceCents === null;
  const valid = isValidDate(startDate) && isValidTime(time) && (freq !== 'monthly' || domValid) && !priceInvalid;

  async function save() {
    setBusy(true);
    setError(null);
    const { data: saved, error } = await supabase.from('recurrences').insert({
      property_id: propertyId,
      title: title.trim() || 'Clean',
      freq,
      weekday: freq === 'monthly' ? null : weekday,
      day_of_month: freq === 'monthly' ? dom : null,
      start_date: startDate,
      start_time: time.length === 4 ? `0${time}` : time,
      duration_min: duration,
      default_cleaner_id: cleanerId,
      buddy_cleaner_id: needed > 1 && buddyId && buddyId !== cleanerId ? buddyId : null,
      cleaners_needed: needed,
      checklist_template_id: templateId,
      price_cents: priceCents,
    }).select('id').single();
    if (error) {
      console.error('[recurrences] create failed', error);
      setError(error.message);
      setBusy(false);
      return;
    }
    // From here the schedule exists; a retry must not save it twice.
    setSavedId(saved.id);
    const problems: string[] = [];
    // Put the new schedule's jobs on the calendar straight away.
    const { error: genError } = await supabase.rpc('generate_recurring_jobs', {
      p_until: localDateKey(addDays(startOfToday(), GENERATE_DAYS)),
    });
    if (genError) {
      console.error('[recurrences] generate_recurring_jobs failed', genError);
      problems.push(`jobs weren't generated (${genError.message}); use “Fill next 8 weeks” on the schedule`);
    }
    if (params.requestId) {
      const { error: closeError } = await supabase.rpc('close_request', {
        p_request_id: params.requestId,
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
    setBusy(false);
    if (problems.length) {
      setError(`Schedule saved, but ${problems.join(' and ')}.`);
      return;
    }
    router.back();
  }

  if (!options.data) {
    return <Screen>{options.loading ? <Loading /> : <ErrorText>{options.error}</ErrorText>}</Screen>;
  }
  const { cleaners, templates, properties } = options.data;
  const property = properties.find((p) => p.id === propertyId);

  return (
    <Screen>
      <ThemedText>
        {property ? `${property.client?.name} · ${property.address}` : 'Unknown property'}
      </ThemedText>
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

      <Field
        label="Starting from"
        value={startDate}
        onChangeText={setStartDate}
        placeholder="YYYY-MM-DD"
        autoCapitalize="none"
        hint={freq === 'biweekly' ? 'The first matching day on or after this date is week one.' : undefined}
      />
      <Field label="Start time" value={time} onChangeText={setTime} placeholder="HH:MM (24-hour)" autoCapitalize="none" />
      {!valid ? <ErrorText>Check the date (YYYY-MM-DD), time (HH:MM) and day of month.</ErrorText> : null}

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
      {savedId ? (
        <Button title="Done" onPress={() => router.back()} />
      ) : (
        <Button title="Save schedule" disabled={!valid || !propertyId} busy={busy} onPress={save} />
      )}
    </Screen>
  );
}
