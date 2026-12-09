import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chips, Empty, ErrorText, Field } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { centsToInput, formatMoney, parseMoney, parseQuantity } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import type { LineItem } from '@/lib/types';

type Props = {
  lines: LineItem[];
  /** Owner viewing a draft. */
  editable: boolean;
  quoteId?: string;
  invoiceId?: string;
  onChanged: () => Promise<void>;
};

type Draft = { id: string | null; description: string; quantity: string; unit: string; taxable: boolean };

const EMPTY: Draft = { id: null, description: '', quantity: '1', unit: '', taxable: true };

export function LineItems({ lines, editable, quoteId, invoiceId, onChanged }: Props) {
  const theme = useTheme();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const qty = draft ? parseQuantity(draft.quantity) : null;
  const unit = draft ? parseMoney(draft.unit, true) : null;
  const valid = !!draft && draft.description.trim().length > 0 && qty !== null && unit !== null;

  async function call(fn: () => PromiseLike<{ error: { message: string } | null }>) {
    setBusy(true);
    setError(null);
    const { error } = await fn();
    setBusy(false);
    if (error) {
      console.error('[line-items] change failed', error);
      setError(error.message);
      return false;
    }
    await onChanged();
    return true;
  }

  async function save() {
    if (!draft || qty === null || unit === null) return;
    const ok = await call(() =>
      supabase.rpc('save_line_item', {
        p_id: draft.id,
        p_quote_id: draft.id ? null : (quoteId ?? null),
        p_invoice_id: draft.id ? null : (invoiceId ?? null),
        p_description: draft.description,
        p_quantity: qty,
        p_unit_price_cents: unit,
        p_taxable: draft.taxable,
      }),
    );
    if (ok) setDraft(null);
  }

  return (
    <View style={styles.list}>
      {lines.length === 0 ? <Empty>No lines yet.</Empty> : null}
      {lines.map((l) => (
        <Pressable
          key={l.id}
          disabled={!editable}
          accessibilityRole={editable ? 'button' : undefined}
          onPress={() =>
            setDraft({
              id: l.id,
              description: l.description,
              quantity: String(l.quantity),
              unit: centsToInput(l.unit_price_cents),
              taxable: l.taxable,
            })
          }
          style={[styles.line, { borderColor: theme.backgroundSelected }]}>
          <View style={styles.flex}>
            <ThemedText>{l.description}</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {Number(l.quantity)} × {formatMoney(l.unit_price_cents)}
              {l.taxable ? '' : ' · no HST'}
            </ThemedText>
          </View>
          <ThemedText type="smallBold">{formatMoney(l.amount_cents)}</ThemedText>
        </Pressable>
      ))}

      {editable && !draft && <Button title="Line" icon="plus" variant="secondary" onPress={() => setDraft(EMPTY)} />}

      {editable && draft && (
        <Card>
          <Field
            label="Description"
            value={draft.description}
            onChangeText={(description) => setDraft({ ...draft, description })}
            placeholder="e.g. Standard clean"
          />
          <View style={styles.row}>
            <View style={styles.flex}>
              <Field
                label="Quantity"
                value={draft.quantity}
                onChangeText={(quantity) => setDraft({ ...draft, quantity })}
                keyboardType="decimal-pad"
              />
            </View>
            <View style={styles.flex}>
              <Field
                label="Unit price ($)"
                value={draft.unit}
                onChangeText={(u) => setDraft({ ...draft, unit: u })}
                keyboardType="numbers-and-punctuation"
                placeholder="140.00"
                hint="Use a minus for a discount."
              />
            </View>
          </View>
          <Chips
            options={[
              { value: 'yes', label: 'HST applies' },
              { value: 'no', label: 'No HST' },
            ]}
            value={draft.taxable ? 'yes' : 'no'}
            onChange={(v) => setDraft({ ...draft, taxable: v === 'yes' })}
          />
          {qty !== null && unit !== null ? (
            <ThemedText type="small" themeColor="textSecondary">
              Line amount ≈ {formatMoney(Math.round(qty * unit))} (the server computes the final figure)
            </ThemedText>
          ) : (
            <ErrorText>Quantity must be above 0 (up to 2 decimals); price like 140 or 140.00.</ErrorText>
          )}
          <View style={styles.row}>
            <View style={styles.flex}>
              <Button title={draft.id ? 'Save line' : 'Add line'} disabled={!valid} busy={busy} onPress={save} />
            </View>
            <View style={styles.flex}>
              <Button title="Cancel" variant="secondary" disabled={busy} onPress={() => setDraft(null)} />
            </View>
          </View>
          {draft.id && (
            <Button
              title="Delete line"
              variant="danger"
              disabled={busy}
              onPress={async () => {
                if (await call(() => supabase.rpc('delete_line_item', { p_id: draft.id }))) setDraft(null);
              }}
            />
          )}
        </Card>
      )}
      <ErrorText>{error}</ErrorText>
    </View>
  );
}

export function Totals({
  subtotal,
  tax,
  taxRateLabel,
  total,
  paid,
}: {
  subtotal: number;
  tax: number;
  taxRateLabel: string;
  total: number;
  paid?: number;
}) {
  return (
    <Card>
      <Row label="Subtotal" value={formatMoney(subtotal)} />
      <Row label={`HST ${taxRateLabel}`} value={formatMoney(tax)} />
      <Row label="Total" value={formatMoney(total)} bold />
      {paid !== undefined && paid > 0 ? (
        <>
          <Row label="Paid" value={`− ${formatMoney(paid)}`} />
          <Row label="Balance due" value={formatMoney(total - paid)} bold />
        </>
      ) : null}
    </Card>
  );
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <View style={styles.totalRow}>
      <ThemedText type={bold ? 'smallBold' : 'small'}>{label}</ThemedText>
      <ThemedText type={bold ? 'smallBold' : 'small'}>{value}</ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  list: { gap: Spacing.two },
  row: { flexDirection: 'row', gap: Spacing.two },
  line: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingVertical: 8, borderBottomWidth: 1 },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between' },
});
