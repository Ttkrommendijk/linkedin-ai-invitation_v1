# Multichannel campaign rollout plan

**Status:** Phase 1 and Phase 2 draft planning and review are live on Hostinger. The direct LinkedIn connector is installed on Linux. A one-contact campaign verified sending a first DM and recording the recipient's reply. Connection and Page follow invitations remain planned.

Extend the existing campaign planner so the owner can set shared sending limits, give each channel its own writing instructions, and guide the agent's choice of next action. Roll out the revised planner on email and WhatsApp first, then add LinkedIn to the same campaign timeline.

**Release 1** moves the shared settings and introduces the new prompts and planner for email and WhatsApp. Validate those changes in HDI preview before activation. **Release 2** adds the LinkedIn actions, approvals, and outcomes using the same planner. Pilot each LinkedIn action independently.

## Current behavior

Campaigns have an objective, offer, and tone in one brief, alongside per-person email and WhatsApp limits and a minimum interval between touches. Phase 1 puts shared sending settings in **Configuration** and gives campaigns that use separate prompts a two-step planner. Existing campaigns can keep the legacy one-call planner and its manual LinkedIn suggestion until adoption. The standalone Windows client has its own invitation and first-message workflows. [Campaign dashboard](../../campaigns/public/index.html) · [Campaign agent](../../campaigns/agent.js) · [Campaign operations](../campaign-and-whatsapp-operations.md) · [LinkedIn message workflow](../linkedin-message-node.md)

