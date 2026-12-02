-- SafeStay initial schema. Apply with Supabase CLI after reviewing in your project.
create extension if not exists pgcrypto;

create table public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'student' check (role in ('student','resident','admin','moderator')),
  display_name text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.properties (
  id uuid primary key default gen_random_uuid(), name text not null, address text not null,
  city text not null, locality text not null, nearby_college text,
  monthly_rent integer check (monthly_rent is null or monthly_rent >= 0),
  property_type text check (property_type is null or property_type in ('girls_pg','boys_pg','co_living','hostel')),
  sharing_type text check (sharing_type is null or sharing_type in ('single','double','triple','other')),
  amenities text[] not null default '{}', published boolean not null default false,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.property_photos (
  id uuid primary key default gen_random_uuid(), property_id uuid not null references public.properties(id) on delete cascade,
  storage_path text not null, caption text, uploaded_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create table public.verification_reports (
  id uuid primary key default gen_random_uuid(), property_id uuid references public.properties(id) on delete set null,
  requested_by uuid not null default auth.uid() references public.users(id) on delete cascade,
  property_name text not null, address text not null, city text not null, locality text not null, owner_name text,
  source_type text not null default 'user_request' check (source_type in ('user_request','admin_review','api')),
  summary_status text not null default 'needs_verification' check (summary_status in ('records_available','potential_concerns','information_unavailable','further_verification_recommended')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.verification_checks (
  id uuid primary key default gen_random_uuid(), property_id uuid references public.properties(id) on delete cascade,
  verification_report_id uuid not null references public.verification_reports(id) on delete cascade,
  category text not null, status text not null check (status in ('record_found','not_found','could_not_check','needs_verification')),
  description text not null, source_type text not null check (source_type in ('official_api','portal_reference','submitted_document','admin_verified')),
  record_date date, retrieved_at timestamptz not null default now(), reviewer_id uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create table public.evidence_sources (
  id uuid primary key default gen_random_uuid(), verification_check_id uuid not null references public.verification_checks(id) on delete cascade,
  source_url text, document_id uuid, title text, notes text, created_at timestamptz not null default now()
);
create table public.submitted_documents (
  id uuid primary key default gen_random_uuid(), property_id uuid references public.properties(id) on delete cascade,
  verification_report_id uuid references public.verification_reports(id) on delete cascade,
  submitted_by uuid not null default auth.uid() references public.users(id) on delete cascade,
  storage_path text not null, document_type text not null, review_status text not null default 'needs_verification'
    check (review_status in ('needs_verification','record_found','not_found','could_not_check')),
  reviewed_by uuid references public.users(id) on delete set null, reviewed_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.evidence_sources add constraint evidence_document_fk foreign key (document_id) references public.submitted_documents(id) on delete set null;
create table public.photo_inspections (
  id uuid primary key default gen_random_uuid(), property_id uuid references public.properties(id) on delete set null,
  submitted_by uuid not null default auth.uid() references public.users(id) on delete cascade,
  storage_path text not null, category text not null, observation text, explanation text,
  confidence numeric(5,4) check (confidence is null or (confidence >= 0 and confidence <= 1)),
  next_step text, model_id text, model_status text not null default 'unavailable' check (model_status in ('complete','unavailable','failed','pending')),
  created_at timestamptz not null default now()
);
-- Sensitive association evidence is never joined into the public anonymous profile.
create table public.resident_verifications (
  id uuid primary key default gen_random_uuid(), user_id uuid not null unique references public.users(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete cascade,
  private_storage_path text, private_notes text,
  status text not null default 'pending' check (status in ('pending','verified','rejected')),
  reviewed_by uuid references public.users(id) on delete set null, reviewed_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.anonymous_profiles (
  id uuid primary key default gen_random_uuid(), user_id uuid not null unique references public.users(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete cascade,
  anonymous_id text not null unique, verification_status text not null default 'unverified' check (verification_status in ('pending','verified','unverified')),
  optional_bio text check (char_length(optional_bio) <= 240), available_for_questions boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.community_questions (
  id uuid primary key default gen_random_uuid(), property_id uuid not null references public.properties(id) on delete cascade,
  asked_by uuid not null default auth.uid() references public.users(id) on delete cascade,
  body text not null check (char_length(body) between 5 and 2000), status text not null default 'published' check (status in ('published','hidden','removed')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.community_answers (
  id uuid primary key default gen_random_uuid(), question_id uuid not null references public.community_questions(id) on delete cascade,
  author_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 3000), status text not null default 'published' check (status in ('published','hidden','removed')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.chat_requests (
  id uuid primary key default gen_random_uuid(), requester_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  resident_id uuid not null references public.users(id) on delete cascade, property_id uuid not null references public.properties(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted','rejected','cancelled')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), check (requester_id <> resident_id)
);
create table public.conversations (
  id uuid primary key default gen_random_uuid(), chat_request_id uuid not null unique references public.chat_requests(id) on delete cascade,
  status text not null default 'active' check (status in ('active','ended')), created_at timestamptz not null default now(), ended_at timestamptz
);
create table public.messages (
  id uuid primary key default gen_random_uuid(), conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000), created_at timestamptz not null default now()
);
create table public.reddit_discussions (
  id uuid primary key default gen_random_uuid(), property_id uuid not null references public.properties(id) on delete cascade,
  reddit_post_id text not null, title text not null, excerpt text, subreddit text not null, published_at timestamptz,
  original_url text not null, retrieved_at timestamptz not null default now(), unique(property_id, reddit_post_id)
);
create table public.saved_properties (
  user_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete cascade, created_at timestamptz not null default now(),
  primary key(user_id, property_id)
);
create table public.moderation_reports (
  id uuid primary key default gen_random_uuid(), reporter_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  target_type text not null check (target_type in ('user','question','answer','message')),
  target_id uuid not null, reason text not null check (char_length(reason) between 3 and 1000),
  status text not null default 'open' check (status in ('open','reviewing','resolved','dismissed')),
  reviewed_by uuid references public.users(id) on delete set null, created_at timestamptz not null default now()
);
create table public.user_blocks (
  blocker_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  blocked_id uuid not null references public.users(id) on delete cascade, created_at timestamptz not null default now(),
  primary key(blocker_id, blocked_id), check (blocker_id <> blocked_id)
);
create table public.admin_audit_logs (
  id uuid primary key default gen_random_uuid(), actor_id uuid not null references public.users(id) on delete restrict,
  action text not null, target_type text not null, target_id uuid, details jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create index properties_search_idx on public.properties using gin (to_tsvector('simple', coalesce(name,'') || ' ' || coalesce(city,'') || ' ' || coalesce(locality,'') || ' ' || coalesce(nearby_college,'')));
create index properties_filters_idx on public.properties(city, locality, property_type, monthly_rent) where published;
create index verification_checks_report_idx on public.verification_checks(verification_report_id, category);
create index community_questions_property_idx on public.community_questions(property_id, created_at desc) where status = 'published';
create index community_answers_question_idx on public.community_answers(question_id, created_at) where status = 'published';
create index messages_conversation_idx on public.messages(conversation_id, created_at);
create index resident_verification_property_idx on public.resident_verifications(property_id, status);

create or replace function public.is_staff() returns boolean language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.users where id = auth.uid() and role in ('admin','moderator'));
$$;
create or replace function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.users where id = auth.uid() and role = 'admin');
$$;
create or replace function public.is_conversation_member(cid uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.conversations c join public.chat_requests r on r.id=c.chat_request_id where c.id=cid and auth.uid() in (r.requester_id,r.resident_id));
$$;
create or replace function public.has_accepted_chat(resident uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.resident_verifications rv where rv.user_id=resident and rv.status='verified');
$$;

alter table public.users enable row level security;
alter table public.properties enable row level security;
alter table public.property_photos enable row level security;
alter table public.verification_reports enable row level security;
alter table public.verification_checks enable row level security;
alter table public.evidence_sources enable row level security;
alter table public.submitted_documents enable row level security;
alter table public.photo_inspections enable row level security;
alter table public.resident_verifications enable row level security;
alter table public.anonymous_profiles enable row level security;
alter table public.community_questions enable row level security;
alter table public.community_answers enable row level security;
alter table public.chat_requests enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.reddit_discussions enable row level security;
alter table public.saved_properties enable row level security;
alter table public.moderation_reports enable row level security;
alter table public.user_blocks enable row level security;
alter table public.admin_audit_logs enable row level security;

create policy users_self_select on public.users for select using (id=auth.uid() or public.is_admin());
create policy users_self_insert on public.users for insert with check (id=auth.uid() and role in ('student','resident'));
create policy users_self_update on public.users for update using (id=auth.uid()) with check (id=auth.uid() and role in ('student','resident'));
create policy properties_public_read on public.properties for select using (published or public.is_staff());
create policy properties_staff_write on public.properties for all using (public.is_staff()) with check (public.is_staff());
create policy photos_public_read on public.property_photos for select using (exists(select 1 from public.properties p where p.id=property_id and p.published));
create policy photos_staff_write on public.property_photos for all using (public.is_staff()) with check (public.is_staff());
create policy verification_owner_read on public.verification_reports for select using (requested_by=auth.uid() or public.is_staff());
create policy verification_owner_create on public.verification_reports for insert with check (requested_by=auth.uid());
create policy verification_checks_owner_read on public.verification_checks for select using (public.is_staff() or exists(select 1 from public.verification_reports vr where vr.id=verification_report_id and vr.requested_by=auth.uid()));
create policy verification_checks_staff_write on public.verification_checks for all using (public.is_staff()) with check (public.is_staff());
create policy evidence_owner_read on public.evidence_sources for select using (public.is_staff() or exists(select 1 from public.verification_checks vc join public.verification_reports vr on vr.id=vc.verification_report_id where vc.id=verification_check_id and vr.requested_by=auth.uid()));
create policy evidence_staff_write on public.evidence_sources for all using (public.is_staff()) with check (public.is_staff());
create policy documents_owner_read on public.submitted_documents for select using (submitted_by=auth.uid() or public.is_staff());
create policy documents_owner_insert on public.submitted_documents for insert with check (submitted_by=auth.uid());
create policy documents_admin_update on public.submitted_documents for update using (public.is_admin()) with check (public.is_admin());
create policy inspections_owner_read on public.photo_inspections for select using (submitted_by=auth.uid() or public.is_staff());
create policy inspections_owner_insert on public.photo_inspections for insert with check (submitted_by=auth.uid());
create policy resident_private_read on public.resident_verifications for select using (user_id=auth.uid() or public.is_admin());
create policy resident_private_insert on public.resident_verifications for insert with check (user_id=auth.uid() and status='pending');
create policy resident_private_admin_update on public.resident_verifications for update using (public.is_admin()) with check (public.is_admin());
create policy anon_profiles_owner_read on public.anonymous_profiles for select using (user_id=auth.uid() or public.is_admin());
create policy anon_profiles_owner_update on public.anonymous_profiles for update using (user_id=auth.uid()) with check (user_id=auth.uid());
create policy anon_profiles_admin_insert on public.anonymous_profiles for insert with check (public.is_admin());
create policy questions_public_read on public.community_questions for select using (status='published');
create policy questions_owner_insert on public.community_questions for insert with check (asked_by=auth.uid());
create policy questions_owner_update on public.community_questions for update using (asked_by=auth.uid() or public.is_staff()) with check (asked_by=auth.uid() or public.is_staff());
create policy answers_public_read on public.community_answers for select using (status='published');
create policy answers_owner_insert on public.community_answers for insert with check (author_id=auth.uid());
create policy answers_owner_update on public.community_answers for update using (author_id=auth.uid() or public.is_staff()) with check (author_id=auth.uid() or public.is_staff());
create policy requests_participant_read on public.chat_requests for select using (requester_id=auth.uid() or resident_id=auth.uid());
create policy requests_authenticated_create on public.chat_requests for insert with check (requester_id=auth.uid() and public.has_accepted_chat(resident_id) and not exists(select 1 from public.user_blocks b where (b.blocker_id=auth.uid() and b.blocked_id=resident_id) or (b.blocker_id=resident_id and b.blocked_id=auth.uid())));
create policy requests_resident_decide on public.chat_requests for update using (resident_id=auth.uid()) with check (resident_id=auth.uid() and status in ('accepted','rejected'));
create policy conversations_participant_read on public.conversations for select using (public.is_conversation_member(id));
create policy conversations_accepted_create on public.conversations for insert with check (exists(select 1 from public.chat_requests r where r.id=chat_request_id and r.status='accepted' and auth.uid() in (r.requester_id,r.resident_id)));
create policy messages_member_read on public.messages for select using (public.is_conversation_member(conversation_id));
create policy messages_member_send on public.messages for insert with check (sender_id=auth.uid() and public.is_conversation_member(conversation_id) and exists(select 1 from public.conversations c where c.id=conversation_id and c.status='active'));
create policy reddit_public_read on public.reddit_discussions for select using (exists(select 1 from public.properties p where p.id=property_id and p.published));
create policy reddit_staff_write on public.reddit_discussions for all using (public.is_staff()) with check (public.is_staff());
create policy saved_owner_all on public.saved_properties for all using (user_id=auth.uid()) with check (user_id=auth.uid());
create policy moderation_report_owner_create on public.moderation_reports for insert with check (reporter_id=auth.uid());
create policy moderation_report_owner_read on public.moderation_reports for select using (reporter_id=auth.uid() or public.is_staff());
create policy moderation_staff_update on public.moderation_reports for update using (public.is_staff()) with check (public.is_staff());
create policy blocks_owner_all on public.user_blocks for all using (blocker_id=auth.uid()) with check (blocker_id=auth.uid());
create policy audit_admin_read on public.admin_audit_logs for select using (public.is_admin());
create policy audit_admin_insert on public.admin_audit_logs for insert with check (public.is_admin() and actor_id=auth.uid());

-- Safe public projection deliberately omits auth user UUIDs and all private association data.
create view public.public_anonymous_profiles with (security_invoker=true) as
  select ap.anonymous_id, ap.property_id, ap.verification_status, ap.optional_bio, ap.available_for_questions
  from public.anonymous_profiles ap
  join public.properties p on p.id=ap.property_id
  where p.published;
grant select on public.public_anonymous_profiles to anon, authenticated;

-- Private document/identity storage policies should be applied to private buckets only.
-- Never make resident verification documents or inspection originals public.
