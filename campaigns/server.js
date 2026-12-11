import {receiveInquiry, confirmation} from "./website-inquiry.js";
import {conversationBridge} from "./conversation.js";
import {senderSettings,personalBridge} from "./personal-whatsapp.js";
import { audience } from "./audience.js";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { timingSafeEqual, createHash } from "node:crypto";
import { pool, required, owner, locked, rows, one } from "./db.js";
import { profileBridge } from "./profile-refresh.js";
import { claim, finish, inbound, exclude, shortlists, sendingPolicy, belowAttemptLimitSQL, readPreviewInputs, previewChannelReview, previewFromInputs } from "./journey.js";
import { rebuildQueue } from "./slots.js";
import { phone, limits, liveDeliveryEnabled } from "./policy.js";
import { manualRequest, claimManual, manualBridge } from "./manual-whatsapp.js";
import { AttributionError, attributionPath, authorizeResolver, manageAttribution, resolveAttribution, resolvePath } from "./attribution.js";
import { linkedinDm } from "./linkedin-dm.js";

const assets = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/prospeccao", ["index.html", "text/html; charset=utf-8"]],
  ["/atribuicao", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/attribution.js", ["attribution.js", "text/javascript; charset=utf-8"]],
  ["/attribution-options.js", ["attribution-options.js", "text/javascript; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css"]],
  ["/camp.webmanifest", ["camp.webmanifest", "application/manifest+json"]],
  ...[32, 180, 192, 512].map(size => {
    const file = `camp-icon-${size}.png`;
    return ["/" + file, [file, "image/png"]];
  }),
]);
const hash = (x) => createHash("sha256").update(x).digest();
async function validBridgeToken(token) {
  if (!token) return false;
  if (process.env.BRIDGE_TOKEN)
    return timingSafeEqual(hash(token), hash(process.env.BRIDGE_TOKEN));
  const installation = await one(pool,
    "select bridge_token_hash from lef_journey.installation where owner_id=$1", [owner()]);
  return installation?.bridge_token_hash?.length === 32 &&
    timingSafeEqual(hash(token), installation.bridge_token_hash);
}
function check(ok, message) {
  if (!ok) throw Error(message);
}
async function data(req, maximumBytes = 32000) {
  let size = 0,
    parts = [];
  for await (const part of req) {
    size += part.length;
    check(size <= maximumBytes, "Request too large");
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString() || "{}");
}
async function dashboard(db) {
  const campaigns = await rows(
    db,
    `select j.id as campaign_id,j.name as campaign_name,j.id,j.active,j.authorized_at,j.email_brand,j.brief,j.max_attempts,j.email_max,j.whatsapp_max,j.min_days,
    j.planner_prompts,j.planner_revision,j.linkedin_dm_enabled
    from lef_journey.campaign j where j.owner_id=$1 order by j.name,j.id`,
    [owner()],
  );
  const members = await rows(
    db,
    `select j.campaign_id,m.journey,m.person,m.state,m.reason,m.due,p.full_name,nullif(trim(p.company),'') as company,(select count(*)::int from lef_journey.touch h where h.journey=m.journey and h.person=m.person and h.state='sent') as sent_count,
    (select coalesce(jsonb_agg(jsonb_build_object('channel',h.channel,'state',h.state,'at',coalesce(h.sent,h.due),
      'subject',h.subject,'body',h.body,'reason',h.reason,'email_events',hist.events,'opened',e.opened_at,'clicked',e.clicked_at,
      'open_count',greatest(events.opens,case when e.opened_at is null then 0 else 1 end),
      'last_opened_at',greatest(events.last_open,e.opened_at),
      'click_count',greatest(events.clicks,case when e.clicked_at is null then 0 else 1 end),
      'last_clicked_at',greatest(events.last_click,e.clicked_at)) order by coalesce(h.sent,h.due),h.id),'[]'::jsonb)
      from lef_journey.touch h left join public.crm_email_messages e on e.id=h.email_id and e.owner_user_id=j.owner_id
      left join lef_journey.email_history hist on hist.id=e.id
      left join lateral (select count(*) filter(where ev.event_type='email.opened') as opens,
        max(ev.occurred_at) filter(where ev.event_type='email.opened') as last_open,
        count(*) filter(where ev.event_type='email.clicked') as clicks,
        max(ev.occurred_at) filter(where ev.event_type='email.clicked') as last_click
        from public.crm_email_events ev where ev.message_id=e.id and ev.event_type in ('email.opened','email.clicked')) events on true
      where h.journey=m.journey and h.person=m.person and h.state <> 'cancelled') timeline,
    (select jsonb_agg(to_jsonb(s) || jsonb_build_object('state','test_sent','email_events',hist.events) order by s.at,s.reference)
      from lef_journey.test_timeline s left join lef_journey.test_email_history hist using(journey,person,reference)
      where s.journey=m.journey and s.person=m.person) test_sends,
    (select jsonb_agg(jsonb_build_object('state','received','channel',r.channel,'at',r.received,'body',i.body)
      order by r.received,r.external_id) from lef_journey.reply_action r join lef_journey.inbound i using(owner_id,channel,external_id)
      where r.owner_id=j.owner_id and r.person=m.person and (r.journey is null or r.journey=m.journey) and r.received>=m.enrolled) received_messages,
    (select jsonb_object_agg(channel,latest) from (select channel,max(received) latest from lef_journey.reply_action
      where owner_id=j.owner_id and person=m.person and (journey is null or journey=m.journey) and received>=m.enrolled group by channel) replies) as replies,
    not lef_journey.email_available(j.id,p.id,p.email) as email_blocked,
    case when not lef_journey.email_available(j.id,p.id,p.email)
      then coalesce(x.reason,case when opt.unsubscribed then 'Unsubscribed' end) end as exclusion,
    opt.unsubscribed as whatsapp_opt_out,
    (not lef_journey.email_available(j.id,p.id,p.email) and (opt.unsubscribed or coalesce(not x.crm_pause,false))) as outreach_locked,t.id as touch_id,t.channel,t.subject,t.body,t.state as delivery,t.due as scheduled,t.reason as decision,
    case when t.channel='linkedin_dm' then t.destination end as linkedin_recipient,
    case when m.planner_decision->>'revision'=j.planner_revision::text and m.planner_decision->>'reason'=m.reason then m.planner_decision end as planner_decision
    from lef_journey.member m join lef_journey.campaign j on j.id=m.journey join public.linkedin_invitations p on p.id=m.person and p.uuid=j.owner_id
    left join lef_journey.exclusion x on x.owner_id=j.owner_id and x.person=p.id
    cross join lateral(select exists(select 1 from public.crm_email_suppressions s where s.owner_user_id=p.uuid and s.reason='unsubscribe'
      and (s.email=lower(trim(p.email)) or exists(select 1 from public.crm_email_messages e
      where e.owner_user_id=p.uuid and e.contact_id=p.id and e.recipient=s.email and e.message_key like 'journey/%'))) as unsubscribed) opt
    left join lateral(select * from lef_journey.touch where journey=j.id and person=p.id order by (state in ('queued','uncertain','dispatching')) desc, (state='sent') desc, coalesce(sent,claimed,due) desc limit 1)t on true
    where j.owner_id=$1 and m.withdrawn_at is null and not p.archived order by p.full_name`,
    [owner()],
  );
  return {
    tags: await rows(db,"select campaign_id,campaign_name from public.campaign where not archived order by campaign_name"),
    campaigns,
    shortlist: (await shortlists(db)).map(({journey,person,full_name,followup})=>({journey,person,name:full_name,followup})),
    members,
    pacing: await sendingPolicy(db),
    live: liveDeliveryEnabled(),
  };
}
async function operator(path, b, userId) {
  return locked(async (db) => {

    if (path === "/api/manual-whatsapp") {
      if (["senders","pair"].includes(b.action)) return senderSettings(db,userId,b);
      return manualRequest(db,b,userId);
    }
    if (path === "/api/pacing") {
      const keys = [
        "START_HOUR",
        "END_HOUR",
        "DAILY_LIMIT",
        "EMAIL_LIMIT",
        "WHATSAPP_LIMIT",
        "MIN_GAP_MINUTES",
      ];
      check(
        keys.every((key) => Number.isInteger(b[key])),
        "Provide all pacing values",
      );
      const settings = Object.fromEntries(keys.map((k) => [k, b[k]]));
      settings.slot_version = 2;
      const previous = await sendingPolicy(db);
      settings.EMAIL_HOURLY_LIMIT = b.EMAIL_HOURLY_LIMIT ?? previous.hourly.email;
      settings.WHATSAPP_HOURLY_LIMIT = b.WHATSAPP_HOURLY_LIMIT ?? previous.hourly.whatsapp;
      settings.SEND_DAYS = b.SEND_DAYS === undefined ? previous.days : b.SEND_DAYS;
      settings.LINKEDIN_DM_DAILY_LIMIT = b.LINKEDIN_DM_DAILY_LIMIT ?? previous.linkedin_dm;
      const policy = limits({ ...process.env, ...settings });
      await db.query(
        "insert into lef_journey.pacing values($1,$2) on conflict(owner_id) do update set settings=excluded.settings",
        [owner(), settings],
      );
      const recalculated = await rebuildQueue(db, policy);
      return { recalculated };
    }
    if (path === "/api/status") return dashboard(db);
    if (path === "/api/people") {
      return rows(
        db,
        "select p.id,p.full_name,x.reason from public.linkedin_invitations p left join lef_journey.exclusion x on x.owner_id=p.uuid and x.person=p.id where p.uuid=$1 and p.archived=false and p.full_name ilike $2 order by p.full_name limit 40",
        [owner(), "%" + String(b.search || "").slice(0, 100) + "%"],
      );
    }
    if (path === "/api/exclude") {
      check(String(b.reason || "").trim().length > 0, "Reason required");
      await exclude(db, b.person, String(b.reason).slice(0, 300));
      return {};
    }
    if (path === "/api/configure") {
      check(
        typeof b.brief === "string" && b.brief.trim() && b.brief.length <= 4000,
        "Brief required",
      );
      const split = b.emailMax !== undefined || b.whatsappMax !== undefined;
      if (split) {
        check([b.emailMax, b.whatsappMax].every(n => Number.isInteger(n) && n >= 0 && n <= 20), "Each channel limit must be between 0 and 20");
      } else {
        check(Number.isInteger(b.max) && b.max >= 1 && b.max <= 20, "Attempt limit required");
      }
      const name = String(b.name || "").trim();
      check(name.length > 0 && name.length <= 160, "Provide a campaign name");
      check(Number.isInteger(b.days) && b.days >= 1 && b.days <= 90, "Invalid spacing");
      const values = [owner(), name, b.brief, split ? null : b.max, b.days, split ? b.emailMax : null, split ? b.whatsappMax : null];
      let prompts = b.plannerPrompts;
      if (prompts != null) {
        const fields = ["strategy","email","whatsapp"];
        check(fields.every(key => typeof prompts[key] === "string" && prompts[key].length <= 4000), "Each prompt must have at most 4000 characters");
        check(prompts.linkedin_dm === undefined || typeof prompts.linkedin_dm === "string" && prompts.linkedin_dm.length <= 4000,"Invalid LinkedIn prompt");
        if (prompts.linkedin_dm?.trim()) fields.push("linkedin_dm");
        prompts = Object.fromEntries(fields.map(key => [key,prompts[key].trim()]));
      }
      check(b.linkedinDmEnabled === undefined || typeof b.linkedinDmEnabled === "boolean", "Invalid LinkedIn setting");
      const brand = b.emailBrand || null;
      check(!brand || ["ServiceFlow","LEF Brasil"].includes(brand), "Unknown brand");
      if (!b.campaign) return one(db,`insert into lef_journey.campaign(owner_id,name,brief,max_attempts,min_days,email_max,whatsapp_max,email_brand,planner_prompts,linkedin_dm_enabled)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`, [...values,brand,prompts ?? null,!!b.linkedinDmEnabled]);
      const old = await one(db,"select * from lef_journey.campaign where owner_id=$1 and id=$2",[owner(),b.campaign]);
      check(old,"Campaign unavailable");
      const nextBrand = b.emailBrand === undefined ? old.email_brand : brand;
      const {changed} = await one(db,`update lef_journey.campaign set email_brand=$9,name=$2,brief=$3,max_attempts=$4,min_days=$5,email_max=$6,whatsapp_max=$7,
        planner_prompts=$10,linkedin_dm_enabled=$11,planner_revision=planner_revision+change.changed::int,
        active=active and not change.changed,authorized_at=case when change.changed then null else authorized_at end
        from (select row($9::text,$3::text,$5::int,$4::int,$6::int,$7::int,$10::jsonb,$11::boolean)
          is distinct from row(email_brand,brief,min_days,max_attempts,email_max,whatsapp_max,planner_prompts,linkedin_dm_enabled) as changed
          from lef_journey.campaign where owner_id=$1 and id=$8) change
        where owner_id=$1 and id=$8 returning change.changed`, [...values,old.id,nextBrand,prompts === undefined ? old.planner_prompts : prompts,b.linkedinDmEnabled ?? old.linkedin_dm_enabled]);
      if (changed) await db.query(`with cancelled as (
        update lef_journey.touch set state='cancelled' where journey=$1 and state='queued' returning person
      ) update lef_journey.member set due=least(due,now()),reason='',planner_decision=null
        where journey=$1 and state='active' and withdrawn_at is null and
        (person in (select person from cancelled) or planner_decision->>'reason'=reason)`,[old.id]);
      return {id:old.id};
    }
    const j = await one(
      db,
      "select * from lef_journey.campaign where owner_id=$1 and id=$2",
      [owner(), b.journey],
    );
    check(j, "Unknown campaign");
    if (path === "/api/audience" || path === "/api/enroll") return audience(db,j.id,path,b);
    if (path === "/api/withdraw") {
      await db.query("update lef_journey.member set withdrawn_at=now() where journey=$1 and person=$2 and withdrawn_at is null",[j.id,b.person]);
      await db.query("update lef_journey.touch set state='cancelled' where journey=$1 and person=$2 and state='queued'",[j.id,b.person]);
      return {};
    }
    if (path === "/api/active") {
      check(typeof b.active === "boolean", "Invalid campaign state");
      check(b.preview === undefined || typeof b.preview === "boolean", "Invalid preview setting");
      check(!b.active || b.revision === undefined || b.revision === j.planner_revision, "Campaign settings changed. Refresh before activating");
      const live = liveDeliveryEnabled() && !b.preview;
      await db.query(
        "insert into lef_journey.authorization(journey,owner_id,brief,max_attempts,min_days,live,active,email_max,whatsapp_max,planner_prompts,planner_revision,linkedin_dm_enabled) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
        [
          j.id,
          owner(),
          j.brief,
          j.max_attempts,
          j.min_days,
          live,
          b.active,
          j.email_max,
          j.whatsapp_max,
          j.planner_prompts,
          j.planner_revision,
          j.linkedin_dm_enabled,
        ],
      );
      await db.query(
        "update lef_journey.campaign set active=$2,authorized_at=case when $2 and $3 then now() else null end where id=$1",
        [j.id, b.active, live],
      );
      return {};
    }
    if (path === "/api/member") {
      await db.query(
        "update lef_journey.member set state='active',reason='',due=now(),planner_decision=null where journey=$1 and person=$2",
        [j.id,b.person],
      );
      await db.query(
        "update lef_journey.touch set state='cancelled' where journey=$1 and person=$2 and state='queued'",
        [j.id, b.person],
      );
      return {};
    }
    if (path === "/api/reconcile") {
      const t = await one(
        db,
        "select * from lef_journey.touch where id=$1 and journey=$2 and state='uncertain'",
        [b.touch, j.id],
      );
      check(
        t && typeof b.evidence === "string" && b.evidence.trim().length >= 8,
        "Reconciliation evidence required",
      );
      if (b.sent === true) {
        check(t.channel !== "linkedin_dm", "LinkedIn campaign worker confirmation required");
        check(
          typeof b.provider === "string" && b.provider.trim(),
          "Provider reference required",
        );
        if (t.channel === "email") {
          check(t.email_id, "Email submission was never prepared");
          await db.query(
            "update public.crm_email_messages set provider_id=$2,state='accepted',accepted_at=coalesce(accepted_at,now()) where id=$1",
            [t.email_id, b.provider.trim()],
          );
        }
        await finish(db, t.id, b.provider.trim(), t.channel);
      } else {
        check(b.sent === false, "Choose the confirmed outcome");
        await db.query(
          "update lef_journey.touch set state='cancelled' where id=$1",
          [t.id],
        );
        if (t.email_id)
          await db.query(
            "update public.crm_email_messages set state='rejected' where id=$1 and provider_id is null",
            [t.email_id],
          );
        await db.query(
          "update lef_journey.member set state='review',reason='Delivery reconciled; review before another action' where journey=$1 and person=$2",
          [t.journey, t.person],
        );
      }
      await db.query(
        "update lef_journey.touch set reason=reason||$2 where id=$1",
        [t.id, " ? Owner reconciliation: " + b.evidence.trim().slice(0, 500)],
      );
      return {};
    }
    throw Error("Unknown operation");
  });
}
async function bridge(path, b) {
  if (path.startsWith("/bridge/linkedin-dm/")) return locked(db => linkedinDm(db,path.slice("/bridge/linkedin-dm/".length),b));
  if (path.startsWith('/bridge/profile/')) return locked(db => profileBridge(db,path.slice('/bridge/profile/'.length),b));
  if (path === "/bridge/claim") {
    await locked((db) =>
      db.query(
        "insert into lef_journey.bridge_sync values($1,now()) on conflict(owner_id) do update set synced=now()",
        [owner()],
      ),
    );
    const manual = await locked(claimManual);
    if (manual) return manual;
    const t = await claim("whatsapp");
    return t ? { id: t.id, phone: t.destination, body: t.body } : null;
  }
  return locked(async (db) => {
    if (path === "/bridge/conversations" || path === "/bridge/conversation") {
      const installation = await one(db,"select campaign_phone from lef_journey.installation where owner_id=$1",[owner()]);
      if (!b.account || installation.campaign_phone!==b.account) return path.endsWith("conversations") ? [] : {};
      return conversationBridge(db,null,path.slice("/bridge/".length),b);
    }
    if (path === "/bridge/roster") {
      const roster = await rows(
        db,
        `select distinct lef_journey.whatsapp_phone(p.phone) as phone from public.linkedin_invitations p join lef_journey.member m on m.person=p.id
      join lef_journey.campaign j on m.journey=j.id and j.owner_id=p.uuid where p.uuid=$1 and p.archived=false`,
        [owner()],
      );
      return roster
        .map((p) => phone(p.phone))
        .filter(Boolean)
        .map((n) => hash(n).toString("hex"));
    }
    if (path === "/bridge/verify" || path === "/bridge/result") {
      const manual = await manualBridge(db,path,b);
      if (manual !== null) return manual;
    }
    if (path === "/bridge/verify") {
      const valid = await one(
        db,
        `select 1 from lef_journey.touch t join lef_journey.member m on m.journey=t.journey and m.person=t.person
        join lef_journey.campaign j on j.id=t.journey join public.linkedin_invitations p on p.id=m.person and p.uuid=j.owner_id and p.archived=false
        where t.id=$1 and j.owner_id=$2 and j.active and j.authorized_at is not null and t.state='dispatching' and ${belowAttemptLimitSQL} and t.channel='whatsapp'
        and t.planner_revision=j.planner_revision
        and not lef_journey.requires_first_email(t.journey,t.person)
        and t.claimed>now()-interval '1 minute' and m.state='active' and lef_journey.whatsapp_phone(p.phone)=t.destination
        and m.withdrawn_at is null
        and not exists(select 1 from lef_journey.exclusion where owner_id=j.owner_id and person=t.person)
        and not exists(select 1 from public.crm_email_suppressions where owner_user_id=j.owner_id and email=lower(trim(p.email)) and reason='unsubscribe')`,
        [b.id, owner()],
      );
      if (valid && liveDeliveryEnabled()) return true;
      await db.query(
        "update lef_journey.touch set state='cancelled' where id=$1 and state='dispatching' and channel='whatsapp'",
        [b.id],
      );
      return false;
    }
    if (path === "/bridge/inbound") {
      check(
        phone(b.phone) &&
          typeof b.body === "string" &&
          typeof b.id === "string" &&
          Number.isFinite(Date.parse(b.at)),
        "Invalid reply",
      );
      await inbound(
        db,
        b.outgoing === true ? "whatsapp-out" : "whatsapp",
        b.id,
        phone(b.phone),
        b.body,
        b.at,
      );
    } else if (path === "/bridge/result") {
      check(typeof b.id === "string", "Missing job");
      if (b.provider) await finish(db, b.id, String(b.provider), "whatsapp");
      else
        await db.query(
          "update lef_journey.touch set state='uncertain' where id=$1 and channel='whatsapp' and state='dispatching'",
          [b.id],
        );
    } else throw Error("Unknown operation");
    return {};
  });
}
export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost"),
    path = url.pathname,
    attribution = path.startsWith(attributionPath);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  const json = (status, value) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  try {
    if (path === resolvePath) {
      if (req.method !== "POST") {
        res.setHeader("Allow", "POST");
        return json(405, { error: "Method not allowed" });
      }
      const header = req.headers.authorization || "";
      if (!header) return json(401, { error: "Unauthorized" });
      const body = await data(req, 2048);
      if (!(await authorizeResolver(header, body, pool, owner()))) return json(401, { error: "Unauthorized" });
      const resolution = await resolveAttribution(owner(), body);
      json(200, { destination: resolution.destination });
      resolution.record?.();
      return;
    }
    if (path.startsWith("/confirm-email/")) return await confirmation(req,res,path);
    if (req.method === "GET" && assets.has(path)) {
      const [file, contentType] = assets.get(path);
      res.setHeader("Content-Type", contentType);
      res.end(
        await readFile(
          new URL("./public/" + file, import.meta.url),
        ),
      );
      return;
    }
    if (req.method !== "POST" && !(attribution && ["GET", "PATCH"].includes(req.method))) {
      return json(404, { error: "Unknown route" });
    }
    const b = await data(req, path.startsWith("/website-inquiry/") || path === "/api/configure" || path === "/bridge/linkedin-dm/replies" ? 512000 : 32000),
      token = (req.headers.authorization || "").replace(/^Bearer /, "");
    if (path.startsWith("/website-inquiry/")) {
      const [status,body] = await receiveInquiry(path.slice("/website-inquiry/".length),token,b);
      return json(status,body);
    }
    if (path.startsWith("/bridge/personal/")) {
      if (!token) return json(401,{error:"Unauthorized"});
      const reply = await locked(async db => {
        const sender = await one(db,"select user_id from lef_journey.personal_whatsapp where installation_owner=$1 and token_hash=$2",[owner(),hash(token)]);
        if (!sender) return {status:401,value:{error:"Unauthorized"}};
        return {status:200,value:await personalBridge(db,sender.user_id,path.slice("/bridge/personal/".length),b)};
      });
      return json(reply.status,reply.value);
    }
    if (path.startsWith("/bridge/")) {
      if (!(await validBridgeToken(token)))
        return json(401, { error: "Unauthorized" });
      return json(200, await bridge(path, b));
    }
    const login = path === "/api/login";
    const renew = path === "/api/session";
    const logout = path === "/api/session/logout";
    const sessionCookie = "__Secure-lef_campaign_session";
    const setSession = value => res.setHeader("Set-Cookie",
      sessionCookie + "=" + encodeURIComponent(value) + "; HttpOnly; Secure; SameSite=Strict; Path=/api/session" +
      (value ? "" : "; Max-Age=0"));
    if ((login || renew || logout) && req.headers["content-type"]?.split(";")[0] !== "application/json")
      return json(415,{error:"JSON required"});
    if (logout) {
      setSession("");
      return json(200,{signedOut:true});
    }
    const sessionGrant = login || renew;
    const refreshCookie = renew && (req.headers.cookie || "").split(/;\s*/).find(part => part.startsWith(sessionCookie+"="));
    if (renew && !refreshCookie) return json(401,{error:"Sign in required"});
    if (!sessionGrant && !token) return json(401, { error: "Sign in required" });
    const auth = await fetch(
      required("SUPABASE_URL") +
        "/auth/v1/" +
        (login ? "token?grant_type=password" : renew ? "token?grant_type=refresh_token" : "user"),
      {
        method: sessionGrant ? "POST" : "GET",
        headers: {
          apikey: required("SUPABASE_PUBLISHABLE_KEY"),
          "Content-Type": "application/json",
          ...(sessionGrant ? {} : { Authorization: "Bearer " + token }),
        },
        body: login
          ? JSON.stringify({ email: b.email, password: b.password })
          : renew ? JSON.stringify({refresh_token:decodeURIComponent(refreshCookie.slice(sessionCookie.length+1))}) : undefined,
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!auth.ok) {
      if (auth.status >= 500 || auth.status === 429) return json(503,{error:"Sign-in service temporarily unavailable"});
      if (renew) setSession("");
      return json(401, { error: "Sign in required" });
    }
    const info = await auth.json(),
      user = sessionGrant ? info.user : info;
    if (user?.id !== owner() || !user.email_confirmed_at)
      return json(403, { error: "CRM owner access required" });
    if (sessionGrant) {
      setSession(info.refresh_token);
      return json(200,{token:info.access_token});
    }
    if (path === "/api/preview") {
      const item = await locked(db => readPreviewInputs(db,b.journey,b.person));
      const result = b.mode === "channels" ? await previewChannelReview(item) : await previewFromInputs(item);
      const current = await locked(db => one(db,`select 1 from lef_journey.campaign j
        join lef_journey.member m on m.journey=j.id
        where j.owner_id=$1 and j.id=$2 and m.person=$3 and m.withdrawn_at is null
        and j.planner_revision=$4 and m.state=$5 and m.reason=$6`,
        [owner(),b.journey,b.person,item.c.planner_revision,item.c.state,item.c.reason]));
      check(current,"Campaign or contact changed. Generate the preview again");
      return json(200,result);
    }
    if (attribution) {
      const [status, result] = await manageAttribution(pool, user.id, req.method, url, b);
      return json(status, result);
    }
    if (path === "/api/outreach") {
      check(typeof b.enabled === "boolean" && typeof b.person === "string", "Invalid contact switch");
      const result = await fetch(required("SUPABASE_URL") + "/rest/v1/rpc/crm_automatic_outreach", {
        method: "POST",
        headers: { apikey: required("SUPABASE_PUBLISHABLE_KEY"), Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ p_person: b.person, p_enabled: b.enabled }),
        signal: AbortSignal.timeout(10000),
      });
      check(result.ok, "Unable to change automatic outreach");
      return json(200, await result.json());
    }
    json(200, await operator(path, b, user.id));
  } catch (error) {
    if (error instanceof AttributionError) return json(error.status, { error: error.message });
    console.error("Campaign request failed", path.split("/")[1], error.code || error.name);
    if (path === resolvePath || attribution) {
      const badInput = error instanceof SyntaxError || error.message === "Request too large";
      return json(badInput ? 400 : 503, { error: badInput ? "Dados inválidos." : "Atribuição indisponível." });
    }
    json(400, { error: "Operation failed. Check settings and input." });
  }
});
server.listen(Number(process.env.PORT || 3000), process.env.BIND_HOST);
