-- Enforce strict official photo & valid-fee filtering inside ensure_property_for_scan
-- and backfill using quality-ranked scans (matching the frontend/API best-scan scorer).

create or replace function public.ensure_property_for_scan(p_scan_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scan record;
  v_prop_id uuid;
  v_existing record;
  v_name text;
  v_official_name text;
  v_address text;
  v_locality text;
  v_city text;
  v_college text;
  v_prop_type text;
  v_sharing text;
  v_amenities text[];
  v_rent integer;
  v_fee_summary text;
  v_summary_note text;
  v_cover_image text;
  v_blob text;
  v_rent_text text;
begin
  select * into v_scan
  from public.property_scans
  where id = p_scan_id;

  if v_scan is null then
    return null;
  end if;

  v_official_name := nullif(trim(v_scan.analysis->'official_identity'->>'official_name'), '');
  v_name := coalesce(nullif(trim(v_scan.search_name), ''), v_official_name, 'Verified Hostel');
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
    v_official_name,
    v_scan.analysis->'pg_details'->>'accommodation_type',
    v_scan.analysis->'pg_details'->>'rent_display'
  ));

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

  -- Prefer verified official institute hostel name when user searched an alias/shorthand
  if v_official_name is not null and v_blob ~ 'msit|surajmal' and v_official_name ~* 'raja\s+mahendra\s+pratap' then
    v_name := v_official_name;
  elsif v_name = lower(v_name) and v_official_name is not null then
    v_name := v_official_name;
  end if;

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

  v_rent_text := coalesce(trim(v_scan.analysis->'pg_details'->>'rent_display'), '');
  v_fee_summary := case
    when v_rent_text <> ''
      and length(v_rent_text) <= 130
      and v_rent_text ~ '[₹0-9]'
      and lower(v_rent_text) !~ 'not published|not specified|managed internally|not explicitly quantified|ask for|unavailable'
    then v_rent_text
    else null
  end;

  v_rent := null;
  if v_fee_summary is not null and v_rent_text ~ '₹\s*[0-9][0-9,]{2,5}' then
    v_rent := nullif(regexp_replace((regexp_match(v_rent_text, '₹\s*([0-9][0-9,]{2,5})'))[1], ',', '', 'g'), '')::integer;
    if v_rent > 30000 or lower(v_rent_text) ~ '/yr|/year|annual|per year' then
      v_rent := null;
    end if;
  end if;

  v_summary_note := nullif(trim(v_scan.analysis->>'overview_summary'), '');
  if v_summary_note is not null then
    v_summary_note := regexp_replace(v_summary_note, '\mTinyFish\s+scanned\M', 'Reviewed', 'gi');
  end if;

  -- Pick only clean official/property photo (block banners, themes, aggregators, and AUD photos on IGDTUW)
  v_cover_image := null;
  if jsonb_typeof(v_scan.analysis->'hostel_images') = 'array' then
    select img->>'url'
    into v_cover_image
    from jsonb_array_elements(v_scan.analysis->'hostel_images') as img
    where (img->>'source_type') in ('official', 'property_site')
      and (img->>'url') ~ '^https://'
      and lower(img->>'url') !~ '(reddit\.com|redd\.it|redditmedia|imgur|collegedunia|shiksha|zollege|collegebatch|careers360|getmyuni|collegepravesh|justdial|amity|nitgoa|ico-skip|screenreader|team\.jpeg|bg50|header-image|home-banners|/themes/)'
      and not (v_college = 'IGDTUW' and lower(img->>'url') ~ 'aud\.delhi\.gov\.in')
    limit 1;
  end if;

  v_prop_id := v_scan.property_id;
  if v_prop_id is null then
    select id into v_prop_id
    from public.properties
    where lower(trim(name)) = lower(trim(v_name))
       or (
         (v_blob ~ '\mkaveri\M' and lower(name) ~ 'kaveri' and (v_blob ~ '\migdtuw\M' or lower(concat_ws(' ', name, nearby_college)) ~ 'igdtuw|kaveri'))
         or (v_blob ~ '\mpratap\M' and v_blob ~ '\m(msit|surajmal)\M' and lower(name) ~ 'pratap' and lower(concat_ws(' ', name, nearby_college)) ~ '(msit|surajmal)')
       )
    order by created_at asc
    limit 1;
  end if;

  if v_prop_id is null then
    insert into public.properties (
      name, address, city, locality, nearby_college, monthly_rent,
      property_type, sharing_type, amenities, cover_image_url,
      fee_summary, summary_note, published, created_by
    ) values (
      v_name, v_address, v_city, v_locality, v_college, v_rent,
      v_prop_type, v_sharing, v_amenities, v_cover_image,
      v_fee_summary, v_summary_note, true, v_scan.triggered_by
    )
    returning id into v_prop_id;
  else
    select * into v_existing from public.properties where id = v_prop_id;
    update public.properties
    set
      published = true,
      name = case
        when v_existing.name = lower(v_existing.name)
          or (v_name ~* 'raja\s+mahendra\s+pratap')
          or (length(v_name) > length(v_existing.name) and v_existing.name ~* '^kaveri hostel$')
        then v_name
        else v_existing.name
      end,
      nearby_college = coalesce(v_college, v_existing.nearby_college),
      monthly_rent = coalesce(v_rent, v_existing.monthly_rent),
      amenities = case when cardinality(v_amenities) > 0 then v_amenities else v_existing.amenities end,
      cover_image_url = v_cover_image,
      fee_summary = coalesce(v_fee_summary, case when v_existing.fee_summary ~ '[₹0-9]' and lower(v_existing.fee_summary) !~ 'managed internally' then v_existing.fee_summary else null end),
      summary_note = coalesce(v_summary_note, v_existing.summary_note)
    where id = v_prop_id;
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

-- Backfill ordered by lowest-to-highest scan quality so the richest valid scan always wins
do $$
declare
  rec record;
begin
  for rec in
    select id
    from public.property_scans
    where status in ('completed', 'partial')
    order by
      case
        when coalesce(analysis->'pg_details'->>'rent_display', '') ~ '[₹0-9]'
          and length(coalesce(analysis->'pg_details'->>'rent_display', '')) <= 130
          and lower(coalesce(analysis->'pg_details'->>'rent_display', '')) !~ 'not published|not specified|managed internally|not explicitly quantified|ask for'
        then 1 else 0
      end asc,
      case when jsonb_array_length(coalesce(analysis->'reddit_summary'->'student_quotes', '[]'::jsonb)) > 0 then 1 else 0 end asc,
      case when status = 'completed' then 1 else 0 end asc,
      coalesce(documents_found, 0) asc,
      started_at asc
  loop
    perform public.ensure_property_for_scan(rec.id);
  end loop;
end $$;
