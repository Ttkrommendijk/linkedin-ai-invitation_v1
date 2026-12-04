import { one, rows, owner, locked } from "./db.js";
import { phone, limits, workTime, gmailAddressSQL, liveDeliveryEnabled } from "./policy.js";
import { reservationPlanner } from "./slots.js";
import { decide, chooseCandidate, repeatsPitch } from "./agent.js";

const staleBridgeSQL = `not exists(select from lef_journey.bridge_sync where owner_id=$1 and synced>now()-interval '1 minute')`;
const hasWhatsAppHistorySQL = person => `exists(select from lef_journey.touch w where w.person=${person} and w.channel='whatsapp' and w.claimed is not null)`;
const contextSQL = `select m.*,j.owner_id,j.campaign_id,j.active,j.brief,j.max_attempts,j.email_max,j.whatsapp_max,j.min_days,
 (j.authorized_at is not null and ${staleBridgeSQL}) bridge_offline, ${hasWhatsAppHistorySQL("m.person")} whatsapp_history,
 j.authorized_at,p.full_name,p.email,(${gmailAddressSQL}) as gmail,lef_journey.whatsapp_phone(p.phone) as phone,p.headline,p.company,p.language,p.comments,p.accepted,p.message,p.first_message,
 exists(select 1 from lef_journey.exclusion x where x.owner_id=j.owner_id and x.person=m.person) and not lef_journey.email_available(j.id,m.person,p.email) excluded,
 not lef_journey.email_available(j.id,m.person,p.email) suppressed,
 exists(select 1 from public.crm_email_suppressions s where s.owner_user_id=j.owner_id and s.email=lower(trim(p.email)) and s.reason='unsubscribe') or exists(select from lef_journey.exclusion x where x.owner_id=j.owner_id and x.person=m.person) unsubscribed,
 m.due<=now() as ready,sent.attempts,sent.emails,sent.whatsapps
 from lef_journey.member m join lef_journey.campaign j on m.journey=j.id
 join public.linkedin_invitations p on p.id=m.person and p.uuid=j.owner_id and p.archived=false
 cross join lateral (select count(*)::int attempts,count(*) filter(where channel='email')::int emails,
 count(*) filter(where channel='whatsapp')::int whatsapps from lef_journey.touch
 where journey=m.journey and person=m.person and state='sent') sent
 where j.owner_id=$1 and m.withdrawn_at is null`;
const context = (db, j, p) =>
  one(db, contextSQL + " and m.journey=$2 and m.person=$3", [owner(), j, p]);
function atLimit(c) {
  return c.max_attempts != null ? c.attempts >= c.max_attempts
    : c.emails >= c.email_max && c.whatsapps >= c.whatsapp_max;
}

// Used at final release with the current touch (t) and campaign (j).
export const belowAttemptLimitSQL = `(select count(*) from lef_journey.touch prior
  where prior.journey=t.journey and prior.person=t.person and prior.state='sent'
  and (j.max_attempts is not null or prior.channel=t.channel))
  < coalesce(j.max_attempts,case when t.channel='email' then j.email_max else j.whatsapp_max end)`;
