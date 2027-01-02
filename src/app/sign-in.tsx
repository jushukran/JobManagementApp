import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ResetRequest } from '@/components/reset-request';
import { ThemedText } from '@/components/themed-text';
import { CodeField } from '@/components/two-step';
import { BrandMark, Button, ErrorText, Field, Segmented } from '@/components/ui';
import { Brand, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth';
import { endSentence } from '@/lib/org';
import { MIN_PASSWORD } from '@/lib/password-reset';
import { supabase } from '@/lib/supabase';
import { enterCode } from '@/lib/two-step';
import type { OrgPublic } from '@/lib/types';
import { useLoad } from '@/lib/use-load';

type Mode = 'sign-in' | 'sign-up' | 'forgot';

export default function SignIn() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { needsCode } = useAuth();
  // Arriving from a booking page (/b/<slug>): a new account joins that business.
  const params = useLocalSearchParams<{ org?: string; mode?: string; intent?: string }>();
  // From the landing page's "Start free trial": after sign-in the app goes straight to creating the business.
  const startingBusiness = params.intent === 'business' && !params.org;
  const bookingOrg = useLoad(async () => {
    if (!params.org) return null;
    const { data, error } = await supabase.rpc('org_public', { p_slug: params.org });
    if (error) console.error('[sign-in] org_public failed', error);
    return ((data ?? []) as OrgPublic[])[0] ?? null;
  }, [params.org]).data;
  const [mode, setMode] = useState<Mode>(params.mode === 'sign-up' ? 'sign-up' : 'sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === 'sign-in') {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) setError(error.message);
      } else {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            data: {
              full_name: fullName.trim() || null,
              ...(bookingOrg ? { org_slug: bookingOrg.slug } : {}),
              ...(startingBusiness ? { intent: 'business' } : {}),
            },
          },
        });
        if (error) setError(error.message);
        // With email confirmation on, Supabase returns a user but no session until the link is clicked.
        else if (!data.session) setNotice('Check your email to confirm your account, then sign in.');
      }
    } finally {
      setBusy(false);
    }
  }

  const canSubmit = email.includes('@') && password.length >= MIN_PASSWORD;

  function changeMode(next: Mode) {
    setMode(next);
    setError(null);
    setNotice(null);
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.flex, { backgroundColor: theme.background }]}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={[styles.hero, { backgroundColor: Brand.ink, paddingTop: insets.top + Spacing.five }]}>
          <View style={[styles.bubble, styles.bubbleA]} />
          <View style={[styles.bubble, styles.bubbleB]} />
          <View style={styles.brandRow}>
            <BrandMark size={56} />
            <View>
              <Text style={styles.brandName}>{Brand.name}</Text>
              <Text style={styles.brandTag}>{Brand.tagline.toUpperCase()}</Text>
            </View>
          </View>
          <Text style={styles.heroTitle}>
            {needsCode
              ? 'One more step'
              : mode === 'forgot'
                ? 'Forgot your password?'
                : mode === 'sign-in'
                  ? 'Welcome back'
                  : startingBusiness
                    ? 'Start your free trial'
                    : 'Create your account'}
          </Text>
          <Text style={styles.heroBody}>
            {needsCode
              ? 'Your password was right. Now the code.'
              : mode === 'forgot'
                ? 'You can choose a new one in a minute.'
                : bookingOrg
                  ? `Booking with ${endSentence(bookingOrg.name)}`
                  : startingBusiness
                    ? 'Create your account, then set up your business in a minute. 14 days free, no card.'
                    : 'Your cleanings, schedule and payments in one place.'}
          </Text>
        </View>

        <View style={styles.cardWrap}>
          <View
            style={[
              styles.card,
              { backgroundColor: theme.surface, borderColor: theme.border, boxShadow: `0 8px 24px ${theme.shadow}` },
            ]}>
            {needsCode ? (
              <CodeStep />
            ) : mode === 'forgot' ? (
              <>
                <ResetRequest email={email} onChangeEmail={setEmail} />
                <Button title="Back to sign in" variant="secondary" onPress={() => changeMode('sign-in')} />
              </>
            ) : (
              <>
                <Segmented
                  options={[
                    { value: 'sign-in', label: 'Sign in' },
                    { value: 'sign-up', label: 'Create account' },
                  ]}
                  value={mode}
                  onChange={changeMode}
                />

                {mode === 'sign-up' && (
                  <Field label="Full name" value={fullName} onChangeText={setFullName} autoComplete="name" textContentType="name" />
                )}
                <Field
                  label="Email"
                  value={email}
                  onChangeText={setEmail}
                  autoCapitalize="none"
                  autoComplete="email"
                  keyboardType="email-address"
                  textContentType="emailAddress"
                />
                <Field
                  label="Password"
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry
                  autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'}
                  textContentType={mode === 'sign-in' ? 'password' : 'newPassword'}
                  hint={mode === 'sign-up' ? `At least ${MIN_PASSWORD} characters.` : undefined}
                  onSubmitEditing={canSubmit ? submit : undefined}
                />

                <ErrorText>{error}</ErrorText>
                {notice ? <ThemedText type="small">{notice}</ThemedText> : null}

                <Button
                  title={mode === 'sign-in' ? 'Sign in' : 'Create account'}
                  icon={mode === 'sign-in' ? 'arrow-right' : undefined}
                  onPress={submit}
                  busy={busy}
                  disabled={!canSubmit}
                />
                {mode === 'sign-in' && (
                  <Button title="Forgot password?" variant="secondary" onPress={() => changeMode('forgot')} />
                )}

                {mode === 'sign-up' && (
                  <ThemedText type="small" themeColor="textSecondary">
                    Existing clients: use the email your cleaning company has on file and you&apos;ll see your bookings
                    right away. New customers: sign up and request a cleaning or quote. Cleaners: the owner will give you
                    access after you sign up.
                  </ThemedText>
                )}
              </>
            )}
          </View>
          <View style={styles.help}>
            <Button title="Help" icon="circle-question-mark" variant="secondary" onPress={() => router.push('/help')} />
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** The second step, for whoever turned it on. The database shows this session nothing until the code is right. */
function CodeStep() {
  const { signOut } = useAuth();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(digits: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await enterCode(digits);
    } catch (e) {
      console.error('[sign-in] the code was not accepted', e);
      setError(e instanceof Error ? e.message : String(e));
      setCode('');
      setBusy(false);
    }
  }

  return (
    <>
      <CodeField value={code} onChange={setCode} onDone={submit} />
      <ErrorText>{error}</ErrorText>
      <Button title="Continue" icon="arrow-right" onPress={() => submit(code)} busy={busy} disabled={code.length !== 6} />
      <Button title="Use another account" variant="secondary" disabled={busy} onPress={signOut} />
      <ThemedText type="small" themeColor="textSecondary">
        Lost your phone? A code from your backup authenticator works here too.
      </ThemedText>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scroll: { flexGrow: 1, paddingBottom: Spacing.five },
  hero: {
    overflow: 'hidden',
    paddingHorizontal: Spacing.four,
    paddingBottom: 72,
    gap: Spacing.two,
    borderBottomLeftRadius: 28,
    borderBottomRightRadius: 28,
  },
  bubble: { position: 'absolute', borderRadius: 999, backgroundColor: 'rgba(22, 186, 225, 0.18)' },
  bubbleA: { width: 220, height: 220, right: -60, top: -40 },
  bubbleB: { width: 120, height: 120, right: 90, bottom: -50, backgroundColor: 'rgba(255, 232, 35, 0.10)' },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: Spacing.four,
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
  },
  brandName: { color: '#FFFFFF', fontSize: 22, fontWeight: 800, letterSpacing: -0.3 },
  brandTag: { color: Brand.mint, fontSize: 12, fontWeight: 800, letterSpacing: 3 },
  heroTitle: {
    color: '#FFFFFF',
    fontSize: 30,
    lineHeight: 36,
    fontWeight: 800,
    letterSpacing: -0.5,
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
  },
  heroBody: { color: '#C9D8EC', fontSize: 16, lineHeight: 24, width: '100%', maxWidth: 440, alignSelf: 'center' },
  cardWrap: { marginTop: -48, paddingHorizontal: Spacing.three },
  help: { width: '100%', maxWidth: 440, alignSelf: 'center', marginTop: Spacing.three },
  card: {
    padding: Spacing.four,
    gap: Spacing.three,
    borderRadius: Radius.lg + 6,
    borderWidth: StyleSheet.hairlineWidth,
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
  },
});
