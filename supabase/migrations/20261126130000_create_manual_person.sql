create function public.crm_create_manual_person(p_id uuid, p_name text, p_company text default null, p_role text default null,
  p_email text default null, p_phone text default null, p_reviewed uuid[] default '{}') returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  actor uuid := auth.uid();
  matches jsonb;
  company_id_match uuid;
begin
  p_name := btrim(p_name);
  p_company := nullif(btrim(p_company),'');
  p_email := nullif(btrim(p_email),'');
  if actor is null or p_id is null or nullif(p_name,'') is null or length(p_name)>500 or length(p_company)>500
    or length(p_role)>1000 or length(p_phone)>100 or length(p_email)>500
    or (p_email is not null and p_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$') then
    raise exception 'Enter a name and valid contact details.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text,0));
  if exists(select from public.linkedin_invitations where uuid=actor and id=p_id) then return jsonb_build_object('id',p_id); end if;
  select jsonb_agg(to_jsonb(m) order by m.full_name,m.id) into matches from (
    select id,full_name,company,email,archived,lower(btrim(email))=lower(p_email) as email_match
    from public.linkedin_invitations where uuid=actor and (lower(btrim(email))=lower(p_email)
      or (lower(btrim(full_name))=lower(p_name) and (p_company is null or nullif(btrim(company),'') is null or lower(btrim(company))=lower(p_company))
        and not (id=any(coalesce(p_reviewed,'{}')))))
  ) m;
  if matches is not null then return jsonb_build_object('matches',matches); end if;
  select case when count(*)=1 then (array_agg(company_id))[1] end into company_id_match
    from public.company where not archived and lower(btrim(company_name))=lower(p_company);
  insert into public.linkedin_invitations(id,uuid,full_name,company,company_id,headline,email,phone,linkedin_url,archived,accepted,status,language)
    values(p_id,actor,p_name,p_company,company_id_match,nullif(btrim(p_role),''),p_email,nullif(btrim(p_phone),''),null,false,false,'registered','portuguese');
  return jsonb_build_object('id',p_id);
end $$;
revoke all on function public.crm_create_manual_person(uuid,text,text,text,text,text,uuid[]) from public,anon;
grant execute on function public.crm_create_manual_person(uuid,text,text,text,text,text,uuid[]) to authenticated;
create or replace view public.vw_linkedin_persons_city_overview with (security_invoker=true) as
select i.linkedin_url as url,i.full_name as name,i.company,i.headline,
  greatest(i.first_message_sent_at,i.first_message_generated_at,i.accepted_at,i.invited_at,i.generated_at,i.updated_at,i.created_at,'-infinity'::timestamptz) as most_relevant_date,
  i.archived,i.campaign,tags.campaigns,i.status,i.accepted,i.uuid,
  r.next_reminder_id,r.next_reminder_title,r.next_reminder_at,coalesce(r.active_reminder_count,0) as active_reminder_count,
  nullif(btrim(c.city),'') as company_city,i.id as person_id,i.phone,i.email
from public.linkedin_invitations i left join public.company c on c.company_id=i.company_id
left join public.vw_contact_next_reminder r on r.contact_id=i.id
left join lateral (select string_agg(distinct g.campaign_name,', ' order by g.campaign_name) as campaigns
  from public.person_campaign pc join public.campaign g using(campaign_id) where pc.person_id=i.id) tags on true
where i.uuid=(select auth.uid());
notify pgrst,'reload schema';