function eligible(c) {
  if (
    !c?.active ||
    c.state !== "active" ||
    c.excluded ||
    atLimit(c)
  )
    return [];
  const out = [];
  if (
    (c.email_max == null || c.emails < c.email_max) &&
    !c.gmail && !c.suppressed &&
    /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(c.email?.trim() || "")
  )
    out.push("email");
  if (c.attempts === 0 && out.length) return out;
  if ((c.whatsapp_max == null || c.whatsapps < c.whatsapp_max) && !c.unsubscribed && phone(c.phone)) out.push("whatsapp");
  return out;
}
export async function sendingPolicy(db) {
  const stored = await one(
    db,
    "select settings from lef_journey.pacing where owner_id=$1",
    [owner()],
  );
  return limits({ ...process.env, ...stored?.settings });
}
export async function syncAudience() {
  await locked((db) =>
    db.query(
      `insert into lef_journey.exclusion(owner_id,person,reason,unsubscribe_address)
    select distinct s.owner_user_id,e.contact_id,'Unsubscribed from campaign outreach',s.email from public.crm_email_suppressions s
    join public.crm_email_messages e on e.owner_user_id=s.owner_user_id and e.recipient=s.email
    where s.owner_user_id=$1 and s.reason='unsubscribe' and e.contact_id is not null and e.message_key like 'journey/%'
    on conflict do nothing`,
      [owner()],
    ),
  );

}
export async function reviewReply() {
  const c = await locked((db) =>
    one(
      db,
      contextSQL +
        ` and j.active and m.state='review' and m.reason like 'Reply via %'
    and not exists(select 1 from lef_journey.exclusion x where x.person=m.person and x.owner_id=j.owner_id)
    order by m.due limit 1`,
      [owner()],
    ),
  );
  if (!c) return;
  const history = await locked((db) =>
    rows(
      db,
      "select channel,body,sent from lef_journey.touch where person=$1 and state='sent' order by sent desc limit 6",
      [c.person],
    ),
  );
  const d = await decide(
    {
      brief: c.brief,
      reply: c.reason,
      history,
      task: "Recommend the next human action given this reply. Include any requested date or commitment in the reason. Keep this contact out of automated prospecting.",
    },
    [],
  );
  await locked((db) =>
    db.query(
      "update lef_journey.member set reason=$4 where journey=$1 and person=$2 and state='review' and reason=$3",
      [
        c.journey,
        c.person,
        c.reason,
        "Next step: " + d.reason + "\n" + c.reason,
      ],
    ),
  );
}
const openStates = "('queued','dispatching','uncertain')";
const campaignBusyStates = "('queued','dispatching')";

