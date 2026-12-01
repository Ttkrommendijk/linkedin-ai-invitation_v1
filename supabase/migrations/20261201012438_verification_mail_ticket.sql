create table lef_journey.website_key (
 owner_id uuid not null references auth.users(id),
 brand text not null check(brand in ('ServiceFlow','LEF Brasil')),
 key_hash text not null check(length(key_hash)=64),
 primary key(owner_id,brand)
);
grant select on lef_journey.website_key to lef_campaign_runtime;
alter table lef_journey.website_inquiry
 add column confirm_token text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text,'-',''),
 add column verification_ticket uuid unique;
grant update(verification_ticket) on lef_journey.website_inquiry to lef_campaign_runtime;

create function public.consume_website_verification_ticket(p_ticket uuid)
returns jsonb language sql security definer set search_path='' as $$
 update lef_journey.website_inquiry i set verification_ticket=null
 from public.crm_email_settings s where i.verification_ticket=p_ticket
 and i.owner_id=s.owner_user_id and s.enabled and i.wording is not null
 and i.verification_attempt>clock_timestamp()-interval '2 minutes'
 and i.submitted_at>clock_timestamp()-interval '24 hours'
 and i.confirmed_at is null and not i.verification_sent
 and not exists(select from lef_journey.email_restriction_event r where r.owner_id=i.owner_id
  and r.email=i.email and r.reason='unsubscribe' and r.event_order>=i.submission_order)
 returning jsonb_build_object('id',i.id,'email',i.email,'brand',i.brand,'token',i.confirm_token,'sender',s.from_address)
$$;
revoke all on function public.consume_website_verification_ticket(uuid) from public,anon,authenticated;
grant execute on function public.consume_website_verification_ticket(uuid) to service_role;
