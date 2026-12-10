-- Multi-tenant phase 1 (docs/saas-plan.md): organizations, memberships and org-scoped access.
--
--  * organizations + org_members(org_id, user_id, role, rate, deactivated_at). Membership is the source of truth
--    for my_role() / is_owner(), which now mean "in my current org" (profiles.active_org_id, valid only while
--    the caller is still a member of it).
--  * Every tenant table gets org_id. Existing rows land in org #1 (default_org_id()). New rows default to the
--    caller's current org; service-role inserts (no caller) still fall back to org #1 until phase 2.
--  * One RESTRICTIVE policy per tenant table (org_scope) ANDs `org_id = current_org()` onto every existing and
--    future permissive policy. Composite FKs (org_id, x) keep every reference, including to members, inside one org.
--  * Invoice/quote/pay numbers, agreement versions and client email/profile links are unique per org.
--
-- Compatibility until the app is org-aware (phase 3): profiles.role / hourly_rate_cents / deactivated_at stay
-- and are mirrored into the membership of the org being acted in (profiles_sync_member). Signups still join
-- org #1 with the old rules. Security-definer RPCs are NOT yet org-checked (phase 2): this is safe only while a
-- second org can't be created, so phase 2 must ship before org creation (phase 4).

-- ───────────────────────── Organizations & members ─────────────────────────

create table public.organizations (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name        text not null,
  timezone    text not null default 'America/Toronto',
  created_at  timestamptz not null default now()
);

-- Org #1 (the business this app was built for). Removed from defaults in phase 4.
create function public.default_org_id() returns uuid
language sql immutable as $$ select '00000000-0000-4000-8000-000000000001'::uuid $$;

insert into public.organizations (id, slug, name)
select public.default_org_id(), 'default', coalesce((select business_name from public.business_settings limit 1), 'My Cleaning Co.');

create table public.org_members (
  org_id             uuid not null references public.organizations (id) on delete cascade,
  user_id            uuid not null references public.profiles (id) on delete cascade,
  role               public.user_role not null default 'pending',
  hourly_rate_cents  integer check (hourly_rate_cents >= 0),
  deactivated_at     timestamptz,
  created_at         timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index org_members_user_idx on public.org_members (user_id);

alter table public.profiles
  add column active_org_id uuid not null default public.default_org_id() references public.organizations (id);

insert into public.org_members (org_id, user_id, role, hourly_rate_cents, deactivated_at, created_at)
select public.default_org_id(), id, role, hourly_rate_cents, deactivated_at, created_at from public.profiles;

-- ───────────────────────── Helpers ─────────────────────────

-- The caller's org, or null when they are no longer a member of it (null matches no rows).
create function public.current_org() returns uuid
language sql stable security definer set search_path = public as $$
  select p.active_org_id
    from public.profiles p
    join public.org_members m on m.org_id = p.active_org_id and m.user_id = p.id
   where p.id = auth.uid()
$$;

create function public.is_org_member(p_org uuid, p_role public.user_role default null) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.org_members
                  where org_id = p_org and user_id = auth.uid() and (p_role is null or role = p_role))
$$;

create or replace function public.my_role() returns public.user_role
language sql stable security definer set search_path = public as $$
  select m.role from public.org_members m where m.user_id = auth.uid() and m.org_id = public.current_org()
$$;

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() = 'owner', false)
$$;

