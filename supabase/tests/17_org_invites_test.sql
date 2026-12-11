-- New businesses and invites (phase 4): create_organization, org_invites, accept_invite, join_org, signup.
-- Runs after 15 and reuses its fixture (org B = b0000000-…, slug org-b-clean; org C = c0000000-…).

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

create function pg_temp.member(p_email text, p_org uuid) returns public.user_role
language sql security definer as $$
  select m.role from public.org_members m join public.profiles p on p.id = m.user_id
   where p.email = p_email and m.org_id = p_org
$$;

create function pg_temp.org(p_slug text) returns uuid language sql security definer as $$
  select id from public.organizations where slug = p_slug
$$;
grant execute on function pg_temp.member(text, uuid), pg_temp.org(text) to authenticated;
set client_min_messages = notice;

-- ───────────────────────── Grants ─────────────────────────

select pg_temp.check(not has_function_privilege('anon', 'public.create_organization(text, text, text, integer)', 'execute')
                     and not has_function_privilege('anon', 'public.accept_invite(uuid)', 'execute')
                     and not has_function_privilege('anon', 'public.join_org(text)', 'execute'),
                     'anon cannot create a business, accept an invite or join one');
select pg_temp.check(not has_function_privilege('authenticated', 'public.join_member(uuid, uuid, public.user_role, uuid)', 'execute')
                     and not has_function_privilege('authenticated', 'public.caller_email()', 'execute'),
                     'internal membership helpers are not callable from the API');

-- ───────────────────────── Create a business ─────────────────────────

select pg_temp.act_as('');
insert into auth.users (email) values ('newbie@test');
select pg_temp.check(pg_temp.member('newbie@test', public.default_org_id()) = 'pending',
                     'a plain signup without invites still lands in org #1 as pending');

set role authenticated;
select pg_temp.act_as('newbie@test');
select public.create_organization('  Newbie Clean ', 'Newbie-Clean', 'America/Vancouver', 500);
select pg_temp.check(pg_temp.member('newbie@test', pg_temp.org('newbie-clean')) = 'owner'
                     and public.current_org() = pg_temp.org('newbie-clean') and public.my_role() = 'owner',
                     'the creator owns the new business and acts in it');
select pg_temp.check((select name = 'Newbie Clean' and timezone = 'America/Vancouver'
                        from public.organizations where id = pg_temp.org('newbie-clean')),
                     'name is trimmed, slug lower-cased, time zone kept');
select pg_temp.check((select count(*) = 1 and bool_and(tax_rate_bp = 500 and business_name = 'Newbie Clean')
                        from public.business_settings),
                     'the new business has its own settings row (and sees no other)');
select pg_temp.check(not exists (select 1 from public.jobs) and not exists (select 1 from public.clients)
                     and not exists (select 1 from public.org_people where email <> 'newbie@test'),
                     'the new business starts empty: no jobs, clients or other people');
insert into public.checklist_templates (name) values ('Standard clean');
select pg_temp.check((select org_id from public.checklist_templates where name = 'Standard clean')
                     = pg_temp.org('newbie-clean'),
                     'the owner''s first checklist lands in the new business');
select pg_temp.expect_error($$select public.create_organization('Second Co', 'second-co', 'America/Toronto', 1300)$$,
                            'one new business per creator per hour');

select pg_temp.act_as('ownerb@test');
select pg_temp.expect_error($$select public.create_organization('Copy', 'newbie-clean', 'America/Toronto', 1300)$$,
                            'a taken booking link is refused');
select pg_temp.expect_error($$select public.create_organization('Bad', '-bad link', 'America/Toronto', 1300)$$,
                            'a malformed booking link is refused');
select pg_temp.expect_error($$select public.create_organization('Bad', 'bad-zone', 'Mars/Olympus', 1300)$$,
                            'an unknown time zone is refused');
select pg_temp.expect_error($$select public.create_organization('Bad', 'bad-tax', 'America/Toronto', 10001)$$,
                            'a tax rate over 100 % is refused');
select pg_temp.check(public.current_org() = 'b0000000-0000-4000-8000-000000000000',
                     'refused attempts leave the caller in their business');
select pg_temp.act_as('');
select pg_temp.expect_error($$select public.create_organization('Ghost', 'ghost-co', 'America/Toronto', 1300)$$,
                            'a caller without a session cannot create a business');
reset role;

-- ───────────────────────── Invites (owner side) ─────────────────────────

select pg_temp.act_as('');
insert into public.clients (org_id, name, email) values
  ('b0000000-0000-4000-8000-000000000000', 'Invited Client', 'inv-client@test'),
  ('b0000000-0000-4000-8000-000000000000', 'Other Client', 'other-client@test');

