const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { createRequire } = require("node:module");
const test = require("node:test");

const campaignRequire = createRequire(path.join(__dirname, "../campaigns/package.json"));
const { PGlite } = campaignRequire("@electric-sql/pglite");

test("domain batch transactions preserve ownership, receipts, audit and publication boundaries", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    alter default privileges grant all on tables to service_role;
    alter default privileges grant all on sequences to service_role;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
    create table public.company (company_id uuid primary key, owner_user_id uuid);
    create table public.linkedin_invitations (id uuid primary key, uuid uuid, company_id uuid);
    create table public.deal (deal_id uuid primary key, main_contact_id uuid);
    create table public.deal_person (deal_id uuid, person_id uuid);
    create table public.note (note_id bigint primary key);
    create function public.set_updated_at() returns trigger language plpgsql
    as $$ begin new.updated_at = now(); return new; end $$;
  `);
  const migration = (file) => readFile(path.join(__dirname, "../supabase/migrations", file), "utf8");
  await db.exec(await migration("20260903104714_create_general_crm_reminders.sql"));
  await db.exec(await migration("20260904133706_create_projects_core.sql"));
  await db.exec((await migration("20260906003734_add_date_only_reminders.sql"))
    .split("create or replace function public.materialize_date_only_reminder_deliveries")[0]);
  await db.exec(await migration("20261208112221_lef_mcp_batch_mutations.sql"));

  const owner = randomUUID();
  const other = randomUUID();
  const project = randomUUID();
  const foreignProject = randomUUID();
  const marketing = "d85ac729-0853-4da1-8070-53b3e8d9fe01";
  await db.query("insert into auth.users values ($1), ($2)", [owner, other]);
  await db.query(`insert into public.project_items (id, owner_user_id, kind, title, project_status)
    values ($1,$2,'project','Fixture','active'),($3,$4,'project','Foreign','active'),
           ($5,$2,'project','Marketing','active')`, [project, owner, foreignProject, other, marketing]);

  const batch = async (operation, key, data, target = null, version = null, actor = owner) =>
    (await db.query("select public.lef_apply_batch_item($1,$2,$3,$4,$5,$6::jsonb) as result",
      [actor, operation, key, target, version, JSON.stringify(data)])).rows[0].result;
  const queryOne = async (sql, params) => (await db.query(sql, params)).rows[0];
  await db.exec("set role authenticated");
  await assert.rejects(batch("create_project_action", randomUUID(), { project_id: project, title: "Forbidden" }), { code: "42501" });
  await assert.rejects(db.query("select * from lef_mcp_private.batch_receipts"), { code: "42501" });
  await db.exec("reset role; set role service_role");

  const createKey = randomUUID();
  const createPayload = { project_id: project, title: "Action", due_on: "2027-01-10" };
  assert.equal((await batch("create_project_action", createKey, createPayload, null, null, other)).code, "not_found_or_forbidden");
  const created = await batch("create_project_action", createKey, createPayload);
  assert.equal(created.status, "applied");
  assert.equal(created.reminder_created, true);
  assert.deepEqual(await batch("create_project_action", createKey, createPayload), { ...created, status: "replayed" });
  assert.equal((await batch("create_project_action", createKey, { ...createPayload, title: "Changed" })).code, "idempotency_conflict");
  assert.equal((await batch("create_project_action", randomUUID(), { ...createPayload, project_id: foreignProject })).code, "not_found_or_forbidden");
  const action = await queryOne("select reminder_id from project_actions where id = $1", [created.resource_id]);
  assert.equal((await queryOne("select due_on::text from crm_reminders where id = $1", [action.reminder_id])).due_on, "2027-01-10");

  const updateKey = randomUUID();
  const update = { status: "completed", due_on: null, due_at: "2027-01-10T15:45:00Z" };
  const updated = await batch("update_project_action", updateKey, update, created.resource_id, created.resource_version);
  assert.equal(updated.status, "applied");
  assert.equal((await batch("update_project_action", updateKey, update, created.resource_id, created.resource_version)).status, "replayed");
  assert.equal((await batch("update_project_action", randomUUID(), update, created.resource_id, created.resource_version)).code, "stale_revision");
  const reminder = await queryOne("select status, due_on, updated_at::text from crm_reminders where id = $1", [action.reminder_id]);
  assert.equal(reminder.status, "completed");
  assert.equal(reminder.due_on, null);
  assert.equal((await batch("update_reminder", randomUUID(), { due_at: null }, action.reminder_id, reminder.updated_at)).code, "source_owned");
  const reminderKey = randomUUID();
  const review = { priority_override: "high" };
  assert.equal((await batch("update_reminder", reminderKey, review, action.reminder_id, reminder.updated_at)).status, "applied");
  assert.equal((await batch("update_reminder", reminderKey, review, action.reminder_id, reminder.updated_at)).status, "replayed");
  const audit = await queryOne(`select count(*)::int as count from crm_reminder_events
    where reminder_id = $1 and event_data = '{"updated_fields":["priority_override"]}'`, [action.reminder_id]);
  assert.equal(audit.count, 1);

  const legacy = await queryOne("select public.lef_update_reminder_with_event($1,$2,$3,$4) as result",
    [owner, action.reminder_id, { details: "Legacy correction" }, ["details"]]);
  assert.equal(legacy.result.reminder.details, "Legacy correction");
  assert.deepEqual(legacy.result.updated_fields, ["details"]);

  const foreignContact = randomUUID();
  await db.query("insert into linkedin_invitations (id, uuid) values ($1,$2)", [foreignContact, other]);
  assert.equal((await batch("update_reminder", randomUUID(), { contact_id: foreignContact }, action.reminder_id,
    legacy.result.reminder.updated_at)).code, "not_found_or_forbidden");

  await db.exec(`reset role;
    create function fail_batch_test_audit() returns trigger language plpgsql as $$
    begin if new.event_type = 'updated' then raise exception 'fixture audit error'; end if; return new; end $$;
    create trigger fail_test_audit before insert on crm_reminder_events for each row execute function fail_batch_test_audit();
    set role service_role;`);
  const atomicKey = randomUUID();
  await assert.rejects(batch("update_reminder", atomicKey, { priority_override: "urgent" }, action.reminder_id,
    legacy.result.reminder.updated_at), /fixture audit error/);
  assert.equal((await queryOne("select priority_override from crm_reminders where id = $1", [action.reminder_id])).priority_override, "high");
  assert.equal((await queryOne("select count(*)::int as count from lef_mcp_private.batch_receipts where item_key = $1", [atomicKey])).count, 0);

  await db.exec(`reset role;
    create table public.social_publications (action_id uuid, state text);
    create function fixture_capture_publication() returns trigger language plpgsql as $$
    begin
      if strpos(coalesce(new.details, ''), 'PUBLICATION APPROVAL JSON') > 0 then
        insert into public.social_publications values (new.id, 'ready');
      end if;
      return new;
    end $$;
    create trigger capture_social_publication_approval after insert or update of details, due_at on project_actions
    for each row execute function fixture_capture_publication();
    set role service_role;`);
  const marker = "Draft\n\nPUBLICATION APPROVAL JSON\n{}";
  assert.equal((await batch("create_project_action", randomUUID(), { project_id: marketing, title: "Unsafe", details: marker })).code, "publication_workflow_required");
  const draft = await batch("create_project_action", randomUUID(), { project_id: marketing, title: "Safe draft" });
  assert.equal(draft.status, "applied");
  assert.equal((await batch("update_project_action", randomUUID(), { project_id: project }, draft.resource_id, draft.resource_version)).code, "publication_workflow_required");
  assert.equal((await queryOne("select count(*)::int as count from social_publications")).count, 0);
  await db.query("insert into social_publications values ($1,'ready')", [draft.resource_id]);
  assert.equal((await batch("update_project_action", randomUUID(), { title: "Unsafe edit" }, draft.resource_id, draft.resource_version)).code, "publication_workflow_required");

  await db.exec("reset role");
  await db.query("update lef_mcp_private.batch_receipts set committed_at = now() - interval '31 days' where item_key = $1", [createKey]);
  await db.exec("set role service_role");
  assert.equal((await batch("create_project_action", createKey, createPayload)).code, "replay_expired");
});
