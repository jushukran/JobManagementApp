import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { ThemedText } from '@/components/themed-text';
import { Button, Chips, Empty, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import type { Client, Property } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Row = Pick<Client, 'id' | 'name'> & { properties: Pick<Property, 'id' | 'label' | 'address'>[] };

/** Picks a client (and, for quotes, optionally a property), creates a draft and opens it. */
export default function NewDocument() {
  const params = useLocalSearchParams<{ kind: 'invoice' | 'quote'; clientId?: string }>();
  const kind = params.kind === 'quote' ? 'quote' : 'invoice';
  const [clientId, setClientId] = useState<string | null>(params.clientId ?? null);
  const [propertyId, setPropertyId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data, error: loadError, loading } = useLoad(
    async () => must(await supabase.from('clients').select('id, name, properties(id, label, address)').order('name')) as Row[],
    [],
  );

  async function create() {
    if (!clientId) return;
    setBusy(true);
    setError(null);
    const { data: id, error } =
      kind === 'invoice'
        ? await supabase.rpc('create_invoice', { p_client_id: clientId })
        : await supabase.rpc('create_quote', { p_client_id: clientId, p_property_id: propertyId });
    setBusy(false);
    if (error) {
      console.error(`[new-${kind}] create failed`, error);
      setError(error.message);
      return;
    }
    router.replace(kind === 'invoice' ? `/invoice/${id}` : `/quote/${id}`);
  }

  if (!data) return <Screen>{loading ? <Loading /> : <ErrorText>{loadError}</ErrorText>}</Screen>;

  const q = search.trim().toLowerCase();
  const clients = data.filter((c) => !q || c.name.toLowerCase().includes(q));
  const client = data.find((c) => c.id === clientId);

  return (
    <Screen>
      <Stack.Screen options={{ title: kind === 'invoice' ? 'New invoice' : 'New quote' }} />
      <Heading>Client</Heading>
      {data.length === 0 ? <Empty>Add a client first.</Empty> : null}
      {data.length > 8 ? <Field label="Search" value={search} onChangeText={setSearch} autoCapitalize="none" /> : null}
      <Chips options={clients.map((c) => ({ value: c.id, label: c.name }))} value={clientId} onChange={(v) => {
        setClientId(v);
        setPropertyId(null);
      }} />

      {kind === 'quote' && client && client.properties.length > 0 && (
        <>
          <Heading>Property (optional)</Heading>
          <Chips
            options={[{ value: '', label: 'None' }, ...client.properties.map((p) => ({ value: p.id, label: `${p.label} · ${p.address}` }))]}
            value={propertyId ?? ''}
            onChange={(v) => setPropertyId(v || null)}
          />
        </>
      )}

      <ErrorText>{error}</ErrorText>
      <Button title={`Create draft ${kind}`} disabled={!clientId} busy={busy} onPress={create} />
      <ThemedText type="small" themeColor="textSecondary">
        {kind === 'invoice'
          ? 'Next you can add completed jobs or custom lines. The client sees nothing until you send it.'
          : 'Next you add lines and send it; the client can accept or decline in their app.'}
      </ThemedText>
    </Screen>
  );
}
