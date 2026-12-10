import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { householdLines } from '@/components/household';
import { Badge, Button, Card, Chips, Empty, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatDate } from '@/lib/documents';
import { formatDay, formatRange } from '@/lib/format';
import { displayName } from '@/lib/jobs';
import { frequencyLabel, REQUEST_STATUS, SERVICE_LABEL, WINDOW_LABEL, WINDOW_START } from '@/lib/requests';
import { supabase } from '@/lib/supabase';
import type { BookingRequest, Client, Job, Profile, Property } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Detail = {
  request: BookingRequest & {
    property: Pick<Property, 'id' | 'label' | 'address'> | null;
    client: Pick<Client, 'id' | 'name' | 'phone' | 'email'> | null;
    requester: Pick<Profile, 'email' | 'full_name' | 'role'> | null;
    job: Pick<Job, 'id' | 'title' | 'scheduled_start' | 'scheduled_end' | 'status'> | null;
  };
  /** The client's upcoming scheduled jobs, to link one you already booked. */
  upcoming: Pick<Job, 'id' | 'title' | 'scheduled_start' | 'scheduled_end'>[];
};

const TITLE: Record<BookingRequest['service'], string> = {
  standard: 'Standard clean',
  deep: 'Deep clean',
  move: 'Move-in/out clean',
  other: 'Cleaning',
};

