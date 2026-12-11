create table lef_journey.linkedin_delivery_identity (
  owner_id uuid not null references auth.users(id) on delete cascade,
  profile_key text not null check (length(profile_key) between 1 and 600 and profile_key ~ '^([a-z0-9_-]|%[0-9a-f]{2})+$'),
  recipient_urn text not null check (recipient_urn ~ '^urn:li:fsd_profile:[A-Za-z0-9_-]{8,120}$'),
  verified_at timestamptz not null default now(),
  primary key (owner_id, profile_key)
);
alter table lef_journey.linkedin_delivery_identity enable row level security;
revoke all on lef_journey.linkedin_delivery_identity from public, anon, authenticated;
grant select, insert, update on lef_journey.linkedin_delivery_identity to lef_campaign_runtime;
create policy linkedin_delivery_identity_installation on lef_journey.linkedin_delivery_identity
  to lef_campaign_runtime using (owner_id in (select owner_id from lef_journey.installation))
  with check (owner_id in (select owner_id from lef_journey.installation));

create function lef_journey.capture_linkedin_delivery_identity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare captured text;
begin
  if not (new.profile ? 'linkedin_recipient_urn') then return new; end if;
  captured := new.profile ->> 'linkedin_recipient_urn';
  new.profile := new.profile - 'linkedin_recipient_urn';
  if captured ~ '^urn:li:fsd_profile:[A-Za-z0-9_-]{8,120}$' then
    insert into lef_journey.linkedin_delivery_identity(owner_id,profile_key,recipient_urn)
    values (new.owner_id,new.profile_key,captured)
    on conflict (owner_id,profile_key) do update set recipient_urn=excluded.recipient_urn,verified_at=now();
  else
    delete from lef_journey.linkedin_delivery_identity where owner_id=new.owner_id and profile_key=new.profile_key;
  end if;
  return new;
end;
$$;
revoke all on function lef_journey.capture_linkedin_delivery_identity() from public, anon, authenticated;
create trigger capture_delivery_identity before insert or update of profile on public.linkedin_profile_snapshots
  for each row execute function lef_journey.capture_linkedin_delivery_identity();
