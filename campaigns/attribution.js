import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import pg from "pg";
import { one, rows } from "./db.js";
import { attributionMedia as media } from "./public/attribution-options.js";

export const attributionPath = "/api/attribution/v1/";
export const resolvePath = "/internal/attribution/v1/resolve";

const codes = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
const slug = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const websiteSections = new Set([
  "", "blog", "servicos", "sobre", "esm", "como-trabalhamos", "contato",
  "diagnostico-de-maturidade", "governanca-de-ia", "servicos-tecnicos",
]);

export class AttributionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function requireValue(valid, message) {
  if (!valid) throw new AttributionError(400, message);
}
function field(input, max, label, optional = false) {
  if (optional && (input === undefined || input === null || input === "")) return "";
  requireValue(typeof input === "string", label + " inválido.");
  const value = input.trim();
  requireValue(value.length > 0 && value.length <= max, label + " inválido.");
  return value;
}
function utm(input, label) {
  const value = field(input, 120, label);
  requireValue(slug.test(value), label + " deve usar letras minúsculas, números e sublinhados.");
  return value;
}
function id(value) {
  requireValue(typeof value === "string" && uuid.test(value), "Identificador inválido.");
  return value;
}
function expiry(value) {
  if (value === undefined || value === null || value === "") return null;
  requireValue(typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) &&
    /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value)), "Data de expiração inválida.");
  return new Date(value).toISOString();
}
function missing(value) {
  if (!value) throw new AttributionError(404, "Registro não encontrado.");
  return value;
}

function publicDestination(input) {
  const value = field(input, 1800, "Destino");
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new AttributionError(400, "Informe uma URL HTTPS válida.");
  }
  const pathname = url.pathname.toLowerCase();
  const section = pathname.split("/")[1];
  const approvedHostAndPath = (url.hostname === "lef.tec.br" && websiteSections.has(section)) ||
    (url.hostname === "academy.lef.tec.br" && (section === "" || section === "areas"));
  requireValue(
    /^https:\/\/[^/\\?#]+(?:[/?#]|$)/i.test(value) && !/[\u0000-\u0020\\]/.test(value) &&
    url.protocol === "https:" && !url.port && !url.username && !url.password && approvedHostAndPath &&
    /^(?:\/[a-z0-9-]+)*\/?$/i.test(url.pathname) && !pathname.split("/").includes("go"),
    "Use uma página pública autorizada da LEF ou da Academy."
  );
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_(source|medium|campaign|content|term)$/i.test(key)) url.searchParams.delete(key);
  }
  return url.toString();
}

export function destinationWithAttribution(link) {
  const url = new URL(publicDestination(link.destination));
  for (const name of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"]) {
    if (link[name]) url.searchParams.set(name, link[name]);
  }
  return url.toString();
}

function origin() {
  const url = new URL(process.env.ATTRIBUTION_PUBLIC_ORIGIN || "https://lef.tec.br");
  const loopback = url.protocol === "http:" && url.hostname === "127.0.0.1";
  if ((url.origin !== "https://lef.tec.br" && !loopback) || url.href !== url.origin + "/") {
    throw new Error("Invalid attribution public origin");
  }
  return url.origin;
}

async function transaction(pool, owner, action) {
  const db = await pool.connect();
  try {
    await db.query("begin");
    await db.query("select set_config('lef_attribution.owner_id',$1,true)", [owner]);
    const result = await action(db);
    await db.query("commit");
    return result;
  } catch (error) {
    await db.query("rollback").catch(() => {});
    if (error.code === "23505") {
      throw new AttributionError(409, "O código, identificador UTM ou campanha já está em uso.");
    }
    throw error;
  } finally {
    db.release();
  }
}
async function audit(db, owner, action, details, link = null) {
  await db.query(
    "insert into lef_attribution.audit_event(owner_id,link_id,action,details) values($1,$2,$3,$4)",
    [owner, link, action, details]
  );
}

