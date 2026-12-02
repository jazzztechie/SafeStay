create policy conversation_participant_end on public.conversations for update
using (public.is_conversation_member(id)) with check (public.is_conversation_member(id) and status='ended');
drop policy if exists messages_member_send on public.messages;
create policy messages_member_send on public.messages for insert
with check (sender_id=auth.uid() and public.is_conversation_member(conversation_id)
  and exists(select 1 from public.conversations c where c.id=conversation_id and c.status='active')
  and not exists(select 1 from public.conversations c join public.chat_requests r on r.id=c.chat_request_id
    join public.user_blocks b on (b.blocker_id=r.requester_id and b.blocked_id=r.resident_id) or (b.blocker_id=r.resident_id and b.blocked_id=r.requester_id)
    where c.id=conversation_id));
revoke insert on public.chat_requests from authenticated;
revoke insert on public.conversations from authenticated;

create or replace function public.accept_chat_request(request_id uuid)
returns uuid language plpgsql security definer set search_path=public as $$
declare conversation_id uuid; changed integer;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  update public.chat_requests set status='accepted',updated_at=now()
   where id=request_id and resident_id=auth.uid() and status='pending';
  get diagnostics changed = row_count;
  if changed=0 then
    select c.id into conversation_id from public.conversations c join public.chat_requests r on r.id=c.chat_request_id
     where r.id=request_id and r.resident_id=auth.uid() and r.status='accepted';
    if conversation_id is not null then return conversation_id; end if;
    raise exception 'Request unavailable';
  end if;
  insert into public.conversations(chat_request_id) values(request_id) returning id into conversation_id;
  return conversation_id;
end;
$$;
revoke all on function public.accept_chat_request(uuid) from public;
grant execute on function public.accept_chat_request(uuid) to authenticated;

create or replace function public.reject_chat_request(request_id uuid)
returns boolean language plpgsql security definer set search_path=public as $$
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  update public.chat_requests set status='rejected',updated_at=now()
   where id=request_id and resident_id=auth.uid() and status='pending';
  return found;
end;
$$;
revoke all on function public.reject_chat_request(uuid) from public;
grant execute on function public.reject_chat_request(uuid) to authenticated;

do $$ begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime') and not exists(
    select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='messages'
  ) then
    alter publication supabase_realtime add table public.messages;
  end if;
end $$;