async function releaseOfflineDrafts(db) {
  // A queued draft is safe to replace. Never change claimed or uncertain sends.
  await db.query(`update lef_journey.touch t set state='cancelled',
    reason='Aguardando sincronização do WhatsApp antes de preparar outro envio.'
    from lef_journey.campaign j where j.id=t.journey and j.owner_id=$1
    and j.active and j.authorized_at is not null and t.state='queued' and t.claimed is null
    and ${staleBridgeSQL} and (t.channel='whatsapp' or ${hasWhatsAppHistorySQL("t.person")})`, [owner()]);
}
export async function shortlists(db, skipBusy = false) {
  const policy = await sendingPolicy(db);
  return rows(db,`with todays_sends as (
    select t.journey,exists(select from lef_journey.touch older
      where older.journey=t.journey and older.person=t.person and older.state='sent'
      and (older.sent,older.id)<(t.sent,t.id)) as followup
    from lef_journey.touch t join lef_journey.campaign j on j.id=t.journey
    where j.owner_id=$1 and j.active and t.state='sent'
      and t.sent >= date_trunc('day',now(),$3)
  ), balance as (
    select journey,count(*) filter(where followup)<count(*) filter(where not followup) as prefer_followup
    from todays_sends group by journey
  ), candidates as (
    select m.journey,m.person,m.due,p.full_name,p.company,p.headline,j.brief,
      prior.sent is not null as followup,
      coalesce(balance.prefer_followup,false) as prefer_followup
    from lef_journey.member m join lef_journey.campaign j on j.id=m.journey
    join public.linkedin_invitations p on p.id=m.person and p.uuid=j.owner_id and not p.archived
    left join balance on balance.journey=m.journey
    left join lateral(select max(sent) sent,count(*) n,count(*) filter(where channel='email') emails,
      count(*) filter(where channel='whatsapp') whatsapps from lef_journey.touch
      where journey=m.journey and person=m.person and state='sent') prior on true
    where j.owner_id=$1 and j.active and m.withdrawn_at is null and m.state='active' and m.due<=now()
    and (j.max_attempts is null or prior.n<j.max_attempts)
    and (($4 and coalesce(j.email_max,20)>prior.emails and not (${gmailAddressSQL}) and trim(p.email) ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+[.][^[:space:]@,;<>]+$'
      and lef_journey.email_available(j.id,p.id,p.email))
      or ($5 and (j.authorized_at is null or not (${staleBridgeSQL})) and coalesce(j.whatsapp_max,20)>prior.whatsapps and lef_journey.whatsapp_phone(p.phone) is not null
        and not lef_journey.requires_first_email(j.id,p.id)
    and not exists(select from public.crm_email_suppressions where owner_user_id=j.owner_id and email=lower(trim(p.email)) and reason='unsubscribe')
    and not exists(select from lef_journey.exclusion where owner_id=j.owner_id and person=m.person)))
    and not exists(select from lef_journey.touch where person=m.person and state in ${openStates})
    and not (j.authorized_at is not null and ${staleBridgeSQL} and ${hasWhatsAppHistorySQL("m.person")})
    and not exists(select from lef_journey.touch where person=m.person and sent>now()-j.min_days*interval '1 day')
    and (not $2 or not exists(select from lef_journey.touch where journey=j.id and state in ${campaignBusyStates}))
    ), ranked as (
      select candidates.*,dense_rank() over(partition by journey order by (followup=prefer_followup) desc) as group_rank,
        row_number() over(partition by journey,followup order by due,person) as position
      from candidates
    ) select * from ranked where group_rank=1 and position<=5 order by due,person`,
    [owner(),skipBusy,policy.zone,policy.email>0,policy.whatsapp>0]);
}
export async function plan() {
  const candidates = await locked(async db => {
    if (liveDeliveryEnabled()) await releaseOfflineDrafts(db);
    return shortlists(db,true);
  });
  if (!candidates.length) return;
  const first = candidates[0];
  const group = candidates.filter(c => c.journey === first.journey);
  const person = await chooseCandidate(first.brief,group.map(({person,full_name,company,headline,due,followup}) =>
    ({person,name:full_name,company,role:headline,due,followup})));
  const item = await locked(async (db) => {
    const c = await context(db, first.journey, person);
    if (!c?.active || c.state!=="active" || c.excluded || !c.ready) return;
    if (await one(db,`select 1 from lef_journey.touch where
      (person=$1 and state in ${openStates}) or (journey=$2 and state in ${campaignBusyStates}) limit 1`,[c.person,c.journey])) return;
    const lease = await one(
      db,
      "update lef_journey.member set due=now()+interval '5 minutes' where journey=$1 and person=$2 returning due::text stamp",
      [c.journey, c.person],
    );
    const notes = await rows(
      db,
      "select note_title,note_description,date,notes_type from public.note where creator=$1 and main_person_id=$2 and archived=false order by date desc nulls last limit 20",
      [owner(), c.person],
    );
    const snapshot = await one(db, `select s.profile,s.scraped_at from public.linkedin_invitations p
      join public.linkedin_profile_snapshots s on s.owner_id=p.uuid and s.profile_key=
        substring(lower(p.linkedin_url) from '^https://(?:(?:www|br)[.])?linkedin[.]com/in/([a-z0-9_%_-]+)/?(?:[?#].*)?$')
      where p.uuid=$1 and p.id=$2`, [owner(), c.person]);
    const history = await rows(
      db,
      `select channel,subject,body,sent,journey=$2 as "thisCampaign" from lef_journey.touch
       where person=$1 and state='sent' order by (journey=$2) desc,sent desc limit 20`,
      [c.person,c.journey],
    );
    const inbound = await rows(
      db,
      `select channel,body,received from lef_journey.inbound where owner_id=$1 and address in ($2,$3) order by received desc limit 20`,
      [owner(), c.email?.toLowerCase().trim(), phone(c.phone)],
    );
    const policy = await sendingPolicy(db);
    const reserve = await reservationPlanner(db,policy,true);
    const nextSlots = Object.fromEntries(["email","whatsapp"].filter(channel => policy[channel]>0)
      .map(channel => [channel,reserve(channel,c.person,new Date(),false)]));
    return { c, notes, snapshot, history, inbound, policy, nextSlots, ...lease };
  });
  if (!item) return;
  const { c, stamp } = item,
    allowed = eligible(c).filter(channel => item.policy[channel] > 0 &&
      !(c.bridge_offline && (channel === "whatsapp" || c.whatsapp_history)));
  if (!allowed.length && eligible(c).length) return;
  const d = allowed.length
    ? await decide(
        {
          brief: c.brief,
          channelAvailability: Object.fromEntries(allowed.map(channel => [channel,item.nextSlots[channel]])),
          instruction: "Use email for a cold introduction. For WhatsApp choose a concrete reason the recipient expects this conversation from the CRM history or campaign context. An unanswered email or earlier available slot alone never justifies switching channels. Respect any agreed date and use wait with days if it is too early.",
          today: new Date().toLocaleDateString("sv-SE",{timeZone:item.policy.zone}),
          profile: {
            ...(item.snapshot ? {savedLinkedInProfile:item.snapshot} : {}),
            name: c.full_name,
            company: c.company,
            role: c.headline,
            language: c.language,
            comments: c.comments,
            savedInvitation: c.message,
            savedFirstMessage: c.first_message,
            connected: c.accepted,
          },
          attempts: c.attempts,
          sentEmailCount: c.emails,
          remainingAttempts: c.max_attempts == null ? { email: Math.max(0, c.email_max-c.emails), whatsapp: Math.max(0, c.whatsapp_max-c.whatsapps) } : c.max_attempts-c.attempts,
          notes: item.notes,
          previousMessages: item.history,
          inbound: item.inbound,
        },
        allowed,
      )
    : {
        action: "review",
        reason: "No available channel or attempt limit reached",
        days: 0,
      };
  await locked(async (db) => {
    const fresh = await context(db, c.journey, c.person);
    if (
      !fresh?.active ||
      fresh.excluded ||
      fresh.brief !== c.brief ||
      fresh.state !== "active" ||
      fresh.due.getTime() !== new Date(stamp).getTime()
    )
      return;
    if (allowed.includes(d.action)) {
      if (!eligible(fresh).includes(d.action)) return;
      if (fresh.bridge_offline && (d.action === "whatsapp" || fresh.whatsapp_history)) return;
      const earliest = new Date(Date.now() + d.days * 86400000);
      const reserve = await reservationPlanner(db, await sendingPolicy(db), true);
      const due = reserve(d.action, c.person, earliest);
      if (!due) return;
      if (d.days > 0 || Object.values(item.nextSlots).some(at => at && +due - +at > 30*60000)) {
        await db.query("update lef_journey.member set due=$3,reason=$4 where journey=$1 and person=$2",
          [c.journey,c.person,d.days>0 ? earliest : due,d.reason]);
        return;
      }
      const dest =
        d.action === "email"
          ? fresh.email.trim().toLowerCase()
          : phone(fresh.phone);
      await db.query(
        `insert into lef_journey.touch(journey,person,channel,destination,subject,body,reason,due,earliest_send)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict do nothing`,
        [
          c.journey,
          c.person,
          d.action,
          dest,
          d.subject,
          d.body,
          d.reason,
          due,
          earliest,
        ],
      );
    } else {
      const state =
        d.action === "stop" || atLimit(fresh)
          ? "stopped"
          : d.action === "wait"
            ? "active"
            : "review";
      await db.query(
        "update lef_journey.member set state=$3,reason=$4,due=now()+$5*interval '1 day' where journey=$1 and person=$2",
        [
          c.journey,
          c.person,
          state,
          (d.action === "linkedin" ? "LinkedIn: " : "") + d.reason,
          Math.max(1, d.days),
        ],
      );
    }
  });
}
export async function claim(channel) {
  if (!liveDeliveryEnabled()) return null;
  return locked(async (db) => {
    const policy = await sendingPolicy(db);
    if (!workTime(new Date(), policy)) return null;
    const t = await one(
      db,
      `select t.* from lef_journey.touch t join lef_journey.campaign j on j.id=t.journey
      where j.owner_id=$1 and j.active and j.authorized_at is not null and t.state='queued' and t.channel=$2 and t.due<=now() order by t.due limit 1`,
      [owner(), channel],
    );
    if (!t) return null;
    const c = await context(db, t.journey, t.person);
    if (
      !eligible(c).includes(channel) ||
      t.destination !==
        (channel === "email" ? c.email.trim().toLowerCase() : phone(c.phone))
    ) {
      await db.query(
        "update lef_journey.touch set state='cancelled' where id=$1",
        [t.id],
      );
      return null;
    }
    if (channel === "email" && c.attempts > 0) {
      const history = await rows(db,"select body from lef_journey.touch where person=$1 and state='sent' order by sent desc limit 20",[t.person]);
      if (repeatsPitch(t.body,history)) {
        await db.query("update lef_journey.touch set state='cancelled',reason=$2 where id=$1",
          [t.id,"Rascunho repetiu uma abordagem anterior; preparar novo acompanhamento."]);
        await db.query("update lef_journey.member set due=now() where journey=$1 and person=$2",[t.journey,t.person]);
        return null;
      }
    }
    const reschedule = async earliest => {
      const reserve = await reservationPlanner(db, policy, true, t.id);
      const at = reserve(channel, t.person, earliest);
      if (at) await db.query("update lef_journey.touch set due=$2 where id=$1", [t.id,at]);
    };
    const mail = await one(
      db,
      "select 1 from lef_journey.mail_cursor where owner_id=$1 and synced>now()-interval '1 hour'",
      [owner()],
    );
    if (!mail) return null;
    await releaseOfflineDrafts(db);
    if (!await one(db,"select 1 from lef_journey.touch where id=$1 and state='queued'",[t.id])) return null;
    const usage = await one(
      db,
      `select count(*)::int n,count(*) filter(where t.channel=$2)::int per_channel,
      bool_or(t.person=$3) duplicate,max(greatest(t.claimed,t.sent)) last from lef_journey.touch t join lef_journey.campaign j on j.id=t.journey
      where j.owner_id=$1 and t.claimed is not null and (greatest(t.claimed,t.sent) at time zone $4)::date=(now() at time zone $4)::date`,
      [owner(), channel, t.person, policy.zone],
    );
    if (usage.duplicate) {
      await reschedule(new Date());
      return null;
    }
    if (usage.n >= policy.daily || usage.per_channel >= policy[channel]) {
      await reschedule(new Date());
      return null;
    }
    if (channel === "whatsapp" && await one(db,`select 1 from lef_journey.manual_whatsapp
      where owner_id=$1 and greatest(claimed,sent)>now()-$2*interval '1 minute' limit 1`,[owner(),policy.gap])) return null;
    const rolling = await one(db, `select count(*) filter(where t.channel=$2 and greatest(t.claimed,t.sent)>now()-interval '1 hour')::int n,
      max(greatest(t.claimed,t.sent)) last from lef_journey.touch t join lef_journey.campaign j on j.id=t.journey
      where j.owner_id=$1 and t.claimed is not null and greatest(t.claimed,t.sent)>now()-interval '4 hours'`, [owner(),channel]);
    if (rolling.n >= policy.hourly[channel] || Date.now() - new Date(rolling.last).getTime() < policy.gap * 60000)
      return null;
    const recent = await one(
      db,
      `select max(sent)+$2*interval '1 day' as earliest from lef_journey.touch where person=$1 and state='sent' and sent>now()-$2*interval '1 day' having count(*)>0`,
      [t.person, c.min_days],
    );
    if (recent) {
      await reschedule(recent.earliest);
      return null;
    }
    await db.query(
      "update lef_journey.touch set claimed=now(),state='dispatching' where id=$1",
      [t.id],
    );
    return t;
  });
}
export async function finish(db, id, provider, channel) {
  const t = await one(
    db,
    `update lef_journey.touch t set state='sent',sent=now(),provider_id=$2 from lef_journey.campaign j where t.id=$1 and t.channel=$3 and j.id=t.journey and j.owner_id=$4 and t.state in ('dispatching','uncertain') returning t.*`,
    [id, provider, channel, owner()],
  );
  if (!t) return;
  if (channel === "whatsapp")
    await db.query(
      `insert into public.note(creator,main_person_id,note_title,note_description,notes_type,date,status,archived) values($1,$2,concat_ws(' / ','WhatsApp','Company',(select campaign_phone from lef_journey.installation where owner_id=$1)), $3,'whatsapp',now(),'ready',false)`,
      [owner(), t.person, t.body],
    );
  const member = await context(db, t.journey, t.person);
  const finalEmail = channel === "email" && member?.emails >= 3;
  await db.query(
    `update lef_journey.member m set due=now()+j.min_days*interval '1 day',
    state=case when $3 then 'stopped' else m.state end,
    reason=case when $4 then 'Sequência encerrada após o terceiro e-mail.' else 'Last message sent' end from lef_journey.campaign j where m.journey=j.id and m.journey=$1 and m.person=$2 and m.state='active'`,
    [t.journey, t.person, finalEmail || (member != null && atLimit(member)), finalEmail],
  );
}
export async function inbound(db, channel, id, address, body, when) {
  const people = await rows(
    db,
    `select distinct p.id from public.linkedin_invitations p join lef_journey.member m on m.person=p.id join lef_journey.campaign j on j.id=m.journey
    where p.uuid=$1 and j.owner_id=$1 and m.withdrawn_at is null and (case when $2='email' then lower(trim(p.email)) else lef_journey.whatsapp_phone(p.phone) end)=$3`,
    [owner(), channel, address],
  );
  if (!people.length) return;
  const event = await one(
    db,
    `insert into lef_journey.inbound values($1,$2,$3,$4,$5,$6) on conflict do nothing returning external_id`,
    [owner(), channel, id, address, body.slice(0, 4000), when],
  );
  if (!event || channel === "whatsapp-out") return;
  for (const { id: person } of people) {
    const reply = await one(db,`select journey from lef_journey.reply_action
      where owner_id=$1 and person=$2 and channel=$3 and external_id=$4`,[owner(),person,channel,id]);
    const journey = reply?.journey ?? null;
    await db.query(
      `update lef_journey.touch t set state='cancelled' from lef_journey.member m
       where t.person=$1 and m.journey=t.journey and m.person=t.person and m.enrolled<=$2
       and ($3::uuid is null or t.journey=$3) and t.state='queued'`, [person,when,journey]);
    await db.query(
      `update lef_journey.member set state='review',reason=$2 where person=$1 and enrolled<=$3
       and withdrawn_at is null and ($4::uuid is null or journey=$4)`,
      [person,"Reply via " + channel + ": " + body.slice(0,500),when,journey]);
    if (
      /^(stop\b|unsubscribe\b|do not contact\b|não me contate\b|não quero receber\b|pare\b)/i.test(
        body.trim(),
      )
    )
      await exclude(db, person, "Contact requested no outreach");
  }
}
export async function exclude(db, person, reason) {
  await db.query(
    `insert into lef_journey.exclusion select $1,id,$3 from public.linkedin_invitations where id=$2 and uuid=$1 on conflict(owner_id,person) do update set reason=excluded.reason`,
    [owner(), person, reason],
  );
  await db.query(
    `update lef_journey.touch t set state='cancelled' from lef_journey.campaign j where j.id=t.journey and j.owner_id=$1 and t.person=$2 and t.state='queued'`,
    [owner(), person],
  );
}
