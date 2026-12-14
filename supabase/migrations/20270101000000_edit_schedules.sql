-- Editing and deleting from the app: recurring schedules (edit, pause/resume, delete), a job's scheduled times,
-- clients and properties.
--
--  * A schedule's generated jobs follow it. Editing, pausing or deleting a schedule removes its "unworked" future
--    jobs (drop_unworked_jobs) and, while it is active, generates them again from the new rule with the existing
--    generate_recurring_jobs (so the occurrence rule stays in one place, twinned only with extend_recurring_jobs).
--    Jobs are deleted rather than cancelled: a cancelled job would hold its (recurrence_id, occurrence_date) slot and
--    resuming could never refill it.
--  * Unworked = still scheduled, starts after now, not moved by hand (rescheduled_at), no client note, no cleaner
--    beyond the schedule's defaults (hand-assigned), and nothing hangs off it: no time entries, photos, line items,
--    issues, chat messages or booking requests. Any other future
--    job is kept untouched and counted as `kept`, for the owner to change or cancel on the job page.
--  * set_job_times stamps rescheduled_at, so a visit the owner moved survives later schedule edits.
--  * Clients and properties are deleted only through delete_client / delete_property, which refuse (with a
--    message for the owner) while there are jobs, quotes, invoices or a portal login. jobs.property_id becomes
--    ON DELETE RESTRICT, so even a direct API delete can no longer cascade away a property's job history.
--  * All functions are owner-only and owned by cleanops_definer: org_scope keeps them in current_org() and a
--    lapsed org stays read-only.

alter table public.jobs add column rescheduled_at timestamptz;

alter table public.jobs drop constraint jobs_property_id_fkey;
alter table public.jobs add constraint jobs_property_id_fkey
  foreign key (org_id, property_id) references public.properties (org_id, id) on delete restrict;