set role authenticated;
select pg_temp.act_as('ownerb@test');
select public.create_invite('Inv-Cleaner@test', 'cleaner');
select pg_temp.check((select count(*) = 1 and bool_and(email = 'inv-cleaner@test' and org_id = public.current_org())
                        from public.org_invites where email = 'inv-cleaner@test'),
                     'the owner invites a cleaner (email stored lower-case, in the owner''s org)');
select public.create_invite('inv-cleaner@test', 'cleaner');
select pg_temp.check((select count(*) from public.org_invites where email = 'inv-cleaner@test' and accepted_at is null) = 1,
                     'inviting the same email again replaces the open invite');
select public.create_invite('inv-client@test', 'client', (select id from public.clients where email = 'inv-client@test'));
select pg_temp.expect_error($$select public.create_invite('x@test', 'client')$$,
                            'a client invite needs the client row');
select pg_temp.expect_error(
  $$select public.create_invite('clientb@test', 'client', (select id from public.clients where profile_id is not null limit 1))$$,
  'a client that already has a login cannot be invited');
select pg_temp.expect_error(
  format('select public.create_invite(%L, %L, %L)', 'a-client@test', 'client',
         (select id from public.clients where org_id = public.default_org_id() limit 1)),
  'a client from another business cannot be invited (not found under RLS)');
select pg_temp.expect_error($$select public.create_invite('cleanerb@test', 'cleaner')$$,
                            'someone already on the team cannot be invited');
select pg_temp.expect_error($$select public.create_invite('boss@test', 'owner')$$,
                            'nobody can be invited as owner');

select pg_temp.act_as('cleanerb@test');
select pg_temp.expect_error($$select public.create_invite('friend@test', 'cleaner')$$,
                            'a cleaner cannot invite people');
select pg_temp.check(not exists (select 1 from public.org_invites), 'a cleaner cannot read invites');

select pg_temp.act_as('owner@test');
select pg_temp.check(not exists (select 1 from public.org_invites where org_id <> public.default_org_id()),
                     'org A''s owner sees no org B invites');
create temp table b_invites as select id from public.org_invites where false;
reset role;
insert into b_invites select id from public.org_invites where org_id = 'b0000000-0000-4000-8000-000000000000';
grant select on b_invites to authenticated;
set role authenticated;
select public.revoke_invite(id) from b_invites;
reset role;
select pg_temp.check((select count(*) from public.org_invites i join b_invites b using (id)) = (select count(*) from b_invites)
                     and (select count(*) from b_invites) >= 2,
                     'org A''s owner cannot cancel org B''s invites');

-- ───────────────────────── Signing up with an invited email ─────────────────────────

select pg_temp.act_as('');
insert into public.org_invites (org_id, email, role) values ('b0000000-0000-4000-8000-000000000000', 'slugwins@test', 'cleaner');
insert into auth.users (email) values ('inv-cleaner@test'), ('inv-client@test');
insert into auth.users (email, raw_user_meta_data) values ('slugwins@test', '{"org_slug":"newbie-clean"}');

select pg_temp.check(pg_temp.member('inv-cleaner@test', 'b0000000-0000-4000-8000-000000000000') = 'cleaner'
                     and pg_temp.member('inv-cleaner@test', public.default_org_id()) is null
                     and (select active_org_id from public.profiles where email = 'inv-cleaner@test')
                         = 'b0000000-0000-4000-8000-000000000000',
                     'an invited cleaner who signs up joins the inviting business only, as cleaner');
select pg_temp.check(pg_temp.member('inv-client@test', 'b0000000-0000-4000-8000-000000000000') = 'client'
                     and (select profile_id from public.clients where email = 'inv-client@test')
                         = (select id from public.profiles where email = 'inv-client@test'),
                     'an invited client who signs up becomes that client (row linked)');
select pg_temp.check(not exists (select 1 from public.org_invites
                                  where email in ('inv-cleaner@test', 'inv-client@test') and accepted_at is null),
                     'the used invites are marked accepted');
select pg_temp.check(pg_temp.member('slugwins@test', pg_temp.org('newbie-clean')) = 'pending'
                     and pg_temp.member('slugwins@test', 'b0000000-0000-4000-8000-000000000000') is null
                     and exists (select 1 from public.org_invites where email = 'slugwins@test' and accepted_at is null),
                     'a booking link wins over an invite; the invite stays open to accept later');

-- ───────────────────────── Accepting in the app ─────────────────────────

set role authenticated;
select pg_temp.act_as('ownerb@test');
select public.create_invite('newbie@test', 'cleaner');
select public.create_invite('prospect-b@test', 'cleaner');
select public.create_invite('typo@test', 'cleaner');

