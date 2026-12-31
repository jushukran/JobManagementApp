// Mirrors supabase/migrations — update both together.

export type UserRole = 'owner' | 'cleaner' | 'client' | 'pending';
export type JobStatus = 'scheduled' | 'in_progress' | 'completed' | 'cancelled';
export type RecurrenceFreq = 'weekly' | 'biweekly' | 'monthly';

export type Profile = {
  id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
  role: UserRole;
  hourly_rate_cents: number | null;
  created_at: string;
  /** Set when a cleaner with work records deleted their account: login gone, records kept. */
  deactivated_at: string | null;
  /** Owner-set; assigning to a property with dogs/cats warns when false. */
  ok_with_dogs: boolean;
  ok_with_cats: boolean;
  /** The org the user acts in (current_org()); role, rate and deactivated_at mirror that membership. */
  active_org_id: string;
};

export type Organization = {
  id: string;
  /** Booking link: /b/<slug>. */
  slug: string;
  /** Follows business_settings.business_name (trigger). */
  name: string;
  timezone: string;
  /** #RRGGBB or null for the default palette. */
  brand_primary: string | null;
  brand_accent: string | null;
  brand_header: string | null;
  /** Object name in the public org-assets bucket: `<org_id>/…`. */
  logo_path: string | null;
  created_by: string | null;
  /** Connected Stripe account (Connect, Standard). Written only by the Edge Functions. */
  stripe_account_id: string | null;
  stripe_charges_enabled: boolean;
  created_at: string;
};

/** org_public(slug): what a booking page may show about an org. */
export type OrgPublic = Pick<
  Organization,
  'id' | 'slug' | 'name' | 'brand_primary' | 'brand_accent' | 'brand_header' | 'logo_path'
>;

/** Source of truth for a user's role in one org. Tenant rows also carry org_id (not mirrored here). */
export type OrgMember = {
  org_id: string;
  user_id: string;
  role: UserRole;
  hourly_rate_cents: number | null;
  deactivated_at: string | null;
  created_at: string;
};

/** One per org (org_subscriptions); written only by the billing function and the Stripe webhook. */
export type OrgSubscription = {
  org_id: string;
  status: 'comped' | 'trialing' | 'active' | 'past_due' | 'canceled' | 'incomplete' | 'incomplete_expired' | 'unpaid' | 'paused';
  trial_ends_at: string | null;
  current_period_end: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  updated_at: string;
};

/** Open invite as the owner sees it (org_invites). Accepted rows stay as a record. */
export type OrgInvite = {
  id: string;
  email: string;
  role: 'cleaner' | 'client';
  client_id: string | null;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
};

/** An invite for the signed-in user's email (my_invites()). */
export type MyInvite = { id: string; org_id: string; org_name: string; role: 'cleaner' | 'client'; expires_at: string };

export type Client = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  notes: string | null;
  profile_id: string | null;
  /** Client agreed to let assigned cleaners see and call their phone number. */
  share_phone: boolean;
  created_at: string;
};

export type PropertyKind = 'home' | 'commercial' | 'short_term';
export type PetPresence = 'contained' | 'loose' | 'outside' | 'away';
export type ChildrenPresence = 'no' | 'sometimes' | 'yes';
/** Pets and children at a property (or answered on a booking request). null = not asked yet. */
export type Household = {
  dogs: number | null;
  cats: number | null;
  other_pets: string | null;
  pets_during: PetPresence | null;
  pets_notes: string | null;
  children_home: ChildrenPresence | null;
  children_notes: string | null;
};
export type PhotoRule = 'none' | 'allowed' | 'required';
export type IssueKind = 'no_access' | 'damage' | 'supplies' | 'safety' | 'other';

export type Property = {
  id: string;
  client_id: string;
  label: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
  geofence_m: number;
  access_notes: string | null;
  kind: PropertyKind;
  photo_rule: PhotoRule;
  /** Owner-written directions for getting in. */
  arrival_guide: string | null;
  /** Written by the client through set_property_instructions. */
  client_instructions: string | null;
  /** null = not known yet. */
  client_vacuum: boolean | null;
  client_mop: boolean | null;
  key_required: boolean;
  /** What is already at the property; written through set_property_supplies (owner or an assigned cleaner). */
  onsite_supplies: string | null;
  onsite_supplies_updated_at: string | null;
  created_at: string;
} & Household;

/** property_history(p_property_id, p_limit): last completed visits, newest first. */
export type PropertyHistory = {
  property: Pick<Property, 'id' | 'label' | 'address' | 'onsite_supplies' | 'onsite_supplies_updated_at' | 'client_vacuum' | 'client_mop'>;
  /** Labour minutes per visit, over visits with closed time and no auto-closed (estimated) entry. */
  avg_minutes: number | null;
  timed_visits: number;
  estimated_visits: number;
  visits: {
    job_id: string;
    title: string;
    scheduled_start: string;
    completed_at: string | null;
    minutes: number | null;
    estimated: boolean;
    job_notes: string | null;
    client_note: string | null;
    cleaners: string[];
    notes: { at: string; kind: 'check_in' | 'check_out'; text: string; by: string }[];
    issues: { kind: IssueKind; note: string | null; resolved: boolean }[];
    checklist_total: number;
    checklist_skipped: string[];
    photo_count: number;
  }[];
};

