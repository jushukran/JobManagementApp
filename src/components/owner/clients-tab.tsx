import { router } from 'expo-router';
import { useState } from 'react';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Empty, ErrorText, Field, Loading, Screen } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import type { Client, Property } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Row = Client & { properties: Pick<Property, 'id' | 'address'>[] };

export function ClientsTab() {
  const [search, setSearch] = useState('');
  const { data, error, loading, reload } = useLoad(
    async () => must(await supabase.from('clients').select('*, properties(id, address)').order('name')) as Row[],
    [],
  );

  const q = search.trim().toLowerCase();
  const rows = (data ?? []).filter(
    (c) =>
      !q ||
      c.name.toLowerCase().includes(q) ||
      c.email?.toLowerCase().includes(q) ||
      c.properties.some((p) => p.address.toLowerCase().includes(q)),
  );

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Button title="Client" icon="plus" onPress={() => router.push('/owner/clients/new')} />
      <Field label="Search" value={search} onChangeText={setSearch} placeholder="Name, email or address" autoCapitalize="none" />
      <ErrorText>{error}</ErrorText>
      {!data && loading ? <Loading /> : null}
      {data && rows.length === 0 ? <Empty>{q ? 'No matches.' : 'No clients yet.'}</Empty> : null}
      {rows.map((c) => (
        <Card key={c.id} onPress={() => router.push(`/owner/clients/${c.id}`)}>
          <ThemedText>{c.name}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {c.properties.length === 0
              ? 'No properties'
              : c.properties.length === 1
                ? c.properties[0].address
                : `${c.properties.length} properties`}
          </ThemedText>
          {c.profile_id ? (
            <ThemedText type="small" themeColor="success">
              Has portal login
            </ThemedText>
          ) : null}
        </Card>
      ))}
    </Screen>
  );
}
