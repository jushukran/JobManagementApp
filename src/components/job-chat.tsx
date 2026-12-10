import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chips, ErrorText, Field, Icon } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatTime } from '@/lib/format';
import { supabase } from '@/lib/supabase';
import type { JobChat as JobChatData } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

const POLL_MS = 15_000;

// A chip ending in "…" fills the box to finish; the others send at once.
const QUICK: Record<'cleaner' | 'client', string[]> = {
  cleaner: ['On my way', 'Arrived', "Can't find key", 'Running 10 min late', 'All done'],
  client: ['Key is under the mat', 'Thanks!', 'Please skip …'],
};

const REFUSED: Record<string, string> = {
  closed: 'Chat is closed for this visit.',
  empty: 'Type a message first.',
  too_long: 'Keep it under 500 characters.',
};

/**
 * Client ↔ assigned cleaners during a visit (first check-in until 2 h after completion). The server
 * decides who may read and post; names come from job_chat(), never client contact details.
 */
export function JobChat({
  jobId,
  role,
  live,
}: {
  jobId: string;
  role: 'owner' | 'cleaner' | 'client';
  /** The visit is upcoming or underway, so the chat may open while this screen is showing. */
  live: boolean;
}) {
  const theme = useTheme();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const { data, error, reload } = useLoad(
    async () => must(await supabase.rpc('job_chat', { p_job: jobId })) as JobChatData | null,
    [jobId],
  );

  const open = data?.open ?? false;
  const poll = open || live;
  useEffect(() => {
    if (!poll) return;
    const timer = setInterval(() => {
      reload().catch((e) => console.error('[chat] poll failed', e));
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [poll, reload]);

  async function send(body: string) {
    setBusy(true);
    setSendError(null);
    const { data: res, error } = await supabase.rpc('send_job_message', { p_job: jobId, p_body: body });
    setBusy(false);
    if (error) {
      console.error('[chat] send failed', error);
      setSendError(error.message);
      return;
    }
    const result = res as { ok: boolean; reason?: string };
    if (!result.ok) {
      setSendError(REFUSED[result.reason ?? ''] ?? `Not sent (${result.reason}).`);
      return;
    }
    setText('');
    await reload();
  }

  if (error) return <ErrorText>{error}</ErrorText>;
  if (!data) return null;
  const messages = data.messages;
  if (!open && messages.length === 0 && (!live || role !== 'owner')) return null;
  const canPost = open && role !== 'owner';
  const quick = role === 'owner' ? [] : QUICK[role];

  return (
    <Card>
      <View style={styles.line}>
        <Icon name="message-circle" size={18} color={theme.tint} />
        <ThemedText type="smallBold" style={styles.flex}>
          {role === 'client' ? 'Message your cleaner' : role === 'cleaner' ? 'Message the client' : 'Visit chat'}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {open ? 'open during the visit' : 'closed'}
        </ThemedText>
      </View>

      {messages.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          {open ? 'No messages yet.' : live ? 'Opens when the cleaner checks in.' : 'Closed after this visit.'}
        </ThemedText>
      ) : null}
      {messages.map((m) => (
        <View
          key={m.id}
          style={[
            styles.bubble,
            m.mine
              ? { alignSelf: 'flex-end', backgroundColor: theme.tintSoft }
              : { alignSelf: 'flex-start', backgroundColor: theme.backgroundElement },
          ]}>
          <ThemedText type="small" themeColor="textSecondary">
            {m.mine ? 'You' : m.name} · {formatTime(m.created_at)}
          </ThemedText>
          <ThemedText>{m.body}</ThemedText>
        </View>
      ))}

      {canPost ? (
        <>
          <Chips
            options={quick.map((q) => ({ value: q, label: q }))}
            value={null}
            onChange={(q) => (q.endsWith('…') ? setText(q.replace('…', '').trimEnd() + ' ') : busy ? undefined : send(q))}
          />
          <View style={styles.compose}>
            <View style={styles.flex}>
              <Field
                label="Message"
                value={text}
                onChangeText={setText}
                maxLength={500}
                placeholder={role === 'client' ? 'e.g. Please skip the office' : 'e.g. Where is the vacuum?'}
              />
            </View>
            <Button title="Send" busy={busy} disabled={busy || !text.trim()} onPress={() => send(text)} />
          </View>
        </>
      ) : null}
      <ErrorText>{sendError}</ErrorText>
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  line: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  bubble: { maxWidth: '85%', borderRadius: Radius.md, paddingVertical: 8, paddingHorizontal: 12, gap: 2 },
  compose: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.two },
});
