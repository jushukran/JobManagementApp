import { DarkTheme, DefaultTheme, Stack, ThemeProvider, type Theme } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { StyleSheet, useColorScheme, View } from 'react-native';

import { accountHeaderRight } from '@/components/account-button';
import { detailScreenOptions, homeScreenOptions } from '@/components/header-home';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useStackOptions } from '@/hooks/use-stack-options';
import { AuthProvider, useActiveOrg, useAuth } from '@/lib/auth';
import { brandPalette } from '@/lib/brand';
import type { Organization } from '@/lib/types';
import { supabaseConfigured } from '@/lib/supabase';

SplashScreen.preventAutoHideAsync();

function navigationTheme(dark: boolean, org: Organization | null): Theme {
  const base = dark ? DarkTheme : DefaultTheme;
  const c = brandPalette(dark, org);
  return {
    ...base,
    colors: { ...base.colors, primary: c.tint, background: c.background, card: c.header, text: c.onHeader, border: c.border },
  };
}

export default function RootLayout() {
  return supabaseConfigured ? (
    <AuthProvider>
      <BrandedNavigation>
        <RootNavigator />
      </BrandedNavigation>
    </AuthProvider>
  ) : (
    <BrandedNavigation>
      <SetupNeeded />
    </BrandedNavigation>
  );
}

/** Header and navigation colours follow the active org's brand (defaults before sign-in). */
function BrandedNavigation({ children }: { children: React.ReactNode }) {
  const colorScheme = useColorScheme();
  const org = useActiveOrg();
  return <ThemeProvider value={navigationTheme(colorScheme === 'dark', org)}>{children}</ThemeProvider>;
}

// Guards here only decide which screens render. Data access is enforced by row-level
// security in the database; never rely on these guards to hide data.
function RootNavigator() {
  const { session, profile, loading } = useAuth();
  const stackOptions = useStackOptions();

  useEffect(() => {
    if (!loading) SplashScreen.hideAsync();
  }, [loading]);

  if (loading) return null;

  const role = session ? profile?.role : undefined;
  const hasAccess = role === 'owner' || role === 'cleaner' || role === 'client';

  return (
    <Stack screenOptions={stackOptions}>
      {/* Screens without a header have a title too: iOS lists it when Back is held down. */}
      <Stack.Screen name="index" options={{ title: 'Home', headerShown: false }} />
      {/* Public booking page for an org: /b/<slug>. */}
      <Stack.Screen name="b/[slug]" options={{ title: 'Booking', headerShown: false }} />
      {/* Outside the guards: people who can't sign in need it too. */}
      <Stack.Screen name="help" options={{ title: 'Help', ...detailScreenOptions }} />
      {/* Where the emailed link lands. Outside the guards: it must open signed out, and signed in as someone else. */}
      <Stack.Screen name="reset-password" options={{ title: 'New password', ...detailScreenOptions }} />
      <Stack.Protected guard={!session}>
        <Stack.Screen name="sign-in" options={{ title: 'Sign in', headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={!!session}>
        <Stack.Screen name="new-business" options={{ title: 'Start a business', ...detailScreenOptions, headerRight: accountHeaderRight }} />
        <Stack.Screen name="security" options={{ title: 'Sign-in and security', ...detailScreenOptions }} />
      </Stack.Protected>
      <Stack.Protected guard={!!session && !hasAccess}>
        <Stack.Screen name="pending" options={{ title: 'Waiting for access', ...homeScreenOptions, headerRight: accountHeaderRight }} />
      </Stack.Protected>
      <Stack.Protected guard={role === 'owner'}>
        <Stack.Screen name="owner" options={{ title: 'Home', headerShown: false, ...homeScreenOptions }} />
      </Stack.Protected>
      <Stack.Protected guard={role === 'cleaner'}>
        <Stack.Screen name="cleaner" options={{ title: 'My jobs', ...homeScreenOptions, headerRight: accountHeaderRight }} />
      </Stack.Protected>
      <Stack.Protected guard={role === 'client'}>
        <Stack.Screen name="client" options={{ title: 'My cleanings', ...homeScreenOptions, headerRight: accountHeaderRight }} />
      </Stack.Protected>
      <Stack.Protected guard={hasAccess}>
        <Stack.Screen name="job/[id]" options={{ title: 'Job', ...detailScreenOptions }} />
      </Stack.Protected>
      <Stack.Protected guard={role === 'owner' || role === 'client'}>
        <Stack.Screen name="invoice/[id]" options={{ title: 'Invoice', ...detailScreenOptions }} />
        <Stack.Screen name="quote/[id]" options={{ title: 'Quote', ...detailScreenOptions }} />
      </Stack.Protected>
      <Stack.Protected guard={role === 'owner' || role === 'cleaner'}>
        <Stack.Screen name="pay/[id]" options={{ title: 'Pay statement', ...detailScreenOptions }} />
        <Stack.Screen name="visits/[id]" options={{ title: 'Previous visits', ...detailScreenOptions }} />
      </Stack.Protected>
    </Stack>
  );
}

function SetupNeeded() {
  useEffect(() => {
    SplashScreen.hideAsync();
  }, []);
  return (
    <View style={styles.setup}>
      <ThemedText type="subtitle">Connect Supabase</ThemedText>
      <ThemedText>
        Copy .env.example to .env, fill in EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_KEY, then restart
        the dev server.
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  setup: { flex: 1, justifyContent: 'center', padding: Spacing.four, gap: Spacing.three },
});
