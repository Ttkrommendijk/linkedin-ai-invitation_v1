-- A reply stays in CRM contact history. Its outstanding work lives in Reminders.
create function lef_journey.make_reply_reminder(n public.note) returns void
language sql security definer set search_path = '' as $$
  with created as (
    insert into public.crm_reminders
      (owner_user_id,contact_id,source_note_id,source_type,source_external_id,title,details,next_review_at)
    select n.creator,r.person,n.note_id,'note','campaign-reply/'||r.channel||'/'||r.person||'/'||r.external_id,
      left('Revisar resposta de '||coalesce(nullif(p.full_name,''),'contato')||' por '||
        case r.channel when 'email' then 'e-mail' else 'WhatsApp' end,300),
      i.body,r.received
    from lef_journey.reply_action r join lef_journey.inbound i using(owner_id,channel,external_id)
    join public.linkedin_invitations p on p.id=r.person and p.uuid=r.owner_id
    join lef_journey.installation cfg on cfg.owner_id=r.owner_id
    where r.person=n.main_person_id and r.owner_id=n.creator and r.received=n.date
      and i.body=n.note_description and n.note_title='Revisar resposta por '||
        case r.channel when 'email' then 'e-mail' else 'WhatsApp' end
    on conflict do nothing returning id,owner_user_id,source_note_id
  )
  insert into public.crm_reminder_events(reminder_id,owner_user_id,event_type,event_data)
    select id,owner_user_id,'created',jsonb_build_object('source','note','source_note_id',source_note_id) from created;
$$;
revoke all on function lef_journey.make_reply_reminder(public.note) from public;

create function lef_journey.on_reply_note() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform lef_journey.make_reply_reminder(new);
  return new;
end $$;
revoke all on function lef_journey.on_reply_note() from public;
create trigger campaign_reply_note after insert on public.note for each row
when (new.note_title in ('Revisar resposta por WhatsApp','Revisar resposta por e-mail') and new.status='ready')
execute function lef_journey.on_reply_note();

create or replace function lef_journey.plan_reply_action(i lef_journey.inbound) returns void
language sql security invoker set search_path = '' as $$
  with matched as (
    insert into lef_journey.reply_action(owner_id,channel,external_id,person,received)
    select distinct i.owner_id,i.channel,i.external_id,p.id,i.received
    from public.linkedin_invitations p join lef_journey.member m on m.person=p.id
    join lef_journey.campaign j on j.id=m.journey and j.owner_id=p.uuid
    where p.uuid=i.owner_id and m.enrolled<=i.received and
      ((i.channel='email' and lower(trim(p.email))=i.address) or
       (i.channel='whatsapp' and lef_journey.whatsapp_phone(p.phone)=i.address))
    on conflict do nothing returning person
  )
  insert into public.note(creator,main_person_id,note_title,note_description,notes_type,date,status,archived)
  select i.owner_id,person,'Revisar resposta por ' || case i.channel when 'email' then 'e-mail' else 'WhatsApp' end,
    i.body,'note',i.received,'ready',false from matched;
$$;
create function lef_journey.reply_suggestion(m lef_journey.member) returns void
language sql security definer set search_path = '' as $$
  with latest as (
    select r.*,i.body from lef_journey.reply_action r join lef_journey.inbound i using(owner_id,channel,external_id)
    join lef_journey.campaign j on j.id=m.journey and j.owner_id=r.owner_id
    where r.person=m.person and r.received>=m.enrolled
      and right(m.reason,length(E'\nReply via '||r.channel||': '||left(i.body,500)))=E'\nReply via '||r.channel||': '||left(i.body,500)
    order by r.received desc limit 1
  )
  update public.crm_reminders rem set details=latest.body||E'\n\nSugestão do agente: '||
    substring(m.reason from 12 for length(m.reason)-11-length(E'\nReply via '||latest.channel||': '||left(latest.body,500)))
  from latest where m.reason like 'Next step: %' and rem.owner_user_id=latest.owner_id and rem.contact_id=latest.person
    and rem.source_type='note' and rem.source_external_id='campaign-reply/'||latest.channel||'/'||latest.person||'/'||latest.external_id
    and rem.status='open' and rem.details=latest.body;
$$;
revoke all on function lef_journey.reply_suggestion(lef_journey.member) from public;
create function lef_journey.on_reply_suggestion() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform lef_journey.reply_suggestion(new);
  return new;
end $$;
revoke all on function lef_journey.on_reply_suggestion() from public;
create trigger campaign_reply_suggestion after update of reason on lef_journey.member for each row
when (new.state='review' and new.reason like 'Next step: %' and new.reason is distinct from old.reason)
execute function lef_journey.on_reply_suggestion();

select lef_journey.make_reply_reminder(n) from public.note n
where not n.archived and n.status='planned' and n.note_title in ('Revisar resposta por WhatsApp','Revisar resposta por e-mail');
update public.note n set status='ready' from public.crm_reminders r
where r.owner_user_id=n.creator and r.source_note_id=n.note_id and r.source_type='note'
  and r.source_external_id like 'campaign-reply/%' and n.status='planned';
select lef_journey.reply_suggestion(m) from lef_journey.member m where m.state='review' and m.reason like 'Next step: %';
