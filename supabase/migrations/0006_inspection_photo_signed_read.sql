-- Let an authenticated owner create a time-limited signed URL for their own
-- private inspection photo. The object path starts with auth.uid().
create policy inspection_owner_signed_read
on storage.objects
for select
to authenticated
using (
  bucket_id = 'inspection-photos'
  and (storage.foldername(name))[1] = auth.uid()::text
);
