import { must } from '@/lib/use-load';
import { supabase } from '@/lib/supabase';
import type { JobWithPlace, Profile } from '@/lib/types';

export type JobListRow = JobWithPlace & {
  job_assignments: { cleaner: Pick<Profile, 'id' | 'full_name' | 'email'> | null }[];
};

// Embedded rows are filtered by each table's RLS too: cleaners only see their own assignment,
// clients see none, so callers must not treat an empty job_assignments as "unassigned" for them.
// Cleaners can't read clients at all; withCleanerClients fills the client in from cleaner_clients().
export const JOB_LIST_SELECT =
  '*, property:properties(id, client_id, label, address, access_notes, kind, photo_rule, arrival_guide, ' +
  'client_instructions, client_vacuum, client_mop, key_required, onsite_supplies, dogs, cats, other_pets, pets_during, pets_notes, ' +
  'children_home, children_notes, client:clients(id, name, phone)), ' +
  'job_assignments(cleaner:profiles(id, full_name, email))';

/** For cleaners the client embed is empty (no RLS access); fill name and shared phone from cleaner_clients(). */
export async function withCleanerClients<T extends JobListRow>(rows: T[]): Promise<T[]> {
  if (!rows.some((r) => r.property && !r.property.client)) return rows;
  const contacts = must(await supabase.rpc('cleaner_clients')) as { id: string; name: string; phone: string | null }[];
  const byId = new Map(contacts.map((c) => [c.id, c]));
  return rows.map((r) =>
    r.property && !r.property.client && byId.has(r.property.client_id)
      ? { ...r, property: { ...r.property, client: byId.get(r.property.client_id)! } }
      : r,
  );
}

export async function fetchJobsBetween(from: Date, to: Date): Promise<JobListRow[]> {
  const rows = must(
    await supabase
      .from('jobs')
      .select(JOB_LIST_SELECT)
      .gte('scheduled_start', from.toISOString())
      .lt('scheduled_start', to.toISOString())
      .order('scheduled_start'),
  ) as unknown as JobListRow[];
  return withCleanerClients(rows);
}

export const displayName = (p: Pick<Profile, 'full_name' | 'email'> | null | undefined) =>
  p?.full_name?.trim() || p?.email || 'Unknown';
