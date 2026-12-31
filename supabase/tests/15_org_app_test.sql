-- Org-aware app support (phase 3): branding, booking-link signup, org_people, org time zone.
-- Runs after 14 and reuses its org B fixture (org B = b0000000-…, slug org-b; org C = c0000000-…, no owner).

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

create function pg_temp.member(p_email text, p_org uuid) returns public.user_role language sql as $$
  select m.role from public.org_members m join public.profiles p on p.id = m.user_id
   where p.email = p_email and m.org_id = p_org
$$;
set client_min_messages = notice;

-- ───────────────────────── Time zone ─────────────────────────

select pg_temp.check(
  not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and prokind = 'f'
                 and pg_get_functiondef(oid) like '%America/Toronto%' and proname <> 'org_timezone'),
  'no function hard-codes America/Toronto any more (org_timezone is the only fallback)');

select pg_temp.act_as('');
update public.organizations set timezone = 'Pacific/Kiritimati' where id = 'b0000000-0000-4000-8000-000000000000';
-- Test 14 generated org B's schedule while the org was still on Toronto time; start over.
delete from public.jobs where org_id = 'b0000000-0000-4000-8000-000000000000' and recurrence_id is not null;
set role authenticated;
select pg_temp.act_as('ownerb@test');
select pg_temp.check(public.org_timezone() = 'Pacific/Kiritimati'
                     and public.toronto_today() = (now() at time zone 'Pacific/Kiritimati')::date,
                     'the org''s "today" uses the org''s time zone');
select public.generate_recurring_jobs(current_date + 21);
select pg_temp.check(
  (select bool_and(to_char(j.scheduled_start at time zone 'Pacific/Kiritimati', 'HH24:MI') = '09:00')
     from public.jobs j where j.recurrence_id is not null) is true
  and exists (select 1 from public.jobs where recurrence_id is not null),
  'recurring jobs are generated at wall-clock time in the org''s zone');
select pg_temp.act_as('owner@test');
select pg_temp.check(public.org_timezone() = 'America/Toronto', 'org A keeps Toronto');

-- ───────────────────────── Branding and settings ─────────────────────────

select pg_temp.act_as('ownerb@test');
select public.update_organization('Org-B-Clean', 'America/Vancouver', '#123456', '#FFCC00', '#0A0A0A',
                                  'b0000000-0000-4000-8000-000000000000/logo.png');
select pg_temp.check(
  (select slug = 'org-b-clean' and timezone = 'America/Vancouver' and brand_primary = '#123456'
          and logo_path = 'b0000000-0000-4000-8000-000000000000/logo.png'
     from public.organizations where id = 'b0000000-0000-4000-8000-000000000000'),
  'the owner sets booking link (lowercased), time zone, colours and logo');
select pg_temp.expect_error($$select public.update_organization('default', 'America/Vancouver', null, null, null, null)$$,
                            'a booking link already used by another org is refused');
select pg_temp.expect_error($$select public.update_organization('org-b-clean', 'Mars/Olympus', null, null, null, null)$$,
                            'an unknown time zone is refused');
select pg_temp.expect_error($$select public.update_organization('org-b-clean', 'America/Vancouver', 'blue', null, null, null)$$,
                            'a colour must be #RRGGBB');
select pg_temp.expect_error(
  $$select public.update_organization('org-b-clean', 'America/Vancouver', null, null, null, '00000000-0000-4000-8000-000000000001/logo.png')$$,
  'a logo path in another org''s folder is refused');
update public.business_settings set business_name = 'Org B Cleaning Ltd' where true;
select pg_temp.check((select name from public.organizations where id = 'b0000000-0000-4000-8000-000000000000') = 'Org B Cleaning Ltd',
                     'renaming the business in Settings renames the org');
select pg_temp.check((select name from public.organizations where id = public.default_org_id()) is null,
                     'org B owner still cannot read org A');

select pg_temp.act_as('owner@test');
select pg_temp.check((select slug from public.organizations where id = public.default_org_id()) = 'default',
                     'org A is untouched by org B''s settings');

select pg_temp.act_as('cleanerb@test');
select pg_temp.expect_error($$select public.update_organization('x-org', 'America/Vancouver', null, null, null, null)$$,
                            'a cleaner cannot change the business');

select pg_temp.act_as('ownerb@test');
begin;
select public.update_organization(slug, timezone, '', '', '', '') from public.organizations where id = public.current_org();
select pg_temp.check((select logo_path is null from public.organizations where id = public.current_org()), 'branding saves without a logo');
rollback;

-- Logos: owner-only writes inside the org's own folder; the bucket is public for reading.
select pg_temp.act_as('ownerb@test');
insert into storage.objects (bucket_id, name) values ('org-assets', 'b0000000-0000-4000-8000-000000000000/logo.png');
select pg_temp.check(true, 'the owner uploads a logo into their org''s folder');
select pg_temp.expect_error($$insert into storage.objects (bucket_id, name) values ('org-assets', '00000000-0000-4000-8000-000000000001/x.png')$$,
                            'an owner cannot write into another org''s logo folder');
