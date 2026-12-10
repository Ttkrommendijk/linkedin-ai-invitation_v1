alter table lef_journey.campaign
  add column planner_prompts jsonb,
  add column planner_revision integer not null default 0;

alter table lef_journey.authorization
  add column planner_prompts jsonb,
  add column planner_revision integer not null default 0;

alter table lef_journey.touch
  add column planner_revision integer not null default 0;

alter table lef_journey.member
  add column planner_decision jsonb;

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
      and t.planner_revision=j.planner_revision
      and sender.enabled and sender.webhook_ready and e.from_address=sender.from_address and e.reply_to=sender.reply_to
      and e.message_key='journey/'||t.id and t.channel='email' and t.state='dispatching'
      and e.state='sending' and e.provider_id is null and t.claimed>now()-interval '5 minutes'
      and e.subject=t.subject and e.body_text=t.body and e.recipient=t.destination and t.destination=lower(trim(p.email))
      and m.withdrawn_at is null
      and exists(select from lef_journey.mail_cursor mc where mc.owner_id=j.owner_id and mc.synced>now()-interval '1 hour')
      and lef_journey.email_available(j.id,t.person,t.destination);
  end if;
  return result;
end $$;
