import { randomUUID } from "node:crypto";
import { one, rows, owner, locked } from "./db.js";
import { linkedInProfile, phone, limits, workTime, gmailAddressSQL, liveDeliveryEnabled } from "./policy.js";
import { reservationPlanner } from "./slots.js";
import { profileKey } from "./profile-refresh.js";
import { planChannelReview, decide, decideWithPrompts, chooseCandidate, repeatsPitch } from "./agent.js";

const staleBridgeSQL = `not exists(select from lef_journey.bridge_sync where owner_id=$1 and synced>now()-interval '1 minute')`;
const hasWhatsAppHistorySQL = person => `exists(select from lef_journey.touch w where w.person=${person} and w.channel='whatsapp' and w.claimed is not null)`;
const alreadyLinkedInSQL = `p.first_message_sent_at is not null or coalesce(p.message_count,0)>0
  or coalesce(p.status,'') in ('first message sent','message responded')
  or exists(select 1 from lef_journey.touch dm where dm.person=p.id and dm.channel='linkedin_dm'
    and (dm.state='sent' or (dm.linkedin_ineligible and dm.linkedin_checked_at>now()-interval '1 day')))`;
const contextSQL = `select m.*,j.channel_reviews,j.owner_id,j.campaign_id,j.active,j.brief,j.max_attempts,j.email_max,j.whatsapp_max,j.min_days,j.planner_prompts,j.planner_revision,j.linkedin_dm_enabled,
 (j.authorized_at is not null and ${staleBridgeSQL}) bridge_offline, ${hasWhatsAppHistorySQL("m.person")} whatsapp_history,
 j.authorized_at,p.linkedin_url,p.full_name,p.email,(${gmailAddressSQL}) as gmail,lef_journey.whatsapp_phone(p.phone) as phone,p.headline,p.company,p.language,p.comments,p.accepted,p.message,p.first_message,
 exists(select 1 from lef_journey.exclusion x where x.owner_id=j.owner_id and x.person=m.person) and not lef_journey.email_available(j.id,m.person,p.email) excluded,
 not lef_journey.email_available(j.id,m.person,p.email) suppressed,
 exists(select 1 from public.crm_email_suppressions s where s.owner_user_id=j.owner_id and s.email=lower(trim(p.email)) and s.reason='unsubscribe') or exists(select from lef_journey.exclusion x where x.owner_id=j.owner_id and x.person=m.person) unsubscribed,
 (${alreadyLinkedInSQL}) as already_linkedin_messaged,
 exists(select from public.note n where n.creator=j.owner_id and n.main_person_id=p.id and not n.archived
   and n.date>sent.last_email and lower(n.notes_type::text) in ('email','whatsapp','linkedin','phone','telefone','meeting','note')
   and not exists(select from lef_journey.touch own_touch join public.crm_email_messages own_mail on own_mail.id=own_touch.email_id
     where own_touch.journey=j.id and own_touch.person=p.id and own_mail.note_id=n.note_id))
 or exists(select from lef_journey.reply_action r where r.owner_id=j.owner_id and r.person=p.id and r.received>sent.last_email)
 or exists(select from lef_journey.touch other where other.person=p.id and other.state='sent' and other.sent>sent.last_email)
 as interaction_after_email,
 m.due<=now() as ready,sent.attempts,sent.channel_attempts,sent.emails,sent.whatsapps
 from lef_journey.member m join lef_journey.campaign j on m.journey=j.id
 join public.linkedin_invitations p on p.id=m.person and p.uuid=j.owner_id and p.archived=false
 cross join lateral (select max(sent) filter(where channel='email') last_email,count(*)::int attempts,count(*) filter(where channel in ('email','whatsapp'))::int channel_attempts,count(*) filter(where channel='email')::int emails,
 count(*) filter(where channel='whatsapp')::int whatsapps from lef_journey.touch
 where journey=m.journey and person=m.person and state='sent') sent
 where j.owner_id=$1 and m.withdrawn_at is null`;
const context = (db, j, p) =>
  one(db, contextSQL + " and m.journey=$2 and m.person=$3", [owner(), j, p]);