select pg_temp.act_as('newbie@test');
select pg_temp.check((select count(*) = 1 and bool_and(org_id = 'b0000000-0000-4000-8000-000000000000' and role = 'cleaner')
                        from public.my_invites()),
                     'the invitee sees their invite with the business and role');
select pg_temp.act_as('dual@test');
select pg_temp.check(not exists (select 1 from public.my_invites()), 'nobody else sees it');
select pg_temp.expect_error(
  format('select public.accept_invite(%L)', (select id from public.org_invites where email = 'newbie@test')),
  'another user cannot accept someone else''s invite');

select pg_temp.act_as('newbie@test');
select public.accept_invite((select i.id from public.my_invites() i));
select pg_temp.check(pg_temp.member('newbie@test', 'b0000000-0000-4000-8000-000000000000') = 'cleaner'
                     and pg_temp.member('newbie@test', pg_temp.org('newbie-clean')) = 'owner'
                     and public.current_org() = 'b0000000-0000-4000-8000-000000000000' and public.my_role() = 'cleaner',
                     'accepting adds the membership, keeps the other one, and switches to the business');
select pg_temp.check(not exists (select 1 from public.my_invites()), 'an accepted invite disappears');
reset role;
select pg_temp.act_as('');
select pg_temp.check((select accepted_at is not null from public.org_invites where email = 'newbie@test'),
                     'the invite is marked accepted');
set role authenticated;
select pg_temp.act_as('newbie@test');
select pg_temp.expect_error(
  format('select public.accept_invite(%L)', (select id from public.org_invites where email = 'newbie@test')),
  'an invite cannot be used twice');

select pg_temp.act_as('prospect-b@test');
select public.accept_invite((select i.id from public.my_invites() i));
select pg_temp.check(pg_temp.member('prospect-b@test', 'b0000000-0000-4000-8000-000000000000') = 'cleaner',
                     'a prospect of the business is raised to the invited role');

reset role;
select pg_temp.act_as('');
insert into public.clients (org_id, name, email)
  values ('b0000000-0000-4000-8000-000000000000', 'Existing User Client', 'no-owner@test');
set role authenticated;
select pg_temp.act_as('ownerb@test');
select public.create_invite('no-owner@test', 'client', (select id from public.clients where email = 'no-owner@test'));
select pg_temp.act_as('no-owner@test');
select public.accept_invite((select i.id from public.my_invites() i));
select pg_temp.check(public.my_role() = 'client'
                     and (select profile_id from public.clients where email = 'no-owner@test')
                         = (select id from public.profiles where email = 'no-owner@test'),
                     'an existing user accepting a client invite becomes that client (row linked)');

reset role;
select pg_temp.act_as('');
update public.org_invites set expires_at = now() - interval '1 minute' where email = 'typo@test';
set role authenticated;
select pg_temp.act_as('typo@test');
select pg_temp.check(not exists (select 1 from public.my_invites()), 'an expired invite is not shown');
select pg_temp.expect_error(
  format('select public.accept_invite(%L)', (select id from public.org_invites where email = 'typo@test')),
  'an expired invite cannot be accepted');

-- ───────────────────────── Joining from a booking link while signed in ─────────────────────────

select public.join_org('NEWBIE-CLEAN');
select pg_temp.check(pg_temp.member('typo@test', pg_temp.org('newbie-clean')) = 'pending'
                     and public.current_org() = pg_temp.org('newbie-clean')
                     and pg_temp.member('typo@test', public.default_org_id()) = 'pending',
                     'a signed-in user joins another business from its link as a prospect');
select public.join_org('newbie-clean');
select pg_temp.check(public.my_role() = 'pending', 'joining again changes nothing');
select pg_temp.expect_error($$select public.join_org('no-such-business')$$, 'an unknown booking link is refused');

reset role;
select pg_temp.act_as('');
insert into public.clients (org_id, name, email) values (pg_temp.org('newbie-clean'), 'Dual As Client', 'dual@test');
set role authenticated;
select pg_temp.act_as('dual@test');
select public.join_org('newbie-clean');
select pg_temp.check(public.my_role() = 'client'
                     and (select profile_id from public.clients where email = 'dual@test')
                         = (select id from public.profiles where email = 'dual@test'),
                     'joining a business that has you as an unlinked client makes you that client');

select pg_temp.act_as('cleanerb@test');
select public.join_org('org-b-clean');
select pg_temp.check(public.my_role() = 'cleaner', 'a member using their own business''s link keeps their role');

select pg_temp.act_as('');
reset role;

\echo 'ALL ORG INVITE CHECKS PASSED'
