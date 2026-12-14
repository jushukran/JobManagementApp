import { addDays, startOfToday } from '@/lib/format';
import { formatDistance } from '@/lib/location';
import type { PayPeriodKind, TimeEntry } from '@/lib/types';

/** Open entries older than this are flagged as a probable forgotten check-out; auto_close_stale_entries uses the same 12 h. */
const STALE_OPEN_HOURS = 12;

/** Human-readable reasons an entry needs the owner's eye. Empty = clean GPS-verified entry. */
export function entryFlags(
  e: Pick<
    TimeEntry,
    | 'check_in_at' | 'check_in_within' | 'check_in_distance_m' | 'check_in_lat' | 'check_in_note' | 'check_out_at'
    | 'check_out_within' | 'check_out_distance_m' | 'check_out_lat' | 'check_out_note' | 'edited_at'
    | 'auto_closed_at' | 'added_at'
  >,
  now = new Date(),
): string[] {
  const flags: string[] = [];
  // Owner-added time has no GPS on either side: one flag with the reason instead of two "without location".
  if (e.added_at) {
    flags.push(`Added by owner${e.check_in_note ? `: “${e.check_in_note}”` : ''}`);
    if (e.edited_at) flags.push('Times edited by owner');
    return flags;
  }
  // check-in and check-out are flagged by the same rules; keep the two calls identical.
  flags.push(...sideFlags('in', e.check_in_within, e.check_in_distance_m, e.check_in_lat, e.check_in_note));
  if (e.check_out_at && e.auto_closed_at) {
    // an owner correction made after the auto-close replaces the estimate
    if (!e.edited_at || new Date(e.edited_at) < new Date(e.auto_closed_at)) {
      flags.push('No check-out; closed automatically at the scheduled end (estimated time)');
    }
  } else if (e.check_out_at) {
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

/** Days between two local midnights, DST-safe. */
const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 86_400_000);

/** "YYYY-MM-DD" as local midnight. */
export function parseDateKey(key: string) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/**
 * The pay period containing `day`, `offset` periods away (-1 = the one before). Periods repeat every 7 or 14 days
 * from `anchor`, also backwards. `to` is the last day (inclusive), like pay statements.
 */
export function payPeriodRange(kind: PayPeriodKind, anchor: string, offset = 0, day = startOfToday()) {
  const len = kind === 'weekly' ? 7 : 14;
  const start = parseDateKey(anchor);
  const index = Math.floor(daysBetween(start, day) / len) + offset;
  const from = addDays(start, index * len);
  return { from, to: addDays(from, len - 1) };
}
