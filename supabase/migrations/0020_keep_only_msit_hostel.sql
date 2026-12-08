-- Remove all listings and scans other than MSIT Hostel (3e7ec1ce-3037-4067-adfe-755272f695af).
-- Clean up duplicate scans for MSIT, keeping only its richest completed/latest scan.

delete from public.property_scans
where property_id is distinct from '3e7ec1ce-3037-4067-adfe-755272f695af'::uuid;

delete from public.properties
where id <> '3e7ec1ce-3037-4067-adfe-755272f695af'::uuid;

-- Ensure MSIT Hostel stays published and refreshed cleanly
update public.properties
set published = true
where id = '3e7ec1ce-3037-4067-adfe-755272f695af'::uuid;
