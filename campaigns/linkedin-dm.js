import { one, owner, rows } from "./db.js";
import { finish, holdForReply, sendingPolicy } from "./journey.js";
import { linkedInProfile, liveDeliveryEnabled, workTime } from "./policy.js";
import { profileKey } from "./profile-refresh.js";

const channel = "linkedin_dm";
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const messageId = /^urn:li:(?:msg_message|fsd_message):[^\s]{1,500}$/;
const recipientId = /^urn:li:fsd_profile:[A-Za-z0-9_-]{8,120}$/;
const savedRecipient = `(select d.recipient_urn from lef_journey.linkedin_delivery_identity d
  where d.owner_id=j.owner_id and d.profile_key=substring(lower(t.destination) from '^https://www[.]linkedin[.]com/in/([a-z0-9_%_-]+)/?$')
  and d.verified_at>=now()-interval '2 months')`;
const recentSnapshot = `exists(select from public.linkedin_profile_snapshots s
  where s.owner_id=j.owner_id and s.profile_key=substring(lower(t.destination) from '^https://www[.]linkedin[.]com/in/([a-z0-9_%_-]+)/?$')
  and s.scraped_at>=now()-interval '2 months')`;

const owned = `from lef_journey.touch t join lef_journey.campaign j on j.id=t.journey
  join lef_journey.member m on m.journey=j.id and m.person=t.person
  join public.linkedin_invitations p on p.id=t.person and p.uuid=j.owner_id and not p.archived
  where j.owner_id=$1 and t.channel='linkedin_dm'`;
const eligible = `and j.active and j.authorized_at is not null and j.linkedin_dm_enabled and j.planner_prompts is not null
  and t.after_touch is null and not exists(select from lef_journey.touch concurrent where concurrent.person=t.person and concurrent.id<>t.id and concurrent.state in ('dispatching','uncertain'))
  and m.withdrawn_at is null and m.state='active' and t.planner_revision=j.planner_revision
  and p.accepted and p.first_message_sent_at is null and coalesce(p.message_count,0)=0
  and coalesce(p.status,'') not in ('first message sent','message responded')
  and not exists(select from lef_journey.exclusion x where x.owner_id=j.owner_id and x.person=t.person)
  and not exists(select from public.crm_email_suppressions s where s.owner_user_id=j.owner_id and s.email=lower(trim(p.email)) and s.reason='unsubscribe')
  and not exists(select from lef_journey.touch old where old.person=t.person and old.channel='linkedin_dm' and old.state='sent')`;
const ready = `${eligible} and t.due<=now()`;

function requireValue(ok, message) {
  if (!ok) throw Error(message);
}

function sendingUsage(db, policy, person = null, minimumDays = 0, journey = null) {
  return one(db,`select count(*) filter (where h.channel='linkedin_dm' and (greatest(h.claimed,h.sent) at time zone $2)::date=(now() at time zone $2)::date)::int used,
      bool_or(greatest(h.claimed,h.sent)>now()-$3*interval '1 minute') as spaced,
      bool_or(h.person=$4 and ($6::uuid is null or h.journey<>$6 or not h.channel_review) and h.state='sent' and h.sent>now()-$5*interval '1 day') as recent
      from lef_journey.touch h join lef_journey.campaign j on j.id=h.journey where j.owner_id=$1
        and greatest(h.claimed,h.sent)>now()-greatest(2,$5)*interval '1 day'`,[owner(),policy.zone,policy.gap,person,minimumDays,journey]);
}

