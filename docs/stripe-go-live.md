# Stripe: switch card payments from test mode to live

About 10 minutes, all in two dashboards and no code. You paste every key yourself; nobody else ever sees one.
While there is one business (org #1, 5 Minutes Away), payments go straight to the platform Stripe account. Connect
and subscriptions are only needed once a second business signs up.

## Before you start

- Stripe account activated for live payments: business details, bank account and identity verification done.
  Stripe shows a banner until it is.
- Your HST RT number entered in the app (More → Settings), because live invoices go to real clients.

## 1. Stripe: get a live secret key

1. Turn **off** "Test mode" / leave the sandbox (top right of the Stripe Dashboard).
2. Developers → API keys → **Create restricted key** (safer than the full secret key):
   - Checkout Sessions: **Write**
   - everything else: None
   - Name it `jobops-live`. Copy the `rk_live_…` value and keep it open in that tab.
   - If a restricted key ever fails with a permissions error, use the standard `sk_live_…` secret key instead.

## 2. Stripe: create the live webhook

1. Developers → Webhooks → **Add destination** → "Your account".
2. Events: `checkout.session.completed` and `checkout.session.async_payment_succeeded`.
3. Endpoint URL: `https://<project-ref>.supabase.co/functions/v1/stripe-webhook`. The project ref is in
   your Supabase dashboard URL.
4. Name it `jobops-invoice-payments-live`, then create it. Reveal the **Signing secret** (`whsec_…`).

## 3. Supabase: replace the two secrets

Project → Edge Functions → **Secrets**. Edit each of these, paste the live value and save:

| Secret                  | New value          |
| ----------------------- | ------------------ |
| `STRIPE_SECRET_KEY`     | `rk_live_…` from step 1 |
| `STRIPE_WEBHOOK_SECRET` | `whsec_…` from step 2   |

Functions pick the new values up on their next run; no redeploy needed.

## 4. Prove it with $1 (then refund)

1. In the app, as owner: create a client for yourself, create a $1.00 invoice and send it.
2. Open it as that client (or the pay link) and pay with **your own real card**.
3. Check:
   - Stripe → Payments shows $1.00 succeeded.
   - Stripe → Webhooks → `jobops-invoice-payments-live` shows a **200** delivery.
   - In the app, the invoice is **Paid**.
4. Refund it in Stripe (Payments → the payment → Refund). The app keeps the payment row; refunds live in Stripe.

If step 3 fails, ask Claude to check the webhook delivery and the `payments` table (read-only).

## Rolling back to test mode

Put the `sk_test_…` key and the sandbox webhook's `whsec_…` back into the same two secrets. The sandbox webhook
destination stays in Stripe, unused, while you're live.

## Later: when a second business joins

Redeploy `create-checkout`, `stripe-webhook`, `stripe-connect` and `billing` from `supabase/functions/`. Then turn on
Connect, create the JobOps subscription product and price, and add the `account.updated` and
`customer.subscription.*` events (see `docs/saas-plan.md`, phases 6–7).
