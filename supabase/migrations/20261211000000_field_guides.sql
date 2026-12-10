-- Field guides (phase 5): what a cleaner needs before and during a job, and what a client may tell them.
--  * Property type and photo rule. Homes default to no photos; the rule is enforced on job_photos and on the
--    storage bucket for cleaners. 'required' blocks *completing* a job without an 'after' photo; checking out
--    stays ungated (never strand a cleaner on the clock).
--  * Arrival guide (owner), equipment on site and whether a key is needed.
--  * Client instructions per property and a note per visit, written only through RPCs.
--  * Cleaners no longer read the clients table; cleaner_clients() gives name, and phone only if shared.
--  * Problem reports from cleaners (job_issues).

create type public.property_kind as enum ('home', 'commercial', 'short_term');
create type public.photo_rule as enum ('none', 'allowed', 'required');
create type public.issue_kind as enum ('no_access', 'damage', 'supplies', 'safety', 'other');

alter table public.properties
  add column kind                public.property_kind not null default 'home',
  add column photo_rule          public.photo_rule not null default 'none',
  add column arrival_guide       text,
  add column client_instructions text,
  add column client_vacuum       boolean,  -- null = not known yet
  add column client_mop          boolean,
  add column key_required        boolean not null default false;

alter table public.clients add column share_phone boolean not null default false;
alter table public.jobs add column client_note text;

-- ───────────────────────── Photo rule ─────────────────────────

create function public.job_photo_rule(p_job_id uuid) returns public.photo_rule
language sql stable security definer set search_path = public as $$
  select p.photo_rule from public.jobs j join public.properties p on p.id = j.property_id where j.id = p_job_id
$$;

drop policy cleaner_insert on public.job_photos;
create policy cleaner_insert on public.job_photos
  for insert to authenticated
  with check (public.my_role() = 'cleaner' and public.is_assigned(job_id) and taken_by = auth.uid()
              and public.job_photo_rule(job_id) <> 'none');

drop policy job_photos_upload on storage.objects;
create policy job_photos_upload on storage.objects
  for insert to authenticated
  with check (bucket_id = 'job-photos'
              and (public.is_owner()
                   or (public.can_work_job(public.job_id_from_path(name))
                       and public.job_photo_rule(public.job_id_from_path(name)) <> 'none')));

create function public.after_photo_missing(p_job_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.job_photo_rule(p_job_id) = 'required'
     and not exists (select 1 from public.job_photos where job_id = p_job_id and kind = 'after')
$$;

-- check_out: unchanged except that completing a 'required' job needs an after photo.
create or replace function public.check_out(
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

  if p_complete and public.after_photo_missing(p_job_id) then
    return jsonb_build_object('ok', false, 'reason', 'after_photo_required');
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

-- set_job_status: unchanged except the same after-photo rule for cleaners completing.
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
    if public.after_photo_missing(p_job_id) then
      raise exception 'add an after photo before completing this job';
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

-- ───────────────────────── What cleaners may see of clients ─────────────────────────

drop policy cleaner_read on public.clients;

-- Name of every client whose property the cleaner can see; phone only when the client shares it.
create function public.cleaner_clients() returns table (id uuid, name text, phone text)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, case when c.share_phone then c.phone end
    from public.clients c
   where public.my_role() = 'cleaner'
     and exists (select 1 from public.properties p
                  where p.client_id = c.id and public.cleaner_can_see_property(p.id))
$$;

-- ───────────────────────── Client instructions ─────────────────────────

create function public.set_property_instructions(p_property_id uuid, p_text text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (public.is_owner()
          or (public.my_role() = 'client'
              and exists (select 1 from public.properties
                           where id = p_property_id and client_id = public.my_client_id()))) then
    raise exception 'not your property';
  end if;
  update public.properties set client_instructions = nullif(trim(p_text), '') where id = p_property_id;
end $$;

create function public.set_job_client_note(p_job_id uuid, p_text text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_job public.jobs;
begin
  select * into v_job from public.jobs where id = p_job_id;
  if v_job.id is null or not (public.is_owner()
          or (public.my_role() = 'client'
              and exists (select 1 from public.properties
                           where id = v_job.property_id and client_id = public.my_client_id()))) then
    raise exception 'not your job';
  end if;
  if v_job.status <> 'scheduled' and not public.is_owner() then
    raise exception 'this visit has already started';
  end if;
  update public.jobs set client_note = nullif(trim(p_text), '') where id = p_job_id;
end $$;

-- ───────────────────────── Problem reports ─────────────────────────

create table public.job_issues (
  id           uuid primary key default gen_random_uuid(),
  job_id       uuid not null references public.jobs (id) on delete cascade,
  reported_by  uuid references public.profiles (id) on delete set null,
  kind         public.issue_kind not null,
  note         text,
  created_at   timestamptz not null default now(),
  resolved_at  timestamptz,
  resolved_by  uuid references public.profiles (id) on delete set null
);
create index on public.job_issues (job_id);
create index on public.job_issues (resolved_at, created_at);

alter table public.job_issues enable row level security;
create policy owner_all on public.job_issues for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy reporter_read on public.job_issues
  for select to authenticated
  using (public.my_role() = 'cleaner' and reported_by = auth.uid() and public.is_assigned(job_id));

create function public.report_issue(p_job_id uuid, p_kind public.issue_kind, p_note text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if not public.can_work_job(p_job_id) then
    raise exception 'not assigned to this job';
  end if;
  insert into public.job_issues (job_id, reported_by, kind, note)
  values (p_job_id, auth.uid(), p_kind, nullif(trim(p_note), ''))
  returning id into v_id;
  return v_id;
end $$;

create function public.resolve_issue(p_issue_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then
    raise exception 'owner only';
  end if;
  update public.job_issues set resolved_at = now(), resolved_by = auth.uid()
   where id = p_issue_id and resolved_at is null;
end $$;

-- ───────────────────────── Grants ─────────────────────────

revoke execute on function public.job_photo_rule(uuid), public.after_photo_missing(uuid), public.cleaner_clients(),
  public.set_property_instructions(uuid, text), public.set_job_client_note(uuid, text),
  public.report_issue(uuid, public.issue_kind, text), public.resolve_issue(uuid)
  from public, anon;
grant execute on function public.job_photo_rule(uuid), public.after_photo_missing(uuid), public.cleaner_clients(),
  public.set_property_instructions(uuid, text), public.set_job_client_note(uuid, text),
  public.report_issue(uuid, public.issue_kind, text), public.resolve_issue(uuid)
  to authenticated;
