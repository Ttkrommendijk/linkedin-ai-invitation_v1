import { createHash } from "node:crypto";
import { owner, rows } from "./db.js";

import { gmailAddressSQL } from "./policy.js";

export async function audience(db, journey, path, input) {
  const matches = await rows(db, `select p.id,p.full_name,p.company,
    case when (x.person is not null or channels.opted_out) and not channels.email then 'blocked'
      when m.person is not null and m.withdrawn_at is null then 'enrolled'
      when not channels.email and not channels.whatsapp and not channels.linkedin_dm then 'unavailable' else 'available' end as status
    from public.linkedin_invitations p
    left join lef_journey.member m on m.person=p.id and m.journey=$2
    left join lef_journey.exclusion x on x.person=p.id and x.owner_id=p.uuid
    cross join lateral(select
      coalesce(trim(p.email) ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+[.][^[:space:]@,;<>]+$',false)
        and not (${gmailAddressSQL})
        and lef_journey.email_available($2,p.id,p.email) as email,
      lef_journey.whatsapp_phone(p.phone) is not null as whatsapp,
      (coalesce(p.accepted,false) and coalesce(p.linkedin_url,'') ~* '^https://((www|br)[.])?linkedin[.]com/in/[^/?#]+/?([?#].*)?$'
        and p.first_message_sent_at is null and coalesce(p.message_count,0)=0
        and exists(select from lef_journey.campaign j where j.id=$2 and j.owner_id=p.uuid and j.linkedin_dm_enabled)) as linkedin_dm,
      exists(select from public.crm_email_suppressions s where s.owner_user_id=p.uuid and s.reason='unsubscribe' and
        (s.email=lower(trim(p.email)) or exists(select from public.crm_email_messages e where e.owner_user_id=p.uuid and e.contact_id=p.id
          and e.recipient=s.email and e.message_key like 'journey/%'))) as opted_out) channels
    where p.uuid=$1 and not p.archived and ($3='' or strpos(lower(p.full_name),lower($3))>0)
      and ($4='' or strpos(lower(p.company),lower($4))>0)
      and ($5::uuid is null or exists(select from public.person_campaign pc join public.campaign c using(campaign_id)
        where pc.person_id=p.id and pc.campaign_id=$5 and not c.archived))
      and ($6='' or ($6='email' and channels.email) or ($6='whatsapp' and channels.whatsapp and x.person is null and not channels.opted_out)
        or ($6='linkedin_dm' and channels.linkedin_dm and x.person is null and not channels.opted_out))
    order by p.full_name,p.id`, [owner(),journey,String(input.name || "").trim(),String(input.company || "").trim(),input.tag || null,input.channel || ""]);
  const available = matches.filter(p => p.status === "available");
  const snapshot = createHash("sha256").update(JSON.stringify([journey,available.map(p => p.id)])).digest("hex");
  if (path === "/api/audience") return {matches,snapshot};
  if (snapshot !== input.snapshot) throw Error("A seleção mudou. Pesquise novamente.");
  const ids = available.filter(p => !input.person || p.id === input.person).map(p => p.id);
  const added = await rows(db,`insert into lef_journey.member(journey,person)
    select $1,unnest($2::uuid[]) on conflict(journey,person) do update set withdrawn_at=null,
    due=greatest(lef_journey.member.due,now()) where lef_journey.member.withdrawn_at is not null returning person`,[journey,ids]);
  return {added:added.length,skipped:(input.person ? 1 : matches.length)-added.length};
}
