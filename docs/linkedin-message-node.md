# LinkedIn message node

The executable has two selectable nodes: invitations and personalized LinkedIn
first messages. Only one runs at a time. The browser add-in retains its current
UI. Graph workflows, WhatsApp/email delivery and follow-ups are future work.

## Use

1. Close LEF completely and reopen `dist/LEF/LEF.exe` after the update.
2. Select **Send LinkedIn messages**. Keep the existing LEF and API/Codex login in
   Settings. **Show LinkedIn** lets you check the browser login.
3. Click **Load saved prompts**, choose a prompt, and **Use saved strategy**.
   Edit prompt/strategy, choose language and optional model/reasoning, then
   **Save message node**. Blank overrides use current OpenAI settings.
4. Choose a campaign and accepted recipients in the Persons grid, sort it, then
   **Load recipients**. Each node keeps a separate ordered queue; loading an
   existing queue resumes it.
5. With **Dry-run** checked, click **Prepare message drafts**. The browser opens
   and reads profiles without opening chat. First-degree connections with no CRM
   message qualify for preparation; chat history is checked later, before sending. AI generation uses the configured provider and its usage
   limits. It does not type into chat, send or write CRM.
6. Read drafts in **Progress & results**. Existing person/company exclusions and
   resizable columns remain available. Saving changed node settings invalidates
   unattempted drafts; regenerate them before sending.
7. Uncheck Dry-run, click **Review message batch**, review each exact text and
   recipient, then **Approve batch and start**. One review covers that batch;
   invitation approval does not authorize messages.

Live LinkedIn chat selectors remain unverified against the user's account. Start
with one explicitly selected recipient for live validation. Unsupported layouts
stop. Never assume an uncertain send failed.

## Execution and recovery

Recheck connection, recipient URL, readable empty history and CRM message state.
Refuse existing composer drafts. Type the approved text with paragraphs, persist
intent, then click Send. Require matching outgoing text with server identity,
empty composer and no pending/error indicator before calling the existing CRM
first-message operations and reading the sent timestamp back.

A CRM sent timestamp, positive message count, first-message/responded status or
any chat history causes a skip. This is a first-message node, not a follow-up node.
CRM fields and lifecycle meanings are unchanged.

Pause/restart revokes approval. Pre-send errors can be requeued. An attempt without
confirmation is **Send uncertain - manual review**, with no automatic retry.
**Update CRM for confirmed sends** retries synchronization only, not LinkedIn Send.
Errors leave the browser available for inspection.

`messages.sqlite3` stores local checkpoints, configuration and drafts. The original
invitation journal retains shared schedules and activity counters. Do not delete
journals to retry uncertain sends. Both nodes obey working hours, spacing, browsing
limits and warning stops. **Message attempts per window** defaults to 10. These
controls do not guarantee freedom from LinkedIn restrictions.

## Verification

Offline Chromium fixtures cover exact multiline typing, recipient identity,
existing history/drafts, pending/local echoes and outgoing confirmation. Runner
tests cover dry-run, skip rules, durable intent/restart, post-confirmation CRM
calls and shared limits. GUI tests cover settings, drafts and exact-content review.

Live LinkedIn layout, real delivery confirmation and live CRM updates are still
unverified. No real message was sent during development. See Personal assistant
ADR 0026 for architecture and authorization.

Installed-build verification (2026-09-23): `dist/LEF/LEF.exe` passed an
isolated Chromium 145 smoke run with native popup and side panel open, no page
errors and dry-run enabled. Seventeen message tests and twelve scheduler tests
passed. The invitation suite passed 84/85 initially; its sole failure was the
expected additional message counter. After updating that assertion, the affected
browser test passed. Existing GUI and native provider tests also passed.

## Prepare, review, then drip-send

Preparation processes the saved queue without the sending interval and uses a
45-second profile reading plan plus page loading and AI generation time. Rolling profile-load limits and warning stops still apply; a large queue
may therefore span multiple windows. Preparation does not reserve a sending slot.
Existing saved drafts survive requeue without additional generation or browsing.
Review all drafts in Progress & results before switching to live mode. Live mode
rechecks connection and chat history and sends the exact approved saved text using
the configured sending interval and limits. A draft is not a promise of eligibility.
Approval still expires at workday end; review the remaining batch next workday.
The previous Message-button error no longer blocks drafting, but live chat layout
validation remains outstanding. Requeue pre-send errors to revisit failed profiles.

Draft preparation can run at night and on weekends regardless of the configured
commercial hours. Its start estimate and navigation checks use the same rule.
Profile-load quotas still expire on their rolling schedule, and warning holds
remain enforced. Live sending and its approval lifetime retain working hours.

## New-message composer handling (2026-09-24)

