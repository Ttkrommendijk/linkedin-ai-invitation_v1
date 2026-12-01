create table lef_journey.whatsapp_monitor (
  owner_id uuid not null,
  sender_user_id uuid not null,
  sender_phone text not null,
  person uuid not null references public.linkedin_invitations(id),
  destination text not null,
  since timestamptz not null default now(),
  primary key(owner_id,sender_user_id,sender_phone,person),
  foreign key(owner_id,sender_user_id) references lef_journey.personal_whatsapp(installation_owner,user_id)
);
revoke all on lef_journey.whatsapp_monitor from public,anon,authenticated;
grant select on lef_journey.whatsapp_monitor to lef_campaign_runtime;
alter table lef_journey.whatsapp_monitor enable row level security;
create policy read_monitor on lef_journey.whatsapp_monitor for select to lef_campaign_runtime
using(owner_id=(select owner_id from lef_journey.installation));
