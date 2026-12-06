-- Source-backed web scans and explicit provenance for property photos.
create table public.property_scans (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  triggered_by uuid references public.users(id) on delete set null,
  provider text not null default 'tinyfish',
  status text not null default 'running' check (status in ('running','completed','partial','failed')),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  sources_found integer not null default 0 check (sources_found >= 0),
  documents_found integer not null default 0 check (documents_found >= 0),
  search_failures integer not null default 0 check (search_failures >= 0),
  error_summary text
);

create table public.property_sources (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  scan_id uuid not null references public.property_scans(id) on delete cascade,
  source_type text not null check (source_type in ('official','property_site','reddit','review_platform','other')),
  site_name text not null,
  title text not null,
  source_url text not null,
  excerpt text not null default '',
  search_query text,
  retrieved_at timestamptz not null default now(),
  match_status text not null default 'unreviewed' check (match_status in ('unreviewed','possible_match','confirmed_match','not_a_match')),
  metadata jsonb not null default '{}'
);

create table public.property_documents (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  scan_id uuid not null references public.property_scans(id) on delete cascade,
  source_id uuid references public.property_sources(id) on delete set null,
  title text not null,
  document_type text not null default 'Public document',
  document_url text not null,
  source_url text not null,
  retrieved_at timestamptz not null default now(),
  document_date date,
  expiry_date date,
  match_status text not null default 'unreviewed' check (match_status in ('unreviewed','possible_match','confirmed_match','not_a_match'))
);

create index property_scans_property_date_idx on public.property_scans(property_id, started_at desc);
create index property_sources_property_date_idx on public.property_sources(property_id, retrieved_at desc);
create index property_documents_property_date_idx on public.property_documents(property_id, retrieved_at desc);

alter table public.property_scans enable row level security;
alter table public.property_sources enable row level security;
alter table public.property_documents enable row level security;

create policy property_scans_public_read on public.property_scans for select
using (exists(select 1 from public.properties p where p.id=property_id and p.published));
create policy property_scans_staff_write on public.property_scans for all
using (public.is_staff()) with check (public.is_staff());

create policy property_sources_public_read on public.property_sources for select
using (exists(select 1 from public.properties p where p.id=property_id and p.published));
create policy property_sources_staff_write on public.property_sources for all
using (public.is_staff()) with check (public.is_staff());

create policy property_documents_public_read on public.property_documents for select
using (exists(select 1 from public.properties p where p.id=property_id and p.published));
create policy property_documents_staff_write on public.property_documents for all
using (public.is_staff()) with check (public.is_staff());

grant select on public.property_scans, public.property_sources, public.property_documents to anon, authenticated;
grant insert, update, delete on public.property_scans, public.property_sources, public.property_documents to authenticated;

alter table public.property_photos
  add column photo_source text not null default 'staff'
    check (photo_source in ('staff','owner','resident')),
  add column review_status text not null default 'approved'
    check (review_status in ('pending','approved','rejected'));

drop policy if exists photos_public_read on public.property_photos;
create policy photos_public_read on public.property_photos for select
using (review_status='approved' and exists(select 1 from public.properties p where p.id=property_id and p.published));

drop policy if exists property_photo_published_read on storage.objects;
create policy property_photo_published_read on storage.objects for select to anon,authenticated
using (bucket_id='property-photos' and exists(
  select 1 from public.property_photos ph join public.properties p on p.id=ph.property_id
  where ph.storage_path=name and ph.review_status='approved' and p.published
));
