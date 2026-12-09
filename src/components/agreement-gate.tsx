import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, ErrorText, Field, Icon, Screen } from '@/components/ui';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import { formatDay } from '@/lib/format';
import { supabase } from '@/lib/supabase';
import type { ContractorAgreement } from '@/lib/types';

/** Shown instead of the cleaner's home until they sign the current agreement. */
export function AgreementGate({ agreement, onSigned }: { agreement: ContractorAgreement; onSigned: () => Promise<void> }) {
  const { profile, signOut } = useAuth();
  const theme = useTheme();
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
      <View style={styles.head}>
        <View style={[styles.headIcon, { backgroundColor: theme.tintSoft }]}>
          <Icon name="file-signature" size={24} color={theme.tint} />
        </View>
        <View style={styles.flex}>
          <ThemedText type="subtitle">{agreement.title}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Version {agreement.version} · published {formatDay(agreement.published_at)}
          </ThemedText>
        </View>
      </View>
      <ThemedText themeColor="textSecondary">Please read and sign before your next job.</ThemedText>
      <Card>
        <ThemedText style={styles.body}>{agreement.body}</ThemedText>
      </Card>
      <Field
        label="Type your full name to sign"
        value={name}
        onChangeText={setName}
        autoComplete="name"
        textContentType="name"
      />
      <ErrorText>{error}</ErrorText>
      <Button title="I agree and sign" icon="signature" disabled={name.trim().length < 2} busy={busy} onPress={sign} />
      <Button title="Sign out" variant="secondary" icon="log-out" onPress={signOut} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 8 },
  headIcon: { width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  body: { lineHeight: 26 },
});
