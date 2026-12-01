create schema crm_outlook;
revoke all on schema crm_outlook from public, anon, authenticated;
create table crm_outlook.stream (
  kind text primary key check(kind in ('email','meeting')),
  owner_id uuid not null references auth.users(id),
  mailbox_id text not null,
  started timestamptz not null default now(),
  cursor_data jsonb not null default '{}',
  revision bigint not null default 0,
  checked timestamptz
);
insert into crm_outlook.stream(kind,owner_id,mailbox_id)
select k,c.owner_user_id,c.microsoft_user_id from public.microsoft365_connections c
cross join (values ('email'),('meeting')) kinds(k)
where c.owner_user_id='7c17efbe-d8bf-4012-96b5-5d9a29968fcb' and c.status='active' and c.provider='microsoft365';
create table crm_outlook.link (
  kind text references crm_outlook.stream(kind),
  external_id text not null,
  person uuid not null references public.linkedin_invitations(id) on delete cascade,
  note bigint not null unique references public.note(note_id) on delete cascade,
  primary key(kind,external_id,person)
);
create table crm_outlook.ticket(id uuid primary key, issued timestamptz not null default now());

create function crm_outlook.run() returns bigint language plpgsql set search_path='' as $$
declare t uuid := gen_random_uuid();
begin
  delete from crm_outlook.ticket where issued<now()-interval '3 minutes';
  insert into crm_outlook.ticket(id) values(t);
  return net.http_post(url:='https://nkhujuqjnbzsfqyqfndc.supabase.co/functions/v1/crm-outlook-notes',
    headers:=jsonb_build_object('x-crm-sync-ticket',t::text),body:='{}'::jsonb,timeout_milliseconds:=100000);
end $$;

create function crm_outlook.begin_sync(t uuid) returns jsonb language plpgsql set search_path='' as $$
declare uid uuid;
begin
  delete from crm_outlook.ticket where id=t and issued>now()-interval '3 minutes';
  if not found then return null; end if;
  select owner_id into strict uid from crm_outlook.stream where kind='email';
  return jsonb_build_object('streams',(select jsonb_agg(to_jsonb(s)) from crm_outlook.stream s),
    'addresses',(select coalesce(jsonb_agg(distinct lower(trim(email))),'[]') from public.linkedin_invitations
     where uuid=uid and archived is not true and trim(email) like '%@%'));
end $$;

create function crm_outlook.apply_page(k text,rev bigint,items jsonb,next_cursor jsonb) returns boolean
language plpgsql set search_path='' as $$
declare s crm_outlook.stream; item jsonb; p record; nid bigint; title text;
begin
  select * into strict s from crm_outlook.stream where kind=k for update;
  if s.revision<>rev then return false; end if;
  for item in select value from jsonb_array_elements(items) loop
    if item->>'id' is null then raise exception 'Missing Outlook item ID'; end if;
    if k='meeting' and item->>'removed'='true' then
      update public.note n set status='canceled',note_title='Cancelled · '||regexp_replace(n.note_title,'^Scheduled · ','')
      from crm_outlook.link l where l.kind=k and l.external_id=item->>'id' and l.note=n.note_id
      and n.creator=s.owner_id and n.note_title not like 'Cancelled · %';
      continue;
    end if;
    if k='meeting' then
      update public.note n set archived=true from crm_outlook.link l
      where l.kind=k and l.external_id=item->>'id' and l.note=n.note_id and n.creator=s.owner_id
      and not exists(select 1 from public.linkedin_invitations c where c.id=l.person and c.uuid=s.owner_id
        and c.archived is not true and (item->'addresses') ? lower(trim(c.email)));
    end if;
    title := case when k='meeting' then case when item->>'cancelled'='true' then 'Cancelled · ' else 'Scheduled · ' end else '' end || coalesce(nullif(item->>'subject',''),'(No subject)');
    for p in select id,company_id from public.linkedin_invitations c where c.uuid=s.owner_id and c.archived is not true
      and (item->'addresses') ? lower(trim(c.email)) loop
      select note into nid from crm_outlook.link where kind=k and external_id=item->>'id' and person=p.id;
      if nid is null then
        insert into public.note(creator,main_person_id,company_id,note_title,note_description,notes_type,date,status,duration,archived)
        values(s.owner_id,p.id,p.company_id,title,item->>'description',k::public.note_type,(item->>'at')::timestamptz,
          (case when k='email' then 'ready' when item->>'cancelled'='true' then 'canceled' else 'planned' end)::public.note_status,(item->>'minutes')::bigint,false)
        returning note_id into nid;
        insert into crm_outlook.link values(k,item->>'id',p.id,nid);
      elsif k='meeting' then
        update public.note set note_title=title,note_description=item->>'description',date=(item->>'at')::timestamptz,
          duration=(item->>'minutes')::bigint,status=(case when item->>'cancelled'='true' then 'canceled' else 'planned' end)::public.note_status,
          archived=false where note_id=nid and creator=s.owner_id;
      end if;
    end loop;
  end loop;
  update crm_outlook.stream set cursor_data=next_cursor,revision=revision+1,checked=now() where kind=k;
  return true;
end $$;

create function public.crm_outlook_begin(t uuid) returns jsonb language sql security invoker set search_path='' as $$select crm_outlook.begin_sync(t)$$;
create function public.crm_outlook_apply(k text,rev bigint,items jsonb,next_cursor jsonb) returns boolean language sql security invoker set search_path='' as $$select crm_outlook.apply_page(k,rev,items,next_cursor)$$;
alter function crm_outlook.begin_sync(uuid) security definer;
alter function crm_outlook.apply_page(text,bigint,jsonb,jsonb) security definer;
revoke all on all functions in schema crm_outlook from public,anon,authenticated;
revoke all on function public.crm_outlook_begin(uuid),public.crm_outlook_apply(text,bigint,jsonb,jsonb) from public,anon,authenticated;
grant usage on schema crm_outlook to service_role;
grant execute on function public.crm_outlook_begin(uuid),public.crm_outlook_apply(text,bigint,jsonb,jsonb),
  crm_outlook.begin_sync(uuid),crm_outlook.apply_page(text,bigint,jsonb,jsonb) to service_role;
