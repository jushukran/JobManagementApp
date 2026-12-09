import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { JobList } from '@/components/job-list';
import { InvoiceList, QuoteList } from '@/components/money/document-list';
import { Button, Chips, ErrorText, Heading, Loading, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import { addDays, startOfToday } from '@/lib/format';
import { fetchJobsBetween } from '@/lib/jobs';
import { supabase } from '@/lib/supabase';
import type { Invoice, Quote } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Tab = 'cleanings' | 'quotes' | 'invoices';

const TABS = [
  { value: 'cleanings', label: 'Cleanings' },
  { value: 'quotes', label: 'Quotes' },
  { value: 'invoices', label: 'Invoices' },
] as const;

export default function ClientHome() {
  const theme = useTheme();
  const [tab, setTab] = useState<Tab>('cleanings');
  return (
    <View style={[styles.flex, { backgroundColor: theme.background }]}>
      <View style={styles.tabs}>
        <Chips options={TABS} value={tab} onChange={setTab} />
      </View>
      <View style={styles.flex}>
        {tab === 'cleanings' && <Cleanings />}
        {tab === 'quotes' && <Quotes />}
        {tab === 'invoices' && <Invoices />}
      </View>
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
      <Button title="Sign out" variant="secondary" onPress={signOut} />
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
  tabs: { paddingHorizontal: Spacing.three, paddingTop: Spacing.two },
});
