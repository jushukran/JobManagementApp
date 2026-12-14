# CleanOps (app name: JobOps)

Job management for cleaning businesses: clients and properties, one-off and recurring jobs,
cleaner checklists and job status. Many businesses share one app and one database; each sees only its own
data, in its own colours, and pays its own subscription (see `docs/saas-plan.md`). One Expo (React Native) codebase runs on iPhone, Android and the web,
backed by Supabase (Postgres, logins, row-level security).

**Phase 1:** owner / cleaner / client logins, clients & properties, jobs, recurring schedules
(weekly, every 2 weeks, monthly), checklist templates, job status.
**Phase 2:** GPS check-in/out against a geofence around each property, automatic timesheets with flags
for anything the owner should review, before/after/issue photos.
**Phase 3:** quotes and invoices with HST, manual and Stripe card payments, contractor agreements that cleaners
sign in the app, contractor pay statements from checked-in hours.
**Phase 4:** booking portal. Clients request cleanings and changes to booked jobs; new customers can sign up
and request a cleaning before they're a client; the owner answers from a Requests inbox.

## Booking requests

- **Clients** (Book tab): request a cleaning at one of their properties or a new address, choose the service,
  one-time or recurring, a preferred date and time of day. On an upcoming job they can **Request a change**.
- **New customers**: anyone who signs up without a client record can request a cleaning from the waiting
  screen (address, name, phone). Up to 3 open requests per person.
- **Owner** (Requests tab, plus a banner on Schedule): for a new customer, **Create client** turns the request
  into a client and property and gives them client access. Then send a quote, book a one-off job, set up the
  recurring schedule, or link a job you already booked; all forms are prefilled from the request. Declining
  needs a short reason, which the customer sees.
- Requests are only requests: nothing is booked until you create the job or schedule.

## How check-in works

- Each property has a location and a radius (75–500 m, default 150 m), set on the property's **Edit** screen
  (look up the address on a phone, or stand at the property and tap **Use my location**).
- Cleaners tap **Check in** / **Check out** on the job. The phone's GPS position is compared with the
  property on the server; up to 100 m of reported GPS error is forgiven.
- Outside the radius, or with no GPS, the cleaner can still clock in or out by giving a reason. The owner sees
  the distance and the reason on the timesheet.
- One job at a time per cleaner. Check-in starts the job; **Check out & complete job** finishes it.
- **Hours** (owner) totals completed visits per cleaner by week and flags entries to review. Owner time
  corrections are marked as edited; the original GPS readings are kept.
- Location is read only while the app is open, at the moment of checking in or out. Nothing tracks cleaners
  in the background.

## Money

