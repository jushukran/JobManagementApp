# CleanOps as multi-tenant SaaS — design

Status: **approved; phase 1 live (bf06be3), phase 2 built locally** (2026-12-10, `20261218000000_definer_role.sql`, `14_definer_test.sql`, 541 checks; not live). Decided: one shared Supabase project, an `organizations`
table, `org_id` on every tenant table, RLS scoped by membership. Not one project per customer.

**Core idea:** keep the names `is_owner()` / `my_role()` but make them mean "in my *current* org", and add
`org_id = current_org()` to every policy. Most of the ~50 policies and 128 helper calls then change mechanically.
The real risk is the ~75 security-definer RPCs, which bypass RLS: each one has to check `org_id` itself.

## 1. Inventory (migrations up to 20261215000000_job_chat)

**Tables (22).** `profiles` stays global (one person, many orgs). The other 21 get `org_id uuid not null
references organizations`. Child tables carry `org_id` as well, so policies stay one-liners, with
**composite FKs** (`(org_id, job_id) references jobs (org_id, id)`) so a row can't point into another org.

| Item | Today | Change |
|---|---|---|
| `profiles.role` | one role per user | moves to `org_members.role`; column dropped in the contract phase |
| `profiles.hourly_rate(_cents)`, `deactivated_at` | per user | move to `org_members` (rate and deactivation are per employer). `ok_with_dogs/cats`, name and phone stay personal |
| `business_settings` | singleton (`id boolean = true`) | becomes `org_settings` (PK `org_id`): name, address, phone, email, HST no., `tax_rate_bp`, terms, online payments, counters |
| `next_number` + `INV-0001`, `Q-`, `PAY-` | global counters on the singleton | `next_number(org, series)` locks `org_settings where org_id = …` (keep the `where`: pg_safeupdate). `invoices/quotes/pay_statements.number unique` → `unique (org_id, number)` |
| `contractor_agreements.version unique` | global | `unique (org_id, version)`; `current_agreement_id()` / `needs_agreement()` per org |
| `clients_email_key` (lower(email)), `clients.profile_id unique` | global | `(org_id, lower(email))`, `(org_id, profile_id)`: one person can be a client of two businesses |
| `handle_new_user` "first signup = owner, email = client, else pending" | global | creates the profile only. Owner = whoever calls `create_organization`. Client/cleaner = accepted invite, or an email match **within the org whose booking link they signed up from** |
| `guard_profile_role` | role guard on profiles | becomes `guard_org_member` on `org_members` (only owners change roles, an owner can't demote themself, last owner can't leave) |
| `time_entries_one_open_per_cleaner` | per cleaner | stays global on purpose: one person, one clock |
| `jobs_recurrence_occurrence_key`, `booking_requests_one_open_change`, `max_open_requests` | — | unchanged (ids are already per org); open-request cap is per org |
| `payments.stripe_session_id unique` | global | stays global (Stripe ids are global) |
| `toronto_today()`, recurrence wall-clock, `owner_insights` | hard-coded `America/Toronto` | `org_today(org)` using `organizations.timezone` (default `America/Toronto`) |
| `tax_on`, `pay_for`, `distance_m`, `geofence_check`, `recalc_totals` | pure | unchanged |
| Storage `job-photos`, 3 policies, `job_id_from_path` | `<job_id>/<file>` | `<org_id>/<job_id>/<file>`, see §4 |
| `purge_old_job_messages` (job chat), photo purge (photo-retention session) | global, service role, pg_cron | stay global (they run across orgs); retention days can become an `org_settings` field later |
| Triggers: `stamp_time_entry_edit`, `guard_paid_time_entry`, `guard_time_entry_delete`, `copy_request_household` | row-local | unchanged; copying from request → property must stay within the same org (covered by the composite FK) |
| Edge Functions `create-checkout`, `stripe-webhook` | one Stripe account | Stripe Connect, see §5 |
| App: `theme.ts` brand, "5 Minutes Away" name/icons, `ca.fiveminutesaway.cleaning` | hard-coded | per-org branding at runtime; the store app gets a neutral name (§9) |

