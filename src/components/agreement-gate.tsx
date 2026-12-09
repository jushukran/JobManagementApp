import { useState } from 'react';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, ErrorText, Field, Heading, Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { formatDay } from '@/lib/format';
import { supabase } from '@/lib/supabase';
import type { ContractorAgreement } from '@/lib/types';

/** Shown instead of the cleaner's home until they sign the current agreement. */
export function AgreementGate({ agreement, onSigned }: { agreement: ContractorAgreement; onSigned: () => Promise<void> }) {
  const { profile, signOut } = useAuth();
  const [name, setName] = useState(profile?.full_name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sign() {
    setBusy(true);
    setError(null);
    const { error } = await supabase.rpc('accept_agreement', { p_agreement_id: agreement.id, p_signed_name: name });
    setBusy(false);
    if (error) {
      console.error('[agreement] accept failed', error);
      setError(error.message);
      return;
    }
    await onSigned();
  }

  return (
    <Screen>
      <ThemedText type="small" themeColor="textSecondary">
        Please read and sign before your next job.
      </ThemedText>
      <Heading>
        {agreement.title} · v{agreement.version}
      </Heading>
      <Card>
        <ThemedText>{agreement.body}</ThemedText>
      </Card>
      <ThemedText type="small" themeColor="textSecondary">
        Published {formatDay(agreement.published_at)}
      </ThemedText>
      <Field
        label="Type your full name to sign"
        value={name}
        onChangeText={setName}
        autoComplete="name"
        textContentType="name"
      />
      <ErrorText>{error}</ErrorText>
      <Button title="I agree and sign" disabled={name.trim().length < 2} busy={busy} onPress={sign} />
      <Button title="Sign out" variant="secondary" onPress={signOut} />
    </Screen>
  );
}
