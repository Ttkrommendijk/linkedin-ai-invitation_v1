# Implementation plan for CRM tags and outreach campaigns

CRM users classify people with tags. At campaigns.lef.tec.br, the campaign owner creates a named campaign, defines its objective and enrolls people. A person can carry several tags and participate in several campaigns. Opening their CRM record shows which campaigns they belong to and when the next automatic message is due.

## 1. Establish the migration baseline

- Record the membership ownership change in an ADR in the Personal assistant repository, extending ADR 0028. Inventory existing CRM readers and writers, including the extension, web CRM, CRM MCP and capture/import integrations. Keep their current public table names, RPC parameters and message contracts compatible.
- Inventory the production campaign IDs, members, tag assignments, exclusions, pending touches, authorizations and historical message links. The investigation found 13 unarchived CRM groupings, 1,637 assignments and one outreach campaign with 188 member records. Refresh the baseline at cutover because the worker continues planning.
- Compare each existing journey member with current CRM membership, archive state and exclusions. Record differences by person before switching eligibility. Historical membership alone must never reactivate someone removed from the old audience.

## 2. Make outreach campaigns independent

- Reuse the private campaign ID in `lef_journey.campaign`. Add an independent display name, backfill the existing name and allow new campaigns to have no legacy grouping reference. Keep the existing HDI campaign ID, member IDs, schedules, agent decisions and delivery history.
- Use `lef_journey.member` for explicit enrollment. Record withdrawal separately from agent decisions such as waiting, review or stopped. On removal, retain history and cancel queued work for that person in that campaign in the same transaction. Repeated enrollment requests must be idempotent. Re-running a filter must preserve existing reply holds and attempt counts.
- Keep CRM email history attributable to the outreach campaign through its touch ID or an explicit journey reference. Audit every use of the legacy email campaign foreign key, including the database mail-release function. Backfill attribution only where the existing touch proves the link.
- Introduce owner-scoped reads for campaign selection, audience search and CRM person detail. Return the actual queued touch, channel, timestamp and effective delivery state. Fetch message content by authorized touch ID when opened. Keep the private schema behind the existing access boundary.

## 3. Switch scheduling and delivery to explicit membership

- Replace audience imports during campaign save and worker ticks. Check explicit enrollment during agent planning, reservation, email release and WhatsApp handoff. Recheck enrollment and exclusions at final release. A withdrawal after provider submission must preserve the actual delivery outcome.
- Keep the existing shared hourly and daily pacing, per-person attempt limits and single open touch per person across campaigns. A second enrollment can wait while another campaign has the next message. Use the existing global block and unsubscribe rules across both channels. Legacy CRM status stays outside eligibility decisions.
- Trace inbound email, WhatsApp, engagement callbacks and CRM reminders through the cutover. Attribute a reply to the originating touch when identifiable. Proposed default for an ambiguous cross-campaign reply is to hold pending outreach to that person and create one CRM follow-up for the inbound event. Confirm this rule in the ADR.

## 4. Build campaign and audience management

- At campaigns.lef.tec.br, support creating an empty campaign, editing its name, objective and limits, and activating preview or live delivery through the existing controls. A name edit or audience addition preserves existing drafts. An objective change follows the existing pause and draft-regeneration flow.
- In **Add people**, support searching for an individual or selecting all people matching filters. Start with tag, company and available channel. Show matched, already enrolled, globally blocked and addable counts. Apply the same owner-scoped predicate across all result pages. Add each distinct selected person once, rechecking exclusions at commit and returning actual added/skipped counts.
- Proposed default is a one-time selection. The preview identifies the matching people, and confirmation enrolls that selection. Later tag edits have no enrollment side effects. The owner can rerun the filter to add new matches.

## 5. Update CRM labels and person details

- Rename existing CRM grouping controls to **Tags** in the extension and hosted CRM, including assignment, creation, filters and the company view. Preserve existing names, colors, assignments and the person-level automatic outreach switch.
- Directly below the person's name, show the next queued action with channel, campaign, absolute local time and a relative time when useful. Example live text: **WhatsApp hoje às 14h35 · em 40 min**. **Ver mensagem** opens the exact scheduled content. A preview should say **Prévia para hoje às 14h35 · envio desativado**.
- List all enrolled campaigns separately from tags. For each, show the actual state, including awaiting planning, paused, replied or globally blocked. Suppress future-send wording whenever delivery is disabled or the touch has moved out of the queue. Refresh on opening the record and after relevant changes. Use the same read contract for the extension and web CRM detail bridge.

## 6. Verify and roll out

1. Exercise the migrations, runtime, RPCs and both CRM clients against a test audience. Add an untagged person, remove a tagged person and run the worker twice. Verify only the enrolled, eligible person gets a draft. Test duplicate bulk submissions, results spanning multiple pages, two campaigns sharing a person, global opt-out after scheduling, and removal concurrent with dispatch.
2. Verify person detail against the dashboard for preview, live-ready, rescheduled, cancelled, responded and blocked examples. Verify historical messages, open/click events and CRM reminders still resolve. Exercise delivery through test adapters.
3. Deploy additive schema changes first, followed by compatible application and database release code. Deploy the hosted campaign app through the Hostinger connector. Coordinate the dashboard, background jobs, CRM web client and extension versions. Quiesce planning and claiming during the final reconciliation, account for in-flight submissions, then switch membership reads and enable the new enrollment controls together.
4. Resume in preview and compare the HDI baseline by ID. Require zero unexplained newly eligible people, missing historical touches or duplicate reservations. Verify the first worker runs, membership edits and hourly/daily caps. Live activation remains a separate owner action.
5. If reconciliation fails, pause planning and release, retain all memberships, exclusions and delivery history, and disable the new enrollment controls. Only restore legacy audience reads for campaigns whose eligibility still matches the legacy audience. Independently enrolled campaigns remain paused until reconciled.
