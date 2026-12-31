// Tries two-step sign-in against a REAL local Supabase (Auth, REST and Storage), as an owner, a cleaner and a client it makes up.
// The database tests cover the rules; this covers what they take on trust from the auth server: that a password alone can't
// add or remove an authenticator or change the password, and that turning it on ends older password-only sessions.
// Usage: SUPABASE_URL=http://localhost:<port> SUPABASE_KEY=<publishable> node scripts/test-two-step.mts
// Only localhost, and only a throwaway project: the business it makes stays behind (an owner's account can't be deleted).
// Prints no key, code or token.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createHmac, randomBytes } from 'node:crypto';

const url = process.env.SUPABASE_URL ?? '';
const key = process.env.SUPABASE_KEY ?? '';
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(url) || !key) {
  console.error('Set SUPABASE_URL (localhost only) and SUPABASE_KEY.');
  process.exit(2);
}

let failed = 0;
const check = (ok: boolean, what: string, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || !detail ? '' : ` (${detail})`}`);
};
const client = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

/** The code an authenticator app would show now (RFC 6238, SHA-1, 30 seconds). */
function totp(secret: string) {
  const bits = [...secret.replace(/=+$/, '')].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const bytes = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac('sha1', bytes).update(counter).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
const wrong = (code: string) => String((Number(code) + 111111) % 1000000).padStart(6, '0');
function must<T>({ data, error }: { data: T; error: { message: string } | null }, what: string): NonNullable<T> {
  if (error || data == null) throw new Error(`${what}: ${error?.message ?? 'no answer'}`);
  return data as NonNullable<T>;
}

const run = randomBytes(4).toString('hex');
const password = randomBytes(12).toString('base64url');
const mail = (who: string) => `${who}-${run}@example.test`;
async function signUp(who: string, data: Record<string, string> = {}) {
  const c = client();
  must(await c.auth.signUp({ email: mail(who), password, options: { data } }), `sign-up ${who}`);
  return c;
}
async function signIn(who: string) {
  const c = client();
  const { error } = await c.auth.signInWithPassword({ email: mail(who), password });
  if (error) throw new Error(`sign-in ${who}: ${error.message}`);
  return c;
}

// A business with a cleaner, a client, and a job with a photo that all three can open.
const owner = await signUp('owner', { intent: 'business' });
const org = must(
  await owner.rpc('create_organization', { p_name: 'Two Step Clean', p_slug: `two-step-${run}`, p_timezone: 'America/Toronto', p_tax_rate_bp: 1300 }),
  'create_organization',
) as string;
const customer = must(await owner.from('clients').insert({ name: 'Made-up client', email: mail('client') }).select('id').single(), 'client').id;
must(await owner.rpc('create_invite', { p_email: mail('cleaner'), p_role: 'cleaner' }), 'invite cleaner');
must(await owner.rpc('create_invite', { p_email: mail('client'), p_role: 'client', p_client_id: customer }), 'invite client');
const people: Record<string, SupabaseClient> = { owner, cleaner: await signUp('cleaner'), client: await signUp('client') };
const cleanerId = must(await people.cleaner.auth.getUser(), 'cleaner id').user!.id;
const property = must(
  await owner.from('properties').insert({ client_id: customer, address: '1 Made-up St', photo_rule: 'allowed' }).select('id').single(),
  'property',
).id;
const job = must(
  await owner.rpc('create_job', {
    p_property_id: property, p_title: 'Clean', p_start: new Date(Date.now() + 864e5).toISOString(),
    p_end: new Date(Date.now() + 9e7).toISOString(), p_cleaner_ids: [cleanerId],
  }),
  'create_job',
) as string;
const path = `${org}/${job}/made-up.jpg`;
const upload = await people.cleaner.storage.from('job-photos').upload(path, new Blob([randomBytes(64)], { type: 'image/jpeg' }), { contentType: 'image/jpeg' });
if (upload.error) throw new Error(`upload: ${upload.error.message}`);

/** What a session can open: its business, the job, the photo, and a function's answer. */
async function sees(c: SupabaseClient) {
  let rows = 0;
  for (const t of ['profiles', 'organizations', 'org_members', 'business_settings', 'jobs']) {
    const { data, error } = await c.from(t).select('*');
    if (error) throw new Error(`${t}: ${error.message}`);
    rows += data.length ? 1 : 0;
  }
  const photo = !(await c.storage.from('job-photos').download(path)).error;
  const link = !(await c.storage.from('job-photos').createSignedUrl(path, 60)).error;
  const role = (await c.rpc('my_role')).data != null;
  return [rows === 5, photo, link, role, rows > 0];
}
const nothing = (s: boolean[]) => !s.some(Boolean);
const everything = (s: boolean[]) => s.every(Boolean);
const enroll = async (c: SupabaseClient, friendlyName: string) =>
  must(await c.auth.mfa.enroll({ factorType: 'totp', friendlyName }), 'enroll') as { id: string; totp: { secret: string } };
const verify = (c: SupabaseClient, f: { id: string; totp: { secret: string } }) =>
  c.auth.mfa.challengeAndVerify({ factorId: f.id, code: totp(f.totp.secret) });

async function tryAs(who: string) {
  const me = people[who];
  const say = (ok: boolean, what: string, detail?: string) => check(ok, `${who}: ${what}`, detail);
  say(everything(await sees(me)), 'without two-step sign-in, a password opens everything');
  const older = await signIn(who);

  const main = await enroll(me, 'Main');
  say(everything(await sees(older)), 'a setup that was not confirmed changes nothing');
  const bad = await me.auth.mfa.challengeAndVerify({ factorId: main.id, code: wrong(totp(main.totp.secret)) });
  say(bad.error?.code === 'mfa_verification_failed', 'a wrong code does not turn it on', bad.error?.code);
  const good = await verify(me, main);
  say(!good.error, 'the right code does', good.error?.message);
  say(everything(await sees(me)), 'the session that turned it on keeps working');
  say(nothing(await sees(older)), 'a password-only session from before is shut out at once');
  say(!!(await older.auth.refreshSession()).error, 'and cannot be renewed');

  const thief = await signIn(who);
  say((await thief.rpc('needs_code')).data === true, 'a new password-only session is told to enter a code');
  say(nothing(await sees(thief)), 'and sees no row or photo');
  say(!!(await thief.storage.from('job-photos').upload(`${org}/${job}/planted.jpg`, new Blob(['x'], { type: 'image/jpeg' }))).error, 'and cannot add a photo');
  await thief.storage.from('job-photos').remove([path]);
  say(everything(await sees(me)), 'or delete one');
  say(!!(await thief.rpc('delete_my_account')).error, 'or delete the account');
  say(!!(await thief.auth.mfa.unenroll({ factorId: main.id })).error, 'or remove the authenticator');
  say(!!(await thief.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Thief' })).error, 'or add their own');
  say(!!(await thief.auth.updateUser({ password: randomBytes(12).toString('base64url') })).error, 'or change the password', 'the auth server allowed it');
  say(!!(await thief.auth.updateUser({ email: mail('thief') })).error, 'or the email', 'the auth server allowed it');

  const backup = await enroll(me, 'Backup');
  await verify(me, backup);
  const lost = await signIn(who);
  say(!(await verify(lost, backup)).error && everything(await sees(lost)), 'a code from the backup authenticator opens everything');
  say(!(await lost.auth.mfa.unenroll({ factorId: main.id })).error, 'and the lost one can then be removed');
  await lost.auth.refreshSession();
  say(everything(await sees(lost)), 'which leaves this session signed in');
  say(!(await lost.auth.mfa.unenroll({ factorId: backup.id })).error, 'the last one can be removed');
  say(everything(await sees(await signIn(who))), 'then a password is enough again');

  if (who === 'owner') return;
  const again = await enroll(lost, 'Main');
  await verify(lost, again);
  const gone = await lost.rpc('delete_my_account');
  say(gone.data === 'deleted', 'an account with two-step sign-in on can be deleted', gone.error?.message ?? gone.data);
  say(!!(await client().auth.signInWithPassword({ email: mail(who), password })).error, 'and is gone');
}

// Side by side: each has their own login, and only their own photo-free rows change.
await Promise.all(Object.keys(people).map(tryAs));
console.log(failed ? `${failed} FAILED` : 'ALL TWO-STEP SIGN-IN CHECKS PASSED');
process.exit(failed ? 1 : 0);
