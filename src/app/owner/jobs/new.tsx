import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { fetchJobOptions, DURATIONS } from '@/components/owner/job-options';
import { ThemedText } from '@/components/themed-text';
import { Button, Chips, Empty, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { localDateKey, parseLocalDateTime } from '@/lib/format';
import { parseMoney } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import { useLoad } from '@/lib/use-load';

export default function NewJob() {
  const params = useLocalSearchParams<{ propertyId?: string }>();
  const [propertyId, setPropertyId] = useState<string | null>(params.propertyId ?? null);
  const [title, setTitle] = useState('Standard clean');
  const [date, setDate] = useState(localDateKey(new Date()));
  const [time, setTime] = useState('09:00');
  const [duration, setDuration] = useState<number>(120);
  const [cleanerIds, setCleanerIds] = useState<string[]>([]);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [price, setPrice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const options = useLoad(fetchJobOptions, []);
  const start = parseLocalDateTime(date, time);
  const priceCents = price.trim() === '' ? null : parseMoney(price);
  const priceInvalid = price.trim() !== '' && priceCents === null;

  async function save() {
    if (!start || !propertyId) return;
    setBusy(true);
    setError(null);
    const end = new Date(start.getTime() + duration * 60_000);
    const { data: jobId, error } = await supabase.rpc('create_job', {
      p_property_id: propertyId,
      p_title: title.trim() || 'Clean',
      p_start: start.toISOString(),
      p_end: end.toISOString(),
      p_notes: notes,
      p_cleaner_ids: cleanerIds,
      p_template_id: templateId,
      p_price_cents: priceCents,
    });
    setBusy(false);
    if (error) {
      console.error('[jobs] create_job failed', error);
      setError(error.message);
      return;
    }
    router.replace(`/job/${jobId}`);
  }

  if (!options.data) {
    return <Screen>{options.loading ? <Loading /> : <ErrorText>{options.error}</ErrorText>}</Screen>;
  }
  const { cleaners, templates, properties } = options.data;
  const fixedProperty = params.propertyId ? properties.find((p) => p.id === params.propertyId) : null;

  return (
    <Screen>
      <Heading>Property</Heading>
      {fixedProperty ? (
        <ThemedText>
          {fixedProperty.client?.name} · {fixedProperty.address}
        </ThemedText>
      ) : properties.length === 0 ? (
        <Empty>Add a client with a property first.</Empty>
      ) : (
        <Chips
          options={properties.map((p) => ({ value: p.id, label: `${p.client?.name ?? '?'} · ${p.label}` }))}
          value={propertyId}
          onChange={setPropertyId}
        />
      )}

      <Field label="Title" value={title} onChangeText={setTitle} />
      <Field label="Date" value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" autoCapitalize="none" />
      <Field label="Start time" value={time} onChangeText={setTime} placeholder="HH:MM (24-hour)" autoCapitalize="none" />
      {!start ? <ErrorText>Enter the date as YYYY-MM-DD and the time as HH:MM.</ErrorText> : null}

      <Heading>Duration</Heading>
      <Chips options={DURATIONS} value={duration} onChange={setDuration} />

      <Heading>Cleaners</Heading>
      {cleaners.length === 0 ? (
        <Empty>No cleaners yet. You can assign one later.</Empty>
      ) : (
        <Chips
          options={cleaners.map((c) => ({ ...c, label: `${cleanerIds.includes(c.value) ? '✓ ' : ''}${c.label}` }))}
          value={null}
          onChange={(cid) =>
            setCleanerIds((ids) => (ids.includes(cid) ? ids.filter((x) => x !== cid) : [...ids, cid]))
          }
        />
      )}

      <Heading>Checklist</Heading>
      {templates.length === 0 ? (
        <Empty>No checklist templates yet. Create one under Checklists.</Empty>
      ) : (
        <Chips
          options={[{ value: '', label: 'None' }, ...templates]}
          value={templateId ?? ''}
          onChange={(v) => setTemplateId(v || null)}
        />
      )}

      <Field
        label="Price before tax ($)"
        value={price}
        onChangeText={setPrice}
        keyboardType="decimal-pad"
        placeholder="optional, e.g. 140"
        hint={priceInvalid ? 'Enter an amount like 140 or 140.00.' : 'Used when you invoice this job.'}
      />
      <Field label="Notes for the cleaner" value={notes} onChangeText={setNotes} multiline />
      <ErrorText>{error}</ErrorText>
      <Button title="Create job" disabled={!start || !propertyId || priceInvalid} busy={busy} onPress={save} />
    </Screen>
  );
}
