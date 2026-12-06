-- Allow progressive stage updates on property_scans while status remains 'running'.
drop policy if exists property_scans_public_finish on public.property_scans;
create policy property_scans_public_finish on public.property_scans for update to anon, authenticated
using (status = 'running')
with check (status in ('running','completed','partial','failed'));
