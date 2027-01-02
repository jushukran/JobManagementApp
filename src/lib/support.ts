import * as Clipboard from 'expo-clipboard';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

/**
 * The only place that holds the support contact. Leave a value null until it is real: the Help page then says
 * the contact isn't set up instead of showing an address nobody reads.
 */
export const SUPPORT: { email: string | null; replyTime: string | null } = {
  /** The mailbox customers write to. */
  email: null,
  /** Completes "We aim to answer …", e.g. 'within 1 working day, Monday to Friday'. */
  replyTime: null,
};

function platformLabel() {
  if (Platform.OS === 'web') return 'Web';
  const name = Platform.OS === 'ios' ? 'iOS' : 'Android';
  return `${name} ${Platform.Version}`;
}

/** What "Copy details for support" copies. Only these three: no names, emails, figures, tokens or logs. */
export function supportDetails(orgId: string | null) {
  return [
    { label: 'App version', value: Constants.expoConfig?.version ?? 'unknown' },
    { label: 'Platform', value: platformLabel() },
    { label: 'Business ID', value: orgId ?? 'none' },
  ];
}

/** Throws when the copy was refused. On web, expo-clipboard's fallback reports success even then, so it isn't used there. */
export async function copyText(text: string) {
  if (Platform.OS === 'web') await navigator.clipboard.writeText(text);
  else await Clipboard.setStringAsync(text);
}
