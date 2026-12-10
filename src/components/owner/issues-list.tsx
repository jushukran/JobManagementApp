import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Badge, Button, Card, ErrorText, Heading } from '@/components/ui';
import { formatDay, formatTime } from '@/lib/format';
import { displayName } from '@/lib/jobs';
import { ISSUE_LABEL } from '@/lib/property-info';
import { supabase } from '@/lib/supabase';
import type { JobIssue, Profile } from '@/lib/types';
import { must } from '@/lib/use-load';

export type OpenIssue = JobIssue & {
  job: { id: string; title: string; property: { address: string; client: { name: string } | null } | null } | null;
  reporter: Pick<Profile, 'full_name' | 'email'> | null;
};

/** Unresolved problem reports from cleaners (owner RLS sees all). */
export async function fetchOpenIssues(): Promise<OpenIssue[]> {
  return must(
    await supabase
      .from('job_issues')
      .select(
        '*, job:jobs(id, title, property:properties(address, client:clients(name))), reporter:profiles!job_issues_reported_by_fkey(full_name, email)',
      )
      .is('resolved_at', null)
      .order('created_at', { ascending: false }),
  ) as OpenIssue[];
}

export function IssuesList({ issues, onChanged }: { issues: OpenIssue[]; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (issues.length === 0) return null;

  async function resolve(id: string) {
    setBusy(id);
    setError(null);
    const { error } = await supabase.rpc('resolve_issue', { p_issue_id: id });
    if (error) {
      console.error('[issues] resolve_issue failed', error);
      setError(error.message);
    }
    await onChanged();
    setBusy(null);
  }

  return (
    <>
      <Heading>Problems reported · {issues.length}</Heading>
      <ErrorText>{error}</ErrorText>
      {issues.map((i) => (
        <Card key={i.id} onPress={i.job ? () => router.push(`/job/${i.job!.id}`) : undefined}>
          <View style={styles.row}>
            <Badge label={ISSUE_LABEL[i.kind]} tone={i.kind === 'safety' || i.kind === 'damage' ? 'danger' : 'warning'} />
            <ThemedText type="small" themeColor="textSecondary">
              {formatDay(i.created_at)} · {formatTime(i.created_at)}
            </ThemedText>
          </View>
          {i.note ? <ThemedText>“{i.note}”</ThemedText> : null}
          <ThemedText type="small" themeColor="textSecondary">
            {displayName(i.reporter)} · {i.job?.property?.client?.name ?? 'Unknown client'} · {i.job?.title ?? 'Job'}
          </ThemedText>
          <Button title="Mark resolved" icon="check" variant="secondary" busy={busy === i.id} onPress={() => resolve(i.id)} />
        </Card>
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
});
