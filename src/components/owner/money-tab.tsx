import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { InvoiceList, QuoteList } from '@/components/money/document-list';
import { ThemedText } from '@/components/themed-text';
import { Badge, Button, Card, Empty, ErrorText, Loading, Screen, Segmented } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { formatDate, isOverdue } from '@/lib/documents';
import { displayName } from '@/lib/jobs';
import { formatMoney } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import { formatHours } from '@/lib/timesheet';
import type { Invoice, PayStatement, Profile, Quote } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type View_ = 'invoices' | 'quotes' | 'pay';

const VIEWS = [
  { value: 'invoices', label: 'Invoices' },
  { value: 'quotes', label: 'Quotes' },
  { value: 'pay', label: 'Cleaner pay' },
] as const;

export function MoneyTab() {
  const [view, setView] = useState<View_>('invoices');
  return (
    <Screen>
      <Segmented options={VIEWS} value={view} onChange={setView} />
      {view === 'invoices' && <Invoices />}
      {view === 'quotes' && <Quotes />}
      {view === 'pay' && <Pay />}
    </Screen>
  );
}

function Invoices() {
  const { data, error, loading } = useLoad(
    async () =>
      must(
        await supabase.from('invoices').select('*, client:clients(name)').order('created_at', { ascending: false }).limit(200),
      ) as (Invoice & { client: { name: string } | null })[],
    [],
  );
  const open = data?.filter((i) => i.status === 'sent') ?? [];
  const outstanding = open.reduce((s, i) => s + i.total_cents - i.paid_cents, 0);
  const overdue = open.filter((i) => isOverdue(i.status, i.due_date));

  return (
    <>
      <Button title="Invoice" icon="plus" onPress={() => router.push('/owner/new-document?kind=invoice')} />
      <ErrorText>{error}</ErrorText>
      {!data && loading ? <Loading /> : null}
      {data && (
        <Card>
          <ThemedText type="smallBold">{formatMoney(outstanding)} outstanding</ThemedText>
          <ThemedText type="small" themeColor={overdue.length ? 'warning' : 'textSecondary'}>
            {open.length} awaiting payment{overdue.length ? ` · ${overdue.length} overdue` : ''}
          </ThemedText>
        </Card>
      )}
      {data && <InvoiceList invoices={data} emptyText="No invoices yet." />}
    </>
  );
}

function Quotes() {
  const { data, error, loading } = useLoad(
    async () =>
      must(
        await supabase.from('quotes').select('*, client:clients(name)').order('created_at', { ascending: false }).limit(200),
      ) as (Quote & { client: { name: string } | null })[],
    [],
  );
  return (
    <>
      <Button title="Quote" icon="plus" onPress={() => router.push('/owner/new-document?kind=quote')} />
      <ErrorText>{error}</ErrorText>
      {!data && loading ? <Loading /> : null}
      {data && <QuoteList quotes={data} emptyText="No quotes yet." />}
    </>
  );
}

function Pay() {
  const { data, error, loading } = useLoad(
    async () =>
      must(
        await supabase
          .from('pay_statements')
          .select('*, cleaner:profiles(full_name, email)')
          .order('issued_at', { ascending: false })
          .limit(200),
      ) as (PayStatement & { cleaner: Pick<Profile, 'full_name' | 'email'> | null })[],
    [],
  );
  const unpaid = data?.filter((s) => s.status === 'issued') ?? [];
  return (
    <>
      <Button title="Pay statement" icon="plus" onPress={() => router.push('/owner/pay/new')} />
      <ThemedText type="small" themeColor="textSecondary">
        Pay statements total each cleaner&apos;s checked-out hours for a period at their hourly rate (set on the Team
        tab). Those hours then lock so they can&apos;t be paid twice.
      </ThemedText>
      <ErrorText>{error}</ErrorText>
      {!data && loading ? <Loading /> : null}
      {unpaid.length > 0 && (
        <ThemedText type="small" themeColor="warning">
          {formatMoney(unpaid.reduce((s, p) => s + p.total_cents, 0))} issued but not yet paid
        </ThemedText>
      )}
      {data?.length === 0 ? <Empty>No pay statements yet.</Empty> : null}
      <View style={styles.list}>
        {data?.map((s) => (
          <Card key={s.id} onPress={() => router.push(`/pay/${s.id}`)}>
            <View style={styles.between}>
              <ThemedText type="smallBold">{s.number}</ThemedText>
              <Badge label={s.status === 'paid' ? 'Paid' : 'To pay'} tone={s.status === 'paid' ? 'success' : 'warning'} />
            </View>
            <View style={styles.between}>
              <ThemedText>{displayName(s.cleaner)}</ThemedText>
              <ThemedText>{formatMoney(s.total_cents)}</ThemedText>
            </View>
            <ThemedText type="small" themeColor="textSecondary">
              {formatDate(s.period_start)} – {formatDate(s.period_end)} · {formatHours(s.total_minutes)}
            </ThemedText>
          </Card>
        ))}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  list: { gap: Spacing.two },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
});
