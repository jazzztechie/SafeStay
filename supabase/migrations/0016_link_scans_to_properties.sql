-- Ensure every completed/partial scan is linked to a published property row
-- so Home, Community Q&A, Verify, and Resident/Chat tools always see scanned hostels.

create or replace function public.ensure_property_for_scan(p_scan_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scan record;
  v_prop_id uuid;
  v_name text;
  v_address text;
  v_locality text;
  v_city text;
  v_college text;
  v_prop_type text;
  v_sharing text;
  v_amenities text[];
  v_rent integer;
  v_blob text;
  v_rent_text text;
begin
  select * into v_scan
  from public.property_scans
  where id = p_scan_id;

  if v_scan is null then
    return null;
  end if;

  if v_scan.property_id is not null then
    update public.properties
    set published = true
    where id = v_scan.property_id and published = false;

    update public.property_sources
    set property_id = v_scan.property_id
    where scan_id = p_scan_id and property_id is null;

    update public.property_documents
    set property_id = v_scan.property_id
    where scan_id = p_scan_id and property_id is null;

    return v_scan.property_id;
  end if;

  v_name := coalesce(nullif(trim(v_scan.search_name), ''), nullif(trim(v_scan.analysis->'official_identity'->>'official_name'), ''), 'Verified Hostel');
  v_locality := coalesce(nullif(trim(v_scan.search_locality), ''), 'Delhi');
  v_city := coalesce(nullif(trim(v_scan.search_city), ''), 'Delhi');
  v_address := coalesce(
    nullif(trim(v_scan.search_address), ''),
    nullif(trim(v_scan.analysis->'official_identity'->>'address'), ''),
    concat_ws(', ', nullif(v_locality, ''), v_city)
  );
  v_blob := lower(concat_ws(
    ' ',
    v_name,
    v_locality,
    v_scan.analysis->'official_identity'->>'official_name',
    v_scan.analysis->'pg_details'->>'accommodation_type',
    v_scan.analysis->'pg_details'->>'rent_display'
  ));

  -- Match existing property cleanly if already created for the same institute/hostel
  select id into v_prop_id
  from public.properties
  where lower(trim(name)) = lower(trim(v_name))
     or (
       (v_blob ~ '\mkaveri\M' and v_blob ~ '\migdtuw\M' and lower(name) ~ 'kaveri' and lower(concat_ws(' ', name, nearby_college)) ~ 'igdtuw')
       or (v_blob ~ '\mpratap\M' and v_blob ~ '\m(msit|surajmal)\M' and lower(name) ~ 'pratap' and lower(concat_ws(' ', name, nearby_college)) ~ '(msit|surajmal)')
     )
  order by created_at asc
  limit 1;

  if v_prop_id is null then
    v_college := case
      when v_blob ~ 'igdtuw|indira gandhi' then 'IGDTUW'
      when v_blob ~ 'msit|surajmal' then 'MSIT'
      when v_blob ~ 'nsut|nsit|netaji subhas' then 'NSUT'
      when v_blob ~ 'dtu|delhi technological' then 'DTU'
      when v_blob ~ 'mait|agrasen' then 'MAIT'
      when v_blob ~ 'bpit|parshuram' then 'BPIT'
      when v_blob ~ 'iiitd|iiit delhi' then 'IIITD'
      when v_blob ~ 'iitd|iit delhi' then 'IIT Delhi'
      when v_blob ~ 'usict|ggsipu' then 'GGSIPU / USICT'
      else null
    end;

    v_prop_type := case
      when v_blob ~ 'co[\s-]?living|coliving' then 'co_living'
      when v_blob ~ 'hostel' then 'hostel'
      when v_blob ~ 'girls|women|kaveri' then 'girls_pg'
      when v_blob ~ 'boys|gents' then 'boys_pg'
      else 'hostel'
    end;

    v_sharing := case
      when lower(coalesce(v_scan.analysis->'pg_details'->>'room_sharing', '')) ~ 'double|twin' then 'double'
      when lower(coalesce(v_scan.analysis->'pg_details'->>'room_sharing', '')) ~ 'single' then 'single'
      when lower(coalesce(v_scan.analysis->'pg_details'->>'room_sharing', '')) ~ 'triple' then 'triple'
      else 'other'
    end;

    if jsonb_typeof(v_scan.analysis->'pg_details'->'amenities') = 'array' then
      select coalesce(array_agg(elem), '{}'::text[])
      into v_amenities
      from jsonb_array_elements_text(v_scan.analysis->'pg_details'->'amenities') as elem;
    else
      v_amenities := '{}'::text[];
    end if;

    v_rent_text := coalesce(v_scan.analysis->'pg_details'->>'rent_display', '');
    v_rent := null;
    if v_rent_text ~ '₹\s*[0-9][0-9,]{2,5}' then
      v_rent := nullif(regexp_replace((regexp_match(v_rent_text, '₹\s*([0-9][0-9,]{2,5})'))[1], ',', '', 'g'), '')::integer;
      if v_rent > 100000 then
        -- Annual total fee (~₹63,500-₹1,05,000/yr); approximate monthly share cleanly only if needed
        v_rent := round(v_rent / 10.0)::integer;
      end if;
    end if;

    insert into public.properties (
      name,
      address,
      city,
      locality,
      nearby_college,
      monthly_rent,
      property_type,
      sharing_type,
      amenities,
      published,
      created_by
    ) values (
      v_name,
      v_address,
      v_city,
      v_locality,
      v_college,
      v_rent,
      v_prop_type,
      v_sharing,
      v_amenities,
      true,
      v_scan.triggered_by
    )
    returning id into v_prop_id;
  else
    update public.properties
    set published = true
    where id = v_prop_id and published = false;
  end if;

  update public.property_scans
  set property_id = v_prop_id
  where id = p_scan_id;

  update public.property_sources
  set property_id = v_prop_id
  where scan_id = p_scan_id and property_id is null;

  update public.property_documents
  set property_id = v_prop_id
  where scan_id = p_scan_id and property_id is null;

  return v_prop_id;
end;
$$;

revoke all on function public.ensure_property_for_scan(uuid) from public;
grant execute on function public.ensure_property_for_scan(uuid) to anon, authenticated, service_role;

-- Backfill existing best completed scans so published stays and Community Q&A appear right away
do $$
declare
  rec record;
begin
  for rec in
    select id
    from public.property_scans
    where status in ('completed', 'partial')
    order by
      case when status = 'completed' then 0 else 1 end,
      coalesce(documents_found, 0) desc,
      coalesce(sources_found, 0) desc,
      started_at desc
  loop
    perform public.ensure_property_for_scan(rec.id);
  end loop;
end $$;
