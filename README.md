# CleanOps

Job management for a cleaning business: clients and properties, one-off and recurring jobs,
cleaner checklists and job status. One Expo (React Native) codebase runs on iPhone, Android and the web,
backed by Supabase (Postgres, logins, row-level security).

**Phase 1:** owner / cleaner / client logins, clients & properties, jobs, recurring schedules
(weekly, every 2 weeks, monthly), checklist templates, job status.
**Phase 2:** GPS check-in/out against a geofence around each property, automatic timesheets with flags
for anything the owner should review, before/after/issue photos.
**Next:** Phase 3 quotes, invoices (HST), Stripe, contractor pay · Phase 4 client booking portal.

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

## Who sees what

| Role | Gets the role by | Can |
|---|---|---|
| Owner | First account ever created | Everything |
| Cleaner | Owner sets it in **Team** | See jobs they're assigned to, check in/out at the property, tick checklist items, add photos, see their own hours |
| Client | Signing up with the email on their client record | See their own properties, jobs, checklists and job photos (read-only) |
| Pending | Any other signup | Nothing until the owner assigns a role |

These rules live in the database (`supabase/migrations/`), not just the app, so they hold even if someone calls the API directly.

## Setup

1. **Node 22.13+** (Expo SDK 58 requirement). With nvm: `nvm use` (reads `.nvmrc`).
2. `npm install`
3. **Supabase project:** create one at supabase.com (free tier is fine), then in **SQL Editor** run each file in
   `supabase/migrations/` once, in filename order. The phase 2 file also creates the private `job-photos`
   storage bucket.
   (Or with the Supabase CLI: `supabase link` then `supabase db push`.)
4. **Auth settings:** Authentication → Providers → Email is on by default. For quick testing you can turn off
   "Confirm email"; turn it back on before real clients sign up.
5. `cp .env.example .env` and paste your project URL and publishable key.
6. `npx expo start` — press `w` for web, or scan the QR code with Expo Go on your phone.
7. **Create your account first.** The first signup becomes the owner.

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
scripts/test-db.sh      # applies migrations to a throwaway local Postgres and runs 106 access-rule checks
```

`scripts/test-db.sh` needs a local Postgres 16 install (defaults to `/Library/PostgreSQL/16/bin`; override with `PG_BIN`).
It stubs Supabase's `auth` and `storage` schemas (`supabase/tests/auth_stub.sql`); never run that stub against
Supabase. Tests are `supabase/tests/NN_*_test.sql`, run in order against the same database.

## Publishing to the stores

Needs an Apple Developer account ($99 USD/yr) and a Google Play account ($25 USD once), then
`npx eas-cli@latest build` and `npx eas-cli@latest submit`. Until then, test on phones with Expo Go.
