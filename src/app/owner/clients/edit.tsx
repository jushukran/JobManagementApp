import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { ThemedText } from '@/components/themed-text';
import { Button, ConfirmButton, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { useUnsavedGuard } from '@/components/unsaved-guard';
import { supabase } from '@/lib/supabase';
import type { Client } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

export default function EditClient() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data, error: loadError } = useLoad(async () => {
    const c = must(await supabase.from('clients').select('*').eq('id', id).single()) as Client;
    setName(c.name);
    setEmail(c.email ?? '');
    setPhone(c.phone ?? '');
    setNotes(c.notes ?? '');
    return c;
  }, [id]);
  const guard = useUnsavedGuard([name, email, phone, notes], !!data);

  async function save() {
    setBusy('save');
    setError(null);
    const { error } = await supabase
      .from('clients')
      .update({ name: name.trim(), email: email.trim() || null, phone: phone.trim() || null, notes: notes.trim() || null })
      .eq('id', id);
    setBusy(null);
    if (error) {
      console.error('[clients] update failed', error);
      setError(error.message.includes('clients_email_key') ? 'Another client already uses that email.' : error.message);
      return;
    }
    guard.leave(() => router.back());
  }

  async function remove() {
    setBusy('delete');
    setError(null);
    const { error } = await supabase.rpc('delete_client', { p_id: id });
    setBusy(null);
    if (error) {
      console.error('[clients] delete_client failed', error);
      setError(error.message);
      return;
    }
    guard.leave(() => router.dismissTo('/owner'));
  }

  if (!data) return <Screen>{loadError ? <ErrorText>{loadError}</ErrorText> : <Loading />}</Screen>;

  return (
    <Screen>
      <Field label="Name" value={name} onChangeText={setName} />
      <Field
        label="Email"
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        keyboardType="email-address"
        hint={
          data.profile_id
            ? 'They already have a portal login; changing this doesn’t change the email they sign in with.'
            : 'If the client signs up with this email they get portal access to their bookings.'
        }
      />
      <Field label="Phone" value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
      <Field label="Notes" value={notes} onChangeText={setNotes} multiline />
      <ErrorText>{error}</ErrorText>
      <Button title="Save client" disabled={!name.trim() || busy !== null} busy={busy === 'save'} onPress={save} />

      <Heading>Delete</Heading>
      <ThemedText type="small" themeColor="textSecondary">
        Only a client with no jobs, quotes, invoices or portal login can be deleted. Their properties, schedules and
        requests go with them.
      </ThemedText>
      <ConfirmButton
        title="Delete client"
        effect={`Delete ${data.name} with their properties, schedules and requests? This can’t be undone.`}
        busy={busy === 'delete'}
        onConfirm={remove}
      />
      {guard.prompt}
    </Screen>
  );
}
