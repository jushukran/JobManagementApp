-- Multi-tenant phase 4 (docs/saas-plan.md): new businesses and invites.
--
--  * create_organization: any signed-in user starts a business (one per hour), becomes its owner and switches to
--    it. Standard checklists come from the app's "Add standard checklists" (one source, src/content).
--  * org_invites: the owner invites a cleaner (email) or a client (email + client row). Roles are still never
--    self-selected: an invite names the role, and only that email can take it.
--  * accept_invite / my_invites: a signed-in user sees invites for their email and accepts one in the app.
--    A NEW signup with an invited email (and no booking link) joins the inviting org directly, like the existing
--    "email matches a client" rule. Both rules trust the sign-up email: keep "Confirm email" on in Supabase Auth.
--  * join_org(slug): a signed-in user joins a business from its booking link as a prospect (or as its client
--    when the email matches an unlinked client), the same outcome as signing up from that link.
--
-- create_organization, accept_invite, my_invites and join_org act on another org or on the caller's own
-- membership, so they stay postgres-owned (reviewed; 14_definer_test.sql lists them). create_invite and
-- revoke_invite run as cleanops_definer: RLS keeps them inside the owner's current org.

alter table public.organizations
  add column created_by uuid references public.profiles (id) on delete set null;

-- ───────────────────────── Invites ─────────────────────────

create table public.org_invites (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null default coalesce(public.current_org(), public.default_org_id())
                 references public.organizations (id) on delete cascade,
  email        text not null check (email ~ '^[^@\s]+@[^@\s]+$'),
  role         public.user_role not null check (role in ('cleaner', 'client')),
  client_id    uuid,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '14 days',
  accepted_at  timestamptz,
  check ((role = 'client') = (client_id is not null)),
  foreign key (org_id, client_id) references public.clients (org_id, id) on delete cascade
);
create index org_invites_org_idx on public.org_invites (org_id);
create index org_invites_email_idx on public.org_invites (lower(email)) where accepted_at is null;
create unique index org_invites_one_open on public.org_invites (org_id, lower(email)) where accepted_at is null;

alter table public.org_invites enable row level security;
create policy org_scope on public.org_invites as restrictive for all to authenticated
  using (org_id = (select public.current_org())) with check (org_id = (select public.current_org()));
-- Writes go through create_invite / revoke_invite / accept_invite only.
create policy owner_read on public.org_invites for select to authenticated using (public.is_owner());
create policy definer_all on public.org_invites for all to cleanops_definer using (true) with check (true);
grant select on public.org_invites to authenticated;

