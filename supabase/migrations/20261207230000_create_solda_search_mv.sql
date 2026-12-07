-- Narrow exact-count source for the public soldier search.
--
-- getSoldats() runs an exact count with ILIKE filters on nom/prenom. Counting
-- on public.solda reads the wide heap rows (including URLs and raw_data),
-- because GIN indexes require a heap recheck. This materialized view contains
-- only the four fields needed by the count: id, conflit, nom and prenom.
--
-- The paginated result query keeps reading public.solda for the complete
-- records. Refresh this view after every import; see
-- public.refresh_solda_search_mv() and supabase/README.md.
--
-- Security: materialized views do not support RLS. This view exposes only
-- id/conflit/nom/prenom, which are already publicly readable through the
-- "Public read access on solda" SELECT policy. If public.solda ever gets a
-- row-restrictive RLS policy, this view must be replaced (for example by a
-- regular table maintained by triggers) before it can keep exposing rows.

create materialized view if not exists public.solda_search_mv as
select id, conflit, nom, prenom
  from public.solda;

comment on materialized view public.solda_search_mv is
  'Narrow projection of public.solda used only for exact search counts. Refresh after imports.';
comment on column public.solda_search_mv.id is
  'Same identifier as public.solda.id (unique index required for concurrent refresh).';

create unique index if not exists solda_search_mv_id_idx
  on public.solda_search_mv (id);

create index if not exists solda_search_mv_conflit_idx
  on public.solda_search_mv (conflit);

do $$
declare
  trgm_schema text;
begin
  select n.nspname
    into trgm_schema
    from pg_extension e
    join pg_namespace n on n.oid = e.extnamespace
   where e.extname = 'pg_trgm';

  if trgm_schema is null then
    raise exception 'pg_trgm extension is not installed (run 20261207090000_add_solda_trigram_indexes.sql first)';
  end if;

  execute format(
    'create index if not exists solda_search_mv_nom_trgm_idx on public.solda_search_mv using gin (nom %I.gin_trgm_ops)',
    trgm_schema
  );
  execute format(
    'create index if not exists solda_search_mv_prenom_trgm_idx on public.solda_search_mv using gin (prenom %I.gin_trgm_ops)',
    trgm_schema
  );
end
$$;

analyze public.solda_search_mv;

-- Public read-only access. A materialized view cannot have RLS, so GRANT is
-- the only access control. PostgREST cannot write to a materialized view, but
-- writes are revoked explicitly so the permissions stay self-documenting.
revoke all on table public.solda_search_mv from public;
revoke all on table public.solda_search_mv from anon, authenticated;
grant select on table public.solda_search_mv to anon, authenticated;
grant select on table public.solda_search_mv to service_role;

-- Only the service role (import script) may refresh the view. The function is
-- SECURITY DEFINER so the import script can refresh without a direct database
-- password. REFRESH ... CONCURRENTLY cannot run inside a function, so this
-- takes a brief exclusive lock and blocks count reads while it runs.
create or replace function public.refresh_solda_search_mv()
returns void
language plpgsql
security definer
set search_path = ''
set statement_timeout = '5min'
as $$
begin
  refresh materialized view public.solda_search_mv;
  analyze public.solda_search_mv;
end;
$$;

comment on function public.refresh_solda_search_mv() is
  'Refreshes public.solda_search_mv after an import. Callable only by service_role.';

revoke all on function public.refresh_solda_search_mv() from public;
revoke all on function public.refresh_solda_search_mv() from anon, authenticated;
grant execute on function public.refresh_solda_search_mv() to service_role;

-- Make the new relation and function visible to PostgREST immediately.
notify pgrst, 'reload schema';
