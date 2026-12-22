-- Stèle illustrations for the public soldier detail pages.
-- Already applied in the target Supabase project; kept here for reproducibility.
-- Idempotent: safe to re-run if a fresh environment needs to be provisioned.

create table if not exists public.solda_tomb_images (
  id            uuid primary key default gen_random_uuid(),
  soldier_id    uuid not null references public.solda(id) on delete cascade,
  storage_path  text not null,
  tomb_type     text,
  position      int  not null default 1,
  source_file   text not null,
  source_row    int  not null,
  import_batch  text not null,
  created_at    timestamptz not null default now(),
  unique (soldier_id, position),
  unique (source_file, source_row)
);
alter table public.solda_tomb_images enable row level security;
drop policy if exists "public read" on public.solda_tomb_images;
create policy "public read" on public.solda_tomb_images for select using (true);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('soldier-tombs', 'soldier-tombs', true, 1048576, array['image/webp'])
on conflict (id) do nothing;
