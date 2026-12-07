-- Let signed-in residents read and update their own anonymous profile.
-- Existing RLS policies restrict row access to the profile owner (and allow
-- administrators to read profiles for authorized review).
grant select, update on public.anonymous_profiles to authenticated;
