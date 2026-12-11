// Receives Stripe webhooks and records paid Checkout sessions against their invoice.
//
// Two endpoints can point here: the platform's own (org #1's payments) and the Connect endpoint ("events on
// connected accounts"), each with its own signing secret. Connect events carry event.account; the database
// records a payment only when that account belongs to the invoice's business (record_stripe_payment).
// account.updated keeps each business's "can take charges" flag current.
// customer.subscription.* (platform endpoint) keeps each business's subscription to the app current; the
// database turns a lapsed business read-only (org_active).
//
// Deploy with --no-verify-jwt: Stripe can't send a Supabase JWT, so authenticity comes from
// the Stripe-Signature header instead. Recording is idempotent in the database
// (record_stripe_payment), so Stripe's retries are safe.
//
// Env: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET (platform endpoint), STRIPE_CONNECT_WEBHOOK_SECRET (Connect
// endpoint; optional until Connect is set up). SUPABASE_URL and the project's secret key are provided by Supabase.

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
const cryptoProvider = Stripe.createSubtleCryptoProvider();

Deno.serve(async (req) => {
  const signature = req.headers.get('Stripe-Signature');
  if (!signature) return json({ error: 'missing signature' }, 400);

  // The signature covers the exact raw body, so read it as text before parsing.
  const body = await req.text();
  const secrets = [requireEnv('STRIPE_WEBHOOK_SECRET'), Deno.env.get('STRIPE_CONNECT_WEBHOOK_SECRET')].filter(
    (s): s is string => !!s,
  );
  let event: Stripe.Event | null = null;
  const failures: string[] = [];
  for (const secret of secrets) {
    try {
      event = await stripe.webhooks.constructEventAsync(body, signature, secret, undefined, cryptoProvider);
      break;
    } catch (e) {
      // Usually just the other endpoint's secret; reported below only if no secret verifies the body.
      failures.push(e instanceof Error ? e.message : String(e));
    }
  }
  if (!event) {
    console.error('[stripe-webhook] signature check failed for every configured secret', failures);
    return json({ error: 'invalid signature' }, 400);
  }

  const admin = createClient(requireEnv('SUPABASE_URL'), projectKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false },
  });

  if (event.type === 'account.updated') {
    const account = event.data.object as Stripe.Account;
    const { data: known, error } = await admin.rpc('set_stripe_charges_enabled', {
      p_account: account.id,
      p_enabled: account.charges_enabled,
    });
    if (error) {
      console.error('[stripe-webhook] updating account status failed', account.id, error);
      return json({ error: 'could not update account' }, 500);
    }
    return json({ account: account.id, known, charges_enabled: account.charges_enabled });
  }

  if (event.type.startsWith('customer.subscription.')) {
    if (event.account) return json({ ignored: 'subscription event from a connected account' });
    const sub = event.data.object as Stripe.Subscription & { current_period_end?: number };
    // Newer API versions moved the period end onto the subscription items.
    const periodEnd = sub.current_period_end ?? (sub.items?.data?.[0] as { current_period_end?: number } | undefined)?.current_period_end;
    const toIso = (seconds: number | null | undefined) => (seconds ? new Date(seconds * 1000).toISOString() : null);
    const customer = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
    const { data: known, error } = await admin.rpc('set_org_subscription', {
      p_customer: customer,
      p_subscription: sub.id,
      p_status: event.type === 'customer.subscription.deleted' ? 'canceled' : sub.status,
      p_trial_end: toIso(sub.trial_end),
      p_period_end: toIso(periodEnd),
    });
    if (error) {
      console.error('[stripe-webhook] updating subscription failed', sub.id, error);
      return json({ error: 'could not update subscription' }, 500);
    }
    if (!known) console.error('[stripe-webhook] subscription for an unknown or comped customer', customer, sub.id);
    return json({ subscription: sub.id, known });
  }

  if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.async_payment_succeeded') {
    return json({ ignored: event.type });
  }

  const session = event.data.object as Stripe.Checkout.Session;
  if (session.mode === 'subscription') {
    return json({ ignored: 'subscription checkout (status arrives as customer.subscription.*)' });
  }
  if (session.payment_status !== 'paid') {
    // Delayed methods complete later via async_payment_succeeded.
    return json({ ignored: `payment_status ${session.payment_status}` });
  }
  const invoiceId = session.metadata?.invoice_id;
  if (!invoiceId) {
    console.error('[stripe-webhook] paid session without invoice_id metadata', session.id);
    return json({ ignored: 'no invoice_id' });
  }
  if (session.currency !== 'cad' || session.amount_total == null) {
    // Sessions are only ever created in CAD; anything else needs a human to look at it.
    console.error('[stripe-webhook] unexpected currency/amount', session.id, session.currency, session.amount_total);
    return json({ ignored: 'unexpected currency or amount' });
  }

  const paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
  const { data, error } = await admin.rpc('record_stripe_payment', {
    p_invoice_id: invoiceId,
    p_amount_cents: session.amount_total,
    p_session_id: session.id,
    p_payment_intent: paymentIntent ?? null,
    p_account: event.account ?? null,
  });
  if (error && /does not belong|own Stripe account/.test(error.message)) {
    // Permanent: the paying account isn't this invoice's business. Retrying can't fix it; a human must look.
    console.error('[stripe-webhook] payment from the wrong Stripe account', session.id, event.account, error.message);
    return json({ ignored: 'account does not match the invoice' });
  }
  if (error) {
    // A 5xx makes Stripe retry later, which is what we want for a transient database error.
    console.error('[stripe-webhook] recording payment failed', session.id, error);
    return json({ error: 'could not record payment' }, 500);
  }
  return json(data);
});
