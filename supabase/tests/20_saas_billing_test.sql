-- SaaS billing (phase 7): trials, org_active() and read-only when a subscription has lapsed.
-- Runs after 19 and reuses the fixture (org A = default org, comped; org B = b0000000-…, cleanerb@test assigned
-- to an org B job). Everything below is rolled back.

\set QUIET on
\o /dev/null
set client_min_messages = warning;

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

create function pg_temp.act_as(p_email text) returns void language plpgsql security definer as $$
begin
  perform set_config('request.jwt.claim.sub',
    coalesce((select id::text from auth.users where email = p_email), ''), false);
end $$;

-- Sets org B's subscription (as postgres) and reports org_active() as org B's owner.
create function pg_temp.b_active(p_status text, p_trial_end timestamptz, p_period_end timestamptz)
returns boolean language plpgsql security definer as $$
declare
  v boolean;
begin
  update public.org_subscriptions set status = p_status, trial_ends_at = p_trial_end, current_period_end = p_period_end
   where org_id = 'b0000000-0000-4000-8000-000000000000';
  perform pg_temp.act_as('ownerb@test');
  v := public.org_active();
  perform pg_temp.act_as('');
  return v;
end $$;

begin;
select pg_temp.act_as('');
create temp table k (key text primary key, v text);
insert into k select 'job_b', j.id::text from public.jobs j
  join public.job_assignments ja on ja.job_id = j.id join public.profiles p on p.id = ja.cleaner_id
 where p.email = 'cleanerb@test' and j.org_id = 'b0000000-0000-4000-8000-000000000000' limit 1;
create function pg_temp.v(p text) returns text language sql security definer as $$ select v from k where key = p $$;
grant execute on function pg_temp.v(text) to authenticated;
set client_min_messages = notice;

-- ───────────────────────── Rows and grants ─────────────────────────

select pg_temp.check((select status = 'comped' from public.org_subscriptions where org_id = public.default_org_id()),
                     'org #1 is comped');
select pg_temp.check(not exists (select 1 from public.organizations o
                                  where not exists (select 1 from public.org_subscriptions s where s.org_id = o.id)),
                     'every business has a subscription row (made by trigger)');
select pg_temp.check((select status = 'trialing' and trial_ends_at between now() + interval '13 days' and now() + interval '15 days'
                        from public.org_subscriptions where org_id = (select id from public.organizations where slug = 'newbie-clean')),
                     'a new business starts a 14-day trial');
select pg_temp.check(not has_function_privilege('anon', 'public.org_active()', 'execute')
                     and not has_function_privilege('authenticated', 'public.set_org_subscription(text, text, text, timestamptz, timestamptz)', 'execute')
                     and not has_function_privilege('authenticated', 'public.set_billing_customer(uuid, text)', 'execute'),
                     'only the service role writes billing state');

-- ───────────────────────── org_active() ─────────────────────────

select pg_temp.check(pg_temp.b_active('trialing', now() + interval '3 days', null), 'in trial: active');
select pg_temp.check(pg_temp.b_active('trialing', now() - interval '3 days', null), 'trial ended 3 days ago: still in grace');
select pg_temp.check(not pg_temp.b_active('trialing', now() - interval '8 days', null), 'trial ended 8 days ago: inactive');
select pg_temp.check(pg_temp.b_active('active', now() - interval '60 days', now() - interval '30 days'),
                     'a paying subscription is active (even if a renewal event is late)');
select pg_temp.check(pg_temp.b_active('canceled', null, now() - interval '2 days'), 'cancelled 2 days ago: still in grace');
select pg_temp.check(not pg_temp.b_active('canceled', null, now() - interval '10 days'), 'cancelled 10 days ago: inactive');
select pg_temp.check(not pg_temp.b_active('past_due', now() - interval '60 days', now() - interval '9 days'),
                     'unpaid past the grace: inactive');

-- ───────────────────────── Read-only while inactive ─────────────────────────

select pg_temp.b_active('canceled', null, now() - interval '30 days');
-- An open time entry for cleanerb, as if they checked in before the lapse.
insert into public.time_entries (org_id, job_id, cleaner_id, check_in_at)
select 'b0000000-0000-4000-8000-000000000000', pg_temp.v('job_b')::uuid, id, now() - interval '1 hour'
  from public.profiles where email = 'cleanerb@test';

set role authenticated;
select pg_temp.act_as('ownerb@test');
select pg_temp.check(exists (select 1 from public.clients) and exists (select 1 from public.jobs),
                     'an inactive business still reads its data');
select pg_temp.expect_error($$insert into public.clients (name) values ('Blocked Co')$$,
                            'an inactive business cannot add rows');
with u as (update public.clients set notes = 'blocked' returning 1)
select pg_temp.check((select count(*) from u) = 0, 'an inactive business cannot change rows');
with d as (delete from public.checklist_templates returning 1)
select pg_temp.check((select count(*) from d) = 0, 'an inactive business cannot delete rows');
select pg_temp.expect_error($$select public.create_invite('later@test', 'cleaner')$$,
                            'write functions are refused too (they run under the same rules)');

select pg_temp.act_as('cleanerb@test');
select pg_temp.check((public.check_out(pg_temp.v('job_b')::uuid, null, null, null, 'phone died', false) ->> 'ok')::boolean,
                     'a cleaner can still check out of an inactive business');
select pg_temp.check(not exists (select 1 from public.time_entries where check_out_at is null),
                     'their time entry is closed');
reset role;

-- ───────────────────────── Service-role writers ─────────────────────────

select pg_temp.act_as('');
set role service_role;
select pg_temp.check(public.set_billing_customer('b0000000-0000-4000-8000-000000000000', 'cus_orgb1') = 'cus_orgb1'
                     and public.set_billing_customer('b0000000-0000-4000-8000-000000000000', 'cus_orgb2') = 'cus_orgb1',
                     'the first Stripe customer sticks');
select pg_temp.check(public.set_org_subscription('cus_orgb1', 'sub_orgb1', 'active', null, now() + interval '30 days'),
                     'a subscription event updates the business');
reset role;
select pg_temp.check((select status = 'active' and stripe_subscription_id = 'sub_orgb1'
                        from public.org_subscriptions where org_id = 'b0000000-0000-4000-8000-000000000000'),
                     'it is stored');
set role authenticated;
select pg_temp.act_as('ownerb@test');
insert into public.clients (name) values ('Paying Again Co');
select pg_temp.check(true, 'writes work again once the subscription is active');
reset role;

select pg_temp.act_as('');
update public.org_subscriptions set stripe_customer_id = 'cus_orga1' where org_id = public.default_org_id();
set role service_role;
select pg_temp.check(not public.set_org_subscription('cus_orga1', 'sub_orga1', 'canceled', null, now() - interval '30 days'),
                     'a comped business is never changed by Stripe events');
reset role;
set role authenticated;
select pg_temp.act_as('owner@test');
select pg_temp.check(public.org_active(), 'so it stays active');
select pg_temp.act_as('');
reset role;

rollback;

\echo 'ALL SAAS BILLING CHECKS PASSED'
