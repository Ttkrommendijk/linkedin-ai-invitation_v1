-- Explicit display links only. Test history never enters the dispatch queue.
create table lef_journey.test_send (
  journey uuid not null,
  person uuid not null,
  reference text not null,
  email_id uuid references public.crm_email_messages,
  sent_minute timestamptz,
  whatsapp_body text,
  primary key(journey,person,reference),
  foreign key(journey,person) references lef_journey.member,
  check ((email_id is not null and sent_minute is null and whatsapp_body is null)
      or (email_id is null and sent_minute is not null and whatsapp_body is not null))
);
create view lef_journey.test_timeline as
select s.journey,s.person,s.reference,
  case when e.id is null then 'whatsapp' else 'email' end as channel,
  coalesce(e.accepted_at,s.sent_minute) as at,e.subject,coalesce(e.body_text,s.whatsapp_body) as body,
  greatest(v.opens,case when e.opened_at is null then 0 else 1 end) as open_count,
  greatest(v.last_open,e.opened_at) as last_opened_at,
  greatest(v.clicks,case when e.clicked_at is null then 0 else 1 end) as click_count,
  greatest(v.last_click,e.clicked_at) as last_clicked_at
from lef_journey.test_send s
join lef_journey.campaign j on j.id=s.journey
join lef_journey.installation i on i.owner_id=j.owner_id
join public.linkedin_invitations p on p.id=s.person and p.uuid=i.owner_id
left join public.crm_email_messages e on e.id=s.email_id and e.is_test and e.owner_user_id=i.owner_id
left join lateral (select count(*) filter(where event_type='email.opened') as opens,
  max(occurred_at) filter(where event_type='email.opened') as last_open,
  count(*) filter(where event_type='email.clicked') as clicks,
  max(occurred_at) filter(where event_type='email.clicked') as last_click
  from public.crm_email_events where message_id=e.id) v on true
where s.email_id is null or e.accepted_at is not null;
grant select on lef_journey.test_timeline to lef_campaign_runtime;
