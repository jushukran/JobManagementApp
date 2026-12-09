/**
 * Colours follow the 5 Minutes Away Cleaning brand (5minutesawaycleaning.ca): navy, blue, cyan, yellow.
 * `primary` fills buttons (white text on it); `tint` is for accent text and icons on the page background,
 * so in dark mode it is lighter than `primary`. The `*Soft` colours are badge/notice backgrounds.
 */

import '@/global.css';

import { Platform } from 'react-native';

export const Brand = {
  name: '5 Minutes Away',
  tagline: 'Cleaning',
  navy: '#0F3664',
  deep: '#042144',
  blue: '#1D65B9',
  cyan: '#16BAE1',
  yellow: '#FFE823',
} as const;

export const Colors = {
  light: {
    text: '#18293F',
    textSecondary: '#5A6B7E',
    background: '#EEF3FA',
    surface: '#FFFFFF',
    raised: '#FFFFFF',
    backgroundElement: '#E4EBF5',
    backgroundSelected: '#D5E0F0',
    border: '#D7E0EC',
    primary: Brand.blue,
    onPrimary: '#FFFFFF',
    tint: Brand.blue,
    tintSoft: '#E1ECFA',
    onTint: '#FFFFFF',
    accent: Brand.yellow,
    onAccent: Brand.deep,
    header: Brand.navy,
    onHeader: '#FFFFFF',
    danger: '#C8302F',
    dangerSoft: '#FBE7E6',
    success: '#1E8A57',
    successSoft: '#DFF3E9',
    warning: '#A86200',
    warningSoft: '#FFF0D4',
    shadow: 'rgba(4, 33, 68, 0.08)',
  },
  dark: {
    text: '#EAF1FB',
    textSecondary: '#9DB0C7',
    background: '#061629',
    surface: '#0E2340',
    raised: '#2A4A73',
    backgroundElement: '#15304F',
    backgroundSelected: '#1C3B60',
    border: '#1F3B5E',
    primary: '#2A72C9',
    onPrimary: '#FFFFFF',
    tint: '#6CB4FF',
    tintSoft: '#13345A',
    onTint: '#FFFFFF',
    accent: Brand.yellow,
    onAccent: Brand.deep,
    header: '#0A1D36',
    onHeader: '#FFFFFF',
    danger: '#FF7A75',
    dangerSoft: '#3B1820',
    success: '#4ADB97',
    successSoft: '#0E3A2A',
    warning: '#FFB84D',
    warningSoft: '#3A2A0C',
    shadow: 'rgba(0, 0, 0, 0)',
  },
} as const;

export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

export const Fonts = Platform.select({
  ios: {
    /** iOS `UIFontDescriptorSystemDesignDefault` */
    sans: 'system-ui',
    /** iOS `UIFontDescriptorSystemDesignSerif` */
    serif: 'ui-serif',
    /** iOS `UIFontDescriptorSystemDesignRounded` */
    rounded: 'ui-rounded',
    /** iOS `UIFontDescriptorSystemDesignMonospaced` */
    mono: 'ui-monospace',
  },
  default: {
    sans: 'normal',
    serif: 'serif',
    rounded: 'normal',
    mono: 'monospace',
  },
  web: {
    sans: 'var(--font-display)',
    serif: 'var(--font-serif)',
    rounded: 'var(--font-rounded)',
    mono: 'var(--font-mono)',
  },
});

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const Radius = { sm: 10, md: 14, lg: 18, pill: 999 } as const;

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;
export const MaxContentWidth = 800;
