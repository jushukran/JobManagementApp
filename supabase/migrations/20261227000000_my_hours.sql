-- Cleaner records: "My hours" with a pay estimate, and the org's pay period.
--
--  * business_settings.pay_period ('weekly' | 'biweekly') + pay_period_anchor (the first day of any one period).
--    Owner edits it in Settings (existing owner_update policy); members read it (existing members_read).
--  * my_hours(p_from, p_to): the caller's own time in their current org, dates local to the org's time zone (same
--    rule as payable_entries). Minutes per entry are rounded like preview_pay; pay is pay_for() once over the
--    period, never per line. Owned by cleanops_definer, so org_scope keeps it inside current_org().

alter table public.business_settings
  add column pay_period text not null default 'biweekly' check (pay_period in ('weekly', 'biweekly')),
  add column pay_period_anchor date not null default date '2026-01-05';

create function public.my_hours(p_from date, p_to date) returns jsonb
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

alter function public.my_hours(date, date) owner to cleanops_definer;
revoke execute on function public.my_hours(date, date) from public, anon;
grant  execute on function public.my_hours(date, date) to authenticated;
