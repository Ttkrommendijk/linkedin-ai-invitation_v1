# LEF Unified MCP rate-limit investigation

2026-12-08 · Read-only investigation · Decision package for review

## Finding

**The December 7 ChatGPT failures came from Supabase Edge Runtime's nested Edge Function trace limiter.** The deployed Unified gateway fans out to all six domain functions before dispatching each tool. During the failure burst the gateway accepted the user's authentication, caught `RateLimitError` before recording either a completed catalog or a tool dispatch, and returned HTTP 200 with a JSON-RPC internal error. ChatGPT surfaced the error message. The provider's trace counter and exact reset timestamp were unavailable. The evidence identifies the failure mechanism for this burst and leaves open whether any earlier incidents had a different cause. [Supabase troubleshooting for this exact error](https://supabase.com/kb/troubleshooting/edge-function-error-rate-limit-exceeded-for-trace).

## Recurrence across workflows

The retained lifecycle table had 735 distinct authenticated request IDs from November 20 through the December 8 review. It recorded **69 `RateLimitError` events across nine UTC dates**. In 68 cases the request had neither a completed catalog nor a `tools_call` event, which places the failure at shared discovery before the owning service ran. One November 27 CRM call recorded both discovery and dispatch before the runtime exception. All 69 had no recorded downstream HTTP status. Two December 8 failures independently matched OpenAI connector invocations with HTTP 200, at about 11:17:48 UTC.

| UTC dates | Rate-limit events | Nearby activity from the same owner and client within 60 seconds |
| --- | ---: | --- |
| December 4–5 | 24 | Outlook calendar creation/cancellation and Projects context/action calls |
| December 6–8 | 28 | Projects action updates and idea creation |
| December 1 | 9 | Outlook mail reads |
| November 21, 27 and 29 | 8 | Reminders and CRM reads |

Nearby activity identifies the workflow context. The old gateway ran discovery before it logged the requested tool, so it cannot identify the specific rejected tool for the 68 early failures. The search covers retained authenticated LEF lifecycle events. Errors that never reached that stage, and any Microsoft Graph or other downstream throttle surfaced only inside a tool error, need their own correlation. The original gateway treated an MCP `result.isError` as successful telemetry. The gateway fix applies to the entire catalog regardless of which workflows later get batch tools.

## Production evidence

| December 7, 2026 UTC | Observation |
| --- | --- |
| 12:15:19–12:15:38 | Two Projects context reads and two action updates recorded successful tool results. |
| 12:15:40.105–12:15:53.575 | Six distinct authenticated `tools/call` request IDs recorded `RateLimitError`. All lacked a `catalog` or `tools_call` row for that ID. `failed_domain`, `downstream_status` and `downstream_failure_kind` were null on all six. |
| During the burst | Three `initialize` requests and their initialized notifications succeeded on the same Edge execution. The six failure responses mapped by UTC timestamp to `openai-mcp/1.0.0` invocations with HTTP 200 and 55–108 ms Edge durations. |
| 12:16:33–12:16:38 | A Projects context read and two action updates recorded successful tool results. The first success was about 40 seconds after the last recorded failure. The reported 25–50-second retry intervals were client observations. |

