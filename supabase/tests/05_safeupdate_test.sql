-- Supabase rejects UPDATE/DELETE without WHERE (pg_safeupdate) on API requests; local Postgres
-- doesn't load it, so scan the final function bodies instead. Runs after 04 in the same database.

\set QUIET on
\o /dev/null
set client_min_messages = warning;

create function pg_temp.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok   %', p_what;
end $$;

-- Each UPDATE ... SET or DELETE FROM statement, up to its semicolon, with comments stripped.
create temp view unguarded as
select p.proname, s.stmt
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
cross join lateral (
  select m[1] as stmt
  from regexp_matches(regexp_replace(p.prosrc, '--[^\n]*', '', 'g'),
                      '((?:\mupdate\s+[\w.]+\s+set\M|\mdelete\s+from\M)[^;]*;)', 'gi') as m
) s
where p.prolang = (select oid from pg_language where lanname = 'plpgsql')
  and s.stmt !~* '\mwhere\M';

\o
select proname, left(regexp_replace(stmt, '\s+', ' ', 'g'), 120) as statement from unguarded;
\o /dev/null
select pg_temp.check((select count(*) from unguarded) = 0, 'every UPDATE/DELETE in a function has a WHERE');

-- The fixed numbering still hands out consecutive numbers (per org, so as an org's owner).
select set_config('request.jwt.claim.sub', (select id::text from auth.users where email = 'owner@test'), false);
select pg_temp.check(
  (select public.next_number('pay')) < (select public.next_number('pay')),
  'next_number still increments');

\echo 'ALL SAFEUPDATE CHECKS PASSED'
