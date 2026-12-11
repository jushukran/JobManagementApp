import { Colors } from '@/constants/theme';
import type { Organization } from '@/lib/types';

export type Palette = { -readonly [K in keyof typeof Colors.light]: string };
type BrandFields = Pick<Organization, 'brand_primary' | 'brand_accent' | 'brand_header'>;

const HEX = /^#[0-9a-f]{6}$/i;
const DARK_TEXT = '#042144';
const LIGHT_TEXT = '#FFFFFF';

function luminance(hex: string) {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** White or dark navy text, whichever reads better on `hex`. */
export function readableOn(hex: string) {
  return contrast(hex, LIGHT_TEXT) >= contrast(hex, DARK_TEXT) ? LIGHT_TEXT : DARK_TEXT;
}

export function isHexColor(value: string | null | undefined): value is string {
  return !!value && HEX.test(value);
}

/**
 * The default palette with an org's colours laid over it. Text colours on brand fills are picked for contrast;
 * a brand colour becomes the light-mode text tint only if it stays readable on the page background.
 */
export function brandPalette(dark: boolean, org: BrandFields | null): Palette {
  const palette: Palette = { ...Colors[dark ? 'dark' : 'light'] };
  if (!org) return palette;
  if (isHexColor(org.brand_primary)) {
    palette.primary = org.brand_primary;
    palette.onPrimary = readableOn(org.brand_primary);
    if (!dark && contrast(org.brand_primary, palette.background) >= 3) {
      palette.tint = org.brand_primary;
      palette.onTint = readableOn(org.brand_primary);
    }
  }
  if (isHexColor(org.brand_accent)) {
    palette.accent = org.brand_accent;
    palette.onAccent = readableOn(org.brand_accent);
  }
  if (!dark && isHexColor(org.brand_header)) {
    palette.header = org.brand_header;
    palette.onHeader = readableOn(org.brand_header);
  }
  return palette;
}
