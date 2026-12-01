create table public.linkedin_profile_snapshots (
    owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
    profile_key text not null check (length(profile_key) between 1 and 600 and profile_key ~ '^([a-z0-9_-]|%[0-9a-f]{2})+$'),
    profile jsonb not null check (jsonb_typeof(profile) = 'object' and octet_length(profile::text) <= 40000),
    scraped_at timestamptz not null default now(),
    primary key (owner_id, profile_key)
);
alter table public.linkedin_profile_snapshots enable row level security;
revoke all on public.linkedin_profile_snapshots from public, anon, authenticated;
grant select, insert, update on public.linkedin_profile_snapshots to authenticated;
create policy profile_snapshot_owner on public.linkedin_profile_snapshots to authenticated
using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
grant select on public.linkedin_profile_snapshots to lef_campaign_runtime;
grant select(linkedin_url) on public.linkedin_invitations to lef_campaign_runtime;
create policy profile_snapshot_campaign_read on public.linkedin_profile_snapshots for select to lef_campaign_runtime
using (owner_id in (select owner_id from lef_journey.installation));

-- Preserve previously extracted sections when LinkedIn only renders a partial profile.
create function public.merge_linkedin_profile_snapshot() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.profile := old.profile || new.profile;
    new.scraped_at := now();
    return new;
end;
$$;
create trigger merge_profile_snapshot before update on public.linkedin_profile_snapshots
for each row execute function public.merge_linkedin_profile_snapshot();
