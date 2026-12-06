-- Scope owner/staff verification_checks policies to authenticated so anon reads do not touch verification_reports,
-- and allow public read of evidence_sources attached to published official/admin checks.
drop policy if exists verification_checks_owner_read on public.verification_checks;
create policy verification_checks_owner_read on public.verification_checks for select to authenticated
using (public.is_staff() or exists(
  select 1 from public.verification_reports vr
  where vr.id = verification_report_id and vr.requested_by = auth.uid()
));

drop policy if exists verification_checks_staff_write on public.verification_checks;
create policy verification_checks_staff_write on public.verification_checks for all to authenticated
using (public.is_staff()) with check (public.is_staff());

drop policy if exists evidence_owner_read on public.evidence_sources;
create policy evidence_owner_read on public.evidence_sources for select to authenticated
using (public.is_staff() or exists(
  select 1 from public.verification_checks vc
  join public.verification_reports vr on vr.id = vc.verification_report_id
  where vc.id = verification_check_id and vr.requested_by = auth.uid()
));

drop policy if exists evidence_staff_write on public.evidence_sources;
create policy evidence_staff_write on public.evidence_sources for all to authenticated
using (public.is_staff()) with check (public.is_staff());

drop policy if exists evidence_sources_public_read on public.evidence_sources;
create policy evidence_sources_public_read on public.evidence_sources for select to anon, authenticated
using (exists(
  select 1 from public.verification_checks vc
  join public.properties p on p.id = vc.property_id
  where vc.id = verification_check_id
    and vc.source_type in ('official_api','admin_verified')
    and p.published
));

grant select on public.evidence_sources to anon;
