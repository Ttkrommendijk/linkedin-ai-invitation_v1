-- Narrow authenticated CRM operation. Null reason reads the existing exclusion.
create function public.crm_contact_campaign_exclusion(p_person uuid, p_reason text default null)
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
      on conflict(owner_id,person) do nothing;
    update lef_journey.touch t set state='cancelled' from lef_journey.campaign c
      where c.id=t.journey and c.owner_id=actor and t.person=p_person and t.state='queued';
  end if;
  select reason into saved from lef_journey.exclusion where owner_id=actor and person=p_person;
  return jsonb_build_object('person_id',p_person,'reason',saved);
end;
$$;
revoke all on function public.crm_contact_campaign_exclusion(uuid,text) from public,anon;
grant execute on function public.crm_contact_campaign_exclusion(uuid,text) to authenticated;
