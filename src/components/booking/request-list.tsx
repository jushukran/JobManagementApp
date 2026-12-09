import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Badge, Button, Card, Empty, ErrorText } from '@/components/ui';
import { formatDate } from '@/lib/documents';
import { frequencyLabel, REQUEST_STATUS, SERVICE_LABEL, WINDOW_LABEL } from '@/lib/requests';
import { supabase } from '@/lib/supabase';
import type { BookingRequest } from '@/lib/types';

export type RequestRow = BookingRequest & {
  property: { label: string; address: string } | null;
  client?: { name: string } | null;
};

/** Requester view (withdraw own open requests) or owner view (tap to open). */
export function RequestList({
  requests,
  mode,
  emptyText,
  onChanged,
}: {
  requests: RequestRow[];
  mode: 'requester' | 'owner';
  emptyText: string;
  onChanged?: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function withdraw(id: string) {
    setBusy(id);
    setError(null);
    const { error } = await supabase.rpc('withdraw_request', { p_id: id });
    setBusy(null);
    if (error) {
      console.error('[requests] withdraw failed', error);
      setError(error.message);
      return;
    }
    await onChanged?.();
  }

  if (requests.length === 0) return <Empty>{emptyText}</Empty>;

  return (
    <View style={styles.list}>
      <ErrorText>{error}</ErrorText>
      {requests.map((r) => {
        const s = REQUEST_STATUS[r.status];
        const where = r.property ? `${r.property.label} · ${r.property.address}` : r.address;
        const who = r.client?.name ?? (r.contact_name ? `${r.contact_name} (new customer)` : null);
        return (
          <Card key={r.id} onPress={mode === 'owner' ? () => router.push(`/owner/requests/${r.id}`) : undefined}>
            <View style={styles.between}>
              <ThemedText type="smallBold">
                {r.kind === 'change' ? 'Change to a booked job' : `${SERVICE_LABEL[r.service]} · ${frequencyLabel(r.frequency)}`}
              </ThemedText>
              <Badge label={mode === 'owner' && r.status === 'new' ? 'New' : s.label} tone={s.tone} />
            </View>
            {mode === 'owner' && who ? <ThemedText>{who}</ThemedText> : null}
            {where ? (
              <ThemedText type="small" themeColor="textSecondary">
                {where}
              </ThemedText>
            ) : null}
            {r.preferred_date ? (
              <ThemedText type="small">
                {formatDate(r.preferred_date)} · {WINDOW_LABEL[r.time_window]}
                {r.alternate_date ? ` (or ${formatDate(r.alternate_date)})` : ''}
              </ThemedText>
            ) : null}
            {r.message ? (
              <ThemedText type="small" numberOfLines={mode === 'owner' ? 2 : undefined}>
                “{r.message}”
              </ThemedText>
            ) : null}
            {r.owner_response ? <ThemedText type="small">Reply: {r.owner_response}</ThemedText> : null}
            {mode === 'requester' && r.status === 'quoted' ? (
              <ThemedText type="small" themeColor="textSecondary">
                Your quote will appear under Quotes once it&apos;s ready.
              </ThemedText>
            ) : null}
            {mode === 'requester' && r.status === 'new' ? (
              <Button title="Withdraw" variant="secondary" busy={busy === r.id} onPress={() => withdraw(r.id)} />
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
