-- Simple soldier records for the Mémoire Musulmane MVP.
-- Run this migration in the target Supabase project before importing data.

create table if not exists public.solda (
  id            uuid primary key default gen_random_uuid(),
  conflit       text not null check (conflit in ('WWI', 'WWII', 'Indochina')),
  nom           text,
  prenom        text,
  date_deces    text,
  lieu_deces    text,
  fiche_url     text,
  sepulture_url text,
  source_file   text,
  source_id     text not null unique,
  raw_data      jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now()
);

comment on table public.solda is
  'Soldats musulmans importés des classeurs Excel (lecture seule publique).';
comment on column public.solda.source_id is
  'Identifiant stable de la ligne source (fichier + feuille + numéro de ligne), utilisé pour rendre les imports idempotents.';

create index if not exists solda_conflit_idx on public.solda (conflit);
create index if not exists solda_nom_idx on public.solda (nom);
create index if not exists solda_prenom_idx on public.solda (prenom);

-- Public read-only access. Writes remain reserved to the service role used by
-- the import script; no INSERT/UPDATE/DELETE policy is created.
alter table public.solda enable row level security;

drop policy if exists "Public read access on solda" on public.solda;
create policy "Public read access on solda"
  on public.solda
  for select
  to anon, authenticated
  using (true);

revoke all on table public.solda from anon, authenticated;
grant select on table public.solda to anon, authenticated;
