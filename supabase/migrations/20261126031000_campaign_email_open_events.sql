grant select(message_id, event_type, occurred_at) on public.crm_email_events to lef_campaign_runtime;
create policy lef_campaign_read_open_events on public.crm_email_events
for select to lef_campaign_runtime using (
  event_type = 'email.opened' and exists (
    select 1 from public.crm_email_messages m
    where m.id = message_id and m.owner_user_id = (select owner_id from lef_journey.installation)
      and m.message_key like 'journey/%'
  )
);
