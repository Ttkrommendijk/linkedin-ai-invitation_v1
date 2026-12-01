import {
  createHash,
  randomUUID,
} from "node:crypto";
import { locked, one, rows, owner, required } from "./db.js";

const brands = new Map([
  ["lef", "LEF Brasil"],
  ["serviceflow", "ServiceFlow"],
]);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export async function receiveInquiry(site, key, input) {
  const brand = brands.get(site);
  if (!brand || !key) return [403, {}];
  const keyHash=createHash("sha256").update(key).digest("hex");
  if (!await locked(db=>one(db,"select 1 from lef_journey.website_key where owner_id=$1 and brand=$2 and key_hash=$3",[owner(),brand,keyHash]))) return [403,{}];
  if (input.receipt) {
    if (!uuid.test(input.id) || !uuid.test(input.receipt)) return [400, {}];
    const ack = await locked((db) =>
      one(
        db,
        `update lef_journey.website_inquiry set notified_at=coalesce(notified_at,now())
      where owner_id=$1 and brand=$2 and id=$3 and notification_claim=$4 returning id`,
        [owner(), brand, input.id, input.receipt],
      ),
    );
    return [ack ? 200 : 409, {}];
  }
  // Forms cached before rollout have no request ID or marketing checkbox.
  const id = input.id ?? randomUUID();
  if (
    !uuid.test(id) ||
    typeof input.form !== "string" ||
    input.form.length > 100 ||
    typeof input.fields?.email !== "string" ||
    typeof input.optIn !== "boolean"
  )
    return [400, {}];
  const email = input.fields.email.trim().toLowerCase();
  const wording = input.optIn
    ? "Quero receber por e-mail novidades e convites da " + brand + "."
    : null;
  const item = await locked(async (db) => {
    const args = [owner(), brand, id];
    // Cached and native forms lack a browser request ID. Coalesce identical retries
    // within the websites' ten-minute submission window while holding the owner lock.
    if (!input.id) {
      const prior = await one(
        db,
        `select * from lef_journey.website_inquiry where owner_id=$1 and brand=$2
        and email=$3 and form=$4 and payload=$5::jsonb and wording is not distinct from $6
        and submitted_at>now()-interval '10 minutes' order by submission_order desc limit 1`,
        [
          owner(),
          brand,
          email,
          input.form,
          JSON.stringify(input.fields),
          wording,
        ],
      );
      if (prior) return prior;
    }
    const existing = await one(
      db,
      `select *, payload=$4::jsonb and form=$5 and wording is not distinct from $6 as same
      from lef_journey.website_inquiry where owner_id=$1 and brand=$2 and id=$3`,
      [...args, JSON.stringify(input.fields), input.form, wording],
    );
    if (existing) {
      if (!existing.same)
        throw Error("Submission ID reused for different inquiry");
      return existing;
    }
    const matches = await rows(
      db,
      `select id from public.linkedin_invitations where uuid=$1
      and lower(trim(email))=$2 order by id limit 2`,
      [owner(), email],
    );
    const routing = ["lead", "history", "review"][matches.length];
    const person = routing === "history" ? matches[0].id : null;
    const inquiry = await one(
      db,
      `insert into lef_journey.website_inquiry(owner_id,brand,id,email,form,wording,payload,routing,person)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
      [
        ...args,
        email,
        input.form,
        wording,
        JSON.stringify(input.fields),
        routing,
        person,
      ],
    );
    if (person)
      await db.query(
        `insert into public.note(creator,main_person_id,note_title,note_description,notes_type,date,status,archived)
      values($1,$2,$3,$4,'note',now(),'ready',false)`,
        [
          owner(),
          person,
          brand + " / " + input.form,
          Object.entries(input.fields)
            .filter(([, v]) => v)
            .map(([k, v]) => k + ": " + v)
            .join("\n"),
        ],
      );
    return inquiry;
  });
  if (item.wording && !item.verification_sent) await deliverVerification(item);
  if (item.routing === "history" || item.notified_at)
    return [200, { routing: "history" }];
  const args = [owner(), brand, item.id];
  const claim = await locked((db) =>
    one(
      db,
      `update lef_journey.website_inquiry set notification_claim=gen_random_uuid()
    where owner_id=$1 and brand=$2 and id=$3 and notification_claim is null returning notification_claim`,
      args,
    ),
  );
  // An uncertain Graph/SMTP submission stays in the intake ledger for reconciliation.
  if (!claim) return [409, {}];
  return [
    200,
    { routing: item.routing, id: item.id, receipt: claim.notification_claim },
  ];
}
async function deliverVerification(item) {
  const { id, brand } = item;
  const args = [owner(), brand, id];
  const claim = await locked((db) =>
    one(
      db,
      `update lef_journey.website_inquiry i set verification_ticket=gen_random_uuid(), verification_attempt=clock_timestamp()
    where owner_id=$1 and brand=$2 and id=$3 and not verification_sent and confirmed_at is null
    and submitted_at>now()-interval '24 hours' and (verification_attempt is null or verification_attempt<now()-interval '5 minutes')
    and not exists(select from lef_journey.email_restriction_event r where r.owner_id=i.owner_id and r.email=i.email
      and r.reason='unsubscribe' and r.event_order>=i.submission_order) returning verification_ticket`,
      args,
    ),
  );
  if (!claim) return;
  try {
    const response = await fetch(required("SUPABASE_URL") + "/functions/v1/lef-website-verification", {
      method: "POST",
      headers: {"x-verification-ticket": claim.verification_ticket},
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error("Verification delivery unavailable");
    await locked((db) =>
      db.query(
        "update lef_journey.website_inquiry set verification_sent=true where owner_id=$1 and brand=$2 and id=$3",
        args,
      ),
    );
  } catch {
    console.error("Website verification pending retry", id);
  }
}

export async function retryVerifications() {
  const pending = await locked((db) =>
    rows(
      db,
      `select id,email,brand from lef_journey.website_inquiry i where owner_id=$1
    and wording is not null and confirmed_at is null and not verification_sent and submitted_at>now()-interval '24 hours'
    and (verification_attempt is null or verification_attempt<now()-interval '5 minutes')
    and not exists(select from lef_journey.email_restriction_event r where r.owner_id=i.owner_id and r.email=i.email
      and r.reason='unsubscribe' and r.event_order>=i.submission_order)
    order by verification_attempt nulls first,submitted_at limit 20`,
      [owner()],
    ),
  );
  for (const item of pending) await deliverVerification(item);
}
export async function confirmation(req, res, path) {
  const [, , site, id, token, ...rest] = path.split("/");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (
    rest.length ||
    !brands.has(site) ||
    !uuid.test(id) ||
    !/^[0-9a-f]{64}$/.test(token)
  ) {
    res.writeHead(404);
    return res.end("Link inválido.");
  }
  if (req.method === "GET")
    return res.end(
      '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Confirmar cadastro</title><form method="post">Receber novidades e convites da ' +
        brands.get(site) +
        " por e-mail? <button>Confirmar</button></form></html>",
    );
  if (req.method !== "POST") {
    res.writeHead(405);
    return res.end();
  }
  const ok = await locked(async (db) => {
    const args = [owner(), brands.get(site), id, token];
    const row = await one(
      db,
      `update lef_journey.website_inquiry i set confirmed_at=coalesce(confirmed_at,clock_timestamp())
      where owner_id=$1 and brand=$2 and id=$3 and confirm_token=$4 and wording is not null
      and (confirmed_at is not null or submitted_at>now()-interval '24 hours')
      and not exists(select from lef_journey.email_restriction_event r where r.owner_id=i.owner_id and r.email=i.email
        and r.reason='unsubscribe' and r.event_order>=i.submission_order) returning id`,
      args,
    );
    return !!row;
  });
  if (!ok) res.writeHead(410);
  res.end(
    ok
      ? "Cadastro confirmado."
      : "Este link expirou. Solicite uma nova confirmação pelo formulário.",
  );
}
