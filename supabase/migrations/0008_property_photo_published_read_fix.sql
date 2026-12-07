-- Recreate the published-photo read policy with an explicitly qualified
-- Storage object name. The unqualified `name` can resolve to properties.name
-- inside the join, which makes valid Storage objects appear as 404.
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