create function public.create_invite(p_email text, p_role public.user_role, p_client_id uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(trim(p_email));
  v_id uuid;
begin
  if not public.is_owner() then raise exception 'only the owner can invite people'; end if;
  if p_role not in ('cleaner', 'client') then raise exception 'invite a cleaner or a client'; end if;
  if p_role = 'client' then
    if p_client_id is null then raise exception 'a client invite needs the client'; end if;
    if not exists (select 1 from public.clients where id = p_client_id and profile_id is null) then
      raise exception 'that client already has an app login';
    end if;
  else
    p_client_id := null;
  end if;
  if exists (select 1 from public.org_members m join public.profiles p on p.id = m.user_id
              where m.org_id = public.current_org() and lower(p.email) = v_email and m.role <> 'pending') then
    raise exception 'that person is already on the team';
  end if;
  delete from public.org_invites where lower(email) = v_email and accepted_at is null;
  insert into public.org_invites (email, role, client_id) values (v_email, p_role, p_client_id)
  returning id into v_id;
  return v_id;
end $$;
alter function public.create_invite(text, public.user_role, uuid) owner to cleanops_definer;

create function public.revoke_invite(p_invite uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'only the owner can cancel invites'; end if;
  delete from public.org_invites where id = p_invite and accepted_at is null;
end $$;
alter function public.revoke_invite(uuid) owner to cleanops_definer;

-- ─────────────── Membership changes (postgres-owned, caller's own membership only) ───────────────

-- Gives the caller `p_role` in `p_org` (pending can be raised; another real role is left alone), links the
-- client row for client invites, and switches to the org. Internal: not callable from the API.
create function public.join_member(p_user uuid, p_org uuid, p_role public.user_role, p_client uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_current public.user_role;
begin
  select role into v_current from public.org_members where org_id = p_org and user_id = p_user;
  if v_current is not null and v_current not in ('pending', p_role) then
    raise exception 'you are already % at that business', v_current;
  end if;
  insert into public.org_members (org_id, user_id, role) values (p_org, p_user, p_role)
  on conflict (org_id, user_id) do update set role = excluded.role, deactivated_at = null;
  -- After the membership: clients.profile_id must reference a member of the client's org.
  if p_client is not null then
    update public.clients set profile_id = p_user
     where id = p_client and org_id = p_org and profile_id is null;
    if not found then raise exception 'that client already has an app login'; end if;
  end if;
  update public.profiles set active_org_id = p_org where id = p_user;
end $$;

create function public.caller_email() returns text
language sql stable security definer set search_path = public as $$
  select lower(email) from auth.users where id = auth.uid()
$$;

create function public.my_invites()
returns table (id uuid, org_id uuid, org_name text, role public.user_role, expires_at timestamptz)
language sql stable security definer set search_path = public as $$
  select i.id, i.org_id, o.name, i.role, i.expires_at
    from public.org_invites i join public.organizations o on o.id = i.org_id
   where lower(i.email) = public.caller_email() and i.accepted_at is null and i.expires_at > now()
     and not exists (select 1 from public.org_members m
                      where m.org_id = i.org_id and m.user_id = auth.uid() and m.role = i.role)
   order by i.created_at
$$;

create function public.accept_invite(p_invite uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v public.org_invites;
begin
  select * into v from public.org_invites
   where id = p_invite and accepted_at is null and expires_at > now() for update;
  if not found or lower(v.email) is distinct from public.caller_email() then
    raise exception 'invite not found or expired';
  end if;
  perform public.join_member(auth.uid(), v.org_id, v.role, v.client_id);
  update public.org_invites set accepted_at = now() where id = v.id;
  return v.org_id;
end $$;

create function public.join_org(p_slug text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid;
  v_client uuid;
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  select id into v_org from public.organizations where slug = lower(p_slug);
  if v_org is null then raise exception 'no business has that booking link'; end if;
  if public.is_org_member(v_org) then
    update public.profiles set active_org_id = v_org where id = auth.uid();
    return v_org;
  end if;
  select id into v_client from public.clients
   where org_id = v_org and lower(email) = public.caller_email() and profile_id is null
   limit 1;
  perform public.join_member(auth.uid(), v_org,
                             case when v_client is null then 'pending' else 'client' end::public.user_role, v_client);
  return v_org;
end $$;

create function public.create_organization(p_name text, p_slug text, p_timezone text, p_tax_rate_bp integer)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_org uuid;
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'enter the business name'; end if;
  if exists (select 1 from public.organizations
              where created_by = auth.uid() and created_at > now() - interval '1 hour') then
    raise exception 'you can start one new business per hour';
  end if;
  if not exists (select 1 from pg_timezone_names where name = p_timezone) then
    raise exception 'unknown time zone %', p_timezone;
  end if;
  if p_tax_rate_bp is null or p_tax_rate_bp not between 0 and 10000 then
    raise exception 'tax rate must be between 0 and 100 %%';
  end if;
  if lower(p_slug) !~ '^[a-z0-9][a-z0-9-]{1,62}$' then
    raise exception 'booking link: 2 to 63 lowercase letters, digits or dashes';
  end if;
  if exists (select 1 from public.organizations where slug = lower(p_slug)) then
    raise exception 'that booking link is taken';
  end if;

  insert into public.organizations (slug, name, timezone, created_by)
  values (lower(p_slug), trim(p_name), p_timezone, auth.uid())
  returning id into v_org;
  insert into public.org_members (org_id, user_id, role) values (v_org, auth.uid(), 'owner');
  insert into public.business_settings (org_id, business_name, tax_rate_bp)
  values (v_org, trim(p_name), p_tax_rate_bp);
  update public.profiles set active_org_id = v_org where id = auth.uid();
  return v_org;
end $$;

-- ───────────────────────── Signup with an invited email ─────────────────────────

-- A booking link (org_slug) still decides the org; without one, the newest open invite for the email does,
-- and only then the legacy org #1 rules.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_slug_org uuid := (select id from public.organizations
                       where slug = lower(new.raw_user_meta_data ->> 'org_slug'));
  v_invite public.org_invites;
  v_org uuid := coalesce(v_slug_org, public.default_org_id());
  v_client_id uuid;
  v_role public.user_role := 'pending';
begin
  if v_slug_org is null then
    select * into v_invite from public.org_invites
     where lower(email) = lower(new.email) and accepted_at is null and expires_at > now()
     order by created_at desc limit 1;
  end if;

  if v_invite.id is not null then
    v_org := v_invite.org_id;
    v_role := v_invite.role;
    v_client_id := v_invite.client_id;
    if v_client_id is not null
       and not exists (select 1 from public.clients where id = v_client_id and profile_id is null) then
      v_client_id := null;
      v_role := 'pending';
    end if;
  else
    select id into v_client_id from public.clients
     where org_id = v_org and lower(email) = lower(new.email) and profile_id is null
     limit 1;
    if v_client_id is not null then
      v_role := 'client';
    -- Legacy rule for org #1 only: new orgs get their owner from create_organization.
    elsif v_org = public.default_org_id()
          and not exists (select 1 from public.org_members where org_id = v_org and role = 'owner') then
      v_role := 'owner';
    end if;
  end if;

  insert into public.profiles (id, email, full_name, role, active_org_id)
  values (new.id, new.email, new.raw_user_meta_data ->> 'full_name', v_role, v_org);

  if v_client_id is not null then
    update public.clients set profile_id = new.id where id = v_client_id;
  end if;
  if v_invite.id is not null then
    update public.org_invites set accepted_at = now() where id = v_invite.id;
  end if;
  return new;
end $$;

-- ───────────────────────── Grants ─────────────────────────

revoke execute on function public.join_member(uuid, uuid, public.user_role, uuid),
  public.caller_email() from public, anon, authenticated;
revoke execute on function public.create_invite(text, public.user_role, uuid), public.revoke_invite(uuid),
  public.my_invites(), public.accept_invite(uuid), public.join_org(text),
  public.create_organization(text, text, text, integer) from public, anon;
grant  execute on function public.create_invite(text, public.user_role, uuid), public.revoke_invite(uuid),
  public.my_invites(), public.accept_invite(uuid), public.join_org(text),
  public.create_organization(text, text, text, integer) to authenticated;