export type JobIssue = {
  id: string;
  job_id: string;
  reported_by: string | null;
  kind: IssueKind;
  note: string | null;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
};

export type ChecklistTemplate = { id: string; name: string; created_at: string };
export type ChecklistTemplateItem = { id: string; template_id: string; position: number; label: string };

export type Recurrence = {
  id: string;
  property_id: string;
  title: string;
  freq: RecurrenceFreq;
  weekday: number | null;
  day_of_month: number | null;
  start_date: string;
  end_date: string | null;
  start_time: string;
  duration_min: number;
  price_cents: number | null;
  checklist_template_id: string | null;
  default_cleaner_id: string | null;
  /** Second default cleaner for buddy shifts; generate_recurring_jobs assigns both. */
  buddy_cleaner_id: string | null;
  cleaners_needed: number;
  active: boolean;
  created_at: string;
};

export type Job = {
  id: string;
  property_id: string;
  title: string;
  scheduled_start: string;
  scheduled_end: string;
  status: JobStatus;
  notes: string | null;
  recurrence_id: string | null;
  occurrence_date: string | null;
  started_at: string | null;
  completed_at: string | null;
  price_cents: number | null;
  /** Written by the client through set_job_client_note until the visit starts. */
  client_note: string | null;
  /** Buddy shifts: how many cleaners this visit needs (default 1). */
  cleaners_needed: number;
  /** Set by set_job_times; a moved visit survives edits to its schedule. */
  rescheduled_at: string | null;
  created_at: string;
};

export type JobAssignment = { job_id: string; cleaner_id: string };

export type JobChecklistItem = {
  id: string;
  job_id: string;
  position: number;
  label: string;
  done: boolean;
  done_by: string | null;
  done_at: string | null;
};

export type TimeEntry = {
  id: string;
  job_id: string;
  cleaner_id: string;
  check_in_at: string;
  check_in_lat: number | null;
  check_in_lng: number | null;
  check_in_accuracy_m: number | null;
  check_in_distance_m: number | null;
  /** null when the property or the device had no location */
  check_in_within: boolean | null;
  check_in_note: string | null;
  check_out_at: string | null;
  check_out_lat: number | null;
  check_out_lng: number | null;
  check_out_accuracy_m: number | null;
  check_out_distance_m: number | null;
  check_out_within: boolean | null;
  check_out_note: string | null;
  edited_by: string | null;
  edited_at: string | null;
  /** set when pg_cron closed a forgotten check-out; check_out_at is then an estimate */
  auto_closed_at: string | null;
  /** set when the owner added the entry (add_time_entry); the reason is in check_in_note, no GPS */
  added_at: string | null;
  pay_statement_id: string | null;
  created_at: string;
};

export type PhotoKind = 'before' | 'after' | 'issue';

export type JobPhoto = {
  id: string;
  job_id: string;
  kind: PhotoKind;
  storage_path: string;
  taken_by: string | null;
  created_at: string;
};

/** What check_in / check_out return. Refusals are values, not errors. */
export type ClockResult =
  | {
      ok: true;
      entry_id: string;
      distance_m: number | null;
      within: boolean | null;
      completed?: boolean;
      /** Buddy shifts: teammates still checked in, when completion had to wait for them. */
      waiting_for?: string | null;
    }
  | { ok: false; reason: 'outside_geofence'; distance_m: number; geofence_m: number }
  | { ok: false; reason: 'checked_in_elsewhere'; job_id: string }
  | {
      ok: false;
      reason: 'already_checked_in' | 'not_checked_in' | 'no_location' | 'job_closed' | 'agreement_required' | 'after_photo_required';
    };

export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'declined';
export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'void';
export type PaymentMethod = 'stripe' | 'etransfer' | 'cash' | 'cheque' | 'other';

export type BusinessSettings = {
  id: true;
  business_name: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  hst_number: string | null;
  tax_rate_bp: number;
  payment_terms_days: number;
  online_payments_enabled: boolean;
  next_invoice_no: number;
  next_quote_no: number;
  next_pay_no: number;
  pay_period: PayPeriodKind;
  /** First day of any one pay period (YYYY-MM-DD); periods repeat every 7 or 14 days from it. */
  pay_period_anchor: string;
};

export type PayPeriodKind = 'weekly' | 'biweekly';

/** One entry of `my_hours()`: the cleaner's own time, with the statement it was paid on, if any. */
export type MyHoursEntry = Pick<
  TimeEntry,
  | 'id' | 'job_id' | 'check_in_at' | 'check_out_at' | 'check_in_within' | 'check_in_distance_m' | 'check_in_lat'
  | 'check_in_note' | 'check_out_within' | 'check_out_distance_m' | 'check_out_lat' | 'check_out_note' | 'edited_at'
  | 'auto_closed_at' | 'added_at' | 'pay_statement_id'
