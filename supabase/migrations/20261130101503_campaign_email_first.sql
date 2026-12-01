-- A later email slot still counts as an available channel for a first touch.
create function lef_journey.requires_first_email(jid uuid, pid uuid)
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
        where h.journey=jid and h.person=pid and h.state='sent')
  )
$$;
revoke all on function lef_journey.requires_first_email(uuid,uuid) from public;
grant execute on function lef_journey.requires_first_email(uuid,uuid) to lef_campaign_runtime;

create function lef_journey.guard_first_whatsapp() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if lef_journey.requires_first_email(new.journey,new.person) then
    if tg_op='INSERT' then return null; end if;
    new.state := 'cancelled';
    new.reason := 'Primeiro contato por e-mail';
    new.claimed := null;
  end if;
  return new;
end $$;
create trigger guard_first_whatsapp before insert or update of state on lef_journey.touch
for each row when (new.channel='whatsapp' and new.state in ('queued','dispatching'))
execute function lef_journey.guard_first_whatsapp();

update lef_journey.touch set state='cancelled',reason='Primeiro contato por e-mail'
where channel='whatsapp' and state='queued' and lef_journey.requires_first_email(journey,person);
