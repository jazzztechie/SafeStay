-- Allow PostgREST insert(..., return=representation) to read newly inserted sources/documents while parent scan is running.
drop policy if exists property_sources_discovery_read on public.property_sources;
create policy property_sources_discovery_read on public.property_sources for select to anon, authenticated
using (exists(
  select 1 from public.property_scans s
  where s.id = scan_id and s.status in ('running','completed','partial')
));

drop policy if exists property_documents_discovery_read on public.property_documents;
create policy property_documents_discovery_read on public.property_documents for select to anon, authenticated
using (exists(
  select 1 from public.property_scans s
  where s.id = scan_id and s.status in ('running','completed','partial')
));
