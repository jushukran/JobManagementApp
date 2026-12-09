import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Empty, ErrorText, Field, Loading, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { supabase } from '@/lib/supabase';
import type { ChecklistTemplate } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Row = ChecklistTemplate & { checklist_template_items: { count: number }[] };

export function ChecklistsTab() {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const { data, error, loading, reload } = useLoad(
    async () =>
      must(await supabase.from('checklist_templates').select('*, checklist_template_items(count)').order('name')) as Row[],
    [],
  );

  async function create() {
    setBusy(true);
    setActionError(null);
    const { data: row, error } = await supabase
      .from('checklist_templates')
      .insert({ name: name.trim() })
      .select('id')
      .single();
    setBusy(false);
    if (error) {
      console.error('[checklists] create failed', error);
      setActionError(error.message);
      return;
    }
    setName('');
    router.push(`/owner/templates/${row.id}`);
  }

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <ThemedText type="small" themeColor="textSecondary">
        Templates are copied onto jobs, so editing one later doesn&apos;t change jobs that already have it.
      </ThemedText>
      <View style={styles.addRow}>
        <View style={styles.flex}>
          <Field label="New checklist" value={name} onChangeText={setName} placeholder="e.g. Standard clean" />
        </View>
        <Button title="Create" disabled={!name.trim()} busy={busy} onPress={create} />
      </View>
      <ErrorText>{error ?? actionError}</ErrorText>
      {!data && loading ? <Loading /> : null}
      {data?.length === 0 ? <Empty>No checklists yet.</Empty> : null}
      {data?.map((t) => (
        <Card key={t.id} onPress={() => router.push(`/owner/templates/${t.id}`)}>
          <ThemedText>{t.name}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {t.checklist_template_items[0]?.count ?? 0} items
          </ThemedText>
        </Card>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  addRow: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.two },
});
