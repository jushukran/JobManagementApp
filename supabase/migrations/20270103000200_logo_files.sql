-- Lets an owner list and delete their own business's logo files. The Storage API looks a file up before deleting it, so with
-- no select policy a delete answered "ok" and left the file. The logo itself is served from the public bucket without this.
create policy org_assets_read on storage.objects for select to authenticated
  using (bucket_id = 'org-assets' and split_part(name, '/', 1) = (select public.current_org())::text and public.is_owner());

-- Only the logo check changes: the app sends '' for "no logo", which counted as a path in another business's folder, so
-- branding couldn't be saved without a logo and a logo couldn't be removed.
create or replace function public.update_organization(p_slug text, p_timezone text, p_brand_primary text, p_brand_accent text, p_brand_header text, p_logo_path text)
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
  if nullif(p_logo_path, '') is not null and split_part(p_logo_path, '/', 1) <> v_org::text then
    raise exception 'the logo must be in this business''s folder';
  end if;
  update public.organizations
     set slug = lower(p_slug), timezone = p_timezone,
         brand_primary = nullif(p_brand_primary, ''), brand_accent = nullif(p_brand_accent, ''),
         brand_header = nullif(p_brand_header, ''), logo_path = nullif(p_logo_path, '')
   where id = v_org;
end $$;
