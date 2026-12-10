-- Keep the CRM activity and the provider queue transition in the same transaction.
alter table lef_journey.manual_whatsapp add column activity_note_id bigint unique
  references public.note(note_id) on delete set null;
-- Only the trigger may assign the linked activity. Keep the worker's pre-existing column access.
revoke insert,update on lef_journey.manual_whatsapp from lef_campaign_runtime;
grant insert(id,request_id,owner_id,person,destination,body,state,created,claimed,sent,requested_at,scheduled_at,sender_user_id,sender_phone,requested_by),
      update(id,request_id,owner_id,person,destination,body,state,created,claimed,sent,requested_at,scheduled_at,sender_user_id,sender_phone,requested_by)
  on lef_journey.manual_whatsapp to lef_campaign_runtime;
create index manual_whatsapp_person_history on lef_journey.manual_whatsapp(owner_id,person,scheduled_at desc)
  where scheduled_at is not null;

create function lef_journey.sync_scheduled_whatsapp_activity() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  activity public.note%rowtype;
  label text;
begin
  if new.scheduled_at is null then return new; end if;
  label := case new.state when 'sent' then 'Sent' when 'uncertain' then 'Delivery unconfirmed'
    when 'cancelled' then 'Cancelled' when 'dispatching' then 'Awaiting confirmation' else 'Planned' end;
  activity.note_title := 'WhatsApp / ' || label || ' / Scheduled ' ||
    to_char(new.scheduled_at at time zone 'America/Sao_Paulo','YYYY-MM-DD HH24:MI') || ' (Sao Paulo)';
  if new.state='sent' then
    activity.note_title := activity.note_title || ' / Sent ' ||
      to_char(new.sent at time zone 'America/Sao_Paulo','YYYY-MM-DD HH24:MI') || ' (Sao Paulo)';
  end if;
  activity.status := case when new.state='sent' then 'ready' when new.state='cancelled' then 'canceled' else 'planned' end;
  activity.date := coalesce(new.sent,new.scheduled_at);
  if new.activity_note_id is null then
    insert into public.note(creator,main_person_id,company_id,note_title,note_description,notes_type,date,status,archived)
      select coalesce(new.requested_by,new.owner_id),p.id,p.company_id,activity.note_title,new.body,
        'whatsapp',activity.date,activity.status,false from public.linkedin_invitations p
        where p.id=new.person and p.uuid=new.owner_id returning note_id into strict new.activity_note_id;
  else
    update public.note set note_title=activity.note_title,date=activity.date,status=activity.status
      where note_id=new.activity_note_id and main_person_id=new.person
        and creator=coalesce(new.requested_by,new.owner_id) and notes_type='whatsapp';
  end if;
  return new;
end $$;
revoke all on function lef_journey.sync_scheduled_whatsapp_activity() from public;
create trigger scheduled_whatsapp_activity before insert or update of state,scheduled_at on lef_journey.manual_whatsapp
  for each row execute function lef_journey.sync_scheduled_whatsapp_activity();
-- Previously acknowledged messages already have their original CRM notes.
update lef_journey.manual_whatsapp set scheduled_at=scheduled_at where scheduled_at is not null
  and state in ('scheduled','queued','dispatching','uncertain') and activity_note_id is null;
