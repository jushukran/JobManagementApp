@AGENTS.md

# CleanOps — Project Brief

## What this is

Job-management app for a cleaning business: owner schedules jobs for clients'
properties, cleaners work them from their phones, clients see their bookings. Expo + Supabase.
**Must never break:** row-level security. A cleaner must only see assigned jobs; a client only their own.

## Architecture

- App: Expo SDK 58, Expo Router, routes in `src/app/`. Role gating in `src/app/_layout.tsx`
  (`Stack.Protected`) is UX only; access control is RLS.
- Password reset: `ResetRequest` (sign-in page, and `/reset-password` for a dead link) answers the same whether or not the
  email has an account. The emailed link opens `src/app/reset-password.tsx` on the web app, also for phone users. It
  works in `recoveryClient` (memory only), apart from the app session; the person then signs in the normal way.
  `WEB_APP_URL` in `src/lib/password-reset.ts` = the hosted address.
- Data: Supabase Postgres. Schema truth = `supabase/migrations/*.sql`; TS mirror in `src/lib/types.ts`
  (hand-written, update together).
- Writes that need field-level limits or atomicity go through SQL functions: `set_job_status`,
  `set_checklist_item`, `create_job`, `apply_checklist_template`, `generate_recurring_jobs`,
  `check_in`, `check_out`.
- Money (phase 3): `quotes`, `invoices`, shared `line_items`, `payments`, `pay_statements`,
  `contractor_agreements`/`agreement_acceptances`, singleton `business_settings`. Money tables have
  SELECT-only RLS; all writes are security-definer RPCs (see migration 3 header).
- Booking (phase 4): `booking_requests` (kind booking|change), SELECT-only RLS (owner all, requester own);
  writes via `submit_booking_request`, `request_job_change`, `withdraw_request`, `convert_prospect_to_client`,
  `request_property`, `quote_request`, `close_request`. Owner UI: `src/app/owner/requests/[id].tsx`, which
  hands off to `owner/jobs/new` / `owner/recurrences/new` with `requestId` and prefill params.
- Stripe: both functions are deployed with platform JWT verification OFF (the project signs sessions with an
  ECC key; the "legacy secret" check would reject every user). `create-checkout` calls `auth.getUser()` itself.
- Stripe: Edge Functions `supabase/functions/create-checkout` (runs as the caller, RLS decides access) and
  `stripe-webhook` (`--no-verify-jwt`, verifies Stripe signature, calls service-role-only
  `record_stripe_payment`). Each is a single self-contained index.ts so it can be pasted into the dashboard
  editor. They prefer `SUPABASE_PUBLISHABLE_KEYS`/`SUPABASE_SECRET_KEYS['default']` and fall back to the legacy
  anon/service_role keys (retiring early 2027). Deno code: excluded from app tsc/eslint; only syntax-checked
  locally (`ts.transpileModule`).
- Photos: private Storage bucket `job-photos`, object names `<job_id>/<file>`; access follows job access.
  Platform split: `src/lib/read-bytes.ts` (native, expo-file-system) vs `read-bytes.web.ts` (fetch).
- UI: brand tokens in `src/constants/theme.ts` (5 Minutes Away Cleaning colours, light/dark), shared components in
  `src/components/ui.tsx`, icons from `@react-native-vector-icons/lucide` (not the deprecated `@expo/vector-icons`).
  Role homes switch content with a state-driven `TabBar`, not router tabs.
  Selected/checked/busy needs `aria-*` as well as `accessibilityState` (react-native-web drops the latter).
- Forms: `useUnsavedGuard(values, ready)` (`src/components/unsaved-guard.tsx`) asks before unsaved input is dropped. Render
  `guard.prompt`, navigate after a save through `guard.leave(...)`, call `guard.saved()` if the form stays open.
- Keyboard: put a field with its error and button in `AboveKeyboard` (`ui.tsx`) when the button must stay visible; iOS itself only
  brings the field into view. It works inside a `Screen` or a `KeyboardScroll` (the sheets in `job-guide.tsx`). A new screen without a header still needs a `title`: iOS lists it when Back is held down.
