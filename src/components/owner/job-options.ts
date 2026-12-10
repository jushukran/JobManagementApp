import { displayName } from '@/lib/jobs';
import { supabase } from '@/lib/supabase';
import type { ChecklistTemplate, Profile } from '@/lib/types';
import { must } from '@/lib/use-load';

export type PropertyOption = { id: string; label: string; address: string; client: { name: string } | null };

/** Choices the job and recurrence forms offer: cleaners, checklist templates and properties. */
export async function fetchJobOptions() {
  const [cleaners, templates, properties] = await Promise.all([
    supabase.from('profiles').select('id, full_name, email').eq('role', 'cleaner').is('deactivated_at', null).order('full_name'),
    supabase.from('checklist_templates').select('*').order('name'),
    supabase.from('properties').select('id, label, address, client:clients(name)').order('address'),
  ]);
  return {
    cleaners: (must(cleaners) as Pick<Profile, 'id' | 'full_name' | 'email'>[]).map((c) => ({
      value: c.id,
      label: displayName(c),
    })),
    templates: (must(templates) as ChecklistTemplate[]).map((t) => ({ value: t.id, label: t.name })),
    properties: must(properties) as unknown as PropertyOption[],
  };
}

export const DURATIONS = [
  { value: 60, label: '1 h' },
  { value: 90, label: '1.5 h' },
  { value: 120, label: '2 h' },
  { value: 180, label: '3 h' },
  { value: 240, label: '4 h' },
  { value: 360, label: '6 h' },
] as const;
