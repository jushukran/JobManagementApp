-- Multi-tenant phase 8 (docs/saas-plan.md): the app becomes JobOps, a neutral product for any cleaning business.
--
--  * The app's default look is now JobOps (src/constants/theme.ts). Org #1 keeps the 5 Minutes Away look as its
--    own branding (navy header, blue buttons, yellow accent); only set if the owner hasn't chosen colours yet.
--  * create_organization: a new user who signed up to start a business (no booking link) is parked in org #1 as
--    'pending' by handle_new_user; once their own business exists, that empty pending membership is removed so they
--    don't sit in org #1's "Waiting for access" list. Kept if they sent org #1 a booking request.

update public.organizations
   set brand_primary = '#1D65B9', brand_accent = '#FFE823', brand_header = '#0F3664'
 where id = public.default_org_id()
   and brand_primary is null and brand_accent is null and brand_header is null;

create or replace function public.create_organization(p_name text, p_slug text, p_timezone text, p_tax_rate_bp integer)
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
  -- Signing up without a booking link parks a new user in org #1 as 'pending'. Someone who signed up to start
  -- their own business shouldn't stay in org #1's waiting list, unless they actually asked org #1 for a cleaning.
  delete from public.org_members m
   where m.org_id = public.default_org_id() and m.user_id = auth.uid() and m.role = 'pending'
     and v_org <> public.default_org_id()
     and not exists (select 1 from public.booking_requests r
                      where r.org_id = public.default_org_id() and r.requester_id = auth.uid());
  return v_org;
end $$;

