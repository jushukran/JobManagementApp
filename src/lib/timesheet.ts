import { addDays, startOfToday } from '@/lib/format';
import { formatDistance } from '@/lib/location';
import type { TimeEntry } from '@/lib/types';

/** Open entries older than this are flagged as a probable forgotten check-out. */
const STALE_OPEN_HOURS = 12;

/** Human-readable reasons an entry needs the owner's eye. Empty = clean GPS-verified entry. */
export function entryFlags(e: TimeEntry, now = new Date()): string[] {
  const flags: string[] = [];
  // check-in and check-out are flagged by the same rules; keep the two calls identical.
  flags.push(...sideFlags('in', e.check_in_within, e.check_in_distance_m, e.check_in_lat, e.check_in_note));
  if (e.check_out_at) {
    flags.push(...sideFlags('out', e.check_out_within, e.check_out_distance_m, e.check_out_lat, e.check_out_note));
  } else if (now.getTime() - new Date(e.check_in_at).getTime() > STALE_OPEN_HOURS * 3600_000) {
    flags.push(`Still on the clock after ${STALE_OPEN_HOURS} h; probably forgot to check out`);
  }
  if (e.edited_at) flags.push('Times edited by owner');
  return flags;
}

function sideFlags(
  side: 'in' | 'out',
  within: boolean | null,
  distance: number | null,
  lat: number | null,
  note: string | null,
): string[] {
  const label = side === 'in' ? 'Checked in' : 'Checked out';
  const why = note ? `: “${note}”` : '';
  if (within === false) return [`${label} ${formatDistance(distance)} away${why}`];
  if (within === null && lat === null) return [`${label} without location${why}`];
  if (within === null) return [`${label} location not verified (property has no location set)`];
  return [];
}

/** Minutes worked; open entries count up to `now`. */
export function entryMinutes(e: TimeEntry, now = new Date()) {
  const end = e.check_out_at ? new Date(e.check_out_at) : now;
  return Math.max(0, Math.round((end.getTime() - new Date(e.check_in_at).getTime()) / 60_000));
}

export const formatHours = (minutes: number) => `${(minutes / 60).toFixed(2)} h`;

/** Monday 00:00 local of the week containing `d`. */
export function startOfWeek(d: Date) {
  const s = new Date(d);
  s.setHours(0, 0, 0, 0);
  const offset = (s.getDay() + 6) % 7; // Sunday → 6, Monday → 0
  return addDays(s, -offset);
}

export type Period = 'this-week' | 'last-week' | 'last-30';

export function periodRange(p: Period): { from: Date; to: Date } {
  const thisWeek = startOfWeek(new Date());
  if (p === 'this-week') return { from: thisWeek, to: addDays(thisWeek, 7) };
  if (p === 'last-week') return { from: addDays(thisWeek, -7), to: thisWeek };
  return { from: addDays(startOfToday(), -29), to: addDays(startOfToday(), 1) };
}

export const PERIODS = [
  { value: 'this-week', label: 'This week' },
  { value: 'last-week', label: 'Last week' },
  { value: 'last-30', label: 'Last 30 days' },
] as const;
