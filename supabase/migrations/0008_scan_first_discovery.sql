-- Allow staff to scan a candidate before creating a property listing.
alter table public.property_scans alter column property_id drop not null;
alter table public.property_scans
  add column search_name text,
  add column search_address text,
  add column search_locality text,
  add column search_city text;

alter table public.property_sources alter column property_id drop not null;
alter table public.property_documents alter column property_id drop not null;

create index property_scans_discovery_lookup_idx
  on public.property_scans(lower(search_name), lower(search_locality), lower(search_city), started_at desc)
  where property_id is null and search_name is not null;

-- Promotion creates the draft property and attaches the saved source evidence atomically.
create or replace function public.promote_discovery_scan(p_scan_id uuid)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  scan_row public.property_scans%rowtype;
  created_property_id uuid;
begin
  if not public.is_staff() then
    raise exception 'Staff authorization required';
  end if;

  select * into scan_row from public.property_scans where id = p_scan_id for update;
  if not found then raise exception 'Discovery scan not found'; end if;
  if scan_row.property_id is not null then return scan_row.property_id; end if;
  if scan_row.status not in ('completed','partial') then
    raise exception 'Only completed or partial discovery scans can be promoted';
  end if;
  if nullif(trim(scan_row.search_name), '') is null
     or nullif(trim(scan_row.search_locality), '') is null
     or nullif(trim(scan_row.search_city), '') is null then
    raise exception 'Discovery scan is missing the property name or location';
  end if;

  insert into public.properties(name,address,city,locality,published,created_by)
  values(
    trim(scan_row.search_name),
    coalesce(nullif(trim(scan_row.search_address), ''), trim(scan_row.search_locality)||', '||trim(scan_row.search_city)),
    trim(scan_row.search_city),
    trim(scan_row.search_locality),
    false,
    auth.uid()
  ) returning id into created_property_id;

  update public.property_scans set property_id=created_property_id where id=p_scan_id;
  update public.property_sources set property_id=created_property_id where property_sources.scan_id=p_scan_id;
  update public.property_documents set property_id=created_property_id where property_documents.scan_id=p_scan_id;
  return created_property_id;
end;
$$;

revoke all on function public.promote_discovery_scan(uuid) from public;
grant execute on function public.promote_discovery_scan(uuid) to authenticated;
