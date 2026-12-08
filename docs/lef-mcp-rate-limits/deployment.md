# LEF MCP deployment and rollback strategy

2026-12-08 · Gateway release live · Batch release pending

## Production release record

The owner approved the gateway-only rollout and authenticated read-only checks on December 8, 2026. The Supabase CRM account had no staging branch or separate active LEF staging project. The exact release bundle passed a local HTTP preflight with a stubbed Auth and PostgREST backend. It exposed 131 tools, preserved the workspace owner check, and routed 24 mixed calls across all six domains with 24 nested requests. Calendar and Projects write requests were verified against local fixtures.

Production activated `lef-unified-mcp` deployment 9 at 11:59:53.616 UTC, MCP server 1.2.0. Deployed source matched the verified bundle. Deployment SHA-256 was `cc13c6de815c2c9ca65a5c7071f01f1639d9bc72993617406c9496822d5a8046`. Production retained its OAuth metadata and rejected unauthenticated discovery with HTTP 401. All six domain function versions and hashes remained unchanged. The gateway catalog contains the original 131 definitions and the release applied no migration.

From 12:00:19 to 12:01:01 UTC, the connected OpenAI app returned healthy LEF diagnostics and successful authenticated reads in Outlook Calendar, Projects, Reminders, CRM, Assistant, and Administration. Supabase invocation logs recorded one nested Edge call per domain read and one for the gateway diagnostics probe, with zero rate-limit errors in the checked interval. Production write checks and longer-term recurrence observation remain open. The original version 8 bundle and metadata were captured for rollback before deployment.

## Before release

Review the evidence and explicitly approve the rollout. ADR 0035 is Accepted. Collect exact source, deployed bundle hashes, migration IDs and JWT verification metadata for the gateway and the affected domains. Reconcile the hosting release artifacts with the original checkout, including the newer social migrations. Export the existing authenticated catalog and client verification fixtures without business records or credentials. Restore the current release in staging once to prove the rollback route.

## Release A · Gateway reliability

1. Build a gateway-only release with the validated catalog and route map. Use the first-stage fixture to demonstrate zero nested calls for discovery and one for business calls. This release has no database migration or new tool names.
2. Deploy to the authorized staging project, retaining the current authentication mode. Verify public OAuth metadata plus authenticated `initialize`, `tools/list`, `lef_diagnostics`, a read in every domain and a confirmed disposable write through both a direct client and ChatGPT. Capture metrics and evidence from the testing plan.
3. After production approval, release the reviewed gateway artifact in a low-traffic window. Start with bounded authenticated read checks and monitor the existing user traffic. Check deployment metadata, tool counts, same-endpoint traces and observable errors. Keep connector identity and OAuth registration. Refresh or re-discover the existing app catalog only if the approved app management procedure and validation require it. [OpenAI plugin connection and verification](https://developers.openai.com/plugins/deploy/connect-chatgpt).
4. Observe at least one representative multi-action workflow and 24 hours of normal traffic before advancing to Release B. Record trace-limit exceptions, HTTP/RPC/tool status, auth errors, domain route failures, p95 latency and downstream calls per operation. Roll back for any auth bypass, catalog mismatch/misrouting, reproducible single-tool regression, an unsafe side effect or materially worse sustained errors/latency. Treat a recurring trace-limit incident as a cutover failure and compare paths before any provider configuration change.

Run the static validator with `deno run --allow-read --allow-env scripts/validate-lef-mcp-catalog.ts --check`. To compare all six deployed catalogs, run it with `--check-live` and `--allow-net` scoped to the staging project host. Supply `LEF_MCP_CATALOG_PROJECT_URL` and a normal authenticated owner token via `LEF_MCP_CATALOG_USER_TOKEN`. Never substitute the service-role key. Match the local batch flags to the staging settings. The validator preserves the live Administration deployment 42 contract for `import_credit_card_statement`, which differs from the checkout. A later Administration release must reverify that pinned definition against the deployed source.

## Release B · Projects and Reminders batches

1. Apply only reviewed additive migrations for owner-scoped transactional primitives and receipts, with the old function bundles still compatible. Run grants and RLS checks. Deploy owner domain handlers before advertising new Unified tools. Gate discovery and dispatch consistently at the owners and the Unified catalog. Direct domain clients must follow the same enablement decision.
2. In staging, enable Projects create/update first, then Reminders update after atomic audit verification. Run a canary with authorized participants and disposable records. Capture partial failures, duplicate conflicts, stale revisions, lock time, unknown outcomes, elapsed time and reminder/audit parity. Release tenant-wide only after reviewed evidence. Start with a cap of 10, a 128 KiB request and serial item execution. A larger cap requires staging measurements and review.
3. Keep content approvals disabled until the editorial owner's contract and dispatch isolation tests are approved. If approved, deploy its additive schema/handler and expose its catalog entry in a separate wave. Validate with a fake provider before any production enablement. A live publish is outside the batch smoke tests.

Both batch flags default to disabled. Enable `LEF_MCP_PROJECT_BATCHES_ENABLED=true` and `LEF_MCP_REMINDER_BATCHES_ENABLED=true` independently after their domain migrations and function releases pass validation. Retain the existing Administration workspace-owner verification on Unified discovery and calls. It is a PostgREST read and contributes zero nested Edge calls.

## Rollback and reconciliation

| Situation | Action and verification |
| --- | --- |
| Gateway-only regression | Restore the captured previously deployed Unified bundle and metadata. Verify version, auth and the original catalog and tools from both routes. Restoring the dynamic gateway can reintroduce fan-out and trace throttling. Keep ordinary workflows small until the corrected gateway is released. |
| Batch regression | Stop admitting new batch work at the domain and withdraw the corresponding Unified catalog entries. Keep the fixed gateway and legacy single-tool versions. Allow audited in-flight writes to finish or roll back under their existing budgets. Maintain read-only receipt reconciliation for uncertain items via the controlled operator path. |
| Database change already applied | Keep compatible additive tables, receipts and audit rows while application code rolls back. Never delete a receipt to force a retry. Remove unused schema only with later reviewed cleanup after retention and dependency checks. If a domain helper was switched for a single tool, restore its previous caller against the compatible schema and rerun parity checks. |
| Publication-related defect | Disable the affected batch entry points immediately. Check for any committed `social_publications` revision, wake-up or provider job using the existing dispatcher reconciliation process. Existing approvals, receipts, scheduled provider jobs and history require explicit owner decisions. Resume only after zero unintended dispatch is demonstrated in staging. |

Report the approved revision, live version and verification results with remaining unknowns. Keep rollback evidence separate from source status and validate the live paths after every reversal.
