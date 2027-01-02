import 'react-native-url-polyfill/auto';

import { createClient } from '@supabase/supabase-js';
import { AppState, Platform } from 'react-native';

import { sessionStorage } from '@/lib/session-storage';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const key = process.env.EXPO_PUBLIC_SUPABASE_KEY;

export const supabaseConfigured = Boolean(url && key);

// Placeholders keep the module importable so the app can show a setup message instead of crashing.
export const supabase = createClient(url ?? 'http://localhost:54321', key ?? 'missing-key', {
  auth: {
    storage: sessionStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});

/**
 * A separate client for a password-reset link. Its session lives in memory only and never becomes the app's session, so
 * a link can't sign anyone in (or skip their two-step code): it can only be used to set the password.
 */
export const recoveryClient = createClient(url ?? 'http://localhost:54321', key ?? 'missing-key', {
  auth: { storageKey: 'password-reset', persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

// Token refresh only runs while the app is foregrounded on native; web manages its own timers.
if (Platform.OS !== 'web') {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') supabase.auth.startAutoRefresh();
    else supabase.auth.stopAutoRefresh();
  });
}