async function createCampaign(db, owner, input) {
  const campaign = await one(db, "insert into lef_attribution.campaign(owner_id,name,slug,objective) values($1,$2,$3,$4) returning *", [
    owner, field(input.name, 160, "Nome da campanha"), utm(input.slug, "UTM campaign"),
    field(input.objective, 1000, "Objetivo", true),
  ]);
  await audit(db, owner, "campaign_created", { campaign_id: campaign.id });
  return campaign;
}
async function createPublication(db, owner, campaign, input) {
  const channel = field(input.channel, 40, "Canal");
  requireValue(Object.hasOwn(media, channel), "Canal inválido.");
  requireValue(["personal", "corporate"].includes(input.profile_type), "Tipo de perfil inválido.");
  requireValue(["manual", "scheduled"].includes(input.method), "Método de publicação inválido.");
  const publication = await one(db, "insert into lef_attribution.publication(owner_id,campaign_id,label,channel,profile_type,profile_label,format,method,topic) values($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *", [
    owner, campaign, field(input.label, 160, "Publicação"), channel, input.profile_type,
    field(input.profile_label, 160, "Nome do perfil"), field(input.format, 80, "Formato"),
    input.method, field(input.topic, 160, "Tema", true),
  ]);
  await audit(db, owner, "publication_created", { publication_id: publication.id });
  return publication;
}

const detailsSql = "select l.*,c.name as campaign_name,c.slug as utm_campaign,p.label as publication_label," +
  "p.profile_label,p.profile_type,p.channel,p.format,p.method,p.topic,r.destination," +
  "(select count(*)::int from lef_attribution.access_event a where a.owner_id=l.owner_id and a.link_id=l.id " +
  "and a.occurred_at >= now()-interval '90 days') as accesses " +
  "from lef_attribution.short_link l join lef_attribution.campaign c on (c.owner_id,c.id)=(l.owner_id,l.campaign_id) " +
  "join lef_attribution.publication p on (p.owner_id,p.campaign_id,p.id)=(l.owner_id,l.campaign_id,l.publication_id) " +
  "join lef_attribution.link_revision r on (r.owner_id,r.link_id,r.revision)=(l.owner_id,l.id,l.revision) ";

