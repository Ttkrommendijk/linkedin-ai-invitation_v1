import {conversationBridge} from "../conversation.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { pool, locked } from "../db.js";
import { decision, workTime, limits, schedule } from "../policy.js";
import { plan, claim, exclude, inbound, finish, syncAudience, shortlists } from "../journey.js";
import { seal } from "../mail-auth.js";
import { manualRequest, claimManual, manualBridge } from "../manual-whatsapp.js";
import {personalBridge,senderSettings} from "../personal-whatsapp.js";
import { sendEmail, syncInbox } from "../mail.js";
import { slotPlanner } from "../slots.js";
import { emphasizeEmailBody, repeatsPitch } from "../agent.js";
import { renderEmail } from "../../supabase/functions/lef-crm-mcp/email.mjs";

test("follow-ups reject the repeated HDI pitch but allow a concrete new question", () => {
  const signature = "\n\nAbraço,\nTiago Krommendijk\nLEF Tecnologia";
  const history = [{body:"Na RNP, podemos apoiar a maturidade de TI, a governança de IA e a cultura de inovação." + signature}];
  assert.ok(repeatsPitch("Matheus, posso te enviar material sobre **governança de IA**, inovação e maturidade?" + signature, history));
  assert.ok(repeatsPitch(history[0].body, history));
  assert.equal(repeatsPitch("Matheus, uma pergunta sobre os pilotos de IA: quem decide quais dados a equipe pode usar no primeiro teste?" + signature,history),false);
});

test("missing bullet emphasis is restored in campaign HTML and omitted in plain text", () => {
  const body="Matheus, tudo bem?\n\n• Maturidade de TI: identificar\n• **Governança de IA** — controlar\n• Cultura de inovação: testar";
  const marked=emphasizeEmailBody(body);
  assert.equal(emphasizeEmailBody(marked),marked);
  const message=renderEmail({message_key:"journey/test",body_text:marked,recipient:"test@example.org"},"https://example.org");
  assert.equal(message.html.match(/<strong>/g).length,3);
  assert.equal(message.text.includes("**"),false);
  assert.equal(emphasizeEmailBody("Posso compartilhar o diagnóstico técnico.",["diagnóstico técnico"]), "Posso compartilhar o **diagnóstico técnico**.");
});

test("37 first emails reserve 20 Thursday slots and 17 Friday slots", () => {
  const p = limits({ CAMPAIGN_TIMEZONE: "UTC", EMAIL_LIMIT:20, DAILY_LIMIT:40, MIN_GAP_MINUTES:3 });
  let seed = 0;
  const reserve = slotPlanner(p, [], () => ((++seed * 7) % 13) / 13);
  const start = new Date("2026-11-26T07:00Z");
  const times = Array.from({length:37}, (_,i) => reserve("email", String(i), start));
  assert.equal(times.filter(t=>t.getUTCDate()===26).length,20);
  assert.equal(times.filter(t=>t.getUTCDate()===27).length,17);
  assert.ok(times[19]-times[0] < 2.5*3600000);
  assert.ok(new Set(times.slice(1,20).map((t,i)=> t-times[i])).size > 1);
  for (let i=10;i<times.length;i++) assert.ok(times[i]-times[i-10] >= 3600000);
  const whatsapp = reserve("whatsapp", "other", start);
  assert.ok(times.every(t=>Math.abs(t-whatsapp)>=p.gap*60000));
});

test("email and WhatsApp each get ten rolling-hour slots", () => {
  const policy=limits({CAMPAIGN_TIMEZONE:"UTC",EMAIL_LIMIT:20,WHATSAPP_LIMIT:20,DAILY_LIMIT:40,MIN_GAP_MINUTES:2});
  const reserve=slotPlanner(policy,[],()=>0);
  const start=new Date("2026-11-26T09:00Z");
  const channels={email:[],whatsapp:[]};
  for(let i=0;i<20;i++) for(const channel of Object.keys(channels))
    channels[channel].push(+reserve(channel,channel+i,start));
  for(const times of Object.values(channels)) {
    assert.equal(times.filter(at=>at<+start+3600000).length,10);
    for(let i=10;i<20;i++) assert.ok(times[i]-times[i-10]>=3600000);
    assert.ok(times[19]<+start+7200000);
  }
});

test("agent action constraints and variable working-hour windows", () => {
  const p = limits({ CAMPAIGN_TIMEZONE: "UTC" });
  assert.equal(workTime(new Date("2026-11-28T12:00Z"), p), false);
  const weekend = limits({ CAMPAIGN_TIMEZONE: "UTC", SEND_DAYS: ["Sat","Sun"] });
  assert.equal(workTime(new Date("2026-11-28T12:00Z"), weekend), true);
  assert.equal(workTime(new Date("2026-11-27T12:00Z"), weekend), false);
  assert.equal(schedule(new Date("2026-11-27T17:59Z"), weekend, () => 0).toISOString(), "2026-11-28T09:01:00.000Z");
  assert.throws(() => limits({ SEND_DAYS: [] }));
  const start = new Date("2026-11-25T10:00Z");
  assert.notEqual(
    +schedule(start, p, () => 0.1),
    +schedule(start, p, () => 0.9),
  );
  assert.throws(() =>
    decision({ action: "whatsapp", reason: "x", days: 0 }, ["email"]),
  );
});

