import { router } from 'expo-router';
import { useEffect, useState } from 'react';

import { ResetRequest } from '@/components/reset-request';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, ErrorText, Field, Loading, Notice, Screen } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { clearResetLink, MIN_PASSWORD, readResetLink } from '@/lib/password-reset';
import { recoveryClient } from '@/lib/supabase';

type Step = 'checking' | 'form' | 'refused' | 'none' | 'offline' | 'done';

/**
 * Where the emailed reset link lands. The link's session stays in its own client and ends when the password is saved;
 * the person then signs in the normal way, two-step code included.
 */
export default function ResetPassword() {
  const { session, needsCode, signOut } = useAuth();
  const [link] = useState(readResetLink);
  const [step, setStep] = useState<Step>(link.kind === 'tokens' ? 'checking' : link.kind);
  const [account, setAccount] = useState<{ id: string; email: string } | null>(null);
  /** Authenticators still to be confirmed. Supabase refuses a new password without a code when there are any. */
  const [factorIds, setFactorIds] = useState<string[]>([]);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function openLink() {
    if (link.kind !== 'tokens') return;
    setStep('checking');
    const { data, error } = await recoveryClient.auth.setSession({
      access_token: link.accessToken,
      refresh_token: link.refreshToken,
    });
    // Not on arrival: the router ignores a parameter change until its first state is in place.
    clearResetLink();
    if (error || !data.user) {
      console.error('[reset-password] opening the link failed', error?.status, error?.code);
      setStep(error && (!error.status || error.status >= 500) ? 'offline' : 'refused');
      return;
    }
    setAccount({ id: data.user.id, email: data.user.email ?? '' });
    setFactorIds((data.user.factors ?? []).filter((f) => f.status === 'verified').map((f) => f.id));
    setStep('form');
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the link once, on arrival
    openLink();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The code may come from any of the person's authenticators. Returns an error message, or null when it was right. */
  async function confirmCode() {
    let problem = 'That code is not right. Use the newest one in your authenticator app.';
    for (const factorId of factorIds) {
      const { error } = await recoveryClient.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
      if (!error) return null;
      console.error('[reset-password] code refused', error.status, error.code);
      if (error.code !== 'mfa_verification_failed') problem = error.message;
    }
    return problem;
  }

  async function save() {
    setError(null);
    if (password !== repeat) {
      setError("The two passwords don't match.");
      return;
    }
    setBusy(true);
    try {
      if (factorIds.length) {
        const problem = await confirmCode();
        if (problem) {
          setError(problem);
          return;
        }
        // The code counts for this link from here on, also when the password below is refused.
        setFactorIds([]);
      }
      const { error } = await recoveryClient.auth.updateUser({ password });
      if (error) {
        console.error('[reset-password] saving failed', error.status, error.code);
        if (error.name === 'AuthSessionMissingError' || error.code === 'session_not_found') setStep('refused');
        else setError(error.message);
        return;
      }
      // Whoever knew the old password is signed out on every device.
      const { error: outError } = await recoveryClient.auth.signOut({ scope: 'global' });
      if (outError) console.error('[reset-password] ending the other sessions failed', outError);
      // A sign-in still waiting for its code has no `session` here, and may be this person's: it starts again too.
      if (needsCode || session?.user.id === account?.id) await signOut();
      setStep('done');
    } finally {
      setBusy(false);
    }
  }

  if (step === 'checking') return <Loading />;

  if (step === 'offline') {
    return (
      <Screen>
        <ErrorText>Couldn&apos;t reach the server. Check your connection and try again.</ErrorText>
        <Button title="Try again" onPress={openLink} />
      </Screen>
    );
  }

  if (step === 'done') {
    return (
      <Screen>
        <Notice tone="success">Your password is changed, and you&apos;re signed out everywhere.</Notice>
        <Button
          title={session ? 'Continue' : 'Sign in'}
          icon="arrow-right"
          onPress={() => router.replace(session ? '/' : '/sign-in')}
        />
      </Screen>
    );
  }

  if (step === 'refused' || step === 'none') {
    return (
      <Screen>
        {step === 'refused' ? (
          <Notice tone="warning">This link has expired or was already used. Ask for a new one here.</Notice>
        ) : null}
        <Card>
          <ResetRequest email={email} onChangeEmail={setEmail} />
        </Card>
      </Screen>
    );
  }

  const canSave = password.length >= MIN_PASSWORD && repeat.length > 0 && (!factorIds.length || code.trim().length === 6);

  return (
    <Screen>
      <Card>
        <ThemedText type="small">Choose a new password for {account?.email}.</ThemedText>
        {factorIds.length ? (
          <Field
            label="Two-step code"
            value={code}
            onChangeText={setCode}
            keyboardType="number-pad"
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            maxLength={6}
            hint="Two-step sign-in is on for this account. Enter the 6 digits from your authenticator app."
          />
        ) : null}
        <Field
          label="New password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="new-password"
          textContentType="newPassword"
          hint={`At least ${MIN_PASSWORD} characters.`}
        />
        <Field
          label="Repeat the new password"
          value={repeat}
          onChangeText={setRepeat}
          secureTextEntry
          autoComplete="new-password"
          textContentType="newPassword"
          onSubmitEditing={canSave && !busy ? save : undefined}
        />
        <ErrorText>{error}</ErrorText>
        <Button title="Save password" onPress={save} busy={busy} disabled={!canSave} />
      </Card>
    </Screen>
  );
}