- **Settings tab:** business name, HST number, tax rate (Ontario HST 13 %; set 0 if you aren't registered),
  payment terms, e-Transfer email, and the online-payments switch. Not tax advice; confirm your HST
  obligations with an accountant.
- **Quotes:** draft → send (numbered Q-0001…) → client accepts or declines in their app → one tap makes an invoice.
- **Invoices:** add custom lines or completed jobs at their price (a job can't be billed twice unless its
  invoice is voided) → send (INV-0001…, locked from then on) → record e-Transfer/cash/cheque payments, or the
  client pays by card. Partial payments are fine; it flips to Paid when the balance hits $0.
- **Contractor pay:** set each cleaner's hourly rate on Team, then Money → Contractor pay → issue a statement
  for a period. It totals checked-out hours not already paid, snapshots the rate, and locks those hours.
  Withdraw an unpaid statement to correct hours; mark it paid with your e-Transfer reference.
- **Contractor agreement:** Settings → write and publish it (a sample is provided as a starting point only;
  have your own wording reviewed). Cleaners must sign the current version before their next check-in;
  publishing a new version asks everyone to sign again.
- Every total, tax amount, number and status is computed and enforced in the database; the app can't set them.

## Who sees what

| Role | Gets the role by | Can |
|---|---|---|
| Owner | First account ever created | Everything |
| Cleaner | Owner sets it in **Team** | See jobs they're assigned to, check in/out at the property, tick checklist items, add photos, see their own hours |
| Client | Signing up with the email on their client record | See their own properties, jobs, checklists and job photos; accept quotes; see and pay invoices |
| Pending | Any other signup | Request a cleaning (as a new customer); nothing else until the owner converts them or gives them a role |

These rules live in the database (`supabase/migrations/`), not just the app, so they hold even if someone calls the API directly.

## Setup

1. **Node 22.13+** (Expo SDK 58 requirement). With nvm: `nvm use` (reads `.nvmrc`).
2. `npm install`
3. **Supabase project:** follow [docs/supabase-setup.md](docs/supabase-setup.md). In short: create a project
   (region Canada Central), run `scripts/apply-migrations.sh` (asks for the connection string and password,
   applies each migration once), fill in `.env`, then `scripts/check-supabase.sh` to verify the live project.
4. **Auth settings:** Authentication → Providers → Email is on by default. For quick testing you can turn off
   "Confirm email"; turn it back on before real clients sign up.
5. `cp .env.example .env` and paste your project URL and publishable key.
6. `npx expo start` — press `w` for web, or scan the QR code with Expo Go on your phone.
7. **Create your account first.** The first signup becomes the owner. Then fill in Settings.

### Card payments with Stripe (optional)

Card payments use three small server functions (`supabase/functions/*/index.ts`, one file each) that hold the
platform's Stripe secret key. Each business's payments go to **its own** Stripe account (Stripe Connect,
Standard accounts, direct charges); the first business (org #1) charges on the platform account itself.
Use Stripe **test mode** first.

1. **Secrets** (Supabase → Edge Functions → Secrets): `STRIPE_SECRET_KEY` = the platform's Stripe test secret
   key (`sk_test_…`), and `APP_URL` = `https://jushukran.github.io/JobManagementApp` (where Stripe sends people
   back after paying or onboarding).
2. **Functions** (Edge Functions → Deploy a new function → Via Editor): `create-checkout`, `stripe-webhook` and
   `stripe-connect`, pasting each `index.ts`. In each function's Settings turn **off** "Verify JWT with legacy
   secret": projects that sign sessions with the new ECC keys fail that check, so `create-checkout` and
   `stripe-connect` verify the signed-in user themselves and `stripe-webhook` verifies Stripe's signature.
   With the Supabase CLI instead: `supabase functions deploy <name> --no-verify-jwt` for each.
3. **Platform webhook** (Stripe → Developers → Webhooks → "Your account"): endpoint
   `https://<your-project-ref>.supabase.co/functions/v1/stripe-webhook`, events
   `checkout.session.completed` and `checkout.session.async_payment_succeeded`. Its signing secret goes in
   `STRIPE_WEBHOOK_SECRET`.
4. **Connect** (only for businesses other than org #1): turn on Connect in Stripe (Settings → Connect, platform
   profile), then add a second webhook endpoint with the same URL for **"Connected accounts"**, events
   `checkout.session.completed`, `checkout.session.async_payment_succeeded` and `account.updated`. Its signing
   secret goes in `STRIPE_CONNECT_WEBHOOK_SECRET`.
5. In the app, as each business's owner: Settings → Stripe account → Connect Stripe (not shown for org #1),
   finish Stripe's onboarding, then Online card payments → On. Test with card `4242 4242 4242 4242`.

Payments are recorded only by the webhook, after Stripe confirms them, and only when the paying Stripe
account belongs to the invoice's business; repeats are ignored.

### Subscriptions (businesses paying for the app)

Each business gets a 14-day free trial (no card). After the trial plus 7 days' grace, an unpaid business becomes
read-only: everyone can still see everything and cleaners can still check out, but nothing new can be saved.
The first business (org #1) is free. Billing runs on the platform's own Stripe account.

1. In Stripe: create a product with one recurring price; activate the Customer Portal (Settings → Billing →
   Customer portal).
2. Secret `STRIPE_PRICE_ID` = that price's id (`price_…`). Deploy the `billing` function like the others (JWT check
   off).
3. On the **platform** webhook endpoint (step 3 above) add the events `customer.subscription.created`,
   `customer.subscription.updated` and `customer.subscription.deleted`.
4. In the app, as the owner: Settings → Subscription → Subscribe.

### Typical first run

1. Checklists → create "Standard clean" and add items.
2. Clients → + Client (with address), then set the property's check-in location.
3. Have a cleaner download Expo Go / open the web app and create an account → Team → set them to Cleaner.
4. On the client page → + Recurring (pick the cleaner and checklist). Jobs for the next 8 weeks appear on Schedule.
5. Schedule → **Fill next 8 weeks** tops recurring jobs up; run it weekly (safe to repeat).

## Development

```bash
npx expo start          # dev server
npx tsc --noEmit        # typecheck
npx expo lint           # lint
scripts/test-db.sh      # applies migrations to a throwaway local Postgres and runs 757 checks
```

`scripts/test-db.sh` needs a local Postgres 16 install (defaults to `/Library/PostgreSQL/16/bin`; override with `PG_BIN`).
It stubs Supabase's `auth` and `storage` schemas (`supabase/tests/auth_stub.sql`); never run that stub against
Supabase. Tests are `supabase/tests/NN_*_test.sql`, run in order against the same database.

## Web version

Every push to `main` builds the web app and publishes it to **https://jushukran.github.io/JobManagementApp/**
(`.github/workflows/deploy-web.yml`). It needs two repository variables, `EXPO_PUBLIC_SUPABASE_URL` and
`EXPO_PUBLIC_SUPABASE_KEY` (the publishable key). The sub-path is `expo.experiments.baseUrl` in `app.json`;
keep it equal to the repository name. Local development (`npx expo start`) is unaffected.

## Publishing to the stores

Needs an Apple Developer account ($99 USD/yr) and a Google Play account ($25 USD once), then
`npx eas-cli@latest build` and `npx eas-cli@latest submit`. Until then, test on phones with Expo Go.
