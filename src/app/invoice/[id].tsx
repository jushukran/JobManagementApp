import * as WebBrowser from 'expo-web-browser';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { LineItems, Totals } from '@/components/money/line-items';
import { ThemedText } from '@/components/themed-text';
import { Badge, Button, Card, Chips, Empty, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useAuth } from '@/lib/auth';
import { formatDate, INVOICE_STATUS, isOverdue, MANUAL_METHODS, METHOD_LABEL } from '@/lib/documents';
import { formatDay, localDateKey } from '@/lib/format';
import { formatMoney, formatRate, parseMoney, parseRate } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import type { BusinessSettings, Client, Invoice, LineItem, Payment, PaymentMethod } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Detail = {
  invoice: Invoice & { client: Pick<Client, 'id' | 'name' | 'email' | 'phone'> | null };
  lines: LineItem[];
  payments: Payment[];
  settings: BusinessSettings | null;
  /** Card payments can start: the business's Stripe account is ready (card_payments_ready). */
  cardReady: boolean;
  /** Owner only: completed jobs for this client that aren't on a non-void invoice. */
  billable: { id: string; title: string; scheduled_start: string; price_cents: number | null }[];
};

export default function InvoiceScreen() {
  const { id, payment } = useLocalSearchParams<{ id: string; payment?: string }>();
  const { profile } = useAuth();
  const isOwner = profile?.role === 'owner';

  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [rate, setRate] = useState('');
  const [pickedJobs, setPickedJobs] = useState<string[]>([]);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('etransfer');
  const [payRef, setPayRef] = useState('');

  const { data, error, loading, reload } = useLoad<Detail>(async () => {
    const [inv, lines, payments, settings, cardReady] = await Promise.all([
      supabase.from('invoices').select('*, client:clients(id, name, email, phone)').eq('id', id).single(),
      supabase.from('line_items').select('*').eq('invoice_id', id).order('position'),
      supabase.from('payments').select('*').eq('invoice_id', id).order('paid_on'),
      supabase.from('business_settings').select('*').maybeSingle(),
      supabase.rpc('card_payments_ready'),
    ]);
    const invoice = must(inv) as Detail['invoice'];
    let billable: Detail['billable'] = [];
    if (isOwner && invoice.status === 'draft') {
      const [jobs, billed] = await Promise.all([
        supabase
          .from('jobs')
          .select('id, title, scheduled_start, price_cents, property:properties!inner(client_id)')
          .eq('status', 'completed')
          .eq('property.client_id', invoice.client_id)
          .order('scheduled_start'),
        supabase.from('line_items').select('job_id, invoice:invoices!inner(status)').not('job_id', 'is', null),
      ]);
      const billedIds = new Set(
        (must(billed) as unknown as { job_id: string; invoice: { status: string } }[])
          .filter((b) => b.invoice.status !== 'void')
          .map((b) => b.job_id),
      );
      billable = (must(jobs) as unknown as Detail['billable']).filter((j) => !billedIds.has(j.id));
    }
    setNotes(invoice.notes ?? '');
    setDueDate(invoice.due_date ?? '');
    setRate(String(invoice.tax_rate_bp / 100));
    setPickedJobs([]);
    return {
      invoice,
      lines: must(lines) as LineItem[],
      payments: must(payments) as Payment[],
      settings: (must(settings) as BusinessSettings | null) ?? null,
      cardReady: must(cardReady) === true,
      billable,
    };
  }, [id, isOwner]);

  async function run(label: string, fn: () => PromiseLike<{ error: { message: string } | null }>) {
    setBusy(label);
    setActionError(null);
    const { error } = await fn();
    setBusy(null);
    if (error) {
      console.error(`[invoice] ${label} failed`, error);
      setActionError(error.message);
      return false;
    }
    await reload();
    return true;
  }

  async function payOnline() {
    setBusy('pay');
    setActionError(null);
    const { data: res, error } = await supabase.functions.invoke<{ url?: string; error?: string }>('create-checkout', {
      body: { invoice_id: id },
    });
    setBusy(null);
    if (error || !res?.url) {
      console.error('[invoice] create-checkout failed', error ?? res);
      setActionError((await functionErrorMessage(error)) ?? res?.error ?? 'Could not start the payment.');
      return;
    }
    const url = res.url;
    if (Platform.OS === 'web') window.location.assign(url);
    else {
      await WebBrowser.openBrowserAsync(url);
      await reload();
    }
  }

  if (!data) {
    return <Screen>{loading ? <Loading /> : <ErrorText>{error ?? 'Invoice not found.'}</ErrorText>}</Screen>;
  }

  const { invoice, lines, payments, settings, billable } = data;
  const draft = invoice.status === 'draft';
  const balance = invoice.total_cents - invoice.paid_cents;
  const overdue = isOverdue(invoice.status, invoice.due_date);
  const status = INVOICE_STATUS[invoice.status];
  const rateBp = parseRate(rate);
  const amountCents = parseMoney(payAmount);
  const dueValid = dueDate.trim() === '' || /^\d{4}-\d{2}-\d{2}$/.test(dueDate.trim());

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Stack.Screen options={{ title: invoice.number ?? 'Draft invoice' }} />

      {payment === 'success' && invoice.status !== 'paid' ? (
        <ThemedText type="small" themeColor="success">
          Payment received by Stripe. It will show here within a minute; pull down to refresh.
        </ThemedText>
      ) : null}

      <Card>
        <View style={styles.between}>
          <ThemedText type="smallBold">{invoice.number ?? 'Draft'}</ThemedText>
          <Badge label={overdue ? 'Overdue' : status.label} tone={overdue ? 'warning' : status.tone} />
        </View>
        <ThemedText>{invoice.client?.name}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {settings?.business_name}
          {settings?.hst_number ? ` · HST # ${settings.hst_number}` : ''}
        </ThemedText>
        {invoice.issue_date ? <ThemedText type="small">Issued {formatDate(invoice.issue_date)}</ThemedText> : null}
        {invoice.due_date ? <ThemedText type="small">Due {formatDate(invoice.due_date)}</ThemedText> : null}
      </Card>

      <ErrorText>{error ?? actionError}</ErrorText>

      <Heading>Lines</Heading>
      <LineItems lines={lines} editable={isOwner && draft} invoiceId={invoice.id} onChanged={reload} />

      {isOwner && draft && billable.length > 0 && (
        <>
          <ThemedText type="small" themeColor="textSecondary">
            Completed jobs not billed yet
          </ThemedText>
          <Chips
            options={billable.map((j) => ({
              value: j.id,
              label: `${pickedJobs.includes(j.id) ? '✓ ' : ''}${formatDay(j.scheduled_start)} · ${j.price_cents == null ? 'no price' : formatMoney(j.price_cents)}`,
            }))}
            value={null}
            onChange={(jid) => setPickedJobs((p) => (p.includes(jid) ? p.filter((x) => x !== jid) : [...p, jid]))}
          />
          <Button
            title={`Add ${pickedJobs.length || ''} job${pickedJobs.length === 1 ? '' : 's'}`}
            variant="secondary"
            disabled={pickedJobs.length === 0}
            busy={busy === 'jobs'}
            onPress={() => run('jobs', () => supabase.rpc('add_jobs_to_invoice', { p_invoice_id: invoice.id, p_job_ids: pickedJobs }))}
          />
        </>
      )}

      <Totals
        subtotal={invoice.subtotal_cents}
        tax={invoice.tax_cents}
        taxRateLabel={formatRate(invoice.tax_rate_bp)}
        total={invoice.total_cents}
        paid={invoice.paid_cents}
      />
      {invoice.notes && !(isOwner && draft) ? <ThemedText type="small">{invoice.notes}</ThemedText> : null}

      {isOwner && draft && (
        <>
          <Heading>Invoice settings</Heading>
          <View style={styles.row}>
            <View style={styles.flex}>
              <Field label="HST rate (%)" value={rate} onChangeText={setRate} keyboardType="decimal-pad" />
            </View>
            <View style={styles.flex}>
              <Field
                label="Due date"
                value={dueDate}
                onChangeText={setDueDate}
                placeholder={`blank = ${settings?.payment_terms_days ?? 14} days after sending`}
                autoCapitalize="none"
              />
            </View>
          </View>
          <Field label="Note to client" value={notes} onChangeText={setNotes} multiline />
          {rateBp === null || !dueValid ? <ErrorText>Rate like 13 or 0; due date as YYYY-MM-DD or blank.</ErrorText> : null}
          <Button
            title="Save settings"
            variant="secondary"
            disabled={rateBp === null || !dueValid}
            busy={busy === 'settings'}
            onPress={() =>
              run('settings', () =>
                supabase.rpc('update_invoice_draft', {
                  p_id: invoice.id,
                  p_due_date: dueDate.trim() || null,
                  p_notes: notes,
                  p_tax_rate_bp: rateBp,
                }),
              )
            }
          />
          <Button
            title="Send to client"
            disabled={invoice.total_cents <= 0}
            busy={busy === 'send'}
            onPress={() => run('send', () => supabase.rpc('send_invoice', { p_id: invoice.id }))}
          />
          <ThemedText type="small" themeColor="textSecondary">
            Sending gives it the next invoice number and locks it. The client sees it in their app
            {invoice.client?.email ? '' : ' once they have a login'}.
          </ThemedText>
          <Button
            title="Delete draft"
            variant="danger"
            busy={busy === 'delete'}
            onPress={async () => {
              if (await run('delete', () => supabase.rpc('delete_draft', { p_quote_id: null, p_invoice_id: invoice.id })))
                router.back();
            }}
          />
        </>
      )}

      {!draft && (
        <>
          <Heading>Payments</Heading>
          {payments.length === 0 ? <Empty>No payments yet.</Empty> : null}
          {payments.map((p) => (
            <Card key={p.id}>
              <View style={styles.between}>
                <ThemedText>{formatMoney(p.amount_cents)}</ThemedText>
                <ThemedText type="small">{formatDate(p.paid_on)}</ThemedText>
              </View>
              <ThemedText type="small" themeColor="textSecondary">
                {METHOD_LABEL[p.method]}
                {p.reference ? ` · ${p.reference}` : ''}
              </ThemedText>
              {isOwner && p.method !== 'stripe' ? (
                <Button
                  title="Remove payment"
                  variant="secondary"
                  busy={busy === `del:${p.id}`}
                  onPress={() => run(`del:${p.id}`, () => supabase.rpc('delete_payment', { p_id: p.id }))}
                />
              ) : null}
            </Card>
          ))}
        </>
      )}

      {isOwner && invoice.status === 'sent' && (
        <Card>
          <ThemedText type="smallBold">Record a payment</ThemedText>
          <Chips options={MANUAL_METHODS} value={payMethod} onChange={setPayMethod} />
          <View style={styles.row}>
            <View style={styles.flex}>
              <Field
                label="Amount ($)"
                value={payAmount}
                onChangeText={setPayAmount}
                keyboardType="decimal-pad"
                placeholder={(balance / 100).toFixed(2)}
              />
            </View>
            <View style={styles.flex}>
              <Field label="Reference" value={payRef} onChangeText={setPayRef} placeholder="e.g. e-Transfer ref" />
            </View>
          </View>
          <Button
            title={`Record ${amountCents ? formatMoney(amountCents) : 'payment'}`}
            disabled={!amountCents}
            busy={busy === 'pay-manual'}
            onPress={async () => {
              const ok = await run('pay-manual', () =>
                supabase.rpc('record_payment', {
                  p_invoice_id: invoice.id,
                  p_amount_cents: amountCents,
                  p_method: payMethod,
                  p_paid_on: localDateKey(new Date()),
                  p_reference: payRef,
                }),
              );
              if (ok) {
                setPayAmount('');
                setPayRef('');
              }
            }}
          />
        </Card>
      )}

      {isOwner && invoice.status === 'sent' && invoice.paid_cents === 0 && (
        <Button
          title="Void invoice"
          variant="danger"
          busy={busy === 'void'}
          onPress={() => run('void', () => supabase.rpc('void_invoice', { p_id: invoice.id }))}
        />
      )}

      {!isOwner && invoice.status === 'sent' && balance > 0 && (
        <Card>
          <ThemedText type="smallBold">Balance due {formatMoney(balance)}</ThemedText>
          {settings?.online_payments_enabled && data.cardReady ? (
            <Button title="Pay online by card" busy={busy === 'pay'} onPress={payOnline} />
          ) : null}
          <ThemedText type="small" themeColor="textSecondary">
            {settings?.email
              ? `You can also pay by Interac e-Transfer to ${settings.email}. Include ${invoice.number} in the message.`
              : `Include ${invoice.number} with your payment.`}
          </ThemedText>
        </Card>
      )}
    </Screen>
  );
}

/** functions.invoke() reports non-2xx as an error whose `context` is the Response; our functions put `{error}` in it. */
async function functionErrorMessage(error: unknown): Promise<string | null> {
  if (!error) return null;
  const context = (error as { context?: Response }).context;
  if (context && typeof context.json === 'function') {
    try {
      const body = (await context.json()) as { error?: string };
      if (body?.error) return body.error;
    } catch (parseError) {
      console.error('[invoice] function error body was not JSON', parseError);
    }
  }
  return error instanceof Error ? error.message : String(error);
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: Spacing.two },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.two },
});
