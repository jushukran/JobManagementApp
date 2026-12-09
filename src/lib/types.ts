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

/** Job row with the joins the list and detail screens select. */
export type JobWithPlace = Job & {
  property: (Pick<Property, 'id' | 'label' | 'address' | 'access_notes'> & {
    client: Pick<Client, 'id' | 'name' | 'phone'> | null;
  }) | null;
};
