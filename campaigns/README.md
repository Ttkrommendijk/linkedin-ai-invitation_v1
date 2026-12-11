# LEF campaign deployment

Hostinger Business runs the Node.js dashboard and scheduled jobs. The OptiPlex maintains separate company and personal WhatsApp sessions. The web CRM at crm.lef.tec.br has its own deployment. The campaign hostname is campaigns.lef.tec.br.

See [Campaign outreach and WhatsApp monitoring](../docs/campaign-and-whatsapp-operations.md) for the operator workflow, delivery evidence, outage handling and performance recommendations.

## Packages

From the repository run `python campaigns/package-build.py`. It creates the Hostinger and Linux WhatsApp source archives under `dist/campaigns`. Both archives include npm lockfiles. The hosted archive includes the same CRM email renderer used by the existing Resend implementation. Credentials are configured at runtime.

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
4. Apply `supabase/migrations/20261126011500_campaign_hourly_inbox.sql`. In hPanel Cron Jobs schedule `campaigns/inbox.js` hourly and `campaigns/tick.js` every five minutes using the Node executable and active release path shown for the website. Load the same env file explicitly. The command takes the form `<node> --env-file=<private env file> <active release>/campaigns/tick.js`. In live mode each five-minute tick checks for work every 15 seconds during the sending window and exits before the next launch under normal provider latency. Preview holds one draft per enabled channel per campaign. Apply the campaign migrations through `20261209144755_campaign_pending_touch_per_channel.sql` before deploying this planner. hPanel schedules in UTC. The application enforces the configured local working hours at dispatch.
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
| DAILY_LIMIT, EMAIL_LIMIT, WHATSAPP_LIMIT, MIN_GAP_MINUTES | Defaults to 20 people total, 12 email, 8 WhatsApp and a 12-minute minimum gap. Additional spacing varies per touch. The combined email and WhatsApp cap supports up to 40 per day. The email cap can be set as high as 40 and the WhatsApp cap as high as 20. EMAIL_HOURLY_LIMIT and WHATSAPP_HOURLY_LIMIT each default to 10 per rolling hour. All campaigns share these limits. The dashboard can override the initial values under Sending hours and limits. |

Use a private password manager or `openssl rand -base64 32` separately for each new secret. The existing Supabase email event endpoint continues to receive Resend events and unsubscribe requests. No additional public callback or webhook secret is needed on Hostinger. The inbox reader polls Microsoft Graph. It reads Inbox and tracks changes with a durable delta cursor. Mailbox rules that move replies immediately to another folder need to be accounted for during the pilot. The dashboard keeps the access token in memory and restores the browser session through a secure HttpOnly refresh cookie. Signing out clears the cookie.

## Linux OptiPlex

Use a separate unprivileged system user `lef-whatsapp`, application directory `/opt/lef-whatsapp`, private state directory `/var/lib/lef-whatsapp` (0700), and `/etc/lef-whatsapp.env` readable only by the administrator and service user. Leave ESM deployment and its services independent.

Extract `lef-whatsapp-linux.zip` in the application directory and run `npm ci --omit=dev` there with Node 22.15+ or 24. Confirm the Node path in `lef-whatsapp.service`. Configure `CAMPAIGN_ORIGIN` to the dashboard HTTPS origin, `BRIDGE_TOKEN` to the same secret and `BRIDGE_STATE_DIR=/var/lib/lef-whatsapp`. The Linux machine initiates HTTPS connections and needs no public inbound port.

For first pairing, run the bridge in an interactive private TTY as the service user, with those environment variables loaded. Scan the displayed QR code from WhatsApp's Linked devices screen. A restart can be requested after pairing. Exit the foreground process before starting the supplied systemd unit. The service uses the same private SQLite file for credentials, Signal keys, outbound attempt IDs and pending receipts. Start only one instance for the account. A logout exits with code 77 and requires interactive relinking. Acknowledged sends wait for a matching WhatsApp status event. Ambiguous outcomes remain visible for review. Baileys is an unofficial client and a working test cannot establish account safety.

A user-level installation can also run under a lingering Linux account with the app, runtime, environment file and private state in `~/.local/share/lef-whatsapp`. Inspect it with `systemctl --user status lef-whatsapp`. To display a rotating QR over SSH, set `BRIDGE_PAIRING_FILE` to a file in the private state directory. The bridge writes a terminal QR there until pairing completes. Keep this file and its contents private.

## Verification and release

Run `npm ci --prefix campaigns` and `npm test --prefix campaigns`. The regression suite uses an isolated PostgreSQL-compatible database, the real migration and simulated providers. It never requires customer credentials. Open the dashboard in preview and inspect the chosen channels and drafts before enabling any live campaign.

Use an owner-controlled test contact for the first live email and WhatsApp attempts. Confirm mailbox reply detection, one-click unsubscribe, the WhatsApp server acknowledgement, reconnect and replay behavior, and personal exclusions. Inspect the actual Supabase owner and role privileges after migration. Confirm hPanel cron starts with the expected secrets. Apply the 20261126020000_campaign_whatsapp_phone.sql migration before deploying the worker. Campaigns interpret domestic numbers with an area code as Brazilian, accept Brazil country code 55 with or without a plus, and accept other international numbers with an explicit plus. Formatting is removed at use. Invalid numbers are skipped for WhatsApp. Current scheduling uses the configured campaign timezone. Agent evidence is bounded to recent available messages and CRM notes. The system does not fetch live LinkedIn profiles.

An unsubscribe immediately blocks the email address through the CRM handler. The scheduler also records a person-level exclusion for a campaign recipient who unsubscribes. A personal exclusion or reply blocks further queued releases. A message already submitted to a provider cannot be recalled. If a confirmed result arrives later, the system can reconcile the original submission. Campaign pauses and offline periods leave work durable in Postgres. For an uncertain submission, independently check the provider or chat before recording the outcome in the dashboard.

