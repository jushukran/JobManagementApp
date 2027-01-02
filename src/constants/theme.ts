/**
 * JobOps default palette: teal-ink header, teal actions, amber accent. A business's own colours are laid over it
 * after sign-in (src/lib/brand.ts; org #1 carries the 5 Minutes Away navy/blue/yellow as data).
 * `primary` fills buttons (white text on it); `tint` is for accent text and icons on the page background,
 * so in dark mode it is lighter than `primary`. The `*Soft` colours are badge/notice backgrounds.
 * `shade` dims the page behind a menu or sheet: red, green and blue only, for `rgba(${theme.shade}, 0.35)`.
 */

import '@/global.css';

import { Platform } from 'react-native';

export const Brand = {
  name: 'JobOps',
  tagline: 'For cleaning businesses',
  ink: '#16343A',
  deep: '#0E2226',
  teal: '#0F7B6C',
  mint: '#3CC9A8',
  amber: '#F5B83D',
} as const;

export const Colors = {
  light: {
    text: '#15262A',
    textSecondary: '#566A6D',
    background: '#F1F5F4',
    surface: '#FFFFFF',
    raised: '#FFFFFF',
    backgroundElement: '#E5ECEA',
    backgroundSelected: '#D6E2DF',
    border: '#D8E2DF',
    primary: Brand.teal,
    onPrimary: '#FFFFFF',
    tint: Brand.teal,
    tintSoft: '#DDF1EC',
    onTint: '#FFFFFF',
    accent: Brand.amber,
    onAccent: Brand.deep,
    header: Brand.ink,
    onHeader: '#FFFFFF',
    danger: '#C8302F',
    dangerSoft: '#FBE7E6',
    success: '#1E8A57',
    successSoft: '#DFF3E9',
    warning: '#A86200',
    warningSoft: '#FFF0D4',
    shadow: 'rgba(14, 34, 38, 0.08)',
    shade: '4, 33, 68',
  },
  dark: {
    text: '#E8F2F0',
    textSecondary: '#9BB3AF',
    background: '#0B1A1D',
    surface: '#122629',
    raised: '#264247',
    backgroundElement: '#18322F',
    backgroundSelected: '#1E3E3A',
    border: '#21403C',
    primary: '#0F8572',
    onPrimary: '#FFFFFF',
    tint: '#5FD6BC',
    tintSoft: '#123A34',
    onTint: '#04201B',
    accent: Brand.amber,
    onAccent: Brand.deep,
    header: '#0E2124',
    onHeader: '#FFFFFF',
    danger: '#FF7A75',
    dangerSoft: '#3B1820',
    success: '#4ADB97',
    successSoft: '#0E3A2A',
    warning: '#FFB84D',
    warningSoft: '#3A2A0C',
    shadow: 'rgba(0, 0, 0, 0)',
    shade: '2, 12, 13',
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