> & {
  job_title: string;
  address: string | null;
  /** null while still on the clock */
  minutes: number | null;
  statement_number: string | null;
  statement_status: PayStatement['status'] | null;
};

/** `my_hours(p_from, p_to)`: pay is pay_for(minutes, rate), rounded once per period. */
export type MyHours = {
  from: string;
  to: string;
  hourly_rate_cents: number | null;
  minutes: number;
  jobs: number;
  open_entries: number;
  estimate_cents: number | null;
  unpaid_minutes: number;
  unpaid_estimate_cents: number | null;
  entries: MyHoursEntry[];
  statements: Pick<PayStatement, 'id' | 'number' | 'status' | 'period_start' | 'period_end' | 'total_minutes' | 'total_cents'>[];
};

/** Fields shared by quotes and invoices (same totals rule in the database). */
type DocumentBase = {
  id: string;
  number: string | null;
  client_id: string;
  issue_date: string | null;
  notes: string | null;
  tax_rate_bp: number;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  sent_at: string | null;
  created_at: string;
};

export type Quote = DocumentBase & {
  property_id: string | null;
  status: QuoteStatus;
  valid_until: string | null;
  responded_at: string | null;
  responded_by: string | null;
  invoice_id: string | null;
};

export type Invoice = DocumentBase & {
  quote_id: string | null;
  status: InvoiceStatus;
  due_date: string | null;
  paid_cents: number;
  paid_at: string | null;
  voided_at: string | null;
};

export type LineItem = {
  id: string;
  quote_id: string | null;
  invoice_id: string | null;
  position: number;
  description: string;
  /** numeric(10,2) comes back from PostgREST as a number */
  quantity: number;
  unit_price_cents: number;
  amount_cents: number;
  taxable: boolean;
  job_id: string | null;
};

export type Payment = {
  id: string;
  invoice_id: string;
  amount_cents: number;
  method: PaymentMethod;
  paid_on: string;
  reference: string | null;
  stripe_session_id: string | null;
  created_at: string;
};

export type ContractorAgreement = {
  id: string;
  version: number;
  title: string;
  body: string;
  published_at: string;
};

export type AgreementAcceptance = {
  agreement_id: string;
  cleaner_id: string;
  signed_name: string;
  accepted_at: string;
};

export type PayStatement = {
  id: string;
  number: string;
  cleaner_id: string;
  period_start: string;
  period_end: string;
  hourly_rate_cents: number;
  total_minutes: number;
  total_cents: number;
  status: 'issued' | 'paid';
  notes: string | null;
  issued_at: string;
  paid_at: string | null;
  paid_method: PaymentMethod | null;
  paid_reference: string | null;
};

export type PayPreview = {
  entries: number;
  minutes: number;
  hourly_rate_cents: number | null;
  total_cents: number | null;
  open_entries: number;
};

/** Job row with the joins the list and detail screens select. */
export type JobWithPlace = Job & {
  property: (Pick<
    Property,
    | 'id'
    | 'client_id'
    | 'label'
    | 'address'
    | 'access_notes'
    | 'kind'
    | 'photo_rule'
    | 'arrival_guide'
    | 'client_instructions'
    | 'client_vacuum'
    | 'client_mop'
    | 'key_required'
    | 'onsite_supplies'
    | keyof Household
  > & {
    client: Pick<Client, 'id' | 'name' | 'phone'> | null;
  }) | null;
};

export type RequestKind = 'booking' | 'change';
export type RequestStatus = 'new' | 'quoted' | 'scheduled' | 'declined' | 'withdrawn';
export type ServiceType = 'standard' | 'deep' | 'move' | 'other';
export type TimeWindow = 'morning' | 'afternoon' | 'evening' | 'any';

export type BookingRequest = {
  id: string;
  requester_id: string;
  /** null while the requester is a prospect without a client record */
  client_id: string | null;
  kind: RequestKind;
  property_id: string | null;
  job_id: string | null;
  address: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  service: ServiceType;
  /** null = one-time */
  frequency: RecurrenceFreq | null;
  preferred_date: string | null;
  time_window: TimeWindow;
  alternate_date: string | null;
  message: string | null;
  status: RequestStatus;
  owner_response: string | null;
  quote_id: string | null;
  scheduled_job_id: string | null;
  recurrence_id: string | null;
  created_at: string;
  responded_at: string | null;
} & Household;

/** One row of job_chat(): display names only, never contact details. */
export type JobChatMessage = {
  id: string;
  mine: boolean;
  from: 'owner' | 'cleaner' | 'client' | null;
  name: string;
  body: string;
  created_at: string;
};
export type JobChat = { open: boolean; messages: JobChatMessage[] };

/** access_log: ids and roles only; names are looked up while the person is still in the business. */
export type AccessLogEntry = {
  id: string;
  at: string;
  actor_id: string | null;
  action:
    | 'two_step_on'
    | 'two_step_off'
    | 'password_changed'
    | 'email_changed'
    | 'invite_sent'
    | 'member_joined'
    | 'role_changed'
    | 'member_removed'
    | 'account_deleted';
  subject_id: string | null;
  subject_role: UserRole | null;
};