export async function linkedinDm(db, action, input) {
  if (action === "queue") {
    const policy = await sendingPolicy(db);
    if (!liveDeliveryEnabled() || !policy[channel] || !workTime(new Date(),policy)) return [];
    const usage = await sendingUsage(db,policy);
    if (usage.used >= policy[channel] || usage.spaced) return [];
    const queue = await rows(db,`select t.id,t.person,t.destination,t.body,t.due,p.linkedin_url,p.full_name,p.company,j.name as campaign,
      case when ${recentSnapshot} then ${savedRecipient} end as recipient_urn
      ${owned} and t.state='queued' ${ready}
      and (t.linkedin_checked_at is null or t.linkedin_checked_at<now()-interval '15 minutes')
      order by t.due,t.id limit 20`,[owner()]);
    return queue.filter(item => linkedInProfile(item.linkedin_url) === item.destination);
  }
  if (action === "monitor") {
    return rows(db,`select t.id,t.destination,t.provider_id,case when t.state='uncertain' then t.body end as verify_body ${owned}
      and (t.state='sent' and t.provider_id is not null and m.withdrawn_at is null or t.state='uncertain' and t.claimed is not null)
      and (t.linkedin_checked_at is null or t.linkedin_checked_at<now()-interval '15 minutes')
      order by t.linkedin_checked_at nulls first,t.sent,t.id limit 20`,[owner()]);
  }
  requireValue(typeof input.id === "string" && uuid.test(input.id), "LinkedIn action ID required");
  if (action === "recipient") {
    const t = await one(db,`select t.destination,p.linkedin_url ${owned}
      and t.id=$2 and t.state='queued' ${ready}`,[owner(),input.id]);
    const key = t && profileKey(t.destination);
    requireValue(key && input.url === t.destination && linkedInProfile(t.linkedin_url) === t.destination &&
      typeof input.recipient_urn==="string" && recipientId.test(input.recipient_urn), "LinkedIn recipient evidence unavailable");
    await db.query(`insert into lef_journey.linkedin_delivery_identity(owner_id,profile_key,recipient_urn)
      values($1,$2,$3) on conflict(owner_id,profile_key) do update set recipient_urn=excluded.recipient_urn,verified_at=now()`,
    [owner(),key,input.recipient_urn]);
    return {saved:true};
  }
  if (action === "verify") {
    const t = await one(db,`select t.body,t.destination,p.linkedin_url,${savedRecipient} recipient_urn ${owned}
      and t.id=$2 and t.state='dispatching' and t.claimed>now()-interval '2 minutes' ${ready}`,[owner(),input.id]);
    const policy = await sendingPolicy(db);
    return {verified:Boolean(t && liveDeliveryEnabled() && policy[channel] && workTime(new Date(),policy) &&
      t.body === input.body && t.destination === input.url && linkedInProfile(t.linkedin_url) === t.destination &&
      (input.recipient_urn === undefined || (t.recipient_urn && t.recipient_urn === input.recipient_urn)))};
  }
  if (action === "claim") {
    const policy = await sendingPolicy(db);
    if (!liveDeliveryEnabled() || !policy[channel] || !workTime(new Date(),policy)) return {claimed:false};
    const t = await one(db,`select t.*,p.linkedin_url,j.min_days,${savedRecipient} recipient_urn ${owned}
      and t.id=$2 and t.state='queued' ${ready}`,[owner(),input.id]);
    if (!t || t.body !== input.body || t.destination !== input.url || linkedInProfile(t.linkedin_url) !== t.destination ||
        (input.recipient_urn !== undefined && (!t.recipient_urn || t.recipient_urn !== input.recipient_urn)))
      return {claimed:false};
    const usage = await sendingUsage(db,policy,t.person,t.min_days,t.channel_review ? t.journey : null);
    if (usage.used >= policy[channel] || usage.spaced || usage.recent) return {claimed:false};
    await db.query("update lef_journey.touch set state='dispatching',claimed=now() where id=$1",[t.id]);
    return {claimed:true};
  }

  const t = await one(db,`select t.*,m.withdrawn_at ${owned} and t.id=$2`,[owner(),input.id]);
  requireValue(t && t.destination === input.url, "LinkedIn action unavailable");
  if (action === "defer") {
    if (["queued","sent","uncertain"].includes(t.state)) await db.query("update lef_journey.touch set linkedin_checked_at=now() where id=$1",[t.id]);
    return {};
  }
  if (action === "skip") {
    if (t.state === "queued") {
      const reason = "LinkedIn first-message eligibility could not be verified.";
      await db.query(`update lef_journey.touch set state='cancelled',linkedin_ineligible=true,linkedin_checked_at=now(),reason=$2 where id=$1`,[t.id,reason]);
      await db.query(`update lef_journey.member set due=least(due,now()) where journey=$1 and person=$2 and state='active'`,[t.journey,t.person]);
    }
    return {};
  }
  if (action === "sent") {
    requireValue(typeof input.message_id === "string" && messageId.test(input.message_id) && input.body === t.body,
      "Verified LinkedIn message evidence required");
    if (t.state === "sent" && t.provider_id === input.message_id) return {recorded:true};
    requireValue(["dispatching","uncertain"].includes(t.state), "LinkedIn send was not reserved");
    await finish(db,t.id,input.message_id,channel);
    await db.query(`insert into public.note(creator,main_person_id,note_title,note_description,notes_type,date,status,archived)
      values($1,$2,'LinkedIn · Mensagem enviada',$3,'linkedin',now(),'ready',false)`,[owner(),t.person,t.body]);
    return {recorded:true};
  }
  requireValue(action === "replies", "Unknown LinkedIn action");
  requireValue(t.state === "sent" && t.provider_id && t.provider_id === input.anchor && !t.withdrawn_at,
    "Verified outgoing message required for monitoring");
  requireValue(Array.isArray(input.messages) && input.messages.length <= 20 && input.messages.every(item => item &&
    typeof item.id === "string" && item.id !== t.provider_id && messageId.test(item.id) &&
    typeof item.body === "string" && item.body.trim() && item.body.length <= 4000), "Invalid LinkedIn reply evidence");
  let recorded = 0;
  for (const message of input.messages) {
    const inbound = await one(db,`insert into lef_journey.inbound(owner_id,channel,external_id,address,body,received)
      values($1,'linkedin_dm',$2,$3,$4,date_trunc('milliseconds',clock_timestamp())) on conflict do nothing returning received`,
      [owner(),message.id,t.destination,message.body]);
    if (!inbound) continue;
    await db.query(`insert into lef_journey.reply_action(owner_id,channel,external_id,person,received,journey)
      values($1,'linkedin_dm',$2,$3,$4,$5)`,[owner(),message.id,t.person,inbound.received,t.journey]);
    await db.query(`insert into public.note(creator,main_person_id,note_title,note_description,notes_type,date,status,archived)
      values($1,$2,'Revisar resposta por LinkedIn',$3,'linkedin',$4,'ready',false)`,[owner(),t.person,message.body,inbound.received]);
    await holdForReply(db,{person:t.person,journey:t.journey,body:message.body,channel,when:inbound.received});
    recorded++;
  }
  await db.query("update lef_journey.touch set linkedin_checked_at=now() where id=$1",[t.id]);
  return {recorded};
}
