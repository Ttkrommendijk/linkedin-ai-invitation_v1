create schema lef_journey;
revoke all on schema lef_journey from public, anon, authenticated;

-- Single CRM owner per deployment. Owner remains explicit on every campaign and exclusion.
create table lef_journey.campaign (
 id uuid primary key default gen_random_uuid(), owner_id uuid not null references auth.users,
 campaign_id uuid not null references public.campaign, brief text not null,
 active boolean not null default false, authorized_at timestamptz, max_attempts int not null check(max_attempts between 1 and 20),
 min_days int not null check(min_days between 1 and 90), unique(owner_id,campaign_id)
);
create table lef_journey.member (
 journey uuid references lef_journey.campaign, person uuid references public.linkedin_invitations,
 email_ok text not null default '', wa_ok text not null default '', permitted_email text, permitted_phone text,
 state text not null default 'active' check(state in ('active','review','stopped')),
 reason text not null default '', enrolled timestamptz not null default now(), due timestamptz not null default now(), primary key(journey,person)
);
create table lef_journey.exclusion (
 owner_id uuid not null references auth.users, person uuid not null references public.linkedin_invitations,
 reason text not null, primary key(owner_id,person)
);
create table lef_journey.touch (
 id uuid primary key default gen_random_uuid(), journey uuid not null, person uuid not null,
 foreign key(journey,person) references lef_journey.member,
 channel text not null check(channel in ('email','whatsapp')), destination text not null,
 subject text not null, body text not null, reason text not null, due timestamptz not null,
 state text not null default 'queued' check(state in ('queued','dispatching','sent','cancelled','uncertain')),
 claimed timestamptz, sent timestamptz, email_id uuid references public.crm_email_messages,
 provider_id text
);
create unique index touch_open_person on lef_journey.touch(person) where state in ('queued','dispatching','uncertain');
create index touch_due on lef_journey.touch(state,due);
create table lef_journey.inbound (
 owner_id uuid not null, channel text not null, external_id text not null, address text not null,
 body text not null, received timestamptz not null, primary key(owner_id,channel,external_id)
);
create table lef_journey.mail_cursor (owner_id uuid primary key, url text not null, synced timestamptz);
revoke all on all tables in schema lef_journey from public, anon, authenticated;

create table lef_journey.bridge_sync(owner_id uuid primary key, synced timestamptz not null);

create table lef_journey.mail_auth(owner_id uuid primary key,secret text not null);

-- The deployment login inherits this grant-only role. An administrator binds one
-- owner before use. The application has read-only access to that binding.
create role lef_campaign_runtime nologin;
create table lef_journey.installation(singleton boolean primary key default true check(singleton),owner_id uuid not null references auth.users);
grant usage on schema lef_journey,public to lef_campaign_runtime;
grant select on lef_journey.installation to lef_campaign_runtime;
grant select,insert,update on lef_journey.campaign,lef_journey.member,lef_journey.touch,lef_journey.exclusion,
 lef_journey.inbound,lef_journey.mail_auth,lef_journey.mail_cursor,lef_journey.bridge_sync to lef_campaign_runtime;

-- Expose sender readiness without granting the webhook signing secret.
create view lef_journey.sender as
select s.owner_user_id,s.enabled,s.from_address,s.reply_to,(s.webhook_secret is not null) as webhook_ready
from public.crm_email_settings s join lef_journey.installation i on i.owner_id=s.owner_user_id;
grant select on lef_journey.sender to lef_campaign_runtime;

grant select(campaign_id,campaign_name,archived) on public.campaign to lef_campaign_runtime;
grant select(person_id,campaign_id) on public.person_campaign to lef_campaign_runtime;
grant select(id,uuid,archived,full_name,email,phone,headline,company,language,comments,accepted,status,message,first_message) on public.linkedin_invitations to lef_campaign_runtime;
grant select(creator,main_person_id,note_title,note_description,date,notes_type,archived,note_id),
 insert(creator,main_person_id,note_title,note_description,notes_type,date,status,archived) on public.note to lef_campaign_runtime;
do $$ declare seq text := pg_get_serial_sequence('public.note','note_id'); begin
 if seq is not null then execute format('grant usage on sequence %s to lef_campaign_runtime',seq); end if;
end $$;
grant select(owner_user_id,email,reason) on public.crm_email_suppressions to lef_campaign_runtime;
grant select,insert(owner_user_id,contact_id,campaign_id,message_key,recipient,from_address,reply_to,subject,body_text,state,approved_at,attempted_at),
 update(state,provider_id,accepted_at) on public.crm_email_messages to lef_campaign_runtime;

create policy lef_campaign_catalog on public.campaign for select to lef_campaign_runtime using(true);
create policy lef_campaign_people on public.linkedin_invitations for select to lef_campaign_runtime
 using(uuid=(select owner_id from lef_journey.installation));
create policy lef_campaign_membership on public.person_campaign for select to lef_campaign_runtime
 using(exists(select 1 from public.linkedin_invitations p where p.id=person_id and p.uuid=(select owner_id from lef_journey.installation)));
create policy lef_campaign_read_notes on public.note for select to lef_campaign_runtime using(creator=(select owner_id from lef_journey.installation));
create policy lef_campaign_write_notes on public.note for insert to lef_campaign_runtime with check(creator=(select owner_id from lef_journey.installation));
create policy lef_campaign_suppressions on public.crm_email_suppressions for select to lef_campaign_runtime using(owner_user_id=(select owner_id from lef_journey.installation));
create policy lef_campaign_email on public.crm_email_messages to lef_campaign_runtime
 using(owner_user_id=(select owner_id from lef_journey.installation) and message_key like 'journey/%')
 with check(owner_user_id=(select owner_id from lef_journey.installation) and message_key like 'journey/%');

create table lef_journey.authorization (
 id uuid primary key default gen_random_uuid(), journey uuid not null references lef_journey.campaign,
 owner_id uuid not null, brief text not null, max_attempts int not null, min_days int not null,
 live boolean not null, active boolean not null, recorded timestamptz not null default now()
);
grant insert on lef_journey.authorization to lef_campaign_runtime;

create table lef_journey.pacing(owner_id uuid primary key,settings jsonb not null);
grant select,insert,update on lef_journey.pacing to lef_campaign_runtime;
