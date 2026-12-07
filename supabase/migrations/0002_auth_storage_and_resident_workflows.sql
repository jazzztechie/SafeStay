-- Auth bootstrap keeps public account records free of identity verification data.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.users(id, role) values(new.id, 'student') on conflict (id) do nothing;
  return new;
end;
$$;
create trigger on_auth_user_created after insert on auth.users
for each row execute procedure public.handle_new_user();

-- Private Storage buckets. Uploads are scoped to an owner folder; staff access
-- is limited to admin/moderator roles and never makes an object public.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values
 ('submitted-documents','submitted-documents',false,10485760,array['application/pdf','image/jpeg','image/png','image/webp']),
 ('resident-verification','resident-verification',false,10485760,array['application/pdf','image/jpeg','image/png','image/webp']),
 ('inspection-photos','inspection-photos',false,10485760,array['image/jpeg','image/png','image/webp']),
 ('property-photos','property-photos',false,15728640,array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public=false;

create policy submitted_owner_upload on storage.objects for insert to authenticated
with check (bucket_id='submitted-documents' and (storage.foldername(name))[1]=auth.uid()::text);
create policy submitted_owner_read on storage.objects for select to authenticated
using (bucket_id='submitted-documents' and ((storage.foldername(name))[1]=auth.uid()::text or public.is_admin()));
create policy resident_evidence_owner_upload on storage.objects for insert to authenticated
with check (bucket_id='resident-verification' and (storage.foldername(name))[1]=auth.uid()::text);
create policy resident_evidence_owner_read on storage.objects for select to authenticated
using (bucket_id='resident-verification' and ((storage.foldername(name))[1]=auth.uid()::text or public.is_admin()));
create policy inspection_owner_upload on storage.objects for insert to authenticated
with check (bucket_id='inspection-photos' and (storage.foldername(name))[1]=auth.uid()::text);
create policy inspection_owner_read on storage.objects for select to authenticated
using (bucket_id='inspection-photos' and ((storage.foldername(name))[1]=auth.uid()::text or public.is_staff()));
create policy property_photo_published_read on storage.objects for select to anon,authenticated
using (bucket_id='property-photos' and exists(
  select 1 from public.property_photos ph join public.properties p on p.id=ph.property_id
  where ph.storage_path=storage.objects.name and p.published
));
create policy property_photo_staff_insert on storage.objects for insert to authenticated
with check (bucket_id='property-photos' and public.is_staff());
create policy property_photo_staff_update on storage.objects for update to authenticated
using (bucket_id='property-photos' and public.is_staff()) with check (bucket_id='property-photos' and public.is_staff());
create policy property_photo_staff_delete on storage.objects for delete to authenticated
using (bucket_id='property-photos' and public.is_staff());

create sequence if not exists public.resident_number_seq start 1000;
create or replace function public.publish_verified_resident() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status='verified' and (tg_op='INSERT' or old.status is distinct from new.status) then
    update public.users set role='resident', updated_at=now() where id=new.user_id;
    insert into public.anonymous_profiles(user_id,property_id,anonymous_id,verification_status)
    values(new.user_id,new.property_id,'Resident #'||nextval('public.resident_number_seq')::text,'verified')
    on conflict (user_id) do update set property_id=excluded.property_id, verification_status='verified', updated_at=now();
  elsif new.status='rejected' then
    update public.anonymous_profiles set verification_status='unverified', updated_at=now() where user_id=new.user_id;
  end if;
  return new;
end;
$$;
create trigger resident_verification_published after insert or update of status on public.resident_verifications
for each row execute procedure public.publish_verified_resident();

create or replace view public.public_anonymous_profiles with (security_barrier=true) as
  select ap.anonymous_id, ap.property_id, ap.verification_status, ap.optional_bio, ap.available_for_questions
  from public.anonymous_profiles ap join public.properties p on p.id=ap.property_id
  where p.published;
grant select on public.public_anonymous_profiles to anon, authenticated;

create or replace view public.public_resident_directory with (security_barrier=true) as
  select ap.id, ap.anonymous_id, ap.property_id, ap.verification_status, ap.optional_bio
  from public.anonymous_profiles ap join public.properties p on p.id=ap.property_id
  where p.published and ap.verification_status='verified' and ap.available_for_questions;
grant select on public.public_resident_directory to authenticated;

create or replace function public.request_resident_chat(target_profile uuid, target_property uuid)
returns uuid language plpgsql security definer set search_path=public as $$
declare resident_user uuid; created_request uuid;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select user_id into resident_user from public.anonymous_profiles
    where id=target_profile and property_id=target_property and verification_status='verified' and available_for_questions;
  if resident_user is null or resident_user=auth.uid() then raise exception 'Resident is unavailable'; end if;
  if exists(select 1 from public.user_blocks b where (b.blocker_id=auth.uid() and b.blocked_id=resident_user) or (b.blocker_id=resident_user and b.blocked_id=auth.uid())) then raise exception 'Resident is unavailable'; end if;
  insert into public.chat_requests(requester_id,resident_id,property_id) values(auth.uid(),resident_user,target_property) returning id into created_request;
  return created_request;
end;
$$;
revoke all on function public.request_resident_chat(uuid,uuid) from public;
grant execute on function public.request_resident_chat(uuid,uuid) to authenticated;
