import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { required, one, locked, owner } from "./db.js";
const endpoint = (part) =>
  "https://login.microsoftonline.com/" +
  encodeURIComponent(required("GRAPH_TENANT_ID")) +
  "/oauth2/v2.0/" +
  part;
const scope = "offline_access User.Read Mail.Read";
async function oauth(path, fields) {
  const r = await fetch(endpoint(path), {
    method: "POST",
    body: new URLSearchParams({
      client_id: required("GRAPH_CLIENT_ID"),
      ...fields,
    }),
    signal: AbortSignal.timeout(15000),
  });
  const value = await r.json();
  return { ok: r.ok, value };
}
function key() {
  const k = Buffer.from(required("MAIL_TOKEN_KEY"), "base64");
  if (k.length !== 32)
    throw Error("MAIL_TOKEN_KEY requires 32 random bytes in base64");
  return k;
}
export function seal(value) {
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(owner()));
  return Buffer.concat([
    iv,
    cipher.update(value, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
}
function open(value) {
  const data = Buffer.from(value, "base64"),
    dec = createDecipheriv("aes-256-gcm", key(), data.subarray(0, 12));
  dec.setAAD(Buffer.from(owner()));
  dec.setAuthTag(data.subarray(-16));
  return Buffer.concat([
    dec.update(data.subarray(12, -16)),
    dec.final(),
  ]).toString();
}
export async function connectMailbox() {
  key();
  const auth = await oauth("devicecode", { scope });
  if (!auth.ok) throw Error("Mailbox pairing: " + auth.value.error);
  console.log(auth.value.message);
  let interval = auth.value.interval || 5;
  const expires = Date.now() + auth.value.expires_in * 1000;
  while (Date.now() < expires) {
    await new Promise((r) => setTimeout(r, interval * 1000));
    const { ok, value } = await oauth("token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: auth.value.device_code,
    });
    if (value.error === "authorization_pending") continue;
    if (value.error === "slow_down") {
      interval += 5;
      continue;
    }
    if (!ok || !value.refresh_token)
      throw Error(
        "Mailbox pairing: " + (value.error || "missing refresh token"),
      );
    const me = await fetch(
      "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName",
      {
        headers: { Authorization: "Bearer " + value.access_token },
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!me.ok) throw Error("Could not identify mailbox");
    const profile = await me.json(),
      address = required("GRAPH_MAILBOX").toLowerCase();
    if (
      ![profile.mail, profile.userPrincipalName].some(
        (v) => v?.toLowerCase() === address,
      )
    )
      throw Error("Mailbox does not match configured CRM reply address");
    await locked((db) =>
      db.query(
        "insert into lef_journey.mail_auth values($1,$2) on conflict(owner_id) do update set secret=excluded.secret",
        [owner(), seal(value.refresh_token)],
      ),
    );
    return;
  }
  throw Error("Mailbox pairing expired");
}
export async function accessToken() {
  const current = await locked((db) =>
    one(db, "select secret from lef_journey.mail_auth where owner_id=$1", [
      owner(),
    ]),
  );
  if (!current) throw Error("Pair the campaign reply mailbox first");
  const { ok, value } = await oauth("token", {
    grant_type: "refresh_token",
    scope,
    refresh_token: open(current.secret),
  });
  if (!ok || !value.access_token)
    throw Error("Mailbox refresh: " + (value.error || "no token"));
  if (value.refresh_token)
    await locked((db) =>
      db.query(
        "update lef_journey.mail_auth set secret=$3 where owner_id=$1 and secret=$2",
        [owner(), current.secret, seal(value.refresh_token)],
      ),
    );
  return value.access_token;
}
