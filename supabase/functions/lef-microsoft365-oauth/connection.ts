import { scopesFor } from "./teams-channel-read.mjs";

const PROJECT_URL = Deno.env.get("SUPABASE_URL")!;

const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const TENANT_ID = Deno.env.get("MS_ASSISTANT_TENANT_ID")!;

const CLIENT_ID = Deno.env.get("MS_ASSISTANT_CLIENT_ID")!;

const CLIENT_SECRET = Deno.env.get("MS_ASSISTANT_CLIENT_SECRET")!;

const GRAPH_SCOPES = "openid profile email offline_access User.Read Calendars.Read Calendars.ReadWrite Mail.Read Mail.ReadWrite";

const encoder = new TextEncoder();

const decoder = new TextDecoder();

async function db(path: string, init: RequestInit = {}) {
  const response = await fetch(`${PROJECT_URL}/rest/v1/${path}`, { ...init, headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, "content-type": "application/json", ...(init.headers || {}) } });
  const body = await response.text();
  if (!response.ok) throw new Error(`database request failed (${response.status}): ${body.slice(0, 300)}`);
  return body ? JSON.parse(body) : null;
}

function base64(bytes: Uint8Array) { let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary); }

function unbase64(value: string) { const binary = atob(value); return Uint8Array.from(binary, (c) => c.charCodeAt(0)); }

async function sha256(value: string) { return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))); }

async function encryptionKey() { return crypto.subtle.importKey("raw", await sha256(CLIENT_SECRET), "AES-GCM", false, ["encrypt", "decrypt"]); }

async function encryptToken(token: string) { const iv = crypto.getRandomValues(new Uint8Array(12)); const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await encryptionKey(), encoder.encode(token)); return { encrypted_refresh_token: base64(new Uint8Array(encrypted)), encryption_iv: base64(iv) }; }

async function decryptToken(ciphertext: string, iv: string) { const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unbase64(iv) }, await encryptionKey(), unbase64(ciphertext)); return decoder.decode(plain); }

async function tokenRequest(values: Record<string, string>) {
  const form = new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...values });
  const response = await fetch(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form });
  const data = await response.json();
  if (!response.ok) throw new Error(`Microsoft token request failed: ${data.error_description || data.error || response.status}`);
  return data;
}

async function ownConnection(userId: string) { const rows = await db(`microsoft365_connections?owner_user_id=eq.${userId}&provider=eq.microsoft365&select=*`); return rows[0] || null; }

async function accessToken(userId: string) {
  const connection = await ownConnection(userId); if (!connection || connection.status !== "active") throw new Error("Microsoft 365 calendar is not connected");
  const secrets = await db(`microsoft365_connection_secrets?connection_id=eq.${connection.id}&owner_user_id=eq.${userId}&select=*`); if (!secrets.length) throw new Error("Microsoft 365 connection credentials are missing");
  try {
    const refresh = await decryptToken(secrets[0].encrypted_refresh_token, secrets[0].encryption_iv);
    const tokens = await tokenRequest({ grant_type: "refresh_token", refresh_token: refresh, scope: scopesFor(GRAPH_SCOPES, connection) });
    const encrypted = await encryptToken(tokens.refresh_token || refresh);
    await db(`microsoft365_connection_secrets?connection_id=eq.${connection.id}&owner_user_id=eq.${userId}`, { method: "PATCH", body: JSON.stringify(encrypted) });
    await db(`microsoft365_connections?id=eq.${connection.id}&owner_user_id=eq.${userId}`, { method: "PATCH", body: JSON.stringify({ last_refreshed_at: new Date().toISOString(), granted_scopes: String(tokens.scope || "").split(" ").filter(Boolean) }) });
    return tokens.access_token as string;
  } catch (e) {
    await db(`microsoft365_connections?id=eq.${connection.id}&owner_user_id=eq.${userId}`, { method: "PATCH", body: JSON.stringify({ status: "reauthorization_required" }) });
    throw e;
  }
}

export { PROJECT_URL, SERVICE_KEY, TENANT_ID, CLIENT_ID, CLIENT_SECRET, GRAPH_SCOPES, db, sha256, encryptToken, tokenRequest, ownConnection, accessToken };
