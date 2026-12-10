-- Photo retention: job photos are kept 30 days, or 90 days when the job has a problem report or the
-- property is commercial or short-term (Airbnb). Age counts from the upload.
--
-- Files are removed through the Storage API, not by deleting storage.objects rows: a SQL delete leaves
-- the file bytes behind (Supabase blocks it for that reason). So purge_old_job_photos() deletes the
-- expired job_photos rows and returns the expired object names; the purge-job-photos Edge Function
-- removes those files and is scheduled daily by pg_cron + pg_net (schedule SQL is project-specific,
-- see the function's header). Names stay listed until the file is gone, so a failed run is retried.

create function public.photo_retention_days(p_job_id uuid) returns integer
language sql stable security definer set search_path = public as $$
  select case
           when exists (select 1 from public.job_issues i where i.job_id = p_job_id) then 90
           when exists (select 1 from public.jobs j join public.properties p on p.id = j.property_id
                        where j.id = p_job_id and p.kind in ('commercial', 'short_term')) then 90
           else 30  -- also objects whose job was deleted
         end
$$;

-- Service-role only. Returns up to p_max expired object names in the job-photos bucket.
create function public.purge_old_job_photos(p_max integer default 1000) returns text[]
language plpgsql security definer set search_path = public as $$
declare
  v_names text[];
begin
  delete from public.job_photos ph
  where ph.created_at < now() - make_interval(days => public.photo_retention_days(ph.job_id));

  select coalesce(array_agg(name order by created_at), '{}') into v_names
  from (select o.name, o.created_at
        from storage.objects o
        where o.bucket_id = 'job-photos'
          and o.created_at < now() - make_interval(days => public.photo_retention_days(public.job_id_from_path(o.name)))
        order by o.created_at
        limit greatest(p_max, 1)) x;
  return v_names;
end $$;

revoke execute on function public.photo_retention_days(uuid), public.purge_old_job_photos(integer)
  from public, anon, authenticated;
grant execute on function public.purge_old_job_photos(integer) to service_role;