Live sending clicks the profile Message / Enviar mensagem action (button or link),
then verifies the chat recipient, fills the approved multiline draft and clicks
Send / Enviar. A verified empty chat already open for the same recipient can be
reused. Profile inspection allows recognized chat dialogs only for the message
node; unrelated dialogs and invitation checks retain their previous behavior.
The new-message layout may omit the history list: this fallback requires the
Nova mensagem / New message heading, exactly one recipient chip and a recipient
card whose profile URL matches. Missing evidence stops before sending. Existing
user drafts and multiple recipients are refused. Offline fixtures pass; these
selectors and delivery confirmation still require live validation. No live sends
were performed for this change.

## Shared extension chat extraction (2026-09-24)

The launcher now calls the content script EXTRACT_CHAT_CONTEXT message directly
on the selected profile tab. This additive operation reuses the existing interop
shadow-root discovery and chat-heading detection; the legacy EXTRACT_CHAT_HISTORY
and FETCH_CHAT_HISTORY response contracts remain available. It returns recipient
URLs and explicit empty/present history state, or an extraction error with local
diagnostics. It identifies the selected chat/composer with temporary DOM markers;
all input and Send clicks still use browser input. Unknown history is not empty.
URL comparison normalizes Unicode/percent encoding and ignores tracking parameters.
The background history wrapper is not used because it hides extraction errors.
Fixtures exercise generic shadow-root dialogs, recipient links outside legacy CSS
classes, accented URLs, existing messages and multiple recipients. Live layout
and delivery remain for user verification.

## Draft comparison diagnostics (2026-09-24)

If the typed composer differs from the approved draft, the local error now saves
expected/actual raw text, normalized lengths, first difference position and line,
Unicode code points/names, surrounding text, differing segments and whether only
whitespace differs. The editor tag and textContent help diagnose rendered-text
behavior. These details appear in Details/activity and the local execution journal.
The send gate is unchanged: formatting differences are diagnosed, not silently
accepted. Earlier errors without this evidence cannot be reconstructed from logs.

## Rendered paragraph spacing (2026-09-24)

Observed diagnostic evidence showed LinkedIn innerText expanding each two-newline
paragraph separator into five newlines, with all words and punctuation unchanged.
Draft verification and outgoing-text confirmation now normalize runs of two or
more newlines to a paragraph separator on both sides. Single line breaks, removed
paragraph boundaries, intra-line spaces, punctuation and text changes still fail.
This is a comparison rule, not a rewrite of the approved draft. Delivery still
requires the existing server-message identity, cleared composer and no error or
pending indicators. Other mismatches retain complete difference diagnostics.

## Post-send loading (2026-09-24)

A loading indicator after Send is now a transient confirmation state. The
extractor returns state=loading; confirmation polls until the existing deadline
without another Send click. Pre-send loading remains blocked. Identity mismatch
and other extraction failures are not swallowed. Timeout remains uncertain with
no retry or CRM update. Existing uncertain entries are not reclassified by this
upgrade, even when the operator reports seeing delivery.

## Composer opening order (2026-09-24)

Ariane's saved failure occurred at message_browse, before Message was clicked.
The pre-check now inspects existing dialogs only when they contain a visible
composer. Empty/minimized known chat shells do not cause premature recipient
extraction; the profile Message action opens/expands chat first. Unrelated dialogs
remain subject to the profile safety check. After opening chat, absent/loading
composers are polled for up to 15 seconds before typing; multiple composers or
wrong identities still fail. After Send, a missing composer is transient only
within the existing confirmation timeout. No retry of Send is introduced.

## Alternate profile URLs and sent-message recovery (2026-09-24)

When LinkedIn changes a chat recipient link to an ACo internal member URL, the
launcher opens that URL in a separate tab. It requires a loaded LinkedIn profile
and a matching final/canonical/OpenGraph profile URL without conflicting identity.
Names alone do not establish a match. Successful mappings are cached for the
current run, logged as local evidence, and the original chat is re-read afterwards.
Resolution counts as a profile load and respects browsing quotas and warning holds.

Uncertain attempted messages now show Verify sent message while paused. Turn off
Dry-run before using it because a confirmed result synchronizes CRM. This
opens the recipient and existing chat, without typing or clicking Send, and checks
the saved draft against confirmed outgoing content using the same recipient and
server-message checks as normal sending. Only confirmed evidence permits the
existing CRM first-message synchronization operations. Timeout, missing evidence
or identity mismatch keep the entry uncertain. This is not a retry-send control.

Restart preserves substantive ambiguous-send errors. Older generic interrupted
errors are restored from their saved ambiguous event when available. Attempt flags
and resend blocking remain unchanged. Fixture tests cover identity resolution,
wrong aliases, unchanged drafts, recovery success/failure without Send, and error
preservation. Live alias resolution and recovery remain to be verified.

## Bidirectional recipient identity evidence (2026-09-24)