Hostinger documents [Node.js runtime limits](https://www.hostinger.com/support/hostinger-node-js-limits-for-web-and-cloud-plans/) and [Node.js cron setup](https://www.hostinger.com/support/how-to-run-cron-jobs-for-node-js-websites-at-hostinger/). Microsoft documents [device authorization](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-device-code) and [message delta queries](https://learn.microsoft.com/en-us/graph/delta-query-messages).

## Personal WhatsApp sender

The owner can link a second WhatsApp account in web CRM Configuration. The personal user service has its own state directory and bearer secret. Provision its SHA-256 digest for the verified user in the private personal_whatsapp table, and set installation.campaign_phone to the linked company number. Use BRIDGE_EXPECTED_ACCOUNT on the company service to pin that account. The personal env file supplies CAMPAIGN_ORIGIN and its individual BRIDGE_TOKEN. Install lef-whatsapp-personal.service as a user unit alongside the existing campaign service. The worker waits for a pairing request from Configuration and publishes a short-lived phone-link code. It has access only to jobs assigned to its account. Explicit WhatsApp replies quoting its CRM messages are attached to the original contact after checking the destination and provider message reference.

## WhatsApp conversation history

The CRM owner can explicitly select an existing contact for monitoring on a linked personal sender. The selection in `lef_journey.whatsapp_monitor` binds the owner, sender user, sender phone, person and destination, with a start time. Both directions appear in the person's CRM notes as events reach the linked device.

After WhatsApp acknowledges a manual CRM send, the linked device journals subsequent one-to-one messages it receives for that sender number and contact number. The hosted service checks the acknowledged send, current CRM phone and contact before recording a dated Sent or Received WhatsApp note. The same CRM notes feed campaign drafting. Media without captions is represented by its type. Opening a wa.me link does not start tracking. Coverage depends on events delivered to the linked device, including available history on reconnect. Old jobs without a recorded sender number cannot establish a conversation.

### LinkedIn context for campaign messages

Before deciding or drafting an email, WhatsApp message, or LinkedIn DM, the planner checks for a CRM LinkedIn snapshot from the past two calendar months. When the contact has a LinkedIn profile URL and the profile worker is online, the planner waits up to two minutes for a missing or expired snapshot to be refreshed. It supplies a fresh snapshot to both steps. Other candidates remain eligible during the wait. The planner uses CRM context when a fresh profile is unavailable and can retry enrichment for that member after one day. Refreshes do not count as outreach attempts.

The OptiPlex user timer calls the authenticated campaign bridge. An idle check launches no browser. Each claim opens one dedicated headless Chromium profile, invokes the LEF extension extractor on one profile page, closes Chromium, and returns the result. The campaign checks the CRM owner, membership, exclusion and LinkedIn URL before writing. A sign-in redirect or incomplete page leaves the saved snapshot intact.

The profile refresh worker uses the existing LEF runtime and the campaign bridge environment. Install `linux/linkedin_refresh.py` under `~/.local/share/lef-profile/` and the three `lef-profile-*` units under `~/.config/systemd/user/`. Run `systemctl --user daemon-reload`. For first sign-in or session renewal, run `systemctl --user start --no-block lef-profile-signin.service` and sign in on the LEF virtual desktop. Reaching the LinkedIn feed closes the sign-in browser and enables the timer. Use `journalctl --user -u lef-profile-refresh.service` for worker results.

For optional session recovery, run `~/projects/.lef-runtime/current/venv/bin/python ~/.local/share/lef-profile/linkedin_recovery.py configure` from a private interactive terminal as the Linux worker user. The worker binds recovery to the last verified LinkedIn account. Sign in first if the worker has never verified one. The masked prompts store an encrypted systemd user credential on Ubuntu. The optional Teams Workflow URL must already be set up for the intended private chat.

When a worker observes LinkedIn's sign-in page, it holds LinkedIn work and starts `lef-linkedin-recovery.service` once. The service uses the normal LinkedIn sign-in form and checks the original account again after Chromium restarts. A verification challenge leaves work held for manual sign-in. An alert goes to Teams when a Workflow URL is configured. Use `journalctl --user -u lef-linkedin-recovery.service` to check the outcome. Moving the encrypted credential out of `~/.local/share/lef-profile/credentials/` disables automated recovery. Email and WhatsApp continue on their own schedules.

The campaign LinkedIn connector uses the verified CRM recipient identity and a local authenticated session for direct API delivery. Install the Python files and `linkedin-recipient.js` from `lef-linkedin-linux.zip` under `~/.local/share/lef-profile/`. Install the service and timer units under `~/.config/systemd/user/`, reload the user units, and enable the timers. The refresh and messaging services share a browser-profile lock when either needs Chromium.

Apply `20261211020416_linkedin_delivery_identity.sql` before rolling out the hosted campaign package, Linux worker, and extension. Keep the Linux API session file alongside the private worker state. The first usable profile verification on Linux can seed the session for later browser-free delivery.

To verify a test recipient without sending, run `~/projects/.lef-runtime/current/venv/bin/python ~/.local/share/lef-profile/linkedin_dm.py --check-profile <LinkedIn profile URL>`. For a live test, enable LinkedIn DMs for the intended campaign, set the LinkedIn daily limit, and activate live sending. The worker checks the scheduled recipient and active campaign again before dispatch. It verifies the send in conversation history before reporting delivery. Keep the private SQLite journal at `~/projects/.lef-runtime/state/campaign-linkedin-dm.sqlite3` with the runtime state for readback and reply monitoring. The worker only attempts readback after an uncertain submission. [Campaign rollout plan](../docs/engineering/multichannel-campaign-plan.md)
