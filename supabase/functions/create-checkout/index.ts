// Creates a Stripe Checkout session for the balance of a sent invoice.
//
// The session is created on the invoice's business's own connected Stripe account (Stripe Connect, direct
// charge), so the money goes to that business. Org #1 is the platform's own business and charges on the
// platform account. A business that hasn't connected an account that can take charges gets a clear refusal.
//
// Runs as the signed-in caller (their JWT is forwarded), so row-level security decides whether
// they may see the invoice: the owner, or the invoice's own client. The amount always comes from
// the database, never from the request.
//
// Env: STRIPE_SECRET_KEY, APP_URL (where the web app is served, for the return links).
// SUPABASE_URL and the project's publishable key are provided by Supabase.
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
    if (!authorization) return json({ error: 'Sign in to pay this invoice.' }, 401);

    const { invoice_id: invoiceId } = await req.json().catch(() => ({}));
    if (typeof invoiceId !== 'string') return json({ error: 'invoice_id is required.' }, 400);

    const db = createClient(requireEnv('SUPABASE_URL'), projectKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY'), {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false },
    });

    // Platform JWT verification is off (it only accepts tokens signed with the legacy secret, and this
    // project signs sessions with an ECC key), so confirm the caller here before touching Stripe.
    const { data: userData, error: userError } = await db.auth.getUser(authorization.replace(/^Bearer\s+/i, ''));
    if (userError || !userData.user) return json({ error: 'Sign in to pay this invoice.' }, 401);

    const [{ data: invoice, error: invoiceError }, { data: settings, error: settingsError }] = await Promise.all([
      db.from('invoices').select('id, org_id, number, status, total_cents, paid_cents').eq('id', invoiceId).maybeSingle(),
      db.from('business_settings').select('business_name, online_payments_enabled').maybeSingle(),
    ]);
    if (invoiceError) throw invoiceError;
    if (settingsError) throw settingsError;
    if (!invoice) return json({ error: 'Invoice not found.' }, 404);
    if (!settings?.online_payments_enabled) {
      return json({ error: 'Online payments are turned off. Please pay by e-transfer or another method.' }, 403);
    }
    if (invoice.status !== 'sent') return json({ error: 'This invoice is not awaiting payment.' }, 409);

    // Members can read their business's row; the invoice is only visible inside its business anyway.
    const { data: org, error: orgError } = await db
      .from('organizations')
      .select('id, stripe_account_id, stripe_charges_enabled')
      .eq('id', invoice.org_id)
      .single();
    if (orgError) throw orgError;
    const onPlatform = org.id === DEFAULT_ORG_ID && !org.stripe_account_id;
    if (!onPlatform && !(org.stripe_account_id && org.stripe_charges_enabled)) {
      return json({ error: "Card payments aren't set up for this business yet. Please pay another way." }, 403);
    }
    const stripeAccount: string | undefined = onPlatform ? undefined : org.stripe_account_id;

    const balance = invoice.total_cents - invoice.paid_cents;
    if (balance <= 0) return json({ error: 'Nothing is owing on this invoice.' }, 409);

    const appUrl = requireEnv('APP_URL').replace(/\/+$/, '');
    const session = await stripe.checkout.sessions.create(
      {
        mode: 'payment',
        currency: 'cad',
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: 'cad',
              unit_amount: balance,
              product_data: { name: `${settings.business_name} – invoice ${invoice.number}` },
            },
          },
        ],
        client_reference_id: invoice.id,
        metadata: { invoice_id: invoice.id, invoice_number: invoice.number, org_id: org.id },
        payment_intent_data: { metadata: { invoice_id: invoice.id, invoice_number: invoice.number, org_id: org.id } },
        success_url: `${appUrl}/invoice/${invoice.id}?payment=success`,
        cancel_url: `${appUrl}/invoice/${invoice.id}?payment=cancelled`,
      },
      // Repeated taps for the same balance reuse one session (Stripe keeps keys for 24 h),
      // so a client can't accidentally open two payable sessions for the same amount.
      { idempotencyKey: `checkout-${invoice.id}-${balance}-${stripeAccount ?? 'platform'}`, stripeAccount },
    );

    return json({ url: session.url });
  } catch (e) {
    console.error('[create-checkout] failed', e);
    return json({ error: e instanceof Error ? e.message : 'Could not start the payment.' }, 500);
  }
});
