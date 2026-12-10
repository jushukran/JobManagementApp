-- Account deletion, required by App Store guideline 5.1.1(v) for apps that allow sign-up.
-- Anyone but the owner can delete their own account. A cleaner's time entries, signed agreements and
-- pay statements are FK-restricted and must be kept for payroll and tax, so a cleaner with any of them
-- is deactivated instead: login disabled, contact details wiped, name and work records kept.
--
-- Also closes a hole: self_update allowed any user to change any column of their own profile, including
-- hourly_rate_cents (which pay statements snapshot) and email. Users may now change only full_name and phone.

alter table public.profiles add column deactivated_at timestamptz;

create or replace function public.guard_profile_role() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role and not public.is_owner() then
    raise exception 'only the owner can change roles';
  end if;
  if new.id = auth.uid() and old.role = 'owner' and new.role <> 'owner' then
    raise exception 'the owner cannot demote themselves';
  end if;
  -- delete_my_account sets cleanops.self_delete for its own transaction only; clients can't set GUCs.
  if not public.is_owner() and coalesce(current_setting('cleanops.self_delete', true), '') <> 'on' and (
       new.hourly_rate_cents is distinct from old.hourly_rate_cents
    or new.email is distinct from old.email
    or new.deactivated_at is distinct from old.deactivated_at
    or new.created_at is distinct from old.created_at) then
    raise exception 'only the owner can change that';
  end if;
  return new;
end $$;

create function public.delete_my_account() returns text
language plpgsql security definer set search_path = public as $$
declare
  v_uid         uuid := auth.uid();
  v_role        public.user_role;
  v_placeholder text;
begin
  if v_uid is null then
    raise exception 'not signed in';
  end if;
  select role into v_role from public.profiles where id = v_uid;
  if v_role = 'owner' then
    raise exception 'the owner account can''t be deleted from the app';
  end if;

  if not (exists (select 1 from public.time_entries where cleaner_id = v_uid)
       or exists (select 1 from public.agreement_acceptances where cleaner_id = v_uid)
       or exists (select 1 from public.pay_statements where cleaner_id = v_uid)) then
    -- The profile goes with it; assignments and requests cascade, other references are set null.
    delete from auth.users where id = v_uid;
    return 'deleted';
  end if;

  v_placeholder := 'deleted-' || v_uid || '@invalid';
  delete from public.job_assignments ja
   using public.jobs j
   where ja.job_id = j.id and ja.cleaner_id = v_uid and j.status = 'scheduled';
  update public.recurrences set default_cleaner_id = null where default_cleaner_id = v_uid;

  perform set_config('cleanops.self_delete', 'on', true);
  update public.profiles
     set email = v_placeholder, phone = null, deactivated_at = now()
   where id = v_uid;
  perform set_config('cleanops.self_delete', 'off', true);

  -- A far-future ban, not 'infinity': the auth server reads banned_until into a normal timestamp.
  update auth.users
     set email = v_placeholder, phone = null, encrypted_password = '',
         raw_user_meta_data = '{}'::jsonb, banned_until = '2999-12-31'
   where id = v_uid;
  delete from auth.refresh_tokens where user_id = v_uid::text;
  delete from auth.sessions where user_id = v_uid;
  return 'deactivated';
end $$;

revoke execute on function public.delete_my_account() from public, anon;
grant  execute on function public.delete_my_account() to authenticated;
