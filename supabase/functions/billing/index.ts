// The business's subscription to the app (on the platform's own Stripe account, not the business's).
//
// POST { action: 'subscribe' } → a Stripe Checkout page for the one plan (STRIPE_PRICE_ID). A business still in
//                                its free trial isn't charged until the trial ends.
// POST { action: 'manage' }    → the Stripe Customer Portal (card, invoices, cancel).
//
// Owner-only. Status changes arrive later through stripe-webhook (customer.subscription.*), which is the only
// thing that marks a business active or lapsed. Org #1 is comped and has nothing to subscribe to.
//
// Env: STRIPE_SECRET_KEY, STRIPE_PRICE_ID (the plan's recurring price), APP_URL.
// SUPABASE_URL and the project's keys are provided by Supabase.
// Deploy with platform JWT verification OFF: the function verifies the caller itself (below).

import Stripe from 'npm:stripe@17';
import { createClient } from 'npm:@supabase/supabase-js@2';

// Helpers kept inline so each function is one file and can be deployed from the dashboard editor.
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set for this function`);
  return value;
}

/** A project API key: the new-style key named `default` if present, else the legacy one (retiring in 2027). */
function projectKey(newStyleVar: 'SUPABASE_PUBLISHABLE_KEYS' | 'SUPABASE_SECRET_KEYS', legacyVar: string): string {
  const dict = Deno.env.get(newStyleVar);
  if (dict) {
    const key = (JSON.parse(dict) as Record<string, string>)['default'];
    if (key) return key;
  }
  return requireEnv(legacyVar);
}

const stripe = new Stripe(requireEnv('STRIPE_SECRET_KEY'), { httpClient: Stripe.createFetchHttpClient() });
// Stripe needs a trial end at least 48 h ahead; a trial closer to its end simply starts billing now.
const MIN_TRIAL_MS = 49 * 60 * 60 * 1000;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405);

  try {
    const authorization = req.headers.get('Authorization');
    if (!authorization) return json({ error: 'Sign in first.' }, 401);
    const { action } = await req.json().catch(() => ({}));
    if (action !== 'subscribe' && action !== 'manage') return json({ error: "action must be 'subscribe' or 'manage'." }, 400);

    const db = createClient(requireEnv('SUPABASE_URL'), projectKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY'), {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false },
    });
    // Platform JWT verification is off (this project signs sessions with an ECC key), so confirm the caller here.
    const { data: userData, error: userError } = await db.auth.getUser(authorization.replace(/^Bearer\s+/i, ''));
    if (userError || !userData.user) return json({ error: 'Sign in first.' }, 401);

    const { data: isOwner, error: ownerError } = await db.rpc('is_owner');
    if (ownerError) throw ownerError;
    if (!isOwner) return json({ error: 'Only the business owner can manage the subscription.' }, 403);

    // RLS: the caller's current business only.
    const { data: sub, error: subError } = await db
      .from('org_subscriptions')
      .select('org_id, status, trial_ends_at, stripe_customer_id, stripe_subscription_id, organization:organizations(name)')
      .maybeSingle();
    if (subError) throw subError;
    if (!sub) return json({ error: 'No business selected.' }, 404);
    if (sub.status === 'comped') return json({ error: 'This business uses the app free of charge.' }, 409);

    const appUrl = requireEnv('APP_URL').replace(/\/+$/, '');
    const admin = createClient(requireEnv('SUPABASE_URL'), projectKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false },
    });

    let customer: string | null = sub.stripe_customer_id;
    if (!customer) {
      const orgName = (sub.organization as { name?: string } | null)?.name;
      const created = await stripe.customers.create(
        { email: userData.user.email ?? undefined, name: orgName, metadata: { org_id: sub.org_id } },
        { idempotencyKey: `billing-customer-${sub.org_id}` },
      );
      const { data: stored, error } = await admin.rpc('set_billing_customer', { p_org: sub.org_id, p_customer: created.id });
      if (error) throw error;
      customer = stored as string;
    }

    if (action === 'manage') {
      const portal = await stripe.billingPortal.sessions.create({ customer, return_url: `${appUrl}/owner?billing=return` });
      return json({ url: portal.url });
    }

    if (sub.stripe_subscription_id && ['active', 'trialing', 'past_due'].includes(sub.status)) {
      return json({ error: 'This business already has a subscription. Use "Manage subscription".' }, 409);
    }
    const trialEnd = sub.trial_ends_at ? new Date(sub.trial_ends_at).getTime() : 0;
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer,
      line_items: [{ price: requireEnv('STRIPE_PRICE_ID'), quantity: 1 }],
      client_reference_id: sub.org_id,
      subscription_data: {
        metadata: { org_id: sub.org_id },
        ...(trialEnd - Date.now() > MIN_TRIAL_MS ? { trial_end: Math.floor(trialEnd / 1000) } : {}),
      },
      success_url: `${appUrl}/owner?billing=success`,
      cancel_url: `${appUrl}/owner?billing=cancelled`,
    });
    return json({ url: session.url });
  } catch (e) {
    console.error('[billing] failed', e);
    return json({ error: e instanceof Error ? e.message : 'Could not open billing.' }, 500);
  }
});
