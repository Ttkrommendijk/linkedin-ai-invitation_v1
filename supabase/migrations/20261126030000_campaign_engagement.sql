alter table public.crm_email_messages add column opened_at timestamptz;

create table lef_journey.reply_action (
  owner_id uuid not null,
  channel text not null,
  external_id text not null,
  person uuid not null references public.linkedin_invitations(id),
  received timestamptz not null,
  primary key(owner_id,channel,external_id,person),
  foreign key(owner_id,channel,external_id) references lef_journey.inbound
);
create index reply_action_person on lef_journey.reply_action(owner_id,person,received desc);
grant select,insert on lef_journey.reply_action to lef_campaign_runtime;

create function lef_journey.plan_reply_action(i lef_journey.inbound) returns void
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
    i.body,'note',i.received,'planned',false from matched;
$$;
revoke all on function lef_journey.plan_reply_action(lef_journey.inbound) from public;
grant execute on function lef_journey.plan_reply_action(lef_journey.inbound) to lef_campaign_runtime;
create function lef_journey.on_reply() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  perform lef_journey.plan_reply_action(new);
  return new;
end $$;
create trigger campaign_reply_action after insert on lef_journey.inbound
for each row when (new.channel in ('email','whatsapp')) execute function lef_journey.on_reply();
select lef_journey.plan_reply_action(i) from lef_journey.inbound i where channel in ('email','whatsapp');
