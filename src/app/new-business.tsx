import { router } from 'expo-router';
import { useState } from 'react';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, ErrorText, Field, Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { parseRate } from '@/lib/money';
import { bookingLink } from '@/lib/org';
import { supabase } from '@/lib/supabase';

const SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;

/** "Sparkle & Shine Cleaning" → "sparkle-shine-cleaning". */
function slugify(name: string) {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

function deviceTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Toronto';
  } catch (e) {
    console.warn('[new-business] no device time zone', e);
    return 'America/Toronto';
  }
}

/**
 * Any signed-in user can start a business (create_organization: one per hour). They become its owner and
 * the app switches to it; standard checklists are one tap away in More → Checklists.
 */
export default function NewBusiness() {
  const { refreshProfile } = useAuth();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [timezone, setTimezone] = useState(deviceTimeZone);
  const [tax, setTax] = useState('13');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const link = slugEdited ? slug : slugify(name);
  const rateBp = parseRate(tax);
  const valid = name.trim().length >= 2 && SLUG.test(link) && !!timezone.trim() && rateBp !== null;

  async function create() {
    setBusy(true);
    setError(null);
    const { error } = await supabase.rpc('create_organization', {
      p_name: name.trim(),
      p_slug: link,
      p_timezone: timezone.trim(),
      p_tax_rate_bp: rateBp,
    });
    if (error) {
      console.error('[new-business] create_organization failed', error);
      setError(error.message);
      setBusy(false);
      return;
    }
    await refreshProfile();
    setBusy(false);
    router.replace('/');
  }

  return (
    <Screen>
      <ThemedText>
        Start your own cleaning business here. You become its owner; your other businesses stay in the account menu.
      </ThemedText>
      <Card>
        <Field label="Business name" value={name} onChangeText={setName} placeholder="e.g. Sparkle Cleaning" />
        <Field
          label="Booking link"
          value={link}
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={(v) => {
            setSlugEdited(true);
            setSlug(v.toLowerCase());
          }}
          hint={
            SLUG.test(link)
              ? `Customers book at ${bookingLink(link)}`
              : 'Lowercase letters, digits and dashes (at least 2).'
          }
        />
        <Field
          label="Time zone"
          value={timezone}
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setTimezone}
          hint="Recurring job times use this zone, e.g. America/Toronto or America/Vancouver."
        />
        <Field
          label="Tax rate (%)"
          value={tax}
          keyboardType="decimal-pad"
          onChangeText={setTax}
          hint="Ontario HST is 13%. Set 0 if you aren't registered. You can change it in Settings."
        />
      </Card>
      <ErrorText>{error}</ErrorText>
      <Button title="Create business" icon="plus" disabled={!valid} busy={busy} onPress={create} />
      <ThemedText type="small" themeColor="textSecondary">
        Next: add standard checklists (More → Checklists), invite cleaners (More → Team) and share your booking link.
      </ThemedText>
    </Screen>
  );
}
