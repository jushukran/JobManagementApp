import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { LineItems, Totals } from '@/components/money/line-items';
import { ThemedText } from '@/components/themed-text';
import { Badge, Button, Card, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useAuth } from '@/lib/auth';
import { formatDate, QUOTE_STATUS } from '@/lib/documents';
import { formatRate, parseRate } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import type { BusinessSettings, Client, LineItem, Property, Quote } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Detail = {
  quote: Quote & {
    client: Pick<Client, 'id' | 'name'> | null;
    property: Pick<Property, 'label' | 'address'> | null;
  };
  lines: LineItem[];
  settings: BusinessSettings | null;
};

export default function QuoteScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { profile } = useAuth();
  const isOwner = profile?.role === 'owner';
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [rate, setRate] = useState('');

  const { data, error, loading, reload } = useLoad<Detail>(async () => {
    const [q, lines, settings] = await Promise.all([
      supabase.from('quotes').select('*, client:clients(id, name), property:properties(label, address)').eq('id', id).single(),
      supabase.from('line_items').select('*').eq('quote_id', id).order('position'),
      supabase.from('business_settings').select('*').maybeSingle(),
    ]);
    const quote = must(q) as Detail['quote'];
    setNotes(quote.notes ?? '');
    setValidUntil(quote.valid_until ?? '');
    setRate(String(quote.tax_rate_bp / 100));
    return {
      quote,
      lines: must(lines) as LineItem[],
      settings: (must(settings) as BusinessSettings | null) ?? null,
    };
  }, [id]);

  async function run(label: string, fn: () => PromiseLike<{ data?: unknown; error: { message: string } | null }>) {
    setBusy(label);
    setActionError(null);
    const res = await fn();
    setBusy(null);
    if (res.error) {
      console.error(`[quote] ${label} failed`, res.error);
      setActionError(res.error.message);
      return null;
    }
    await reload();
    return res;
  }

  if (!data) {
    return <Screen>{loading ? <Loading /> : <ErrorText>{error ?? 'Quote not found.'}</ErrorText>}</Screen>;
  }

  const { quote, lines, settings } = data;
  const draft = quote.status === 'draft';
  const status = QUOTE_STATUS[quote.status];
  const rateBp = parseRate(rate);
  const validOk = validUntil.trim() === '' || /^\d{4}-\d{2}-\d{2}$/.test(validUntil.trim());

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Stack.Screen options={{ title: quote.number ?? 'Draft quote' }} />

      <Card>
        <View style={styles.between}>
          <ThemedText type="smallBold">{quote.number ?? 'Draft'}</ThemedText>
          <Badge label={status.label} tone={status.tone} />
        </View>
        <ThemedText>{quote.client?.name}</ThemedText>
        {quote.property ? (
          <ThemedText type="small" themeColor="textSecondary">
            {quote.property.label} · {quote.property.address}
          </ThemedText>
        ) : null}
        <ThemedText type="small" themeColor="textSecondary">
          {settings?.business_name}
          {settings?.hst_number ? ` · HST # ${settings.hst_number}` : ''}
        </ThemedText>
        {quote.issue_date ? <ThemedText type="small">Issued {formatDate(quote.issue_date)}</ThemedText> : null}
        {quote.valid_until ? <ThemedText type="small">Valid until {formatDate(quote.valid_until)}</ThemedText> : null}
      </Card>

      <ErrorText>{error ?? actionError}</ErrorText>

      <Heading>Lines</Heading>
      <LineItems lines={lines} editable={isOwner && draft} quoteId={quote.id} onChanged={reload} />
      <Totals
        subtotal={quote.subtotal_cents}
        tax={quote.tax_cents}
        taxRateLabel={formatRate(quote.tax_rate_bp)}
        total={quote.total_cents}
      />
      {quote.notes && !(isOwner && draft) ? <ThemedText type="small">{quote.notes}</ThemedText> : null}

      {isOwner && draft && (
        <>
          <Heading>Quote settings</Heading>
          <View style={styles.row}>
            <View style={styles.flex}>
              <Field label="HST rate (%)" value={rate} onChangeText={setRate} keyboardType="decimal-pad" />
            </View>
            <View style={styles.flex}>
              <Field
                label="Valid until"
                value={validUntil}
                onChangeText={setValidUntil}
                placeholder="blank = 30 days after sending"
                autoCapitalize="none"
              />
            </View>
          </View>
          <Field label="Note to client" value={notes} onChangeText={setNotes} multiline />
          {rateBp === null || !validOk ? <ErrorText>Rate like 13 or 0; date as YYYY-MM-DD or blank.</ErrorText> : null}
          <Button
            title="Save settings"
            variant="secondary"
            disabled={rateBp === null || !validOk}
            busy={busy === 'settings'}
            onPress={() =>
              run('settings', () =>
                supabase.rpc('update_quote_draft', {
                  p_id: quote.id,
                  p_valid_until: validUntil.trim() || null,
                  p_notes: notes,
                  p_tax_rate_bp: rateBp,
                }),
              )
            }
          />
          <Button
            title="Send to client"
            disabled={quote.total_cents <= 0}
            busy={busy === 'send'}
            onPress={() => run('send', () => supabase.rpc('send_quote', { p_id: quote.id }))}
          />
          <Button
            title="Delete draft"
            variant="danger"
            busy={busy === 'delete'}
            onPress={async () => {
              if (await run('delete', () => supabase.rpc('delete_draft', { p_quote_id: quote.id, p_invoice_id: null })))
                router.back();
            }}
          />
        </>
      )}

      {quote.status === 'sent' && (
        <Card>
          <ThemedText type="smallBold">
            {isOwner ? 'Waiting for the client. You can also record their answer:' : 'Would you like to go ahead?'}
          </ThemedText>
          <Button
            title="Accept quote"
            busy={busy === 'accept'}
            onPress={() => run('accept', () => supabase.rpc('respond_to_quote', { p_id: quote.id, p_accept: true }))}
          />
          <Button
            title="Decline"
            variant="secondary"
            busy={busy === 'decline'}
            onPress={() => run('decline', () => supabase.rpc('respond_to_quote', { p_id: quote.id, p_accept: false }))}
          />
        </Card>
      )}

      {isOwner && quote.status === 'accepted' && !quote.invoice_id && (
        <Button
          title="Create invoice from this quote"
          busy={busy === 'convert'}
          onPress={async () => {
            const res = await run('convert', () => supabase.rpc('convert_quote_to_invoice', { p_id: quote.id }));
            if (res?.data) router.push(`/invoice/${res.data as string}`);
          }}
        />
      )}
      {isOwner && quote.invoice_id ? (
        <Button title="Open the invoice" variant="secondary" onPress={() => router.push(`/invoice/${quote.invoice_id}`)} />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: Spacing.two },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.two },
});
