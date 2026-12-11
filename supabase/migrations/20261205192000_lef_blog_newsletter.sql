insert into public.campaign (campaign_name, archived)
values ('newsletter', false)
on conflict (campaign_name) do nothing;

create function lef_journey.register_newsletter_signup()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
    target_campaign uuid;
    target_person uuid;
    preferred_language text;
begin
    if not exists (
        select 1 from lef_journey.installation i where i.owner_id = new.owner_id
    ) or new.wording is null
       or coalesce(new.payload->>'newsletter_consent', '') not in (
           'Quero receber por e-mail a newsletter mensal da LEF.',
           'I want to receive LEF’s monthly newsletter by email.'
       )
       or coalesce(length(btrim(new.payload->>'nome')), 0) not between 1 and 120
       or length(new.email) > 254
       or new.email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    then
        raise exception 'Invalid LEF newsletter signup';
    end if;

    if tg_op = 'INSERT' then
        -- A newsletter opt-in uses the existing email confirmation, without a sales notification.
        new.routing := 'history';
        return new;
    end if;

    select campaign_id into strict target_campaign
      from public.campaign
     where campaign_name = 'newsletter' and archived is not true;

    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.owner_id::text, 0));
    select p.id into target_person
      from public.linkedin_invitations p
     where p.uuid = new.owner_id and lower(btrim(p.email)) = new.email
     order by (p.archived is true),
              exists (select 1 from public.person_campaign m
                       where m.person_id = p.id and m.campaign_id = target_campaign) desc,
              p.created_at nulls last, p.id
     limit 1;

    if target_person is null then
        preferred_language := case new.payload->>'idioma' when 'en' then 'english' else 'portuguese' end;
        insert into public.linkedin_invitations
            (id, uuid, full_name, email, archived, accepted, status, language)
        values
            (gen_random_uuid(), new.owner_id, btrim(new.payload->>'nome'), new.email,
             false, false, 'registered', preferred_language)
        returning id into target_person;
    end if;

    insert into public.person_campaign (person_id, campaign_id)
    values (target_person, target_campaign)
    on conflict (person_id, campaign_id) do nothing;

    new.person := target_person;
    return new;
end;
$$;

revoke all on function lef_journey.register_newsletter_signup() from public, anon, authenticated;

create trigger route_lef_newsletter_signup
before insert on lef_journey.website_inquiry
for each row when (new.brand = 'LEF Brasil' and new.form = 'newsletter')
execute function lef_journey.register_newsletter_signup();

create trigger register_confirmed_lef_newsletter_signup
before update of confirmed_at on lef_journey.website_inquiry
for each row when (
    new.brand = 'LEF Brasil' and new.form = 'newsletter'
    and old.confirmed_at is null and new.confirmed_at is not null
)
execute function lef_journey.register_newsletter_signup();

-- Newsletter consent cannot override a previous opt-out for general brand outreach.
create or replace function lef_journey.email_available(journey_id uuid, pid uuid, addr text)
returns boolean language sql stable security definer set search_path = '' as $$
 select exists(select from lef_journey.campaign j
 where j.id=journey_id
 and not exists(select from lef_journey.exclusion x where x.owner_id=j.owner_id and x.person=pid
   and x.unsubscribe_address is distinct from lower(trim(addr)))
 and (
   (not exists(select from public.crm_email_suppressions s where s.owner_user_id=j.owner_id and lower(trim(s.email))=lower(trim(addr)))
    and not exists(select from lef_journey.exclusion x where x.owner_id=j.owner_id and x.person=pid))
   or exists(select from lef_journey.website_inquiry i where i.owner_id=j.owner_id and i.email=lower(trim(addr))
    and i.brand=j.email_brand and i.confirmed_at is not null and i.form<>'newsletter'
    and not exists(select from lef_journey.email_restriction_event r where r.owner_id=i.owner_id and r.email=i.email
       and (r.reason<>'unsubscribe' or r.event_order>=i.submission_order))
    and not exists(select from public.crm_email_suppressions s where s.owner_user_id=i.owner_id and lower(trim(s.email))=i.email and s.reason<>'unsubscribe')
   )
 ))
$$;
