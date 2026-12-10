import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { manageAttribution } from "../attribution.js";

test("Assistent batches replay by placement and draft insertion preserves publication approval", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(
    "create role anon; create role authenticated; create role service_role bypassrls; create role lef_campaign_runtime;" +
    "alter default privileges grant all on tables to service_role; alter default privileges grant all on sequences to service_role;" +
    "create schema auth; create table auth.users(id uuid primary key);" +
    "create function auth.uid() returns uuid language sql as $$select null::uuid$$;" +
    "create table public.company(company_id uuid primary key, owner_user_id uuid);" +
    "create table public.linkedin_invitations(id uuid primary key, uuid uuid, company_id uuid);" +
    "create table public.deal(deal_id uuid primary key, main_contact_id uuid);" +
    "create table public.deal_person(deal_id uuid, person_id uuid); create table public.note(note_id bigint primary key);" +
    "create function public.set_updated_at() returns trigger language plpgsql as $$begin new.updated_at=now(); return new; end$$;"
  );
  const migration = (name) => readFile(new URL("../../supabase/migrations/" + name, import.meta.url), "utf8");
  for (const name of [
    "20260903104714_create_general_crm_reminders.sql",
    "20260904133706_create_projects_core.sql",
    "20261208212230_campaign_marketing_attribution.sql",
  ]) {
    await db.exec(await migration(name));
  }
  // Fail the test if a draft update would trigger publication approval.
  await db.exec(
    "create table public.social_publications(action_id uuid not null, state text not null);" +
    "create function public.fixture_schedule() returns trigger language plpgsql as $$begin " +
    "if strpos(coalesce(new.details,''),'PUBLICATION APPROVAL JSON')>0 then raise exception 'Approval trigger invoked'; end if; return new; end$$;" +
    "create trigger fixture_schedule after update of details on public.project_actions for each row execute function public.fixture_schedule();"
  );
  await db.exec(await migration("20261208220344_campaign_assistent_publication_links.sql"));
  await db.exec(await migration("20261208230052_campaign_link_activation_and_replacement.sql"));
  await db.exec(await migration("20261209103948_attribution_link_name.sql"));

  const owner = randomUUID();
  const other = randomUUID();
  const project = randomUUID();
  const otherProject = randomUUID();
  const draft = randomUUID();
  const approved = randomUUID();
  const foreign = randomUUID();
  const exactRevision = "2026-12-07T15:00:00.123456Z";
  const draftText = "Texto aprovado para revisão editorial.\n\nLeia mais em {{campaign_link}}.\n";
  await db.query("insert into auth.users values($1),($2)", [owner, other]);
  await db.query("insert into public.project_items(id,owner_user_id,kind,title,project_status) values($1,$2,'project','Marketing','active'),($3,$4,'project','Private','active')", [project, owner, otherProject, other]);
  for (const [action, actionOwner, item] of [[draft, owner, project], [approved, owner, project], [foreign, other, otherProject]]) {
    await db.query("insert into public.project_actions(id,owner_user_id,project_id,title,details,updated_at) values($1,$2,$3,'Draft',$4,$5)",
      [action, actionOwner, item, draftText, exactRevision]);
  }
  await db.query("insert into public.social_publications values($1,'scheduled')", [approved]);

  const pool = { connect: async () => ({ query: (sql, params) => db.query(sql, params), release() {} }) };
  const api = (method, path, data = {}, id = owner) => manageAttribution(
    pool, id, method, new URL("https://campaigns.lef.tec.br/api/attribution/v1/" + path), data
  );
  const batch = (items) => api("POST", "links/batch", { confirmed: true, items });
  await db.exec("set role lef_campaign_runtime");
  const publication = { label: "Publicação", channel: "linkedin", profile_type: "personal", profile_label: "Tiago", format: "Texto" };
  const create = {
    action_id: draft, campaign_slug: "test_campaign", campaign_name: "Publication pilot",
    code: "test-draft", destination_url: "https://lef.tec.br/servicos/itsm/",
    utm_content: "test_publication", publication,
  };
  await assert.rejects(api("POST", "links/batch", { items: [create] }), { status: 400 });
  const [, prepared] = await batch([
    create, { ...create, action_id: foreign }, { ...create, action_id: approved, code: "test-approved", utm_content: "test_approved" },
  ]);
  assert.deepEqual(prepared.results.map((r) => [r.outcome, r.status]), [["created", undefined], ["error", 404], ["created", undefined]]);
  const pilot = prepared.results[0].link;
  assert.equal(pilot.active, false);
  const [, replay] = await batch([create, { ...create, destination_url: "https://lef.tec.br/contato/" }]);
  assert.equal(replay.results[0].outcome, "existing");
  assert.equal(replay.results[0].link.id, pilot.id);
  assert.equal(replay.results[1].status, 409);
  const [, duplicate] = await batch([{ action_id: draft, placement: "another", link_id: pilot.id }]);
  assert.equal(duplicate.results[0].status, 409);

  const [, standalone] = await api("POST", "links", {
    publication_id: pilot.publication_id, destination_url: "https://lef.tec.br/servicos/itsm/", utm_content: "extra_link",
  });
  const [, attachment] = await batch([{ action_id: draft, placement: "second", link_id: standalone.id }]);
  assert.equal(attachment.results[0].outcome, "attached");

  await db.exec("reset role");
  await db.query("insert into lef_attribution.access_event values($1,$2,$3,1,now(),'unclassified')",
    [randomUUID(), owner, pilot.id]);
  assert.equal((await db.query("select details from public.project_actions where id=$1", [draft])).rows[0].details, draftText);
  await db.exec("set role lef_campaign_runtime");
  const [, report] = await api("GET", "action-links?action_id=" + draft);
  assert.equal(report.total_links, 2);
  assert.equal(report.total_accesses, 1);
  assert.equal(report.items.find((link) => link.id === pilot.id).placement, "primary");
  const [, byCampaign] = await api("GET", "action-links?campaign_slug=test_campaign");
  assert.equal(byCampaign.total_links, 3);
  const [, hidden] = await api("GET", "action-links?campaign_slug=test_campaign", {}, other);
  assert.equal(hidden.total_links, 0);

  const edit = async (action, revision = exactRevision, actor = owner) => (await db.query(
    "select public.lef_project_insert_campaign_link($1,$2,'primary',$3) as edit", [actor, action, revision])).rows[0].edit;
  await db.exec("reset role; set role authenticated");
  await assert.rejects(edit(draft), { code: "42501" });
  await db.exec("reset role; set role service_role");
  await assert.rejects(edit(draft, "2026-12-07T15:00:00.123Z"), /draft changed/);
  await assert.rejects(edit(draft, exactRevision, other), /not found/);
  await assert.rejects(edit(approved), /publication approval/);
  const rendered = await edit(draft);
  assert.equal(rendered.outcome, "inserted");
  assert.equal(rendered.short_url, "https://lef.tec.br/go/test-draft");
  assert.equal((await edit(draft)).outcome, "already_in_draft");
  const finalAction = (await db.query("select details,status,due_at from public.project_actions where id=$1", [draft])).rows[0];
  assert.deepEqual(finalAction, {
    details: draftText.replace("{{campaign_link}}", rendered.short_url), status: "open", due_at: null,
  });
  assert.equal((await db.query("select count(*)::int as count from public.social_publications")).rows[0].count, 1);
  assert.equal((await db.query("select count(*)::int as count from public.project_events where payload->>'operation'='campaign_link_inserted'")).rows[0].count, 1);

  const article = "https://lef.tec.br/servicos/itsm/";
  const sourceDraft = "Content status: Approved\nPublication status: Unscheduled\n\nAPPROVED CONTENT\nVeja o [artigo](" + article + ").";
  const replacement = randomUUID(), partial = randomUUID(), repeated = randomUUID(), ready = randomUUID();
  await db.exec("reset role");
  for (const [action, details] of [
    [replacement, sourceDraft], [partial, "Artigo: " + article + "related/"],
    [repeated, article + " e " + article], [ready, sourceDraft],
  ]) {
    await db.query("insert into public.project_actions(id,owner_user_id,project_id,title,details,updated_at) values($1,$2,$3,'Posting',$4,$5)",
      [action, owner, project, details, exactRevision]);
  }
  await db.query("insert into public.social_publications values($1,'ready')", [ready]);
  await db.exec("set role lef_campaign_runtime");
  const [, replacementLinks] = await batch([replacement, partial, repeated, ready].map((action_id, index) =>
    ({ ...create, action_id, code: "exact-url-" + index, utm_content: "article_" + index })));
  assert(replacementLinks.results.every((item) => item.outcome === "created"));
  const [, replacementReport] = await api("GET", "action-links?action_id=" + replacement);
  assert.equal(replacementReport.items[0].version, 1);

  const replace = async (action, url = article, revision = exactRevision, actor = owner) =>
    (await db.query("select public.lef_project_replace_campaign_link($1,$2,'primary',$3,$4) as edit", [actor, action, revision, url])).rows[0].edit;
  await db.exec("reset role; set role authenticated");
  await assert.rejects(replace(replacement), { code: "42501" });
  await db.exec("reset role; set role service_role");
  assert.equal((await replace(replacement, article, exactRevision, other)).outcome, "not_found_or_forbidden");
  assert.equal((await replace(approved)).outcome, "publication_locked");
  assert.equal((await replace(ready)).outcome, "publication_locked");
  assert.equal((await replace(partial)).outcome, "url_not_exact");
  assert.equal((await replace(repeated)).outcome, "url_not_unique");
  assert.equal((await replace(replacement, article + "other/")).outcome, "destination_mismatch");
  assert.equal((await replace(replacement, article, "2026-12-07T15:00:00.123Z")).outcome, "stale_draft");
  const switched = await replace(replacement);
  assert.equal(switched.outcome, "replaced");
  assert.equal(switched.content_review_required, true);
  assert.equal(switched.link_active, false);
  assert.equal((await replace(replacement)).outcome, "already_replaced");
  const saved = (await db.query("select details,status,due_at from public.project_actions where id=$1", [replacement])).rows[0];
  assert.deepEqual(saved, {
    details: sourceDraft.replace(article, "https://lef.tec.br/go/exact-url-0")
      .replace("Content status: Approved", "Content status: Needs review").replace("APPROVED CONTENT", "CONTENT FOR REVIEW"),
    status: "open", due_at: null,
  });
  const history = await db.query("select payload from public.project_events where payload->>'operation'='campaign_link_replaced'");
  assert.equal(history.rows.length, 1);
  assert.equal(history.rows[0].payload.prior_details, sourceDraft);
  assert.deepEqual((await db.query("select state from public.social_publications order by state")).rows, [
    { state: "ready" }, { state: "scheduled" },
  ]);

  await db.query("delete from public.project_actions where id=$1", [draft]);
  await db.exec("reset role");
  assert.equal((await db.query("select count(*)::int as count from lef_attribution.action_link where action_id=$1", [draft])).rows[0].count, 0);
  assert.equal((await db.query("select count(*)::int as count from lef_attribution.access_event where link_id=$1", [pilot.id])).rows[0].count, 1);
});
