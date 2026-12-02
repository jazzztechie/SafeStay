alter table public.resident_verifications add column if not exists assigned_to uuid references public.users(id) on delete set null;
drop policy if exists resident_private_read on public.resident_verifications;
drop policy if exists resident_private_admin_update on public.resident_verifications;
create policy resident_private_owner_or_assigned_read on public.resident_verifications for select
using (user_id=auth.uid() or (assigned_to=auth.uid() and public.is_admin()));
create policy resident_private_owner_insert on public.resident_verifications for insert
with check (user_id=auth.uid() and status='pending' and assigned_to is null);
create policy resident_assigned_admin_update on public.resident_verifications for update
using (assigned_to=auth.uid() and public.is_admin()) with check (assigned_to=auth.uid() and public.is_admin());

drop policy if exists resident_evidence_owner_read on storage.objects;
create policy resident_evidence_owner_or_assigned_read on storage.objects for select to authenticated
using (bucket_id='resident-verification' and (
  (storage.foldername(name))[1]=auth.uid()::text or
  exists(select 1 from public.resident_verifications rv where rv.private_storage_path=name and rv.assigned_to=auth.uid() and public.is_admin())
));

create or replace view public.resident_review_queue with (security_barrier=true) as
  select id, property_id, status, created_at, assigned_to
  from public.resident_verifications
  where public.is_admin() and (assigned_to is null or assigned_to=auth.uid());
grant select on public.resident_review_queue to authenticated;

create or replace function public.claim_resident_verification(request_id uuid)
returns boolean language plpgsql security definer set search_path=public as $$
begin
  if not public.is_admin() then raise exception 'Administrator role required'; end if;
  update public.resident_verifications set assigned_to=auth.uid(), updated_at=now()
   where id=request_id and (assigned_to is null or assigned_to=auth.uid());
  return found;
end;
$$;
revoke all on function public.claim_resident_verification(uuid) from public;
grant execute on function public.claim_resident_verification(uuid) to authenticated;
