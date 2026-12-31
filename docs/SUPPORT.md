# Support

For whoever answers customers of **JobOps** (repo: CleanOps). Anything marked `[to fill in]` must be filled in before support is announced.

| | |
|---|---|
| Support address | [to fill in] |
| Hours and reply time we promise | [to fill in] |
| Privacy questions | [to fill in] |

The people, the urgent contact, how someone is identified and the support log are in the internal copy, kept outside this public repo.

The app shows the address and reply time from one place, `SUPPORT` in `src/lib/support.ts`. While the address is `null`, the Help page says
it isn't set up yet. Fill in both files together; the website shows it after the next deploy.

## Who helps with what

- **Cleaners and clients ask their cleaning company first** about jobs, hours, pay, quotes and invoices. The company owns those records; the
  app's Help page says the same. Support doesn't change them.
- **Support is for the app itself**: signing in, a page that doesn't open, something that doesn't save.
- **Business owners** come to support directly, also about their JobOps subscription.

## Where people find Help

- Signed in, any role: the account button at the top right, then **Help**. Signed out: **Help** under the sign-in form.
- **Copy details for support** copies the app version, the platform and the business ID, nothing else. Signed out, the business ID is `none`.

## Where to look

| What | Where |
|---|---|
| Is it up? | The web app; the "Health check" workflow in GitHub Actions (daily, can be started by hand) |
| Version people have | Help, "Details for support" |
| Which business | The business ID is `organizations.id` |
| Database, sign-ins | Supabase project `cleanops`, Canada (Central) |
| Emails the app sent | Table `email_log` |
| Card payments | Stripe dashboard |

## Known questions

| They say | Answer |
|---|---|
| "Waiting for access" after signing up (cleaner) | The owner gives access on the Team page. Then tap **Check again**. |
| "Waiting for access" after signing up (client) | The company needs the same email on the client record that was used to sign up. Ask the company to check it. |
| My jobs or bookings are gone | Look in the account menu: with more than one business, **Switch business** shows the other one. Otherwise ask the company. |
| I can't check in | Allow location for the app; the check-in screen lists the steps. Without it, or outside the area, a note is enough. If it asks for an agreement, sign the newest version first. |
| My hours or pay are wrong | Ask the company: the owner can correct hours. |
| An invoice is wrong | Ask the company that sent it. |
| How do I delete my account? | Account button, **Delete my account**. It can't be undone, and the business keeps its work records. Owners can't do this in the app: write to support. |
| I can't sign in: forgot the password | On the sign-in page, **Forgot password?**, then the link in the email. It works once and for a limited time; the newest one counts. Saving signs them out everywhere, then they sign in with the new password. |
| I can't sign in: the reset email doesn't come | Check the spam folder, and that it's the email they signed up with (they can ask their company). The app shows the same answer whether or not an account exists, so don't tell them which it is either. If several people get none, check the auth logs in Supabase. |
| I can't sign in: "Email not confirmed" | Open the confirmation link sent after signing up. |
| I can't sign in: lost the phone with the two-step codes | Use a code from the backup authenticator. Without one, follow the internal guide. |
