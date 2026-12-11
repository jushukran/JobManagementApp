-- Multi-tenant phase 5 (docs/saas-plan.md §4): job photos are stored as <org_id>/<job_id>/<file>.
--
-- Transition: the old form <job_id>/<file> stays valid, so photos taken before this change keep working and
-- expire under the normal retention (30/90 days; purge_old_job_photos reads the job through job_id_from_path,
-- which understands both forms). Nothing is moved: renaming would need the secret key and would restart the
-- retention clock (it counts from the object's created_at). A later migration drops the old form once no
-- old-form object is left (live: 3 test photos from 2026-12-09, gone by 2027-03-09 at the latest).
--
-- The org prefix must be the caller's current org on every read, upload and delete. can_view_job /
-- can_work_job already keep the job inside that org; the prefix check stops a file being filed under, or
-- read through, another org's folder.

-- <org>/<job>/<file> → the job (second segment); <job>/<file> → the first. Anything else → null (no access).
create or replace function public.job_id_from_path(p_name text) returns uuid
language plpgsql immutable as $$
begin
  if array_length(string_to_array(p_name, '/'), 1) >= 3 then
    return split_part(p_name, '/', 2)::uuid;
  end if;
  return split_part(p_name, '/', 1)::uuid;
exception when invalid_text_representation then
  return null;
end $$;

-- New-form names must sit in the caller's current org; old-form names have no prefix to check.
create function public.photo_path_in_org(p_name text) returns boolean
language sql stable set search_path = public as $$
  select case when array_length(string_to_array(p_name, '/'), 1) >= 3
              then split_part(p_name, '/', 1) = (select public.current_org())::text
              else true end
$$;

drop policy job_photos_read on storage.objects;
create policy job_photos_read on storage.objects
  for select to authenticated
  using (bucket_id = 'job-photos' and public.photo_path_in_org(name)
         and public.can_view_job(public.job_id_from_path(name)));

drop policy job_photos_upload on storage.objects;
create policy job_photos_upload on storage.objects
  for insert to authenticated
  with check (bucket_id = 'job-photos' and public.photo_path_in_org(name)
              and public.can_work_job(public.job_id_from_path(name))
              and (public.is_owner() or public.job_photo_rule(public.job_id_from_path(name)) <> 'none'));

drop policy job_photos_delete on storage.objects;
create policy job_photos_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'job-photos' and public.photo_path_in_org(name)
         and public.can_work_job(public.job_id_from_path(name))
         and (public.is_owner() or owner_id = auth.uid()::text));

-- job_photos.storage_path names its own job, in either form, and its own org in the new form.
do $$
declare
  c text;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.job_photos'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) like '%storage_path%'
  loop
    execute format('alter table public.job_photos drop constraint %I', c);
  end loop;
end $$;
alter table public.job_photos add constraint job_photos_path_check check (
  (array_length(string_to_array(storage_path, '/'), 1) = 2 and split_part(storage_path, '/', 1) = job_id::text)
  or (array_length(string_to_array(storage_path, '/'), 1) = 3
      and split_part(storage_path, '/', 1) = org_id::text and split_part(storage_path, '/', 2) = job_id::text));

revoke execute on function public.photo_path_in_org(text) from public, anon;
grant  execute on function public.photo_path_in_org(text) to authenticated, cleanops_definer;
