import {one, owner, rows} from "./db.js";

// Keep the send's destination and sender identity bound to the current contact.
const monitored = `
  from (
    select person,destination,sent as since from lef_journey.manual_whatsapp
    where owner_id=$1 and sender_user_id is not distinct from $2::uuid
      and sender_phone=$3 and state='sent' and sent is not null
    union all
    select person,destination,since from lef_journey.whatsapp_monitor
    where owner_id=$1 and sender_user_id=$2 and sender_phone=$3
  ) w join public.linkedin_invitations p on p.id=w.person and p.uuid=$1
  where p.archived is not true and lef_journey.whatsapp_phone(p.phone)=w.destination`;

export async function conversationBridge(db,user,path,b) {
  const args = [owner(),user,b.account];
  if (path==="conversations") {
    return rows(db,`select w.destination phone,date_trunc('second',min(w.since)) since
      ${monitored} group by w.destination having count(distinct w.person)=1`,args);
  }
  if (typeof b.id!=="string" || !b.id || typeof b.body!=="string" || !b.body.trim()
      || !Number.isFinite(Date.parse(b.at)) || typeof b.outgoing!=="boolean") throw Error("Invalid conversation event.");
  const candidates = await rows(db,`select w.person,min(date_trunc('second',w.since)) since
    ${monitored} and w.destination=$4 group by w.person limit 2`,[...args,b.phone]);
  if (candidates.length!==1 || Date.parse(b.at)<+candidates[0].since) return {};
  const creator=user || owner();
  const key = user ? b.id : "company/"+b.account+"/"+b.id;
  const fresh=await one(db,"insert into lef_journey.personal_whatsapp_reply values($1,$2) on conflict do nothing returning event_id",[creator,key]);
  if (fresh) await db.query(`insert into public.note(creator,main_person_id,note_title,note_description,notes_type,date,status,archived)
    values($1,$2,$3,$4,'whatsapp',$5,'ready',false)`,
    [creator,candidates[0].person,`WhatsApp / ${b.outgoing?"Sent":"Received"} / ${b.account}`,b.body.slice(0,4000),b.at]);
  return {};
}
