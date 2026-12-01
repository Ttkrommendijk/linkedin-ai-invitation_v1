alter table lef_journey.installation add column campaign_phone text;
create table lef_journey.personal_whatsapp (
  installation_owner uuid not null references auth.users(id),
  user_id uuid not null references auth.users(id),
  token_hash bytea not null unique check(octet_length(token_hash)=32),
  phone text, synced timestamptz, pairing_id uuid, pairing_phone text, pairing_until timestamptz, pairing_code text,
  primary key(installation_owner,user_id)
);
alter table lef_journey.manual_whatsapp add column sender_user_id uuid references auth.users(id),
  add column sender_phone text, add column requested_by uuid references auth.users(id);
update lef_journey.manual_whatsapp set requested_by=owner_id;
create table lef_journey.personal_whatsapp_reply (
  user_id uuid not null references auth.users(id), event_id text not null, primary key(user_id,event_id)
);
revoke all on lef_journey.personal_whatsapp,lef_journey.personal_whatsapp_reply from public,anon,authenticated;
grant select on lef_journey.personal_whatsapp to lef_campaign_runtime;
grant update(phone,synced,pairing_id,pairing_phone,pairing_until,pairing_code) on lef_journey.personal_whatsapp to lef_campaign_runtime;
grant select,insert on lef_journey.personal_whatsapp_reply to lef_campaign_runtime;
