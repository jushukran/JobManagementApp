/**
 * Learn more about light and dark modes:
 * https://docs.expo.dev/guides/color-schemes/
 */

import { useMemo } from 'react';

import { useColorScheme } from '@/hooks/use-color-scheme';
import { useActiveOrg } from '@/lib/auth';
import { brandPalette } from '@/lib/brand';

/** The palette for the current scheme, with the active org's brand colours over the defaults. */
export function useTheme() {
  const scheme = useColorScheme();
  const org = useActiveOrg();
  return useMemo(() => brandPalette(scheme === 'dark', org), [scheme, org]);
}
