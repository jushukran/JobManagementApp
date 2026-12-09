# CleanOps

Job management for a cleaning business: clients and properties, one-off and recurring jobs,
cleaner checklists and job status. One Expo (React Native) codebase runs on iPhone, Android and the web,
backed by Supabase (Postgres, logins, row-level security).

**Phase 1 (this code):** owner / cleaner / client logins, clients & properties, jobs, recurring schedules
(weekly, every 2 weeks, monthly), checklist templates, job status.
**Next:** Phase 2 GPS check-in/out with geofence + timesheets + photos · Phase 3 quotes, invoices (HST), Stripe,
contractor pay · Phase 4 client booking portal.

## Who sees what

| Role | Gets the role by | Can |
|---|---|---|
| Owner | First account ever created | Everything |
| Cleaner | Owner sets it in **Team** | See jobs they're assigned to, start/complete them, tick checklist items |
| Client | Signing up with the email on their client record | See their own properties, jobs and checklists (read-only) |
| Pending | Any other signup | Nothing until the owner assigns a role |

These rules live in the database (`supabase/migrations/`), not just the app, so they hold even if someone calls the API directly.

## Setup

1. **Node 22.13+** (Expo SDK 58 requirement). With nvm: `nvm use` (reads `.nvmrc`).
2. `npm install`
3. **Supabase project:** create one at supabase.com (free tier is fine), then in **SQL Editor** run
   `supabase/migrations/20261208000000_phase1_core.sql` once.
   (Or with the Supabase CLI: `supabase link` then `supabase db push`.)
4. **Auth settings:** Authentication → Providers → Email is on by default. For quick testing you can turn off
   "Confirm email"; turn it back on before real clients sign up.
5. `cp .env.example .env` and paste your project URL and publishable key.
6. `npx expo start` — press `w` for web, or scan the QR code with Expo Go on your phone.
7. **Create your account first.** The first signup becomes the owner.

### Typical first run

1. Checklists → create "Standard clean" and add items.
2. Clients → + Client (with address).
3. Have a cleaner download Expo Go / open the web app and create an account → Team → set them to Cleaner.
4. On the client page → + Recurring (pick the cleaner and checklist). Jobs for the next 8 weeks appear on Schedule.
5. Schedule → **Fill next 8 weeks** tops recurring jobs up; run it weekly (safe to repeat).

## Development

```bash
npx expo start          # dev server
npx tsc --noEmit        # typecheck
npx expo lint           # lint
scripts/test-db.sh      # applies migrations to a throwaway local Postgres and runs 45 access-rule checks
```

`scripts/test-db.sh` needs a local Postgres 16 install (defaults to `/Library/PostgreSQL/16/bin`; override with `PG_BIN`).
It stubs Supabase's `auth` schema (`supabase/tests/auth_stub.sql`); never run that stub against Supabase.

## Publishing to the stores

Needs an Apple Developer account ($99 USD/yr) and a Google Play account ($25 USD once), then
`npx eas-cli@latest build` and `npx eas-cli@latest submit`. Until then, test on phones with Expo Go.
