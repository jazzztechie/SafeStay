-- Table privileges required by the app's authenticated Supabase client and
-- caller-JWT backend. Existing row-level security policies remain in force.

-- Public published listing reads, including the photo relation and Storage
-- policies which check the published property/photo metadata.
grant select on public.properties, public.property_photos to anon, authenticated;

-- Account role lookup for the authenticated staff API. RLS limits this to the
-- current user's row unless the caller is already staff.
grant select on public.users to authenticated;

-- Community questions are readable through the safe public views created in
-- migration 0003; authenticated users may submit questions and answers under
-- the insert RLS policies from migration 0001.
grant insert on public.community_questions, public.community_answers to authenticated;

-- Staff workspace reads. Its resident queue view is granted in migration 0004.
grant select on public.verification_reports,
                public.verification_checks,
                public.evidence_sources,
                public.submitted_documents,
                public.photo_inspections,
                public.resident_verifications,
                public.moderation_reports,
                public.admin_audit_logs
  to authenticated;

-- Staff actions. RLS policies continue to constrain these writes to staff,
-- owners, or assigned reviewers as defined in earlier migrations.
grant insert, update on public.properties to authenticated;
grant insert on public.property_photos to authenticated;
grant insert, update on public.verification_checks to authenticated;
grant insert on public.evidence_sources to authenticated;
grant update on public.resident_verifications to authenticated;
grant update on public.moderation_reports to authenticated;
grant insert on public.admin_audit_logs to authenticated;
