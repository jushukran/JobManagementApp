import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { StripeConnectCard } from '@/components/owner/stripe-connect-card';
import { SubscriptionCard } from '@/components/subscription';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, Chips, ErrorText, Field, Heading, Loading, Screen } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import { isHexColor } from '@/lib/brand';
import { bookingLink, logoUrl, removeUnusedLogos, uploadLogo } from '@/lib/org';
import { formatDate } from '@/lib/documents';
import { formatDay, isValidDate } from '@/lib/format';
import { formatRate, parseRate } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import type { BusinessSettings, ContractorAgreement, PayPeriodKind } from '@/lib/types';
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
      <BrandingForm />
      <Agreement />
      <Heading>Sign-in and security</Heading>
      <Button title="Two-step sign-in and access log" icon="shield-check" variant="secondary" onPress={() => router.push('/security')} />
      <Button title="Sign out" variant="secondary" onPress={signOut} />
    </Screen>
  );
}

function BusinessForm() {
  const { refreshProfile } = useAuth();
  const [form, setForm] = useState<Record<string, string>>({});
  const [online, setOnline] = useState(false);
  const [payPeriod, setPayPeriod] = useState<PayPeriodKind>('biweekly');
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
      pay_period_anchor: s.pay_period_anchor,
    });
    setPayPeriod(s.pay_period);
    setOnline(s.online_payments_enabled);
    return s;
  }, []);

  const set = (key: string) => (value: string) => {
    setSaved(false);
    setForm((f) => ({ ...f, [key]: value }));
  };
  const rateBp = parseRate(form.tax_rate ?? '');
  const terms = Number(form.payment_terms_days);
  const anchorOk = isValidDate((form.pay_period_anchor ?? '').trim());
  const valid =
    (form.business_name ?? '').trim().length > 0 &&
    rateBp !== null &&
    Number.isInteger(terms) &&
    terms >= 0 &&
    terms <= 365 &&
    anchorOk;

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
        pay_period: payPeriod,
        pay_period_anchor: form.pay_period_anchor.trim(),
      })
      .eq('id', true);
    setBusy(false);
    if (error) {
      console.error('[settings] save failed', error);
      setError(error.message);
      return;
    }
    setSaved(true);
    // The org's display name follows the business name; pick it up for the header.
    await refreshProfile();
  }

  if (!data) return loading ? <Loading /> : <ErrorText>{loadError}</ErrorText>;

  return (
    <>
      <Heading>Subscription</Heading>
      <SubscriptionCard />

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

      <Heading>Pay period</Heading>
      <Chips
        options={[
          { value: 'weekly', label: 'Weekly' },
          { value: 'biweekly', label: 'Every 2 weeks' },
        ]}
        value={payPeriod}
        onChange={(v) => {
          setSaved(false);
          setPayPeriod(v);
        }}
      />
      <Field
        label="A period starts on (YYYY-MM-DD)"
        value={form.pay_period_anchor}
        onChangeText={set('pay_period_anchor')}
        hint={`Any past or future first day of a pay period. Cleaners see "This pay period" and an estimate of their pay from it${anchorOk ? ` (one starts ${formatDate(form.pay_period_anchor.trim())})` : ''}.`}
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
        Turn on once your Stripe account below is ready. Clients then see “Pay online by card” on sent invoices.
      </ThemedText>
      <StripeConnectCard />

      {!valid ? <ErrorText>Name is required; rate like 13; terms 0–365 days; pay period start as YYYY-MM-DD.</ErrorText> : null}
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

const SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;

/** Booking link, time zone, colours and logo of the active org (update_organization). */
function BrandingForm() {
  const theme = useTheme();
  const { org, refreshProfile } = useAuth();
  const [slug, setSlug] = useState(org?.slug ?? '');
  const [timezone, setTimezone] = useState(org?.timezone ?? 'America/Toronto');
  const [primary, setPrimary] = useState(org?.brand_primary ?? '');
  const [accent, setAccent] = useState(org?.brand_accent ?? '');
  const [header, setHeader] = useState(org?.brand_header ?? '');
  const [logo, setLogo] = useState<string | null>(org?.logo_path ?? null);
  const [busy, setBusy] = useState<'save' | 'logo' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  if (!org) return null;

  const cleanSlug = slug.trim().toLowerCase();
  const colourOk = (v: string) => v.trim() === '' || isHexColor(v.trim());
  const valid = SLUG.test(cleanSlug) && timezone.trim() !== '' && colourOk(primary) && colourOk(accent) && colourOk(header);
  const edit = (setter: (v: string) => void) => (v: string) => {
    setSaved(false);
    setter(v);
  };

  async function pickLogo() {
    setBusy('logo');
    setError(null);
    try {
      const path = await uploadLogo(org!.id);
      if (path) {
        setSaved(false);
        setLogo(path);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setBusy('save');
    setError(null);
    const { error } = await supabase.rpc('update_organization', {
      p_slug: cleanSlug,
      p_timezone: timezone.trim(),
      p_brand_primary: primary.trim(),
      p_brand_accent: accent.trim(),
      p_brand_header: header.trim(),
      p_logo_path: logo ?? '',
    });
    setBusy(null);
    if (error) {
      console.error('[settings] update_organization failed', error);
      setError(error.message);
      return;
    }
    setSaved(true);
    await removeUnusedLogos(org!.id, logo);
    await refreshProfile();
  }

  const swatch = (value: string) =>
    isHexColor(value.trim()) ? (
      <View style={[styles.swatch, { backgroundColor: value.trim(), borderColor: theme.border }]} />
    ) : null;
  const url = logoUrl(logo);

  return (
    <>
      <Heading>Branding and booking link</Heading>
      <Field
        label="Booking link"
        value={slug}
        onChangeText={edit(setSlug)}
        autoCapitalize="none"
        hint={`New customers book at ${bookingLink(cleanSlug || 'your-name')}`}
      />
      <Field
        label="Time zone"
        value={timezone}
        onChangeText={edit(setTimezone)}
        autoCapitalize="none"
        hint="Recurring job times and “today” use this zone, e.g. America/Toronto or America/Vancouver."
      />
      <View style={styles.colourRow}>
        <View style={styles.flex}>
          <Field label="Button colour" value={primary} onChangeText={edit(setPrimary)} autoCapitalize="none" placeholder="#1D65B9" />
        </View>
        {swatch(primary)}
      </View>
      <View style={styles.colourRow}>
        <View style={styles.flex}>
          <Field label="Accent colour" value={accent} onChangeText={edit(setAccent)} autoCapitalize="none" placeholder="#FFE823" />
        </View>
        {swatch(accent)}
      </View>
      <View style={styles.colourRow}>
        <View style={styles.flex}>
          <Field label="Header colour" value={header} onChangeText={edit(setHeader)} autoCapitalize="none" placeholder="#0F3664" />
        </View>
        {swatch(header)}
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        Colours as #RRGGBB; leave blank for the default. Text on them switches between white and dark automatically.
      </ThemedText>
      {url ? <Image source={{ uri: url }} style={styles.logo} contentFit="contain" accessibilityLabel="Business logo" /> : null}
      <Button title={logo ? 'Change logo' : 'Add logo'} icon="image" variant="secondary" busy={busy === 'logo'} onPress={pickLogo} />
      {logo ? (
        <Button
          title="Remove logo"
          variant="secondary"
          onPress={() => {
            setSaved(false);
            setLogo(null);
          }}
        />
      ) : null}
      {!valid ? <ErrorText>Booking link: 2–63 lowercase letters, digits or dashes. Colours as #RRGGBB.</ErrorText> : null}
      <ErrorText>{error}</ErrorText>
      {saved ? (
        <ThemedText type="small" themeColor="success">
          Saved.
        </ThemedText>
      ) : null}
      <Button title="Save branding" disabled={!valid || busy !== null} busy={busy === 'save'} onPress={save} />
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  colourRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  swatch: { width: 36, height: 36, borderRadius: Radius.sm, borderWidth: StyleSheet.hairlineWidth, marginTop: Spacing.three },
  logo: { width: 160, height: 80, alignSelf: 'flex-start' },
});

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
      supabase.from('org_people').select('id').eq('role', 'cleaner').is('deactivated_at', null),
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
