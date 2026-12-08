import { liveDeliveryEnabled } from "./policy.js";
import {one, owner, rows} from "./db.js";

import {sendingPolicy} from "./journey.js";

// Callers hold the installation advisory lock throughout reservation and claim.
async function nextSlot(db, earliest, reservations) {
  const gap = (await sendingPolicy(db)).gap * 60000;
  const occupied = await rows(db,`select at from (
    select case when claimed is not null then greatest(claimed,sent)
      when $2 and state='scheduled' then scheduled_at
      when $2 and state='queued' and created>now()-interval '2 minutes' then created end at
    from lef_journey.manual_whatsapp where owner_id=$1
    union all
    select case when claimed is not null then greatest(claimed,sent) when $2 and t.state='queued' then t.due end
    from lef_journey.touch t join lef_journey.campaign j on j.id=t.journey where j.owner_id=$1 and t.channel='whatsapp'
  ) slots where at > $3::timestamptz - $4 * interval '1 millisecond' order by at`,[owner(),reservations,earliest,gap]);
  let candidate = +earliest;
  for (const {at} of occupied) {
    if (+at >= candidate + gap) break;
    candidate = Math.max(candidate,+at + gap);
  }
  return new Date(candidate);
}

const eligible = `p.uuid=$1 and p.archived is not true and lef_journey.whatsapp_phone(p.phone)=$3
  and not exists(select 1 from lef_journey.exclusion x where x.owner_id=$1 and x.person=p.id and not x.crm_pause)
  and not exists(select 1 from public.crm_email_suppressions s where s.owner_user_id=$1 and s.reason='unsubscribe'
    and (s.email=lower(trim(p.email)) or exists(select 1 from public.crm_email_messages e where e.owner_user_id=$1 and e.contact_id=p.id and e.recipient=s.email and e.message_key like 'journey/%')))`;

export async function manualRequest(db, b, userId=owner()) {
  if (b.action === "person-history") {
    const messages = await rows(db,`select id,body,scheduled_at,sent,state from lef_journey.manual_whatsapp
      where owner_id=$1 and person=$2 and scheduled_at is not null
      order by (state in ('scheduled','queued','dispatching','uncertain')) desc, scheduled_at desc,id`,[owner(),b.person]);
    return {messages};
  }
  if (b.action === "list-communications") {
    const messages = await rows(db,`select w.id,p.full_name,p.company,w.destination,w.body,coalesce(w.scheduled_at,w.created) scheduled_at,
        'whatsapp' channel,null::text subject,null::text campaign,false preview,w.sender_phone,w.sender_user_id
      from lef_journey.manual_whatsapp w join public.linkedin_invitations p on p.id=w.person and p.uuid=w.owner_id
      where w.owner_id=$1 and (w.state='scheduled' or (w.state='queued' and (w.sender_user_id is not null or w.created>now()-interval '2 minutes')))
      union all
      select t.id,p.full_name,p.company,t.destination,t.body,t.due,t.channel,t.subject,j.name,
        (not $2::boolean or j.authorized_at is null) preview,case when t.channel='whatsapp' then (select campaign_phone from lef_journey.installation where owner_id=$1) end,null::uuid
      from lef_journey.touch t join lef_journey.campaign j on j.id=t.journey
      join lef_journey.member m on m.journey=j.id and m.person=t.person
      join public.linkedin_invitations p on p.id=t.person and p.uuid=j.owner_id
      where j.owner_id=$1 and j.active and t.state='queued' and m.state='active' and m.withdrawn_at is null
      order by scheduled_at,id`,[owner(),liveDeliveryEnabled()]);
    return {messages};
  }
  if (b.action === "list") {
    const messages = await rows(db,`select w.id,p.full_name,w.destination,w.body,w.scheduled_at
      from lef_journey.manual_whatsapp w join public.linkedin_invitations p on p.id=w.person and p.uuid=w.owner_id
      where w.owner_id=$1 and w.state='scheduled' order by w.scheduled_at,w.created,w.id`,[owner()]);
    return {messages};
  }
  if (b.sender && !["company","personal"].includes(b.sender)) throw Error("Invalid sender.");
  const senderUser = b.sender==="personal" ? userId : null;
  const requested = b.scheduledAt ? new Date(b.scheduledAt) : null;
  if (requested && !Number.isFinite(+requested)) throw Error("Choose a valid date and time.");
  const row = await one(db,"select * from lef_journey.manual_whatsapp where request_id=$1 and owner_id=$2",[b.id,owner()]);
  if (row) {
    if (row.sender_user_id!==senderUser || row.person!==b.person || row.destination!==b.phone || row.body!==b.body || Number(row.requested_at)!==Number(requested)) throw Error("This send request already belongs to another draft.");
    if (row.state==="scheduled") return {state:"scheduled",scheduledAt:row.scheduled_at};
    return {state:row.state === "queued" && !row.sender_user_id && Date.now()-new Date(row.created).getTime()>120000 ? "cancelled" :
      row.state === "dispatching" && Date.now()-new Date(row.claimed).getTime()>60000 ? "uncertain" : row.state};
  }
  if (b.confirmed !== true) return {state:"absent"};
  if (b.confirmed!==true || typeof b.body!=="string" || !b.body.trim() || b.body.length>4000) throw Error("Confirm a message of 1 to 4000 characters.");
  if (!await one(db,`select 1 from public.linkedin_invitations p where p.id=$2 and ${eligible}`,[owner(),b.person,b.phone])) return {state:"blocked"};
  const now = new Date();
  if (requested && requested <= now) throw Error("Choose a future date and time.");
  const account = senderUser
    ? await one(db,"select phone,synced>now()-interval '75 seconds' online from lef_journey.personal_whatsapp where installation_owner=$1 and user_id=$2",[owner(),userId])
    : await one(db,"select campaign_phone as phone,true online from lef_journey.installation where owner_id=$1",[owner()]);
  if (senderUser && !account?.phone) throw Error("Link your personal WhatsApp in CRM Configuration.");
  if (b.senderPhone && b.senderPhone!==account?.phone) throw Error("Sender changed. Reopen the message.");
  if (!senderUser && !requested && !await one(db,"select 1 from lef_journey.bridge_sync where owner_id=$1 and synced>now()-interval '75 seconds'",[owner()])) return {state:"offline"};
  const slot = await nextSlot(db,requested || now,true);
  const scheduled = Boolean(requested) || slot > now || !account.online;
  const state = scheduled ? "scheduled" : "queued";
  await db.query("insert into lef_journey.manual_whatsapp(request_id,owner_id,person,destination,body,requested_at,scheduled_at,state,sender_user_id,sender_phone,requested_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
    [b.id,owner(),b.person,b.phone,b.body,requested,scheduled ? slot : null,state,senderUser,account.phone,userId]);
  return {state,scheduledAt:scheduled ? slot : null};
}

