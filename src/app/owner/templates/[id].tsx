import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Empty, ErrorText, Field, Loading, Screen } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { supabase } from '@/lib/supabase';
import type { ChecklistTemplate, ChecklistTemplateItem } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

type Detail = ChecklistTemplate & { checklist_template_items: ChecklistTemplateItem[] };

export default function TemplateEditor() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const { data, error, loading, reload } = useLoad(
    async () =>
      must(
        await supabase
          .from('checklist_templates')
          .select('*, checklist_template_items(*)')
          .eq('id', id)
          .order('position', { referencedTable: 'checklist_template_items' })
          .single(),
      ) as Detail,
    [id],
  );

  async function run(fn: () => PromiseLike<{ error: { message: string } | null }>) {
    setBusy(true);
    setActionError(null);
    const { error } = await fn();
    if (error) {
      console.error('[template] update failed', error);
      setActionError(error.message);
    }
    await reload();
    setBusy(false);
    return !error;
  }

  if (!data) {
    return <Screen>{loading ? <Loading /> : <ErrorText>{error ?? 'Checklist not found.'}</ErrorText>}</Screen>;
  }
  const items = data.checklist_template_items;

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Stack.Screen options={{ title: data.name }} />
      <ErrorText>{error ?? actionError}</ErrorText>
      {items.length === 0 ? <Empty>No items yet. Add the first one below.</Empty> : null}
      {items.map((item, i) => (
        <Card key={item.id} style={styles.row}>
          <ThemedText style={styles.flex}>
            {i + 1}. {item.label}
          </ThemedText>
          <Button
            title="Remove"
            variant="secondary"
            disabled={busy}
            onPress={() => run(() => supabase.from('checklist_template_items').delete().eq('id', item.id))}
          />
        </Card>
      ))}
      <View style={styles.addRow}>
        <View style={styles.flex}>
          <Field
            label="New item"
            value={label}
            onChangeText={setLabel}
            placeholder="e.g. Wipe kitchen counters"
            onSubmitEditing={() => label.trim() && add()}
          />
        </View>
        <Button title="Add" disabled={!label.trim()} busy={busy} onPress={add} />
      </View>
      <Button
        title="Delete checklist"
        variant="danger"
        disabled={busy}
        onPress={async () => {
          if (await run(() => supabase.from('checklist_templates').delete().eq('id', id))) router.back();
        }}
      />
      <ThemedText type="small" themeColor="textSecondary">
        Deleting a checklist doesn&apos;t remove it from jobs that already have it.
      </ThemedText>
    </Screen>
  );

  async function add() {
    const ok = await run(() =>
      supabase.from('checklist_template_items').insert({
        template_id: id,
        label: label.trim(),
        position: (items.at(-1)?.position ?? 0) + 1,
      }),
    );
    if (ok) setLabel('');
  }
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  addRow: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.two },
});
