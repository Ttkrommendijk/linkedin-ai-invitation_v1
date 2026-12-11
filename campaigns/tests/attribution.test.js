import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { authorizeResolver, destinationWithAttribution, manageAttribution } from "../attribution.js";

const course = "https://academy.lef.tec.br/areas/governanca-de-ia/fundamentos-de-governanca-de-ia/";

test("the Website signature is scoped to the resolver and binds the full envelope", async () => {
  const inquiryHash = createHash("sha256").update("disposable-fixture-key").digest();
  const key = createHmac("sha256", inquiryHash).update("lef-attribution-resolver/v1").digest();
  const pool = { query: async () => ({ rows: [{ key_hash: inquiryHash.toString("hex") }] }) };
  const owner = randomUUID();
  const envelope = { method: "HEAD", code: "ia01", request_id: randomUUID(), signal: "unclassified" };
  const sign = (time) => {
    const fields = [time, envelope.method, envelope.code, envelope.request_id, envelope.signal];
    return "LEF-Signature " + time + "." + createHmac("sha256", key).update(fields.join("\n")).digest("hex");
  };
  const now = Math.floor(Date.now() / 1000);
  assert.equal(await authorizeResolver(sign(now), envelope, pool, owner), true);
  assert.equal(await authorizeResolver(sign(now), { ...envelope, method: "GET" }, pool, owner), false);
  assert.equal(await authorizeResolver(sign(now - 120), envelope, pool, owner), false);
  assert.equal(await authorizeResolver("Bearer disposable-fixture-key", envelope, pool, owner), false);
});

test("short links retain permitted query parameters and replace every existing attribution value", () => {
  const destination = destinationWithAttribution({
    destination: course + "?lang=pt&utm_source=ignored&UTM_SOURCE=other&utm_term=old#conteudo",
    utm_source: "linkedin",
    utm_medium: "organic_social",
    utm_campaign: "academy_governanca_ia",
    utm_content: "tiago_lancamento_curso",
  });
  assert.equal(destination, course + "?lang=pt&utm_source=linkedin&utm_medium=organic_social&utm_campaign=academy_governanca_ia&utm_content=tiago_lancamento_curso#conteudo");
  for (const invalid of [
    "https://lef.tec.br/go/ia01",
    "https://academy.lef.tec.br/confirm-email/",
    "https://example.org/",
    "http://academy.lef.tec.br/",
  ]) {
    assert.throws(() => destinationWithAttribution({ destination: invalid }), { status: 400 });
  }
});

test("owner isolation, link reservations, status and historical access survive destination changes", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create role lef_campaign_runtime;");
  await db.exec(await readFile(new URL("../../supabase/migrations/20261208212230_campaign_marketing_attribution.sql", import.meta.url), "utf8"));
  const owner = randomUUID();
  const otherOwner = randomUUID();
  const pool = { connect: async () => ({
    query: (query, values) => db.query(query, values),
    release() {},
  }) };
  const api = (method, path, body = {}, user = owner) => manageAttribution(
    pool, user, method, new URL("https://campaigns.lef.tec.br/api/attribution/v1/" + path), body
  );

  await db.exec("set role lef_campaign_runtime");
  const [status, link] = await api("POST", "links", {
    campaign: { name: "Academy Pilot", slug: "academy_governanca_ia" },
    publication: { label: "Lançamento", channel: "linkedin", profile_type: "personal", profile_label: "Tiago", method: "manual", format: "Texto + imagem" },
    code: "IA01", destination_url: course, utm_content: "tiago_lancamento_curso",
  });
  assert.equal(status, 201);
  assert.equal(link.code, "ia01");
  assert.equal(link.active, false);
  const route = "links/" + link.id;
  assert.equal((await api("GET", "links", {}, otherOwner))[1].items.length, 0);
  await assert.rejects(api("GET", route, {}, otherOwner), { status: 404 });
  await assert.rejects(api("POST", "links", {
    publication_id: link.publication_id, code: "ia01", destination_url: course, utm_content: "duplicate",
  }), { status: 409 });
  const [, generated] = await api("POST", "links", {
    publication_id: link.publication_id, destination_url: course, utm_content: "gerado",
  });
  assert.match(generated.code, /^[0-9a-f]{8}$/);
  const activation = (items, user = owner) => api("POST", "links/activate", { confirmed: true, items }, user);
  const selected = { link_id: link.id, expected_version: link.version };
  await assert.rejects(api("POST", "links/activate", { items: [selected] }), { status: 400 });
  await assert.rejects(activation([selected, { ...selected, link_id: selected.link_id.toUpperCase() }]), { status: 400 });
  const [, forbidden] = await activation([selected], otherOwner);
  assert.equal(forbidden.results[0].status, 404);
  assert.equal((await api("GET", route))[1].active, false);
  const [, activationBatch] = await activation([selected, { link_id: generated.id, expected_version: 100 }]);
  assert.deepEqual(activationBatch.results.map((item) => item.outcome), ["activated", "conflict"]);
  const activated = activationBatch.results[0].link;
  assert.equal(activated.active, true);
  assert.equal(activated.version, link.version + 1);
  const [, activeReplay] = await activation([{ ...selected, expected_version: activated.version }]);
  assert.equal(activeReplay.results[0].outcome, "already_active");
  assert.equal(activeReplay.results[0].link.version, activated.version);
  await db.exec("reset role");
  await db.query("update lef_attribution.short_link set expires_at=now()-interval '1 minute' where id=$1", [generated.id]);
  await db.exec("set role lef_campaign_runtime");
  const [, expired] = await activation([{ link_id: generated.id, expected_version: generated.version }]);
  assert.equal(expired.results[0].outcome, "expired");
  assert.equal((await api("GET", "links/" + generated.id))[1].active, false);

  await db.exec("reset role; set role lef_attribution_resolver");
  const request = randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    await db.query(
      "insert into lef_attribution.access_event values ($1,$2,$3,$4,now(),'unclassified') on conflict do nothing",
      [request, owner, link.id, activated.revision]
    );
  }
  await assert.rejects(db.query("select profile_label from lef_attribution.publication"), { code: "42501" });
  await db.exec("reset role; set role lef_campaign_runtime");
  const [, edited] = await api("PATCH", route, { version: activated.version, destination_url: course + "?lang=pt" });
  assert.equal(edited.revision, 2);
  assert.equal(edited.accesses, 1);
  await assert.rejects(api("PATCH", route, { version: activated.version, active: false }), { status: 409 });
  assert.equal((await api("GET", route + "/stats"))[1].accesses, 1);
  await assert.rejects(db.query("select lef_attribution.purge_expired_measurements()"), { code: "42501" });

  await db.exec("reset role");
  const history = await db.query("select revision from lef_attribution.access_event");
  assert.deepEqual(history.rows, [{ revision: 1 }]);
  await db.query("update lef_attribution.access_event set occurred_at=now()-interval '91 days'");
  await db.query("select lef_attribution.purge_expired_measurements()");
  assert.deepEqual((await db.query("select revision from lef_attribution.access_event")).rows, []);
});
