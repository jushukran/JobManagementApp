// Receives Stripe webhooks and records paid Checkout sessions against their invoice.
//
// Deploy with --no-verify-jwt: Stripe can't send a Supabase JWT, so authenticity comes from
// the Stripe-Signature header instead. Recording is idempotent in the database
// (record_stripe_payment), so Stripe's retries are safe.
//
// Env: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET. SUPABASE_URL and the project's secret key
// are provided by Supabase.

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
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      body,
      signature,
      requireEnv('STRIPE_WEBHOOK_SECRET'),
      undefined,
      cryptoProvider,
    );
  } catch (e) {
    console.error('[stripe-webhook] signature check failed', e);
    return json({ error: 'invalid signature' }, 400);
  }

  if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.async_payment_succeeded') {
    return json({ ignored: event.type });
  }

  const session = event.data.object as Stripe.Checkout.Session;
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

  const admin = createClient(requireEnv('SUPABASE_URL'), projectKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false },
  });
  const paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
  const { data, error } = await admin.rpc('record_stripe_payment', {
    p_invoice_id: invoiceId,
    p_amount_cents: session.amount_total,
    p_session_id: session.id,
    p_payment_intent: paymentIntent ?? null,
  });
  if (error) {
    // A 5xx makes Stripe retry later, which is what we want for a transient database error.
    console.error('[stripe-webhook] recording payment failed', session.id, error);
    return json({ error: 'could not record payment' }, 500);
  }
  return json(data);
});
