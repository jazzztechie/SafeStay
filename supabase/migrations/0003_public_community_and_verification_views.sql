-- Public views intentionally omit auth user UUIDs and private verification fields.
drop policy if exists questions_public_read on public.community_questions;
drop policy if exists answers_public_read on public.community_answers;

create view public.public_community_questions with (security_barrier=true) as
  select q.id, q.property_id, q.body, q.status, q.created_at
  from public.community_questions q
  join public.properties p on p.id=q.property_id
  where q.status='published' and p.published;
grant select on public.public_community_questions to anon, authenticated;

create view public.public_community_answers with (security_barrier=true) as
  select a.id, a.question_id, a.body, a.created_at,
    coalesce(ap.anonymous_id,'Community member') as contributor,
    coalesce(ap.verification_status,'unverified') as verification_status
  from public.community_answers a
  join public.community_questions q on q.id=a.question_id
  join public.properties p on p.id=q.property_id
  left join public.anonymous_profiles ap on ap.user_id=a.author_id and ap.property_id=q.property_id
  where a.status='published' and q.status='published' and p.published;
grant select on public.public_community_answers to anon, authenticated;

-- Public report data can contain only source notes intended for publication.
create policy verification_checks_public_read on public.verification_checks for select
using (source_type in ('official_api','admin_verified') and exists(
  select 1 from public.properties p where p.id=property_id and p.published
));
