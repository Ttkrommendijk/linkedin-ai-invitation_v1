alter table lef_journey.manual_whatsapp
  add column requested_at timestamptz,
  add column scheduled_at timestamptz,
  drop constraint manual_whatsapp_state_check,
  add constraint manual_whatsapp_state_check check (state in ('queued','scheduled','dispatching','uncertain','sent','cancelled')),
  add constraint manual_whatsapp_scheduled_time check (state <> 'scheduled' or scheduled_at is not null);
create index manual_whatsapp_scheduled on lef_journey.manual_whatsapp(owner_id,scheduled_at,id) where state='scheduled';
