import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { StyleSheet, useColorScheme, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { AuthProvider, useAuth } from '@/lib/auth';
import { supabaseConfigured } from '@/lib/supabase';

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const colorScheme = useColorScheme();
  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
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

  useEffect(() => {
    if (!loading) SplashScreen.hideAsync();
  }, [loading]);

  if (loading) return null;

  const role = session ? profile?.role : undefined;
  const hasAccess = role === 'owner' || role === 'cleaner' || role === 'client';

  return (
    <Stack>
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Protected guard={!session}>
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={!!session && !hasAccess}>
        <Stack.Screen name="pending" options={{ title: 'Waiting for access' }} />
      </Stack.Protected>
      <Stack.Protected guard={role === 'owner'}>
        <Stack.Screen name="owner" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={role === 'cleaner'}>
        <Stack.Screen name="cleaner" options={{ title: 'My jobs' }} />
      </Stack.Protected>
      <Stack.Protected guard={role === 'client'}>
        <Stack.Screen name="client" options={{ title: 'My cleanings' }} />
      </Stack.Protected>
      <Stack.Protected guard={hasAccess}>
        <Stack.Screen name="job/[id]" options={{ title: 'Job' }} />
      </Stack.Protected>
      <Stack.Protected guard={role === 'owner' || role === 'client'}>
        <Stack.Screen name="invoice/[id]" options={{ title: 'Invoice' }} />
        <Stack.Screen name="quote/[id]" options={{ title: 'Quote' }} />
      </Stack.Protected>
      <Stack.Protected guard={role === 'owner' || role === 'cleaner'}>
        <Stack.Screen name="pay/[id]" options={{ title: 'Pay statement' }} />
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
