-- Access log: who did something sensitive in a business, and when. Its owners read it under Sign-in and security.
--
--  * Append-only: no API role may insert, change or delete (service_role included), and a trigger refuses it to everyone
--    else. Rows go only with their business.
--  * No names, emails, amounts, clients or addresses: only ids and roles. The app looks a name up while the person is still
--    in the business, so deleting an account also takes the name out of the log.
--  * Password, email and two-step changes are written for OWNERS only. An owner can't see those of a cleaner or client
--    anywhere else, so the log doesn't tell either.
--  * People waiting for access (`pending`) are left out: anyone can sign up and be one.
--  * Written by the database itself.
--  * Supabase doesn't allow a trigger on auth.mfa_factors, so sync_two_step() compares with the last entry instead. The app
--    calls it after a change and at each start.

create table public.access_log (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.organizations (id) on delete cascade,
  at            timestamptz not null default clock_timestamp(),
  -- No foreign keys: the entry outlives the person. actor null = not known (a sign-in change, or done outside the app).
  actor_id      uuid,
  action        text not null check (action in ('two_step_on', 'two_step_off', 'password_changed', 'email_changed', 'invite_sent',
                                                'member_joined', 'role_changed', 'member_removed', 'account_deleted')),
  subject_id    uuid,
  subject_role  public.user_role
);
create index access_log_org_at_idx on public.access_log (org_id, at desc);
alter table public.access_log enable row level security;
create policy org_scope on public.access_log as restrictive for all to authenticated
  using (org_id = (select public.current_org())) with check (org_id = (select public.current_org()));
create policy owner_read on public.access_log for select to authenticated using ((select public.is_owner()));
create policy definer_read on public.access_log for select to cleanops_definer using (true);
revoke all on public.access_log from public, anon, authenticated, cleanops_definer, service_role;
grant select on public.access_log to anon, authenticated, service_role;   -- RLS shows anon nothing

create function public.guard_access_log() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- The business itself is being deleted.
  if tg_op = 'DELETE' and not exists (select 1 from public.organizations where id = old.org_id) then return old; end if;
  raise exception 'the access log can''t be changed';
end $$;
create trigger guard_access_log before update or delete on public.access_log
  for each row execute function public.guard_access_log();
create trigger guard_access_log_truncate before truncate on public.access_log
  for each statement execute function public.guard_access_log();

-- Two-step sign-in, from the real state and not from what the app says. False = nobody is signed in (or the code is owed).
create function public.sync_two_step() returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := public.caller_id();
  v_on  boolean;
begin
  if v_uid is null then return false; end if;
  perform pg_advisory_xact_lock(hashtext('two_step:' || v_uid));
  v_on := exists (select 1 from auth.mfa_factors where user_id = v_uid and status = 'verified');
  insert into public.access_log (org_id, actor_id, action, subject_id, subject_role)
  select m.org_id, v_uid, case when v_on then 'two_step_on' else 'two_step_off' end, v_uid, m.role
    from public.org_members m
   where m.user_id = v_uid and m.role = 'owner' and m.deactivated_at is null
     and v_on is distinct from coalesce((select l.action = 'two_step_on' from public.access_log l
                                          where l.org_id = m.org_id and l.actor_id = v_uid and l.action in ('two_step_on', 'two_step_off')
                                          order by l.at desc limit 1), false);
  return true;
end $$;

create function public.log_member_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_caller uuid := public.caller_id();
  v_org    uuid := coalesce(new.org_id, old.org_id);
  v_member uuid := coalesce(new.user_id, old.user_id);
  v_role   public.user_role := coalesce(new.role, old.role);
  v_was    boolean := tg_op <> 'INSERT' and old.role <> 'pending' and old.deactivated_at is null;
  v_is     boolean := tg_op <> 'DELETE' and new.role <> 'pending' and new.deactivated_at is null;
  v_action text;
begin
  if not exists (select 1 from public.organizations where id = v_org) then return null; end if;   -- the business is going
  if v_was and not v_is then
    -- Nobody can leave a business; whoever takes themselves out is deleting their account.
    v_action := case when v_caller = v_member then 'account_deleted' when tg_op = 'UPDATE' and new.role = 'pending' then 'role_changed'
                     else 'member_removed' end;
    if v_action <> 'role_changed' then v_role := old.role; end if;
  elsif v_is and not v_was then
    -- The founder.
    if v_role = 'owner' and not exists (select 1 from public.org_members where org_id = v_org and user_id <> v_member) then return null; end if;
    v_action := case when v_caller is distinct from v_member and v_caller is not null then 'role_changed' else 'member_joined' end;
  elsif v_was and new.role <> old.role then
    v_action := 'role_changed';
  else
    return null;
  end if;
  insert into public.access_log (org_id, actor_id, action, subject_id, subject_role) values (v_org, v_caller, v_action, v_member, v_role);
  return null;
end $$;
create trigger log_member_change after insert or update or delete on public.org_members
  for each row execute function public.log_member_change();

create function public.log_invite() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.access_log (org_id, actor_id, action, subject_role) values (new.org_id, public.caller_id(), 'invite_sent', new.role);
  return null;
end $$;
create trigger log_invite after insert on public.org_invites
  for each row execute function public.log_invite();

-- Runs inside the auth server's own update, so it can't tell who did it. Not for the ban that anonymises a deleted account.
create function public.log_login_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.access_log (org_id, action, subject_id, subject_role)
  select m.org_id, a.action, new.id, m.role
    from public.org_members m
    cross join lateral (values ('password_changed', new.encrypted_password is distinct from old.encrypted_password),
                               ('email_changed', new.email is distinct from old.email)) a (action, changed)
   where m.user_id = new.id and m.role = 'owner' and m.deactivated_at is null and a.changed;
  return null;
end $$;
create trigger log_login_change after update of encrypted_password, email on auth.users
  for each row when (new.banned_until is not distinct from old.banned_until) execute function public.log_login_change();

revoke execute on function public.guard_access_log(), public.log_member_change(), public.log_invite(), public.log_login_change()
  from public, anon, authenticated, cleanops_definer, service_role;
revoke execute on function public.sync_two_step() from public, anon;
grant  execute on function public.sync_two_step() to authenticated;

notify pgrst, 'reload schema';
