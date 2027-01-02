import { isAuthApiError, isAuthRetryableFetchError } from '@supabase/supabase-js';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { Platform } from 'react-native';

import { supabase } from '@/lib/supabase';

/** The hosted web app. The phone apps send people here to choose a new password: the email may be opened anywhere. */
const WEB_APP_URL = 'https://jushukran.github.io/JobManagementApp';

/** Same minimum as creating an account. */
export const MIN_PASSWORD = 6;

/** Where the emailed link lands. It must be on Supabase's redirect list, or the link opens the Site URL instead. */
function resetPageUrl() {
  if (Platform.OS !== 'web') return `${WEB_APP_URL}/reset-password`;
  const base = (Constants.expoConfig?.experiments?.baseUrl as string | undefined) ?? '';
  return `${window.location.origin}${base}/reset-password`;
}

/**
 * Asks for the reset email. Returns an error message only for problems with the connection, the number of tries or the
 * way the address is written. Anything else is logged, and the caller shows its usual text.
 */
export async function requestPasswordReset(email: string): Promise<string | null> {
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: resetPageUrl() });
  if (!error) return null;
  console.error('[password-reset] request failed', error.status, error.code);
  if (isAuthRetryableFetchError(error) && !error.status) {
    return "Couldn't reach the server. Check your connection and try again.";
  }
  if (isAuthApiError(error)) {
    if (error.code === 'over_request_rate_limit') return 'Too many tries. Wait a few minutes, then try again.';
    if (error.code === 'validation_failed') return "That email address doesn't look right.";
  }
  return null;
}

export type ResetLink =
  | { kind: 'tokens'; accessToken: string; refreshToken: string }
  /** Supabase refused the link: expired, or used before. */
  | { kind: 'refused' }
  /** The page was opened or reloaded without a link. */
  | { kind: 'none' };

/** Supabase puts its answer behind the # of the page address, which browsers don't send to the web host. */
export function readResetLink(): ResetLink {
  if (Platform.OS !== 'web') return { kind: 'none' };
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const accessToken = hash.get('access_token');
  const refreshToken = hash.get('refresh_token');
  if (accessToken && refreshToken && hash.get('type') === 'recovery') return { kind: 'tokens', accessToken, refreshToken };
  return hash.has('error') || hash.has('error_code') ? { kind: 'refused' } : { kind: 'none' };
}

/** Takes the tokens out of the address bar and the browser history. The router keeps the # as a parameter. */
export function clearResetLink() {
  if (Platform.OS !== 'web' || !window.location.hash) return;
  router.setParams({ '#': undefined });
}