**RPCs (~75 security definer).** Each one that takes an id must load it with `… and org_id = current_org()`
and treat a miss as "not found". Inserts take `org_id` from `current_org()`, never from a parameter. List:
`create_job`, `set_job_status`, `set_checklist_item`, `apply_checklist_template`, `generate_recurring_jobs`,
`check_in/out`, `report_issue/resolve_issue`, `set_property_*`, `set_job_client_note`, `send_job_message`,
`job_chat`, `job_team`, `cleaner_clients`, all money RPCs (`create_/send_/void_/delete_*`, `save_line_item`,
`record_payment`, `create_pay_statement`, …), all booking RPCs, `publish/accept_agreement`, `owner_insights`,
`delete_my_account` (now: leave one org, or delete the account only if it holds no work records anywhere).

## 2. Membership model

```sql
organizations (id, slug unique, name, timezone, logo_path, brand_primary, brand_accent, created_at)
org_members  (org_id, user_id → profiles, role user_role, hourly_rate_cents, deactivated_at,
              primary key (org_id, user_id))
org_invites  (id, org_id, email, role ('cleaner'|'client'), client_id null, token, expires_at, accepted_at)
profiles     + active_org_id → organizations
```

- `current_org()`: `profiles.active_org_id`, returned **only if** the caller is still a member (else null, which
  matches no rows). Changed only through `switch_org(org)`, which checks membership.
- `my_role()` / `is_owner()`: the role in `current_org()`. `is_org_member(org, role default null)` for the few
  places that need a specific org (invite acceptance, the org switcher).
- Mapping today's data: every `profiles` row becomes an `org_members` row in org #1 with its current role,
  rate and `deactivated_at`; `active_org_id` = org #1. `pending` stays a role (a prospect of one org).
- Invites: the owner enters emails (cleaners) or presses "Invite to app" on a client. `accept_invite(token)`
  adds the membership (and links `clients.profile_id`) and switches to that org. Email delivery: Supabase Auth
  invite / magic link for new emails, otherwise an in-app banner. Same rule as today: roles are never
  self-selected.

## 3. RLS rewrite pattern and tests

As built: instead of editing each policy, every tenant table gets one RESTRICTIVE policy `org_scope`
(`org_id = current_org()`, using and with check), which Postgres ANDs onto every existing and future permissive policy.
Helpers (`can_view_job`, `can_work_job`, `is_assigned`, `cleaner_can_see_property`, `my_client_id`) add the org
check inside, so a stale id from another org returns false.

Tests (the "must never break" invariant):
- `auth_stub.sql` gets a fixture `pg_temp.seed_second_org()`: org B with owner, cleaner, client, property,
  job (with photo, message, issue, time entry), quote, invoice, payment, statement, agreement, request.
- **Every test file (01–11) ends with a cross-org block**: acting as each org-B role, `count(*)` of org-A rows
  is 0 on every table it can read, and every RPC called with org-A ids refuses (or returns `not_found`).
  Mirrored the other way for one owner, to catch one-directional bugs.
- New `12_tenancy_test.sql` **catalog test** (in the style of `05_safeupdate_test.sql`): every `public` table has
  RLS on and an `org_id` column (except `profiles`, `organizations`); every policy expression mentions
  `current_org`; every `security definer` function is on a reviewed allowlist, so a new RPC fails CI until it
  has been reviewed for the org check. Storage policies are checked the same way.
- One user in two orgs: after `switch_org` they see only the new org; removed membership → nothing visible.
- Numbering: org A and org B both get `INV-0001`.

## 4. Storage

New object names: `<org_id>/<job_id>/<file>`. `job_id_from_path` reads the second segment; the policies also
require the first segment = the job's `org_id`. Org logos go in a separate **public** bucket `org-assets/<org_id>/logo.png`
(owner-only writes).

Migrating existing photos: (1) during the transition `job_id_from_path` accepts both forms; (2) a one-off
service-role script copies each object to the new name, updates `job_photos.storage_path`, verifies, then
deletes the old object (dry run first, counts compared); (3) a later migration drops the old form. Coordinate
with the photo-retention purge: it must use `storage_path`, never rebuild names.

## 5. Signup, branding and customer payments

**Create your business** (after sign-up, for users with no membership): name, slug (booking link),
logo, two colours, province/tax rate (default 13 %), timezone. `create_organization(...)` (security definer)
inserts the org, `org_settings`, the owner membership and seed data (4 standard checklist templates, an
unpublished draft agreement), and switches to it. One org per creator per hour to curb spam.