The campaign planner migration was applied on 2026-12-09. Hostinger build `01a25b17-657b-71ba-8016-04d41b93643f` serves Phase 1 together with the existing **Prospecção** and **Links e atribuição** areas. The deployed assets matched the release archive, the dashboard APIs required sign-in, and two existing branded links redirected successfully. [Campaign planner migration](../../supabase/migrations/20261209133557_campaign_planner_prompts.sql) · [Live campaign dashboard](https://campaigns.lef.tec.br/) · [Links and attribution](https://campaigns.lef.tec.br/atribuicao)

For HDI, enable **Use separate campaign prompts**, save the brief, and activate preview. Open **Pessoas** and use **Prévia da próxima ação** to check the action, reason, timing, and copy for an enrolled person. Authorize live sends separately after reviewing the preview.

Hostinger build `01a25b2f-ed2e-7e35-a13e-ec081a2c58ab` went live on 2026-12-09. Both main dashboard areas and two existing branded redirects passed production checks. The LinkedIn DM limit defaults to zero, and the channel was disabled for all campaigns at publication. Sending and monitoring require the updated Windows launcher.

**Enable LinkedIn DMs** lets the planner consider a first DM to a recorded first-degree connection when the separate daily limit in **Configuration** is positive. **Pessoas** shows the planned copy. The direct connector will need a way to verify the recipient, send the exact reviewed text, and read replies in the resulting conversation. A verified reply creates a CRM interaction and reminder and holds queued follow-ups for its originating campaign. [Campaign DM migration](../../supabase/migrations/20261209142253_campaign_linkedin_dm_replies.sql) · [Dashboard approval migration](../../supabase/migrations/20261209150152_campaign_dashboard_linkedin_approval.sql)

## 1. Move shared limits into Configuration

Add a **Configuration** page to the campaign dashboard, independent of the selected campaign. Move the combined email and WhatsApp daily cap, per-channel caps, sending days and hours, and minimum spacing into that page. When LinkedIn DMs are added, give them a separate sending limit across campaigns. Keep the campaign brief, enabled channels, per-person attempt limits, and minimum interval between touches in **Campaign settings**. Reuse the existing owner-wide saved values and recalculate queued times when the owner changes the limits. [Current settings handlers](../../campaigns/server.js) · [Scheduling rules](../../campaigns/slots.js)

- Move the existing pacing form and its browser bindings into the Configuration view. Keep `/api/pacing` as the save path and keep saving a campaign independent of saving pacing.
- Verify that the Configuration view works with no campaign selected, the same saved values appear after switching campaigns, and a changed limit recalculates existing queued times across campaigns.

## 2. Add channel prompts and a next-action prompt

Keep the campaign objective, offer, and tone as the shared brief. Add campaign-level fields for next-action strategy, email objective and template guidance, WhatsApp objective and message guidance, and LinkedIn message guidance. Existing campaigns should start with defaults derived from their current brief and writing rules. Use the existing pause, preview, and reauthorization flow when the brief or prompts change, and regenerate affected queued drafts under the revised settings. [Current prompt and writing rules](../../campaigns/agent.js) · [Campaign configuration](../../campaigns/server.js)

- Add optional fields to the existing private campaign configuration and extend the dashboard read and save paths. Keep `lef_journey` behind its current owner-scoped service boundary. Existing campaigns continue to use their current behavior until the owner previews and adopts the revised configuration. [Campaign schema](../../supabase/migrations/20261125200541_crm_campaign_journeys.sql) · [Supabase API access](https://supabase.com/docs/guides/api/securing-your-api)
- Track the effective configuration revision on decisions, drafts, and authorizations so a prompt edit during planning or after approval cannot release a draft from an earlier revision. Preserve the existing draft and send history on adoption.
- Verify that older campaigns load and save with their current brief and limits, and that an active HDI prompt edit holds only the affected queued drafts for regeneration and review.

## 3. Choose the next action before writing the message

Supply the planner with the campaign objective, confirmed activity and replies, documented commitments, attempts remaining, and the eligible actions with their earliest available times. Have it return one action, a short reason, and an earliest date. Run the selected channel prompt when the action needs text. Show the decision, timing, and draft in **Pessoas**. Use the existing scheduler to enforce campaign membership, exclusions, spacing, shared caps, and one open touch per person across campaigns. Recheck eligibility at release. [Campaign planner](../../campaigns/journey.js) · [Scheduling rules](../../campaigns/slots.js)

Each active campaign can prepare one message per enabled channel while the other channels have drafts or sends in progress. The strategy still decides whether to use an open channel or wait. Hostinger build `01a25b46-a666-7f43-ae69-f84ed441ea95` released this workflow on 2026-12-09. **Pessoas** shows the next email, WhatsApp message, and LinkedIn DM with each contact and earliest scheduled time, or the next review time for a deferred decision. [Queue migration](../../supabase/migrations/20261209144755_campaign_pending_touch_per_channel.sql)

Hostinger build `01a25b53-73b7-717c-911a-30ee1c580007` released dashboard draft approval on 2026-12-09. The Linux connector uses LinkedIn's internal messaging APIs. The approved one-contact campaign recorded the exact outgoing message after reading it back from LinkedIn, then recorded one inbound reply through the campaign bridge.

Hostinger build `01a25d63-f06a-7960-ada6-bee5120c5310` expanded automatic LinkedIn profile refresh to email, WhatsApp, and LinkedIn DM planning and raised the supported daily email limit to 40. The live dashboard returned HTTP 200 and shows a 40-email ceiling. Scheduled planning and inbox jobs resolve their scripts from the active release. The saved live email limit was 20 at verification.

An isolated test with synthetic responses confirmed that LEF records a repeated send confirmation once, blocks another send while delivery is uncertain, and deduplicates replies before holding follow-up. It also exposed two assumptions from the browser worker. The bridge accepts only two LinkedIn message URN formats, and monitoring stores the outgoing message ID without a separate conversation identifier. Verify the direct connector's ID formats, conversation lookup, and reply timestamps before changing the storage contract. [Current campaign bridge](../../campaigns/linkedin-dm.js)

A manual send in Chrome returned HTTP 200 with the receipt under `value`. The receipt includes `entityUrn`, both `conversationUrn` and `backendConversationUrn`, `senderUrn`, and `deliveredAt` in Unix milliseconds. An isolated test with placeholder identifiers confirmed that LEF accepts the shape of `entityUrn` after extracting it from the receipt. LEF currently records its own confirmation time and retains only the message ID.

The original Chrome history response contains messages under `data.messengerMessagesBySyncToken.elements`. The send receipt's `conversationUrn` matches both the history request's conversation argument and `conversation.entityUrn` on every returned message. The receipt's `backendConversationUrn` matches the separate `backendConversationUrn` field on those messages. Use `conversationUrn` to identify the thread for readback. The original history capture predates the send receipt and omits its message ID.

On 2026-12-09 a read-only probe on the Linux OptiPlex opened LinkedIn's feed with the existing campaign Chromium profile to initialize the session. The same conversation history request returned HTTP 200 and four messages. Every item matched the requested conversation. The result included both the Chrome test message and the exact `entityUrn` from the later manual send receipt. The probe sent no messages. The profile refresh timer was restored after the probe.

The first-message request was captured with all browser writes blocked. The Linux connector resolves the exact profile and checks for an existing conversation, claims an approved draft through the hosted campaign bridge, and journals the attempt before submission. It records campaign delivery after the history confirms the approved text, sender, and request token. The Linux timer and hosted bridge were verified with an empty live queue. A read-only check resolved the test recipient and found zero existing conversations. The installed connector also found the previous test thread by recipient and recovered its known message. [Connector deployment](../../campaigns/README.md#linkedin-context-for-campaign-messages)

On the outgoing history item, `sender.entityUrn` matches the receipt's `senderUrn`. The older inbound item includes `sender.hostIdentityUrn`, an empty `body.text`, a null `actor`, and a reshared post in `renderContent`. Sender and message content can therefore be present even when the actor or text is empty.

> Choose the eligible action most likely to advance this campaign's objective. Use the person's confirmed history and agreed dates. If the person replied, request review. A pending LinkedIn connection invitation blocks a LinkedIn DM. Consider email and WhatsApp when they remain eligible under the campaign's usual rules. Silence alone is insufficient reason to switch channels. If there is no useful next step, wait or stop and explain why.

- Keep the existing shortlist and contact selection. In `journey.js`, build the eligible action list before calling the planner. In `agent.js`, choose and validate the action first, then draft with only the relevant channel guidance. Wait, stop, review, and actions without copy finish without a drafting call.
- Preserve the existing email-first rule where it applies, and reuse current email rendering, WhatsApp delivery, and reply handling. Keep eligibility and release checks in code. Show the chosen action, reason, earliest date, and draft in the preview and person timeline. [Email-first rule](../../supabase/migrations/20261130101503_campaign_email_first.sql) · [Planner](../../campaigns/journey.js) · [Dashboard](../../campaigns/public/app.js)
- Verify that an ineligible model choice cannot enter the queue, a channel prompt cannot switch the chosen action, a changed eligibility decision invalidates the pending draft, and preview cannot dispatch.

## 4. Add LinkedIn actions to the campaign timeline

Start with an owner-reviewed queue. Show each action's recipient, rationale, and execution status alongside the existing email and WhatsApp history.

Treat connection invitations and Page follow invitations as one-time actions outside the campaign's message quotas. Check for a prior invitation across campaigns before executing either action. LinkedIn's own Page invitation credits still apply.

- **Send connection invitation.** Design the campaign approval and delivery flow for no-note invitations. Check prior invitations for the sending account and recipient, and verify the current connection and pending invitation state before execution.
- **Send LinkedIn first message.** Review the exact draft in **Pessoas** and deliver it through the direct connector to a verified first-degree connection. Apply the separate DM limit. A pending invitation makes this action ineligible at planning and release. Email and WhatsApp retain their normal eligibility.
- **Invite to follow a company Page.** Start with a manual action that identifies the exact recipient and Page. Check the Page's available invitation credits and deduplicate confirmed invitations by recipient and Page across campaigns.

The accepted authority for these flows is documented in the Personal assistant repository in ADR 0024 for connection invitations, ADR 0026 for first messages, ADR 0028 for hosted campaign delivery, and ADR 0031 for explicit enrollment. Record any expansion of LinkedIn execution authority or material integration change in a new ADR there. [Windows launcher](../windows-launcher.md) · [First-message workflow](../linkedin-message-node.md)

- Extend the existing campaign queue and timeline with explicit LinkedIn action types. Cover LinkedIn-only contacts in shortlisting when an eligible LinkedIn action is enabled. Preserve the one-open-touch rule across actions and campaigns. Once a connection invitation is confirmed sent, close the outbound touch and keep its pending acceptance as contact state so it cannot block eligible email or WhatsApp. [Campaign queue](../../campaigns/journey.js) · [Queue constraints](../../supabase/migrations/20261125200541_crm_campaign_journeys.sql)
- Enforce the DM budget at reservation and release, including across concurrent campaigns. Keep invitation records outside the message quota counters. Check the existing email-first rules when expanding the action types so recording an invitation as sent does not make a previously ineligible WhatsApp message eligible.
- Pass the reviewed recipient, exact draft and campaign action ID to the direct connector for first DMs. Record the provider's message and conversation references against that action. Reconcile uncertain sends before any retry. Design the separate connection invitation workflow before enabling it and record the target Page and owner-confirmed result for the manual Page action.

## 5. Reuse confirmed outcomes in subsequent decisions

Record verified connector outcomes. Read replies for confirmed campaign conversations and deduplicate them using the provider's message identity. Use the existing inbound review flow to hold affected follow-ups. A connection acceptance can make a first message eligible. Preserve the distinction between an invitation sent, an invitation accepted, and a Page followed. Hold uncertain sends for reconciliation before any retry. [Current inbound handling](../../campaigns/journey.js) · [Campaign operations](../campaign-and-whatsapp-operations.md)

- Link every outcome to a verified contact and, when known, its source campaign action. Reuse the existing reply review and CRM reminder flow. When the contact is known and campaign attribution is ambiguous, apply the existing cross-campaign hold.
- Verify that a connection acceptance can make a first DM eligible, that an invitation confirmation does not imply acceptance, and that a reply recorded before release holds queued outreach. Account-wide inbox sync and direct LinkedIn request execution remain later integration decisions.

## 6. Roll out through campaign preview

Use HDI in preview to compare proposed decisions, draft quality, and pacing against the current workflow. Verify that a shared limit change recalculates queued times, a prompt change regenerates affected drafts, a reply arriving after scheduling holds the next touch, overlapping campaigns preserve one open touch per person, and uncertain sends go to review.

Verify that each invitation type can be executed only once for its applicable account or Page and recipient, and that neither consumes a message quota. Exhaust the DM limit and confirm email and WhatsApp remain eligible under their own limits. Check that a pending connection invitation blocks the DM at execution while either other channel can still proceed when eligible. Enable the revised email and WhatsApp flow first, then pilot each LinkedIn action separately under its applicable approval. [Campaign operations](../campaign-and-whatsapp-operations.md) · [Existing campaign tests](../../campaigns/tests/campaigns.test.js)

- Run the existing campaign suite with `npm test --prefix campaigns` and the launcher invitation and message suites. Use fixture contacts for blocked actions, duplicate invitations, retrying an outcome report, and replies between planning and release. [Campaign test instructions](../../campaigns/README.md) · [Launcher test instructions](../windows-launcher.md)
- Release compatible storage changes before the dashboard and worker changes that use them. Exercise HDI in preview and verify membership, settings, history, and queue state before switching its planner. Confirm delivery and CRM recording with owner-controlled contacts during the LinkedIn pilot.
- If a pilot fails, pause release for the affected campaign or action, preserve outcomes and history, and reconcile already submitted actions before resuming.