-- Internal: deletes the schedule's unworked future jobs; returns {removed, kept}. Call it before changing the
-- schedule's default cleaners: it compares assignments with the current ones.
create function public.drop_unworked_jobs(p_recurrence_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_rec     public.recurrences;
  v_removed integer;
  v_kept    integer;
begin
  select * into v_rec from public.recurrences where id = p_recurrence_id;
  with gone as (
    delete from public.jobs j
     where j.recurrence_id = p_recurrence_id
       and j.status = 'scheduled'
       and j.scheduled_start > now()
       and j.rescheduled_at is null
       and nullif(trim(j.client_note), '') is null
       and not exists (select 1 from public.job_assignments a where a.job_id = j.id
                          and a.cleaner_id is distinct from v_rec.default_cleaner_id
                          and a.cleaner_id is distinct from v_rec.buddy_cleaner_id)
       and not exists (select 1 from public.time_entries t where t.job_id = j.id)
       and not exists (select 1 from public.job_photos p where p.job_id = j.id)
       and not exists (select 1 from public.line_items l where l.job_id = j.id)
       and not exists (select 1 from public.job_issues i where i.job_id = j.id)
       and not exists (select 1 from public.job_messages m where m.job_id = j.id)
       and not exists (select 1 from public.booking_requests b where b.job_id = j.id or b.scheduled_job_id = j.id)
    returning 1
  )
  select count(*) into v_removed from gone;

  select count(*) into v_kept from public.jobs
   where recurrence_id = p_recurrence_id and status in ('scheduled', 'in_progress') and scheduled_start > now();

  return jsonb_build_object('removed', v_removed, 'kept', v_kept);
end $$;

alter function public.drop_unworked_jobs(uuid) owner to cleanops_definer;
revoke execute on function public.drop_unworked_jobs(uuid) from public, anon, authenticated;

-- Internal: same horizon as "Fill next 8 weeks" and the daily cron.
create function public.refill_recurring_jobs() returns integer
language sql security definer set search_path = public as $$
  select public.generate_recurring_jobs((now() at time zone public.org_timezone())::date + 56)
$$;

alter function public.refill_recurring_jobs() owner to cleanops_definer;
revoke execute on function public.refill_recurring_jobs() from public, anon, authenticated;

create function public.update_recurrence(
  p_id                    uuid,
  p_title                 text,
  p_freq                  public.recurrence_freq,
  p_weekday               smallint,
  p_day_of_month          smallint,
  p_start_time            time,
  p_duration_min          integer,
  p_cleaners_needed       smallint,
  p_default_cleaner_id    uuid,
  p_buddy_cleaner_id      uuid,
  p_checklist_template_id uuid,
  p_price_cents           bigint,
  p_end_date              date
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_old    public.recurrences;
  v_new    public.recurrences;
  v_result jsonb := jsonb_build_object('removed', 0, 'kept', 0);
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  select * into v_old from public.recurrences where id = p_id for update;
  if not found then raise exception 'schedule not found'; end if;
  if p_end_date is not null and p_end_date < v_old.start_date then
    raise exception 'the end date is before the schedule starts';
  end if;

  v_new := v_old;
  v_new.title                 := coalesce(nullif(trim(p_title), ''), 'Clean');
  v_new.freq                  := p_freq;
  v_new.weekday               := case when p_freq = 'monthly' then null else p_weekday end;
  v_new.day_of_month          := case when p_freq = 'monthly' then p_day_of_month end;
  v_new.start_time            := p_start_time;
  v_new.duration_min          := p_duration_min;
  v_new.cleaners_needed       := p_cleaners_needed;
  v_new.default_cleaner_id    := p_default_cleaner_id;
  v_new.buddy_cleaner_id      := case when p_cleaners_needed > 1 then p_buddy_cleaner_id end;
  v_new.checklist_template_id := p_checklist_template_id;
  v_new.price_cents           := p_price_cents;
  v_new.end_date              := p_end_date;
  if v_new is not distinct from v_old then
    return v_result || jsonb_build_object('added', 0);
  end if;

  -- Before the update: drop_unworked_jobs judges assignments against the cleaners the jobs were generated with.
  if v_old.active then v_result := public.drop_unworked_jobs(p_id); end if;

  update public.recurrences
     set title = v_new.title, freq = v_new.freq, weekday = v_new.weekday, day_of_month = v_new.day_of_month,
         start_time = v_new.start_time, duration_min = v_new.duration_min, cleaners_needed = v_new.cleaners_needed,
         default_cleaner_id = v_new.default_cleaner_id, buddy_cleaner_id = v_new.buddy_cleaner_id,
         checklist_template_id = v_new.checklist_template_id, price_cents = v_new.price_cents,
         end_date = v_new.end_date
   where id = p_id;

  return v_result || jsonb_build_object('added', case when v_old.active then public.refill_recurring_jobs() else 0 end);
end $$;

create function public.set_recurrence_active(p_id uuid, p_active boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_result jsonb;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  if p_active is null then raise exception 'choose pause or resume'; end if;
  update public.recurrences set active = p_active where id = p_id;
  if not found then raise exception 'schedule not found'; end if;

  if p_active then
    return jsonb_build_object('removed', 0, 'kept', 0, 'added', public.refill_recurring_jobs());
  end if;
  v_result := public.drop_unworked_jobs(p_id);
  return v_result || jsonb_build_object('added', 0);
end $$;

-- Jobs that are kept stay on the calendar without a schedule (recurrence_id goes null via the FK).
create function public.delete_recurrence(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_result jsonb;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  perform 1 from public.recurrences where id = p_id for update;
  if not found then raise exception 'schedule not found'; end if;
  v_result := public.drop_unworked_jobs(p_id);
  delete from public.recurrences where id = p_id;
  return v_result;
end $$;

create function public.set_job_times(p_job_id uuid, p_start timestamptz, p_end timestamptz) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_status public.job_status;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  if p_start is null or p_end is null or p_end <= p_start then raise exception 'the end must be after the start'; end if;
  if p_end - p_start > interval '24 hours' then raise exception 'a visit can be at most 24 hours'; end if;
  select status into v_status from public.jobs where id = p_job_id for update;
  if not found then raise exception 'job not found'; end if;
  if v_status in ('completed', 'cancelled') then raise exception 'this job is %; its times can''t change', v_status; end if;

  update public.jobs
     set scheduled_start = p_start, scheduled_end = p_end, rescheduled_at = now()
   where id = p_job_id;
end $$;

create function public.delete_property(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_jobs integer;
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  perform 1 from public.properties where id = p_id for update;
  if not found then raise exception 'property not found'; end if;
  select count(*) into v_jobs from public.jobs where property_id = p_id;
  if v_jobs > 0 then
    raise exception 'This property has % job%; it can''t be deleted. Pause or delete its schedules instead.',
      v_jobs, case when v_jobs = 1 then '' else 's' end;
  end if;
  delete from public.properties where id = p_id;
end $$;

create function public.delete_client(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_client  public.clients;
  v_jobs    integer;
  v_quotes  integer;
  v_inv     integer;
  v_reasons text[] := '{}';
begin
  if not public.is_owner() then raise exception 'owner only'; end if;
  select * into v_client from public.clients where id = p_id for update;
  if not found then raise exception 'client not found'; end if;

  select count(*) into v_jobs from public.jobs j join public.properties p on p.id = j.property_id
   where p.client_id = p_id;
  select count(*) into v_quotes from public.quotes where client_id = p_id;
  select count(*) into v_inv from public.invoices where client_id = p_id;
  if v_jobs > 0 then v_reasons := v_reasons || format('%s job%s', v_jobs, case when v_jobs = 1 then '' else 's' end); end if;
  if v_quotes > 0 then v_reasons := v_reasons || format('%s quote%s', v_quotes, case when v_quotes = 1 then '' else 's' end); end if;
  if v_inv > 0 then v_reasons := v_reasons || format('%s invoice%s', v_inv, case when v_inv = 1 then '' else 's' end); end if;
  if v_client.profile_id is not null then v_reasons := v_reasons || 'a portal login'::text; end if;
  if cardinality(v_reasons) > 0 then
    raise exception 'This client has %; it can''t be deleted.', array_to_string(v_reasons, ', ');
  end if;
  delete from public.clients where id = p_id;
end $$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'update_recurrence(uuid, text, public.recurrence_freq, smallint, smallint, time, integer, smallint, uuid, uuid, uuid, bigint, date)',
    'set_recurrence_active(uuid, boolean)', 'delete_recurrence(uuid)',
    'set_job_times(uuid, timestamptz, timestamptz)', 'delete_property(uuid)', 'delete_client(uuid)']
  loop
    execute format('alter function public.%s owner to cleanops_definer', f);
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
