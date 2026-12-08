create schema lef_attribution;
revoke all on schema lef_attribution from public, anon, authenticated;
create role lef_attribution_resolver nologin;
grant usage on schema lef_attribution to lef_campaign_runtime, lef_attribution_resolver;
grant lef_attribution_resolver to lef_campaign_runtime with inherit false, set true;

create table lef_attribution.campaign (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  name text not null check (length(name) between 1 and 160),
  slug text not null check (slug ~ '^[a-z0-9]+(_[a-z0-9]+)*$' and length(slug) <= 120),
  objective text not null default '' check (length(objective) <= 1000),
  created_at timestamptz not null default now(),
  unique (owner_id, id),
  unique (owner_id, slug)
);

create table lef_attribution.publication (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  campaign_id uuid not null,
  label text not null,
  channel text not null,
  profile_type text not null check (profile_type in ('personal', 'corporate')),
  profile_label text not null,
  format text not null,
  method text not null check (method in ('manual', 'scheduled')),
  topic text not null default '',
  created_at timestamptz not null default now(),
  unique (owner_id, campaign_id, id),
  foreign key (owner_id, campaign_id) references lef_attribution.campaign(owner_id, id)
);

create table lef_attribution.short_link (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  campaign_id uuid not null,
  publication_id uuid not null,
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'),
  utm_source text not null,
  utm_medium text not null,
  utm_content text not null,
  utm_term text,
  active boolean not null default false,
  expires_at timestamptz,
  revision integer not null default 1 check (revision > 0),
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  unique (owner_id, id),
  unique (campaign_id, utm_content),
  foreign key (owner_id, campaign_id, publication_id)
    references lef_attribution.publication(owner_id, campaign_id, id)
);
create index short_link_owner_publication on lef_attribution.short_link(owner_id, campaign_id, publication_id);

create table lef_attribution.link_revision (
  owner_id uuid not null,
  link_id uuid not null,
  revision integer not null check (revision > 0),
  destination text not null check (length(destination) <= 1800),
  created_at timestamptz not null default now(),
  primary key (owner_id, link_id, revision),
  foreign key (owner_id, link_id) references lef_attribution.short_link(owner_id, id)
);
alter table lef_attribution.short_link add foreign key (owner_id, id, revision)
  references lef_attribution.link_revision(owner_id, link_id, revision) deferrable initially deferred;

create table lef_attribution.access_event (
  request_id uuid primary key,
  owner_id uuid not null,
  link_id uuid not null,
  revision integer not null,
  occurred_at timestamptz not null,
  signal text not null check (signal in ('preview', 'automated', 'unclassified')),
  foreign key (owner_id, link_id, revision) references lef_attribution.link_revision(owner_id, link_id, revision)
);
create index access_event_link_time on lef_attribution.access_event(owner_id, link_id, occurred_at);
create index access_event_retention on lef_attribution.access_event(occurred_at);

create table lef_attribution.audit_event (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  link_id uuid,
  action text not null,
  details jsonb not null,
  occurred_at timestamptz not null default now(),
  foreign key (owner_id, link_id) references lef_attribution.short_link(owner_id, id)
);
create index audit_event_link on lef_attribution.audit_event(owner_id, link_id);
create index audit_event_retention on lef_attribution.audit_event(occurred_at);

do $$
declare relation text;
begin
  foreach relation in array array['campaign','publication','short_link','link_revision','access_event','audit_event'] loop
    execute format('revoke all on lef_attribution.%I from public, anon, authenticated', relation);
    execute format('alter table lef_attribution.%I enable row level security', relation);
    execute format(
      'create policy owner_scope on lef_attribution.%I to lef_campaign_runtime
       using (owner_id = nullif(current_setting(''lef_attribution.owner_id'', true), '''')::uuid)
       with check (owner_id = nullif(current_setting(''lef_attribution.owner_id'', true), '''')::uuid)', relation
    );
  end loop;
end $$;

grant select, insert on lef_attribution.campaign, lef_attribution.publication, lef_attribution.link_revision
  to lef_campaign_runtime;
grant select, insert on lef_attribution.short_link to lef_campaign_runtime;
grant update (active, expires_at, revision, version) on lef_attribution.short_link to lef_campaign_runtime;
grant select on lef_attribution.access_event to lef_campaign_runtime;
grant insert on lef_attribution.audit_event to lef_campaign_runtime;

create policy resolve_link on lef_attribution.short_link for select to lef_attribution_resolver using (true);
create policy resolve_campaign on lef_attribution.campaign for select to lef_attribution_resolver using (true);
create policy resolve_revision on lef_attribution.link_revision for select to lef_attribution_resolver using (true);
create policy record_access on lef_attribution.access_event for insert to lef_attribution_resolver with check (true);
grant select (id, owner_id, campaign_id, code, active, expires_at, revision, utm_source, utm_medium, utm_content, utm_term)
  on lef_attribution.short_link to lef_attribution_resolver;
grant select (id, owner_id, slug) on lef_attribution.campaign to lef_attribution_resolver;
grant select (owner_id, link_id, revision, destination) on lef_attribution.link_revision to lef_attribution_resolver;
grant insert on lef_attribution.access_event to lef_attribution_resolver;

create function lef_attribution.purge_expired_measurements()
returns void language sql set search_path = '' as $$
  delete from lef_attribution.access_event where occurred_at < now() - interval '90 days';
  delete from lef_attribution.audit_event where occurred_at < now() - interval '12 months';
$$;
revoke execute on function lef_attribution.purge_expired_measurements() from public, anon, authenticated;
