-- Multi-tenant phase 3 (docs/saas-plan.md): what the app needs to be org-aware.
--
--  * Branding per org (organizations.brand_* + logo in the public org-assets bucket), set by the owner through
--    update_organization; business_settings.business_name stays the org's display name (synced by trigger).
--  * org_public(slug): the booking page's view of an org (name, brand, logo) for anyone, signed in or not.
--  * org_people: the current org's people with their role/rate/deactivation FROM THE MEMBERSHIP (profiles.role is
--    only the mirror of one org). security_invoker, so the caller's RLS decides who appears.
--  * Signing up from a booking link (metadata org_slug) joins that org; "first member = owner" stays org #1 only.
--  * Org time zone: every 'America/Toronto' in function bodies becomes public.org_timezone().

-- ───────────────────────── Branding ─────────────────────────

alter table public.organizations
  add column brand_primary text check (brand_primary ~ '^#[0-9A-Fa-f]{6}$'),
  add column brand_accent  text check (brand_accent  ~ '^#[0-9A-Fa-f]{6}$'),
  add column brand_header  text check (brand_header  ~ '^#[0-9A-Fa-f]{6}$'),
  add column logo_path     text;

-- Owner edits of the current org (the definer may update only that row).
create policy definer_update on public.organizations for update to cleanops_definer
  using (id = public.current_org()) with check (id = public.current_org());

create function public.update_organization(p_slug text, p_timezone text, p_brand_primary text,
                                           p_brand_accent text, p_brand_header text, p_logo_path text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := public.current_org();
begin
  if not public.is_owner() then raise exception 'only the owner can change the business'; end if;
  if not exists (select 1 from pg_timezone_names where name = p_timezone) then
    raise exception 'unknown time zone %', p_timezone;
  end if;
  if exists (select 1 from public.organizations where slug = lower(p_slug) and id <> v_org) then
    raise exception 'that booking link is taken';
  end if;
  if p_logo_path is not null and split_part(p_logo_path, '/', 1) <> v_org::text then
    raise exception 'the logo must be in this business''s folder';
  end if;
  update public.organizations
     set slug = lower(p_slug), timezone = p_timezone,
         brand_primary = nullif(p_brand_primary, ''), brand_accent = nullif(p_brand_accent, ''),
         brand_header = nullif(p_brand_header, ''), logo_path = nullif(p_logo_path, '')
   where id = v_org;
end $$;
alter function public.update_organization(text, text, text, text, text, text) owner to cleanops_definer;

-- The business name is edited in Settings (business_settings); organizations.name follows it.
create function public.sync_org_name() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.organizations set name = new.business_name where id = new.org_id;
  return null;
end $$;
create trigger business_settings_sync_org_name
  after insert or update of business_name on public.business_settings
  for each row execute function public.sync_org_name();
update public.organizations o set name = s.business_name from public.business_settings s where s.org_id = o.id;

-- What a booking page may show about an org: nothing beyond its public face.
create function public.org_public(p_slug text)
returns table (id uuid, slug text, name text, brand_primary text, brand_accent text, brand_header text, logo_path text)
language sql stable security definer set search_path = public as $$
  select o.id, o.slug, o.name, o.brand_primary, o.brand_accent, o.brand_header, o.logo_path
    from public.organizations o where o.slug = lower(p_slug)
$$;

-- Logos: public bucket; only an owner writes, and only inside their org's folder.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('org-assets', 'org-assets', true, 2097152, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do nothing;

create policy org_assets_write on storage.objects for insert to authenticated
  with check (bucket_id = 'org-assets' and split_part(name, '/', 1) = public.current_org()::text and public.is_owner());
create policy org_assets_update on storage.objects for update to authenticated
  using (bucket_id = 'org-assets' and split_part(name, '/', 1) = public.current_org()::text and public.is_owner());
create policy org_assets_delete on storage.objects for delete to authenticated
  using (bucket_id = 'org-assets' and split_part(name, '/', 1) = public.current_org()::text and public.is_owner());

-- ───────────────────────── People of the current org ─────────────────────────

create view public.org_people with (security_invoker = true) as
select p.id, p.email, p.full_name, p.phone, m.role, m.hourly_rate_cents, m.deactivated_at,
       p.ok_with_dogs, p.ok_with_cats, p.created_at
  from public.org_members m
  join public.profiles p on p.id = m.user_id
 where m.org_id = public.current_org();

-- ───────────────────────── Signup from a booking link ─────────────────────────

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := coalesce((select id from public.organizations
                           where slug = lower(new.raw_user_meta_data ->> 'org_slug')),
                         public.default_org_id());
  v_client_id uuid;
  v_role public.user_role := 'pending';
begin
  select id into v_client_id from public.clients
   where org_id = v_org and lower(email) = lower(new.email) and profile_id is null
   limit 1;

  if v_client_id is not null then
    v_role := 'client';
  -- Legacy rule for org #1 only: new orgs get their owner from create_organization (phase 4).
  elsif v_org = public.default_org_id()
        and not exists (select 1 from public.org_members where org_id = v_org and role = 'owner') then
    v_role := 'owner';
  end if;

  insert into public.profiles (id, email, full_name, role, active_org_id)
  values (new.id, new.email, new.raw_user_meta_data ->> 'full_name', v_role, v_org);

  if v_client_id is not null then
    update public.clients set profile_id = new.id where id = v_client_id;
  end if;
  return new;
end $$;

-- ───────────────────────── Org time zone ─────────────────────────

-- Invoker on purpose: callers see their own org (member_read / definer policy), and the postgres-owned
-- Stripe webhook passes the invoice's org explicitly.
create function public.org_timezone(p_org uuid default null) returns text
language sql stable set search_path = public as $$
  select coalesce((select timezone from public.organizations where id = coalesce(p_org, public.current_org())),
                  'America/Toronto')
$$;

-- Rewrites each function that hard-codes the zone; create or replace keeps owners and grants.
do $$
declare
  f oid;
begin
  for f in select p.oid from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
              and pg_get_functiondef(p.oid) like '%America/Toronto%'  -- body or parameter defaults
              and p.proname not in ('org_timezone', 'record_stripe_payment')
  loop
    execute replace(pg_get_functiondef(f), '''America/Toronto''', 'public.org_timezone()');
  end loop;
end $$;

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
  values (v_org, p_invoice_id, p_amount_cents, 'stripe', (now() at time zone public.org_timezone(v_org))::date,
          'Stripe ' || coalesce(p_payment_intent, p_session_id), p_session_id, p_payment_intent)
  on conflict (stripe_session_id) do nothing
  returning id into v_id;
  if v_id is null then
    return jsonb_build_object('recorded', false, 'reason', 'duplicate');
  end if;
  perform public.refresh_invoice_payment_status(p_invoice_id);
  return jsonb_build_object('recorded', true, 'payment_id', v_id);
end $$;

-- ───────────────────────── Grants ─────────────────────────

revoke execute on function public.sync_org_name() from public, anon, authenticated;
revoke execute on function public.update_organization(text, text, text, text, text, text) from public, anon;
grant  execute on function public.update_organization(text, text, text, text, text, text) to authenticated;
revoke execute on function public.org_public(text), public.org_timezone(uuid) from public;
grant  execute on function public.org_public(text) to anon, authenticated;
grant  execute on function public.org_timezone(uuid) to authenticated, service_role, cleanops_definer;
revoke all on public.org_people from anon;
grant  select on public.org_people to authenticated;
