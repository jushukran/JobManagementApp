import { displayName } from '@/lib/jobs';
import { supabase } from '@/lib/supabase';
import type { ChecklistTemplate, Profile } from '@/lib/types';
import { must } from '@/lib/use-load';

export type PropertyOption = {
  id: string;
  label: string;
  address: string;
  dogs: number | null;
  cats: number | null;
  client: { name: string } | null;
};

/** Choices the job and recurrence forms offer: cleaners, checklist templates and properties. */
export async function fetchJobOptions() {
  const [cleaners, templates, properties] = await Promise.all([
    supabase
      .from('org_people')
      .select('id, full_name, email, ok_with_dogs, ok_with_cats')
      .eq('role', 'cleaner')
      .is('deactivated_at', null)
      .order('full_name'),
    supabase.from('checklist_templates').select('*').order('name'),
    supabase.from('properties').select('id, label, address, dogs, cats, client:clients(name)').order('address'),
  ]);
  return {
    cleaners: (must(cleaners) as Pick<Profile, 'id' | 'full_name' | 'email' | 'ok_with_dogs' | 'ok_with_cats'>[]).map(
      (c) => ({ value: c.id, label: displayName(c), ok_with_dogs: c.ok_with_dogs, ok_with_cats: c.ok_with_cats }),
    ),
    templates: (must(templates) as ChecklistTemplate[]).map((t) => ({ value: t.id, label: t.name })),
    properties: must(properties) as unknown as PropertyOption[],
  };
}

export const CLEANERS_NEEDED = [
  { value: 1, label: '1 cleaner' },
  { value: 2, label: '2 (buddy)' },
  { value: 3, label: '3' },
  { value: 4, label: '4' },
] as const;

export const DURATIONS = [
  { value: 60, label: '1 h' },
  { value: 90, label: '1.5 h' },
  { value: 120, label: '2 h' },
  { value: 180, label: '3 h' },
  { value: 240, label: '4 h' },
  { value: 360, label: '6 h' },
] as const;
