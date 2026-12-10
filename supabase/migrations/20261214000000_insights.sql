-- Insights for the owner: money, jobs, labour, timing, cleaners, growth and problems for a date range
-- (Toronto calendar dates, p_to exclusive), plus the same headline numbers for the previous equal-length
-- period. Read-only and owner-only; computed from existing tables.

create function public.insights_core(p_from date, p_to date) returns jsonb
language sql stable security definer set search_path = public as $$
  with
  jobs_p as (
    select j.* from public.jobs j
     where (j.scheduled_start at time zone 'America/Toronto')::date >= p_from
       and (j.scheduled_start at time zone 'America/Toronto')::date <  p_to
  ),
  done as (select * from jobs_p where status = 'completed'),
  entries_p as (
    select te.*, extract(epoch from te.check_out_at - te.check_in_at) / 60.0 as minutes
      from public.time_entries te
     where te.check_out_at is not null
       and (te.check_in_at at time zone 'America/Toronto')::date >= p_from
       and (te.check_in_at at time zone 'America/Toronto')::date <  p_to
  )
  select jsonb_build_object(
    'invoiced_cents', (select coalesce(sum(total_cents), 0) from public.invoices
                        where status in ('sent', 'paid') and issue_date >= p_from and issue_date < p_to),
    'collected_cents', (select coalesce(sum(amount_cents), 0) from public.payments
                         where paid_on >= p_from and paid_on < p_to),
    'revenue_done_cents', (select coalesce(sum(price_cents), 0) from done),
    'jobs_done', (select count(*) from done),
    'minutes', (select coalesce(round(sum(minutes)), 0) from entries_p)
  )
$$;

