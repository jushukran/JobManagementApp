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
  hourly_rate: number | null;
  created_at: string;
};

export type Client = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  notes: string | null;
  profile_id: string | null;
  created_at: string;
};

export type Property = {
  id: string;
  client_id: string;
  label: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
  geofence_m: number;
  access_notes: string | null;
  created_at: string;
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
  checklist_template_id: string | null;
  default_cleaner_id: string | null;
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
  | { ok: true; entry_id: string; distance_m: number | null; within: boolean | null; completed?: boolean }
  | { ok: false; reason: 'outside_geofence'; distance_m: number; geofence_m: number }
  | { ok: false; reason: 'checked_in_elsewhere'; job_id: string }
  | { ok: false; reason: 'already_checked_in' | 'not_checked_in' | 'no_location' | 'job_closed' };

/** Job row with the joins the list and detail screens select. */
export type JobWithPlace = Job & {
  property: (Pick<Property, 'id' | 'label' | 'address' | 'access_notes'> & {
    client: Pick<Client, 'id' | 'name' | 'phone'> | null;
  }) | null;
};
