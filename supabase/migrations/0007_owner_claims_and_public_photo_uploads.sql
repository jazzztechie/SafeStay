create table public.property_claims (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  claimant_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  official_website_url text not null,
  claim_note text not null default '',
  evidence_path text not null,
  status text not null default 'pending' check (status in ('pending','verified','rejected')),
  reviewed_by uuid references public.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index property_claim_one_open_per_listing on public.property_claims(property_id)
  where status in ('pending','verified');
create index property_claims_review_queue_idx on public.property_claims(status,created_at);

alter table public.property_claims enable row level security;
create policy property_claims_owner_read on public.property_claims for select
using (claimant_id=auth.uid() or public.is_staff());
create policy property_claims_owner_submit on public.property_claims for insert
with check (claimant_id=auth.uid() and status='pending' and reviewed_by is null and reviewed_at is null);
create policy property_claims_staff_update on public.property_claims for update
using (public.is_staff()) with check (public.is_staff());
grant select, insert on public.property_claims to authenticated;
grant update on public.property_claims to authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('owner-claim-evidence','owner-claim-evidence',false,10485760,array['application/pdf','image/jpeg','image/png','image/webp'])
on conflict (id) do update set public=false;

create policy owner_claim_evidence_upload on storage.objects for insert to authenticated
with check (bucket_id='owner-claim-evidence' and (storage.foldername(name))[1]=auth.uid()::text);
create policy owner_claim_evidence_read on storage.objects for select to authenticated
using (bucket_id='owner-claim-evidence' and ((storage.foldername(name))[1]=auth.uid()::text or public.is_staff()));

create policy property_photo_verified_uploader_insert on public.property_photos for insert to authenticated
with check (
  uploaded_by=auth.uid() and review_status='pending' and (
    (photo_source='owner' and exists(select 1 from public.property_claims pc where pc.property_id=property_photos.property_id and pc.claimant_id=auth.uid() and pc.status='verified'))
    or
    (photo_source='resident' and exists(select 1 from public.resident_verifications rv where rv.property_id=property_photos.property_id and rv.user_id=auth.uid() and rv.status='verified'))
  )
);
revoke select on public.property_photos from anon, authenticated;
grant select (id,property_id,storage_path,caption,photo_source,review_status,created_at) on public.property_photos to anon, authenticated;
grant insert (property_id,storage_path,caption,uploaded_by,photo_source,review_status) on public.property_photos to authenticated;
grant update (review_status) on public.property_photos to authenticated;

create policy property_photo_verified_owner_upload on storage.objects for insert to authenticated
with check (
  bucket_id='property-photos' and (
    exists(select 1 from public.property_claims pc where pc.property_id::text=(storage.foldername(name))[1] and pc.claimant_id=auth.uid() and pc.status='verified' and pc.id::text=(storage.foldername(name))[2])
    or
    exists(select 1 from public.resident_verifications rv where rv.property_id::text=(storage.foldername(name))[1] and rv.user_id=auth.uid() and rv.status='verified' and rv.id::text=(storage.foldername(name))[2])
  )
);

create policy property_photo_staff_read on storage.objects for select to authenticated
using (bucket_id='property-photos' and public.is_staff());
