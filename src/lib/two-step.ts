import { supabase } from '@/lib/supabase';

// Two-step sign-in with an authenticator app (Supabase MFA). The database asks for the code too: needs_code() / caller_id().
// Never log or store a setup key or a code.

/** A second one is the way back in when a phone is lost. */
export const MAX_AUTHENTICATORS = 2;
const NAMES = ['Main', 'Backup'];
const ISSUER = 'JobOps';

export type Authenticator = { id: string; name: string; added: string };
export type Setup = { id: string; key: string; uri: string; qr: string };

/** Supabase's messages are for developers; these are the ones a person meets. */
function plain(error: { message: string; code?: string }) {
  switch (error.code) {
    case 'mfa_verification_failed':
    case 'mfa_verification_rejected':
      return "That code didn't work. Type the newest one from the app, and check that your phone's clock is right.";
    case 'mfa_challenge_expired':
      return 'That took too long. Type the newest code from the app.';
    case 'over_request_rate_limit':
      return 'Too many tries. Wait a few minutes, then use a new code.';
    case 'session_not_found':
    case 'session_expired':
      return 'You were signed out. Sign in again.';
    default:
      return error.message;
  }
}

/** Lets the access log catch up with what is on now. A failure is logged, not shown: the next start tries again. */
export async function logTwoStep() {
  const { error } = await supabase.rpc('sync_two_step');
  if (error) console.error('[two-step] sync_two_step failed', error);
}

async function factors() {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error) throw new Error(plain(error));
  return data.all.filter((f) => f.factor_type === 'totp');
}

/** The confirmed authenticators, oldest first. */
export async function authenticators(): Promise<Authenticator[]> {
  return (await factors())
    .filter((f) => f.status === 'verified')
    .map((f) => ({ id: f.id, name: f.friendly_name || NAMES[0], added: f.created_at }))
    .sort((a, b) => (a.added < b.added ? -1 : 1));
}

/** Finishes signing in. The code may come from either authenticator; the user doesn't have to say which. */
export async function enterCode(code: string) {
  const list = await authenticators();
  if (!list.length) throw new Error('No authenticator was found. Sign in again.');
  for (const [i, { id }] of list.entries()) {
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: id, code });
    if (!error) return;
    if (error.code !== 'mfa_verification_failed' || i === list.length - 1) throw new Error(plain(error));
  }
}

/** Nothing is on until confirmSetup. An earlier setup that was never confirmed is dropped. */
export async function startSetup(): Promise<Setup> {
  const all = await factors();
  for (const f of all.filter((x) => x.status !== 'verified')) await remove(f.id);
  const used = all.filter((f) => f.status === 'verified').map((f) => f.friendly_name);
  const friendlyName = NAMES.find((n) => !used.includes(n));
  if (!friendlyName) throw new Error('You already have two authenticators.');
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', issuer: ISSUER, friendlyName });
  if (error) throw new Error(plain(error));
  return { id: data.id, key: data.totp.secret, uri: data.totp.uri, qr: data.totp.qr_code };
}

export async function confirmSetup(id: string, code: string) {
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: id, code });
  if (error) throw new Error(plain(error));
  await logTwoStep();
}

async function remove(id: string) {
  const { error } = await supabase.auth.mfa.unenroll({ factorId: id });
  if (error) throw new Error(plain(error));
}

/** Removes an authenticator, or a setup that wasn't finished. Without any, two-step sign-in is off. */
export async function removeAuthenticator(id: string) {
  await remove(id);
  // The session may have rested on this authenticator: get its new standing now, not at the next hourly refresh.
  const { error } = await supabase.auth.refreshSession();
  if (error) console.error('[two-step] refreshing the session failed', error);
  await logTwoStep();
}