The CRM project reported `ACTIVE_HEALTHY`. Over 12:00:00–12:19:59 UTC the log stream returned 2,149 events across Auth (262), API Gateway (651), Function Edge (324), Function Runtime (292), Postgres (216), PostgREST (30) and Supavisor (374). The initial investigation reported 2,070 from its own query. The wider half-open interval searched here had zero `rate limit` text matches and no structured `429` in the checked API Gateway, Function Edge and Auth status fields. The error is visible in `assistant_mcp_diagnostic_events.details.error_kind` as `RateLimitError`, with no space. The catch block sends `-32603` and the exception message in a JSON-RPC body. Invocation logs preserve HTTP status and omit response bodies. [Supabase Edge Function logging](https://supabase.com/docs/guides/functions/logging).

Example gateway request IDs for investigation in the LEF project are `657c813e-ffb5-4c81-9627-3d7ae3533232` at 12:15:40.105 UTC and `1ba41819-bd0e-4d2c-acc5-841fc7d17832` at 12:15:53.575 UTC. These are LEF-generated IDs and have a different scope from the provider trace ID. The original client trace ID and provider counter were unavailable. The same Supabase execution ID spans the six errors and reinitializations. That identifies a worker execution and does not establish how Supabase keyed its rate-limit counter.

## Request path and deployed configuration

- The live connector returned server `1.1.0`, 131 tools and six modules. Tool counts were Administration 38, Assistant 29, CRM 16, Projects 12, Reminders 10, Microsoft 365 25 and one gateway diagnostic. Supabase deployment versions were Unified 8, Administration 42, Assistant 21, CRM 21, Projects 17, Reminders 22 and Microsoft 365 33. Supabase reported `verify_jwt=false` on all seven endpoints. Reviewed the active source for the gateway and all six domains. Deployed Unified, its observability helper, Projects and Reminders matched the corresponding worktree files after normalizing line endings and trailing whitespace.
- The gateway publishes OAuth resource metadata for Supabase Auth. Each MCP POST validates the presented bearer through `/auth/v1/user` using the project anonymous key. The gateway forwards the original Authorization and supplied MCP protocol/session headers. The domain authenticates again and applies the current owner checks. Privileged PostgREST operations and diagnostic inserts use server-side credentials. The six authenticated failure rows eliminate bearer rejection as the cause of those six failures. The deployed gateway sends a 401 challenge for an unsuccessful Auth response.
- Every `tools/list` and `tools/call` runs `catalog()`. It issues six parallel `/functions/v1/…` calls to discover tools and waits for every domain, validates the aggregate, and awaits a catalog diagnostic insert. For a recognized domain tool it then awaits a call diagnostic insert, forwards the call to one domain and awaits a result diagnostic insert. `lef_diagnostics` also calls Microsoft 365 and checks the database and recent diagnostics. `initialize`, its notification and `ping` perform no domain fan-out. The catch wraps the `RateLimitError` from a rejected `fetch()` or response read before the gateway observes a downstream HTTP response. [Unified gateway source](../../supabase/functions/lef-unified-mcp/index.ts).
- Ten ordinary Unified tool calls imply up to 70 nested Edge requests plus repeated Auth and PostgREST work. Supabase's current limits page lists 30 nested function requests per trace in a 60-second window. Its March launch changelog describes a different minimum budget. The incident establishes exhaustion, and provider trace counters would be needed to establish the deployed budget and grouping. Delays of a few hundred milliseconds may reduce concurrency while still consuming the same rolling budget. [Current Edge limits](https://supabase.com/docs/guides/functions/limits) · [March rollout changelog](https://supabase.com/changelog/43644-edge-functions-rate-limits-on-recursive-nested-edge-functions-calls).

## Direct versus connected client

Both December 8 probes called `list_project_items` with `limit=1` and the same synthetic search term. Both returned an empty successful result. Timing is server-side invocation duration from Supabase logs and represents individual probes.

| Route | Edge result | Nested Edge requests |
| --- | --- | --- |
| Authenticated local MCP client directly to `lef-projects-mcp` | HTTP 200 in 163 ms at 11:02:28.297 UTC | 0 on the inspected read path |
| Connected LEF Unified app through OpenAI in Codex | HTTP 200 in 797 ms at 11:03:11.951 UTC | 7, consisting of one discovery per domain and the Projects read |
| Ordinary ChatGPT transport during incident | Six HTTP 200 JSON-RPC errors after authentication; successful reads and writes before and after | Failure before completed discovery and dispatch |

The direct control uses the domain endpoint and an existing authenticated local registration. A raw authenticated client to the same Unified endpoint was unavailable in this session. The protected route forwards every authenticated client's ordinary calls through the same discovery code. Use the same-endpoint direct/ChatGPT pair in authorized staging to validate the fix and distinguish any remaining connector quota from the provider trace limiter. No production burst or mutation was used. The expected diagnostic inserts from the connected read and `lef_diagnostics` were generated by existing instrumentation.

An offline fixture executed the verified gateway source with mocked Auth, PostgREST and Edge responses. A successful call made seven Edge fetches and stored three lifecycle events. Simulating exhaustion at discovery produced six attempted lookups, only `request_error`, and HTTP 200 with JSON-RPC `-32603`, matching the incident signature. Simulating exhaustion after all six lookups produced `catalog`, `tools_call`, then `request_error`. This confirms the failure boundary in LEF code. The fixture did not model Supabase's live quota algorithm.

## Limits considered

| Layer | Findings |
| --- | --- |
| ChatGPT connector and workspace | The connector delivered the failing requests to LEF and surfaced the gateway error. Connector quota and retry policy are provider-controlled and unobserved here. A future failure with no matching ingress requires fresh correlation. [OpenAI plugin verification guide](https://developers.openai.com/plugins/deploy/connect-chatgpt) |
| Supabase Edge Runtime trace guard | The exact named exception, the missing completed catalog and invocation-path evidence support this as the incident cause. The triggered traffic is same-project Edge-to-Edge discovery. [Supabase trace error guide](https://supabase.com/kb/troubleshooting/edge-function-error-rate-limit-exceeded-for-trace) |
| Supabase Auth quotas and token refresh | Auth enforces endpoint limits and can return 429. The six incident requests authenticated before failure. Exact project Auth quotas were outside the available configuration data. [Supabase Auth limits](https://supabase.com/docs/guides/auth/rate-limits) |
| Supabase Edge resource and log limits | Worker CPU, memory and idle limits have different signatures. Function console thresholds and truncation affect evidence visibility. [Edge platform limits](https://supabase.com/docs/guides/functions/limits) |
| PostgREST, PostgreSQL and management API | No matching failure observed on the incident paths. Existing query limits and DB capacity are operational constraints. The Supabase Management API has its own quota and is outside the MCP runtime path. [Management API quota](https://supabase.com/docs/reference/api/introduction) |
| LEF application and downstream providers | No gateway or relevant domain request-counter, cooldown or automatic retry found in the inspected MCP handling. Existing campaign send caps, provider quotas and domain guards apply to their workflows. Projects CRUD discovery does not invoke those providers. |

## Diagnostic overhead

Catalog lifecycle events persist the full list of **names** and domain counts. The six downstream responses carry complete tool descriptions and schemas. The gateway validates the schema envelopes on each catalog build. An explicit discovery additionally logs the names in `tools_list`. In the historical interval, 24 catalog rows contained 3,539 bytes each of `details::text`, 84,936 bytes in total and about 98.7% of lifecycle detail bytes in the window. Postgres reported 40,128 bytes from `pg_column_size(details)` for those catalog JSONB values, excluding row and index overhead. The same names were written to console as part of the larger log entries. Each successful normal call waited on three diagnostic inserts, one of them for this catalog. The extra CPU, payload and writes are measurable overhead. The proximate quota pressure comes from the six nested HTTP lookups.

## Evidence replay

Use the LEF CRM project and the Supabase log interval 2026-12-07T12:00:00Z to 12:20:00Z. Group `logs` by `source`; search `event_message` for `rate limit`; filter `log_attributes['response.status_code']` on Function Edge and API Gateway and `log_attributes['status']` on Auth. Compare against the lifecycle table with this read-only query.

```sql
select occurred_at, request_id, event_type, rpc_method, tool_name,
       details->>'error_kind' as error_kind,
       details->>'downstream_status' as downstream_status
from public.assistant_mcp_diagnostic_events
where occurred_at >= '2026-12-07 12:15:34+00'
  and occurred_at < '2026-12-07 12:16:40+00'
order by occurred_at;
```

Match to Function Edge invocation completion timestamps using the Unified path, client and execution ID. Use provider support only if needed for trace-budget details or if the same failure remains after the gateway change. Include sanitized UTC timestamps, the surfaced provider trace reference when available, LEF request IDs, deployment revisions and transport versus JSON-RPC status. [OpenAI support evidence guidance](https://help.openai.com/en/articles/6614161-how-can-i-contact-support).

For broader recurrence, query the retained window for `event_type='request_error'` and `details->>'error_kind'='RateLimitError'`. Group by UTC day and check for `catalog` and `tools_call` events on the same `request_id`. Keep provider-specific errors as distinct classes after rollout. For example, an actual Microsoft Graph 429 occurs after a Microsoft 365 tool is dispatched and should be handled according to the provider's `Retry-After` and the write's idempotency contract. [Microsoft Graph throttling guidance](https://learn.microsoft.com/en-us/graph/throttling).
