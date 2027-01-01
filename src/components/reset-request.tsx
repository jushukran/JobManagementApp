import { useState } from 'react';
import { Keyboard } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, ErrorText, Field, Notice } from '@/components/ui';
import { requestPasswordReset } from '@/lib/password-reset';

/** Asks for the reset email. The answer never says whether the address has an account. */
export function ResetRequest({ email, onChangeEmail }: { email: string; onChangeEmail: (email: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const address = email.trim();
  const canSend = address.includes('@');

  async function send() {
    // It would cover the answer and "Send again".
    Keyboard.dismiss();
    setBusy(true);
    setError(null);
    setSentTo(null);
    try {
      const problem = await requestPasswordReset(address);
      if (problem) setError(problem);
      else setSentTo(address);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <ThemedText type="small">Enter the email you sign in with. We&apos;ll send you a link to choose a new password.</ThemedText>
      <Field
        label="Email"
        value={email}
        onChangeText={onChangeEmail}
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
        textContentType="emailAddress"
        onSubmitEditing={canSend && !busy ? send : undefined}
      />
      <ErrorText>{error}</ErrorText>
      {sentTo ? (
        <Notice tone="success">
          {`If ${sentTo} has an account, a link is on its way. It works once and for a limited time. Nothing after a few minutes? Check your spam folder and the spelling, then send it again.`}
        </Notice>
      ) : null}
      <Button title={sentTo ? 'Send again' : 'Send link'} icon="mail" onPress={send} busy={busy} disabled={!canSend} />
    </>
  );
}
