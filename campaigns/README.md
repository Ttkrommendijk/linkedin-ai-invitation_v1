# LEF campaign deployment

Hostinger Business runs the Node.js dashboard and scheduled jobs. The OptiPlex maintains separate company and personal WhatsApp sessions. The web CRM at crm.lef.tec.br has its own deployment. The campaign hostname is campaigns.lef.tec.br.

See [Campaign outreach and WhatsApp monitoring](../docs/campaign-and-whatsapp-operations.md) for the operator workflow, delivery evidence, outage handling and performance recommendations.

## Packages

From the repository run `python campaigns/package-build.py`. It creates two source archives under `dist/campaigns`. Each contains an npm lockfile. The hosted archive includes the same CRM email renderer used by the existing Resend implementation. It contains no credentials.

## CRM database

Review and apply `supabase/migrations/20261125200541_crm_campaign_journeys.sql` followed by `supabase/migrations/20261125210728_crm_contact_campaign_exclusion.sql` and `supabase/migrations/20261125212159_crm_automatic_outreach_switch.sql`, `supabase/migrations/20261125235500_campaign_channel_attempt_limits.sql` and `supabase/migrations/20261125235900_campaign_bridge_token_hash.sql` and `supabase/migrations/20261126003000_campaign_send_window.sql` to the CRM project after checking it against that project's current schema. It depends on the existing CRM email tables, sender configuration and callback. Do not apply unrelated pending migrations as part of installation.

The migration creates the private schema and grant-only role. As the database administrator, bind the existing confirmed CRM owner and create a separate runtime login. Set its password through a secure database password prompt or secret-management workflow.

```sql
insert into lef_journey.installation(owner_id)
values ('7c17efbe-d8bf-4012-96b5-5d9a29968fcb');
create role lef_campaign_app login inherit;
grant lef_campaign_runtime to lef_campaign_app;
```

Use this login in a TLS-verified Supabase Postgres connection. Direct or session-pooler connectivity is sufficient. For the session pooler use the project-specific host and the username form shown by Supabase for custom database users. Keep administrator and service-role credentials out of Hostinger. Use the Supabase CA if your runtime needs it. A connection URL with SSL options that override certificate verification is unsuitable.

## Hostinger Business

1. Use the created campaigns.lef.tec.br site as the Node.js deployment target with HTTPS. Upload `lef-campaigns-hostinger.zip`. Select Node.js 22.15+ or 24, npm, entry file `server.js`, and start command `npm start`. No build command is necessary. Use `npm ci --omit=dev` for a manual installation. The app listens on the platform's PORT.
2. Set the following server environment variables. Use the same settings in the scheduled job. Keep secret values in hPanel or a private environment file.
3. Apply `supabase/migrations/20261126011000_campaign_mail_service.sql` and deploy `lef-campaign-mail` in the CRM Supabase project. The function authenticates each operation with a single-use ticket from the private campaign schema (deploy with gateway JWT verification disabled). The existing Microsoft 365 connection must match the CRM reply address. Preview also synchronizes enrolled contacts' replies. Hostinger receives the filtered messages and paging checkpoint. Supabase retains the Microsoft and Resend credentials.
4. Apply `supabase/migrations/20261126011500_campaign_hourly_inbox.sql`. In hPanel Cron Jobs schedule `campaigns/inbox.js` hourly and `campaigns/tick.js` every five minutes using the Node executable and active release path shown for the website. Load the same env file explicitly. The command takes the form `<node> --env-file=<private env file> <active release>/campaigns/tick.js`. In live mode each five-minute tick checks for work every 15 seconds during the sending window and exits before the next launch under normal provider latency. Preview holds one draft per campaign until it is released or cancelled. Apply 20261126070000_one_pending_touch_per_campaign before deploying the rolling planner. hPanel schedules in UTC. The application enforces the configured local working hours at dispatch.
5. Open the new HTTPS address. Sign in with the existing confirmed CRM owner's Supabase credentials. Create or select an outreach campaign, and save its name, brief and limits. In Pessoas add individuals or confirm a filtered snapshot of contacts, optionally using a CRM tag. Tag changes do not modify enrollment. Apply the explicit campaign membership migration (20261126060000) before deploying this version. Available channels are determined from current CRM addresses, exclusions and suppressions. Search Personal exclusions to block a person across campaigns. The CRM person detail also offers an **Automatic outreach** switch in the campaign section, including for people outside any campaign. Both screens use the same exclusion record. Activate in preview to see the first agent decisions.

