-- Ported from jasnoor branch (0008-0011):
-- 1) Fix Storage published-photo RLS policy where unqualified `name` resolved to properties.name.
drop policy if exists property_photo_published_read on storage.objects;

create policy property_photo_published_read on storage.objects
  for select to anon, authenticated
  using (
    bucket_id = 'property-photos'
    and exists (
      select 1
      from public.property_photos ph
      join public.properties p on p.id = ph.property_id
      where ph.storage_path = storage.objects.name
        and p.published = true
    )
  );

-- 2) Ensure authenticated app access to private anonymous resident chat,
--    public_resident_directory, anonymous_profiles, and resident_verifications
--    while keeping participant/owner RLS policies intact.
grant select on public.chat_requests, public.conversations, public.messages to authenticated;
grant insert on public.messages to authenticated;
grant update on public.conversations to authenticated;
grant insert on public.user_blocks, public.moderation_reports to authenticated;
grant select on public.public_resident_directory to authenticated;
grant select, update on public.anonymous_profiles to authenticated;
grant select, insert, update on public.resident_verifications to authenticated;
