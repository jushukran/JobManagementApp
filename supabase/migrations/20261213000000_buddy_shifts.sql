-- Buddy shifts: jobs that need more than one cleaner.
--  * jobs.cleaners_needed / recurrences.cleaners_needed (default 1) so short-staffed visits can be flagged.
--  * recurrences.buddy_cleaner_id: a second default cleaner, assigned with the first by generate_recurring_jobs.
--  * Completing waits for the last cleaner: check_out(p_complete) only completes when nobody else on the job
--    is still checked in (and says who it's waiting for); a cleaner's set_job_status('completed') is refused
--    while another cleaner is on the clock. The owner can still complete or reopen any job.
--  * job_team(job): assigned cleaners and whether they're on the clock, for the job's own cleaners and the owner
--    (cleaners' RLS only shows their own assignment). Names and times only, no contact details.

alter table public.jobs add column cleaners_needed smallint not null default 1 check (cleaners_needed between 1 and 6);
alter table public.recurrences
  add column cleaners_needed  smallint not null default 1 check (cleaners_needed between 1 and 6),
  add column buddy_cleaner_id uuid references public.profiles (id) on delete set null,
  add constraint recurrences_buddy_differs check (buddy_cleaner_id is distinct from default_cleaner_id
                                                  or buddy_cleaner_id is null);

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
  v_waiting   text;
  v_completed boolean;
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

  -- Buddy shifts: the job completes only when the last cleaner on the clock checks out.
  select string_agg(coalesce(nullif(trim(pr.full_name), ''), 'your teammate'), ', ' order by pr.full_name)
    into v_waiting
    from public.time_entries te join public.profiles pr on pr.id = te.cleaner_id
   where te.job_id = p_job_id and te.check_out_at is null and te.cleaner_id <> auth.uid();
  v_completed := p_complete and v_waiting is null and v_job.status <> 'cancelled';
  if v_completed then
    update public.jobs set status = 'completed', completed_at = now() where id = p_job_id;
  end if;

  return jsonb_build_object('ok', true, 'entry_id', v_open.id,
    'distance_m', round(v_geo.distance_m), 'within', v_geo.within, 'completed', v_completed,
    'waiting_for', case when p_complete then v_waiting end);
end $$;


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
    if exists (select 1 from public.time_entries
                where job_id = p_job_id and check_out_at is null and cleaner_id <> auth.uid()) then
      raise exception 'another cleaner is still checked in; the job completes when the last one checks out';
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


create or replace function public.delete_my_account() returns text
language plpgsql security definer set search_path = public as $$
declare
  v_uid         uuid := auth.uid();
  v_role        public.user_role;
  v_placeholder text;
begin
  if v_uid is null then
    raise exception 'not signed in';
  end if;
  select role into v_role from public.profiles where id = v_uid;
  if v_role = 'owner' then
    raise exception 'the owner account can''t be deleted from the app';
  end if;

  if not (exists (select 1 from public.time_entries where cleaner_id = v_uid)
       or exists (select 1 from public.agreement_acceptances where cleaner_id = v_uid)
       or exists (select 1 from public.pay_statements where cleaner_id = v_uid)) then
    -- The profile goes with it; assignments and requests cascade, other references are set null.
    delete from auth.users where id = v_uid;
    return 'deleted';
  end if;

  v_placeholder := 'deleted-' || v_uid || '@invalid';
  delete from public.job_assignments ja
   using public.jobs j
   where ja.job_id = j.id and ja.cleaner_id = v_uid and j.status = 'scheduled';
  update public.recurrences set default_cleaner_id = null where default_cleaner_id = v_uid;
  update public.recurrences set buddy_cleaner_id = null where buddy_cleaner_id = v_uid;

  perform set_config('cleanops.self_delete', 'on', true);
  update public.profiles
     set email = v_placeholder, phone = null, deactivated_at = now()
   where id = v_uid;
  perform set_config('cleanops.self_delete', 'off', true);

  -- A far-future ban, not 'infinity': the auth server reads banned_until into a normal timestamp.
  update auth.users
     set email = v_placeholder, phone = null, encrypted_password = '',
         raw_user_meta_data = '{}'::jsonb, banned_until = '2999-12-31'
   where id = v_uid;
  delete from auth.refresh_tokens where user_id = v_uid::text;
  delete from auth.sessions where user_id = v_uid;
  return 'deactivated';
end $$;


create or replace function public.generate_recurring_jobs(
  p_until date,
  p_timezone text default 'America/Toronto'
) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_count integer;
begin
  if not public.is_owner() then
    raise exception 'owner only';
  end if;

  with occurrences as (
    select r.*, g.d::date as occ
      from public.recurrences r
      cross join lateral generate_series(
        greatest(r.start_date, (now() at time zone p_timezone)::date)::timestamp,
        least(coalesce(r.end_date, p_until), p_until)::timestamp,
        interval '1 day'
      ) as g(d)
     where r.active
       and case r.freq
             when 'weekly'   then extract(dow from g.d::date) = r.weekday
             -- matching weekdays are exactly 7 days apart, so this alternates 0,1,0,1… from start_date
             when 'biweekly' then extract(dow from g.d::date) = r.weekday
                                  and (floor((g.d::date - r.start_date) / 7.0)::int % 2) = 0
             when 'monthly'  then extract(day from g.d::date) = r.day_of_month
           end
  ),
  inserted as (
    insert into public.jobs (property_id, title, scheduled_start, scheduled_end, recurrence_id, occurrence_date,
                             price_cents, cleaners_needed)
    select property_id,
           title,
           (occ + start_time) at time zone p_timezone,
           (occ + start_time) at time zone p_timezone + make_interval(mins => duration_min),
           id,
           occ,
           price_cents,
           cleaners_needed
      from occurrences
    on conflict (recurrence_id, occurrence_date) where recurrence_id is not null do nothing
    returning id, recurrence_id
  ),
  assigned as (
    insert into public.job_assignments (job_id, cleaner_id)
    select i.id, c.cleaner_id
      from inserted i
      join public.recurrences r on r.id = i.recurrence_id
      cross join lateral (values (r.default_cleaner_id), (r.buddy_cleaner_id)) as c(cleaner_id)
     where c.cleaner_id is not null
    returning job_id
  ),
  checklisted as (
    insert into public.job_checklist_items (job_id, position, label)
    select i.id, t.position, t.label
      from inserted i
      join public.recurrences r on r.id = i.recurrence_id
      join public.checklist_template_items t on t.template_id = r.checklist_template_id
    returning job_id
  )
  select count(*) into v_count from inserted;

  return v_count;
end $$;

create function public.job_team(p_job_id uuid)
returns table (cleaner_id uuid, name text, on_clock_since timestamptz, last_check_out timestamptz)
language sql stable security definer set search_path = public as $$
  select pr.id,
         coalesce(nullif(trim(pr.full_name), ''), 'Teammate'),
         (select max(te.check_in_at) from public.time_entries te
           where te.job_id = p_job_id and te.cleaner_id = pr.id and te.check_out_at is null),
         (select max(te.check_out_at) from public.time_entries te
           where te.job_id = p_job_id and te.cleaner_id = pr.id)
    from public.job_assignments ja
    join public.profiles pr on pr.id = ja.cleaner_id
   where ja.job_id = p_job_id
     and public.can_work_job(p_job_id)
   order by 2
$$;

revoke execute on function public.job_team(uuid) from public, anon;
grant  execute on function public.job_team(uuid) to authenticated;
