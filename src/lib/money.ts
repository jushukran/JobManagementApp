// All amounts are integer cents; the database does every total and tax calculation.

const cad = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' });

export const formatMoney = (cents: number | null | undefined) => (cents == null ? '—' : cad.format(cents / 100));

/**
 * "$1,234.5" → 123450. Accepts an optional leading minus (discount lines) when `allowNegative`.
 * Returns null for anything that isn't a plain amount with at most 2 decimals.
 */
export function parseMoney(input: string, allowNegative = false): number | null {
  const s = input.trim().replace(/[$,\s]/g, '');
  const m = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  if (m[1] && !allowNegative) return null;
  const cents = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
  return m[1] ? -cents : cents;
}

/** Cents → "140.00" for an editable field. */
export const centsToInput = (cents: number | null | undefined) => (cents == null ? '' : (cents / 100).toFixed(2));

/** Basis points → "13%" / "9.98%". */
export const formatRate = (bp: number) => `${Number((bp / 100).toFixed(2))}%`;

/** "13" or "9.98" (percent, at most 2 decimals so nothing is silently rounded) → basis points; null if invalid. */
export function parseRate(input: string): number | null {
  const s = input.trim().replace('%', '');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const bp = Math.round(Number(s) * 100);
  return bp <= 10000 ? bp : null;
}

/** "1.5" → 1.5 with at most 2 decimals and > 0, else null. */
export function parseQuantity(input: string): number | null {
  const s = input.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const q = Number(s);
  return q > 0 ? q : null;
}
