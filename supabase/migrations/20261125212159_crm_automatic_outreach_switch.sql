-- Legacy free-text exclusions with ambiguous provenance stay protected.
alter table lef_journey.exclusion add column crm_pause boolean not null default false;
update lef_journey.exclusion set crm_pause=true where reason='Personal relationship';

-- A later exclusion written by the dashboard or a recipient reply takes precedence.
create function lef_journey.protect_updated_exclusion() returns trigger
language plpgsql set search_path='' as $$
begin new.crm_pause := false; return new; end $$;
create trigger protect_updated_exclusion before update of reason on lef_journey.exclusion
for each row execute function lef_journey.protect_updated_exclusion();

create function public.crm_automatic_outreach(p_person uuid, p_enabled boolean default null)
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
    values(actor,p_person,'Paused in CRM',true) on conflict do nothing;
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
revoke all on function public.crm_automatic_outreach(uuid,boolean) from public,anon;
grant execute on function public.crm_automatic_outreach(uuid,boolean) to authenticated;