export async function claimManual(db,senderUser=null) {
  const now = new Date();
  if (await nextSlot(db,now,false) > now) return;
  return one(db,`update lef_journey.manual_whatsapp set state='dispatching',claimed=now() where id=(
    select id from lef_journey.manual_whatsapp where owner_id=$1 and sender_user_id is not distinct from $2::uuid and
      ((state='queued' and (sender_user_id is not null or created>now()-interval '2 minutes')) or (state='scheduled' and scheduled_at<=now()))
    order by coalesce(scheduled_at,created),created,id limit 1 for update skip locked) returning id,destination as phone,body,true as track_conversation`,[owner(),senderUser]);
}

export async function manualBridge(db,path,b,senderUser=null) {
  const job = await one(db,"select * from lef_journey.manual_whatsapp where id=$1 and owner_id=$2 and sender_user_id is not distinct from $3::uuid",[b.id,owner(),senderUser]);
  if (!job) return null;
  if (path==="/bridge/verify") {
    const valid = job.state==="dispatching" && await one(db,`select 1 from public.linkedin_invitations p where p.id=$2 and ${eligible} and $4::timestamptz>now()-interval '1 minute'`,[owner(),job.person,job.destination,job.claimed]);
    if (!valid) await db.query("update lef_journey.manual_whatsapp set state='cancelled' where id=$1 and state='dispatching'",[job.id]);
    return Boolean(valid);
  }
  if (!["dispatching","uncertain"].includes(job.state)) return {};
  if (!b.provider) await db.query("update lef_journey.manual_whatsapp set state='uncertain' where id=$1",[job.id]);
  else {
    if (b.provider!==job.id.replaceAll("-","").toUpperCase()) throw Error("Acknowledgement does not match the send request.");
    const acknowledged = Number.isFinite(Date.parse(b.acknowledgedAt)) ? b.acknowledgedAt : null;
    const receipt = await one(db,"update lef_journey.manual_whatsapp set state='sent',sent=greatest(claimed,least(now(),coalesce($2::timestamptz,now()))) where id=$1 returning to_jsonb(manual_whatsapp)->>'activity_note_id' as note_id",[job.id,acknowledged]);
    if (!receipt.note_id) await db.query("insert into public.note(creator,main_person_id,note_title,note_description,notes_type,date,status,archived) values($1,$2,$4,$3,'whatsapp',now(),'ready',false)",[job.requested_by || owner(),job.person,job.body,["WhatsApp",job.sender_user_id?"Personal":"Company",job.sender_phone].filter(Boolean).join(" / ")]);
  }
  return {};
}
