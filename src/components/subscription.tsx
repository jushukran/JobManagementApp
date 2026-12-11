import { useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button, Card, ErrorText } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import { formatDay } from '@/lib/format';
import { supabase } from '@/lib/supabase';
import type { OrgSubscription } from '@/lib/types';
import { must, useLoad } from '@/lib/use-load';

const DAY_MS = 24 * 60 * 60 * 1000;
const WARN_DAYS = 5;

/** The current business's subscription row (RLS: its members) and whether it may write (org_active). */
export function useSubscription() {
  const { profile } = useAuth();
  const orgId = profile?.active_org_id;
  const { data, error, reload } = useLoad(async () => {
    if (!orgId) return null;
    const [row, active] = await Promise.all([
      supabase.from('org_subscriptions').select('*').maybeSingle(),
      supabase.rpc('org_active'),
    ]);
    return { sub: must(row) as OrgSubscription | null, active: must(active) === true };
  }, [orgId]);
  return { sub: data?.sub ?? null, active: data?.active ?? true, loaded: !!data, error, reload };
}

async function openBilling(action: 'subscribe' | 'manage') {
  const { data, error } = await supabase.functions.invoke<{ url?: string; error?: string }>('billing', { body: { action } });
  if (error || !data?.url) {
    console.error(`[billing] ${action} failed`, error ?? data);
    throw new Error(data?.error ?? error?.message ?? 'Billing is not reachable right now.');
  }
  await Linking.openURL(data.url);
}

/** A new Checkout makes sense unless a live Stripe subscription exists (then the portal manages it). */
function canSubscribe(sub: OrgSubscription | null) {
  if (!sub || sub.status === 'comped') return false;
  return !(sub.stripe_subscription_id && ['active', 'trialing', 'past_due'].includes(sub.status));
}

function trialDaysLeft(sub: OrgSubscription | null) {
  if (sub?.status !== 'trialing' || !sub.trial_ends_at) return null;
  return Math.max(0, Math.ceil((new Date(sub.trial_ends_at).getTime() - Date.now()) / DAY_MS));
}

/**
 * Strip at the top of each home: read-only notice when the business's subscription has lapsed, and for the
 * owner a reminder near the end of the trial. Nothing otherwise.
 */
export function SubscriptionBanner() {
  const theme = useTheme();
  const { profile } = useAuth();
  const { sub, active, loaded } = useSubscription();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isOwner = profile?.role === 'owner';
  const daysLeft = trialDaysLeft(sub);
  const trialEnding = isOwner && active && daysLeft !== null && daysLeft <= WARN_DAYS && !sub?.stripe_subscription_id;
  if (!loaded || (active && !trialEnding)) return null;

  async function subscribe() {
    setBusy(true);
    setError(null);
    try {
      await openBilling(canSubscribe(sub) ? 'subscribe' : 'manage');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }

  const message = !active
    ? isOwner
      ? 'Your subscription has lapsed. The app is read-only until you subscribe; nothing has been deleted.'
      : 'This business is read-only for now (its subscription has lapsed). You can still check out of a job.'
    : `Your free trial ends in ${daysLeft} day${daysLeft === 1 ? '' : 's'}. Subscribe to keep things running.`;

  return (
    <View style={[styles.banner, { backgroundColor: active ? theme.tintSoft : theme.dangerSoft }]}>
      <ThemedText type="small">{message}</ThemedText>
      <ErrorText>{error}</ErrorText>
      {isOwner ? (
        <Button title={canSubscribe(sub) ? 'Subscribe' : 'Update payment'} icon="credit-card" busy={busy} onPress={subscribe} />
      ) : null}
    </View>
  );
}

const STATUS: Record<OrgSubscription['status'], string> = {
  comped: 'Free of charge',
  trialing: 'Free trial',
  active: 'Active',
  past_due: 'Payment overdue',
  canceled: 'Cancelled',
  incomplete: 'Waiting for the first payment',
  incomplete_expired: 'First payment failed',
  unpaid: 'Unpaid',
  paused: 'Paused',
};

/** Settings card for the owner: plan status, subscribe, manage (Stripe Customer Portal). */
export function SubscriptionCard() {
  const { sub, active, loaded, error } = useSubscription();
  const [busy, setBusy] = useState<'subscribe' | 'manage' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  if (!loaded || !sub) return <ErrorText>{error}</ErrorText>;

  async function run(action: 'subscribe' | 'manage') {
    setBusy(action);
    setActionError(null);
    try {
      await openBilling(action);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    }
    setBusy(null);
  }

  const daysLeft = trialDaysLeft(sub);
  const detail =
    sub.status === 'comped'
      ? 'This business uses the app free of charge.'
      : sub.status === 'trialing' && sub.trial_ends_at
        ? `Trial ends ${formatDay(sub.trial_ends_at)}${daysLeft !== null ? ` (${daysLeft} days)` : ''}.`
        : sub.current_period_end
          ? `${sub.status === 'active' ? 'Renews' : 'Paid until'} ${formatDay(sub.current_period_end)}.`
          : '';

  return (
    <Card>
      <ThemedText type="smallBold">Subscription: {STATUS[sub.status]}</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {detail} {active ? '' : 'The app is read-only until you subscribe.'}
      </ThemedText>
      <ErrorText>{error ?? actionError}</ErrorText>
      {canSubscribe(sub) ? (
        <Button title="Subscribe" icon="credit-card" busy={busy === 'subscribe'} disabled={busy !== null} onPress={() => run('subscribe')} />
      ) : null}
      {sub.stripe_customer_id && sub.status !== 'comped' ? (
        <Button
          title="Manage subscription"
          variant="secondary"
          busy={busy === 'manage'}
          disabled={busy !== null}
          onPress={() => run('manage')}
        />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  banner: { paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, gap: Spacing.two },
});
