-- Allow the authenticated chat UI to use the existing participant-scoped RLS
-- policies. These grants do not expose conversations to non-participants.
grant select on public.chat_requests, public.conversations, public.messages to authenticated;
grant insert on public.messages to authenticated;
grant update on public.conversations to authenticated;
grant insert on public.user_blocks, public.moderation_reports to authenticated;

-- Reassert access to the opt-in directory; the view includes only verified
-- residents of published properties who are available for questions.
grant select on public.public_resident_directory to authenticated;
