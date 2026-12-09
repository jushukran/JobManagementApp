import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { Button, ErrorText, Field, Screen } from '@/components/ui';
import { supabase } from '@/lib/supabase';

export default function NewProperty() {
  const { clientId } = useLocalSearchParams<{ clientId: string }>();
  const [label, setLabel] = useState('Home');
  const [address, setAddress] = useState('');
  const [accessNotes, setAccessNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    const { error } = await supabase.from('properties').insert({
      client_id: clientId,
      label: label.trim() || 'Home',
      address: address.trim(),
      access_notes: accessNotes.trim() || null,
    });
    setBusy(false);
    if (error) {
      console.error('[properties] create failed', error);
      setError(error.message);
      return;
    }
    router.back();
  }

  return (
    <Screen>
      <Field label="Label" value={label} onChangeText={setLabel} placeholder="Home, Cottage, Office…" />
      <Field label="Address" value={address} onChangeText={setAddress} autoFocus />
      <Field label="Access notes" value={accessNotes} onChangeText={setAccessNotes} placeholder="Lockbox code, parking, pets…" multiline />
      <ErrorText>{error}</ErrorText>
      <Button title="Save property" disabled={!address.trim() || !clientId} busy={busy} onPress={save} />
    </Screen>
  );
}