function withUrl(link) {
  const { owner_id, ...result } = link;
  return { ...result, short_url: origin() + "/go/" + link.code };
}
async function readLink(db, owner, linkId) {
  return withUrl(missing(await one(db, detailsSql + "where l.owner_id=$1 and l.id=$2", [owner, linkId])));
}
async function createLink(db, owner, input) {
  let campaignId;
  let publication;
  if (input.publication_id) {
    publication = missing(await one(db, "select * from lef_attribution.publication where owner_id=$1 and id=$2", [owner, id(input.publication_id)]));
    campaignId = publication.campaign_id;
  } else {
    campaignId = input.campaign_id ? id(input.campaign_id) : (await createCampaign(db, owner, input.campaign ?? {})).id;
    missing(await one(db, "select id from lef_attribution.campaign where owner_id=$1 and id=$2", [owner, campaignId]));
    publication = await createPublication(db, owner, campaignId, input.publication ?? {});
  }
  const destination = publicDestination(input.destination_url);
  const source = input.utm_source ?? publication.channel;
  requireValue(typeof source === "string" && Object.hasOwn(media, source), "UTM source ou medium inválido.");
  const medium = input.utm_medium ?? media[source][0];
  requireValue(media[source].includes(medium), "UTM source ou medium inválido.");
  const content = utm(input.utm_content, "UTM content");
  const term = input.utm_term ? utm(input.utm_term, "UTM term") : null;
  const expires = expiry(input.expires_at);
  const custom = field(input.code, 32, "Código", true).toLowerCase();
  requireValue(!custom || codes.test(custom), "Use de 3 a 32 letras, números ou hífens, sem hífen nas pontas.");
  const name = input.display_name == null ? null : field(input.display_name, 160, "Nome do link");
  const insert = "insert into lef_attribution.short_link(owner_id,campaign_id,publication_id,code,utm_source,utm_medium,utm_content,utm_term,expires_at,display_name) " +
    "values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (code) do nothing returning id";
  let link;
  for (let attempt = 0; !link && attempt < (custom ? 1 : 5); attempt++) {
    const code = custom || randomBytes(4).toString("hex");
    link = await one(db, insert, [owner, campaignId, publication.id, code, source, medium, content, term, expires, name]);
  }
  if (!link) throw new AttributionError(409, "Esse código já está reservado.");
  await db.query("insert into lef_attribution.link_revision(owner_id,link_id,revision,destination) values($1,$2,1,$3)", [owner, link.id, destination]);
  await audit(db, owner, "link_created", { revision: 1 }, link.id);
  return readLink(db, owner, link.id);
}
async function updateLink(db, owner, linkId, input) {
  requireValue(Number.isInteger(input.version) && input.version > 0, "Informe a versão atual do link.");
  const link = missing(await one(db, "select * from lef_attribution.short_link where owner_id=$1 and id=$2 for update", [owner, linkId]));
  if (link.version !== input.version) throw new AttributionError(409, "O link mudou. Atualize a página e tente novamente.");
  const name = Object.hasOwn(input, "display_name") ? field(input.display_name, 160, "Nome do link") : link.display_name;
  const active = Object.hasOwn(input, "active") ? input.active : link.active;
  requireValue(typeof active === "boolean", "Status inválido.");
  const expires = Object.hasOwn(input, "expires_at") ? expiry(input.expires_at) : link.expires_at;
  const destination = Object.hasOwn(input, "destination_url") ? publicDestination(input.destination_url) : null;
  let revision = link.revision;
  if (destination) {
    const current = await readLink(db, owner, linkId);
    if (current.destination !== destination) {
      revision++;
      await db.query("insert into lef_attribution.link_revision(owner_id,link_id,revision,destination) values($1,$2,$3,$4)", [owner, linkId, revision, destination]);
    }
  }
  const expiryChanged = expires === null || link.expires_at === null
    ? expires !== link.expires_at
    : Date.parse(expires) !== Date.parse(link.expires_at);
  if (name !== link.display_name || active !== link.active || expiryChanged || revision !== link.revision) {
    await db.query("update lef_attribution.short_link set active=$3,expires_at=$4,revision=$5,display_name=$6,version=version+1 where owner_id=$1 and id=$2", [owner, linkId, active, expires, revision, name]);
    await audit(db, owner, "link_updated", {
      before: { display_name: link.display_name, active: link.active, expires_at: link.expires_at, revision: link.revision },
      after: { display_name: name, active, expires_at: expires, revision },
    }, linkId);
  }
  return readLink(db, owner, linkId);
}

async function page(db, sql, params, map = (row) => row) {
  const result = await rows(db, sql + " limit 51", params);
  return { items: result.slice(0, 50).map(map), next_cursor: result.length > 50 ? result[49].id : null };
}

