// Connects the caller's business to its own Stripe account (Stripe Connect, Standard account, direct charges).
//
// POST { action: 'onboard' }  → creates the business's Stripe account once, then returns an Account Link URL
//                               where the owner signs in to (or sets up) Stripe and finishes onboarding.
// POST { action: 'status' }   → asks Stripe whether the account can take charges, stores it, returns it.
//
// Owner-only. Runs as the signed-in caller for every read (row-level security decides what they see); only the
// two service-role functions set_stripe_account / set_stripe_charges_enabled write the account fields.
// Org #1 (the platform's own business) charges on the platform account and is never connected here.
//
// Env: STRIPE_SECRET_KEY (the platform's key), APP_URL (where the web app is served, for the return links).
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

const DEFAULT_ORG_ID = '00000000-0000-4000-8000-000000000001';
const stripe = new Stripe(requireEnv('STRIPE_SECRET_KEY'), { httpClient: Stripe.createFetchHttpClient() });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405);

  try {
    const authorization = req.headers.get('Authorization');
    if (!authorization) return json({ error: 'Sign in first.' }, 401);
    const { action } = await req.json().catch(() => ({}));
    if (action !== 'onboard' && action !== 'status') return json({ error: "action must be 'onboard' or 'status'." }, 400);

    const db = createClient(requireEnv('SUPABASE_URL'), projectKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY'), {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false },
    });
    // Platform JWT verification is off (this project signs sessions with an ECC key), so confirm the caller here.
    const { data: userData, error: userError } = await db.auth.getUser(authorization.replace(/^Bearer\s+/i, ''));
    if (userError || !userData.user) return json({ error: 'Sign in first.' }, 401);

    const [{ data: orgId, error: orgError }, { data: isOwner, error: ownerError }] = await Promise.all([
      db.rpc('current_org'),
      db.rpc('is_owner'),
    ]);
    if (orgError) throw orgError;
    if (ownerError) throw ownerError;
    if (!orgId || !isOwner) return json({ error: 'Only the business owner can connect Stripe.' }, 403);
    if (orgId === DEFAULT_ORG_ID) {
      return json({ error: 'This business takes card payments on the platform Stripe account already.' }, 409);
    }

    const { data: org, error: readError } = await db
      .from('organizations')
      .select('id, name, stripe_account_id, stripe_charges_enabled')
      .eq('id', orgId)
      .single();
    if (readError) throw readError;

    const admin = createClient(requireEnv('SUPABASE_URL'), projectKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false },
    });

    if (action === 'status') {
      if (!org.stripe_account_id) return json({ connected: false, charges_enabled: false });
      const account = await stripe.accounts.retrieve(org.stripe_account_id);
      const { error } = await admin.rpc('set_stripe_charges_enabled', {
        p_account: account.id,
        p_enabled: account.charges_enabled,
      });
      if (error) throw error;
      return json({ connected: true, charges_enabled: account.charges_enabled, details_submitted: account.details_submitted });
    }

    let accountId: string | null = org.stripe_account_id;
    if (!accountId) {
      // The idempotency key makes a double tap (or a retry within 24 h) return the same new account.
      const account = await stripe.accounts.create(
        {
          type: 'standard',
          country: 'CA',
          email: userData.user.email ?? undefined,
          business_profile: { name: org.name },
          metadata: { org_id: org.id },
        },
        { idempotencyKey: `connect-account-${org.id}` },
      );
      const { data: stored, error } = await admin.rpc('set_stripe_account', { p_org: org.id, p_account: account.id });
      if (error) throw error;
      accountId = stored as string;
    }

    const appUrl = requireEnv('APP_URL').replace(/\/+$/, '');
    const link = await stripe.accountLinks.create({
      account: accountId,
      type: 'account_onboarding',
      refresh_url: `${appUrl}/owner?stripe=refresh`,
      return_url: `${appUrl}/owner?stripe=return`,
    });
    return json({ url: link.url });
  } catch (e) {
    console.error('[stripe-connect] failed', e);
    return json({ error: e instanceof Error ? e.message : 'Could not connect Stripe.' }, 500);
  }
});