select pg_temp.act_as('cleanerb@test');
select pg_temp.expect_error($$insert into storage.objects (bucket_id, name) values ('org-assets', 'b0000000-0000-4000-8000-000000000000/y.png')$$,
                            'a cleaner cannot upload a logo');
-- A file can only be deleted through the Storage API by someone who can see it.
select pg_temp.check((select count(*) from storage.objects where bucket_id = 'org-assets') = 0, 'nor list the logos');
select pg_temp.act_as('owner@test');
select pg_temp.check((select count(*) from storage.objects where bucket_id = 'org-assets') = 0, 'nor can another business''s owner');
select pg_temp.act_as('ownerb@test');
select pg_temp.check((select count(*) from storage.objects where bucket_id = 'org-assets') = 1, 'the owner sees their own logo files, to delete them');

-- ───────────────────────── Booking page ─────────────────────────

reset role;
set role anon;
select pg_temp.check(
  (select name = 'Org B Cleaning Ltd' and brand_primary = '#123456' from public.org_public('ORG-B-CLEAN')),
  'anyone can read an org''s public face by booking link');
select pg_temp.check((select count(*) from public.org_public('nope')) = 0, 'an unknown booking link shows nothing');
select pg_temp.expect_error($$select count(*) from public.org_people$$, 'anon cannot read org_people');
reset role;

-- ───────────────────────── Signup from a booking link ─────────────────────────

select pg_temp.act_as('');
insert into public.clients (org_id, name, email)
  values ('b0000000-0000-4000-8000-000000000000', 'Known B Client', 'known-b@test');
insert into auth.users (email, raw_user_meta_data) values
  ('prospect-b@test', '{"org_slug":"org-b-clean"}'),
  ('known-b@test',    '{"org_slug":"Org-B-Clean"}'),
  ('no-owner@test',   '{"org_slug":"org-c"}'),
  ('typo@test',       '{"org_slug":"no-such-org"}');
select pg_temp.check(pg_temp.member('prospect-b@test', 'b0000000-0000-4000-8000-000000000000') = 'pending'
                     and (select active_org_id from public.profiles where email = 'prospect-b@test')
                         = 'b0000000-0000-4000-8000-000000000000',
                     'signing up from a booking link joins that org as pending');
select pg_temp.check(pg_temp.member('known-b@test', 'b0000000-0000-4000-8000-000000000000') = 'client'
                     and (select profile_id from public.clients where email = 'known-b@test') is not null,
                     'an email the org already has as a client becomes that client');
select pg_temp.check(pg_temp.member('no-owner@test', 'c0000000-0000-4000-8000-000000000000') = 'pending',
                     'the first person into an org without an owner is NOT made owner');
select pg_temp.check(pg_temp.member('typo@test', public.default_org_id()) = 'pending',
                     'an unknown booking link falls back to org #1 as pending');
select pg_temp.check(pg_temp.member('prospect-b@test', public.default_org_id()) is null,
                     'a booking-link signup joins no other org');

-- ───────────────────────── org_people ─────────────────────────

-- dual@test: cleaner in org A, pending in org B (the profile mirror can only hold one of these).
insert into auth.users (email, raw_user_meta_data) values ('dual@test', '{"org_slug":"org-b-clean"}');
insert into public.org_members (org_id, user_id, role)
  select public.default_org_id(), id, 'cleaner' from public.profiles where email = 'dual@test';

set role authenticated;
select pg_temp.act_as('owner@test');
select pg_temp.check((select role from public.org_people where email = 'dual@test') = 'cleaner',
                     'org A owner sees dual@test as their cleaner (role from org A''s membership)');
select pg_temp.check(not exists (select 1 from public.org_people where email like '%b@test'),
                     'org A owner sees no org B people');
select pg_temp.act_as('ownerb@test');
select pg_temp.check((select role from public.org_people where email = 'dual@test') = 'pending',
                     'org B owner sees the same person as pending');
select pg_temp.check((select hourly_rate_cents from public.org_people where email = 'cleanerb@test') = 2500,
                     'org_people carries the org''s pay rate');
select pg_temp.act_as('cleanerb@test');
select pg_temp.check((select count(*) from public.org_people) = 1
                     and (select email from public.org_people) = 'cleanerb@test',
                     'a cleaner sees only themself in org_people');
select pg_temp.act_as('dual@test');
select pg_temp.check(public.my_role() = 'pending', 'dual@test acts in org B (where they signed up)');
select public.switch_org(public.default_org_id());
select pg_temp.check(public.my_role() = 'cleaner', 'after switching to org A they are a cleaner');

select pg_temp.act_as('');
reset role;

\echo 'ALL ORG APP CHECKS PASSED'
