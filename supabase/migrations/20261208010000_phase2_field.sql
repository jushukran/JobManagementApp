-- Phase 2: GPS check-in/out against a property geofence, timesheets, before/after photos.

-- ───────────────────────── Geofence maths ─────────────────────────

-- Great-circle distance in metres (haversine, mean Earth radius).
create function public.distance_m(lat1 double precision, lng1 double precision,
                                  lat2 double precision, lng2 double precision)
returns double precision
language sql immutable strict as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2)
    + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)
  ))
$$;

-- within: true/false against the property's geofence; null when the property has no location
-- or the device sent none. GPS error is credited up to 100 m so a poor indoor fix inside the
-- house isn't rejected, without letting a wildly inaccurate fix count as on-site.
create function public.geofence_check(p_property_id uuid, p_lat double precision,
                                      p_lng double precision, p_accuracy_m double precision,
                                      out distance_m double precision, out within boolean)
language plpgsql stable security definer set search_path = public as $$
declare
  v_prop public.properties;
begin
  select * into v_prop from public.properties where id = p_property_id;
  if v_prop.latitude is null or v_prop.longitude is null or p_lat is null or p_lng is null then
    distance_m := null;
    within := null;
    return;
  end if;
  distance_m := public.distance_m(p_lat, p_lng, v_prop.latitude, v_prop.longitude);
  within := distance_m - least(greatest(coalesce(p_accuracy_m, 0), 0), 100) <= v_prop.geofence_m;
end $$;

-- ───────────────────────── Time entries ─────────────────────────

create table public.time_entries (
  id                    uuid primary key default gen_random_uuid(),
  -- restrict, not cascade: deleting a job or person must never silently erase payroll records
  job_id                uuid not null references public.jobs (id) on delete restrict,
  cleaner_id            uuid not null references public.profiles (id) on delete restrict,
  check_in_at           timestamptz not null default now(),
  check_in_lat          double precision,
  check_in_lng          double precision,
  check_in_accuracy_m   double precision,
  check_in_distance_m   double precision,
  check_in_within       boolean,
  check_in_note         text,
  check_out_at          timestamptz,
  check_out_lat         double precision,
  check_out_lng         double precision,
  check_out_accuracy_m  double precision,
  check_out_distance_m  double precision,
  check_out_within      boolean,
  check_out_note        text,
  edited_by             uuid references public.profiles (id) on delete set null,
  edited_at             timestamptz,
  created_at            timestamptz not null default now(),
  check (check_out_at is null or check_out_at > check_in_at)
);
create index on public.time_entries (job_id);
create index on public.time_entries (cleaner_id, check_in_at);
-- a cleaner can be on the clock at one job at a time
create unique index time_entries_one_open_per_cleaner on public.time_entries (cleaner_id)
  where check_out_at is null;

-- Owner corrections are stamped so the timesheet shows which times were not GPS-recorded.
create function public.stamp_time_entry_edit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.is_owner() then
    new.edited_by := auth.uid();
    new.edited_at := now();
  end if;
  return new;
end $$;

create trigger time_entries_stamp_edit
  before update on public.time_entries
  for each row execute function public.stamp_time_entry_edit();

-- check_in and check_out are mirror images: same assignment rule, same geofence rule, same
-- "outside needs a note" rule. Change them together. Both return jsonb rather than raising
-- for expected refusals so the app can branch on `reason` without parsing error text.

