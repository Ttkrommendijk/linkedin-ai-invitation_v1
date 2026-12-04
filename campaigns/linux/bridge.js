import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import makeWASocket, {
  BufferJSON,
  initAuthCreds,
  proto,
  DisconnectReason,
  fetchLatestWaWebVersion,
  normalizeMessageContent,
  jidNormalizedUser,
} from "@whiskeysockets/baileys";
import qr from "qrcode-terminal";

process.umask(0o077);
const base = new URL(process.env.CAMPAIGN_ORIGIN),
  token = process.env.BRIDGE_TOKEN,
  dir = process.env.BRIDGE_STATE_DIR;
const personal = process.env.BRIDGE_ROLE === "personal";
let linkedPhone;
if (base.protocol !== "https:" || !token || !dir)
  throw Error("Set HTTPS origin, bridge token and private state directory");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(join(dir, "session.sqlite"));
db.exec(`pragma journal_mode=WAL;
 create table if not exists auth(k text primary key,v text);
 create table if not exists events(k text primary key,path text,body text);
 create table if not exists attempts(job text primary key,mid text unique);`);
const get = db.prepare("select v from auth where k=?"),
  save = db.prepare("insert or replace into auth values(?,?)");
const read = (k) => JSON.parse(get.get(k)?.v || "null", BufferJSON.reviver);
const write = (k, v) => save.run(k, JSON.stringify(v, BufferJSON.replacer));
const savedCreds = read("creds");
const creds = personal && !savedCreds?.account ? initAuthCreds() : savedCreds || initAuthCreds();
const auth = {
  creds,
  keys: {
    async get(type, ids) {
      return Object.fromEntries(
        ids.map((id) => {
          let v = read(type + "/" + id);
          if (v && type === "app-state-sync-key")
            v = proto.Message.AppStateSyncKeyData.fromObject(v);
          return [id, v];
        }),
      );
    },
    async set(values) {
      db.exec("begin");
      try {
        for (const [type, keys] of Object.entries(values))
          for (const [id, v] of Object.entries(keys)) write(type + "/" + id, v);
        db.exec("commit");
      } catch (e) {
        db.exec("rollback");
        throw e;
      }
    },
  },
};
async function post(path, body) {
  const r = await fetch(new URL((personal ? "/bridge/personal/" : "/bridge/") + path, base), {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({...body,account:linkedPhone}),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw Error("Bridge endpoint HTTP " + r.status);
  return r.json();
}
const queue = (id, path, body) =>
  db
    .prepare("insert or ignore into events values(?,?,?)")
    .run(id, path, JSON.stringify(body));
db.exec("create table if not exists tracked(account text,phone text,since integer,primary key(account,phone))");
db.exec("create table if not exists manual_attempt(mid text primary key, account text, phone text, started integer)");
let roster = new Set(),
  rosterAt = 0;
async function refreshConversations() {
  const contacts = await post("conversations",{});
  db.exec("begin");
  try {
    db.prepare("delete from tracked where account=?").run(linkedPhone);
    for (const contact of contacts)
      db.prepare("insert into tracked values(?,?,?)").run(linkedPhone,contact.phone,Date.parse(contact.since));
    db.exec("commit");
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}
async function flush() {
  if (!personal && Date.now() - rosterAt > 15000) {
    roster = new Set(await post("roster", {}));
    rosterAt = Date.now();
  }
  for (const e of db.prepare("select * from events order by rowid").all()) {
    const payload = JSON.parse(e.body);
    if (e.path === "conversation" && payload.account !== linkedPhone) continue;
    if (e.path === "inbound" && payload.lid) {
      const mapped = await sock.signalRepository.lidMapping.getPNForLID(
        payload.lid,
      );
      if (!mapped)
        throw Error("Waiting for linked-device contact identity sync");
      payload.phone = "+" + jidNormalizedUser(mapped).split("@")[0];
      delete payload.lid;
    }
    if (
      e.path !== "inbound" ||
      roster.has(createHash("sha256").update(payload.phone).digest("hex"))
    )
      await post(e.path, payload);
    db.prepare("delete from events where k=?").run(e.k);
  }
}
let pairing;
if (personal && !creds.account) {
  while (!pairing) {
    pairing = await post("pair",{});
    if (!pairing) await new Promise(resolve => setTimeout(resolve,4000));
  }
}
// Negotiate with the current web build. The library falls back to its bundled
// version if WhatsApp's version endpoint is temporarily unavailable.
const { version } = await fetchLatestWaWebVersion({signal: AbortSignal.timeout(10000)});
const sock = makeWASocket({
  version,
  auth,
  ...(personal ? {browser:["Ubuntu","Chrome","22.04"]} : {}),
  markOnlineOnConnect: false,
  syncFullHistory: false,
});
let online = false,
  caughtUp = false,
  processing = Promise.resolve();
sock.ev.on("creds.update", () => write("creds", creds));
sock.ev.on("connection.update", (u) => {
  if (personal && u.qr && pairing && !pairing.started) {
    pairing.started = true;
    sock.requestPairingCode(pairing.phone.slice(1)).then(code =>
      post("code",{id:pairing.id,code})).catch(()=>process.exit(1));
  }
  if (process.env.BRIDGE_PAIRING_FILE) {
    const file = process.env.BRIDGE_PAIRING_FILE;
    if (u.qr) qr.generate(u.qr, (code) => {
      writeFileSync(file + ".tmp", code, { mode: 0o600 });
      renameSync(file + ".tmp", file);
    });
    if (u.connection === "open" || u.connection === "close") rmSync(file, { force: true });
  }
  if (u.qr && process.stdout.isTTY) qr.generate(u.qr, { small: true });
  if (u.connection === "open") {
    linkedPhone = "+" + jidNormalizedUser(sock.user.id).split("@")[0];
    if (process.env.BRIDGE_EXPECTED_ACCOUNT && linkedPhone!==process.env.BRIDGE_EXPECTED_ACCOUNT) {
      console.error("Linked sender differs from configured company account.");
      process.exit(77);
    }
    online = true;
    pairing = null;
  }
  if (u.receivedPendingNotifications) caughtUp = true;
  if (u.connection === "close") {
    online = false;
    caughtUp = false;
    const loggedOut =
      u.lastDisconnect?.error?.output?.statusCode ===
      DisconnectReason.loggedOut;
    if (personal && loggedOut) {
      db.exec("delete from auth");
      process.exit(1);
    }
    process.exit(loggedOut ? 77 : 1);
  }
});
async function capture(messages) {
  for (const m of messages) {
    if (!m.key?.id || !m.message) continue;
    if (
      m.key.fromMe &&
      db.prepare("select 1 from attempts where mid=?").get(m.key.id)
    )
      continue;
    let jid = jidNormalizedUser(m.key.remoteJid || "");
    if (jid.endsWith("@lid"))
      jid = jidNormalizedUser(
        m.key.remoteJidAlt ||
          (await sock.signalRepository.lidMapping.getPNForLID(jid)) ||
          jid,
      );
    if (!jid.endsWith("@s.whatsapp.net") && !jid.endsWith("@lid")) continue;
    const msg = normalizeMessageContent(m.message);
    if (
      !msg ||
      msg.protocolMessage ||
      (msg.senderKeyDistributionMessage &&
        !Object.keys(msg).some((k) => k !== "senderKeyDistributionMessage"))
    )
      continue;
    const text =
      msg.conversation ||
      msg.extendedTextMessage?.text ||
      msg.imageMessage?.caption ||
      msg.videoMessage?.caption ||
      (msg.audioMessage ? "[Audio]" : msg.imageMessage ? "[Image]" : msg.videoMessage ? "[Video]" : msg.documentMessage ? "[Document]" : msg.stickerMessage ? "[Sticker]" : "");
    if (!text && personal) continue;
    const id = jid + "/" + m.key.id;
    const at = Number(m.messageTimestamp)*1000;
    if (!Number.isFinite(at)) continue;
    const account = linkedPhone || (creds.me?.id && "+"+jidNormalizedUser(creds.me.id).split("@")[0]);
    const phone = "+"+jid.split("@")[0];
    if (text && account && jid.endsWith("@s.whatsapp.net") && db.prepare("select 1 from tracked where account=? and phone=? and since<=?").get(account,phone,at))
      queue("chat/"+account+"/"+id,"conversation",{id,account,phone,outgoing:m.key.fromMe===true,body:text.slice(0,4000),at:new Date(at).toISOString()});
    else if (personal && account && !m.key.fromMe && jid.endsWith("@s.whatsapp.net")) {
      const ref = Object.values(msg).find(value => value?.contextInfo?.stanzaId)?.contextInfo.stanzaId;
      const attempt = ref && db.prepare("select job from attempts where mid=?").get(ref);
      if (attempt) queue("reply/"+id,"reply",{id,job:attempt.job,phone,body:text.slice(0,4000),at:new Date(at).toISOString()});
    }
    if (personal) continue;
    queue("in/" + id, "inbound", {
      id,
      ...(jid.endsWith("@lid")
        ? { lid: jid }
        : { phone: "+" + jid.split("@")[0] }),
      outgoing: m.key.fromMe === true,
      body: (text || "WhatsApp message").slice(0, 4000),
      at: new Date(Number(m.messageTimestamp) * 1000).toISOString(),
    });
  }
}
let ready;
const initialScopes = new Promise(resolve => { ready=resolve; });
function handle(messages) {
  processing = processing
    .then(() => initialScopes).then(() => capture(messages))
    .catch(() => {
      console.error("Unable to journal WhatsApp events");
      process.exit(1);
    });
}
sock.ev.on("messages.upsert", ({ messages }) => handle(messages));
sock.ev.on("messaging-history.set", ({ messages }) => handle(messages));
sock.ev.on("messages.update", (updates) => {
  for (const { key, update } of updates) {
    if (
      !key.id ||
      !key.fromMe ||
      !(update.status >= proto.WebMessageInfo.Status.SERVER_ACK)
    )
      continue;
    const attempt = db
      .prepare("select job from attempts where mid=?")
      .get(key.id);
    if (attempt) {
      const manual=db.prepare("select account,phone,started from manual_attempt where mid=?").get(key.id);
      if (manual && manual.account===linkedPhone)
        db.prepare("insert into tracked values(?,?,?) on conflict(account,phone) do update set since=max(since,excluded.since)").run(manual.account,manual.phone,manual.started);
      queue("ack/" + key.id, "result", { id: attempt.job, provider: key.id, acknowledgedAt:new Date().toISOString() });
    }
  }
});
async function tick() {
  if (pairing && pairing.started && !online && (await post("pair",{}))?.id !== pairing.id) process.exit(1);
  if (!online || !caughtUp || sock.ev.isBuffering()) return;
  await flush();
  await refreshConversations();
  ready();
  await processing;
  await flush();
  const job = await post("claim", {});
  if (!job) return;
  const mid = job.id.replaceAll("-", "").toUpperCase();
  if (db.prepare("select job from attempts where job=?").get(job.id)) return;
  db.prepare("insert into attempts values(?,?)").run(job.id, mid);
  await processing;
  await flush();
  if (!(await post("verify", { id: job.id }))) return;
  if (job.track_conversation) db.prepare("insert into manual_attempt values(?,?,?,?)").run(mid,linkedPhone,job.phone,Math.floor(Date.now()/1000)*1000);
  try {
    await sock.sendMessage(
      job.phone.slice(1) + "@s.whatsapp.net",
      { text: job.body },
      { messageId: mid },
    );
  } catch {
    queue("uncertain/" + mid, "result", { id: job.id });
  }
}
for (;;) {
  try {
    await tick();
  } catch (error) {
    console.error("WhatsApp poll:", error.message);
  }
  await new Promise((r) => setTimeout(r, 15000));
}