**Branding:** `theme.ts` keeps the structure and becomes the default palette; a `BrandProvider` overlays the org's
colours and logo after load (contrast-checked, falls back to the defaults). The booking portal lives at
`/b/<slug>` and shows that org's brand before sign-in (read through a narrow `org_public(slug)` RPC).

**Stripe for customer invoices — recommend Stripe Connect (Standard accounts, direct charges).** Each org
clicks "Connect Stripe" (Account Link onboarding); we store only `stripe_account_id` and `charges_enabled`.
`create-checkout` creates the session `{ stripeAccount }`; one Connect webhook endpoint reads `event.account`
and `record_stripe_payment` refuses unless it matches the invoice's org. Why not pasted keys: we would hold
every customer's secret key in our database (a breach would expose all of them), plus one webhook secret per org.
Connect also allows a later application fee. Payouts, refunds and disputes stay with the business.

## 6. SaaS billing (minimal)

- One plan to start (e.g. monthly per business, one price), **14-day trial with no card**. Add tiers later.
- `org_subscriptions (org_id, stripe_customer_id, status, trial_ends_at, current_period_end)`, written only by
  a platform `billing-webhook` (`customer.subscription.*`). Stripe Checkout to subscribe, Customer Portal to manage.
- `org_active(org)`: trialing or active, plus 7 days grace. When false, write RPCs return `{ok:false,
  reason:'subscription_inactive'}`. Reads, `check_out` and data export keep working (never strand a cleaner
  on the clock, never hold data hostage). Org #1 is set to `comped`.

## 7. Data migration and apply order (zero downtime: expand, then contract)

1. **Expand migration (one transaction):** create `organizations`, `org_members`, `org_invites`,
   `org_settings`; insert org #1 (5 Minutes Away) with a fixed UUID; copy `business_settings` into it;
   backfill members from `profiles`; set `active_org_id`. Add `org_id ... not null default '<org1>'` to every
   table: a constant default is metadata-only in PG 11+, so it's instant and **today's app still inserts into
   org #1**. Add composite FKs `not valid`, then `validate`. Swap the policies and RPC bodies. The live app keeps
   working because `current_org()` resolves to org #1 for every existing user.
2. Verify live: `check-supabase.sh` plus a read-only SQL count per table where `org_id <> org1` (expect 0).
3. **Push the org-aware app** (switcher, BrandProvider, create-business, invites). Keep the existing rule:
   migration live first, then the code.
4. Move storage objects (§4 script), then the migration that drops the old path form.
5. **Contract migration:** change column defaults to `current_org()`, drop `profiles.role`, rate and
   deactivation columns, drop `business_settings`, drop the backward-compatible `next_number(text)`.
6. Stripe Connect: connect the existing 5 Minutes Away account as org #1's connected account before
   turning the old secret-key path off.

## 8. Phased build (one session each)

