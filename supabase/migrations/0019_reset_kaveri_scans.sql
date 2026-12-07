-- Remove all old mixed Kaveri Hostel scans and keep only the clean refreshed scan d0a44622-331f-47b2-ba82-e67a595ed090
delete from public.property_scans
where (
  lower(coalesce(search_name, '')) like '%kaveri%'
  or property_id = '18718f2e-0bc2-4ee4-b83d-fde309f9974f'
)
  and id <> 'd0a44622-331f-47b2-ba82-e67a595ed090'::uuid;

update public.properties
set
  name = 'Kaveri Hostel of IGDTUW',
  nearby_college = 'IGDTUW',
  cover_image_url = null,
  fee_summary = null,
  summary_note = null
where id = '18718f2e-0bc2-4ee4-b83d-fde309f9974f'::uuid;

do $$
begin
  perform public.ensure_property_for_scan('d0a44622-331f-47b2-ba82-e67a595ed090'::uuid);
end $$;