export default function RequestDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const theme = useTheme();
  const [reply, setReply] = useState('');
  const [linkJob, setLinkJob] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const { data, error, loading, reload } = useLoad<Detail>(async () => {
    const request = must(
      await supabase
        .from('booking_requests')
        .select(
          '*, property:properties(id, label, address), client:clients(id, name, phone, email), ' +
            'requester:profiles!booking_requests_requester_id_fkey(email, full_name, role), ' +
            'job:jobs!booking_requests_job_id_fkey(id, title, scheduled_start, scheduled_end, status)',
        )
        .eq('id', id)
        .single(),
    ) as unknown as Detail['request'];
    let upcoming: Detail['upcoming'] = [];
    if (request.client_id) {
      upcoming = must(
        await supabase
          .from('jobs')
          .select('id, title, scheduled_start, scheduled_end, property:properties!inner(client_id)')
          .eq('property.client_id', request.client_id)
          .eq('status', 'scheduled')
          .gte('scheduled_start', new Date().toISOString())
          .order('scheduled_start')
          .limit(20),
      ) as unknown as Detail['upcoming'];
    }
    return { request, upcoming };
  }, [id]);

  async function run<T>(label: string, fn: () => PromiseLike<{ data: T | null; error: { message: string } | null }>) {
    setBusy(label);
    setActionError(null);
    const res = await fn();
    setBusy(null);
    if (res.error) {
      console.error(`[request] ${label} failed`, res.error);
      setActionError(res.error.message);
      return null;
    }
    await reload();
    return res;
  }

  if (!data) {
    return <Screen>{loading ? <Loading /> : <ErrorText>{error ?? 'Request not found.'}</ErrorText>}</Screen>;
  }

  const r = data.request;
  const open = r.status === 'new' || r.status === 'quoted';
  const isProspect = r.client_id === null;
  const status = REQUEST_STATUS[r.status];
  const where = r.property ? `${r.property.label} · ${r.property.address}` : r.address;
  const startDate = r.preferred_date ?? '';
  const startTime = WINDOW_START[r.time_window];
  const notes = [r.message, r.alternate_date ? `Alternate date: ${r.alternate_date}` : null].filter(Boolean).join('\n');

  async function bookOneOff() {
    const res = await run('property', () => supabase.rpc('request_property', { p_request_id: r.id }));
    if (!res?.data) return;
    const q = new URLSearchParams({
      propertyId: res.data as string,
      requestId: r.id,
      date: startDate,
      time: startTime,
      title: TITLE[r.service],
      notes,
    });
    router.push(`/owner/jobs/new?${q.toString()}`);
  }

  async function bookRecurring() {
    const res = await run('property', () => supabase.rpc('request_property', { p_request_id: r.id }));
    if (!res?.data) return;
    const q = new URLSearchParams({
      propertyId: res.data as string,
      requestId: r.id,
      freq: r.frequency ?? 'weekly',
      startDate,
      time: startTime,
      title: TITLE[r.service],
    });
    router.push(`/owner/recurrences/new?${q.toString()}`);
  }

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Stack.Screen options={{ title: r.kind === 'change' ? 'Change request' : 'Booking request' }} />

      <Card>
        <View style={styles.between}>
          <ThemedText type="smallBold">
            {r.kind === 'change' ? 'Change to a booked job' : `${SERVICE_LABEL[r.service]} · ${frequencyLabel(r.frequency)}`}
          </ThemedText>
          <Badge label={status.label} tone={status.tone} />
        </View>
        <ThemedText>
          {r.client?.name ?? r.contact_name ?? displayName(r.requester)}
          {isProspect ? ' (new customer)' : ''}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {r.requester?.email}
          {r.contact_phone || r.client?.phone ? ` · ${r.contact_phone ?? r.client?.phone}` : ''}
        </ThemedText>
        {(r.contact_phone ?? r.client?.phone) ? (
          <Pressable accessibilityRole="link" onPress={() => Linking.openURL(`tel:${r.contact_phone ?? r.client?.phone}`)}>
            <ThemedText type="small" style={{ color: theme.tint }}>
              Call
            </ThemedText>
          </Pressable>
        ) : null}
        {where ? <ThemedText type="small">{where}</ThemedText> : null}
        {r.preferred_date ? (
          <ThemedText type="small">
            Prefers {formatDate(r.preferred_date)} · {WINDOW_LABEL[r.time_window]}
            {r.alternate_date ? ` (or ${formatDate(r.alternate_date)})` : ''}
          </ThemedText>
        ) : null}
        {r.message ? <ThemedText>“{r.message}”</ThemedText> : null}
        {householdLines(r).map((l) => (
          <ThemedText key={l.icon} type="small" themeColor={l.warn ? 'warning' : 'textSecondary'}>
            {l.text}
          </ThemedText>
        ))}
        <ThemedText type="small" themeColor="textSecondary">
          Sent {formatDay(r.created_at)}
        </ThemedText>
      </Card>

      {r.job && (
        <Card onPress={() => router.push(`/job/${r.job!.id}`)}>
          <ThemedText type="smallBold">The job they want changed</ThemedText>
          <ThemedText>
            {formatDay(r.job.scheduled_start)} · {formatRange(r.job.scheduled_start, r.job.scheduled_end)}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {r.job.title} · tap to open and edit or cancel it
          </ThemedText>
        </Card>
      )}

      <ErrorText>{error ?? actionError}</ErrorText>

      {r.owner_response ? <ThemedText type="small">Your reply: {r.owner_response}</ThemedText> : null}
      {r.quote_id ? <Button title="Open the quote" variant="secondary" onPress={() => router.push(`/quote/${r.quote_id}`)} /> : null}
      {r.scheduled_job_id ? (
        <Button title="Open the booked job" variant="secondary" onPress={() => router.push(`/job/${r.scheduled_job_id}`)} />
      ) : null}

      {open && isProspect && (
        <Card>
          <ThemedText type="smallBold">New customer</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Create their client record and property from this request. They&apos;ll get client access to see bookings,
            quotes and invoices.
          </ThemedText>
          <Button
            title="Create client"
            busy={busy === 'convert'}
            onPress={() => run('convert', () => supabase.rpc('convert_prospect_to_client', { p_request_id: r.id }))}
          />
        </Card>
      )}

      {open && !isProspect && r.kind === 'booking' && (
        <>
          <Heading>Book it</Heading>
          {r.status === 'new' && (
            <Button
              title="Send a quote first"
              variant="secondary"
              busy={busy === 'quote'}
              onPress={async () => {
                const res = await run('quote', () => supabase.rpc('quote_request', { p_request_id: r.id }));
                if (res?.data) router.push(`/quote/${res.data as string}`);
              }}
            />
          )}
          <Button title="Book a one-off job" busy={busy === 'property'} onPress={bookOneOff} />
          {r.frequency && (
            <Button
              title={`Set up ${frequencyLabel(r.frequency).toLowerCase()} schedule`}
              busy={busy === 'property'}
              onPress={bookRecurring}
            />
          )}
          {data.upcoming.length > 0 && (
            <>
              <ThemedText type="small" themeColor="textSecondary">
                Already booked it? Link the job:
              </ThemedText>
              <Chips
                options={data.upcoming.map((j) => ({ value: j.id, label: `${formatDay(j.scheduled_start)} · ${j.title}` }))}
                value={linkJob}
                onChange={setLinkJob}
              />
            </>
          )}
        </>
      )}

      {open && !isProspect && (
        <>
          <Heading>Reply</Heading>
          <Field
            label="Message to the customer"
            value={reply}
            onChangeText={setReply}
            multiline
            placeholder={r.kind === 'change' ? 'e.g. Moved to Friday at 1 pm' : 'e.g. Booked for Thursday morning'}
          />
          {(r.kind === 'change' || linkJob) && (
            <Button
              title={r.kind === 'change' ? 'Mark as done' : 'Mark as booked'}
              busy={busy === 'done'}
              onPress={() =>
                run('done', () =>
                  supabase.rpc('close_request', {
                    p_request_id: r.id,
                    p_outcome: 'scheduled',
                    p_response: reply,
                    p_job_id: r.kind === 'booking' ? linkJob : null,
                    p_recurrence_id: null,
                  }),
                )
              }
            />
          )}
          {r.kind === 'change' ? (
            <ThemedText type="small" themeColor="textSecondary">
              Make the change on the job first, then mark this done.
            </ThemedText>
          ) : null}
        </>
      )}

      {open && isProspect ? (
        <Field
          label="Reason, if declining"
          value={reply}
          onChangeText={setReply}
          multiline
          placeholder="e.g. Sorry, we don't serve that area yet"
        />
      ) : null}
      {open && (
        <Button
          title="Decline"
          variant="danger"
          disabled={!reply.trim()}
          busy={busy === 'decline'}
          onPress={() =>
            run('decline', () =>
              supabase.rpc('close_request', { p_request_id: r.id, p_outcome: 'declined', p_response: reply }),
            )
          }
        />
      )}
      {open && !reply.trim() ? (
        <ThemedText type="small" themeColor="textSecondary">
          Write a short reply to decline; the customer sees it.
        </ThemedText>
      ) : null}
      {!open && data.upcoming.length === 0 && !r.scheduled_job_id && !r.quote_id ? <Empty>Nothing left to do here.</Empty> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.two },
});
