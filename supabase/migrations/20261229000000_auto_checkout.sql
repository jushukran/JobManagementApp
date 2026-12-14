-- Automatic check-out: an entry left open for more than 12 h (the app's "probably forgot to check out" flag)
-- is closed by pg_cron at the job's scheduled end, or after the job's scheduled length when the cleaner checked
-- in after that end, never more than 12 h after check-in. auto_closed_at marks the time as estimated, so the
-- timesheet keeps flagging it until the owner corrects it. Closing also frees the cleaner to check in again
-- (one open entry per cleaner). Job status is left alone: the owner decides whether the job was done.

alter table public.time_entries add column auto_closed_at timestamptz;

-- Service-role only, across all orgs. p_now is a parameter so tests can move the clock.
create function public.auto_close_stale_entries(p_now timestamptz default now()) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_count integer;
begin
  update public.time_entries te set
    check_out_at = least(
      case when j.scheduled_end > te.check_in_at then j.scheduled_end
           else te.check_in_at + (j.scheduled_end - j.scheduled_start) end,
      te.check_in_at + interval '12 hours'),
    auto_closed_at = p_now
  from public.jobs j
  where j.id = te.job_id
    and te.check_out_at is null
    and te.check_in_at < p_now - interval '12 hours';
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- Cleaners see that their time was estimated: my_hours() now returns auto_closed_at (body otherwise unchanged;
-- create or replace keeps the cleanops_definer owner and the grants).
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
               'auto_closed_at', e.auto_closed_at,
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

revoke execute on function public.auto_close_stale_entries(timestamptz) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('auto-close-stale-entries', '37 * * * *', 'select public.auto_close_stale_entries()');
  end if;
end $$;
