alter table lef_journey.campaign add column name text;
update lef_journey.campaign j set name=coalesce(nullif(trim(c.campaign_name),''),'Campaign') from public.campaign c where c.campaign_id=j.campaign_id;
alter table lef_journey.campaign alter column name set not null, alter column campaign_id drop not null;
alter table lef_journey.member add column withdrawn_at timestamptz;
update lef_journey.member m set withdrawn_at=now() from lef_journey.campaign j where m.journey=j.id and not exists (
 select from public.person_campaign pc join public.campaign c using(campaign_id) join public.linkedin_invitations p on p.id=pc.person_id
 where pc.campaign_id=j.campaign_id and pc.person_id=m.person and not c.archived and not p.archived and p.uuid=j.owner_id);
update lef_journey.touch t set state='cancelled' from lef_journey.member m where m.journey=t.journey and m.person=t.person and m.withdrawn_at is not null and t.state='queued';
create or replace function lef_journey.consume_mail_ticket(p_ticket uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare job lef_journey.mail_ticket; sender lef_journey.sender; result jsonb;
begin
  delete from lef_journey.mail_ticket where issued < now()-interval '2 minutes';
  delete from lef_journey.mail_ticket where ticket=p_ticket returning * into job;
  if not found then return null; end if;
  select * into strict sender from lef_journey.sender;
  result := jsonb_build_object('owner',sender.owner_user_id,'mailbox',lower(trim(sender.reply_to)),
    'operation',job.operation,'sender_ready',sender.enabled and sender.webhook_ready);
  if job.operation='inbox' then
    return result || jsonb_build_object('url',job.argument,'addresses',(
      select coalesce(jsonb_agg(distinct lower(trim(p.email))),'[]'::jsonb)
      from lef_journey.member m join lef_journey.campaign j on j.id=m.journey
      join public.linkedin_invitations p on p.id=m.person and p.uuid=j.owner_id
      where j.owner_id=sender.owner_user_id and m.withdrawn_at is null and not p.archived and p.email is not null));
  elsif job.operation='send' then
    select result || jsonb_build_object('message',to_jsonb(e)) into result
      from public.crm_email_messages e join lef_journey.touch t on t.email_id=e.id
      join lef_journey.campaign j on j.id=t.journey
      join lef_journey.member m on m.journey=j.id and m.person=t.person
      join public.linkedin_invitations p on p.id=t.person and p.uuid=j.owner_id and not p.archived
      where e.id=job.argument::uuid and e.owner_user_id=sender.owner_user_id
      and j.owner_id=e.owner_user_id and e.contact_id=t.person
      and j.active and j.authorized_at is not null and m.state='active'
      and sender.enabled and sender.webhook_ready and e.from_address=sender.from_address and e.reply_to=sender.reply_to
      and e.message_key='journey/'||t.id and t.channel='email' and t.state='dispatching'
      and e.state='sending' and e.provider_id is null and t.claimed>now()-interval '5 minutes'
      and e.subject=t.subject and e.body_text=t.body and e.recipient=t.destination and t.destination=lower(trim(p.email))
      and m.withdrawn_at is null
      and exists(select from lef_journey.mail_cursor mc where mc.owner_id=j.owner_id and mc.synced>now()-interval '1 hour')
      and not exists(select from lef_journey.exclusion x where x.owner_id=j.owner_id and x.person=t.person)
      and not exists(select from public.crm_email_suppressions s where s.owner_user_id=j.owner_id and s.email=t.destination);
  end if;
  return result;
end $$;

create function public.crm_person_journeys(p_person uuid, p_touch uuid default null) returns jsonb
language sql stable security definer set search_path='' as $$
 select case when p_touch is not null then (
 select jsonb_build_object('subject',t.subject,'body',t.body) from lef_journey.touch t join lef_journey.campaign j on j.id=t.journey
 where j.owner_id=auth.uid() and t.person=p_person and t.id=p_touch)
 else coalesce((select jsonb_agg(jsonb_build_object('name',j.name,'state',m.state,'active',j.active,
 'reply',m.state='review' and m.reason ilike '%reply via %','authorized',j.authorized_at is not null,
 'touch',t.id,'channel',t.channel,'due',t.due) order by t.due nulls last,j.name)
 from lef_journey.member m join lef_journey.campaign j on j.id=m.journey
 join public.linkedin_invitations p on p.id=m.person and p.uuid=j.owner_id and not p.archived
 left join lef_journey.touch t on t.journey=m.journey and t.person=m.person and t.state='queued'
 and j.active and m.state='active' and not exists(select from lef_journey.exclusion x where x.owner_id=j.owner_id and x.person=p.id)
 and not exists(select from public.crm_email_suppressions s where s.owner_user_id=j.owner_id and s.email=lower(trim(p.email)) and (t.channel='email' or s.reason='unsubscribe'))
 where j.owner_id=auth.uid() and m.person=p_person and m.withdrawn_at is null),'[]'::jsonb) end;
$$;
revoke all on function public.crm_person_journeys(uuid,uuid) from public,anon;
grant execute on function public.crm_person_journeys(uuid,uuid) to authenticated;

alter table lef_journey.reply_action add column journey uuid references lef_journey.campaign;
create or replace function lef_journey.plan_reply_action(i lef_journey.inbound) returns void
language sql security invoker set search_path = '' as $$
  with matched as (
    insert into lef_journey.reply_action(owner_id,channel,external_id,person,received,journey)
    select distinct i.owner_id,i.channel,i.external_id,p.id,i.received,
      (select case when count(distinct t.journey)=1 then (array_agg(t.journey))[1] end
       from lef_journey.touch t where t.person=p.id and t.channel=i.channel and t.destination=i.address and t.state='sent' and t.sent<=i.received)
    from public.linkedin_invitations p join lef_journey.member m on m.person=p.id
    join lef_journey.campaign j on j.id=m.journey and j.owner_id=p.uuid
    where p.uuid=i.owner_id and m.enrolled<=i.received and (m.withdrawn_at is null or m.withdrawn_at>i.received) and
      ((i.channel='email' and lower(trim(p.email))=i.address) or
       (i.channel='whatsapp' and lef_journey.whatsapp_phone(p.phone)=i.address))
    on conflict do nothing returning person
  )
  insert into public.note(creator,main_person_id,note_title,note_description,notes_type,date,status,archived)
  select i.owner_id,person,'Revisar resposta por ' || case i.channel when 'email' then 'e-mail' else 'WhatsApp' end,
    i.body,'note',i.received,'ready',false from matched;
$$;
