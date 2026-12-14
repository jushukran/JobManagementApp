-- JobOps (phase 8): org #1 keeps its own look as data; starting a business leaves org #1's waiting list.
-- Runs after 20. Everything below is rolled back.

\set QUIET on
\o /dev/null
set client_min_messages = warning;

create function pg_temp.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok   %', p_what;
end $$;

create function pg_temp.act_as(p_email text) returns void language plpgsql security definer as $$
begin
  perform set_config('request.jwt.claim.sub',
    coalesce((select id::text from auth.users where email = p_email), ''), false);
end $$;

create function pg_temp.member(p_email text, p_org uuid) returns public.user_role
language sql security definer as $$
  select m.role from public.org_members m join public.profiles p on p.id = m.user_id
   where p.email = p_email and m.org_id = p_org
$$;
grant execute on function pg_temp.member(text, uuid) to authenticated;

begin;
set client_min_messages = notice;

select pg_temp.check((select brand_primary = '#1D65B9' and brand_accent = '#FFE823' and brand_header = '#0F3664'
                        from public.organizations where id = public.default_org_id()),
                     'org #1 carries the 5 Minutes Away colours as its own branding');

select pg_temp.act_as('');
insert into auth.users (email) values ('starter@test'), ('asker@test');
insert into public.booking_requests (org_id, requester_id)
select public.default_org_id(), id from public.profiles where email = 'asker@test';

set role authenticated;
select pg_temp.act_as('starter@test');
select public.create_organization('Starter Co', 'starter-co', 'America/Toronto', 1300);
select pg_temp.check(pg_temp.member('starter@test', (select id from public.organizations where slug = 'starter-co')) = 'owner'
                     and pg_temp.member('starter@test', public.default_org_id()) is null,
                     'starting a business removes the empty waiting-list entry in org #1');

select pg_temp.act_as('asker@test');
select public.create_organization('Asker Co', 'asker-co', 'America/Toronto', 1300);
select pg_temp.check(pg_temp.member('asker@test', public.default_org_id()) = 'pending',
                     'someone who asked org #1 for a cleaning stays its prospect');

select pg_temp.act_as('chat-c1@test');
select public.create_organization('Side Hustle', 'side-hustle', 'America/Toronto', 1300);
select pg_temp.check(pg_temp.member('chat-c1@test', public.default_org_id()) = 'cleaner',
                     'a cleaner of org #1 who starts a business stays org #1''s cleaner');
select pg_temp.act_as('');
reset role;

rollback;

\echo 'ALL JOBOPS CHECKS PASSED'
