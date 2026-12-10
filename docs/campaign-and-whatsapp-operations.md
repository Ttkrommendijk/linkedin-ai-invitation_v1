# Campaign outreach and WhatsApp conversation monitoring

Current operation as of 26 November 2026.

**CRM web app.** Open the CRM in a desktop or mobile browser and sign in with your CRM account. Under **Persons**, open a contact to read correspondence in **Notes**, manage reminders or change the **Automatic outreach** switch. [Open the CRM web app](https://crm.lef.tec.br)

**Campaign dashboard.** Create campaigns, enroll contacts, review planned messages and authorize automatic sends. [Open the campaign dashboard](https://campaigns.lef.tec.br)

## From campaign setup to the next message

1. **Choose the audience.** CRM tags group people. A campaign has its own membership, brief and limits. In **Pessoas**, add individuals or confirm a filtered group, including by tag. Subsequent tag edits do not change that enrollment. The **Automatic outreach** switch in the CRM and campaign dashboard controls the person's exclusion across campaigns. Legacy LinkedIn statuses do not determine eligibility.
2. **Prepare the brief and preview.** Set the objective, sender, language, offer, per-person email and WhatsApp limits, and minimum days between contacts. The agent selects a person from a shortlist, considers the campaign brief, LEF offering, saved profile, CRM notes and previous messages, then decides whether to send, wait, stop or request review. It can suggest a manual LinkedIn action. Email drafts use short bold highlights in the HTML and a plain-text alternative. Click a channel icon on the person's timeline to inspect the message.
3. **Authorize delivery.** Hostinger runs the Node.js dashboard and a job every five minutes. During live sending hours the job checks for work roughly every 15 seconds between operations. The dashboard and worker must both read the live setting, and the owner must authorize the individual campaign. An active preview can hold a draft. Editing the brief, attempt limits or minimum interval pauses the campaign, clears its authorization and cancels queued drafts.
4. **Plan the next message on each channel.** Each campaign can have one queued or dispatching message per channel, with one open message per person across campaigns. **Pessoas** shows the earliest scheduled time for each channel. An overdue draft can go out on the next eligible check. The worker rechecks contact eligibility, sending days and hours, spacing, and rolling hourly and daily limits. Campaigns share the sending budget. Saving new sending windows recalculates queued times. Approve LinkedIn drafts in **Pessoas**. The Linux connector checks eligible approved drafts and monitors confirmed conversations. A one-contact live test verified one DM and its reply. In the HDI configuration reviewed on 26 November, the limits were 20 emails and 20 WhatsApps per day, 10 per channel per rolling hour, and up to three emails and one WhatsApp per person with at least three days between touches.
5. **Follow up or hand off.** Once a send is confirmed, the agent can choose another person. After the minimum interval it can reconsider the original contact. A recognized campaign reply cancels queued follow-ups for the affected enrollment, pauses it for review and creates a planned action in the CRM. Reaching the attempt limit stops that person's sequence. A confirmed unsubscribe or reported spam complaint blocks automatic outreach across channels.

## Choosing email or WhatsApp

Email is the default for a cold introduction. The agent can explain the offer and highlight key terms. For WhatsApp it reads the previous exchange and any agreed date, focuses on one subject and usually writes two to four short sentences with at most one question. Silence on email alone does not justify switching to WhatsApp.

The campaign uses the current CRM phone number, channel limits and automatic-outreach exclusions to determine WhatsApp eligibility.

## What the CRM records

| Event | Where to look and how to interpret it |
|---|---|
| Campaign email | When Resend accepts the email, the CRM records its subject and body in the person's **Notes**, linked to the CRM company when one is assigned. Open the envelope on the campaign timeline for the dated delivery history, including delivery to the recipient's server, delay, failure, suppression, spam complaint, or a permanent or temporary bounce as reported by Resend. Inbox placement is unknown. |
| Opens and clicks | The timeline shows counts and most recent times. Message details can include the clicked destination. An image fetch or an automated link check can generate an event. Older events may lack details introduced later. |
| Campaign email reply | The hourly Outlook job reads Inbox changes for enrolled contacts. A mailbox rule that moves a reply to another folder before sync can affect detection. |
| Confirmed WhatsApp send | Campaign sends use the company-linked account. A manual CRM send can use the configured company or personal sender, immediately or at a scheduled time. A linked-device acknowledgement records the send. A scheduled job by itself is not evidence of delivery. |
| Monitored WhatsApp exchange | Open **Person details → Notes** and expand the WhatsApp entry for the body. Both incoming and outgoing messages receive dated notes. Synced notes carry the person and, when available, the company so they appear under either Notes filter. Refresh an already-open record to see new entries. |

## How a WhatsApp conversation becomes monitored

The Linux OptiPlex maintains one linked-device session per sender account. The Windows app and an open browser are unnecessary for ongoing sync. A confirmed manual CRM send starts tracking the direct conversation between that sender and the saved contact number. The owner can also explicitly enroll a contact on the linked personal sender through a monitoring record. This permits tracking an exchange started on the phone without sending a CRM message merely to activate it. Opening a chat or scheduling a future send alone does not enroll it. Conversation monitoring itself sends no messages.

Each bridge receives WhatsApp events, matches the account and phone against its local SQLite tracking table, and journals matching events. The hosted service checks the current CRM contact and number, skips ambiguous matches, deduplicates provider message IDs and writes the note. Supported media messages are represented by their caption or type. Personal conversation notes and the campaign reply workflow are separate paths. A personal chat note alone does not establish that someone replied to a campaign.

**After an outage**, the bridge retries locally queued events. Older messages are available only to the extent WhatsApp supplies them to that device. Gaps can be backfilled from a verified chat, preserving direction and time and checking for existing notes. If an outbound attempt has no acknowledgement, the timeline shows **A conferir**. That person stays on hold while planning continues for others. Check the actual chat before reconciling the attempt as sent or not sent.

## Capacity observed on 26 November

At 11:37 São Paulo time the personal bridge tracked five contacts. Both bridges had empty event queues. Combined memory use was about 136 MiB and average CPU use was about 0.26% of one core over two hours. There is no configured conversation-count limit. This was a lightly loaded production snapshot; it does not establish a tested maximum. Campaign sending limits are independent of incoming conversation volume.

## Two near-term performance recommendations

1. **Refresh the monitored contact list only when it changes.** Today each bridge fetches the full list and rebuilds its local tracking table every polling cycle, followed by a 15-second sleep. At 1,000 contacts and four cycles per minute, that is an upper estimate of 5.76 million returned and rewritten entries a day, even for quiet chats. Give each sender's list a revision that changes when membership, eligibility, phone or start time changes. Fetch and apply a snapshot on first connection or revision change. Verify that an unchanged list causes zero row rewrites and that additions and removals propagate by the next refresh.
2. **Measure sync delay and backlog before increasing volume.** Record queue depth, age of the oldest pending event, and elapsed time from the WhatsApp message timestamp to the committed CRM note, separately for each bridge. Track median and 95th-percentile delay and observe recovery after a burst or disconnect. Events currently upload one at a time. These measurements show whether busy chats are falling behind and whether batching is warranted. Use timestamps and event IDs for measurement; message bodies are unnecessary.

For deployment, configuration and service recovery, see the [campaign runbook](../campaigns/README.md). The [Linux bridge](../campaigns/linux/bridge.js), [conversation matcher](../campaigns/conversation.js) and [campaign planner](../campaigns/journey.js) implement the flows above.