export function manageAttribution(pool, owner, method, url, input) {
  requireValue(input && typeof input === "object" && !Array.isArray(input), "Dados inválidos.");
  const [resource, record, action, extra] = url.pathname.slice(attributionPath.length).split("/");
  const after = url.searchParams.has("after") ? id(url.searchParams.get("after")) : null;
  return transaction(pool, owner, async (db) => {
    if (resource === "campaigns" && !record && !action) {
      if (method === "POST") return [201, await createCampaign(db, owner, input)];
      if (method === "GET") return [200, await page(db, "select id,name,slug,objective from lef_attribution.campaign where owner_id=$1 and ($2::uuid is null or id>$2) order by id", [owner, after])];
    }
    if (resource === "publications" && !record && !action) {
      if (method === "POST") {
        const campaign = id(input.campaign_id);
        missing(await one(db, "select id from lef_attribution.campaign where owner_id=$1 and id=$2", [owner, campaign]));
        return [201, await createPublication(db, owner, campaign, input)];
      }
      if (method === "GET") {
        const campaign = url.searchParams.has("campaign") ? id(url.searchParams.get("campaign")) : null;
        return [200, await page(db, "select id,campaign_id,label,channel,profile_type,profile_label,format,method,topic from lef_attribution.publication where owner_id=$1 and ($2::uuid is null or id>$2) and ($3::uuid is null or campaign_id=$3) order by id", [owner, after, campaign])];
      }
    }
    if (resource === "links" && !extra) {
      if (!record && !action && method === "POST") return [201, await createLink(db, owner, input)];
      if (!record && !action && method === "GET") {
        const campaign = url.searchParams.has("campaign") ? id(url.searchParams.get("campaign")) : null;
        const source = url.searchParams.get("source") || null;
        const destination = url.searchParams.get("destination")?.trim() || null;
        const orders = { id: "id", newest: "created_at desc, id", oldest: "created_at, id",
          most: "accesses desc, created_at desc, id", least: "accesses, created_at desc, id" };
        const sort = url.searchParams.get("sort") || "id";
        requireValue(Object.hasOwn(orders, sort), "Ordenação inválida.");
        const sql = "with filtered as (" + detailsSql +
          "where l.owner_id=$1 and ($3::uuid is null or l.campaign_id=$3) " +
          "and ($4::text is null or l.utm_source=$4) and ($5::text is null or strpos(lower(r.destination),lower($5))>0)), " +
          "ranked as (select filtered.*,row_number() over(order by " + orders[sort] + ") as position from filtered) " +
          "select * from ranked where $2::uuid is null or position>(select position from ranked where id=$2) order by position";
        return [200, await page(db, sql, [owner, after, campaign, source, destination], ({ position, ...link }) => withUrl(link))];
      }
      if (record && !action && method === "PATCH") return [200, await updateLink(db, owner, id(record), input)];
      if (record && method === "GET") {
        const link = await readLink(db, owner, id(record));
        if (!action) return [200, link];
        if (action === "preview") return [200, { destination: destinationWithAttribution(link) }];
        if (action === "stats") return [200, { accesses: link.accesses, window_days: 90 }];
      }
    }
    throw new AttributionError(404, "Operação não encontrada.");
  });
}

let lookupPool, writerPool;
function resolverPool(write) {
  const connectionString = process.env.ATTRIBUTION_DATABASE_URL || process.env.DATABASE_URL;
  const options = new URL(connectionString).searchParams;
  if ([...options.keys()].some((key) => key.toLowerCase().startsWith("ssl"))) throw new Error("Use DB_CA_PEM for TLS");
  return new pg.Pool({
    connectionString, max: write ? 1 : 3, connectionTimeoutMillis: 350,
    statement_timeout: write ? 800 : 300,
    ssl: {
      rejectUnauthorized: true,
      ...(process.env.DB_CA_PEM ? { ca: process.env.DB_CA_PEM.replaceAll("\\n", "\n") } : {}),
    },
  }).on("error", () => console.warn("Attribution database idle connection error"));
}