| # | Phase | New DB checks (now 449) |
|---|---|---|
| 1 | ✅ built: tenancy core: org tables, helpers, `org_id` + composite FKs, policies, per-org uniques/numbering, `handle_new_user`, catalog test, org-B fixture | +59 (522) |
| 2 | ✅ built: RPC audit via the `cleanops_definer` role (below); `org_today` timezone moved to phase 3 | +19 (541) |
| 3 | ✅ built: app org-aware — role from membership, switcher, brand palette, settings branding, booking `/b/<slug>`, `org_people`, org time zone | +31 (572) |
| 4 | ✅ built: create business + invites (`create_organization`, `org_invites`, `accept_invite`, `join_org`) | +46 (632) |
| 5 | ✅ built: photo names `<org>/<job>/<file>` (old form accepted until it expires; no move needed) | +17 (649) |
| 6 | ✅ built: Stripe Connect (onboarding, direct charges on the business's account, webhook account check) | +22 (671) |
| 7 | ✅ built: SaaS billing (trial, subscribe, portal) + read-only when lapsed (`org_active`) | +24 (695) |
| 8 | ✅ built (partly): JobOps neutral app + landing/sign-up page; contract migration deferred | +4 (699) |

Phases 1–2 are applied live together (one expand migration). The other phases ship separately.

**Risks**
- **A definer RPC without the org check leaks across tenants.** Mitigated by the catalog allowlist and the
  cross-org block in every test file. This is the top risk; review every function by hand once.
- A stale `active_org_id`, or a user in two orgs, sees mixed data in the app: `current_org()` returns a single
  org and validates membership, so mixing can't happen.
- Cron/service-role jobs (`purge_*`, future recurring fill) have no `current_org()`: they must loop per org
  explicitly.
- pg_safeupdate: every new `update`/`delete` in a definer function needs a `where` (05 test already scans).
- Public GitHub repo: anyone can self-host the product. Decide on a licence (e.g. source-available) or make the
  repo private before selling.
- The store app is branded "5 Minutes Away" (`ca.fiveminutesaway.cleaning`). SaaS needs a neutral app; 5MA either
  migrates to it or keeps a white-label build (more store work per customer; don't offer that initially).
- Tax: one rate per org fits HST provinces; GST + PST provinces (BC, SK, MB, QC) need two rates later.
- Privacy (PIPEDA): per-org data export and "delete my business" are needed before the first outside customer.
- No email yet: invites depend on Supabase Auth emails (configure custom SMTP; the built-in sender is rate-limited).
- Concurrent work: job chat (`job_messages`) and photo retention land before phase 1; phase 1 must include them.

## 9. Compact packaging

**A new business is running in under 5 minutes, with no deploy:**
1. Download the app or open the web app, then sign up (email + password).
2. "Create your business": name, logo, colour, province, so the tax rate and timezone are prefilled (≈1 min).
3. Seeded automatically: standard checklists, cleaner handbook, a draft agreement to review.
4. Invite cleaners: paste their emails.
5. Share the booking link `…/b/<slug>`; add the first client and job.
6. Optional, later: "Connect Stripe" for card payments; "Subscribe" before the trial ends.

**Per-org config (data, editable in Settings):** `organizations` (name, slug, timezone, brand, logo),
`org_settings` (contact, HST no., tax rate, terms, counters, online payments, retention days), Stripe account id,
subscription, checklists, agreement, members.

**Code (same for everyone):** the app, migrations, RLS, RPCs, Edge Functions, platform Stripe keys and webhook
secrets. No env vars, builds or Supabase projects per customer. A new org is just rows in the database.

## Phase 1 as built (2026-12-10)

- `business_settings` keeps its name (now PK `org_id`, one row per org); renaming to `org_settings` is cosmetic and
  left for the contract phase. The old `id = true` column stays so the current app's `.eq('id', true)` works.
- `profiles.role`, `hourly_rate_cents`, `deactivated_at` are mirrored into the membership of the org being acted
  in (trigger `profiles_sync_member`) until phase 3; `my_role()` / `is_owner()` already read `org_members`.
- New rows default to `coalesce(current_org(), default_org_id())`: service-role inserts (Stripe webhook) still land
  in org #1, and composite FKs turn a wrong guess into an error, never a cross-org row.
- Storage policies now require the job in the object name to be in the caller's org (also for owners).
- Live is safe with phase 1 alone because no second org can be created yet. **Phase 2 (RPC audit) must ship before
  phase 4 (org creation).** RPCs not yet org-checked include `owner_insights`, `cleaner_clients`, `job_team`,
  `job_chat`, all money/booking RPCs, `create_job`, `generate_recurring_jobs`, `delete_my_account`.
- Apply order: migration live first (it is backward compatible with the current app), then push.

## Phase 2 as built (2026-12-10)

- Instead of adding `org_id` checks to ~75 function bodies, security-definer functions are owned by
  `cleanops_definer`: NOLOGIN, no bypassrls, member of `authenticated`. RLS applies inside them, so `org_scope`
  limits them to `current_org()`; one permissive `definer_all` policy per table gives full access within the org.
  Identity tables: the definer sees the caller and the current org's members only.
- Still `postgres`-owned, reviewed by hand (closed list in `14_definer_test.sql`): triggers, `record_stripe_payment`
  (now takes the invoice's org), purges, `photo_retention_days`, identity helpers, `delete_my_account` (now refuses
  an owner of any org and deactivates every membership).
- `14_definer_test.sql`: catalog checks, then org B's owner/cleaner/client call ~45 RPCs with org A ids; a digest of
  all org A rows must be unchanged and read RPCs must return nothing of org A. Negative control: against phase 1
  only, it fails (template copied across, insights/pay preview leak, org A rows changed).
- Live caveat: Supabase's `postgres` is not a superuser, so the migration grants `cleanops_definer` CREATE on
  `public` (needed to receive function ownership). Rehearse live inside a transaction that rolls back first.
- Not yet org-aware (phase 3): `America/Toronto` in insights/recurrences/Stripe dates; `profiles.role` mirror.

## Phase 3 as built (2026-12-10)

- DB (`20261219000000_org_app.sql`, test 15): `organizations.brand_primary/accent/header` + `logo_path` (public
  `org-assets` bucket, owner writes `<org_id>/…` only), `update_organization` (slug, time zone, colours, logo),
  `org_public(slug)` for the booking page (anon), `org_people` view (membership role/rate per org, invoker RLS),
  signup metadata `org_slug` joins that org (owner-by-first-signup stays org #1 only), and `org_timezone()`
  replaces every hard-coded `America/Toronto` (incl. parameter defaults). `toronto_today()` keeps its name.
- App: `useAuth()` exposes `org`, `memberships`, `switchOrg`; `profile.role/rate/deactivated_at` come from the active
  membership. `useTheme()` overlays the org's colours (`src/lib/brand.ts`, contrast-picked text). Account menu shows
  the business and switches between them. People pickers read `org_people`. Settings → Branding and booking link.
  `/b/<slug>` landing → sign-in with `?org=` passes `org_slug` on sign-up.
- Not yet: an already-signed-in user can't join a second org from a booking link (needs invites, phase 4).

## Fix to phase 1: one FK path (2026-12-10)

- Phase 1's `(org_id, col)` twin FKs gave PostgREST two relationships per pair, so every embed between tenant
  tables failed (PGRST201, HTTP 300) from phase 1 until this fix. `20261220000000_single_fk_path.sql` (test 16)
  drops each original single-column FK; the composite one takes its name and on-delete action (SET NULL names the
  column). FKs to profiles keep their org_members twins (different table). Applied live with phase 3; after live DDL
  run `notify pgrst, 'reload schema'`. Browsers that cached a 300 need a reload that bypasses the cache.

## Phase 4 as built (2026-12-10)

- DB (`20261221000000_org_invites.sql`, test 17): `create_organization(name, slug, timezone, tax_bp)` (one per
  creator per hour via `organizations.created_by`; owner membership + settings row; switches to it). `org_invites`
  (tenant table, owner-read, writes via `create_invite` / `revoke_invite`, one open invite per email per org,
  14-day expiry). `my_invites()` / `accept_invite(id)` match the caller's auth email; `join_org(slug)` joins from a
  booking link while signed in (prospect, or client on an email match). A new signup with an invited email and no
  booking link joins the inviting org with the invited role (no org #1 membership). Internal helpers
  `join_member` / `caller_email` are not API-callable. The four entry points are postgres-owned (test 14 list).
- No SQL seed data: standard checklists come from the app's one-tap "Add standard checklists" (src/content).
  Contractor agreements have no draft state, so none is seeded; check-in isn't gated until one is published.
- App: `src/app/new-business.tsx` (from the account menu), invites in the account menu (dot on the pill) and on
  the waiting screen, "Invite a cleaner" + open invites in Team, "Invite to the app" on a client, and "Book with
  <name>" / "Switch to <name>" on `/b/<slug>` for users signed in elsewhere.
- Not yet: invites are not emailed (needs custom SMTP + a service-role Edge Function); the invitee is told by the
  owner. Email matching trusts the sign-up email, so "Confirm email" must stay on in Supabase Auth.

## Phase 5 as built (2026-12-10)

- DB (`20261222000000_photo_org_prefix.sql`, test 18): `job_id_from_path` reads `<org>/<job>/<file>` (second
  segment) or the old `<job>/<file>`; `photo_path_in_org(name)` requires a new-form prefix to be the caller's current
  org on read, upload and delete; `job_photos_path_check` accepts either form, with the row's own org and job.
- App: `addJobPhoto` uploads to `<job.org_id>/<job_id>/…`.
- Deviation from §4: no move script. Live had 3 test photos (2026-12-09), so old-form names simply expire under
  retention. Moving would need the secret key and would restart the retention clock (age counts from the object's
  `created_at`). Follow-up migration after 2027-03-09: confirm no old-form object or row is left, then drop the
  old form from `job_id_from_path`, `photo_path_in_org` and `job_photos_path_check`.

## Phase 6 as built (2026-12-10)

- DB (`20261223000000_stripe_connect.sql`, test 19): `organizations.stripe_account_id` / `stripe_charges_enabled`
  (written only by service-role `set_stripe_account` / `set_stripe_charges_enabled`); `card_payments_ready()`;
  `record_stripe_payment(..., p_account)` refuses a payment whose Stripe account isn't the invoice's business's
  (null = platform account, allowed only for org #1 while it has no connected account). The old 4-argument form is
  dropped; the deployed webhook's 4-argument call still resolves (default null), so the migration can go first.
- Functions: new `stripe-connect` (owner-only: creates the Standard account once, returns an Account Link; `status`
  refreshes `charges_enabled`); `create-checkout` creates the session `{ stripeAccount }` (platform for org #1) and
  refuses businesses that aren't ready; `stripe-webhook` accepts the platform and Connect signing secrets, passes
  `event.account`, handles `account.updated`, and acknowledges (logs, no retry) a payment from the wrong account.
- App: Settings → "Stripe account" card (connect / finish setup / status); the invoice's "Pay online by card" shows
  only when `card_payments_ready()`.
- Deviation from §8 step 6: org #1 is not connected; it stays on the platform account, which is its own account.

## Phase 7 as built (2026-12-10)

- DB (`20261224000000_saas_billing.sql`, test 20): `org_subscriptions` (tenant table, members read; a trigger on
  `organizations` creates a 14-day trial; org #1 `comped`); `org_active()` = comped/active, else until 7 days after
  the later of trial end and paid period end (no row = inactive). Service-role `set_billing_customer` /
  `set_org_subscription` (never changes a comped org).
- Deviation from §6: instead of each write RPC returning `subscription_inactive`, RESTRICTIVE policies
  `org_active_insert/update/delete` on every tenant table make a lapsed business read-only everywhere (RPCs and
  direct writes alike). UPDATE on `time_entries` and `jobs` stays open so `check_out` always works (owners can
  therefore still edit jobs while lapsed). The app explains it with a banner; refused writes show the RLS error.
- Functions: new `billing` (owner-only; Checkout `mode: subscription` with `STRIPE_PRICE_ID`, keeping the in-app
  trial end; Customer Portal). Subscription events go to the existing platform webhook (no separate
  billing-webhook): `customer.subscription.*` → `set_org_subscription`; subscription checkouts aren't treated as
  invoice payments.
- App: Settings → Subscription card; `SubscriptionBanner` on the owner, cleaner and client homes (lapsed, or the
  owner's last 5 trial days).

## Phase 8 as built (2026-12-13)

- Decisions (user, 2026-12-13): product name **JobOps**; 5 Minutes Away moves to the neutral app (no white-label
  build); scope = neutral app + landing page, contract migration later.
- App: `app.json` name and permission texts say JobOps; bundle id `ca.fiveminutesaway.cleaning`, slug, scheme and EAS
  project are unchanged, so renaming the existing store listing keeps current installs updating. New default palette
  and mark (`theme.ts`, `BrandMark`) and placeholder icons in `assets/images` (drawn by script; replace with designed
  artwork before store submission). Signed-out `/` is a landing page (`src/components/landing.tsx`); "Start free trial"
  signs up with `intent: business` and the app sends that user to "Start a business"; the waiting screen links there
  too.
- DB (`20261225000000_jobops.sql`, test 21): org #1's brand colours = the old 5MA palette (only if unset);
  `create_organization` removes the creator's empty `pending` membership in org #1 (kept if they sent org #1 a request).
- Not done: `public/privacy.html` still describes 5MINUTESAWAY INC. as the operator (legal text: needs the owner);
  store listing text/screenshots; the contract migration (§7 step 5: drop profile role/rate mirrors and
  `business_settings` singleton leftovers, `next_number(text)`), and dropping old photo names after 2027-03-09.