-- Switching is a plain profile update; guard_profile_role only allows orgs the user belongs to.
create function public.switch_org(p_org uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_org_member(p_org) then raise exception 'not a member of that organization'; end if;
  update public.profiles set active_org_id = p_org where id = auth.uid();
end $$;

-- ───────────────────────── org_id on every tenant table ─────────────────────────

do $$
declare
  t text;
begin
  foreach t in array array[
    'agreement_acceptances', 'booking_requests', 'business_settings', 'checklist_template_items',
    'checklist_templates', 'clients', 'contractor_agreements', 'invoices', 'job_assignments',
    'job_checklist_items', 'job_issues', 'job_messages', 'job_photos', 'jobs', 'line_items',
    'pay_statements', 'payments', 'properties', 'quotes', 'recurrences', 'time_entries']
  loop
    -- A constant default is metadata-only (no table rewrite); existing rows become org #1.
    execute format('alter table public.%I add column org_id uuid not null default public.default_org_id()
                      references public.organizations (id)', t);
    execute format('alter table public.%I alter column org_id
                      set default coalesce(public.current_org(), public.default_org_id())', t);
    execute format('create index %I on public.%I (org_id)', t || '_org_idx', t);
    execute format('create policy org_scope on public.%I as restrictive for all to authenticated
                      using (org_id = (select public.current_org()))
                      with check (org_id = (select public.current_org()))', t);
  end loop;
end $$;

-- Settings: one row per org instead of a singleton (the old `id = true` column stays for the current app).
alter table public.business_settings drop constraint business_settings_pkey;
alter table public.business_settings add primary key (org_id);

-- ───────────────────────── Per-org uniqueness ─────────────────────────

alter table public.invoices              drop constraint invoices_number_key,              add unique (org_id, number);
alter table public.quotes                drop constraint quotes_number_key,                add unique (org_id, number);
alter table public.pay_statements        drop constraint pay_statements_number_key,        add unique (org_id, number);
alter table public.contractor_agreements drop constraint contractor_agreements_version_key, add unique (org_id, version);
alter table public.clients               drop constraint clients_profile_id_key,           add unique (org_id, profile_id);
drop index public.clients_email_key;
create unique index clients_email_key on public.clients (org_id, lower(email)) where email is not null;

-- ───────────────────────── References stay inside one org ─────────────────────────

-- Each single-column FK between tenant tables gets an (org_id, col) twin; each FK to profiles gets an
-- (org_id, col) twin on org_members, so only members of the row's org can be assigned, paid, etc.
-- The originals keep their on-delete actions; the twins are NO ACTION and are checked after them.
do $$
declare
  r record;
begin
  for r in
    select distinct confrelid::regclass::text as parent
      from pg_constraint c
     where contype = 'f' and connamespace = 'public'::regnamespace
       and confrelid not in ('public.profiles'::regclass, 'public.organizations'::regclass)
       and conrelid not in ('public.profiles'::regclass, 'public.org_members'::regclass)
  loop
    execute format('alter table %s add unique (org_id, id)', r.parent);
  end loop;

  for r in
    select c.conrelid::regclass::text as child, a.attname as col,
           case when c.confrelid = 'public.profiles'::regclass then 'public.org_members (org_id, user_id)'
                else c.confrelid::regclass::text || ' (org_id, id)' end as target
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and c.connamespace = 'public'::regnamespace and cardinality(c.conkey) = 1
       and c.conrelid not in ('public.profiles'::regclass, 'public.org_members'::regclass)
       and c.confrelid not in ('public.organizations'::regclass)
       and exists (select 1 from pg_attribute o where o.attrelid = c.conrelid and o.attname = 'org_id')
  loop
    execute format('alter table %s add constraint %I foreign key (org_id, %I) references %s',
                   r.child, replace(r.child, 'public.', '') || '_' || r.col || '_org_fkey', r.col, r.target);
  end loop;
end $$;

-- ───────────────────────── RLS for profiles, orgs, members ─────────────────────────

alter table public.organizations enable row level security;
alter table public.org_members   enable row level security;

create policy member_read on public.organizations
  for select to authenticated using (public.is_org_member(id));

-- Writes to memberships go through security-definer code only (signup, profile mirror, later invites).
create policy self_read on public.org_members
  for select to authenticated using (user_id = auth.uid());
create policy owner_read on public.org_members
  for select to authenticated using (org_id = public.current_org() and public.is_owner());

-- Owners see and manage only the profiles of their current org's members.
drop policy owner_all on public.profiles;
create policy owner_all on public.profiles for all to authenticated
  using (public.is_owner() and exists (select 1 from public.org_members m
                                        where m.user_id = profiles.id and m.org_id = public.current_org()))
  with check (public.is_owner() and exists (select 1 from public.org_members m
                                             where m.user_id = profiles.id and m.org_id = public.current_org()));

-- ───────────────────────── Profile → membership mirror (until phase 3) ─────────────────────────

-- The org acted in: the caller's current org, or the profile's own active org when there is no caller
-- (signup trigger, service role). Owners only see members of their current org, so this never reaches
-- another org's membership.
create function public.profiles_sync_member() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.org_members (org_id, user_id, role, hourly_rate_cents, deactivated_at)
    values (new.active_org_id, new.id, new.role, new.hourly_rate_cents, new.deactivated_at)
    on conflict (org_id, user_id) do nothing;
  else
    update public.org_members
       set role = new.role, hourly_rate_cents = new.hourly_rate_cents, deactivated_at = new.deactivated_at
     where user_id = new.id and org_id = coalesce(public.current_org(), new.active_org_id);
  end if;
  return null;
end $$;

create trigger profiles_sync_member
  after insert or update of role, hourly_rate_cents, deactivated_at on public.profiles
  for each row execute function public.profiles_sync_member();

create or replace function public.guard_profile_role() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role and not public.is_owner() then
    raise exception 'only the owner can change roles';
  end if;
  if new.id = auth.uid() and old.role = 'owner' and new.role <> 'owner' then
    raise exception 'the owner cannot demote themselves';
  end if;
  if new.active_org_id is distinct from old.active_org_id
     and not exists (select 1 from public.org_members where org_id = new.active_org_id and user_id = new.id) then
    raise exception 'not a member of that organization';
  end if;
  -- delete_my_account sets cleanops.self_delete for its own transaction only; clients can't set GUCs.
  if not public.is_owner() and coalesce(current_setting('cleanops.self_delete', true), '') <> 'on'
     and (to_jsonb(new) - 'full_name' - 'phone' - 'active_org_id')
         is distinct from (to_jsonb(old) - 'full_name' - 'phone' - 'active_org_id') then
    raise exception 'only the owner can change that';
  end if;
  return new;
end $$;

-- Signups still join org #1 with the original rules (client email match, first member = owner, else
-- pending), now evaluated within that org. Phase 4 replaces this with create_organization + invites.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := public.default_org_id();
  v_client_id uuid;
  v_role public.user_role := 'pending';
begin
  select id into v_client_id from public.clients
   where org_id = v_org and lower(email) = lower(new.email) and profile_id is null
   limit 1;

  if v_client_id is not null then
    v_role := 'client';
  elsif not exists (select 1 from public.org_members where org_id = v_org and role = 'owner') then
    v_role := 'owner';
  end if;

  insert into public.profiles (id, email, full_name, role, active_org_id)
  values (new.id, new.email, new.raw_user_meta_data ->> 'full_name', v_role, v_org);

  if v_client_id is not null then
    update public.clients set profile_id = new.id where id = v_client_id;
  end if;
  return new;
end $$;

-- ───────────────────────── Access helpers check the org ─────────────────────────

-- These are security definer (they bypass RLS), so each one checks the org itself: an id from another
-- org must answer false / null.
create or replace function public.is_assigned(p_job_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.job_assignments
    where job_id = p_job_id and cleaner_id = auth.uid() and org_id = public.current_org()
  )
$$;

create or replace function public.can_view_job(p_job_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.jobs where id = p_job_id and org_id = public.current_org())
     and (public.is_owner()
      or (public.my_role() = 'cleaner' and public.is_assigned(p_job_id))
      or (public.my_role() = 'client' and exists (
            select 1 from public.jobs j join public.properties p on p.id = j.property_id
             where j.id = p_job_id and p.client_id = public.my_client_id())))
$$;

create or replace function public.can_work_job(p_job_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.jobs where id = p_job_id and org_id = public.current_org())
     and (public.is_owner() or (public.my_role() = 'cleaner' and public.is_assigned(p_job_id)))
$$;

create or replace function public.cleaner_can_see_property(p_property_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.jobs j
    join public.job_assignments a on a.job_id = j.id
    where j.property_id = p_property_id and a.cleaner_id = auth.uid() and j.org_id = public.current_org()
  )
$$;

create or replace function public.my_client_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.clients where profile_id = auth.uid() and org_id = public.current_org()
$$;

create or replace function public.current_agreement_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.contractor_agreements where org_id = public.current_org() order by version desc limit 1
$$;

-- Numbers are per org: each org's counters live on its own settings row (locked while taking one).
create or replace function public.next_number(p_series text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := public.current_org();
  v_n integer;
begin
  perform 1 from public.business_settings where org_id = v_org for update;
  if not found then raise exception 'no settings for this organization'; end if;
  case p_series
    when 'invoice' then update public.business_settings set next_invoice_no = next_invoice_no + 1 where org_id = v_org returning next_invoice_no - 1 into v_n;
    when 'quote'   then update public.business_settings set next_quote_no   = next_quote_no + 1   where org_id = v_org returning next_quote_no - 1   into v_n;
    when 'pay'     then update public.business_settings set next_pay_no     = next_pay_no + 1     where org_id = v_org returning next_pay_no - 1     into v_n;
    else raise exception 'unknown number series %', p_series;
  end case;
  return case p_series when 'invoice' then 'INV-' when 'quote' then 'Q-' else 'PAY-' end || lpad(v_n::text, 4, '0');
end $$;

-- ───────────────────────── Storage ─────────────────────────

-- The owner branches used to allow any object name; now the job in the name must be in the caller's org
-- (can_view_job / can_work_job check it). Object names get an org prefix in phase 5.
drop policy job_photos_read on storage.objects;
create policy job_photos_read on storage.objects
  for select to authenticated
  using (bucket_id = 'job-photos' and public.can_view_job(public.job_id_from_path(name)));

drop policy job_photos_upload on storage.objects;
create policy job_photos_upload on storage.objects
  for insert to authenticated
  with check (bucket_id = 'job-photos'
              and public.can_work_job(public.job_id_from_path(name))
              and (public.is_owner() or public.job_photo_rule(public.job_id_from_path(name)) <> 'none'));

drop policy job_photos_delete on storage.objects;
create policy job_photos_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'job-photos'
         and public.can_work_job(public.job_id_from_path(name))
         and (public.is_owner() or owner_id = auth.uid()::text));

-- ───────────────────────── Grants ─────────────────────────

revoke execute on function public.profiles_sync_member() from public, anon, authenticated;
revoke execute on function public.current_org(), public.is_org_member(uuid, public.user_role),
  public.switch_org(uuid), public.default_org_id() from public, anon;
grant  execute on function public.current_org(), public.is_org_member(uuid, public.user_role),
  public.switch_org(uuid), public.default_org_id() to authenticated;
grant  execute on function public.current_org(), public.default_org_id() to service_role;
