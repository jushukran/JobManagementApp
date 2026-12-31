import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, ErrorText, Heading, Loading } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import type { AccessLogEntry, UserRole } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

const PAGE = 10;
const A_ROLE: Record<UserRole, string> = { owner: 'an owner', cleaner: 'a cleaner', client: 'a client', pending: 'no access' };

type Names = Record<string, string>;

/** One entry in words. The log holds ids; someone who has left has no name any more, only the role they had. */
function entryText(e: AccessLogEntry, names: Names) {
  const role = e.subject_role ? A_ROLE[e.subject_role] : 'someone';
  const actor = e.actor_id ? (names[e.actor_id] ?? 'Someone who has left') : 'Someone outside the app';
  const subject = (e.subject_id && names[e.subject_id]) || `${e.subject_role === 'pending' ? 'someone' : role} who has left`;
  const start = subject[0].toUpperCase() + subject.slice(1);
  switch (e.action) {
    case 'two_step_on':
      return `${start} turned on two-step sign-in`;
    case 'two_step_off':
      return `${start} turned off two-step sign-in`;
    case 'password_changed':
      return `${start}: password changed`;
    case 'email_changed':
      return `${start}: sign-in email changed`;
    case 'invite_sent':
      return `${actor} invited ${role}`;
    case 'member_joined':
      return `${start} joined as ${role}`;
    case 'role_changed':
      return e.subject_role === 'pending' ? `${actor} took away access from ${subject}` : `${actor} made ${subject} ${role}`;
    case 'member_removed':
      return `${actor} removed ${subject}`;
    case 'account_deleted':
      return `${start} deleted their account`;
  }
}

/** For the owner: who did something sensitive, newest first. Append-only in the database. */
export function AccessLogCard({ version }: { version: number }) {
  const [shown, setShown] = useState(PAGE);
  const { data, error, loading, reload } = useLoad(async () => {
    const [entries, people] = await Promise.all([
      supabase
        .from('access_log')
        .select('id, at, actor_id, action, subject_id, subject_role')
        .order('at', { ascending: false })
        .order('id')
        .limit(shown + 1),
      supabase.from('org_people').select('id, full_name, email, deactivated_at'),
    ]);
    const names: Names = {};
    for (const p of must(people) as { id: string; full_name: string | null; email: string; deactivated_at: string | null }[]) {
      // A deleted account that worked jobs keeps its name, but its email is only a placeholder.
      const name = p.full_name?.trim() || (p.deactivated_at ? '' : p.email);
      if (name) names[p.id] = name;
    }
    return { entries: must(entries) as AccessLogEntry[], names };
  }, [shown, version]);

  return (
    <>
      <Heading>Access log</Heading>
      <ErrorText>{error ? `Couldn't load the log: ${error}` : null}</ErrorText>
      {error ? <Button title="Try again" variant="secondary" onPress={reload} /> : null}
      {loading && !data ? <Loading /> : null}
      {data && !error ? (
        <Card>
          <ThemedText type="small" themeColor="textSecondary">
            Owners&apos; sign-in changes, invites, and who was given or lost access. Entries can&apos;t be edited or deleted.
            Looking at records is not listed.
          </ThemedText>
          {data.entries.length ? null : <ThemedText type="small">Nothing yet.</ThemedText>}
          {data.entries.slice(0, shown).map((entry) => (
            <View key={entry.id} style={styles.entry}>
              <ThemedText type="smallBold">{entryText(entry, data.names)}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {new Date(entry.at).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' })}
              </ThemedText>
            </View>
          ))}
          {data.entries.length > shown ? (
            <Button title="Show older" variant="secondary" busy={loading} onPress={() => setShown((n) => n + PAGE * 2)} />
          ) : null}
        </Card>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({ entry: { gap: 2 } });
