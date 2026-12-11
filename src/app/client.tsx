import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { BookingForm } from '@/components/booking/booking-form';
import { RequestList, type RequestRow } from '@/components/booking/request-list';
import { JobList } from '@/components/job-list';
import { InvoiceList, QuoteList } from '@/components/money/document-list';
import { Button, ErrorText, Heading, Loading, Screen, TabBar, type TabItem } from '@/components/ui';
import { SubscriptionBanner } from '@/components/subscription';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import { addDays, startOfToday } from '@/lib/format';
import { fetchJobsBetween } from '@/lib/jobs';
import { supabase } from '@/lib/supabase';
import type { Invoice, Property, Quote } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Tab = 'cleanings' | 'book' | 'quotes' | 'invoices';

const TABS = [
  { value: 'cleanings', label: 'Cleanings', icon: 'sparkles' },
  { value: 'book', label: 'Book', icon: 'calendar-plus' },
  { value: 'quotes', label: 'Quotes', icon: 'file-text' },
  { value: 'invoices', label: 'Invoices', icon: 'receipt' },
] as const satisfies readonly TabItem<Tab>[];

export default function ClientHome() {
  const theme = useTheme();
  const [tab, setTab] = useState<Tab>('cleanings');
  return (
    <View style={[styles.flex, { backgroundColor: theme.background }]}>
      <SubscriptionBanner />
      <View style={styles.flex}>
        {tab === 'cleanings' && <Cleanings />}
        {tab === 'book' && <Book />}
        {tab === 'quotes' && <Quotes />}
        {tab === 'invoices' && <Invoices />}
      </View>
      <TabBar items={TABS} value={tab} onChange={setTab} />
    </View>
  );
}

function Cleanings() {
  const { signOut } = useAuth();
  // RLS limits this to jobs at the client's own properties.
  const { data, error, loading, reload } = useLoad(async () => {
    const [upcoming, recent] = await Promise.all([
      fetchJobsBetween(startOfToday(), addDays(startOfToday(), 60)),
      fetchJobsBetween(addDays(startOfToday(), -30), startOfToday()),
    ]);
    return { upcoming, recent: recent.reverse() };
  }, []);

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <ErrorText>{error}</ErrorText>
      {!data && loading ? <Loading /> : null}
      {data && (
        <>
          <Heading>Upcoming</Heading>
          <JobList jobs={data.upcoming} emptyText="No cleanings booked yet." />
          {data.recent.length > 0 && (
            <>
              <Heading>Last 30 days</Heading>
              <JobList jobs={data.recent} emptyText="" />
            </>
          )}
        </>
      )}
      <Button title="Sign out" variant="secondary" icon="log-out" onPress={signOut} />
    </Screen>
  );
}

function Book() {
  const [showForm, setShowForm] = useState(false);
  // RLS: a client sees only their own requests and properties.
  const { data, error, loading, reload } = useLoad(async () => {
    const [requests, properties] = await Promise.all([
      supabase.from('booking_requests').select('*, property:properties(label, address)').order('created_at', { ascending: false }),
      supabase.from('properties').select('id, label, address').order('created_at'),
    ]);
    return {
      requests: must(requests) as RequestRow[],
      properties: must(properties) as Pick<Property, 'id' | 'label' | 'address'>[],
    };
  }, []);

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <ErrorText>{error}</ErrorText>
      {!data && loading ? <Loading /> : null}
      {data && showForm ? (
        <BookingForm
          properties={data.properties}
          onSubmitted={async () => {
            setShowForm(false);
            await reload();
          }}
          onCancel={() => setShowForm(false)}
        />
      ) : (
        <Button title="Request a cleaning" onPress={() => setShowForm(true)} />
      )}
      <Heading>Your requests</Heading>
      {data && <RequestList requests={data.requests} mode="requester" emptyText="No requests yet." onChanged={reload} />}
    </Screen>
  );
}

// RLS shows clients only their own documents, and never drafts.
function Quotes() {
  const { data, error, loading, reload } = useLoad(
    async () =>
      must(await supabase.from('quotes').select('*, client:clients(name)').order('sent_at', { ascending: false })) as (Quote & {
        client: { name: string } | null;
      })[],
    [],
  );
  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <ErrorText>{error}</ErrorText>
      {!data && loading ? <Loading /> : null}
      {data && <QuoteList quotes={data} emptyText="No quotes yet." />}
    </Screen>
  );
}

function Invoices() {
  const { data, error, loading, reload } = useLoad(
    async () =>
      must(await supabase.from('invoices').select('*, client:clients(name)').order('sent_at', { ascending: false })) as (Invoice & {
        client: { name: string } | null;
      })[],
    [],
  );
  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <ErrorText>{error}</ErrorText>
      {!data && loading ? <Loading /> : null}
      {data && <InvoiceList invoices={data} emptyText="No invoices yet." />}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
});
