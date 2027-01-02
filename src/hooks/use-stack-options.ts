import type { ComponentProps } from 'react';
import type { Stack } from 'expo-router';

import { useTheme } from '@/hooks/use-theme';

type StackOptions = NonNullable<ComponentProps<typeof Stack>['screenOptions']>;

/** Branded header (navy bar, white title) shared by every stack. */
export function useStackOptions(): StackOptions {
  const theme = useTheme();
  return {
    headerStyle: { backgroundColor: theme.header },
    headerTintColor: theme.onHeader,
    headerTitleStyle: { fontWeight: '700' },
    headerShadowVisible: false,
    // iOS: the button says "Back", and holding it lists the pages by their titles. A headerBackTitle would replace those.
    headerBackButtonDisplayMode: 'generic',
    contentStyle: { backgroundColor: theme.background },
  };
}
