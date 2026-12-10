alter table lef_journey.installation add column profile_worker_seen timestamptz;
grant update(profile_worker_seen) on lef_journey.installation to lef_campaign_runtime;
-- A selected member can wait briefly for one enrichment attempt.
alter table lef_journey.member add column profile_requested_at timestamptz,
  add column profile_request uuid, add column profile_claimed boolean not null default false,
  add column profile_key text;
create index member_profile_request on lef_journey.member(profile_requested_at)
  where profile_request is not null;

-- Keep the existing merged profile for the extension and the exact latest extract for campaigns.
alter table public.linkedin_profile_snapshots add column latest_extract jsonb;
create or replace function public.merge_linkedin_profile_snapshot() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.latest_extract := new.profile;
  if tg_op = 'UPDATE' then new.profile := old.profile || new.profile; end if;
  new.scraped_at := now();
  return new;
end;
$$;
drop trigger merge_profile_snapshot on public.linkedin_profile_snapshots;
create trigger merge_profile_snapshot before insert or update on public.linkedin_profile_snapshots
for each row execute function public.merge_linkedin_profile_snapshot();
grant insert(owner_id,profile_key,profile), update(profile) on public.linkedin_profile_snapshots to lef_campaign_runtime;
create policy campaign_snapshot_insert on public.linkedin_profile_snapshots for insert to lef_campaign_runtime
with check (owner_id in (select owner_id from lef_journey.installation));
create policy campaign_snapshot_update on public.linkedin_profile_snapshots for update to lef_campaign_runtime
using (owner_id in (select owner_id from lef_journey.installation))
with check (owner_id in (select owner_id from lef_journey.installation));
