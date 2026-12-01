-- Campaign brand is assigned explicitly. An unclassified campaign gets no exception.
alter table lef_journey.campaign add column email_brand text check(email_brand in ('ServiceFlow','LEF Brasil'));
create sequence lef_journey.email_consent_order;
grant usage on sequence lef_journey.email_consent_order to lef_campaign_runtime;
create table lef_journey.website_inquiry (
 owner_id uuid not null, brand text not null check(brand in ('ServiceFlow','LEF Brasil')),
 id uuid not null, email text not null, form text not null, wording text,
 submission_order bigint not null default nextval('lef_journey.email_consent_order'),
 submitted_at timestamptz not null default clock_timestamp(), confirmed_at timestamptz,
 notification_claim uuid, notified_at timestamptz,
 verification_attempt timestamptz, verification_sent boolean not null default false, payload jsonb not null,
 routing text not null check(routing in ('history','lead','review')), person uuid,
 primary key(owner_id,brand,id)
);
create index website_email_evidence on lef_journey.website_inquiry(owner_id,email,brand) where confirmed_at is not null;
grant select,insert,update(confirmed_at,verification_attempt,verification_sent,notification_claim,notified_at) on lef_journey.website_inquiry to lef_campaign_runtime;

-- Capture all reasons even when the legacy owner/email key ignores a conflicting insert.
create table lef_journey.email_restriction_event (
 owner_id uuid not null, email text not null, reason text not null, recorded_at timestamptz not null,
 event_order bigint not null default nextval('lef_journey.email_consent_order')
);
create index email_restriction_lookup on lef_journey.email_restriction_event(owner_id,email,reason,recorded_at);
insert into lef_journey.email_restriction_event
 select owner_user_id,lower(trim(email)),reason,created_at from public.crm_email_suppressions;
insert into lef_journey.email_restriction_event
 select m.owner_user_id,lower(trim(m.recipient)),case e.event_type when 'email.unsubscribed' then 'unsubscribe'
 when 'email.complained' then 'complaint' else 'bounce' end,e.recorded_at
 from public.crm_email_events e join public.crm_email_messages m on m.id=e.message_id
 where not m.is_test and e.event_type in ('email.unsubscribed','email.complained','email.suppressed','email.bounced');
insert into lef_journey.email_restriction_event
 select owner_user_id,lower(trim(recipient)),'bounce',bounced_at from public.crm_email_messages where not is_test and bounced_at is not null
 union all
 select owner_user_id,lower(trim(recipient)),'complaint',complained_at from public.crm_email_messages where not is_test and complained_at is not null;
create function lef_journey.log_restriction() returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtext('lef_journey'),hashtext(new.owner_user_id::text));
 insert into lef_journey.email_restriction_event values(new.owner_user_id,lower(trim(new.email)),new.reason,clock_timestamp());
 return new;
end $$;
create trigger capture_email_restriction before insert or update on public.crm_email_suppressions
 for each row execute function lef_journey.log_restriction();

-- Keep a person-wide stop for other channels. Only generated, single-address exclusions qualify.
alter table lef_journey.exclusion add column unsubscribe_address text;
-- Reconcile the two historical system-generated unsubscribe reasons only when
-- the suppression and contact history identify exactly one address.
with addresses as (
 select p.uuid,p.id,min(s.email) as email from public.linkedin_invitations p
 join public.crm_email_suppressions s on s.owner_user_id=p.uuid and s.reason='unsubscribe'
 and (s.email=lower(trim(p.email)) or exists(select from public.crm_email_messages m
 where m.owner_user_id=p.uuid and m.contact_id=p.id and lower(trim(m.recipient))=s.email))
 group by p.uuid,p.id having count(distinct s.email)=1
)
update lef_journey.exclusion x set unsubscribe_address=a.email from addresses a
where x.person=a.id and x.owner_id=a.uuid and not x.crm_pause
 and x.reason in ('Descadastro solicitado','Unsubscribed from campaign outreach');