function canDraftLinkedIn(c) {
  return c.linkedin_dm_enabled && c.planner_prompts && c.accepted === true && !c.unsubscribed &&
    !c.already_linkedin_messaged && Boolean(linkedInProfile(c.linkedin_url));
}
function messageLimitReached(c) {
  return c.max_attempts != null ? c.channel_attempts >= c.max_attempts
    : c.emails >= c.email_max && c.whatsapps >= c.whatsapp_max;
}
const atLimit = c => messageLimitReached(c) && !canDraftLinkedIn(c);

// Used at final release with the current touch (t) and campaign (j).
export const belowAttemptLimitSQL = `(select count(*) from lef_journey.touch prior
  where prior.journey=t.journey and prior.person=t.person and prior.state='sent'
  and (prior.channel=t.channel or (j.max_attempts is not null and prior.channel in ('email','whatsapp'))))
  < coalesce(j.max_attempts,case when t.channel='email' then j.email_max else j.whatsapp_max end)`;
function eligible(c) {
  if (
    !c?.active ||
    c.state !== "active" ||
    c.excluded
  )
    return [];
  const out = [];
  if (!messageLimitReached(c) && (c.email_max == null || c.emails < c.email_max) &&
    !c.gmail && !c.suppressed &&
    /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(c.email?.trim() || "")
  )
    out.push("email");
  if (!messageLimitReached(c) && (c.channel_attempts > 0 || !out.length) &&
    (c.whatsapp_max == null || c.whatsapps < c.whatsapp_max) && !c.unsubscribed && phone(c.phone)) out.push("whatsapp");
  if (canDraftLinkedIn(c)) out.push("linkedin_dm");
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
    and j.active and j.authorized_at is not null and t.state='queued' and t.claimed is null and not t.channel_review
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
    select m.journey,m.person,m.due,p.full_name,p.company,p.headline,j.brief,available.channels,
      prior.sent is not null as followup,
      coalesce(balance.prefer_followup,false) as prefer_followup
    from lef_journey.member m join lef_journey.campaign j on j.id=m.journey
    join public.linkedin_invitations p on p.id=m.person and p.uuid=j.owner_id and not p.archived
    left join balance on balance.journey=m.journey
    left join lateral(select max(sent) sent,count(*) filter(where channel in ('email','whatsapp')) n,count(*) filter(where channel='email') emails,
      count(*) filter(where channel='whatsapp') whatsapps from lef_journey.touch
      where journey=m.journey and person=m.person and state='sent') prior on true
    cross join lateral(select coalesce(array_agg(t.channel),array[]::text[]) as channels
      from lef_journey.touch t where $2 and t.journey=j.id and t.state in ${campaignBusyStates}) occupied
    cross join lateral(select array_remove(array[
      case when $4 and 'email'<>all(occupied.channels) and (j.max_attempts is null or prior.n<j.max_attempts)
        and coalesce(j.email_max,20)>prior.emails and not (${gmailAddressSQL}) and trim(p.email) ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+[.][^[:space:]@,;<>]+$'
        and lef_journey.email_available(j.id,p.id,p.email) then 'email' end,
      case when $5 and 'whatsapp'<>all(occupied.channels) and (j.max_attempts is null or prior.n<j.max_attempts)
        and (j.authorized_at is null or not (${staleBridgeSQL})) and coalesce(j.whatsapp_max,20)>prior.whatsapps and lef_journey.whatsapp_phone(p.phone) is not null
        and not lef_journey.requires_first_email(j.id,p.id)
        and not exists(select from public.crm_email_suppressions where owner_user_id=j.owner_id and email=lower(trim(p.email)) and reason='unsubscribe')
        and not exists(select from lef_journey.exclusion where owner_id=j.owner_id and person=m.person) then 'whatsapp' end,
      case when $6 and 'linkedin_dm'<>all(occupied.channels) and j.linkedin_dm_enabled and j.planner_prompts is not null and p.accepted and not (${alreadyLinkedInSQL})
        and p.linkedin_url ~* '^https://((www|br)[.])?linkedin[.]com/in/[^/?#]+/?([?#].*)?$'
        and not exists(select from lef_journey.exclusion where owner_id=j.owner_id and person=m.person)
        and not exists(select from public.crm_email_suppressions where owner_user_id=j.owner_id and email=lower(trim(p.email)) and reason='unsubscribe') then 'linkedin_dm' end
    ],null) as channels) available
    where j.owner_id=$1 and j.active and not j.channel_reviews and m.withdrawn_at is null and m.state='active' and m.due<=now()
    and cardinality(available.channels)>0
    and not exists(select from lef_journey.touch where person=m.person and state in ${openStates})
    and not (j.authorized_at is not null and ${staleBridgeSQL} and ${hasWhatsAppHistorySQL("m.person")})
    and not exists(select from lef_journey.touch where person=m.person and sent>now()-j.min_days*interval '1 day')
    ), ranked as (
      select candidates.*,dense_rank() over(partition by journey order by (followup=prefer_followup) desc) as group_rank,
        row_number() over(partition by journey,followup order by due,person) as position
      from candidates
    ) select * from ranked where group_rank=1 and position<=5 order by due,person`,
    [owner(),skipBusy,policy.zone,policy.email>0,policy.whatsapp>0,policy.linkedin_dm>0]);
}
async function profileSnapshot(db,c) {
    return one(db, `select coalesce(s.latest_extract,s.profile) as profile,s.scraped_at,d.recipient_urn from public.linkedin_invitations p
      join public.linkedin_profile_snapshots s on s.owner_id=p.uuid and s.profile_key=
        substring(lower(p.linkedin_url) from '^https://(?:(?:www|br)[.])?linkedin[.]com/in/([a-z0-9_%_-]+)/?(?:[?#].*)?$')
      left join lef_journey.linkedin_delivery_identity d on d.owner_id=s.owner_id and d.profile_key=s.profile_key
        and d.verified_at>=now()-interval '2 months'
      where p.uuid=$1 and p.id=$2 and s.scraped_at >= now()-interval '2 months'`, [owner(), c.person]);
}
async function requestProfileRefresh(db,c,snapshot,channels) {
  const key = profileKey(c.linkedin_url);
  if (snapshot?.recipient_urn || !key || !eligible(c).some(channel => channels.includes(channel))) return false;
  const request = await one(db, `update lef_journey.member set profile_request=gen_random_uuid(),
    profile_key=$3,profile_claimed=false,profile_requested_at=now(),due=now()+interval '2 minutes'
    where journey=$1 and person=$2 and exists(select from lef_journey.installation where owner_id=$4
    and profile_worker_seen > now()-interval '1 minute') and (profile_requested_at is null or profile_key is distinct from $3
    or profile_requested_at < now()-interval '1 day') returning profile_request`,[c.journey,c.person,key,owner()]);
  return Boolean(request);
}
async function readDecisionInputs(db,c,snapshot,skipTouch = null) {
    const emailEngagement = c.emails > 0 ? await one(db,`
      with messages as (
        select t.person,t.subject,t.sent,
          count(*) filter(where v.event->>'type'='email.clicked') as clicks,
          coalesce(array_agg(distinct v.event#>>'{detail,link}') filter(where v.event->>'type'='email.clicked' and v.event#>>'{detail,link}' is not null),array[]::text[]) as clicked_links,
          greatest(count(*) filter(where v.event->>'type'='email.opened'),
            case when e.opened_at is null then 0 else 1 end) as opens,
          (e.clicked_at is not null or count(*) filter(where v.event->>'type'='email.clicked') > 0) as clicked
        from lef_journey.touch t
        join public.crm_email_messages e on e.id=t.email_id and e.owner_user_id=$3
        left join lef_journey.email_history h on h.id=e.id
        left join lateral jsonb_array_elements(h.events) as v(event) on true
        where t.journey=$1 and t.state='sent' and t.channel='email'
        group by t.id,t.person,e.opened_at,e.clicked_at
      )
      select coalesce(jsonb_agg(jsonb_build_object('subject',subject,'sent',sent,'opens',opens,
          'clicks',greatest(clicks,clicked::int),'clickedLinks',clicked_links) order by sent)
          filter(where person=$2),'[]'::jsonb) as messages,
        count(*) filter(where person=$2)::int as tracked_emails,
        avg(opens) filter(where person=$2)::float8 as person_opens_per_email,
        avg(opens) filter(where person<>$2)::float8 as other_recipients_opens_per_email,
        coalesce(avg(opens) filter(where person=$2) > avg(opens) filter(where person<>$2),false) as above_average_opens,
        coalesce(bool_or(clicked) filter(where person=$2),false) as recorded_click
      from messages`, [c.journey,c.person,owner()]) : null;
    const notes = await rows(
      db,
      "select note_title,note_description,date,notes_type from public.note where creator=$1 and main_person_id=$2 and archived=false order by date desc nulls last limit 20",
      [owner(), c.person],
    );
    const history = await rows(
      db,
      `select channel,subject,body,sent,journey=$2 as "thisCampaign" from lef_journey.touch
       where person=$1 and state='sent' order by (journey=$2) desc,sent desc limit 20`,
      [c.person,c.journey],
    );
    const inbound = await rows(
      db,
      `select channel,body,received from lef_journey.inbound where owner_id=$1
      and ((channel='email' and address=$2) or (channel='whatsapp' and address=$3) or
        (channel='linkedin_dm' and exists(select from lef_journey.reply_action r where r.owner_id=$1 and r.channel='linkedin_dm'
          and r.external_id=inbound.external_id and r.person=$4))) order by received desc limit 20`,
      [owner(), c.email?.toLowerCase().trim(), phone(c.phone), c.person],
    );
    const policy = await sendingPolicy(db);
    const reserve = await reservationPlanner(db,policy,true,skipTouch);
    const earliestContact = c.planner_prompts && !c.channel_reviews ? Math.max(Date.now(), +c.due,
      ...history.map(message => +message.sent + c.min_days * 86400000)) : Date.now();
    const nextSlots = Object.fromEntries(["email","whatsapp","linkedin_dm"].filter(channel => policy[channel]>0)
      .map(channel => [channel,reserve(channel,c.person,new Date(earliestContact),false,c.channel_reviews ? c.journey : null)]));
    return {c,notes,snapshot,history,inbound,policy,nextSlots,reserve,earliestContact,emailEngagement};
}
function availableChannels(item) {
  const c = item.c;
  return eligible(c).filter(channel => item.policy[channel] > 0 &&
      !(c.bridge_offline && (channel === "whatsapp" || c.whatsapp_history)));
}
function decisionContext(item, allowed) {
  const c = item.c;
  const recent = item.snapshot?.profile;
  const linkedIn = recent && {...recent, recent_activity:(recent.recent_activity || []).filter(post =>
    Date.parse(post.date) >= Date.now()-90*86400000 && Date.parse(post.date) <= Date.now())};

  return {
    brief: c.brief,
    channelAvailability: Object.fromEntries(allowed.map(channel => [channel,item.nextSlots[channel]])),
    emailEngagement: item.emailEngagement,
    instruction: "Use email for a cold introduction. Apply the campaign strategy to CRM history and measured email engagement when considering WhatsApp. A recorded click or above-average opens may indicate interest; automated tracking can create these signals. Never claim interest or mention tracking to the recipient. An unanswered email or earlier available slot alone never justifies switching channels. Respect agreed dates and contact restrictions.",
    today: new Date().toLocaleDateString("sv-SE",{timeZone:item.policy.zone}),
    profile: {
      ...(linkedIn ? {savedLinkedInProfile:{scraped_at:item.snapshot.scraped_at,profile:linkedIn}} : {}),
      name: linkedIn?.name || c.full_name,
      company: linkedIn?.company || (linkedIn?.headline ? undefined : c.company),
      role: linkedIn?.headline || c.headline,
      language: c.language,
      comments: c.comments,
      savedInvitation: c.message,
      savedFirstMessage: c.first_message,
      connected: c.accepted,
    },
    attempts: c.attempts,
    sentEmailCount: c.emails,
    remainingAttempts: { ...(c.max_attempts == null ? {email:Math.max(0,c.email_max-c.emails),whatsapp:Math.max(0,c.whatsapp_max-c.whatsapps)}
      : {emailAndWhatsApp:Math.max(0,c.max_attempts-c.channel_attempts)}), linkedin_dm:canDraftLinkedIn(c) ? 1 : 0 },
    notes: item.notes,
    previousMessages: item.history,
    inbound: item.inbound,
  };
}
async function decideItem(item,allowed = availableChannels(item)) {
  const c = item.c;
  if (!allowed.length && eligible(c).length) return;
  if (!allowed.length) return {action:"review", reason:"No available channel or attempt limit reached", days:0};
  const input = decisionContext(item, allowed);
  if (c.emails > 0 && availableChannels(item).includes("email")) {
    if (!allowed.includes("email")) return;
    if (c.interaction_after_email) return {action:"review",reason:"Houve outro contato após o último e-mail.",days:0};
    return decide(input, ["email"], {action:"email",reason:"Acompanhamento no intervalo configurado da campanha.",days:0}, c.planner_prompts?.email);
  }
  return c.planner_prompts ? decideWithPrompts(input,allowed,c.planner_prompts) : decide(input,allowed);
}
export async function readPreviewInputs(db,journey,person,{refreshProfile=false}={}) {
  const c = await context(db,journey,person);
  if (!c) throw Error("Campaign member unavailable");
  const bookings = await rows(db,`select id,channel,state,due,channel_review,after_touch,journey=$1 as own_campaign from lef_journey.touch
    where person=$2 and state in ${openStates} order by due,id`,[journey,person]);
  const own = bookings.find(t => t.own_campaign && t.state === "queued");
  const snapshot = await profileSnapshot(db,c);
  if (refreshProfile && await requestProfileRefresh(db,c,snapshot,eligible(c))) return;
  return {...await readDecisionInputs(db,{...c,active:true},snapshot,own?.id),bookings};
}
export async function previewChannelReview(item) {
  const {c,bookings} = item;
  const hold = c.unsubscribed || c.excluded || c.state !== "active" ||
    bookings.some(t => !t.own_campaign || t.state !== "queued");
  if (hold) {
    const reason = c.unsubscribed || c.excluded ? "Contato bloqueado para prospecção."
      : c.state !== "active" ? c.reason || "Contato fora da sequência ativa."
      : "Há um envio em andamento ou pendente em outra campanha.";
    const channels = Object.fromEntries(["email","whatsapp","linkedin_dm"].map(key =>
      [key,{action:"skip",reason,timing:null}]));
    return {status:"review",reason,channels,nextReview:null};
  }
  const available = availableChannels(item);
  const context = decisionContext(item, available);
  delete context.instruction;
  return planChannelReview({...context,bookings,timezone:item.policy.zone,
    reviewTime:new Date().toISOString()}, c.planner_prompts?.strategy || c.brief,
    available, bookings.map(t => t.channel));
}
export async function previewFromInputs(item) {
  const result = await decideItem(item);
  if (!result) return {action:"review",reason:"No channel currently has a sending slot.",days:0};
  const reconsider = new Date(Date.now()+result.days*86400000);
  const earliest = availableChannels(item).includes(result.action)
    ? item.reserve(result.action,item.c.person,new Date(Math.max(+reconsider,item.earliestContact)),false)
    : result.action === "wait" ? new Date(Math.max(+reconsider,Date.now()+86400000)) : null;
  return {...result,earliest};
}
export async function previewDecision(db,journey,person) {
  return previewFromInputs(await readPreviewInputs(db,journey,person));
}
export async function planChannelQueue() {
  const item = await locked(async db => {
    const candidate = await one(db,`select m.journey,m.person from lef_journey.member m
      join lef_journey.campaign j on j.id=m.journey
      join public.linkedin_invitations p on p.id=m.person and p.uuid=j.owner_id and not p.archived
      where j.owner_id=$1 and j.active and j.channel_reviews and m.state='active' and m.withdrawn_at is null
      and m.review_after is null and m.due<=now()
      and not exists(select from lef_journey.exclusion x where x.owner_id=j.owner_id and x.person=m.person)
      and not exists(select from public.crm_email_suppressions s where s.owner_user_id=j.owner_id
        and s.email=lower(trim(p.email)) and s.reason='unsubscribe')
      and not exists(select from lef_journey.touch t where t.person=m.person and t.state in ${openStates}
        and (t.journey<>m.journey or t.state<>'queued' or not t.channel_review))
      order by m.due,m.person limit 1`,[owner()]);
    if (!candidate) return;
    const snapshot = await readPreviewInputs(db,candidate.journey,candidate.person,{refreshProfile:true});
    if (!snapshot) return;
    const lease = await one(db,`update lef_journey.member set due=now()+interval '10 minutes'
      where journey=$1 and person=$2 returning due::text stamp`,[candidate.journey,candidate.person]);
    return {...snapshot,...lease};
  });
  if (!item) return;
  const {c,bookings} = item;
  const plan = await previewChannelReview(item);
  const scheduled = Object.entries(plan.channels).filter(([,entry]) => entry.action === "schedule");
  const combined = [...bookings,...scheduled.map(([channel]) => ({channel}))].filter(t => t.channel !== "linkedin_dm");
  if (c.max_attempts != null && combined.length+c.channel_attempts>c.max_attempts) throw Error("Plan exceeds remaining campaign attempts");
  const drafts = new Map();
  for (const [channel,entry] of scheduled) {
    const input = decisionContext(item,availableChannels(item));
    const selected = {action:channel,reason:entry.reason,days:0};
    const draft = await decide({...input,plannedAction:entry},[channel],selected,c.planner_prompts?.[channel]);
    if (draft.action !== channel || !draft.body) throw Error("Writer did not produce the scheduled message");
    drafts.set(channel,draft);
  }
  await locked(async db => {
    const fresh = await context(db,c.journey,c.person);
    if (!fresh?.active || !fresh.channel_reviews || fresh.state!=="active" ||
        fresh.planner_revision!==c.planner_revision || fresh.attempts!==c.attempts ||
        +fresh.due!==Date.parse(item.stamp) || fresh.review_after) return;
    const current = await readPreviewInputs(db,c.journey,c.person);
    if (JSON.stringify(current.bookings)!==JSON.stringify(bookings) ||
        fresh.email!==c.email || fresh.phone!==c.phone || fresh.linkedin_url!==c.linkedin_url ||
        JSON.stringify(current.notes)!==JSON.stringify(item.notes) || JSON.stringify(current.inbound)!==JSON.stringify(item.inbound) ||
        scheduled.some(([key]) => !availableChannels(current).includes(key)) ||
        (plan.status==="active" && (fresh.unsubscribed || fresh.excluded))) return;
    if (plan.status!=="active") await db.query(`update lef_journey.touch set state='cancelled'
      where journey=$1 and person=$2 and state='queued'`,[c.journey,c.person]);
    const slots = await reservationPlanner(db,current.policy,true);
    const anchors = new Map(bookings.map(t => [t.channel,t]));
    const pending = new Map(scheduled);
    const now = new Date();
    const timing = rule => {
      const parent = anchors.get(rule.after);
      return {parent, earliest:new Date(+(parent?.due || now)+rule.minutes*60000)};
    };
    while (pending.size) {
      const next = [...pending].find(([,entry]) => entry.timing.after==="now" || anchors.has(entry.timing.after));
      if (!next) throw Error("Plan contains an unresolved dependency");
      const [channel,entry] = next;
      const {parent,earliest} = timing(entry.timing);
      const due = slots(channel,c.person,earliest,true,c.journey);
      if (!due) throw Error("Planned channel no longer has a slot");
      const draft = drafts.get(channel);
      const dest = channel==="email" ? fresh.email.trim().toLowerCase()
        : channel==="whatsapp" ? phone(fresh.phone) : linkedInProfile(fresh.linkedin_url);
      const id = randomUUID();
      await db.query(`insert into lef_journey.touch(id,journey,person,channel,destination,subject,body,reason,due,
        earliest_send,planner_revision,channel_review,after_touch,delay_minutes)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true,$12,$13)`,
        [id,c.journey,c.person,channel,dest,draft.subject || "",draft.body,entry.reason,due,
          earliest,c.planner_revision,parent?.id ?? null,entry.timing.minutes]);
      anchors.set(channel,{id,due});
      pending.delete(channel);
    }
    const review = plan.nextReview ? timing(plan.nextReview) : null;
    await db.query(`update lef_journey.member set state=$3,reason=$4,planner_decision=$5,due=$6,
      review_after=$7,review_delay=$8 where journey=$1 and person=$2`,
      [c.journey,c.person,plan.status,plan.reason,plan,review?.earliest || now,
        review?.parent?.id ?? null,plan.nextReview?.minutes ?? 0]);
  });
}

export async function plan() {
  await planChannelQueue();
  const candidates = await locked(async db => {
    if (liveDeliveryEnabled()) await releaseOfflineDrafts(db);
    return shortlists(db,true);
  });
  if (!candidates.length) return;
  const first = candidates[0];
  const group = candidates.filter(c => c.journey === first.journey);
  const person = await chooseCandidate(first.brief,group.map(({person,full_name,company,headline,due,followup,channels}) =>
    ({person,name:full_name,company,role:headline,due,followup,channels})));
  const item = await locked(async (db) => {
    const c = await context(db, first.journey, person);
    if (!c?.active || c.state!=="active" || c.excluded || !c.ready) return;
    if (await one(db,`select 1 from lef_journey.touch where person=$1 and state in ${openStates} limit 1`,[c.person])) return;
    const occupied = await rows(db,`select channel from lef_journey.touch where journey=$1 and state in ${campaignBusyStates}`,[c.journey]);
    const channels = group.find(candidate => candidate.person === person).channels
      .filter(channel => !occupied.some(touch => touch.channel === channel));
    if (!channels.length) return;
    const lease = await one(
      db,
      "update lef_journey.member set due=now()+interval '5 minutes' where journey=$1 and person=$2 returning due::text stamp",
      [c.journey, c.person],
    );
    const snapshot = await profileSnapshot(db,c);
    if (await requestProfileRefresh(db,c,snapshot,channels)) return;
    return {...await readDecisionInputs(db,c,snapshot),...lease,channels};
  });
  if (!item) return;
  const {c,stamp} = item;
  const allowed = availableChannels(item).filter(channel => item.channels.includes(channel));
  const d = await decideItem(item,allowed);
  if (!d) return;
  await locked(async (db) => {
    const fresh = await context(db, c.journey, c.person);
    if (
      !fresh?.active ||
      fresh.excluded ||
      fresh.planner_revision !== c.planner_revision ||
      fresh.brief !== c.brief ||
      fresh.state !== "active" ||
      fresh.due.getTime() !== new Date(stamp).getTime()
    )
      return;
    if (allowed.includes(d.action)) {
      if (!eligible(fresh).includes(d.action) || (d.action === "email" && fresh.interaction_after_email)) return;
      if (fresh.bridge_offline && (d.action === "whatsapp" || fresh.whatsapp_history)) return;
      if (await one(db,`select 1 from lef_journey.touch where journey=$1 and channel=$2 and state in ${campaignBusyStates}`,
        [c.journey,d.action])) return;
      const earliest = new Date(Math.max(Date.now() + d.days * 86400000,item.earliestContact));
      const reserve = await reservationPlanner(db, await sendingPolicy(db), true);
      const due = reserve(d.action, c.person, earliest);
      if (!due) return;
      if (d.days > 0) {
        await db.query("update lef_journey.member set due=$3,reason=$4,planner_decision=$5 where journey=$1 and person=$2",
          [c.journey,c.person,earliest,d.reason,
            c.planner_prompts ? {action:d.action, reason:d.reason, earliest:due, revision:c.planner_revision} : null]);
        return;
      }
      const dest = d.action === "email" ? fresh.email.trim().toLowerCase()
        : d.action === "linkedin_dm" ? linkedInProfile(fresh.linkedin_url) : phone(fresh.phone);
      const queued = await one(db,
        `insert into lef_journey.touch(journey,person,channel,destination,subject,body,reason,due,earliest_send,planner_revision)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict do nothing returning id`,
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
          c.planner_revision,
        ],
      );
      if (queued && c.planner_prompts) await db.query("update lef_journey.member set planner_decision=null where journey=$1 and person=$2",[c.journey,c.person]);
    } else {
      const state =
        d.action === "stop" || atLimit(fresh)
          ? "stopped"
          : d.action === "wait"
            ? "active"
            : "review";
      await db.query(
        "update lef_journey.member set state=$3,reason=$4,due=now()+$5*interval '1 day',planner_decision=$6 where journey=$1 and person=$2",
        [
          c.journey,
          c.person,
          state,
          (d.action === "linkedin" ? "LinkedIn: " : "") + d.reason,
          Math.max(1, d.days),
          c.planner_prompts ? {action:d.action, reason:d.reason, revision:c.planner_revision} : null,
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
      where j.owner_id=$1 and j.active and j.authorized_at is not null and t.state='queued' and t.channel=$2 and t.after_touch is null and t.due<=now()
      and (not t.channel_review or not (${staleBridgeSQL}) or
        (t.channel<>'whatsapp' and not ${hasWhatsAppHistorySQL("t.person")}))

      and not exists(select from lef_journey.touch other where other.person=t.person and other.id<>t.id and other.state in ('dispatching','uncertain')) order by t.due limit 1`,
      [owner(), channel],
    );
    if (!t) return null;
    const c = await context(db, t.journey, t.person);
    if (t.channel_review && c?.bridge_offline && (channel === "whatsapp" || c.whatsapp_history)) return null;
    if (
      t.planner_revision !== c?.planner_revision || !eligible(c).includes(channel) ||
      (t.channel_review && c.unsubscribed) || (!t.channel_review && channel === "email" && c.interaction_after_email) ||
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
      const at = reserve(channel, t.person, earliest, true, t.channel_review ? t.journey : null);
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
      `select count(*) filter(where t.channel in ('email','whatsapp'))::int n,count(*) filter(where t.channel=$2)::int per_channel,
      bool_or(t.person=$3 and ($5::uuid is null or t.journey<>$5 or not t.channel_review or t.channel=$2)) duplicate,max(greatest(t.claimed,t.sent)) last from lef_journey.touch t join lef_journey.campaign j on j.id=t.journey
      where j.owner_id=$1 and t.claimed is not null and (greatest(t.claimed,t.sent) at time zone $4)::date=(now() at time zone $4)::date`,
      [owner(), channel, t.person, policy.zone,t.channel_review ? t.journey : null],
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
      `select max(sent)+$2*interval '1 day' as earliest from lef_journey.touch where person=$1 and ($3::uuid is null or journey<>$3 or not channel_review) and state='sent' and sent>now()-$2*interval '1 day' having count(*)>0`,
      [t.person, c.min_days,t.channel_review ? t.journey : null],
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
  const children = await rows(db,`select id,channel,delay_minutes from lef_journey.touch
    where after_touch=$1 and state='queued' order by id`,[id]);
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
  if (t.channel_review) {
    // Confirmation, including a late receipt, sets dependent earliest_send in the database.
    const policy = await sendingPolicy(db);
    for (const child of children) {
      const reserve = await reservationPlanner(db,policy,true,child.id);
      const due = reserve(child.channel,t.person,new Date(+t.sent+child.delay_minutes*60000),true,t.journey);
      if (due) await db.query("update lef_journey.touch set due=$2 where id=$1",[child.id,due]);
    }
    return;
  }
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
    await holdForReply(db, {person,journey:reply?.journey ?? null,body,channel,when});
  }
}
export async function holdForReply(db, {person,journey,body,channel,when}) {
  await db.query(
    `update lef_journey.touch t set state='cancelled' from lef_journey.member m
       where t.person=$1 and m.journey=t.journey and m.person=t.person and m.enrolled<=$2
       and ($3::uuid is null or t.journey=$3) and t.state='queued'`, [person,when,journey]);
  await db.query(
    `update lef_journey.member set state='review',reason=$2 where person=$1 and enrolled<=$3
       and withdrawn_at is null and ($4::uuid is null or journey=$4)`,
    [person,"Reply via " + channel + ": " + body.slice(0,500),when,journey]);
  if (/^(stop\b|unsubscribe\b|do not contact\b|não me contate\b|não quero receber\b|pare\b)/i.test(body.trim()))
    await exclude(db,person,"Contact requested no outreach");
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
