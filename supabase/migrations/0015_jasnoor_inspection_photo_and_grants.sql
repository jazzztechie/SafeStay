-- Integrated from jasnoor branch without colliding with 0006_web_sources_and_photo_provenance.sql
-- or 0007_owner_claims_and_public_photo_uploads.sql.

drop policy if exists inspection_owner_signed_read on storage.objects;
create policy inspection_owner_signed_read
on storage.objects
for select
to authenticated
using (
  bucket_id = 'inspection-photos'
  and (storage.foldername(name))[1] = auth.uid()::text
);

grant select on public.properties, public.property_photos to anon, authenticated;
grant select on public.users to authenticated;
grant insert on public.community_questions, public.community_answers to authenticated;

grant select on public.verification_reports,
                public.verification_checks,
                public.evidence_sources,
                public.submitted_documents,
                public.photo_inspections,
                public.resident_verifications,
                public.moderation_reports,
                public.admin_audit_logs
  to authenticated;

grant insert, update on public.properties to authenticated;
grant insert on public.property_photos to authenticated;
grant insert, update on public.verification_checks to authenticated;
grant insert on public.evidence_sources to authenticated;
grant update on public.resident_verifications to authenticated;
grant update on public.moderation_reports to authenticated;
grant insert on public.admin_audit_logs to authenticated;