| Setting | Purpose |
|---|---|
| DATABASE_URL, optional DB_CA_PEM | Restricted Postgres connection and trusted CA in PEM format |
| CRM_OWNER_ID | Same confirmed owner UUID as the installation binding |
| SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY | Existing CRM project and Auth project key |
| OPENAI_API_KEY, OPENAI_MODEL | Server-side model access with JSON object output |
| RESEND_API_KEY | Optional independent direct sender. Omit for shared CRM delivery. |
| GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_MAILBOX | Optional independent inbox using a Microsoft public-client registration allowing device code, delegated User.Read and Mail.Read with offline_access, and the existing sender's Reply-To mailbox |
| MAIL_TOKEN_KEY | Independent inbox only. Omit for the shared Outlook connection. Base64 encoding of 32 random bytes. Back up privately. A replacement key requires pairing the mailbox again. |
| BRIDGE_TOKEN | Random secret of at least 32 bytes on Linux. Hostinger can use either the same environment variable or the SHA-256 digest registered in lef_journey.installation.bridge_token_hash |
| OUTREACH_LIVE | Default false. Set true in both runtimes only for an intended live pilot, then explicitly activate the live campaign in the dashboard. Preview activation grants no live authority. |
| CAMPAIGN_TIMEZONE, START_HOUR, END_HOUR | Defaults to America/Sao_Paulo, 9 and 18 on weekdays. The dashboard can select any sending days. Saving a different window recalculates queued drafts across campaigns. Existing drafts created before the earliest-send field was introduced use the previously scheduled time as their lower bound |
| DAILY_LIMIT, EMAIL_LIMIT, WHATSAPP_LIMIT, MIN_GAP_MINUTES | Defaults to 20 people total, 12 email, 8 WhatsApp and a 12-minute minimum gap. Additional spacing varies per touch. The combined cap supports up to 40 and each channel supports up to 20 per day. EMAIL_HOURLY_LIMIT and WHATSAPP_HOURLY_LIMIT each default to 10 per rolling hour. All campaigns share these limits. The dashboard can override the initial values under Sending hours and limits. |

Use a private password manager or `openssl rand -base64 32` separately for each new secret. The existing Supabase email event endpoint continues to receive Resend events and unsubscribe requests. No additional public callback or webhook secret is needed on Hostinger. The inbox reader polls Microsoft Graph. It reads Inbox and tracks changes with a durable delta cursor. Mailbox rules that move replies immediately to another folder need to be accounted for during the pilot. Current campaign sign-in keeps the user access token only in memory. Sign in again after expiration.

## Linux OptiPlex

Use a separate unprivileged system user `lef-whatsapp`, application directory `/opt/lef-whatsapp`, private state directory `/var/lib/lef-whatsapp` (0700), and `/etc/lef-whatsapp.env` readable only by the administrator and service user. Leave ESM deployment and its services independent.

Extract `lef-whatsapp-linux.zip` in the application directory and run `npm ci --omit=dev` there with Node 22.15+ or 24. Confirm the Node path in `lef-whatsapp.service`. Configure `CAMPAIGN_ORIGIN` to the dashboard HTTPS origin, `BRIDGE_TOKEN` to the same secret and `BRIDGE_STATE_DIR=/var/lib/lef-whatsapp`. The Linux machine initiates HTTPS connections and needs no public inbound port.

For first pairing, run the bridge in an interactive private TTY as the service user, with those environment variables loaded. Scan the displayed QR code from WhatsApp's Linked devices screen. A restart can be requested after pairing. Exit the foreground process before starting the supplied systemd unit. The service uses the same private SQLite file for credentials, Signal keys, outbound attempt IDs and pending receipts. Start only one instance for the account. A logout exits with code 77 and requires interactive relinking. Acknowledged sends wait for a matching WhatsApp status event. Ambiguous outcomes remain visible for review. Baileys is an unofficial client and a working test cannot establish account safety.

A user-level installation can also run under a lingering Linux account with the app, runtime, environment file and private state in `~/.local/share/lef-whatsapp`. Inspect it with `systemctl --user status lef-whatsapp`. To display a rotating QR over SSH, set `BRIDGE_PAIRING_FILE` to a file in the private state directory. The bridge writes a terminal QR there until pairing completes. Keep this file and its contents private.

## Verification and release

### Branded links and attribution

Deploy only after the local Campaign and Website preview has been validated. The database migration for this feature is
`supabase/migrations/20261208212230_campaign_marketing_attribution.sql`. Apply it to CRM after checking the existing restricted
`lef_campaign_runtime` role. Run it in a transaction and leave the schema outside the Supabase Data API.