- Help: `/help` (account menu, sign-in screen) sits outside the route guards so signed-out people reach it. The support
  address and reply time live only in `src/lib/support.ts` (null = "not set up yet"); keep `docs/SUPPORT.md` in step.
- External: Supabase only. If it's down, the app shows load errors on every screen.
- Background jobs (pg_cron): photo and chat purges, hourly `enqueue_job_reminders` and `auto_close_stale_entries`,
  daily `extend_recurring_jobs` (all orgs, 8 weeks ahead), and a per-minute pg_net call to `send-email` while
  `email_due()`. The owner can still fill schedules at once ("Fill next 8 weeks", saving a schedule).
- Email: `email_log` is an outbox (tenant table, owner-read only, no API writes). Postgres-owned triggers on
  `booking_requests` (new → owners; new→quoted/scheduled/declined → requester), `quotes`/`invoices` (draft→sent →
  client) and `enqueue_job_reminders` (09:00+ org time the day before) queue one row per event, deduped by
  `unique (org_id, dedupe_key)`. Edge Function `send-email` (`--no-verify-jwt`, no input) claims rows
  (`claim_emails`, service role), sends via Resend with the row id as Idempotency-Key, `finish_email`; 3 tries,
  10 min apart, nothing older than 2 days. From name = org name, Reply-To = settings email (else an owner's).
  Quota (Resend free plan): `email_quota_left()` caps sends at 90/UTC day and 2,900/UTC month across all orgs; over
  it, emails wait queued. Raise the caps in a migration after upgrading the plan.
  Env: RESEND_API_KEY, APP_URL, EMAIL_FROM, optional EMAIL_TEST_TO (redirects all mail, for the sandbox).

## Commands

- Run: `npx expo start` (Node ≥ 22.13; `nvm use`). Machine-specific setup is in local, untracked `NOTES.md`.
- Typecheck: `npx tsc --noEmit` (needs `expo-env.d.ts`, generated by the first `expo start`).
- Lint: `npx expo lint`.
- Everything CI runs, plus the phone session storage: `scripts/verify.sh`. Sign-in against a real, throwaway local Supabase:
  `scripts/test-two-step.mts`.
- Backup and restore: `docs/BACKUP-RESTORE.md`. The full versions of the operating documents are kept outside this public repo.
- All local checks at once: `scripts/verify.sh [--no-db] [--no-build]` (tsc, lint, DB tests, web build side by side).
  `.github/workflows/ci.yml` runs the same ones on every pull request.
- Live project: `scripts/apply-migrations.sh [--dry-run]` (psql, tracks in `supabase_migrations.schema_migrations`
  like the CLI) and `scripts/check-supabase.sh` (anonymous, read-only checks of tables/RLS/RPCs via `.env`).
  Scripts must stay bash-3.2 safe (macOS): no empty-array expansion under `set -u`.
- No-password route: `scripts/sql-editor-bundle.sh <dir>` wraps migrations for the dashboard SQL Editor
  (same tracking table). Copy with `LC_CTYPE=UTF-8 pbcopy`; verify the pasted text by SHA-256 before running.
- DB tests: `scripts/test-db.sh` — throwaway Postgres 16, applies migrations, runs `supabase/tests/NN_*_test.sql`
  in order (908 checks). Money helpers in `src/lib/money.ts` have no unit-test harness in the repo yet.
- Native compile check (web never bundles `read-bytes.ts` or geocoding):
  `npx expo export --platform ios --platform android --output-dir <tmp>`.
- Restart after `.env` edits: `EXPO_PUBLIC_*` vars are inlined at bundle time; restart `expo start`.

## Domain invariants

- Roles are never self-selected: first signup = owner; email matches a client = client; else pending.
  Only the owner changes roles (trigger `guard_profile_role`); owner can't demote themselves.
- Who is calling is `caller_id()`, never `auth.uid()`: it is null while a session still owes its two-step code
  (`needs_code()`), so `current_org()`, `my_role()` and every policy answer nothing. Older migrations still show `auth.uid()`:
  copy a function's body from the database, not from there. `29_two_step_test.sql` tries every table and function as a
  password-only user; a new function a signed-in user may call must be added to its `calls` list.
- `access_log` (owner-read, append-only even for `service_role`) holds ids and roles, never a name, email or amount; the screen
  looks names up while the person is still in the business. Password, email and two-step changes are logged for owners only: an
  owner can't see a cleaner's or client's elsewhere. Triggers write it (`log_member_change`, `log_invite`, `log_login_change`);
  `sync_two_step()` compares two-step with the last entry.
- Cleaners have no direct UPDATE on `jobs`/`job_checklist_items`; only via the RPCs above.
- Cleaners cannot cancel jobs; only the owner can. Cleaners start jobs only via `check_in`, and may
  complete one only after checking in to it.
- `check_in` / `check_out` are mirror images (assignment, geofence, "outside needs a note"). Change both
  and their mirrored tests together. Expected refusals return `{ok:false, reason}`, not errors.
- Geofence pass: `distance - min(accuracy, 100) <= geofence_m`. `within` is null when the property or the
  device had no location; that is "unverified", not "passed".
- `time_entries` FKs are `on delete restrict`: deleting a job or cleaner with recorded time must fail.
- One open time entry per cleaner (partial unique index). Server `now()` stamps times, never the device.
- Money is integer cents; tax rates are basis points (1300 = 13 %). Tax = round-half-away-from-zero of
  taxable subtotal × rate (`tax_on`), once per document, never per line. Pay = round(minutes × rate / 60) once
  per statement (`pay_for`).
- Quotes and invoices share `line_items` and `recalc_totals`; any totals change must keep both mirrored tests
  (03 test "invoice …" and "quote …" cases) equal.
- Only drafts change (`assert_draft`). Sending assigns the number under a row lock (`next_number`).
- A job is billable once across non-void invoices. Void requires no payments. Stripe payments can't be
  deleted in-app (refund in Stripe).
- `record_stripe_payment` is idempotent on `stripe_session_id` and executable only by `service_role`.
- Time on a pay statement is frozen (`guard_paid_time_entry`); withdraw the unpaid statement to edit it.
  Statement rate/total are snapshots.
- Cleaner "My hours" reads only `my_hours(p_from, p_to)` (caller's own entries in `current_org()`, org-local dates
  like `payable_entries`); its estimate is `pay_for` once per period, never per line. Pay periods come from
  `business_settings.pay_period` (weekly|biweekly) + `pay_period_anchor`, repeating both ways from the anchor.
- Prospects are `pending` profiles with `client_id` null on their requests. Pending users can only submit
  bookings and read their own requests; they must not see any other table. `convert_prospect_to_client`
  reuses an unlinked client with the same email (unique index on lower(email)) and refuses if the requester
  has since been given another role.
- Max 3 open (`new`) requests per requester (`max_open_requests`). One open change request per job.
- `close_request` scheduled for a booking must link a job or schedule of the same client; declined needs a reason.
- `check_in` refuses with `agreement_required` until the cleaner signs the latest agreement version;
  `check_out` is deliberately not gated (never strand a cleaner on the clock).
- Owner edits to time entries are stamped (`edited_by/edited_at`) by trigger; GPS columns are never overwritten.
- Auto check-out: `auto_close_stale_entries()` (service-role, hourly, all orgs) closes entries open > 12 h at the
  job's scheduled end (late check-in: + scheduled length), capped at 12 h, and sets `auto_closed_at`; job status is
  untouched. The 12 h matches `STALE_OPEN_HOURS` in `src/lib/timesheet.ts`; the flag clears after a later owner edit.
- Owner-added time: `add_time_entry` (owner, cleaner assigned, reason required, past, <= 24 h, no overlap with the
  cleaner's entries; open ones count to now) sets `added_at`, reason in `check_in_note`, no GPS. Screen
  `owner/time-entries/new?jobId=` from the job page; the timesheet flags it "Added by owner" instead of GPS flags.
- Recurrence `weekday` uses Postgres `dow` (0 = Sunday), same as JS `Date.getDay()`.
- `generate_recurring_jobs` is idempotent via unique `(recurrence_id, occurrence_date)`. Its cross-org twin
  `extend_recurring_jobs` (service-only, daily cron) must keep the same occurrence CTE; it sets org_id explicitly,
  uses each org's time zone, skips lapsed orgs, and assigns default cleaners only while they're active members.
- Users may edit only their own `full_name` and `phone` (`guard_profile_role` is an allowlist: every other
  profile column, incl. rate, email, role, `deactivated_at` and pet preferences, is owner-only). `delete_my_account` (App Store 5.1.1(v)) hard-deletes users with no work
  records and deactivates cleaners who have time entries, signed agreements or pay statements (records kept).
  Owner can't delete themselves. Deactivated cleaners are hidden from assignment pickers, shown in Team.
- Properties have a type and photo rule (home → none by default). The rule is enforced on `job_photos` and the
  storage upload policy for cleaners; `required` blocks *completing* (check_out/set_job_status) without an
  'after' photo but never blocks checking out. Cleaners can't read `clients`; use `cleaner_clients()`
  (name, phone only if `share_phone`). Client instructions/visit notes go through `set_property_instructions`
  / `set_job_client_note`; problem reports through `report_issue` / `resolve_issue`.
- Household (pets/children) lives on properties and booking_requests; clients write it only via
  `set_property_household` / `set_request_household`. When a request gets its property, answers the property
  lacks are copied by trigger (never overwritten).
- Buddy shifts: `jobs.cleaners_needed`; `check_out(p_complete)` completes only when no other cleaner on the job is
  still checked in (returns `waiting_for`), and a cleaner's `set_job_status('completed')` is refused meanwhile; the
  owner can always complete. Cleaners see teammates only via `job_team()` (names and times, no contact details).
- Job chat: `job_messages` is SELECT-only (`can_view_job`); posts go through `send_job_message`, open from the first
  check-in until 2 h after completion (closed if cancelled; the owner can always post). Read names via `job_chat()`
  (client first name, cleaner name or "Teammate", "Office"), never contact details. `purge_old_job_messages()`
  (90 days) is service-role only, scheduled by pg_cron when the extension exists.
- Photos are compressed on upload (long edge ≤ 1600 px, JPEG 0.7, `src/lib/photos.ts`). Retention: 30 days, 90 when
  the job has a problem report or the property is commercial/short-term (`photo_retention_days`).
  `purge_old_job_photos()` (service-role only) deletes expired rows and *returns* expired file names; the
  `purge-job-photos` Edge Function deletes the files via the Storage API (a SQL delete on storage.objects
  leaves the bytes). Scheduled daily by pg_cron + pg_net (SQL in the function header).
- Recurring job times are wall-clock in `America/Toronto` (DST-correct); one-off jobs use device local time.
- Schedule edits go through `update_recurrence` / `set_recurrence_active` / `delete_recurrence`: they delete the
  schedule's *unworked* future jobs (`drop_unworked_jobs`: scheduled, future, not moved via `set_job_times`
  (`rescheduled_at`), no client note, no cleaner beyond the defaults, no time/photos/lines/issues/chat/requests) and
  refill with `generate_recurring_jobs`; other jobs are kept and counted. Deleted, not cancelled: a cancelled job
  holds its occurrence slot. Clients/properties are deleted only via `delete_client` / `delete_property` (refuse
  with jobs, quotes, invoices or a portal login); `jobs.property_id` is ON DELETE RESTRICT.
- Checklists are copied onto jobs; editing a template never changes existing jobs.
- Previous visits (`visits/[id]`, property id, linked from the job page): `property_history(p_property_id, p_limit)` for
  the owner or a cleaner assigned to any job at the property (`can_see_property_history`); last completed visits with
  cleaner names (never emails), notes, problem reports, unticked items, photo *count* (storage follows job access, so
  no images). Average = labour minutes of closed entries, skipping visits with an auto-closed one; owner-added time counts, its
  reason isn't shown. On-site supplies: structured `properties.onsite_supplies` (≤ 500 chars) via `set_property_supplies`
  (same access), shown in Before you go.

## Gotchas

- 2026-12-08: Every RLS policy is `to authenticated`; otherwise anon queries call helper functions
  anon can't execute and error instead of returning nothing.
- 2026-12-08: Postgres grants function EXECUTE to PUBLIC by default; the migration revokes from
  PUBLIC and anon explicitly.
- 2026-12-08: Embedded `job_assignments` in job queries are RLS-filtered: empty for clients and
  only-own for cleaners. Don't read "empty" as "unassigned" outside the owner view.
- 2026-12-09: Supabase loads pg_safeupdate for API requests: UPDATE/DELETE without WHERE fails, even inside
  security-definer functions (singleton tables too: `where id`). Local Postgres doesn't, so
  `05_safeupdate_test.sql` scans function bodies for it.

## Decisions

- 2026-12-09: Web hosted on GitHub Pages (Actions deploy) at /JobManagementApp; `experiments.baseUrl` must
  match the repo name. SPA deep links work via a 404.html copy of index.html (pages return HTTP 404 status).
- 2026-12-09: Live project `cleanops` (ref gvfsudaisgnmhyxdvizr, ca-central-1). Migrations 1–4 applied via
  SQL Editor and verified (20 tables, all RLS, bucket + 3 storage policies, signup trigger). GitHub
  integration connected, "Deploy to production" off.

- 2026-12-08: Single-tenant (one Supabase project per business). Multi-tenant would need a
  `business_id` on every table and policy.
- 2026-12-08: Web output `single` (SPA), not `server`: the session lives in AsyncStorage on the client.
- 2026-12-31: Phones keep the session encrypted (`src/lib/session-storage.ts`: AES-GCM in AsyncStorage, key in the Keychain /
  Keystore); the first start moves a plain one over. `node scripts/test-session-storage.mts` checks it.
- 2026-12-31: OTA updates go to phones with the same `expo.version` (`runtimeVersion: appVersion`). Raise the version whenever a
  package with native code is added (1.1.0: expo-secure-store, expo-crypto), or the update crashes phones that lack it.
- 2026-12-08: Plain text date/time inputs (YYYY-MM-DD / HH:MM) to avoid a native date-picker dependency in v1.

## Backlog

- MED: No push notifications (email covers requests, replies, quotes, invoices, reminders). Email links to a
  signed-out app land on sign-in, which then opens the role home, not the linked quote/invoice; and a client whose
  active org differs sees nothing until they switch. Clients without an app account can't open the links.
- MED: The booking portal is most useful on the web; it needs a hosted web build (see the APP_URL item).
- LOW: Prospect spam is limited only by signup + 3 open requests; add CAPTCHA/email confirmation if abused.

- LOW: Invoice emails attach an HTML copy, not a PDF; quotes have no attachment.
- MED: Card payments need a hosted web build for `APP_URL` (e.g. `npx expo export --platform web` + any
  static host or EAS Hosting) before phone users can return from Stripe to a real page.
- MED: Stripe refunds aren't synced back (no `charge.refunded` handling); record them by hand for now.
- LOW: Overpayment via two Stripe sessions for different balances is recorded (invoice shows paid > total).
- LOW: Contractor HST (cleaners who charge you HST) isn't modelled on pay statements.

- LOW: Background geofence auto-check-in would need a development build + "Always" location permission.

- Phases 2–4 per README.

## Verification ritual

1. `npx tsc --noEmit && npx expo lint` after every edit.
2. Any migration change: add checks to `supabase/tests/rls_test.sql` and run `scripts/test-db.sh`.
3. UI changes: run the web preview and exercise the flow as each affected role.
