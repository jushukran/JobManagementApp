# Setting up Supabase for CleanOps

About 15 minutes. You'll need a terminal in the `cleanops` folder. Keep your database password in a
password manager; nothing below asks you to paste it into a file or chat.

## 1. Create the project

1. Sign in at <https://supabase.com/dashboard> ("Continue with GitHub" is quickest).
2. **New project**:
   - Name: `cleanops`
   - Database password: use **Generate a password**, then save it in your password manager.
   - Region: **Canada (Central)**, so client data stays in Canada.
   - Plan: Free is fine to start.
3. Wait for the project to finish setting up (a couple of minutes).

## 2. Create the database tables

1. In the project, click **Connect** (top of the page) and choose the **Session pooler** connection string.
   It looks like `postgresql://postgres.abcd…:[YOUR-DATABASE-PASSWORD]@aws-…pooler.supabase.com:5432/postgres`.
   Copy it as shown, with the `[YOUR-…PASSWORD]` placeholder still in it.
2. Preview what will be applied (changes nothing):

   ```bash
   scripts/apply-migrations.sh --dry-run
   ```

   Paste the connection string when asked, then type your database password when psql asks.
   It should list four migrations as "would apply".
3. Apply them:

   ```bash
   scripts/apply-migrations.sh
   ```

   Re-running is safe: already-applied migrations are skipped.

**No database password handy?** Use the SQL Editor instead. `scripts/sql-editor-bundle.sh /tmp/cleanops-sql`
writes each migration wrapped in one transaction that refuses to run twice and records itself in the same
table the script uses. Copy each file with `LC_CTYPE=UTF-8 pbcopy < /tmp/cleanops-sql/<file>.sql` (plain
`pbcopy` garbles non-ASCII characters), paste into a new SQL Editor query and run them in filename order.
When the editor offers to enable RLS on `supabase_migrations.schema_migrations`, either choice is safe.

## 3. Connect the app

1. **Project Settings → API Keys**. Copy the **Project URL** and the **Publishable key** (`sb_publishable_…`;
   older projects call it the `anon` key). Never use the secret / `service_role` key in the app.
2. Create `.env` from the template and paste those two values in:

   ```bash
   cp .env.example .env
   ```

   `.env` is git-ignored, so it won't be pushed to GitHub.
3. Check the live project from the outside (read-only, signs nothing up):

   ```bash
   scripts/check-supabase.sh
   ```

   Expect `24 passed, 0 failed.` It also refuses to run if `.env` holds a secret key.

## 4. Sign-in settings

- **Authentication → Sign In / Providers → Email**: "Confirm email" is on by default. Leave it on for real
  customers; you can turn it off briefly while testing.
- **Authentication → URL Configuration → Site URL**: where confirmation links send people. Use
  `http://localhost:8081` while testing; change it to your hosted web address later.
- **Authentication → URL Configuration → Redirect URLs**: add `<your web address>/reset-password`, where the
  "Forgot password" email leads (also from the phone apps). Without it the link opens the Site URL instead.
- **Authentication → Emails → SMTP Settings**: set up your own email sender before real customers. Supabase's built-in
  one is for testing: it sends only a few emails an hour, and only to members of your Supabase organization.

## 5. Create your owner account first

```bash
npx expo start
```

Press `w` for the web version (or scan the QR code with Expo Go) and **create your own account before anyone
else signs up**. The first account becomes the owner. Then fill in **Settings** (business name, HST number,
e-Transfer email).

## Later: card payments

See "Card payments with Stripe" in the README. It needs the Supabase CLI and your Stripe account.
