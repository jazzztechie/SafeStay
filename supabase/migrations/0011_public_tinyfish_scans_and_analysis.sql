-- Enable public scan-first PG discovery, saved scan analysis, and user saved_scans for the dashboard.
alter table public.property_scans
  add column if not exists analysis jsonb not null default '{}'::jsonb,
  add column if not exists scan_kind text not null default 'property'
    check (scan_kind in ('property','area_discovery'));

create table if not exists public.saved_scans (
  user_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  scan_id uuid not null references public.property_scans(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, scan_id)
);

alter table public.saved_scans enable row level security;

drop policy if exists saved_scans_owner_all on public.saved_scans;
create policy saved_scans_owner_all on public.saved_scans for all to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());

grant select, insert, delete on public.saved_scans to authenticated;

drop policy if exists property_scans_discovery_read on public.property_scans;
create policy property_scans_discovery_read on public.property_scans for select to anon, authenticated
using (property_id is null and search_name is not null and status in ('running','completed','partial','failed'));

drop policy if exists property_sources_discovery_read on public.property_sources;
create policy property_sources_discovery_read on public.property_sources for select to anon, authenticated
using (exists(
  select 1 from public.property_scans s
  where s.id = scan_id and s.property_id is null and s.status in ('completed','partial')
));

drop policy if exists property_documents_discovery_read on public.property_documents;
create policy property_documents_discovery_read on public.property_documents for select to anon, authenticated
using (exists(
  select 1 from public.property_scans s
  where s.id = scan_id and s.property_id is null and s.status in ('completed','partial')
));

-- Allow backend-triggered public scans to persist while status='running', locking once finished.
drop policy if exists property_scans_public_insert on public.property_scans;
create policy property_scans_public_insert on public.property_scans for insert to anon, authenticated
with check (
  status = 'running'
  and search_name is not null
  and (triggered_by is null or triggered_by = auth.uid())
  and (
    property_id is null
    or exists(select 1 from public.properties p where p.id = property_id and p.published)
  )
);

drop policy if exists property_scans_public_finish on public.property_scans;
create policy property_scans_public_finish on public.property_scans for update to anon, authenticated
using (status = 'running')
with check (status in ('completed','partial','failed'));

drop policy if exists property_sources_public_insert on public.property_sources;
create policy property_sources_public_insert on public.property_sources for insert to anon, authenticated
with check (exists(
  select 1 from public.property_scans s
  where s.id = scan_id and s.status = 'running'
));

drop policy if exists property_documents_public_insert on public.property_documents;
create policy property_documents_public_insert on public.property_documents for insert to anon, authenticated
with check (exists(
  select 1 from public.property_scans s
  where s.id = scan_id and s.status = 'running'
));

grant insert, update on public.property_scans to anon, authenticated;
grant insert on public.property_sources, public.property_documents to anon, authenticated;