test("campaign life cycle with isolated Postgres and simulated providers", async (t) => {
  // Keep wall-clock policy deterministic even on weekends. DB accounting uses the current date.
  const realDate = Date;
  t.mock.timers.enable({
    apis: ["Date"],
    now: new realDate("2026-11-25T15:00:00Z"),
  });
  const db = new PGlite();
  t.after(() => db.close());
  const oid = "00000000-0000-4000-8000-000000000001",
    cid = "00000000-0000-4000-8000-000000000002",
    pid = "00000000-0000-4000-8000-000000000003";
  Object.assign(process.env, {
    CRM_OWNER_ID: oid,
    DATABASE_URL: "fixture",
    START_HOUR: "0",
    END_HOUR: "24",
    OUTREACH_LIVE: "true",
    OPENAI_API_KEY: "fixture",
    OPENAI_MODEL: "fixture",
    GRAPH_MAILBOX: "me@example.org",
    GRAPH_TENANT_ID: "tenant",
    GRAPH_CLIENT_ID: "client",
    GRAPH_CLIENT_SECRET: "fixture",
    RESEND_API_KEY: "fixture",
    SUPABASE_URL: "https://fixture.invalid",
  });
  t.mock.method(pool, "connect", async () => ({
    query: (q, a) => db.query(q, a),
    release() {},
  }));
  await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 create table campaign(campaign_id uuid primary key,campaign_name text,archived boolean default false);
 create table linkedin_invitations(id uuid primary key,uuid uuid,archived boolean default false,linkedin_url text,full_name text,company text,email text,phone text,headline text,language text,comments text,accepted boolean,status text,message text,first_message text);
 alter table linkedin_invitations add column company_id uuid; create table person_campaign(person_id uuid,campaign_id uuid);
 create table company(company_id uuid primary key); create table deal(deal_id uuid primary key);
 create function public.set_updated_at() returns trigger language plpgsql as $$begin new.updated_at=now(); return new; end$$;
 create table note(note_id bigserial primary key,company_id uuid,creator uuid,main_person_id uuid,note_title text,note_description text,notes_type text,date timestamptz,status text,archived boolean);
 insert into auth.users values('${oid}');insert into campaign(campaign_id)values('${cid}');insert into linkedin_invitations(id,uuid,full_name,company,email,phone)values('${pid}','${oid}','Ana Silva','Studio Ara','owner@example.org','+5511999999999');insert into company(company_id) values('${cid}');update linkedin_invitations set company_id='${cid}';insert into person_campaign values('${pid}','${cid}');`);
  for (const file of [
    "20260903104714_create_general_crm_reminders.sql",
    "20260921133851_crm_resend_email_delivery.sql",
    "20261125200541_crm_campaign_journeys.sql",
    "20261125210728_crm_contact_campaign_exclusion.sql",
    "20261125212159_crm_automatic_outreach_switch.sql",
    "20261125235500_campaign_channel_attempt_limits.sql",
    "20261125235900_campaign_bridge_token_hash.sql",
    "20261126003000_campaign_send_window.sql",
    "20261126011000_campaign_mail_service.sql",
    "20261126011500_campaign_hourly_inbox.sql",
    "20261126020000_campaign_whatsapp_phone.sql",
    "20261126122458_normalize_pasted_whatsapp_phone.sql",
    "20261126030000_campaign_engagement.sql",
    "20261126031000_campaign_email_open_events.sql",
    "20261126032000_campaign_email_engagement_events.sql",
    "20261126040000_manual_whatsapp.sql",
    "20261126110000_scheduled_manual_whatsapp.sql",
    "20261126115828_linkedin_profile_snapshots.sql",
    "20261126120000_personal_whatsapp_senders.sql",
    "20261126144000_explicit_whatsapp_monitoring.sql",
    "20261126033000_campaign_test_timeline.sql",
    "20261126034500_campaign_reply_reminders.sql",
    "20261126060000_explicit_campaign_membership.sql",
    "20261126070000_one_pending_touch_per_campaign.sql",
    "20261126140000_campaign_continue_after_uncertain.sql",
    "20261126080000_campaign_email_history.sql",
    "20261126163014_link_sent_email_notes_to_company.sql",
    "20261130101503_campaign_email_first.sql",
    "20261201012005_website_email_consent.sql",
    "20261201012438_verification_mail_ticket.sql",
  ])
    await db.exec(
      await readFile(
        new URL("../../supabase/migrations/" + file, import.meta.url),
        "utf8",
      ),
    );
  for (const [input, expected] of [
    ["\u202a+55\u00a011\u00a097482\u20118253\u202c", "+5511974828253"],
    ["(11) 98484-6005", "+5511984846005"],
    ["55 11 98484-6005", "+5511984846005"],
    ["55986447058", "+5555986447058"],
    ["+1 (212) 555-0123", "+12125550123"],
    ["555491121575008", null],
    ["+555491121575008", null],
    ["98484-6005", null],
    ["11 98484-6005 ramal 12", null],
  ]) {
    const result = await db.query("select lef_journey.whatsapp_phone($1) as phone", [input]);
    assert.equal(result.rows[0].phone, expected, input);
  }
  await db.query("insert into lef_journey.installation(owner_id,campaign_phone) values($1,'+5511911111111')", [
    oid,
  ]);
  process.env.MAIL_TOKEN_KEY = Buffer.alloc(32, 1).toString("base64");
  await db.query("insert into lef_journey.mail_auth values($1,$2)", [
    oid,
    seal("fixture"),
  ]);
  const jid = (
    await db.query(
      `insert into lef_journey.campaign(owner_id,campaign_id,name,brief,active,authorized_at,max_attempts,min_days) values($1,$2,'Test','Test',true,now(),2,2) returning id`,
      [oid, cid],
    )
  ).rows[0].id;
  await db.query(
    `insert into lef_journey.member(journey,person,enrolled)values($1,$2,'2026-11-24T00:00:00Z')`,
    [jid, pid],
  );
  await db.query(
    "insert into crm_email_settings(owner_user_id,enabled,from_address,reply_to,test_address,webhook_secret) values($1,true,'me@example.org','me@example.org','me@example.org','test')",
    [oid],
  );
  await db.query("update linkedin_invitations set linkedin_url='https://br.linkedin.com/in/Fixture/?trk=share' where id=$1",[pid]);
  await db.exec("begin");
  const createCandidate = async () => {
    const id = crypto.randomUUID();
    await db.query("insert into linkedin_invitations(id,uuid,email) values($1,$2,'test@example.org')",[id,oid]);
    await db.query("insert into lef_journey.member(journey,person) values($1,$2)",[jid,id]);
    return id;
  };
  const recordSend = (person, age) => db.query(`insert into lef_journey.touch
    (journey,person,channel,destination,subject,body,reason,due,state,sent)
    values($1,$2,'email','test@example.org','Test','Test','Test',now(),'sent',now()-$3::interval)`,
    [jid,person,age]);
  const groups = async () => [...new Set((await shortlists(db)).map(row => row.followup))];
  assert.deepEqual(await groups(),[false]); // Only new contacts.
  const retry = await createCandidate();
  await recordSend(retry,"3 days");
  assert.deepEqual(await groups(),[false]); // Tied daily counts.
  const anotherNew = await createCandidate();
  await recordSend(pid,"0 days");
  assert.deepEqual(await groups(),[true]); // Catch up on follow-ups even with new people ready.
  await recordSend(retry,"0 days");
  assert.deepEqual(await groups(),[false]);
  await db.query("update lef_journey.member set due=now()+interval '1 day' where person=$1",[anotherNew]);
  const onlyRetry = await createCandidate();
  await recordSend(onlyRetry,"3 days");
  assert.deepEqual(await groups(),[true]); // Preferred new group is empty.
  await db.exec("rollback");
  await db.query("insert into linkedin_profile_snapshots(owner_id,profile_key,profile) values ($1,'fixture',$2)",[oid,JSON.stringify({about:"Saved fixture biography"})]);
  await db.exec("set role lef_campaign_runtime");
  await db.exec("begin");
  const manual = {id:crypto.randomUUID(),person:pid,phone:"+5511999999999",body:"Manual fixture",confirmed:true};
  assert.equal((await manualRequest(db,manual)).state,"offline");
  await db.query("insert into lef_journey.bridge_sync values($1,now())",[oid]);
  assert.equal((await manualRequest(db,{...manual,phone:"+5511984846005"})).state,"blocked");
  assert.equal((await manualRequest(db,manual)).state,"queued");
  assert.equal((await manualRequest(db,manual)).state,"queued");
  const job = await claimManual(db);
  assert.equal(job.phone,manual.phone);
  assert.equal(await claimManual(db),undefined);
  assert.equal(await manualBridge(db,"/bridge/verify",job),true);
  await manualBridge(db,"/bridge/result",job);
  assert.equal((await manualRequest(db,manual)).state,"uncertain");
  const ack = {...job,provider:job.id.replaceAll("-","").toUpperCase()};
  await manualBridge(db,"/bridge/result",ack);
  await manualBridge(db,"/bridge/result",ack);
  assert.equal((await manualRequest(db,manual)).state,"sent");
  assert.equal((await db.query("select note_id from note where note_description=$1",[manual.body])).rows.length,1);
  const companyEvent={account:"+5511911111111",id:"phone-reply",phone:manual.phone,
    outgoing:false,body:"Reply on company number",at:new Date(Date.now()+5000).toISOString()};
  assert.deepEqual((await conversationBridge(db,null,"conversations",companyEvent)).map(x=>x.phone),[manual.phone]);
  assert.deepEqual(await conversationBridge(db,oid,"conversations",companyEvent),[]);
  await conversationBridge(db,null,"conversation",companyEvent);
  await conversationBridge(db,null,"conversation",companyEvent);
  assert.equal((await db.query("select count(*)::int n from note where note_description=$1",[companyEvent.body])).rows[0].n,1);
  const tomorrow = new Date(Date.now()+86400000).toISOString();
  const scheduled = {...manual,id:crypto.randomUUID(),scheduledAt:tomorrow};
  const first = await manualRequest(db,scheduled);
  const second = await manualRequest(db,{...scheduled,id:crypto.randomUUID()});
  assert.equal(first.state,"scheduled");
  assert.equal(+new Date(first.scheduledAt),Date.parse(tomorrow));
  assert.ok(second.scheduledAt-first.scheduledAt >= 60000);
  assert.equal(+(await manualRequest(db,scheduled)).scheduledAt,+first.scheduledAt);
  assert.equal((await manualRequest(db,{action:"list"})).messages.length,2);
  const blockedFirst = await db.query(`insert into lef_journey.touch(journey,person,channel,destination,subject,body,reason,due)
    values($1,$2,'whatsapp','+5511999999999','','Fixture body','Fixture reason',now()) returning id`,[jid,pid]);
  assert.equal(blockedFirst.rows.length,0);
  const scheduledCampaign = await db.query(`insert into lef_journey.touch(journey,person,channel,destination,subject,body,reason,due)
    values($1,$2,'email','owner@example.org','Fixture subject','Fixture body','Fixture reason',now()) returning id`,[jid,pid]);
  const listCommunications = async () => (await manualRequest(db,{action:"list-communications"})).messages;
  const combined = await listCommunications();
  assert.equal(combined.length,3);
  assert.ok(combined.every(row=>row.full_name==="Ana Silva" && row.company==="Studio Ara"));
  assert.deepEqual([combined[0].channel,combined[0].campaign,combined[0].subject,combined[0].preview],["email","Test","Fixture subject",false]);
  assert.equal(combined[1].campaign,null);
  await db.query("update lef_journey.touch set channel='whatsapp' where id=$1",[scheduledCampaign.rows[0].id]);
  assert.equal((await listCommunications())[0].channel,"whatsapp");
  await db.query("update lef_journey.touch set state='cancelled' where id=$1",[scheduledCampaign.rows[0].id]);
  assert.equal((await listCommunications()).length,2);
  assert.equal(await claimManual(db),undefined);
  await db.query("update lef_journey.manual_whatsapp set scheduled_at=now()-interval '1 minute' where state='scheduled'");
  assert.equal(await claimManual(db),undefined); // Recent immediate send still occupies the slot.
  await db.query("update lef_journey.manual_whatsapp set claimed=now()-interval '1 day',sent=now()-interval '1 day' where state='sent'");
  assert.ok(await claimManual(db));
  assert.equal(await claimManual(db),undefined); // Overdue jobs still leave a gap.
  await db.exec("rollback");
  await db.exec("begin; reset role");
  await db.query("insert into lef_journey.personal_whatsapp(installation_owner,user_id,token_hash) values($1,$1,$2)",[oid,Buffer.alloc(32,1)]);
  await db.exec("set role lef_campaign_runtime");
  const account="+5511987654321";
  await senderSettings(db,oid,{action:"pair",phone:account});
  const cmd=await personalBridge(db,oid,"pair",{});
  await personalBridge(db,oid,"code",{id:cmd.id,code:"12345678"});
  assert.equal((await senderSettings(db,oid,{})).personal.code,"12345678");
  assert.equal(await personalBridge(db,oid,"claim",{account}),null);
  await db.exec("reset role");
  await db.query("insert into lef_journey.whatsapp_monitor(owner_id,sender_user_id,sender_phone,person,destination,since) values($1,$1,$2,$3,$4,now()-interval '1 hour')",[oid,account,manual.person,manual.phone]);
  await db.exec("set role lef_campaign_runtime");
  assert.deepEqual((await personalBridge(db,oid,"conversations",{account})).map(s=>s.phone),[manual.phone]);
  assert.deepEqual(await conversationBridge(db,null,"conversations",{account}),[]);
  const direct={...manual,id:crypto.randomUUID(),sender:"personal",senderPhone:account};
  await manualRequest(db,direct,oid);
  assert.equal(await claimManual(db),undefined);
  const ownJob=await personalBridge(db,oid,"claim",{account});
  assert.ok(ownJob);
  assert.equal(await manualBridge(db,"/bridge/verify",ownJob),null);
  assert.equal(await personalBridge(db,oid,"verify",{account,id:ownJob.id}),true);
  await personalBridge(db,oid,"result",{account,id:ownJob.id,provider:ownJob.id.replaceAll("-","").toUpperCase()});
  const quoted={account,job:ownJob.id,id:"quote1",phone:direct.phone,at:new Date(Date.now()+3000).toISOString(),body:"Quoted reply"};
  await personalBridge(db,oid,"reply",quoted);
  await personalBridge(db,oid,"reply",quoted);
  assert.equal((await db.query("select count(*)::int n from note where note_description='Quoted reply'")).rows[0].n,1);
  const scopes=await personalBridge(db,oid,"conversations",{account});
  assert.deepEqual(scopes.map(x=>x.phone),[direct.phone]);
  const history={...quoted,id:"ordinary",body:"Ordinary reply",outgoing:false};
  for (const event of [history,history,{...history,id:"app",body:"From phone",outgoing:true},
    {...history,id:"other",phone:"+12025550199"},{...history,id:"before",at:"2000-01-01T00:00:00Z"}])
    await personalBridge(db,oid,"conversation",event);
  assert.deepEqual((await db.query("select note_title from note where note_description in ('Ordinary reply','From phone') order by note_description")).rows.map(n=>n.note_title),
    ["WhatsApp / Sent / "+account,"WhatsApp / Received / "+account]);
  await db.exec("rollback");
  const httpFetch = globalThis.fetch;
  let reply = false,
    sends = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url.includes("/auth/v1/user"))
      return Response.json({
        id: oid,
        email_confirmed_at: new Date().toISOString(),
      });
    if (url.includes("microsoftonline"))
      return Response.json({ access_token: "token" });
    if (url.includes("graph.microsoft.com"))
      return Response.json({
        "@odata.deltaLink": "https://graph.microsoft.com/checkpoint",
        value: reply
          ? [
              {
                id: "reply",
                from: { emailAddress: { address: "owner@example.org" } },
                receivedDateTime: new Date().toISOString(),
                bodyPreview: "Please send information",
              },
            ]
          : [],
      });
    if (url.includes("openai.com")) {
      const messages = JSON.parse(opts.body).messages;
      const input = JSON.parse(messages.find(m => m.role === "user").content);
      if (input.profile && input.profile.name !== "Other candidate") {
        assert.equal(Object.hasOwn(input.profile, "status"), false);
        assert.equal(input.profile.savedLinkedInProfile.profile.about,"Saved fixture biography");
        assert.ok(input.profile.savedLinkedInProfile.scraped_at);
      }
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                action: "email",
                subject: "Your question",
                body: "Hello",
                reason: "Requested",
                days: 0,
              }),
            },
          },
        ],
      });
    }
    if (url.includes("resend.com")) {
      sends++;
      assert.match(opts.body, /unsubscribe/);
      return Response.json({ id: "provider-id" });
    }
    throw Error("Unexpected provider");
  });
  const { campaignMail } = await import("../mail-service.js");
  const mailFetch = globalThis.fetch;
  let serviceTicket;
  globalThis.fetch = async (url, options) => {
    assert.ok(url.endsWith("/functions/v1/lef-campaign-mail"));
    serviceTicket = options.headers["x-campaign-ticket"];
    return Response.json({sender_ready:true});
  };
  try { await campaignMail("status"); } finally { globalThis.fetch = mailFetch; }
  await db.exec("reset role; set role service_role");
  const consume = async () => (await db.query("select public.consume_campaign_mail_ticket($1) value",[serviceTicket])).rows[0].value;
  assert.equal((await consume()).operation, "status");
  assert.equal(await consume(), null);
  await db.exec("reset role; set role lef_campaign_runtime");
  await syncInbox();
  await plan();
  const q = async (sql) => (await db.query(sql)).rows[0];
  const touch = await q("select * from lef_journey.touch");
  assert.equal(touch.channel, "email");
  const anotherPerson = crypto.randomUUID();
  await db.exec("reset role");
  await db.query("insert into linkedin_invitations(id,uuid,email,full_name) values($1,$2,'candidate@example.org','Other candidate')",[anotherPerson,oid]);
  await db.query("insert into lef_journey.member(journey,person) values($1,$2)",[jid,anotherPerson]);
  await db.exec("set role lef_campaign_runtime");
  await plan();
  assert.equal((await q("select count(*)::int n from lef_journey.touch where state='queued'")).n,1);
  await assert.rejects(db.query(`insert into lef_journey.touch(journey,person,channel,destination,subject,body,reason,due)
    values($1,$2,'email','candidate@example.org','Test','Test','Test',now())`,[jid,anotherPerson]),/touch_open_campaign/);
  // An offline bridge must not let a future draft monopolize the only campaign slot.
  const previousWA = (await db.query(`insert into lef_journey.touch
    (journey,person,channel,destination,subject,body,reason,due,state,claimed,sent)
    values($1,$2,'whatsapp','5511999999999','','Old message','Test',now(),'sent',now()-interval '4 days',now()-interval '4 days') returning id`,[jid,pid])).rows[0].id;
  await db.exec("reset role");
  await db.query("delete from lef_journey.bridge_sync where owner_id=$1",[oid]);
  await db.query("update lef_journey.member set due=now() where person=$1",[pid]);
  await db.query("update lef_journey.touch set due=now()+interval '1 day' where id=$1",[touch.id]);
  await db.exec("set role lef_campaign_runtime");
  await plan();
  assert.equal((await q("select person from lef_journey.touch where state='queued'")).person,anotherPerson);
  assert.equal((await db.query("select state from lef_journey.touch where id=$1",[touch.id])).rows[0].state,"cancelled");
  assert.ok(!(await shortlists(db)).some(row => row.person===pid));
  await plan();
  assert.equal((await q("select count(*)::int n from lef_journey.touch where state='queued'")).n,1);
  await db.query("insert into lef_journey.bridge_sync values($1,now())",[oid]);
  assert.ok((await shortlists(db)).some(row => row.person===pid));
  await db.exec("reset role");
  await db.query("delete from lef_journey.touch where id=$1 or person=$2",[previousWA,anotherPerson]);
  await db.query("update lef_journey.member set due=now() where person=$1",[anotherPerson]);
  await db.exec("set role lef_campaign_runtime");
  await db.query("update lef_journey.touch set state='uncertain' where id=$1",[touch.id]);
  await plan();
  assert.equal((await q("select person from lef_journey.touch where state='queued'")).person, anotherPerson);
  assert.equal((await q("select count(*)::int n from lef_journey.touch where state='uncertain'")).n,1);
  await db.exec("reset role");
  await db.query("delete from lef_journey.touch where person=$1",[anotherPerson]);
  await db.query("update lef_journey.touch set state='queued' where id=$1",[touch.id]);
  await db.query("delete from lef_journey.member where person=$1",[anotherPerson]);
  await db.query("delete from linkedin_invitations where id=$1",[anotherPerson]);
  await db.exec("set role lef_campaign_runtime");

  await db.exec(
    "update lef_journey.touch set due=now();update lef_journey.campaign set authorized_at=null",
  );
  assert.equal(await claim("email"), null);
  await db.exec("update lef_journey.campaign set authorized_at=now()");
  await db.exec("update lef_journey.mail_cursor set synced=now()-interval '61 minutes'");
  assert.equal(await claim("email"), null);
  await db.exec("update lef_journey.mail_cursor set synced=now()-interval '59 minutes'");
  // Exercise the shared sender with a real ticket and database eligibility checks.
  delete process.env.RESEND_API_KEY;
  const providerFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (!url.endsWith("/functions/v1/lef-campaign-mail")) return providerFetch(url, options);
    await db.exec("reset role; set role service_role");
    const job = (await db.query("select public.consume_campaign_mail_ticket($1) value", [options.headers["x-campaign-ticket"]])).rows[0].value;
    await db.exec("reset role; set role lef_campaign_runtime");
    assert.equal(job.operation, "send");
    assert.equal(job.message.id != null, true);
    assert.equal(job.message.recipient, "owner@example.org");
    sends++;
    return Response.json({id:"provider-id"});
  };
  try { await sendEmail(); await sendEmail(); } finally { globalThis.fetch = providerFetch; }
  assert.equal(sends, 1);
  assert.equal((await q("select state from lef_journey.touch")).state, "sent");
  assert.equal((await q("select count(note_id)::int n from note")).n, 1);
  await db.exec("reset role");
  assert.equal((await q("select company_id from note where notes_type='email'")).company_id, cid);
  await db.exec("set role lef_campaign_runtime");
  reply = true;
  await syncInbox();
  assert.equal(
    (await q("select state from lef_journey.member where withdrawn_at is null")).state,
    "review",
  );
  assert.equal((await q("select count(*)::int n from lef_journey.reply_action where channel='email'")).n, 1);
  await db.exec("reset role");
  assert.equal((await q("select details from crm_reminders where status='open'")).details, "Please send information");
  assert.equal((await q("select count(*)::int n from crm_reminder_events where event_type='created'")).n, 1);
  await db.exec("set role lef_campaign_runtime");
  process.env.PORT = "0";
  process.env.SUPABASE_PUBLISHABLE_KEY = "fixture";
  process.env.BRIDGE_TOKEN = "fixture-bridge";
  const { server } = await import("../server.js");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const api = (path, data, token = "operator") =>
    httpFetch(origin + path, {
      method: "POST",
      headers: {
        Authorization: token ? "Bearer " + token : "",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(data),
    });
  const rpcApi = async (path,body) => {
    const response = await api("/api/"+path,body);
    assert.equal(response.status,200,path);
    return response.json();
  };
  const independent = await rpcApi("configure",{name:"Independent",brief:"Test",emailMax:1,whatsappMax:0,days:3});
  const search = {journey:independent.id,tag:cid};
  await db.exec("reset role");
  await db.query("update linkedin_invitations set email='Owner+event@GMAIL.com' where id=$1",[pid]);
  await db.exec("set role lef_campaign_runtime");
  assert.equal((await rpcApi("audience",{...search,channel:"email"})).matches.length,0);
  assert.equal((await rpcApi("audience",{...search,channel:"whatsapp"})).matches.length,1);
  await db.exec("reset role");
  await db.query("update linkedin_invitations set email='owner@example.org' where id=$1",[pid]);
  await db.exec("set role lef_campaign_runtime");
  const preview = await rpcApi("audience",search);
  assert.equal(preview.matches.length,1);
  assert.equal(preview.matches[0].status,"available");
  assert.equal((await rpcApi("enroll",{...search,snapshot:preview.snapshot})).added,1);
  assert.equal((await rpcApi("audience",search)).matches[0].status,"enrolled");
  await rpcApi("withdraw",{journey:independent.id,person:pid});
  const byName = await rpcApi("audience",{journey:independent.id});
  assert.equal(byName.matches[0].status,"available");
  await syncAudience();
  await syncAudience();
  assert.equal((await rpcApi("audience",search)).matches[0].status,"available");
  await db.exec("reset role");
  await db.query("delete from public.person_campaign where person_id=$1",[pid]);
  await db.exec("set role lef_campaign_runtime");
  await syncAudience();
  await syncAudience();
  assert.equal((await rpcApi("audience",search)).matches.length,0);
  await rpcApi("enroll",{journey:independent.id,person:pid,snapshot:byName.snapshot});
  await rpcApi("withdraw",{journey:independent.id,person:pid});
  await db.exec("reset role");
  await db.query("insert into public.person_campaign values($1,$2)",[pid,cid]);
  await db.exec("set role lef_campaign_runtime");
  assert.equal((await api("/api/status", {}, "")).status, 401);
  assert.equal((await api("/bridge/claim", {}, "wrong")).status, 401);
  assert.equal((await (await api("/api/status", {})).json()).members.length, 1);
  assert.equal(
    (
      await api("/api/configure", {
        campaign: jid, name:"Test",
        brief: "Approved event follow-up",
        emailMax: 1,
        whatsappMax: 1,
        days: 1,
      })
    ).status,
    200,
  );
  assert.equal(
    (await api("/api/active", { journey: jid, active: true })).status,
    200,
  );
  assert.equal(
    (
      await api("/api/member", {
        journey: jid,
        person: pid,
      })
    ).status,
    200,
  );
  await db.exec(
    "update lef_journey.touch set claimed=now()-interval '3 days',sent=now()-interval '3 days'",
  );
  await db.query("insert into lef_journey.touch(journey,person,channel,destination,subject,body,reason,due)values($1,$2,'email','owner@example.org','Test','Test','Test',now())", [jid,pid]);
  assert.equal(await claim("email"), null);
  assert.equal((await q("select state from lef_journey.touch where reason='Test'")).state, "cancelled");
  await db.query(
    "insert into lef_journey.touch(journey,person,channel,destination,subject,body,reason,due)values($1,$2,'whatsapp','+5511999999999','','Hello','Requested',now())",
    [jid, pid],
  );
  const pacing = {
    START_HOUR: 0,
    END_HOUR: 24,
    DAILY_LIMIT: 40,
    EMAIL_LIMIT: 12,
    WHATSAPP_LIMIT: 0,
    MIN_GAP_MINUTES: 12,
  };
  const weekends = await api("/api/pacing", { ...pacing, WHATSAPP_LIMIT:8, SEND_DAYS: ["Sat","Sun"] });
  assert.equal((await weekends.json()).recalculated, 1);
  const whenQueued = await q("select due,earliest_send from lef_journey.touch where state='queued'");
  assert.ok(whenQueued.earliest_send);
  assert.ok(workTime(whenQueued.due, limits({ ...process.env, ...pacing, SEND_DAYS: ["Sat","Sun"] })));
  assert.equal((await api("/api/pacing", { ...pacing, SEND_DAYS: ["Mon","Tue","Wed","Thu","Fri"] })).status, 200);
  // Make the rescheduled fixture eligible for the subsequent delivery test.
  await db.exec("update lef_journey.touch set due=now() where state='queued'");
  assert.equal(
    await (await api("/bridge/claim", {}, "fixture-bridge")).json(),
    null,
  );
  assert.equal(
    (await api("/api/pacing", { ...pacing, WHATSAPP_LIMIT: 8 })).status,
    200,
  );
  await db.query("insert into lef_journey.touch(journey,person,channel,destination,subject,body,reason,due)values($1,$2,'whatsapp','+5511999999999','','Hello','Requested',now())",[jid,pid]);
  const wa = await (await api("/bridge/claim", {}, "fixture-bridge")).json();
  assert.ok(wa?.id);
  assert.equal(
    await (await api("/bridge/verify", { id: wa.id }, "fixture-bridge")).json(),
    true,
  );
  assert.equal(
    (
      await api(
        "/bridge/result",
        { id: wa.id, provider: "wa-ack" },
        "fixture-bridge",
      )
    ).status,
    200,
  );
  assert.equal(
    (await q("select state from lef_journey.member where withdrawn_at is null")).state,
    "stopped",
  );
  assert.equal(
    (
      await api(
        "/bridge/result",
        { id: wa.id, provider: "wa-ack" },
        "fixture-bridge",
      )
    ).status,
    200,
  );
  assert.equal((await q("select count(note_id)::int n from note")).n, 3);
  await db.exec("reset role");
  await db.exec(`insert into public.crm_email_events(event_id,message_id,event_type,occurred_at)
    select events.id,m.id,'email.opened',events.at::timestamptz from public.crm_email_messages m
    cross join (values ('second','2026-11-26T14:00Z'),('first','2026-11-26T11:00Z'),
                       ('second','2026-11-26T14:00Z')) events(id,at)
    where m.provider_id='provider-id' on conflict do nothing`);
  await db.exec(`insert into public.crm_email_events(event_id,message_id,event_type,occurred_at)
    select events.id,m.id,'email.clicked',events.at::timestamptz from public.crm_email_messages m
    cross join (values ('click2','2026-11-26T15:00Z'),('click1','2026-11-26T12:00Z'),
                       ('click2','2026-11-26T15:00Z')) events(id,at)
    where m.provider_id='provider-id' on conflict do nothing`);
  await db.exec("set role lef_campaign_runtime");
  const entries = (await (await api("/api/status",{})).json()).members[0].timeline;
  assert.equal(entries[0].click_count, 2);
  assert.equal(new Date(entries[0].last_clicked_at).toISOString(), "2026-11-26T15:00:00.000Z");
  assert.equal(entries[0].open_count, 2);
  assert.equal(new Date(entries[0].last_opened_at).toISOString(), "2026-11-26T14:00:00.000Z");
  assert.deepEqual(entries.map(e => [e.channel,e.state]), [["email","sent"],["whatsapp","sent"]]);
  for (const entry of entries) {
    const note = (await db.query("select note_description from note where main_person_id=$1 and notes_type=$2", [pid,entry.channel])).rows[0];
    assert.ok(note.note_description.includes(entry.body));
  }
  await db.query("insert into lef_journey.touch(journey,person,channel,destination,subject,body,reason,due) values($1,$2,'email','owner@example.org','Draft','Draft','Test',now())",[jid,pid]);
  const rpc = (reason) => db.query("select public.crm_contact_campaign_exclusion($1,$2) value",[pid,reason]);
  await db.exec("reset role; set role anon");
  await assert.rejects(rpc(null),/permission denied/);
  await db.exec("reset role; set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[cid]);
  await assert.rejects(rpc("Wrong owner"),/Contact unavailable/);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[oid]);
  const outreach = async value => (await db.query('select public.crm_automatic_outreach($1,$2) value',[pid,value])).rows[0].value;
  assert.equal((await outreach(null)).enabled,true);
  assert.equal((await outreach(false)).enabled,false);
  assert.equal((await outreach(true)).enabled,true);
  assert.equal((await rpc(null)).rows[0].value.reason,null);
  assert.equal((await rpc("Personal relationship")).rows[0].value.reason,"Personal relationship");
  assert.equal((await rpc("Retry")).rows[0].value.reason,"Personal relationship");
  assert.equal((await outreach(true)).enabled,false); // Ambiguous legacy free-text exclusion stays protected.
  await db.exec("reset role; set role lef_campaign_runtime");
  assert.equal((await q("select count(*)::int n from lef_journey.touch where state='queued'")).n,0);
  assert.equal((await (await api("/api/status",{})).json()).members[0].exclusion,"Personal relationship");
  assert.equal(
    (await q("select reason from lef_journey.exclusion")).reason,
    "Personal relationship",
  );
  await locked((c) =>
    inbound(
      c,
      "email",
      "reply",
      "owner@example.org",
      "duplicate",
      new realDate(),
    ),
  );
  assert.equal(
    (await q("select count(*)::int n from lef_journey.inbound")).n,
    1,
  );
  await locked((c) => finish(c, touch.id, "provider-id", "email"));
  assert.equal((await q("select count(note_id)::int n from note")).n, 3);
  await db.exec("reset role");
  await db.query("update lef_journey.exclusion set crm_pause=true where owner_id=$1 and person=$2",[oid,pid]);
  await db.query("insert into crm_email_suppressions(owner_user_id,email,reason) select uuid,lower(trim(email)),'complaint' from linkedin_invitations where id=$1 on conflict do nothing",[pid]);
  const blocked=(await db.query("select reason,crm_pause from lef_journey.exclusion where person=$1",[pid])).rows[0];
  assert.equal(blocked.reason,"Denúncia de spam");
  assert.equal(blocked.crm_pause,false);
  // Exercise the website routes against the same migration and final-release predicate as delivery.
  const { receiveInquiry, confirmation } = await import("../website-inquiry.js");
  const {createHash}=await import("node:crypto");
  await db.query("insert into lef_journey.website_key values($1,'ServiceFlow',$2)",[oid,createHash("sha256").update("fixture-form").digest("hex")]);
  const {verificationMail}=await import("../../supabase/functions/lef-website-verification/mail.mjs");
  const address="renew@example.org", person=crypto.randomUUID();
  await db.query("insert into linkedin_invitations(id,uuid,email) values($1,$2,$3)",[person,oid,address]);
  const restrict = reason=>db.query("insert into crm_email_suppressions(owner_user_id,email,reason) values($1,$2,$3) on conflict do nothing",[oid,address,reason]);
  const setBrand = brand=>db.query("update lef_journey.campaign set email_brand=$1 where id=$2",[brand,jid]);
  const permitted = async ()=> (await db.query("select lef_journey.email_available($1,$2,$3) ok",[jid,person,address])).rows[0].ok;
  await setBrand("ServiceFlow");
  await restrict("unsubscribe");
  const asRuntime = async fn => {
    await db.exec("set role lef_campaign_runtime");
    try { return await fn(); } finally { await db.exec("reset role"); }
  };
  const submit = b=>asRuntime(()=>receiveInquiry("serviceflow","fixture-form",b));
  const inquiry = {id:crypto.randomUUID(),fields:{email:" Renew@Example.org ",message:"Demo"},form:"demo-pt-br",optIn:false};
  // Prepare a dispatch fixture so the final service ticket can be checked without a network send.
  await db.query("update lef_journey.campaign set active=true,authorized_at=now() where id=$1",[jid]);
  await db.query("update lef_journey.mail_cursor set synced=now() where owner_id=$1",[oid]);
  await db.query("insert into lef_journey.member(journey,person) values($1,$2)",[jid,person]);
  const dispatchId=crypto.randomUUID();
  const prepared = (await db.query(`insert into crm_email_messages(owner_user_id,contact_id,message_key,recipient,from_address,reply_to,subject,body_text,state)
    values($1,$2,$3,$4,'me@example.org','me@example.org','Fixture','Fixture','sending') returning id`,
    [oid,person,"journey/"+dispatchId,address])).rows[0].id;
  await db.query(`insert into lef_journey.touch(id,journey,person,channel,destination,subject,body,reason,due,state,claimed,email_id)
    values($1,$2,$3,'email',$4,'Fixture','Fixture','Test',now(),'dispatching',now(),$5)`,[dispatchId,jid,person,address,prepared]);
  const release = async () => {
    const ticket=crypto.randomUUID();
    await db.query("insert into lef_journey.mail_ticket(ticket,operation,argument) values($1,'send',$2)",[ticket,prepared]);
    return (await db.query("select public.consume_campaign_mail_ticket($1) value",[ticket])).rows[0].value?.message?.id;
  };
  const links=[];
  const oldFetch=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{
    assert.ok(url.endsWith("/lef-website-verification"));
    await db.exec("reset role; set role service_role");
    const consume=async()=>(await db.query("select public.consume_website_verification_ticket($1) job",[options.headers["x-verification-ticket"]])).rows[0].job;
    const mail=verificationMail(await consume());
    assert.equal(await consume(),null);
    await db.exec("reset role; set role lef_campaign_runtime");
    assert.deepEqual(mail.to,[address]);
    links.push(new URL(mail.text.split("\n").at(-1)).pathname);
    return Response.json({id:"fixture"});
  };
  const visit = async (method,path)=>{
    let status=200;
    await asRuntime(()=>confirmation({method},{setHeader(){},writeHead(code){status=code;},end(){}},path));
    return status;
  };
  try {
    assert.equal((await submit(inquiry))[1].routing,"history");
    assert.equal((await submit(inquiry))[1].routing,"history");
    assert.equal((await db.query("select count(*)::int n from note where main_person_id=$1",[person])).rows[0].n,1);
    assert.equal(links.length,0);
    await db.exec("update lef_journey.touch set state='cancelled' where state='queued'");
    await db.query("update lef_journey.touch set state='queued' where id=$1",[dispatchId]);
    await sendEmail();
    assert.equal((await db.query("select state from lef_journey.touch where id=$1",[dispatchId])).rows[0].state,"cancelled");
    assert.equal(links.length,0);
    await db.query("update lef_journey.touch set state='dispatching' where id=$1",[dispatchId]);
    assert.equal(await release(),undefined);
    assert.equal(await permitted(),false);
    const optIn={...inquiry,id:crypto.randomUUID(),optIn:true};
    await submit(optIn); await submit(optIn);
    assert.equal(links.length,1);
    assert.equal(await visit("GET",links[0]),200);
    assert.equal(await permitted(),false);
    assert.equal(await visit("POST",links[0]),200);
    assert.equal(await permitted(),true);
    assert.equal(await release(),prepared);
    const evidence=async()=> (await db.query("select * from lef_journey.website_inquiry where id=$1",[optIn.id])).rows[0];
    const confirmed=await evidence();
    assert.equal(confirmed.email,address);
    assert.equal(confirmed.wording,"Quero receber por e-mail novidades e convites da ServiceFlow.");
    assert.equal(confirmed.form,inquiry.form);
    assert.ok(+confirmed.confirmed_at>=+confirmed.submitted_at);
    await visit("POST",links[0]);
    assert.equal(+(await evidence()).confirmed_at,+confirmed.confirmed_at);
    await setBrand("LEF Brasil"); assert.equal(await permitted(),false);
    assert.equal(await release(),undefined);
    await setBrand("ServiceFlow");
    assert.equal((await db.query("select reason from lef_journey.exclusion where person=$1",[person])).rows[0].reason,"Descadastro solicitado");
    for (const reason of ["manual","complaint","bounce"]) {
      await db.exec("begin");
      await restrict(reason);
      assert.equal(await permitted(),false,reason);
      assert.equal(await release(),undefined,reason);
      await db.exec("rollback");
    }
    await db.exec("begin");
    await db.query("select set_config('request.jwt.claim.sub',$1,true)",[oid]);
    await db.query("select public.crm_automatic_outreach($1,false)",[person]);
    assert.equal(await permitted(),false,"person-wide pause");
    await db.exec("rollback");
    await submit({...optIn,id:crypto.randomUUID()});
    const pending=links.at(-1);
    await restrict("unsubscribe");
    assert.equal(await visit("POST",pending),410);
    assert.equal(await visit("POST",links[0]),410);
    assert.equal(await permitted(),false);
    assert.equal(await release(),undefined);
    const newInput={...inquiry,id:crypto.randomUUID(),fields:{email:"new@example.org"}};
    const [,lead]=await submit(newInput);
    assert.equal(lead.routing,"lead");
    assert.equal((await submit(newInput))[0],409);
    await submit({id:lead.id,receipt:lead.receipt});
    assert.equal((await submit(newInput))[1].routing,"history");
    await db.query("insert into linkedin_invitations(id,uuid,email) values(gen_random_uuid(),$1,$2)",[oid,address]);
    assert.equal((await submit({...inquiry,id:crypto.randomUUID()}))[1].routing,"review");
  } finally {globalThis.fetch=oldFetch;}
});
