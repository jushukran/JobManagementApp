-- Recurring jobs extend themselves: a daily pg_cron run fills every active schedule p_weeks (8) ahead, the same
-- horizon as the owner's "Fill next 8 weeks", so schedules no longer stop when nobody taps it.
--
--  * extend_recurring_jobs() is the cross-org twin of generate_recurring_jobs (owner, current org): same
--    occurrence rule, same idempotency (unique recurrence_id + occurrence_date), so either can run first.
--    Keep the two occurrence CTEs identical; 26_recurring_cron_test.sql checks the owner run adds nothing after it.
--  * There is no current org here, so every insert sets org_id (the column default would say org #1), times use
--    each org's own time zone, and lapsed orgs (same rule as org_active()) are skipped.
--  * Default cleaners are assigned only while they are active members of the org (the composite FK would reject
--    a former member and fail the run); the job is still created, unassigned.
--  * One org's failure is logged as a warning and the others still run.

create function public.extend_recurring_jobs(p_weeks integer default 8, p_now timestamptz default now())
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_org   record;
  v_count integer;
  v_total integer := 0;
begin
  for v_org in
    select o.id, public.org_timezone(o.id) as tz
      from public.organizations o
      join public.org_subscriptions s on s.org_id = o.id
     where (s.status in ('comped', 'active')
            or greatest(coalesce(s.trial_ends_at, '-infinity'), coalesce(s.current_period_end, '-infinity'))
               + interval '7 days' > p_now)
       and exists (select 1 from public.recurrences r where r.org_id = o.id and r.active)
  loop
    begin
      with occurrences as (
        select r.*, g.d::date as occ
          from public.recurrences r
          cross join lateral generate_series(
            greatest(r.start_date, (p_now at time zone v_org.tz)::date)::timestamp,
            least(coalesce(r.end_date, (p_now at time zone v_org.tz)::date + p_weeks * 7),
                  (p_now at time zone v_org.tz)::date + p_weeks * 7)::timestamp,
            interval '1 day'
          ) as g(d)
         where r.org_id = v_org.id
           and r.active
           and case r.freq
                 when 'weekly'   then extract(dow from g.d::date) = r.weekday
                 -- matching weekdays are exactly 7 days apart, so this alternates 0,1,0,1… from start_date
                 when 'biweekly' then extract(dow from g.d::date) = r.weekday
                                      and (floor((g.d::date - r.start_date) / 7.0)::int % 2) = 0
                 when 'monthly'  then extract(day from g.d::date) = r.day_of_month
               end
      ),
      inserted as (
        insert into public.jobs (org_id, property_id, title, scheduled_start, scheduled_end, recurrence_id,
                                 occurrence_date, price_cents, cleaners_needed)
        select v_org.id,
               property_id,
               title,
               (occ + start_time) at time zone v_org.tz,
               (occ + start_time) at time zone v_org.tz + make_interval(mins => duration_min),
               id,
               occ,
               price_cents,
               cleaners_needed
          from occurrences
        on conflict (recurrence_id, occurrence_date) where recurrence_id is not null do nothing
        returning id, recurrence_id
      ),
      assigned as (
        insert into public.job_assignments (org_id, job_id, cleaner_id)
        select v_org.id, i.id, c.cleaner_id
          from inserted i
          join public.recurrences r on r.id = i.recurrence_id
          cross join lateral (values (r.default_cleaner_id), (r.buddy_cleaner_id)) as c(cleaner_id)
          join public.org_members m on m.org_id = v_org.id and m.user_id = c.cleaner_id and m.deactivated_at is null
        returning job_id
      ),
      checklisted as (
        insert into public.job_checklist_items (org_id, job_id, position, label)
        select v_org.id, i.id, t.position, t.label
          from inserted i
          join public.recurrences r on r.id = i.recurrence_id
          join public.checklist_template_items t on t.template_id = r.checklist_template_id
        returning job_id
      )
      select count(*) into v_count from inserted;
      v_total := v_total + v_count;
    exception when others then
      raise warning 'extend_recurring_jobs: org % skipped: % (%)', v_org.id, sqlerrm, sqlstate;
    end;
  end loop;
  return v_total;
end $$;

revoke execute on function public.extend_recurring_jobs(integer, timestamptz)
  from public, anon, authenticated, cleanops_definer;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('extend-recurring-jobs', '23 6 * * *', 'select public.extend_recurring_jobs()');
  end if;
end $$;
