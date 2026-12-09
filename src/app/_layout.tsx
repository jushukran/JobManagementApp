import { DarkTheme, DefaultTheme, Stack, ThemeProvider, type Theme } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { StyleSheet, useColorScheme, View } from 'react-native';

import { accountHeaderRight } from '@/components/account-button';
import { detailScreenOptions } from '@/components/header-home';
import { ThemedText } from '@/components/themed-text';
import { Colors, Spacing } from '@/constants/theme';
import { useStackOptions } from '@/hooks/use-stack-options';
import { AuthProvider, useAuth } from '@/lib/auth';
import { supabaseConfigured } from '@/lib/supabase';

SplashScreen.preventAutoHideAsync();

function navigationTheme(dark: boolean): Theme {
  const base = dark ? DarkTheme : DefaultTheme;
  const c = Colors[dark ? 'dark' : 'light'];
  return {
    ...base,
    colors: { ...base.colors, primary: c.tint, background: c.background, card: c.header, text: c.onHeader, border: c.border },
  };
}

export default function RootLayout() {
  const colorScheme = useColorScheme();
  return (
    <ThemeProvider value={navigationTheme(colorScheme === 'dark')}>
      {supabaseConfigured ? (
        <AuthProvider>
          <RootNavigator />
        </AuthProvider>
      ) : (
        <SetupNeeded />
      )}
    </ThemeProvider>
  );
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
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Protected guard={!session}>
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={!!session && !hasAccess}>
        <Stack.Screen name="pending" options={{ title: 'Waiting for access', headerRight: accountHeaderRight }} />
      </Stack.Protected>
      <Stack.Protected guard={role === 'owner'}>
        <Stack.Screen name="owner" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={role === 'cleaner'}>
        <Stack.Screen name="cleaner" options={{ title: 'My jobs', headerRight: accountHeaderRight }} />
      </Stack.Protected>
      <Stack.Protected guard={role === 'client'}>
        <Stack.Screen name="client" options={{ title: 'My cleanings', headerRight: accountHeaderRight }} />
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
