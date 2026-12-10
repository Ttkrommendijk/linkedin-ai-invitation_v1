alter table lef_journey.campaign add column linkedin_dm_enabled boolean not null default false;
alter table lef_journey.authorization add column linkedin_dm_enabled boolean not null default false;
alter table lef_journey.touch
  drop constraint touch_channel_check,
  add constraint touch_channel_check check (channel in ('email','whatsapp','linkedin_dm')),
  add column linkedin_checked_at timestamptz,
  add column linkedin_ineligible boolean not null default false;

create unique index touch_linkedin_message_identity on lef_journey.touch(provider_id)
  where channel='linkedin_dm' and provider_id is not null;

grant select (first_message_sent_at,message_count,status) on public.linkedin_invitations to lef_campaign_runtime;

create or replace function lef_journey.requires_first_email(jid uuid, pid uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select exists (
    select from lef_journey.campaign j
    join public.linkedin_invitations p on p.id=pid and p.uuid=j.owner_id
    where j.id=jid and coalesce(j.email_max,1)>0
      and trim(p.email) ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+[.][^[:space:]@,;<>]+$'
      and lower(split_part(trim(p.email),'@',2)) not in ('gmail.com','googlemail.com')
      and not exists (select from public.crm_email_suppressions s
        where s.owner_user_id=j.owner_id and s.email=lower(trim(p.email)))
      and not exists (select from lef_journey.touch h
        where h.journey=jid and h.person=pid and h.state='sent' and h.channel in ('email','whatsapp'))
  )
$$;

create or replace function lef_journey.make_reply_reminder(n public.note) returns void
language sql security definer set search_path = '' as $$
  with created as (
    insert into public.crm_reminders
      (owner_user_id,contact_id,source_note_id,source_type,source_external_id,title,details,next_review_at)
    select n.creator,r.person,n.note_id,'note','campaign-reply/'||r.channel||'/'||r.person||'/'||r.external_id,
      left('Revisar resposta de '||coalesce(nullif(p.full_name,''),'contato')||' por '||channel.label,300),
      i.body,r.received
    from lef_journey.reply_action r join lef_journey.inbound i using(owner_id,channel,external_id)
    join public.linkedin_invitations p on p.id=r.person and p.uuid=r.owner_id
    join lef_journey.installation cfg on cfg.owner_id=r.owner_id
    cross join lateral (select case r.channel when 'email' then 'e-mail' when 'linkedin_dm' then 'LinkedIn' else 'WhatsApp' end as label) channel
    where r.person=n.main_person_id and r.owner_id=n.creator and r.received=n.date
      and i.body=n.note_description and n.note_title='Revisar resposta por '||channel.label
    on conflict do nothing returning id,owner_user_id,source_note_id
  )
  insert into public.crm_reminder_events(reminder_id,owner_user_id,event_type,event_data)
    select id,owner_user_id,'created',jsonb_build_object('source','note','source_note_id',source_note_id) from created;
$$;

drop trigger campaign_reply_note on public.note;
create trigger campaign_reply_note after insert on public.note for each row
when (new.note_title in ('Revisar resposta por WhatsApp','Revisar resposta por e-mail','Revisar resposta por LinkedIn') and new.status='ready')
execute function lef_journey.on_reply_note();
