-- Minimal stand-in for the parts of Supabase's auth schema and roles the migrations rely on,
-- so they can be tested against a plain local Postgres. Never run this against Supabase.

create role anon nologin;
create role authenticated nologin;

create schema auth;
create table auth.users (
  id                  uuid primary key default gen_random_uuid(),
  email               text,
  raw_user_meta_data  jsonb default '{}'::jsonb
);

-- Supabase reads the caller's id from the JWT; tests set it with set_config('request.jwt.claim.sub', …).
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

grant usage on schema auth, public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;

-- Supabase's default privileges: API roles get table rights, RLS does the filtering.
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;
