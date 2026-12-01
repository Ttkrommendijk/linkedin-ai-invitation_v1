create table lef_journey.manual_whatsapp (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null,
  owner_id uuid not null references auth.users(id),
  person uuid not null references public.linkedin_invitations(id),
  destination text not null,
  body text not null check (length(body) between 1 and 4000),
  state text not null default 'queued' check (state in ('queued','dispatching','uncertain','sent','cancelled')),
  created timestamptz not null default now(),
  claimed timestamptz,
  sent timestamptz,
  unique(owner_id,request_id)
);
create index manual_whatsapp_pending on lef_journey.manual_whatsapp(owner_id,created) where state='queued';
revoke all on lef_journey.manual_whatsapp from public, anon, authenticated;
grant select, insert, update on lef_journey.manual_whatsapp to lef_campaign_runtime;
