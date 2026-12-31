# Backup and restore

How to copy a CleanOps project (database and files) and bring it back. The commands were tried on a local Supabase with made-up data
(CLI 3.6.0). Where copies are kept, for how long and who can open them is written down outside this public repo.

A copy holds customers' data. Encrypt it before it leaves the computer, and never put it in the repo or in chat.

## Make a copy

In a new, private folder. `<remote>` is `--remote=<project-ref>` for the hosted project.

```bash
supabase db dump <remote> -f data.sql --use-copy --data-only -x storage.buckets_vectors -x storage.vector_indexes
```
```bash
supabase storage cp -r ss:///job-photos ./photos --experimental <remote>
```
```bash
supabase storage cp -r ss:///org-assets ./logos --experimental <remote>
```

(For a local project: `db dump --local`; `storage cp` needs no flag.) Count the files against `storage.objects`, then encrypt the folder. The
tables themselves are not in the copy: they come from `supabase/migrations`, so note the commit that was live.

## Restore

Into a **new, empty project**, never over the broken one: it is evidence, and may hold newer records.

1. Apply the migrations of the commit that was live (`scripts/apply-migrations.sh`). This also makes the triggers on `auth.users` and
   the photo rules, which a plain dump of the tables leaves out.
2. **Stop the timed jobs** (Database, Cron) until step 7, or old reminders and emails may go out, and photos be deleted, while you check.
3. Load the data. The migrations already made the first business and the two buckets, so empty those first, or the load stops on a duplicate:

   ```bash
   (echo "set session_replication_role = replica; delete from public.org_subscriptions where true; delete from public.business_settings where true; delete from public.organizations where true; delete from storage.buckets where true;"; cat data.sql) | psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 --single-transaction -f -
   ```

   It is one transaction: it loads everything or nothing. Locally this ran as `supabase_admin`.
4. Put the files back, **folder by folder** (one per business). Copying `./photos` itself puts them one level too deep:

   ```bash
   for d in photos/*/; do supabase storage cp -r "${d%/}" ss:///job-photos --experimental <remote>; done
   ```

   The same for `logos/*/` into `ss:///org-assets`.
5. Set what is not in the copy: the sign-in settings, the Edge Functions and their secrets, the Stripe webhook address.
6. Check, before anyone uses it: the same row counts as the old project; `scripts/check-supabase.sh`; an owner, a cleaner and a client sign
   in, see their own jobs and open a photo; an account with two-step sign-in is asked for its code.
7. Point the app at the new project (`EXPO_PUBLIC_*`), publish the website and a phone update, then start the timed jobs. Everyone has to
   sign in again.
8. **Delete again** every account that was deleted after the copy was made: the restore brings them back.

Practise it every six months and after a change to sign-in or photos.
