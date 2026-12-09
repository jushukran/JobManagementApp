import type { Tone } from '@/components/ui';
import type { RecurrenceFreq, RequestStatus, ServiceType, TimeWindow } from '@/lib/types';

export const SERVICE_OPTIONS = [
  { value: 'standard', label: 'Standard clean' },
  { value: 'deep', label: 'Deep clean' },
  { value: 'move', label: 'Move-in/out' },
  { value: 'other', label: 'Something else' },
] as const satisfies readonly { value: ServiceType; label: string }[];

export const SERVICE_LABEL = Object.fromEntries(SERVICE_OPTIONS.map((o) => [o.value, o.label])) as Record<ServiceType, string>;

export const WINDOW_OPTIONS = [
  { value: 'morning', label: 'Morning' },
  { value: 'afternoon', label: 'Afternoon' },
  { value: 'evening', label: 'Evening' },
  { value: 'any', label: 'Any time' },
] as const satisfies readonly { value: TimeWindow; label: string }[];

export const WINDOW_LABEL = Object.fromEntries(WINDOW_OPTIONS.map((o) => [o.value, o.label])) as Record<TimeWindow, string>;

/** Start time used to prefill the owner's job form from a requested window. */
export const WINDOW_START: Record<TimeWindow, string> = {
  morning: '09:00',
  afternoon: '13:00',
  evening: '17:00',
  any: '09:00',
};

/** '' stands for one-time in the chips; the database stores null. */
export const FREQUENCY_OPTIONS = [
  { value: '', label: 'One time' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'biweekly', label: 'Every 2 weeks' },
  { value: 'monthly', label: 'Monthly' },
] as const satisfies readonly { value: RecurrenceFreq | ''; label: string }[];

export const frequencyLabel = (f: RecurrenceFreq | null) =>
  FREQUENCY_OPTIONS.find((o) => o.value === (f ?? ''))?.label ?? 'One time';

export const REQUEST_STATUS: Record<RequestStatus, { label: string; tone: Tone }> = {
  new: { label: 'Waiting for reply', tone: 'info' },
  quoted: { label: 'Quote on the way', tone: 'info' },
  scheduled: { label: 'Booked', tone: 'success' },
  declined: { label: 'Declined', tone: 'danger' },
  withdrawn: { label: 'Withdrawn', tone: 'neutral' },
};
