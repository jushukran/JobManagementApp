import { must } from '@/lib/use-load';
import { supabase } from '@/lib/supabase';
import type { JobWithPlace, Profile } from '@/lib/types';

export type JobListRow = JobWithPlace & {
  job_assignments: { cleaner: Pick<Profile, 'id' | 'full_name' | 'email'> | null }[];
};

// Embedded rows are filtered by each table's RLS too: cleaners only see their own assignment,
// clients see none, so callers must not treat an empty job_assignments as "unassigned" for them.
export const JOB_LIST_SELECT =
  '*, property:properties(id, label, address, access_notes, client:clients(id, name, phone)), ' +
  'job_assignments(cleaner:profiles(id, full_name, email))';

export async function fetchJobsBetween(from: Date, to: Date): Promise<JobListRow[]> {
  return must(
    await supabase
      .from('jobs')
      .select(JOB_LIST_SELECT)
      .gte('scheduled_start', from.toISOString())
      .lt('scheduled_start', to.toISOString())
      .order('scheduled_start'),
  ) as unknown as JobListRow[];
}

export const displayName = (p: Pick<Profile, 'full_name' | 'email'> | null | undefined) =>
  p?.full_name?.trim() || p?.email || 'Unknown';