create function public.owner_insights(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_days integer := p_to - p_from;
  v_result jsonb;
begin
  if not public.is_owner() then
    raise exception 'owner only';
  end if;
  if v_days <= 0 or v_days > 400 then
    raise exception 'choose a period between 1 and 400 days';
  end if;

  with
  jobs_p as (
    select j.* from public.jobs j
     where (j.scheduled_start at time zone 'America/Toronto')::date >= p_from
       and (j.scheduled_start at time zone 'America/Toronto')::date <  p_to
  ),
  done as (select * from jobs_p where status = 'completed'),
  entries_p as (
    select te.*, extract(epoch from te.check_out_at - te.check_in_at) / 60.0 as minutes,
           j.scheduled_start
      from public.time_entries te join public.jobs j on j.id = te.job_id
     where te.check_out_at is not null
       and (te.check_in_at at time zone 'America/Toronto')::date >= p_from
       and (te.check_in_at at time zone 'America/Toronto')::date <  p_to
  ),
  done_entries as (select e.* from entries_p e join done d on d.id = e.job_id),
  done_timing as (
    select d.id,
           min(e.check_in_at) > d.scheduled_start + interval '10 minutes' as late,
           extract(epoch from max(e.check_out_at) - min(e.check_in_at)) / 60.0
             - extract(epoch from d.scheduled_end - d.scheduled_start) / 60.0 as overrun
      from done d join done_entries e on e.job_id = d.id
     group by d.id, d.scheduled_start, d.scheduled_end
  ),
  labour as (
    select coalesce(sum(e.minutes * coalesce(pr.hourly_rate_cents, 0) / 60.0), 0) as cost_cents,
           coalesce(sum(e.minutes), 0) as minutes,
           count(*) filter (where pr.hourly_rate_cents is null) as missing_rate
      from done_entries e join public.profiles pr on pr.id = e.cleaner_id
  ),
  issues_p as (
    select * from public.job_issues
     where (created_at at time zone 'America/Toronto')::date >= p_from
       and (created_at at time zone 'America/Toronto')::date <  p_to
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'current', public.insights_core(p_from, p_to),
    'previous', public.insights_core(p_from - v_days, p_from),
    'outstanding_cents', (select coalesce(sum(total_cents - paid_cents), 0) from public.invoices where status = 'sent'),
    'overdue_cents', (select coalesce(sum(total_cents - paid_cents), 0) from public.invoices
                       where status = 'sent' and due_date < public.toronto_today()),
    'top_clients', coalesce((
      select jsonb_agg(t order by t.cents desc) from (
        select c.name, sum(i.total_cents) as cents
          from public.invoices i join public.clients c on c.id = i.client_id
         where i.status in ('sent', 'paid') and i.issue_date >= p_from and i.issue_date < p_to
         group by c.id, c.name order by 2 desc limit 5) t), '[]'::jsonb),
    'jobs', jsonb_build_object(
      'done', (select count(*) from done),
      'cancelled', (select count(*) from jobs_p where status = 'cancelled'),
      'open', (select count(*) from jobs_p where status in ('scheduled', 'in_progress')),
      'unpriced_done', (select count(*) from done where price_cents is null),
      'recurring', (select count(*) from jobs_p where status <> 'cancelled' and recurrence_id is not null),
      'not_cancelled', (select count(*) from jobs_p where status <> 'cancelled')),
    'labour', jsonb_build_object(
      'cost_cents', (select round(cost_cents) from labour),
      'done_minutes', (select round(minutes) from labour),
      'missing_rate_entries', (select missing_rate from labour)),
    'timing', jsonb_build_object(
      'measured', (select count(*) from done_timing),
      'late_starts', (select count(*) from done_timing where late),
      'avg_overrun_min', (select round(avg(overrun)) from done_timing)),
    'cleaners', coalesce((
      select jsonb_agg(c order by c.minutes desc) from (
        select coalesce(nullif(trim(pr.full_name), ''), pr.email) as name,
               round(sum(e.minutes)) as minutes,
               count(distinct e.job_id) as jobs,
               count(*) filter (where e.check_in_at > e.scheduled_start + interval '10 minutes') as late,
               count(*) filter (where e.check_in_lat is null) as no_gps,
               count(*) filter (where e.check_in_within = false) as outside,
               (select count(*) from issues_p ip where ip.reported_by = pr.id) as issues
          from entries_p e join public.profiles pr on pr.id = e.cleaner_id
         group by pr.id, pr.full_name, pr.email) c), '[]'::jsonb),
    'growth', jsonb_build_object(
      'new_clients', (select count(*) from public.clients
                       where (created_at at time zone 'America/Toronto')::date >= p_from
                         and (created_at at time zone 'America/Toronto')::date <  p_to),
      'requests', (select count(*) from public.booking_requests
                    where kind = 'booking'
                      and (created_at at time zone 'America/Toronto')::date >= p_from
                      and (created_at at time zone 'America/Toronto')::date <  p_to),
      'requests_booked', (select count(*) from public.booking_requests
                           where kind = 'booking' and status = 'scheduled'
                             and (created_at at time zone 'America/Toronto')::date >= p_from
                             and (created_at at time zone 'America/Toronto')::date <  p_to),
      'requests_quoted', (select count(*) from public.booking_requests
                           where kind = 'booking' and status = 'quoted'
                             and (created_at at time zone 'America/Toronto')::date >= p_from
                             and (created_at at time zone 'America/Toronto')::date <  p_to)),
    'problems', coalesce((select jsonb_object_agg(kind, n) from
                           (select kind, count(*) as n from issues_p group by kind) k), '{}'::jsonb),
    'weekly', coalesce((
      select jsonb_agg(w order by w.week) from (
        select date_trunc('week', (d.scheduled_start at time zone 'America/Toronto'))::date as week,
               coalesce(sum(d.price_cents), 0) as revenue_cents,
               count(*) as jobs
          from done d group by 1) w), '[]'::jsonb)
  ) into v_result;
  return v_result;
end $$;

revoke execute on function public.insights_core(date, date) from public, anon, authenticated;
revoke execute on function public.owner_insights(date, date) from public, anon;
grant  execute on function public.owner_insights(date, date) to authenticated;
