-- Minimal stand-in for the parts of Supabase's auth schema and roles the migrations rely on,
-- so they can be tested against a plain local Postgres. Never run this against Supabase.

create role anon nologin;
create role authenticated nologin;

create schema auth;
create table auth.users (
  id                  uuid primary key default gen_random_uuid(),
  email               text,
  phone               text,
  encrypted_password  text,
  banned_until        timestamptz,
  raw_user_meta_data  jsonb default '{}'::jsonb
);
-- Sign-in sessions; Supabase keys refresh tokens by user id as text.
create table auth.sessions (
  id       uuid primary key default gen_random_uuid(),
  user_id  uuid not null references auth.users (id) on delete cascade
);
create table auth.refresh_tokens (
  id          bigserial primary key,
  user_id     varchar(255),
  session_id  uuid references auth.sessions (id) on delete cascade
);

-- Supabase reads the caller's id from the JWT; tests set it with set_config('request.jwt.claim.sub', …).
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

-- The token's other claims, such as aal (aal1 = password only, aal2 = password and code). Unset counts as password only.
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
-- Authenticators for two-step sign-in. No API role may read it.
create table auth.mfa_factors (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  factor_type  text not null default 'totp',
  status       text not null check (status in ('unverified', 'verified'))
);

grant usage on schema auth, public to anon, authenticated;
grant execute on function auth.uid(), auth.jwt() to anon, authenticated;

-- Supabase's default privileges: API roles get table rights, RLS does the filtering.
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;

-- Minimal stand-in for Supabase Storage's tables (RLS is on by default there too).
create schema storage;
create table storage.buckets (
  id                  text primary key,
  name                text not null,
  public              boolean default false,
  file_size_limit     bigint,
  allowed_mime_types  text[]
);
create table storage.objects (
  id         uuid primary key default gen_random_uuid(),
  bucket_id  text references storage.buckets (id),
  name       text not null,
  owner_id   text default auth.uid()::text,
  created_at timestamptz default now(),
  unique (bucket_id, name)
);
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated;
grant select, insert, update, delete on storage.objects to anon, authenticated;
grant select on storage.buckets to anon, authenticated;

-- Supabase's server-side role (Edge Functions with the service key). Bypasses RLS.
create role service_role nologin bypassrls;
grant usage on schema public, auth, storage to service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
