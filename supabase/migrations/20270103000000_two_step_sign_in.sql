-- Optional two-step sign-in (Supabase MFA, authenticator app), enforced by the database for whoever turned it on.
--
--  * caller_id() is the ONE place that says who is calling: auth.uid(), or null while a signed-in session still owes its
--    code. current_org(), my_role() and every policy build on it, so such a session is nobody: no business, no rows, no
--    photos, no functions. Never use auth.uid() in a new policy or function (29_two_step_test.sql checks).
--  * The factor is looked up on every request, not read from the token, so turning it on also shuts out older sessions at
--    once. `aal2` in the token = this session passed the code (or was the one that turned it on).
--  * No factor, or one that was never confirmed: nothing changes for that user.
--  * Earlier migrations still show auth.uid() in the function bodies; the loop below moved the live ones.

create function public.needs_code() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null
     and coalesce(auth.jwt() ->> 'aal', '') <> 'aal2'
     and exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified')
$$;

-- plpgsql on purpose: policies ask this for every row, and a nested SQL function is planned again each time (5,000 jobs:
-- 2.8 s as SQL, 0.6 s like this, 0.5 s without the check).
create function public.caller_id() returns uuid
language plpgsql stable security definer set search_path = public as $$
begin
  if public.needs_code() then return null; end if;
  return auth.uid();
end $$;

revoke execute on function public.needs_code(), public.caller_id() from public, anon;
grant  execute on function public.needs_code(), public.caller_id() to authenticated, cleanops_definer;

-- ───────────────────────── Functions ─────────────────────────

-- Every function that asked auth.uid(), in its current version: only that call changes. `create or replace` keeps the
-- owner and the grants. Two of them are triggers that record rather than authorise (stamp_time_entry_edit,
-- guard_profile_role's own-row check); they move too, so there is no exception to remember.
do $$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' and p.prosrc ~ 'auth\.uid\(\)'
       and p.proname not in ('needs_code', 'caller_id')
  loop
    execute replace(pg_get_functiondef(f), 'auth.uid()', 'public.caller_id()');
  end loop;
end $$;

-- ───────────────────────── Policies ─────────────────────────

-- `(select …)`: asked once per query instead of once per row.
alter policy cleaner_read on public.agreement_acceptances
  using (public.my_role() = 'cleaner' and cleaner_id = (select public.caller_id()));
alter policy requester_read on public.booking_requests using (requester_id = (select public.caller_id()));
alter policy client_read on public.clients
  using (public.my_role() = 'client' and profile_id = (select public.caller_id()));
alter policy cleaner_read on public.job_assignments
  using (public.my_role() = 'cleaner' and cleaner_id = (select public.caller_id()));
alter policy reporter_read on public.job_issues
  using (public.my_role() = 'cleaner' and reported_by = (select public.caller_id()) and public.is_assigned(job_id));
alter policy cleaner_delete on public.job_photos
  using (public.my_role() = 'cleaner' and public.is_assigned(job_id) and taken_by = (select public.caller_id()));
alter policy cleaner_insert on public.job_photos
  with check (public.my_role() = 'cleaner' and public.is_assigned(job_id) and taken_by = (select public.caller_id())
              and public.job_photo_rule(job_id) <> 'none');
alter policy cleaner_read on public.pay_statements
  using (public.my_role() = 'cleaner' and cleaner_id = (select public.caller_id()));
alter policy cleaner_read on public.time_entries
  using (public.my_role() = 'cleaner' and cleaner_id = (select public.caller_id()));

alter policy self_read on public.profiles using (id = (select public.caller_id()));
alter policy self_update on public.profiles
  using (id = (select public.caller_id())) with check (id = (select public.caller_id()));
alter policy definer_all on public.profiles
  using (id = (select public.caller_id())
         or exists (select 1 from public.org_members m
                     where m.user_id = profiles.id and m.org_id = public.current_org()))
  with check (id = (select public.caller_id())
              or exists (select 1 from public.org_members m
                          where m.user_id = profiles.id and m.org_id = public.current_org()));
alter policy self_read on public.org_members using (user_id = (select public.caller_id()));
alter policy definer_all on public.org_members
  using (org_id = public.current_org() or user_id = (select public.caller_id()));

alter policy job_photos_delete on storage.objects
  using (bucket_id = 'job-photos' and public.photo_path_in_org(name)
         and public.can_work_job(public.job_id_from_path(name))
         and (public.is_owner() or owner_id = (select public.caller_id())::text));

notify pgrst, 'reload schema';
