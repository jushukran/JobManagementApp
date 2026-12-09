import type { Tone } from '@/components/ui';
import type { InvoiceStatus, PaymentMethod, QuoteStatus } from '@/lib/types';

export const INVOICE_STATUS: Record<InvoiceStatus, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  sent: { label: 'Awaiting payment', tone: 'info' },
  paid: { label: 'Paid', tone: 'success' },
  void: { label: 'Void', tone: 'danger' },
};

export const QUOTE_STATUS: Record<QuoteStatus, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  sent: { label: 'Awaiting answer', tone: 'info' },
  accepted: { label: 'Accepted', tone: 'success' },
  declined: { label: 'Declined', tone: 'danger' },
};

export const METHOD_LABEL: Record<PaymentMethod, string> = {
  stripe: 'Card (Stripe)',
  etransfer: 'Interac e-Transfer',
  cash: 'Cash',
  cheque: 'Cheque',
  other: 'Other',
};

/** Methods the owner can record by hand (Stripe is recorded by the webhook). */
export const MANUAL_METHODS = (['etransfer', 'cash', 'cheque', 'other'] as const).map((value) => ({
  value,
  label: METHOD_LABEL[value],
}));

const dateFmt = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** Postgres `date` ("2026-12-08") → "Dec 8, 2026" without shifting a day across time zones. */
export const formatDate = (d: string | null | undefined) => (d ? dateFmt.format(new Date(`${d}T00:00:00Z`)) : '—');

/** True for a sent invoice whose due date has passed (Toronto calendar date vs device date is close enough here). */
export function isOverdue(status: InvoiceStatus, dueDate: string | null) {
  if (status !== 'sent' || !dueDate) return false;
  const today = new Date();
  const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  return dueDate < key;
}
