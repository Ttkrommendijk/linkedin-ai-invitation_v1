alter table public.crm_email_events add column details jsonb not null default '{}';

-- Only email records belonging to this installation and visibly linked to a campaign.
create view lef_journey.email_history as
select e.id, jsonb_agg(jsonb_build_object('type',v.event_type,'at',v.occurred_at,
  'detail',v.details) order by v.occurred_at,v.event_id) as events
from public.crm_email_messages e
join lef_journey.installation i on i.owner_id=e.owner_user_id
join public.crm_email_events v on v.message_id=e.id
where exists(select from lef_journey.touch t join lef_journey.campaign c on c.id=t.journey
  where t.email_id=e.id and c.owner_id=i.owner_id)
or exists(select from lef_journey.test_send t join lef_journey.campaign c on c.id=t.journey
  where t.email_id=e.id and c.owner_id=i.owner_id)
group by e.id;
grant select on lef_journey.email_history to lef_campaign_runtime;
create view lef_journey.test_email_history as
select t.journey,t.person,t.reference,h.events from lef_journey.test_send t
join lef_journey.campaign c on c.id=t.journey
join lef_journey.installation i on i.owner_id=c.owner_id
join lef_journey.email_history h on h.id=t.email_id;
grant select on lef_journey.test_email_history to lef_campaign_runtime;

-- Apply recipient intent even when the address already has another suppression.
create function lef_journey.block_email_recipient(actor uuid, addr text, why text)
returns void language plpgsql security definer set search_path='' as $$
declare pid uuid;
begin
  perform pg_advisory_xact_lock(hashtext('lef_journey'),hashtext(actor::text));
  for pid in select p.id from public.linkedin_invitations p
    where p.uuid=actor and (lower(trim(p.email))=lower(trim(addr)) or exists (
      select from public.crm_email_messages m where m.owner_user_id=actor and m.contact_id=p.id
      and lower(trim(m.recipient))=lower(trim(addr))))
  loop
    insert into lef_journey.exclusion as x(owner_id,person,reason) values(actor,pid,why)
    on conflict(owner_id,person) do update set reason=excluded.reason where x.crm_pause;
    update lef_journey.touch t set state='cancelled' from lef_journey.campaign c
    where c.id=t.journey and c.owner_id=actor and t.person=pid and t.state='queued';
  end loop;
end $$;
revoke all on function lef_journey.block_email_recipient(uuid,text,text) from public, anon, authenticated;
create function lef_journey.block_suppressed_contact() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform lef_journey.block_email_recipient(new.owner_user_id,new.email,
    case new.reason when 'complaint' then 'Denúncia de spam' else 'Descadastro solicitado' end);
  return new;
end $$;
revoke all on function lef_journey.block_suppressed_contact() from public, anon, authenticated;
create trigger block_suppressed_contact before insert or update on public.crm_email_suppressions
for each row when (new.reason in ('complaint','unsubscribe')) execute function lef_journey.block_suppressed_contact();

select lef_journey.block_email_recipient(owner_user_id,email,why) from (
  select owner_user_id,email,case reason when 'complaint' then 'Denúncia de spam' else 'Descadastro solicitado' end why
  from public.crm_email_suppressions where reason in ('complaint','unsubscribe')
  union select owner_user_id,recipient,'Denúncia de spam' from public.crm_email_messages where complained_at is not null
) historical;
