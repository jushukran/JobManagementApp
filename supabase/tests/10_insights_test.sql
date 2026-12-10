-- Insights: known numbers in a fixed past week (2025-03-03 .. 2025-03-10), owner-only access.
-- Runs after 09 in the same database; the fixed dates keep other tests' data out of the period.

\set QUIET on
\o /dev/null
set client_min_messages = warning;

create function pg_temp.act_as(p_email text) returns void language plpgsql security definer as $$
begin
  perform set_config('request.jwt.claim.sub',
    coalesce((select id::text from auth.users where email = p_email), ''), false);
end $$;

create function pg_temp.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok   %', p_what;
end $$;

create function pg_temp.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
declare
  v_msg text;
begin
  begin
    execute p_sql;
  exception when others then
    v_msg := sqlerrm;
  end;
  if v_msg is null then raise exception 'FAIL: % (no error raised)', p_what; end if;
  raise notice 'ok   % (%)', p_what, v_msg;
end $$;
set client_min_messages = notice;

-- ── Setup (as the database owner; times are Toronto local) ──
insert into auth.users (email, raw_user_meta_data) values ('ins-cleaner@test', '{"full_name":"Iris Insight"}');
select pg_temp.act_as('owner@test');
update profiles set role = 'cleaner', hourly_rate_cents = 2000 where email = 'ins-cleaner@test';
insert into clients (name, created_at) values ('Insight Co', '2025-03-04 12:00-05');
insert into properties (client_id, label, address) select id, 'HQ', '7 Metric Way' from clients where name = 'Insight Co';
insert into jobs (property_id, title, status, price_cents, scheduled_start, scheduled_end) values
  ((select id from properties where address = '7 Metric Way'), 'A', 'completed', 10000, '2025-03-04 09:00-05', '2025-03-04 11:00-05'),
  ((select id from properties where address = '7 Metric Way'), 'B', 'completed', 5000,  '2025-03-05 09:00-05', '2025-03-05 10:00-05'),
  ((select id from properties where address = '7 Metric Way'), 'C', 'cancelled', 8000,  '2025-03-06 09:00-05', '2025-03-06 10:00-05');
insert into time_entries (job_id, cleaner_id, check_in_at, check_out_at)
  select j.id, (select id from profiles where email = 'ins-cleaner@test'), v.i::timestamptz, v.o::timestamptz
    from (values ('A', '2025-03-04 09:00-05', '2025-03-04 11:00-05'),   -- on time, 120 min (booked 120)
                 ('B', '2025-03-05 09:20-05', '2025-03-05 10:50-05'))   -- 20 min late, 90 min (booked 60)
         as v(t, i, o)
    join jobs j on j.title = v.t and j.price_cents in (10000, 5000);
insert into invoices (client_id, status, issue_date, due_date, tax_rate_bp, subtotal_cents, tax_cents, total_cents, paid_cents)
  select id, 'sent', '2025-03-05', '2025-03-19', 1300, 10000, 1300, 11300, 5000 from clients where name = 'Insight Co';
insert into payments (invoice_id, amount_cents, method, paid_on)
  select id, 5000, 'etransfer', '2025-03-06' from invoices where client_id = (select id from clients where name = 'Insight Co');
insert into job_issues (job_id, reported_by, kind, created_at)
  select j.id, (select id from profiles where email = 'ins-cleaner@test'), 'supplies', '2025-03-05 10:00-05'
    from jobs j where j.title = 'B' and j.price_cents = 5000;

-- ── Access ──
set role authenticated;
select pg_temp.act_as('fg-cleaner@test');
select pg_temp.expect_error($q$select owner_insights('2025-03-03', '2025-03-10')$q$, 'cleaners cannot read insights');
select pg_temp.expect_error($q$select insights_core('2025-03-03', '2025-03-10')$q$, 'the helper is not callable directly');
select pg_temp.act_as('owner@test');
select pg_temp.expect_error($q$select owner_insights('2025-03-10', '2025-03-03')$q$, 'backwards period refused');

-- ── Numbers ──
select set_config('t.i', owner_insights('2025-03-03', '2025-03-10')::text, false);
create function pg_temp.i(p_path text[]) returns text language sql as $$
  select current_setting('t.i')::jsonb #>> p_path
$$;
select pg_temp.check(pg_temp.i('{current,invoiced_cents}') = '11300', 'invoiced in period');
select pg_temp.check(pg_temp.i('{current,collected_cents}') = '5000', 'collected in period');
select pg_temp.check(pg_temp.i('{current,revenue_done_cents}') = '15000', 'revenue from completed jobs (cancelled excluded)');
select pg_temp.check(pg_temp.i('{current,jobs_done}') = '2', 'two jobs done');
select pg_temp.check(pg_temp.i('{current,minutes}') = '210', 'minutes worked');
select pg_temp.check(pg_temp.i('{previous,revenue_done_cents}') = '0' and pg_temp.i('{previous,minutes}') = '0',
                     'previous week is empty');
select pg_temp.check(pg_temp.i('{jobs,cancelled}') = '1' and pg_temp.i('{jobs,done}') = '2', 'done and cancelled counts');
select pg_temp.check(pg_temp.i('{labour,cost_cents}') = '7000', 'labour cost = 210 min × $20/h');
select pg_temp.check(pg_temp.i('{timing,late_starts}') = '1' and pg_temp.i('{timing,measured}') = '2', 'one late start of two');
select pg_temp.check(pg_temp.i('{timing,avg_overrun_min}') = '15', 'average overrun (0 and +30) = 15 min');
select pg_temp.check((current_setting('t.i')::jsonb -> 'cleaners' -> 0 ->> 'name') = 'Iris Insight'
                     and (current_setting('t.i')::jsonb -> 'cleaners' -> 0 ->> 'minutes') = '210'
                     and (current_setting('t.i')::jsonb -> 'cleaners' -> 0 ->> 'late') = '1'
                     and (current_setting('t.i')::jsonb -> 'cleaners' -> 0 ->> 'no_gps') = '2'
                     and (current_setting('t.i')::jsonb -> 'cleaners' -> 0 ->> 'issues') = '1', 'per-cleaner row');
select pg_temp.check(pg_temp.i('{growth,new_clients}') = '1', 'one new client');
select pg_temp.check(pg_temp.i('{problems,supplies}') = '1', 'problems by kind');
select pg_temp.check((current_setting('t.i')::jsonb -> 'top_clients' -> 0 ->> 'name') = 'Insight Co', 'top client');
select pg_temp.check((select (current_setting('t.i')::jsonb -> 'weekly' -> 0 ->> 'revenue_cents')) = '15000', 'weekly revenue');
select pg_temp.check((pg_temp.i('{outstanding_cents}'))::bigint >= 6300, 'outstanding includes this invoice''s balance');

reset role;
\echo 'ALL INSIGHTS CHECKS PASSED'