1. The Hostinger release uses the existing certificate-verified `DATABASE_URL`. Resolver lookups and writes use
   separate pools and assume `lef_attribution_resolver` for the duration of each transaction. A separate login with
   that role can instead be configured through `ATTRIBUTION_DATABASE_URL`.
2. In Hostinger, the Website reads its existing inquiry credential from private `secrets.php` and derives a separate key
   for time-limited resolver request signatures. Campaign verifies them using the stored Website credential digest.
   A dedicated `ATTRIBUTION_WEBSITE_KEY` can instead be set in Campaign and the Website's private environment or
   `secrets.php` array. The Website requires PHP cURL. The production public origin defaults to `https://lef.tec.br`.
3. Schedule `select lef_attribution.purge_expired_measurements();` daily using the existing Supabase Cron scheduler and a
   database owner that may execute it. Confirm a successful job run and the approved retention settings. This routine removes
   access rows older than 90 days and audit rows older than 12 months. Published code reservations stay in place.
4. Deploy Campaign, confirm `/prospeccao` and `/atribuicao` as the owner, and confirm the resolver rejects unauthenticated calls.
   Deploy the Website handler and rewrite next. Exclude `/go/` from edge caching, apply hosting/CDN rate limits where available,
   and verify that a recorded access and a destination edit behave as expected. Monitor Campaign logs for access-write
   failures. The handler skips HEAD requests that reach it as HEAD. The Hostinger CDN can forward a public HEAD request
   as GET, which then appears in the origin access count.
5. Create and activate `ia01` through **Links e atribuição** after the approved rollout. Follow the ADR's pilot data and
   verify the exact 302 Location and a count increment before using the public URL. Deactivate an issued link to suspend it
   while preserving its history.

### Assistent publication links

Use the existing LEF Assistent Projects tools to prepare links for one to ten open publication actions. Supply the
Campaign slug, a permitted destination, a unique UTM content label and publication metadata. You can also attach an
existing short link by ID. Use the same action and placement when retrying. The default placement is `primary`.

- `prepare_campaign_links` returns created, attached or existing links and independent per-item outcomes.
  Activate selected links through **Links e atribuição** or `activate_campaign_links` when ready.
- `get_campaign_links` lists marketing campaigns or summarizes recorded redirect accesses by campaign or action.
  It defaults to the last seven calendar days in São Paulo. Supply both dates for a different window within retention.
  Each link includes its current version for activation.
- `insert_campaign_link_in_draft` replaces a single `{{campaign_link}}` placeholder in an open action after explicit
  confirmation. For another placement, use `{{campaign_link:PLACEMENT}}`. Pass the exact action `updated_at` read from
  Projects, including fractional seconds. The action's existing details, deadline and approval workflow remain authoritative.

Release migration `20261208220344_campaign_assistent_publication_links.sql` in the existing CRM database, then release
Campaign. Deploy the Projects MCP candidate before publishing its tool definitions in Unified. Validate the catalog with
`deno run --allow-read --allow-env scripts/validate-lef-mcp-catalog.ts --legacy-only --check`.
Projects authenticates the LEF user and forwards the same bearer token to Campaign for its owner check.
The draft RPC is limited to Projects' service role and checks ownership and the exact draft revision.
The migration requires the deployed Projects action identity constraint and the social publication approval tables.

After release, check the existing Assistent connection for the three new tools. Use a disposable open action to
verify creation, repeated preparation, draft insertion, rejection of approved actions and access summary lookup.
Roll back the Projects and Unified bundles to withdraw the tools if needed. Keep links, action associations and audit history.

Phase 3 went live on 2026-12-08 with Hostinger build `01a257af-5458-7e1c-91ef-636edfecd74f`, Projects MCP v18 and
Unified MCP v10. The authenticated Unified diagnostics reported 134 tools. A rolled-back production draft probe verified
the Projects RPC and produced no publication approval or scheduled job.

### Link activation and exact draft URL replacement

- `activate_campaign_links` accepts one to ten `{link_id, expected_version}` pairs and explicit confirmation.
  Campaign uses its existing audited update and independent transactions. Active links return `already_active`.
  Stale or expired links require a fresh read. Activation changes redirect availability.