create or replace function lef_journey.block_email_recipient(actor uuid, addr text, why text)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtext('lef_journey'),hashtext(actor::text));
 insert into lef_journey.exclusion as x(owner_id,person,reason,unsubscribe_address)
 select actor,p.id,why,case when why='Descadastro solicitado' then lower(trim(addr)) end
 from public.linkedin_invitations p where p.uuid=actor and (lower(trim(p.email))=lower(trim(addr))
 or exists(select from public.crm_email_messages m where m.owner_user_id=actor and m.contact_id=p.id and lower(trim(m.recipient))=lower(trim(addr))))
 on conflict(owner_id,person) do update set reason=case when x.crm_pause then excluded.reason else x.reason end,unsubscribe_address=null
 where (x.crm_pause and why='Denúncia de spam') or (x.unsubscribe_address is not null and x.unsubscribe_address is distinct from excluded.unsubscribe_address);
 update lef_journey.touch t set state='cancelled' from lef_journey.campaign j,lef_journey.exclusion x
 where j.id=t.journey and x.owner_id=actor and j.owner_id=actor and x.person=t.person and t.state='queued' and exists(select from public.linkedin_invitations p where p.id=x.person and p.uuid=actor
 and (lower(trim(p.email))=lower(trim(addr)) or exists(select from public.crm_email_messages m where m.owner_user_id=actor and m.contact_id=p.id and lower(trim(m.recipient))=lower(trim(addr)))));
end $$;
create or replace function lef_journey.protect_updated_exclusion() returns trigger language plpgsql set search_path='' as $$
begin new.crm_pause:=false; new.unsubscribe_address:=null; return new; end $$;
-- A manual pause attempted while an unsubscribe already blocks this person must stick.
create or replace function public.crm_contact_campaign_exclusion(p_person uuid, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  saved text;
begin
  if actor is null or not exists(select 1 from lef_journey.installation where owner_id=actor)
    or not exists(select 1 from public.linkedin_invitations where id=p_person and uuid=actor)
  then raise exception 'Contact unavailable' using errcode='42501'; end if;
  if p_reason is not null then
    if length(btrim(p_reason)) not between 1 and 300 then raise exception 'Exclusion reason required'; end if;
    perform pg_advisory_xact_lock(hashtext('lef_journey'),hashtext(actor::text));
    insert into lef_journey.exclusion(owner_id,person,reason) values(actor,p_person,btrim(p_reason))
      on conflict(owner_id,person) do update set unsubscribe_address=null where lef_journey.exclusion.unsubscribe_address is not null;
    update lef_journey.touch t set state='cancelled' from lef_journey.campaign c
      where c.id=t.journey and c.owner_id=actor and t.person=p_person and t.state='queued';
  end if;
  select reason into saved from lef_journey.exclusion where owner_id=actor and person=p_person;
  return jsonb_build_object('person_id',p_person,'reason',saved);
end;
$$;
create or replace function public.crm_automatic_outreach(p_person uuid, p_enabled boolean default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); addr text; blocked text; removable boolean; opted_out boolean;
begin
  select lower(trim(p.email)) into addr from public.linkedin_invitations p
    join lef_journey.installation i on i.owner_id=p.uuid
    where p.id=p_person and p.uuid=actor;
  if not found then raise exception 'Contact unavailable' using errcode='42501'; end if;
  if p_enabled is not null then
    perform pg_advisory_xact_lock(hashtext('lef_journey'),hashtext(actor::text));
  end if;
  select exists(select 1 from public.crm_email_suppressions s
    where s.owner_user_id=actor and s.reason='unsubscribe' and (s.email=addr or exists(
      select 1 from public.crm_email_messages e where e.contact_id=p_person
      and e.owner_user_id=actor and e.recipient=s.email and e.message_key like 'journey/%'))) into opted_out;
  if p_enabled=false then
    insert into lef_journey.exclusion(owner_id,person,reason,crm_pause)
    values(actor,p_person,'Paused in CRM',true) on conflict(owner_id,person) do update set unsubscribe_address=null where lef_journey.exclusion.unsubscribe_address is not null;
    update lef_journey.touch t set state='cancelled' from lef_journey.campaign c
      where c.id=t.journey and c.owner_id=actor and t.person=p_person and t.state='queued';
  elsif p_enabled=true and not opted_out then
    delete from lef_journey.exclusion where owner_id=actor and person=p_person and crm_pause;
  end if;
  select reason,crm_pause into blocked,removable from lef_journey.exclusion where owner_id=actor and person=p_person;
  return jsonb_build_object('person_id',p_person,'enabled',blocked is null and not opted_out,
    'locked',opted_out or (blocked is not null and not removable),
    'reason',case when opted_out then 'Unsubscribed' else blocked end);
end $$;

create function lef_journey.email_available(journey_id uuid, pid uuid, addr text)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from lef_journey.campaign j
 where j.id=journey_id
 and not exists(select from lef_journey.exclusion x where x.owner_id=j.owner_id and x.person=pid
   and x.unsubscribe_address is distinct from lower(trim(addr)))
 and (
   (not exists(select from public.crm_email_suppressions s where s.owner_user_id=j.owner_id and lower(trim(s.email))=lower(trim(addr)))
    and not exists(select from lef_journey.exclusion x where x.owner_id=j.owner_id and x.person=pid))
   or exists(select from lef_journey.website_inquiry i where i.owner_id=j.owner_id and i.email=lower(trim(addr))
    and i.brand=j.email_brand and i.confirmed_at is not null
    and not exists(select from lef_journey.email_restriction_event r where r.owner_id=i.owner_id and r.email=i.email
       and (r.reason<>'unsubscribe' or r.event_order>=i.submission_order))
    and not exists(select from public.crm_email_suppressions s where s.owner_user_id=i.owner_id and lower(trim(s.email))=i.email and s.reason<>'unsubscribe')
   )
 ))
