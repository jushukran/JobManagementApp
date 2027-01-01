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
    // Without it, iOS shows the previous screen's title, or its route name when it has none.
    headerBackTitle: 'Back',
    contentStyle: { backgroundColor: theme.background },
  };
}
