import { router } from 'expo-router';
import { useState } from 'react';

import { ThemedText } from '@/components/themed-text';
import { Button, ErrorText, Field, Heading, Screen } from '@/components/ui';
import { useUnsavedGuard } from '@/components/unsaved-guard';
import { supabase } from '@/lib/supabase';

export default function NewClient() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [address, setAddress] = useState('');
  const [accessNotes, setAccessNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedClientId, setSavedClientId] = useState<string | null>(null);
  const guard = useUnsavedGuard([name, email, phone, notes, address, accessNotes]);

  async function save() {
    setBusy(true);
    setError(null);
    const { data: client, error } = await supabase
      .from('clients')
      .insert({
        name: name.trim(),
        email: email.trim() || null,
        phone: phone.trim() || null,
        notes: notes.trim() || null,
      })
      .select('id')
      .single();
    if (error) {
      console.error('[clients] create failed', error);
      setError(error.message.includes('clients_email_key') ? 'Another client already uses that email.' : error.message);
      setBusy(false);
      return;
    }
    if (address.trim()) {
      const { error: propError } = await supabase.from('properties').insert({
        client_id: client.id,
        address: address.trim(),
        access_notes: accessNotes.trim() || null,
      });
      if (propError) {
        console.error('[clients] first property create failed', propError);
        setSavedClientId(client.id);
        guard.saved();
        setError(`Client saved, but the property wasn't: ${propError.message}. Add it from the client page.`);
        setBusy(false);
        return;
      }
    }
    setBusy(false);
    guard.leave(() => router.replace(`/owner/clients/${client.id}`));
  }

  return (
    <Screen>
      <Field label="Name" value={name} onChangeText={setName} autoFocus />
      <Field
        label="Email"
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        keyboardType="email-address"
        hint="If the client signs up with this email they get portal access to their bookings."
      />
      <Field label="Phone" value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
      <Field label="Notes" value={notes} onChangeText={setNotes} multiline />
      <Heading>First property (optional)</Heading>
      <Field label="Address" value={address} onChangeText={setAddress} />
      <Field label="Access notes" value={accessNotes} onChangeText={setAccessNotes} placeholder="Lockbox code, parking, pets…" multiline />
      <ErrorText>{error}</ErrorText>
      {savedClientId ? (
        <Button title="Open client" onPress={() => router.replace(`/owner/clients/${savedClientId}`)} />
      ) : (
        <Button title="Save client" disabled={!name.trim()} busy={busy} onPress={save} />
      )}
      <ThemedText type="small" themeColor="textSecondary">
        You can add more properties and schedules on the client page.
      </ThemedText>
      {guard.prompt}
    </Screen>
  );
}
