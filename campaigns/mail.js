import { required, owner, locked, one } from "./db.js";
import { campaignMail } from "./mail-service.js";
import { accessToken } from "./mail-auth.js";
import { inbound, finish, claim, belowAttemptLimitSQL } from "./journey.js";
import { renderEmail } from "../supabase/functions/lef-crm-mcp/email.mjs";

import { gmailAddressSQL } from "./policy.js";

export async function syncInbox() {
  const access_token = process.env.MAIL_TOKEN_KEY ? await accessToken() : null;
  const base =
    "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta";
  const initialUrl = (since) =>
    base +
    "?" +
    new URLSearchParams({
      $select: "id,from,receivedDateTime,bodyPreview",
      $filter: "receivedDateTime ge " + new Date(since).toISOString(),
    });
  let cursor = await locked((db) =>
    one(
      db,
      "select url,synced from lef_journey.mail_cursor where owner_id=$1",
      [owner()],
    ),
  );
  let recoveryUrl;
  for (let page = 0; page < 15; page++) {
    const url =
      recoveryUrl || cursor?.url || initialUrl(Date.now() - 7 * 86400000);
    if (new URL(url).origin !== "https://graph.microsoft.com")
      throw Error("Invalid Graph cursor");
    const r = access_token ? await fetch(url, {
      headers: {
        Authorization: "Bearer " + access_token,
        Prefer: "odata.maxpagesize=50",
      },
      signal: AbortSignal.timeout(15000),
    }) : await campaignMail("inbox", url);
    if (r.status === 410 && !recoveryUrl) {
      // Re-read the missed interval and deduplicate against stored message IDs.
      const first = await locked((db) =>
        one(db, "select min(enrolled) first from lef_journey.member"),
      );
      recoveryUrl = initialUrl(
        cursor?.synced || first?.first || Date.now() - 7 * 86400000,
      );
      await locked((db) =>
        db.query(
          "update lef_journey.mail_cursor set synced=null where owner_id=$1 and url=$2",
          [owner(), cursor.url],
        ),
      );
      continue;
    }
    if (!r.ok) throw Error("Inbox delta HTTP " + r.status);
    recoveryUrl = undefined;
    const data = await r.json(),
      next = data["@odata.nextLink"],
      checkpoint = next || data["@odata.deltaLink"];
    if (!checkpoint) throw Error("Missing Graph checkpoint");
    const saved = await locked(async (db) => {
      const latest = await one(
        db,
        "select url,synced from lef_journey.mail_cursor where owner_id=$1",
        [owner()],
      );
      if (latest?.url !== cursor?.url) return false;
      for (const msg of data.value) {
        const address = msg.from?.emailAddress?.address?.trim().toLowerCase();
        if (address && msg.id && msg.receivedDateTime)
          await inbound(
            db,
            "email",
            msg.id,
            address,
            msg.bodyPreview || "Email reply",
            msg.receivedDateTime,
          );
      }
      await db.query(
        `insert into lef_journey.mail_cursor values($1,$2,case when $3 then null else now() end)
        on conflict(owner_id) do update set url=excluded.url,synced=excluded.synced`,
        [owner(), checkpoint, !!next],
      );
      return true;
    });
    if (!saved || !next) return;
    cursor = { url: next };
  }
}
export async function sendEmail() {
  const key = process.env.RESEND_API_KEY,
    publicUrl = required("SUPABASE_URL") + "/functions/v1/lef-crm-email-events";
  const touch = await claim("email");
  if (!touch) return;
  const message = await locked(async (db) => {
    const row = await one(
      db,
      `insert into public.crm_email_messages(owner_user_id,contact_id,campaign_id,message_key,recipient,from_address,reply_to,subject,body_text,state,approved_at,attempted_at)
      select j.owner_id,t.person,null,'journey/'||t.id,t.destination,s.from_address,s.reply_to,t.subject,t.body_text,'sending',now(),now()
      from (select *,body as body_text from lef_journey.touch) t join lef_journey.campaign j on j.id=t.journey
      join lef_journey.member m on m.journey=j.id and m.person=t.person
      join lef_journey.sender s on s.owner_user_id=j.owner_id and s.enabled and s.webhook_ready and ($3::text is null or lower(trim(s.reply_to))=$3)
      join public.linkedin_invitations p on p.id=t.person and p.uuid=j.owner_id and p.archived=false and lower(trim(p.email))=t.destination and not (${gmailAddressSQL})
      where t.id=$1 and j.owner_id=$2 and j.active and j.authorized_at is not null and m.state='active'
      and t.planner_revision=j.planner_revision
      and m.withdrawn_at is null and ${belowAttemptLimitSQL} and t.state='dispatching'
      and lef_journey.email_available(j.id,t.person,t.destination)
      returning *`,
      [touch.id, owner(), process.env.GRAPH_MAILBOX?.trim().toLowerCase() ?? null],
    );
    if (!row) {
      await db.query(
        "update lef_journey.touch set state='cancelled' where id=$1",
        [touch.id],
      );
      return;
    }
    await db.query("update lef_journey.touch set email_id=$2 where id=$1", [
      touch.id,
      row.id,
    ]);
    return row;
  });
  if (!message) return;
  let provider;
  try {
    const r = key ? await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
        "Idempotency-Key": "crm-email/" + message.id,
      },
      body: JSON.stringify(renderEmail(message, publicUrl)),
      signal: AbortSignal.timeout(15000),
    }) : await campaignMail("send", message.id);
    if (r.ok) provider = (await r.json()).id;
  } finally {
    await locked(async (db) => {
      if (provider) {
        await db.query(
          "update public.crm_email_messages set provider_id=$2,state='accepted',accepted_at=now() where id=$1",
          [message.id, provider],
        );
        await finish(db, touch.id, provider, "email");
      } else {
        await db.query(
          "update public.crm_email_messages set state='uncertain' where id=$1",
          [message.id],
        );
        await db.query(
          "update lef_journey.touch set state='uncertain' where id=$1",
          [touch.id],
        );
      }
    });
  }
}
