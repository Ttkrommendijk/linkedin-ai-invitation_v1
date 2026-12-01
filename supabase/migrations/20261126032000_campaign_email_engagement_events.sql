alter policy lef_campaign_read_open_events on public.crm_email_events
using (
  event_type in ('email.opened','email.clicked') and exists (
    select 1 from public.crm_email_messages m
    where m.id = message_id and m.owner_user_id = (select owner_id from lef_journey.installation)
      and m.message_key like 'journey/%'
  )
);
