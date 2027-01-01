import { Image } from 'expo-image';
import * as Linking from 'expo-linking';
import { useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { AboveKeyboard, Badge, Button, Card, ErrorText, Field, Heading, Loading } from '@/components/ui';
import { Radius, Spacing } from '@/constants/theme';
import { formatDay } from '@/lib/format';
import { authenticators, confirmSetup, MAX_AUTHENTICATORS, removeAuthenticator, startSetup, type Setup } from '@/lib/two-step';
import { useLoad } from '@/lib/use-load';

/** The six digits from the authenticator app. The sixth one sends it: a phone's number pad covers the button and has no return key. */
export function CodeField({ value, onChange, onDone }: { value: string; onChange: (code: string) => void; onDone: (code: string) => void }) {
  function type(text: string) {
    const code = text.replace(/\D/g, '').slice(0, 6);
    onChange(code);
    if (code.length === 6 && code !== value) onDone(code);
  }
  return (
    <Field
      label="Code from your authenticator app"
      value={value}
      onChangeText={type}
      keyboardType="number-pad"
      autoComplete="one-time-code"
      textContentType="oneTimeCode"
      placeholder="6 digits"
      onSubmitEditing={value.length === 6 ? () => onDone(value) : undefined}
    />
  );
}

/** Turn two-step sign-in on or off, and keep a second authenticator for a lost phone. */
export function TwoStepCard({ onChanged }: { onChanged?: () => void }) {
  const { data: list, error: loadError, loading, reload } = useLoad(authenticators, []);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const on = !!list?.length;

  async function run(what: string, action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      console.error(`[two-step] ${what} failed`, e);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const start = () => run('starting', async () => setSetup(await startSetup()));
  const confirm = (digits: string) =>
    run('confirming', async () => {
      if (!setup) return;
      try {
        await confirmSetup(setup.id, digits);
      } catch (e) {
        setCode('');
        throw e;
      }
      setSetup(null);
      setCode('');
      await reload();
      onChanged?.();
    });
  const cancel = () =>
    run('cancelling', async () => {
      const id = setup?.id;
      setSetup(null);
      setCode('');
      if (id) await removeAuthenticator(id);
    });
  const remove = (id: string) =>
    run('removing', async () => {
      await removeAuthenticator(id);
      setRemoving(null);
      await reload();
      onChanged?.();
    });

  return (
    <>
      <Heading right={list ? <Badge label={on ? 'On' : 'Off'} tone={on ? 'success' : 'neutral'} /> : undefined}>
        Two-step sign-in
      </Heading>
      <ErrorText>{loadError ? `Couldn't load your sign-in settings: ${loadError}` : null}</ErrorText>
      {loadError ? <Button title="Try again" variant="secondary" onPress={reload} /> : null}
      {loading && !list ? <Loading /> : null}
      {list && !loadError ? (
        <Card>
          {setup ? (
            <SetupSteps setup={setup} />
          ) : (
            <ThemedText type="small" themeColor="textSecondary">
              {on
                ? 'Signing in takes your password and a code from your authenticator app.'
                : 'Ask for a code from an app on your phone as well as your password, so a stolen password is not enough to get into your account.'}
            </ThemedText>
          )}
          {setup ? (
            <>
              <AboveKeyboard>
                <CodeField value={code} onChange={setCode} onDone={confirm} />
                <ErrorText>{error}</ErrorText>
                <Button title={on ? 'Add it' : 'Turn on'} busy={busy} disabled={code.length !== 6} onPress={() => confirm(code)} />
              </AboveKeyboard>
              <Button title="Cancel" variant="secondary" disabled={busy} onPress={cancel} />
            </>
          ) : (
            <>
              {list.map((a) => (
                <View key={a.id} style={styles.row}>
                  <View style={styles.flex}>
                    <ThemedText type="smallBold">{a.name} authenticator</ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">
                      Added {formatDay(a.added)}
                    </ThemedText>
                  </View>
                  {removing === a.id ? null : (
                    <Button title="Remove" variant="secondary" disabled={busy} onPress={() => setRemoving(a.id)} />
                  )}
                </View>
              ))}
              {removing ? (
                <>
                  <ThemedText type="small">
                    {list.length === 1
                      ? 'This turns two-step sign-in off. Your password alone will open your account.'
                      : 'Codes from this authenticator stop working. You may be asked for a code from the other one.'}
                  </ThemedText>
                  <Button
                    title={list.length === 1 ? 'Turn off' : 'Remove it'}
                    variant="danger"
                    busy={busy}
                    onPress={() => remove(removing)}
                  />
                  <Button title="Keep it" variant="secondary" disabled={busy} onPress={() => setRemoving(null)} />
                </>
              ) : null}
              <ErrorText>{error}</ErrorText>
              {on && list.length < MAX_AUTHENTICATORS && !removing ? (
                <>
                  <ThemedText type="small">
                    If you lose your phone you can&apos;t sign in without a code. Add a second authenticator on another phone,
                    a tablet or a password manager.
                  </ThemedText>
                  <Button title="Add a backup" variant="secondary" busy={busy} onPress={start} />
                </>
              ) : null}
              {on ? null : <Button title="Set it up" icon="shield-check" variant="secondary" busy={busy} onPress={start} />}
            </>
          )}
        </Card>
      ) : null}
    </>
  );
}

function SetupSteps({ setup }: { setup: Setup }) {
  const [error, setError] = useState<string | null>(null);

  async function open() {
    try {
      await Linking.openURL(setup.uri);
    } catch (e) {
      // Not the error itself: it can quote the address, which holds the key.
      console.error('[two-step] no app opened the setup link', e instanceof Error ? e.name : typeof e);
      setError('No authenticator app opened. Type the key into it instead.');
    }
  }

  return (
    <>
      <ThemedText type="small">
        {Platform.OS === 'web'
          ? '1. Scan this with an authenticator app, such as Apple Passwords, Google Authenticator or 1Password. Or type the key into it.'
          : '1. Add this account to an authenticator app, such as Apple Passwords, Google Authenticator or 1Password.'}
      </ThemedText>
      {Platform.OS === 'web' ? (
        <View style={styles.qr}>
          <Image source={setup.qr} accessibilityLabel="Setup code to scan" style={styles.qrImage} contentFit="contain" />
        </View>
      ) : (
        <Button title="Open my authenticator app" variant="secondary" onPress={open} />
      )}
      <ErrorText>{error}</ErrorText>
      <ThemedText type="small" themeColor="textSecondary">
        Setup key. Anyone who has it can make your codes.
      </ThemedText>
      <ThemedText type="smallBold" selectable>
        {setup.key.match(/.{1,4}/g)?.join(' ')}
      </ThemedText>
      <ThemedText type="small">2. Type the code it shows.</ThemedText>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  // White whatever the theme: a dark background can't be scanned.
  qr: { backgroundColor: '#FFFFFF', padding: Spacing.three, borderRadius: Radius.md, alignSelf: 'center' },
  qrImage: { width: 180, height: 180 },
});
