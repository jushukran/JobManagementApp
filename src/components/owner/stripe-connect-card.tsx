import { useState } from 'react';
import { Linking } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, ErrorText } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { must, useLoad } from '@/lib/use-load';

type Status = { connected: boolean; charges_enabled: boolean; details_submitted?: boolean };

async function callConnect<T>(action: 'onboard' | 'status'): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T & { error?: string }>('stripe-connect', { body: { action } });
  if (error || !data || data.error) {
    console.error(`[stripe-connect] ${action} failed`, error ?? data);
    throw new Error(data?.error ?? error?.message ?? 'Stripe is not reachable right now.');
  }
  return data;
}

/**
 * Where this business's card payments go. Org #1 uses the platform's own Stripe account; every other business
 * connects its own (stripe-connect Edge Function → Stripe's onboarding page → back to the app).
 */
export function StripeConnectCard() {
  const { org, refreshProfile } = useAuth();
  const [busy, setBusy] = useState<'onboard' | 'status' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const accountId = org?.stripe_account_id ?? null;
  const enabled = org?.stripe_charges_enabled ?? false;

  // An account that isn't taking charges yet may have finished onboarding since; ask Stripe once per visit.
  const { data: ready, error, reload } = useLoad(async () => {
    if (accountId && !enabled) {
      const status = await callConnect<Status>('status');
      if (status.charges_enabled) await refreshProfile();
    }
    return must(await supabase.rpc('card_payments_ready')) as boolean;
  }, [accountId, enabled]);

  async function run(action: 'onboard' | 'status') {
    setBusy(action);
    setActionError(null);
    try {
      if (action === 'onboard') {
        const { url } = await callConnect<{ url: string }>('onboard');
        await Linking.openURL(url);
      } else {
        await callConnect<Status>('status');
      }
      await refreshProfile();
      await reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    }
    setBusy(null);
  }

  if (!org) return null;
  const onPlatform = !accountId && ready === true;

  return (
    <Card>
      <ThemedText type="smallBold">Stripe account</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {onPlatform
          ? "Card payments go to this app's own Stripe account."
          : !accountId
            ? 'Connect your Stripe account so card payments go straight to you. Stripe handles payouts, refunds and disputes.'
            : enabled
              ? `Connected (${accountId}). Card payments go straight to your Stripe account.`
              : `Stripe account ${accountId} isn't ready for payments yet. Finish setting it up on Stripe.`}
      </ThemedText>
      <ErrorText>{error ?? actionError}</ErrorText>
      {!onPlatform && !enabled ? (
        <Button
          title={accountId ? 'Finish Stripe setup' : 'Connect Stripe'}
          icon="link"
          busy={busy === 'onboard'}
          disabled={busy !== null}
          onPress={() => run('onboard')}
        />
      ) : null}
      {accountId ? (
        <Button
          title="Check Stripe status"
          variant="secondary"
          busy={busy === 'status'}
          disabled={busy !== null}
          onPress={() => run('status')}
        />
      ) : null}
    </Card>
  );
}
