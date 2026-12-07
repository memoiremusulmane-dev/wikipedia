-- Speed up the public soldier search on public.solda.
--
-- The interface searches with ILIKE '%term%' on nom/prenom. The existing
-- btree indexes cannot serve a leading wildcard, so PostgreSQL falls back to a
-- sequential scan. pg_trgm GIN indexes make these leading-wildcard searches
-- indexable.
--
-- The migration is idempotent. It installs pg_trgm in the `extensions` schema
-- when needed, but also handles projects where the extension was already
-- enabled in another schema (for example `public`).
--
-- Note: regular CREATE INDEX takes a SHARE lock, which allows reads but blocks
-- writes while the index is built. The public interface only reads, and this
-- migration must not run while the import script is writing.

create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;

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
    raise exception 'pg_trgm extension is not installed';
  end if;

  execute format(
    'create index if not exists solda_nom_trgm_idx on public.solda using gin (nom %I.gin_trgm_ops)',
    trgm_schema
  );
  execute format(
    'create index if not exists solda_prenom_trgm_idx on public.solda using gin (prenom %I.gin_trgm_ops)',
    trgm_schema
  );
end
$$;

-- Refresh planner statistics so the new indexes are used immediately.
analyze public.solda;