$$;
revoke all on function lef_journey.email_available(uuid,uuid,text) from public;
grant execute on function lef_journey.email_available(uuid,uuid,text) to lef_campaign_runtime,service_role;
grant select on lef_journey.email_restriction_event to lef_campaign_runtime;
create or replace function lef_journey.consume_mail_ticket(p_ticket uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare job lef_journey.mail_ticket; sender lef_journey.sender; result jsonb;
begin
  delete from lef_journey.mail_ticket where issued < now()-interval '2 minutes';
  delete from lef_journey.mail_ticket where ticket=p_ticket returning * into job;
  if not found then return null; end if;
  select * into strict sender from lef_journey.sender;
  result := jsonb_build_object('owner',sender.owner_user_id,'mailbox',lower(trim(sender.reply_to)),
    'operation',job.operation,'sender_ready',sender.enabled and sender.webhook_ready);
  if job.operation='inbox' then
    return result || jsonb_build_object('url',job.argument,'addresses',(
      select coalesce(jsonb_agg(distinct lower(trim(p.email))),'[]'::jsonb)
      from lef_journey.member m join lef_journey.campaign j on j.id=m.journey
      join public.linkedin_invitations p on p.id=m.person and p.uuid=j.owner_id
      where j.owner_id=sender.owner_user_id and m.withdrawn_at is null and not p.archived and p.email is not null));
  elsif job.operation='send' then
    select result || jsonb_build_object('message',to_jsonb(e)) into result
      from public.crm_email_messages e join lef_journey.touch t on t.email_id=e.id
      join lef_journey.campaign j on j.id=t.journey
      join lef_journey.member m on m.journey=j.id and m.person=t.person
      join public.linkedin_invitations p on p.id=t.person and p.uuid=j.owner_id and not p.archived
      where e.id=job.argument::uuid and e.owner_user_id=sender.owner_user_id
      and j.owner_id=e.owner_user_id and e.contact_id=t.person
      and j.active and j.authorized_at is not null and m.state='active'
      and sender.enabled and sender.webhook_ready and e.from_address=sender.from_address and e.reply_to=sender.reply_to
      and e.message_key='journey/'||t.id and t.channel='email' and t.state='dispatching'
      and e.state='sending' and e.provider_id is null and t.claimed>now()-interval '5 minutes'
      and e.subject=t.subject and e.body_text=t.body and e.recipient=t.destination and t.destination=lower(trim(p.email))
      and m.withdrawn_at is null
      and exists(select from lef_journey.mail_cursor mc where mc.owner_id=j.owner_id and mc.synced>now()-interval '1 hour')
      and lef_journey.email_available(j.id,t.person,t.destination);
  end if;
  return result;
end $$;