Raquel's internal chat URL did not resolve under the initial metadata-only check.
Resolution now checks the loaded profile's own name/photo links in addition to
final/canonical/OpenGraph URLs. If needed it navigates the expected public profile
and checks for the internal URL there. Only those narrowly scoped self-links
count; recommendations and chat-history links are excluded. Both visits count
toward browsing quotas. Unproven/conflicting identities remain blocked, with both
observations saved in last_recipient_alias_check and included in the error.
This extends verifiable identity evidence; it does not trust post-send URL changes
automatically. Live recovery remains unverified.

## Profile Message destination evidence (2026-09-24)

The identity probe also reads the loaded profile top-card Message link. A single
recipient in a LinkedIn /messaging/compose URL can establish the internal member
ID, including fsd_profile/fs_miniProfile URNs. Links outside the profile top card,
foreign hosts, multiple recipients and conflicting identities do not establish
a match. Existing shared chat extraction and original-chat rechecks remain in
place. Recovery reports opening, identity/content checking and CRM synchronization
stages; it still never types or sends. This handles a fixture-proven link form;
its presence on Raquel's live profile has not been verified. Missing evidence
continues to block confirmation rather than allowing a resend.

## Recovery scheduling (2026-09-24)

Sent-message recovery now handles browsing ScheduleWait separately from live
send interruption. It displays the actual limit and next eligible time, keeps
the recovery stage, and resumes read-only verification after the wait. It checks
profile eligibility before creating a new recovery tab. Explicit Pause records
verification paused, not a new send interruption. Attempt/confirmation flags and
resend blocking remain unchanged; browsing limits are not bypassed.

## Confirmation diagnostics and current-profile identity (2026-09-24)

Raquel's live log now proves the public/internal identity association succeeded,
but outgoing-message confirmation timed out. Recovery journals the actual stage
and records the failed confirmation condition and outgoing selector counts. On
timeout it stores a bounded HTML snapshot of only the selected chat in the local
last_message_confirmation_check metadata, for diagnosing the real layout. It does
not send this snapshot to AI or CRM. The current expected profile's top-card
Message link is checked before opening an auxiliary identity tab. Delivery remains
unconfirmed until outgoing evidence passes; no name-based sender inference is used.

## Observed sent-indicator layout (2026-09-24)

Raquel's captured chat contains a server-identified message event and explicit
msg-s-event-with-indicator__sending-indicator--sent, but no --self class.
Confirmation now accepts that sent indicator inside the same server-identified
event as an alternative to the legacy self marker. Exact draft comparison,
recipient verification, empty composer and pending/error checks remain required.
Fixtures cover missing IDs, pending indicators and changed text.

## First-message CRM consistency (2026-09-25)

First-message text now uses the existing ID-resolving checked update helper, like
status updates. Previously the exact canonical URL PATCH could miss legacy URL
rows while the ID-based status write succeeded. Zero-row writes now fail explicitly.
Confirmed-send recovery can fill missing text without changing an existing sent
timestamp/count; different nonempty sent text remains protected. Read-back errors
report which field is missing/mismatched. Use Update CRM for confirmed sends with
Dry-run off; no LinkedIn navigation or Send is involved. Live repair remains to be
verified through the authenticated extension.

## CRM write/read evidence (2026-09-25)

The text-write response now includes the saved fields. Launcher records/checks
that representation before proceeding. Final verification reads the same person
by ID instead of repeating the URL-variant lookup; invitation reads disable HTTP
caching. This avoids ambiguity between legacy URL variants and distinguishes a
write that returns empty text from a later read mismatch. Actual database causes
(e.g. duplicate records or triggers) remain unverified; no schema changes made.

## Persistent extension worker upgrade (2026-09-25)

A reused Chromium profile reproduced execution of old MV3 worker code after files
were replaced. Launcher now fingerprints packaged background scripts before browser
startup. On a change, it moves Default/Service Worker into a uniquely named local
backup, preserving cookies, chrome.storage and other browser data. Startup requires
the expected CRM message contract revision; missing write representations fail
explicitly. A reused-profile regression verifies the updated worker actually loads.
This fixes update delivery; live CRM repair still requires the CRM-only recovery
action after restarting LEF.

## Recipient-specific composer selection (2026-09-25)

Chat context accepts expected recipient URLs, including only aliases proved by
the expected profile's own links or the run's verified identity cache. It selects
a unique matching accessible editor rather than requiring one editor globally.
Off-screen containers are excluded; hit testing crosses open shadow roots and
rejects covered editors. Unknown single-chat aliases still use existing identity
resolution. Multiple accessible matching chats remain ambiguous. Group-recipient,
history, draft and sent-confirmation checks remain unchanged. Tests cover unrelated
chats, duplicate recipients, overlapping containers and covered/off-screen editors.
Live Erica verification remains to be tested.

## Close chat before profile tab (2026-09-25)

Message-node completion closes the selected recipient's empty chat through its
Close conversation / Fechar conversa button and waits for the chat to disappear
before closing the profile tab. It does not close unrelated chats. Existing drafts,
ambiguous identity, missing controls or unsuccessful close leave the tab open with
a cleanup detail. Cleanup cannot downgrade confirmed delivery or CRM success.
