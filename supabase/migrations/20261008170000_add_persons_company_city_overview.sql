-- Additive read projection for the Persons list. Existing views stay intact.
-- Caller permissions/RLS apply throughout; only the signed-in owner's rows
-- are exposed. The lateral aggregate preserves the original row cardinality.
create view public.vw_linkedin_persons_city_overview
with (security_invoker = true)
as
select base.*, linked.company_city
from public.vw_linkedin_invitations_reminder_overview base
left join lateral (
  select case when count(distinct i.company_id) = 1
    then max(nullif(btrim(c.city), '')) else null end as company_city
  from public.linkedin_invitations i
  left join public.company c on c.company_id = i.company_id
  where i.linkedin_url = base.url and i.uuid = base.uuid
) linked on true
where base.uuid = (select auth.uid());

revoke all on public.vw_linkedin_persons_city_overview from public, anon, authenticated;
grant select on public.vw_linkedin_persons_city_overview to authenticated;
comment on view public.vw_linkedin_persons_city_overview is
  'Owner-scoped Persons overview with city from the linked CRM company; conflicting company links leave city empty.';
notify pgrst, 'reload schema';
