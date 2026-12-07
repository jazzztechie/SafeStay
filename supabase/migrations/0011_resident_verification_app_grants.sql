-- Grant the Supabase app role the table operations used by Resident corner.
-- Row-level security still limits reads to the resident/assigned reviewer,
-- inserts to the current user's pending request, and updates to assigned admins.
grant select, insert, update on public.resident_verifications to authenticated;