create function public.check_in(
  p_job_id      uuid,
  p_lat         double precision,
  p_lng         double precision,
  p_accuracy_m  double precision,
  p_note        text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_job    public.jobs;
  v_open   public.time_entries;
  v_geo    record;
  v_note   text := nullif(trim(p_note), '');
  v_id     uuid;
begin
  if public.my_role() is distinct from 'cleaner' or not public.is_assigned(p_job_id) then
    raise exception 'not assigned to this job';
  end if;

  select * into v_job from public.jobs where id = p_job_id;
  if v_job.status in ('completed', 'cancelled') then
    return jsonb_build_object('ok', false, 'reason', 'job_closed', 'status', v_job.status);
  end if;

  select * into v_open from public.time_entries where cleaner_id = auth.uid() and check_out_at is null;
  if v_open.id is not null then
    return jsonb_build_object('ok', false,
      'reason', case when v_open.job_id = p_job_id then 'already_checked_in' else 'checked_in_elsewhere' end,
      'job_id', v_open.job_id);
  end if;

  select * into v_geo from public.geofence_check(v_job.property_id, p_lat, p_lng, p_accuracy_m);
  if p_lat is null and v_note is null then
    return jsonb_build_object('ok', false, 'reason', 'no_location');
  end if;
  if v_geo.within = false and v_note is null then
    return jsonb_build_object('ok', false, 'reason', 'outside_geofence',
      'distance_m', round(v_geo.distance_m),
      'geofence_m', (select geofence_m from public.properties where id = v_job.property_id));
  end if;

  insert into public.time_entries (job_id, cleaner_id, check_in_lat, check_in_lng, check_in_accuracy_m,
                                   check_in_distance_m, check_in_within, check_in_note)
  values (p_job_id, auth.uid(), p_lat, p_lng, p_accuracy_m, v_geo.distance_m, v_geo.within, v_note)
  returning id into v_id;

  update public.jobs set status = 'in_progress', started_at = coalesce(started_at, now())
   where id = p_job_id and status = 'scheduled';

  return jsonb_build_object('ok', true, 'entry_id', v_id,
    'distance_m', round(v_geo.distance_m), 'within', v_geo.within);
end $$;

create function public.check_out(
  p_job_id      uuid,
  p_lat         double precision,
  p_lng         double precision,
  p_accuracy_m  double precision,
  p_note        text default null,
  p_complete    boolean default false
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_job    public.jobs;
  v_open   public.time_entries;
  v_geo    record;
  v_note   text := nullif(trim(p_note), '');
begin
  if public.my_role() is distinct from 'cleaner' or not public.is_assigned(p_job_id) then
    raise exception 'not assigned to this job';
  end if;

  select * into v_job from public.jobs where id = p_job_id;
  select * into v_open from public.time_entries
   where cleaner_id = auth.uid() and job_id = p_job_id and check_out_at is null;
  if v_open.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_checked_in');
  end if;

  select * into v_geo from public.geofence_check(v_job.property_id, p_lat, p_lng, p_accuracy_m);
  if p_lat is null and v_note is null then
    return jsonb_build_object('ok', false, 'reason', 'no_location');
  end if;
  if v_geo.within = false and v_note is null then
    return jsonb_build_object('ok', false, 'reason', 'outside_geofence',
      'distance_m', round(v_geo.distance_m),
      'geofence_m', (select geofence_m from public.properties where id = v_job.property_id));
  end if;

  update public.time_entries set
    check_out_at = now(),
    check_out_lat = p_lat, check_out_lng = p_lng, check_out_accuracy_m = p_accuracy_m,
    check_out_distance_m = v_geo.distance_m, check_out_within = v_geo.within, check_out_note = v_note
  where id = v_open.id;

  if p_complete and v_job.status <> 'cancelled' then
    update public.jobs set status = 'completed', completed_at = now() where id = p_job_id;
  end if;

  return jsonb_build_object('ok', true, 'entry_id', v_open.id,
    'distance_m', round(v_geo.distance_m), 'within', v_geo.within, 'completed', p_complete);
end $$;

-- Cleaners now start work only by checking in, and may complete a job only after they have.
create or replace function public.set_job_status(p_job_id uuid, p_status public.job_status)
returns public.jobs
language plpgsql security definer set search_path = public as $$
declare
  v_job public.jobs;
begin
  if not public.is_owner() then
    if not public.is_assigned(p_job_id) then
      raise exception 'not assigned to this job';
    end if;
    if p_status <> 'completed' then
      raise exception 'cleaners start jobs by checking in; only the owner can set %', p_status;
    end if;
    if not exists (select 1 from public.time_entries where job_id = p_job_id and cleaner_id = auth.uid()) then
      raise exception 'check in before completing this job';
    end if;
  end if;

  update public.jobs set
    status       = p_status,
    started_at   = case when p_status = 'in_progress' then coalesce(started_at, now()) else started_at end,
    completed_at = case when p_status = 'completed' then now() else null end
  where id = p_job_id
  returning * into v_job;

  if v_job.id is null then
    raise exception 'job not found';
  end if;
  return v_job;
end $$;

-- ───────────────────────── Photos ─────────────────────────

create type public.photo_kind as enum ('before', 'after', 'issue');

create table public.job_photos (
  id            uuid primary key default gen_random_uuid(),
  job_id        uuid not null references public.jobs (id) on delete cascade,
  kind          public.photo_kind not null,
  -- object name in the job-photos bucket; always "<job_id>/<file>"
  storage_path  text not null unique,
  taken_by      uuid references public.profiles (id) on delete set null,
  created_at    timestamptz not null default now(),
  check (split_part(storage_path, '/', 1) = job_id::text)
);
create index on public.job_photos (job_id);

-- Storage object names are "<job_id>/<file>"; malformed names map to null and match no job.
create function public.job_id_from_path(p_name text) returns uuid
language plpgsql immutable as $$
begin
  return split_part(p_name, '/', 1)::uuid;
exception when invalid_text_representation then
  return null;
end $$;

create function public.can_view_job(p_job_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_owner()
      or (public.my_role() = 'cleaner' and public.is_assigned(p_job_id))
      or (public.my_role() = 'client' and exists (
            select 1 from public.jobs j join public.properties p on p.id = j.property_id
             where j.id = p_job_id and p.client_id = public.my_client_id()))
$$;

create function public.can_work_job(p_job_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_owner() or (public.my_role() = 'cleaner' and public.is_assigned(p_job_id))
$$;

-- ───────────────────────── Storage bucket ─────────────────────────

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('job-photos', 'job-photos', false, 10 * 1024 * 1024,
        array['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/webp'])
on conflict (id) do nothing;

create policy job_photos_read on storage.objects
  for select to authenticated
  using (bucket_id = 'job-photos' and public.can_view_job(public.job_id_from_path(name)));

create policy job_photos_upload on storage.objects
  for insert to authenticated
  with check (bucket_id = 'job-photos' and public.can_work_job(public.job_id_from_path(name)));

create policy job_photos_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'job-photos'
         and (public.is_owner() or (owner_id = auth.uid()::text
                                    and public.can_work_job(public.job_id_from_path(name)))));

-- ───────────────────────── Row-level security ─────────────────────────

alter table public.time_entries enable row level security;
alter table public.job_photos   enable row level security;

create policy owner_all on public.time_entries for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy owner_all on public.job_photos   for all to authenticated using (public.is_owner()) with check (public.is_owner());

-- Cleaners read their own time; all writes go through check_in / check_out.
create policy cleaner_read on public.time_entries
  for select to authenticated using (public.my_role() = 'cleaner' and cleaner_id = auth.uid());

create policy viewer_read on public.job_photos
  for select to authenticated using (public.can_view_job(job_id));
create policy cleaner_insert on public.job_photos
  for insert to authenticated
  with check (public.my_role() = 'cleaner' and public.is_assigned(job_id) and taken_by = auth.uid());
create policy cleaner_delete on public.job_photos
  for delete to authenticated
  using (public.my_role() = 'cleaner' and public.is_assigned(job_id) and taken_by = auth.uid());

-- Same EXECUTE lockdown as phase 1, for the functions added here.
revoke execute on all functions in schema public from public, anon;
grant  execute on all functions in schema public to authenticated;
revoke execute on function public.handle_new_user()       from authenticated;
revoke execute on function public.guard_profile_role()    from authenticated;
revoke execute on function public.stamp_time_entry_edit() from authenticated;
