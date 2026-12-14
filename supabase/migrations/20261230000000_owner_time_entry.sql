-- Owner-added time: the owner records time a cleaner worked but never checked in for (forgot, phone died).
--
--  * add_time_entry(job, cleaner, in, out, reason) is the only way to create an entry without check_in: owner only,
--    the cleaner must be assigned to the job, a reason is required, both times in the past, at most 24 h, and no
--    overlap with the cleaner's other entries in this org (open ones count up to now). Owned by cleanops_definer,
--    so org_scope keeps it inside current_org() and a lapsed org stays read-only (org_active_insert).
--  * added_at marks the entry; the reason goes in check_in_note. GPS columns stay null: there was no reading.
--    The timesheet flags it as owner-added instead of "without location".

alter table public.time_entries add column added_at timestamptz;

create function public.add_time_entry(
  p_job_id     uuid,
  p_cleaner_id uuid,
  p_check_in   timestamptz,
  p_check_out  timestamptz,
  p_reason     text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_reason text := nullif(trim(p_reason), '');
  v_id     uuid;
begin
  if not public.is_owner() then raise exception 'only the owner can add time'; end if;
  if v_reason is null then raise exception 'give a reason for adding this time'; end if;
  if p_check_in is null or p_check_out is null or p_check_out <= p_check_in then
    raise exception 'check-out must be after check-in';
  end if;
  if p_check_out > now() then raise exception 'time can only be added for work already done'; end if;
  if p_check_out - p_check_in > interval '24 hours' then raise exception 'one entry can be at most 24 hours'; end if;
  if not exists (select 1 from public.jobs where id = p_job_id) then raise exception 'job not found'; end if;
  if not exists (select 1 from public.job_assignments where job_id = p_job_id and cleaner_id = p_cleaner_id) then
    raise exception 'assign this cleaner to the job first';
  end if;
  if exists (select 1 from public.time_entries
              where cleaner_id = p_cleaner_id
                and tstzrange(check_in_at, coalesce(check_out_at, greatest(now(), check_in_at + interval '1 second')))
                    && tstzrange(p_check_in, p_check_out)) then
    raise exception 'this overlaps time already recorded for this cleaner';
  end if;

  insert into public.time_entries (job_id, cleaner_id, check_in_at, check_out_at, check_in_note, added_at)
  values (p_job_id, p_cleaner_id, p_check_in, p_check_out, v_reason, now())
  returning id into v_id;
  return v_id;
end $$;

alter function public.add_time_entry(uuid, uuid, timestamptz, timestamptz, text) owner to cleanops_definer;
revoke execute on function public.add_time_entry(uuid, uuid, timestamptz, timestamptz, text) from public, anon;
grant  execute on function public.add_time_entry(uuid, uuid, timestamptz, timestamptz, text) to authenticated;

-- my_hours() also returns added_at (body otherwise unchanged; create or replace keeps owner and grants).
create or replace function public.my_hours(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_tz   text := public.org_timezone();
  v_rate integer;
  v_out  jsonb;
begin
  if auth.uid() is null or public.current_org() is null then raise exception 'sign in first'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'choose a valid period'; end if;
  if p_to - p_from > 366 then raise exception 'choose a period of a year or less'; end if;

  select m.hourly_rate_cents into v_rate from public.org_members m
   where m.org_id = public.current_org() and m.user_id = auth.uid();

  with e as (
    select t.*,
           case when t.check_out_at is null then null
                else round(extract(epoch from (t.check_out_at - t.check_in_at)) / 60)::bigint end as minutes
      from public.time_entries t
     where t.cleaner_id = auth.uid()
       and t.org_id = public.current_org()
       and (t.check_in_at at time zone v_tz)::date between p_from and p_to
  ), totals as (
    select coalesce(sum(minutes), 0)::bigint as minutes,
           coalesce(sum(minutes) filter (where pay_statement_id is null), 0)::bigint as unpaid,
           count(distinct job_id) filter (where check_out_at is not null) as jobs,
           count(*) filter (where check_out_at is null) as open
      from e
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'hourly_rate_cents', v_rate,
    'minutes', totals.minutes,
    'jobs', totals.jobs,
    'open_entries', totals.open,
    'estimate_cents', case when v_rate is null then null else public.pay_for(totals.minutes, v_rate) end,
    'unpaid_minutes', totals.unpaid,
    'unpaid_estimate_cents', case when v_rate is null then null else public.pay_for(totals.unpaid, v_rate) end,
    'entries', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', e.id, 'job_id', e.job_id, 'job_title', j.title, 'address', p.address,
               'check_in_at', e.check_in_at, 'check_out_at', e.check_out_at, 'minutes', e.minutes,
               'check_in_within', e.check_in_within, 'check_in_distance_m', e.check_in_distance_m,
               'check_in_lat', e.check_in_lat, 'check_in_note', e.check_in_note,
               'check_out_within', e.check_out_within, 'check_out_distance_m', e.check_out_distance_m,
               'check_out_lat', e.check_out_lat, 'check_out_note', e.check_out_note, 'edited_at', e.edited_at,
               'auto_closed_at', e.auto_closed_at, 'added_at', e.added_at,
               'pay_statement_id', e.pay_statement_id, 'statement_number', s.number, 'statement_status', s.status)
               order by e.check_in_at), '[]'::jsonb)
        from e
        join public.jobs j on j.id = e.job_id
        left join public.properties p on p.id = j.property_id
        left join public.pay_statements s on s.id = e.pay_statement_id),
    'statements', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', s.id, 'number', s.number, 'status', s.status, 'period_start', s.period_start,
               'period_end', s.period_end, 'total_minutes', s.total_minutes, 'total_cents', s.total_cents)
               order by s.period_start), '[]'::jsonb)
        from public.pay_statements s
       where s.cleaner_id = auth.uid() and s.org_id = public.current_org()
         and (s.id in (select pay_statement_id from e where pay_statement_id is not null)
              or (s.period_start <= p_to and s.period_end >= p_from))))
    into v_out
    from totals;
  return v_out;
end $$;