async function resolverQuery(pool, sql, params) {
  if (process.env.ATTRIBUTION_DATABASE_URL) return pool.query(sql, params);
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set local role lef_attribution_resolver");
    const result = await client.query(sql, params);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const digest = (value) => createHash("sha256").update(value).digest();
let lookupCount = 0, windowEnds = 0, pendingLookups = 0, pendingWrites = 0;
const writeFailures = { saturated: 0, database: 0 };
let lastWarning = 0;
function warnWrite(reason) {
  writeFailures[reason]++;
  if (Date.now() - lastWarning > 60_000) {
    lastWarning = Date.now();
    console.warn("Attribution access write failures", { ...writeFailures });
  }
}
function recordAccess(owner, link, input) {
  if (pendingWrites >= 64) return warnWrite("saturated");
  pendingWrites++;
  const time = new Date();
  queueMicrotask(async () => {
    try {
      writerPool ??= resolverPool(true);
      await resolverQuery(writerPool,
        "insert into lef_attribution.access_event(request_id,owner_id,link_id,revision,occurred_at,signal) values($1,$2,$3,$4,$5,$6) on conflict do nothing",
        [input.request_id, owner, link.id, link.revision, time, input.signal]
      );
    } catch {
      warnWrite("database");
    } finally {
      pendingWrites--;
    }
  });
}

function validEnvelope(input) {
  return input && typeof input.code === "string" && codes.test(input.code) &&
    ["GET", "HEAD"].includes(input.method) && typeof input.request_id === "string" &&
    uuid.test(input.request_id) && ["preview", "automated", "unclassified"].includes(input.signal);
}

let signer;
function websiteSigner(pool, owner) {
  if (!signer || signer.owner !== owner || Date.now() >= signer.expires) {
    const lookup = one(pool, "select key_hash from lef_journey.website_key where owner_id=$1 and brand='LEF Brasil'", [owner])
      .then((row) => /^[a-f0-9]{64}$/.test(row?.key_hash ?? "")
        ? createHmac("sha256", Buffer.from(row.key_hash, "hex")).update("lef-attribution-resolver/v1").digest()
        : null)
      .catch((error) => {
        signer = null;
        throw error;
      });
    signer = { owner, expires: Date.now() + 20_000, lookup };
  }
  return signer.lookup;
}

export async function authorizeResolver(header, input, pool, owner) {
  if (!validEnvelope(input)) return false;
  const key = process.env.ATTRIBUTION_WEBSITE_KEY;
  if (key) {
    const token = /^Bearer (.+)$/.exec(header)?.[1];
    return key.length >= 32 && Boolean(token && timingSafeEqual(digest(token), digest(key)));
  }
  const signed = /^LEF-Signature ([0-9]{10})\.([a-f0-9]{64})$/.exec(header);
  if (!signed || Math.abs(Date.now() - Number(signed[1]) * 1000) > 60_000) return false;
  const signerKey = await websiteSigner(pool, owner);
  if (!signerKey) return false;
  const fields = [signed[1], input.method, input.code, input.request_id, input.signal];
  const expected = createHmac("sha256", signerKey).update(fields.join("\n")).digest();
  return timingSafeEqual(expected, Buffer.from(signed[2], "hex"));
}

export async function resolveAttribution(owner, input) {
  if (!validEnvelope(input)) throw new AttributionError(404, "Link não encontrado.");
  if (Date.now() >= windowEnds) {
    windowEnds = Date.now() + 60_000;
    lookupCount = 0;
  }
  if (lookupCount >= 600 || pendingLookups >= 8) throw new AttributionError(429, "Tente novamente em instantes.");
  lookupCount++;
  pendingLookups++;
  let link;
  try {
    lookupPool ??= resolverPool(false);
    const result = await resolverQuery(lookupPool,
      "select l.id,l.revision,l.active,l.expires_at,l.utm_source,l.utm_medium,l.utm_content,l.utm_term,c.slug as utm_campaign,r.destination " +
      "from lef_attribution.short_link l join lef_attribution.campaign c on (c.owner_id,c.id)=(l.owner_id,l.campaign_id) " +
      "join lef_attribution.link_revision r on (r.owner_id,r.link_id,r.revision)=(l.owner_id,l.id,l.revision) " +
      "where l.code=$1 and l.owner_id=$2", [input.code, owner]);
    link = result.rows[0];
  } finally {
    pendingLookups--;
  }
  if (!link) throw new AttributionError(404, "Link não encontrado.");
  if (!link.active || (link.expires_at && Date.parse(link.expires_at) <= Date.now())) throw new AttributionError(410, "Link indisponível.");
  let destination;
  try {
    destination = destinationWithAttribution(link);
  } catch {
    throw new AttributionError(503, "Destino indisponível.");
  }
  return { destination, record: input.method === "GET" ? () => recordAccess(owner, link, input) : null };
}
