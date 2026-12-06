-- Grant explicit table privileges for 0001-0005 tables while keeping RLS and 0005/0007 restrictions intact.
grant usage on schema public to anon, authenticated;

grant select on public.properties to anon, authenticated;
grant insert, update, delete on public.properties to authenticated;

grant select on public.verification_checks, public.reddit_discussions to anon, authenticated;
grant insert, update, delete on public.verification_checks, public.reddit_discussions to authenticated;

grant select, insert, update, delete on public.evidence_sources to authenticated;

grant select, insert, update on public.users to authenticated;
grant select, insert, update on public.verification_reports, public.submitted_documents, public.photo_inspections to authenticated;
grant select, insert, update on public.resident_verifications, public.anonymous_profiles to authenticated;
grant select, insert, update on public.community_questions, public.community_answers to authenticated;

-- Chat requests and conversations remain insertable only via SECURITY DEFINER RPCs (0005).
grant select, update on public.chat_requests, public.conversations to authenticated;
grant select, insert on public.messages to authenticated;

grant select, insert, update, delete on public.saved_properties, public.user_blocks to authenticated;
grant select, insert, update on public.moderation_reports to authenticated;
grant select, insert on public.admin_audit_logs to authenticated;
