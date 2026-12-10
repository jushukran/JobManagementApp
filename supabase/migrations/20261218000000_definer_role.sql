-- Multi-tenant phase 2 (docs/saas-plan.md): security-definer functions stay inside the caller's org.
--
-- Before: every security-definer function ran as postgres, which bypasses RLS, so each one would have had to
-- check org_id by hand. Now they are owned by cleanops_definer: a NOLOGIN role WITHOUT bypassrls that is a
-- member of `authenticated`. RLS therefore applies inside them: the restrictive org_scope policy (to
-- authenticated) limits them to current_org(), and one permissive policy per table (definer_all) gives them
-- full access within it. An id from another org simply isn't found.
--
-- Still owned by postgres (reviewed by hand; 14_definer_test.sql keeps this list closed):
--  * triggers, which also fire for service-role writes that have no current org;
--  * service-role entry points (Stripe webhook, purges), which act across orgs by design;
--  * identity helpers (current_org, my_role, is_owner, is_org_member, switch_org): caller's own rows only;
--  * delete_my_account, which changes auth.users;
--  * event-trigger functions (live: Supabase's rls_auto_enable).

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cleanops_definer') then
    create role cleanops_definer nologin nobypassrls;
  end if;
end $$;
grant authenticated to cleanops_definer;           -- table rights, auth.uid(), and the org_scope policies
grant cleanops_definer to current_user;            -- lets migrations alter and replace its functions
-- Non-superusers may give a function to a role only if that role could create it (Supabase's postgres).
grant usage, create on schema public to cleanops_definer;
grant execute on all functions in schema public to cleanops_definer;
alter default privileges in schema public grant execute on functions to cleanops_definer;

-- Full access within the caller's org (org_scope still applies on tenant tables).
do $$
declare
  t text;
begin
  for t in select c.relname from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
              and c.relname not in ('profiles', 'organizations', 'org_members')
  loop
    execute format('create policy definer_all on public.%I for all to cleanops_definer using (true) with check (true)', t);
  end loop;
end $$;

-- Identity tables have no org_id: the definer sees the caller and the members of the caller's org only.
create policy definer_all on public.profiles for all to cleanops_definer
  using (id = auth.uid() or exists (select 1 from public.org_members m
                                     where m.user_id = profiles.id and m.org_id = public.current_org()))
  with check (id = auth.uid() or exists (select 1 from public.org_members m
                                          where m.user_id = profiles.id and m.org_id = public.current_org()));
create policy definer_all on public.org_members for all to cleanops_definer
  using (org_id = public.current_org() or user_id = auth.uid())
  with check (org_id = public.current_org());
create policy definer_all on public.organizations for select to cleanops_definer
  using (public.is_org_member(id));

do $$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.prosecdef
       -- Supabase's rls_auto_enable (enables RLS on new tables) must keep table-owner rights.
       and p.prorettype <> 'event_trigger'::regtype
       and p.proname not in (
         'copy_request_household', 'guard_paid_time_entry', 'guard_profile_role', 'guard_time_entry_delete',
         'handle_new_user', 'profiles_sync_member', 'stamp_time_entry_edit',
         'record_stripe_payment', 'purge_old_job_messages', 'purge_old_job_photos', 'photo_retention_days',
         'current_org', 'my_role', 'is_owner', 'is_org_member', 'switch_org',
         'delete_my_account')
  loop
    execute format('alter function %s owner to cleanops_definer', f);
  end loop;
end $$;

-- ───────────────────────── Hand-reviewed postgres-owned functions ─────────────────────────

-- The webhook has no caller org: the payment takes the invoice's org (the column default would say org #1).
create or replace function public.record_stripe_payment(p_invoice_id uuid, p_amount_cents bigint,
                                                        p_session_id text, p_payment_intent text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org uuid;
  v_id uuid;
begin
  select org_id into v_org from public.invoices where id = p_invoice_id;
  if v_org is null then
    raise exception 'invoice % not found', p_invoice_id;
  end if;
  insert into public.payments (org_id, invoice_id, amount_cents, method, paid_on, reference,
                               stripe_session_id, stripe_payment_intent)
  values (v_org, p_invoice_id, p_amount_cents, 'stripe', (now() at time zone 'America/Toronto')::date,
          'Stripe ' || coalesce(p_payment_intent, p_session_id), p_session_id, p_payment_intent)
  on conflict (stripe_session_id) do nothing
  returning id into v_id;
  if v_id is null then
    return jsonb_build_object('recorded', false, 'reason', 'duplicate');
  end if;
  perform public.refresh_invoice_payment_status(p_invoice_id);
  return jsonb_build_object('recorded', true, 'payment_id', v_id);
end $$;

-- Deleting the account is per person, across all their orgs, so an owner of ANY org is refused.
create or replace function public.delete_my_account() returns text
language plpgsql security definer set search_path = public as $$
declare
  v_uid         uuid := auth.uid();
  v_placeholder text;
begin
  if v_uid is null then
    raise exception 'not signed in';
  end if;
  if exists (select 1 from public.org_members where user_id = v_uid and role = 'owner') then
    raise exception 'the owner account can''t be deleted from the app';
  end if;

  if not (exists (select 1 from public.time_entries where cleaner_id = v_uid)
       or exists (select 1 from public.agreement_acceptances where cleaner_id = v_uid)
       or exists (select 1 from public.pay_statements where cleaner_id = v_uid)) then
    -- The profile goes with it; memberships, assignments and requests cascade, other references are set null.
    delete from auth.users where id = v_uid;
    return 'deleted';
  end if;

  v_placeholder := 'deleted-' || v_uid || '@invalid';
  delete from public.job_assignments ja
   using public.jobs j
   where ja.job_id = j.id and ja.cleaner_id = v_uid and j.status = 'scheduled';
  update public.recurrences set default_cleaner_id = null where default_cleaner_id = v_uid;
  update public.recurrences set buddy_cleaner_id = null where buddy_cleaner_id = v_uid;

  perform set_config('cleanops.self_delete', 'on', true);
  update public.profiles
     set email = v_placeholder, phone = null, deactivated_at = now()
   where id = v_uid;
  perform set_config('cleanops.self_delete', 'off', true);
  -- The profile mirror only reaches the current org; deactivate every membership.
  update public.org_members set deactivated_at = coalesce(deactivated_at, now()) where user_id = v_uid;

  -- A far-future ban, not 'infinity': the auth server reads banned_until into a normal timestamp.
  update auth.users
     set email = v_placeholder, phone = null, encrypted_password = '',
         raw_user_meta_data = '{}'::jsonb, banned_until = '2999-12-31'
   where id = v_uid;
  delete from auth.refresh_tokens where user_id = v_uid::text;
  delete from auth.sessions where user_id = v_uid;
  return 'deactivated';
end $$;

revoke execute on function public.record_stripe_payment(uuid, bigint, text, text) from public, anon, authenticated, cleanops_definer;
grant  execute on function public.record_stripe_payment(uuid, bigint, text, text) to service_role;
