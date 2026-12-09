import { useState } from 'react';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chips, ErrorText, Field } from '@/components/ui';
import { isValidDate, localDateKey } from '@/lib/format';
import { WINDOW_OPTIONS } from '@/lib/requests';
import { supabase } from '@/lib/supabase';
import type { TimeWindow } from '@/lib/types';

/** Client asks the owner to move or cancel one of their upcoming jobs. */
export function ChangeRequest({ jobId }: { jobId: string }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [date, setDate] = useState('');
  const [timeWindow, setTimeWindow] = useState<TimeWindow>('any');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const dateOk = date.trim() === '' || (isValidDate(date) && date >= localDateKey(new Date()));

  async function send() {
    setBusy(true);
    setError(null);
    const { error } = await supabase.rpc('request_job_change', {
      p_job_id: jobId,
      p_message: message,
      p_preferred_date: date.trim() || null,
      p_time_window: timeWindow,
    });
    setBusy(false);
    if (error) {
      console.error('[change-request] failed', error);
      setError(error.message);
      return;
    }
    setSent(true);
    setOpen(false);
  }

  if (sent) {
    return (
      <ThemedText type="small" themeColor="success">
        Change request sent. You&apos;ll see the reply under Book.
      </ThemedText>
    );
  }
  if (!open) return <Button title="Request a change" variant="secondary" onPress={() => setOpen(true)} />;

  return (
    <Card>
      <Field
        label="What would you like changed?"
        value={message}
        onChangeText={setMessage}
        multiline
        placeholder="e.g. Please move to Friday, or cancel this visit"
      />
      <Field label="New date (optional)" value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" autoCapitalize="none" />
      <Chips options={WINDOW_OPTIONS} value={timeWindow} onChange={setTimeWindow} />
      {!dateOk ? <ErrorText>Date as YYYY-MM-DD, today or later.</ErrorText> : null}
      <ErrorText>{error}</ErrorText>
      <Button title="Send" disabled={!message.trim() || !dateOk} busy={busy} onPress={send} />
      <Button title="Cancel" variant="secondary" onPress={() => setOpen(false)} />
    </Card>
  );
}
