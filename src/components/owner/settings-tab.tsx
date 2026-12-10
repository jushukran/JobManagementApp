import { useState } from 'react';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chips, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { formatDay } from '@/lib/format';
import { formatRate, parseRate } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import type { BusinessSettings, ContractorAgreement } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

const SAMPLE_AGREEMENT = `SAMPLE ONLY – replace with your own wording and have it reviewed by a lawyer or accountant before use.

1. The contractor provides cleaning services as an independent business, not as an employee.
2. The contractor decides how to carry out the work, supplies their own tools where agreed, and may accept or decline jobs.
3. The contractor is paid the agreed hourly rate for checked-in time, as shown on pay statements.
4. The contractor is responsible for their own taxes, including HST registration if required.
5. The contractor keeps client information, addresses and access codes confidential.
6. Either party may end this agreement with written notice.`;

export function SettingsTab() {
  const { signOut } = useAuth();
  return (
    <Screen>
      <BusinessForm />
      <Agreement />
      <Button title="Sign out" variant="secondary" onPress={signOut} />
    </Screen>
  );
}

function BusinessForm() {
  const [form, setForm] = useState<Record<string, string>>({});
  const [online, setOnline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const { data, error: loadError, loading } = useLoad(async () => {
    const s = must(await supabase.from('business_settings').select('*').single()) as BusinessSettings;
    setForm({
      business_name: s.business_name,
      address: s.address ?? '',
      phone: s.phone ?? '',
      email: s.email ?? '',
      hst_number: s.hst_number ?? '',
      tax_rate: String(s.tax_rate_bp / 100),
      payment_terms_days: String(s.payment_terms_days),
    });
    setOnline(s.online_payments_enabled);
    return s;
  }, []);

  const set = (key: string) => (value: string) => {
    setSaved(false);
    setForm((f) => ({ ...f, [key]: value }));
  };
  const rateBp = parseRate(form.tax_rate ?? '');
  const terms = Number(form.payment_terms_days);
  const valid =
    (form.business_name ?? '').trim().length > 0 && rateBp !== null && Number.isInteger(terms) && terms >= 0 && terms <= 365;

  async function save() {
    setBusy(true);
    setError(null);
    const blank = (v: string | undefined) => v?.trim() || null;
    const { error } = await supabase
      .from('business_settings')
      .update({
        business_name: form.business_name.trim(),
        address: blank(form.address),
        phone: blank(form.phone),
        email: blank(form.email),
        hst_number: blank(form.hst_number),
        tax_rate_bp: rateBp,
        payment_terms_days: terms,
        online_payments_enabled: online,
      })
      .eq('id', true);
    setBusy(false);
    if (error) {
      console.error('[settings] save failed', error);
      setError(error.message);
      return;
    }
    setSaved(true);
  }

  if (!data) return loading ? <Loading /> : <ErrorText>{loadError}</ErrorText>;

  return (
    <>
      <Heading>Business</Heading>
      <Field label="Business name" value={form.business_name} onChangeText={set('business_name')} />
      <Field label="Address" value={form.address} onChangeText={set('address')} multiline />
      <Field label="Phone" value={form.phone} onChangeText={set('phone')} keyboardType="phone-pad" />
      <Field
        label="Email"
        value={form.email}
        onChangeText={set('email')}
        autoCapitalize="none"
        keyboardType="email-address"
        hint="Shown to clients as where to send Interac e-Transfers."
      />

      <Heading>Tax and terms</Heading>
      <Field
        label="HST registration number"
        value={form.hst_number}
        onChangeText={set('hst_number')}
        autoCapitalize="characters"
        hint="Printed on quotes and invoices. Leave blank if you aren't registered."
      />
      <Field
        label="Default tax rate (%)"
        value={form.tax_rate}
        onChangeText={set('tax_rate')}
        keyboardType="decimal-pad"
        hint={`Ontario HST is 13%. Set 0 if you aren't registered. Applies to new drafts; currently ${formatRate(data.tax_rate_bp)}.`}
      />
      <Field
        label="Payment terms (days)"
        value={form.payment_terms_days}
        onChangeText={set('payment_terms_days')}
        keyboardType="number-pad"
      />

      <Heading>Online card payments</Heading>
      <Chips
        options={[
          { value: 'off', label: 'Off' },
          { value: 'on', label: 'On (Stripe)' },
        ]}
        value={online ? 'on' : 'off'}
        onChange={(v) => {
          setSaved(false);
          setOnline(v === 'on');
        }}
      />
      <ThemedText type="small" themeColor="textSecondary">
        Turn on only after the Stripe functions are deployed (see README). Clients then see “Pay online by card” on sent
        invoices.
      </ThemedText>

      {!valid ? <ErrorText>Name is required; rate like 13; terms 0–365 days.</ErrorText> : null}
      <ErrorText>{error}</ErrorText>
      {saved ? (
        <ThemedText type="small" themeColor="success">
          Saved.
        </ThemedText>
      ) : null}
      <Button title="Save business settings" disabled={!valid} busy={busy} onPress={save} />
    </>
  );
}

function Agreement() {
  const [title, setTitle] = useState('Independent contractor agreement');
  const [body, setBody] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data, error: loadError, loading, reload } = useLoad(async () => {
    const [current, signatures, cleaners] = await Promise.all([
      supabase.from('contractor_agreements').select('*').order('version', { ascending: false }).limit(1).maybeSingle(),
      supabase.from('agreement_acceptances').select('agreement_id, cleaner_id'),
      supabase.from('profiles').select('id').eq('role', 'cleaner').is('deactivated_at', null),
    ]);
    const agreement = must(current) as ContractorAgreement | null;
    const signed = (must(signatures) as { agreement_id: string; cleaner_id: string }[]).filter(
      (s) => s.agreement_id === agreement?.id,
    ).length;
    return { agreement, signed, cleanerCount: (must(cleaners) as { id: string }[]).length };
  }, []);

  async function publish() {
    setBusy(true);
    setError(null);
    const { error } = await supabase.rpc('publish_agreement', { p_title: title, p_body: body });
    setBusy(false);
    if (error) {
      console.error('[agreement] publish failed', error);
      setError(error.message);
      return;
    }
    setEditing(false);
    await reload();
  }

  if (!data) return loading ? <Loading /> : <ErrorText>{loadError}</ErrorText>;
  const { agreement } = data;

  return (
    <>
      <Heading>Contractor agreement</Heading>
      {agreement ? (
        <Card>
          <ThemedText type="smallBold">
            {agreement.title} · version {agreement.version}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Published {formatDay(agreement.published_at)} · signed by {data.signed} of {data.cleanerCount} cleaners
          </ThemedText>
        </Card>
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          No agreement yet. Once you publish one, each cleaner must read and sign it in the app before their next
          check-in.
        </ThemedText>
      )}

      {!editing ? (
        <Button
          title={agreement ? 'Publish a new version' : 'Write the agreement'}
          variant="secondary"
          onPress={() => {
            setTitle(agreement?.title ?? 'Independent contractor agreement');
            setBody(agreement?.body ?? SAMPLE_AGREEMENT);
            setEditing(true);
          }}
        />
      ) : (
        <>
          <Field label="Title" value={title} onChangeText={setTitle} />
          <Field label="Agreement text" value={body} onChangeText={setBody} multiline />
          {body.startsWith('SAMPLE ONLY') ? (
            <ThemedText type="small" themeColor="warning">
              This is placeholder wording, not legal advice. Replace it with your own terms before publishing.
            </ThemedText>
          ) : null}
          <ThemedText type="small" themeColor="textSecondary">
            Published versions can&apos;t be edited. Publishing asks every cleaner to sign again.
          </ThemedText>
          <ErrorText>{error}</ErrorText>
          <Button title="Publish" disabled={!title.trim() || body.trim().length < 20} busy={busy} onPress={publish} />
          <Button title="Cancel" variant="secondary" onPress={() => setEditing(false)} />
        </>
      )}
    </>
  );
}
