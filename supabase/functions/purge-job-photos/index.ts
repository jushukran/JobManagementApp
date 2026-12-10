// Deletes job photos past their retention period (30 days; 90 for commercial/short-term properties or
// jobs with a problem report). The rules live in the database: purge_old_job_photos() deletes the
// expired job_photos rows and lists the expired files; this function removes those files through the
// Storage API, which (unlike a SQL delete) also deletes the bytes.
//
// Deploy with --no-verify-jwt (the project's ECC signing key; see CLAUDE.md). It takes no input and only
// deletes what is already expired, so an unauthenticated call can do no more than run the daily job early.
//
// Scheduled daily by pg_cron + pg_net (run once in the SQL Editor; needs both extensions):
//   select cron.schedule('purge-old-job-photos', '27 3 * * *',
//     $$select net.http_post('https://<project-ref>.supabase.co/functions/v1/purge-job-photos')$$);

import { createClient } from 'npm:@supabase/supabase-js@2';

const BUCKET = 'job-photos';
const BATCH = 1000;
const MAX_BATCHES = 20;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set for this function`);
  return value;
}

/** The project's secret key: the new-style key named `default` if present, else the legacy one (retiring in 2027). */
function secretKey(): string {
  const dict = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (dict) {
    const key = (JSON.parse(dict) as Record<string, string>)['default'];
    if (key) return key;
  }
  return requireEnv('SUPABASE_SERVICE_ROLE_KEY');
}

Deno.serve(async () => {
  try {
    const admin = createClient(requireEnv('SUPABASE_URL'), secretKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    let removed = 0;
    for (let i = 0; i < MAX_BATCHES; i++) {
      const { data, error } = await admin.rpc('purge_old_job_photos', { p_max: BATCH });
      if (error) throw new Error(`purge_old_job_photos: ${error.message}`);
      const names = (data ?? []) as string[];
      if (names.length === 0) break;
      const { error: removeError } = await admin.storage.from(BUCKET).remove(names);
      if (removeError) throw new Error(`storage remove: ${removeError.message}`);
      removed += names.length;
      if (names.length < BATCH) break;
    }
    console.log(`[purge-job-photos] removed ${removed} file(s)`);
    return json({ removed });
  } catch (e) {
    console.error('[purge-job-photos]', e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
