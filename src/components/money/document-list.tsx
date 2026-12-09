import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Badge, Card, Empty } from '@/components/ui';
import { formatDate, INVOICE_STATUS, isOverdue, QUOTE_STATUS } from '@/lib/documents';
import { formatMoney } from '@/lib/money';
import type { Invoice, Quote } from '@/lib/types';

type WithClient = { client: { name: string } | null };

export function InvoiceList({ invoices, emptyText }: { invoices: (Invoice & WithClient)[]; emptyText: string }) {
  if (invoices.length === 0) return <Empty>{emptyText}</Empty>;
  return (
    <View style={styles.list}>
      {invoices.map((inv) => {
        const overdue = isOverdue(inv.status, inv.due_date);
        const s = INVOICE_STATUS[inv.status];
        const balance = inv.total_cents - inv.paid_cents;
        return (
          <Card key={inv.id} onPress={() => router.push(`/invoice/${inv.id}`)}>
            <View style={styles.between}>
              <ThemedText type="smallBold">{inv.number ?? 'Draft'}</ThemedText>
              <Badge label={overdue ? 'Overdue' : s.label} tone={overdue ? 'warning' : s.tone} />
            </View>
            <View style={styles.between}>
              <ThemedText>{inv.client?.name}</ThemedText>
              <ThemedText>{formatMoney(inv.total_cents)}</ThemedText>
            </View>
            <ThemedText type="small" themeColor="textSecondary">
              {inv.status === 'sent'
                ? `${formatMoney(balance)} due ${formatDate(inv.due_date)}`
                : inv.status === 'paid'
                  ? `Paid`
                  : inv.status === 'draft'
                    ? 'Not sent yet'
                    : `Voided`}
            </ThemedText>
          </Card>
        );
      })}
    </View>
  );
}

export function QuoteList({ quotes, emptyText }: { quotes: (Quote & WithClient)[]; emptyText: string }) {
  if (quotes.length === 0) return <Empty>{emptyText}</Empty>;
  return (
    <View style={styles.list}>
      {quotes.map((q) => {
        const s = QUOTE_STATUS[q.status];
        return (
          <Card key={q.id} onPress={() => router.push(`/quote/${q.id}`)}>
            <View style={styles.between}>
              <ThemedText type="smallBold">{q.number ?? 'Draft'}</ThemedText>
              <Badge label={s.label} tone={s.tone} />
            </View>
            <View style={styles.between}>
              <ThemedText>{q.client?.name}</ThemedText>
              <ThemedText>{formatMoney(q.total_cents)}</ThemedText>
            </View>
            {q.valid_until && q.status === 'sent' ? (
              <ThemedText type="small" themeColor="textSecondary">
                Valid until {formatDate(q.valid_until)}
              </ThemedText>
            ) : null}
          </Card>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 10 },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
});