- `replace_campaign_link_in_publication` accepts the exact action `updated_at`, placement, and literal existing article URL.
  It verifies the Campaign association and current destination, replaces one whole URL in the draft, and marks the copy
  for fresh review. Projects keeps the earlier revision and approval notes in its audit event. If the action has a
  current dispatch record, including `ready`, it returns `publication_locked`. Existing publication and provider workflows
  govern any reconciliation.
- Activate and review the revised copy before separately authorizing publication. Both tool calls preserve the existing
  schedule and leave dispatch to its existing explicitly authorized workflow.

Release `20261208230052_campaign_link_activation_and_replacement.sql`, then Campaign, then Projects, then Unified.
Verify 136 tools with the other batch flags disabled. To roll back the interface, withdraw the two tools from Unified
before restoring Projects and Campaign. Retain activated links and audit history under the existing owner controls.

Production release on 2026-12-08 used Campaign build `01a257e4-ac32-7185-a021-785ab4e32fcb`, Projects MCP v19 and Unified
MCP v11. The connected diagnostics returned 136 tools. A rolled-back replacement fixture verified the database mutation
and left no publication records. The hosted Campaign API returned 401 for an anonymous activation attempt.

### Outreach release checks

Run `npm ci --prefix campaigns` and `npm test --prefix campaigns`. The regression suite uses an isolated PostgreSQL-compatible database, the real migration and simulated providers. It never requires customer credentials. Open the dashboard in preview and inspect the chosen channels and drafts before enabling any live campaign.

Use an owner-controlled test contact for the first live email and WhatsApp attempts. Confirm mailbox reply detection, one-click unsubscribe, the WhatsApp server acknowledgement, reconnect and replay behavior, and personal exclusions. Inspect the actual Supabase owner and role privileges after migration. Confirm hPanel cron starts with the expected secrets. Apply the 20261126020000_campaign_whatsapp_phone.sql migration before deploying the worker. Campaigns interpret domestic numbers with an area code as Brazilian, accept Brazil country code 55 with or without a plus, and accept other international numbers with an explicit plus. Formatting is removed at use. Invalid numbers are skipped for WhatsApp. Current scheduling uses the configured campaign timezone. Agent evidence is bounded to recent available messages and CRM notes. The system does not fetch live LinkedIn profiles.

An unsubscribe immediately blocks the email address through the CRM handler. The scheduler also records a person-level exclusion for a campaign recipient who unsubscribes. A personal exclusion or reply blocks further queued releases. A message already submitted to a provider cannot be recalled. If a confirmed result arrives later, the system can reconcile the original submission. Campaign pauses and offline periods leave work durable in Postgres. For an uncertain submission, independently check the provider or chat before recording the outcome in the dashboard.

Hostinger documents [Node.js runtime limits](https://www.hostinger.com/support/hostinger-node-js-limits-for-web-and-cloud-plans/) and [Node.js cron setup](https://www.hostinger.com/support/how-to-run-cron-jobs-for-node-js-websites-at-hostinger/). Microsoft documents [device authorization](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-device-code) and [message delta queries](https://learn.microsoft.com/en-us/graph/delta-query-messages).

## Personal WhatsApp sender

The owner can link a second WhatsApp account in web CRM Configuration. The personal user service has its own state directory and bearer secret. Provision its SHA-256 digest for the verified user in the private personal_whatsapp table, and set installation.campaign_phone to the linked company number. Use BRIDGE_EXPECTED_ACCOUNT on the company service to pin that account. The personal env file supplies CAMPAIGN_ORIGIN and its individual BRIDGE_TOKEN. Install lef-whatsapp-personal.service as a user unit alongside the existing campaign service. The worker waits for a pairing request from Configuration and publishes a short-lived phone-link code. It has access only to jobs assigned to its account. Explicit WhatsApp replies quoting its CRM messages are attached to the original contact after checking the destination and provider message reference.

## WhatsApp conversation history

The CRM owner can explicitly select an existing contact for monitoring on a linked personal sender. The selection in `lef_journey.whatsapp_monitor` binds the owner, sender user, sender phone, person and destination, with a start time. Both directions appear in the person's CRM notes as events reach the linked device.

After WhatsApp acknowledges a manual CRM send, the linked device journals subsequent one-to-one messages it receives for that sender number and contact number. The hosted service checks the acknowledged send, current CRM phone and contact before recording a dated Sent or Received WhatsApp note. The same CRM notes feed campaign drafting. Media without captions is represented by its type. Opening a wa.me link does not start tracking. Coverage depends on events delivered to the linked device, including available history on reconnect. Old jobs without a recorded sender number cannot establish a conversation.
