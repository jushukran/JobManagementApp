import type { IssueKind, PhotoRule, PropertyKind } from '@/lib/types';

export const KIND_OPTIONS = [
  { value: 'home', label: 'Home' },
  { value: 'commercial', label: 'Commercial' },
  { value: 'short_term', label: 'Airbnb / short-term' },
] as const satisfies readonly { value: PropertyKind; label: string }[];

export const KIND_LABEL: Record<PropertyKind, string> = {
  home: 'Home',
  commercial: 'Commercial',
  short_term: 'Airbnb / short-term rental',
};

export const PHOTO_OPTIONS = [
  { value: 'none', label: 'No photos' },
  { value: 'allowed', label: 'Photos allowed' },
  { value: 'required', label: 'Before & after required' },
] as const satisfies readonly { value: PhotoRule; label: string }[];

/** Homes are private; commercial sites like proof; short-term hosts need before/after for damage claims. */
export const DEFAULT_PHOTO_RULE: Record<PropertyKind, PhotoRule> = {
  home: 'none',
  commercial: 'allowed',
  short_term: 'required',
};

/** Yes / no / not known, for equipment the client may have on site. */
export type Tristate = 'yes' | 'no' | 'unknown';
export const TRISTATE_OPTIONS = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
  { value: 'unknown', label: 'Not sure' },
] as const satisfies readonly { value: Tristate; label: string }[];
export const toTristate = (b: boolean | null): Tristate => (b === null ? 'unknown' : b ? 'yes' : 'no');
export const fromTristate = (t: Tristate): boolean | null => (t === 'unknown' ? null : t === 'yes');

export const ISSUE_OPTIONS = [
  { value: 'no_access', label: "Can't get in" },
  { value: 'damage', label: 'Damage found' },
  { value: 'supplies', label: 'Supplies missing' },
  { value: 'safety', label: 'Safety concern' },
  { value: 'other', label: 'Something else' },
] as const satisfies readonly { value: IssueKind; label: string }[];

export const ISSUE_LABEL: Record<IssueKind, string> = Object.fromEntries(
  ISSUE_OPTIONS.map((o) => [o.value, o.label]),
) as Record<IssueKind, string>;
