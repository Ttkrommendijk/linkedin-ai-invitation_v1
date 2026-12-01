create table lef_journey.mail_ticket (
  ticket uuid primary key, operation text not null check (operation in ('inbox','send','status')),
  argument text, issued timestamptz not null default now()
);
grant insert(ticket,operation,argument) on lef_journey.mail_ticket to lef_campaign_runtime;

create function lef_journey.consume_mail_ticket(p_ticket uuid) returns jsonb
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
      where j.owner_id=sender.owner_user_id and not p.archived and p.email is not null));
  elsif job.operation='send' then
    select result || jsonb_build_object('message',to_jsonb(e)) into result
      from public.crm_email_messages e join lef_journey.touch t on t.email_id=e.id
      join lef_journey.campaign j on j.id=t.journey
      join lef_journey.member m on m.journey=j.id and m.person=t.person
      join public.linkedin_invitations p on p.id=t.person and p.uuid=j.owner_id and not p.archived
      join public.campaign c on c.campaign_id=j.campaign_id and not c.archived
      where e.id=job.argument::uuid and e.owner_user_id=sender.owner_user_id
      and j.owner_id=e.owner_user_id and e.campaign_id=j.campaign_id and e.contact_id=t.person
      and j.active and j.authorized_at is not null and m.state='active'
      and sender.enabled and sender.webhook_ready and e.from_address=sender.from_address and e.reply_to=sender.reply_to
      and e.message_key='journey/'||t.id and t.channel='email' and t.state='dispatching'
      and e.state='sending' and e.provider_id is null and t.claimed>now()-interval '5 minutes'
      and e.subject=t.subject and e.body_text=t.body and e.recipient=t.destination and t.destination=lower(trim(p.email))
      and exists(select from public.person_campaign pc where pc.campaign_id=j.campaign_id and pc.person_id=t.person)
      and exists(select from lef_journey.mail_cursor mc where mc.owner_id=j.owner_id and mc.synced>now()-interval '10 minutes')
      and not exists(select from lef_journey.exclusion x where x.owner_id=j.owner_id and x.person=t.person)
      and not exists(select from public.crm_email_suppressions s where s.owner_user_id=j.owner_id and s.email=t.destination);
  end if;
  return result;
end $$;
revoke all on function lef_journey.consume_mail_ticket(uuid) from public,anon,authenticated;
grant usage on schema lef_journey to service_role;
grant execute on function lef_journey.consume_mail_ticket(uuid) to service_role;
create function public.consume_campaign_mail_ticket(p_ticket uuid) returns jsonb
language sql security invoker set search_path='' as $$select lef_journey.consume_mail_ticket(p_ticket)$$;
revoke all on function public.consume_campaign_mail_ticket(uuid) from public,anon,authenticated;
grant execute on function public.consume_campaign_mail_ticket(uuid) to service_role;
