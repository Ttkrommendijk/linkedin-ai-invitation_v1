# Proposed LEF MCP batch tool contracts

2026-12-08 · Contract draft for review

| MCP tool | Owning service | Operation |
| --- | --- | --- |
| `batch_create_project_actions` | Projects | Create confirmed actions under exact owned Projects parents and use existing reminder synchronization. |
| `batch_update_project_actions` | Projects | Modify exact action revisions, including status, moves and date changes within the supported Projects scope. |
| `batch_update_reminders` | Reminders | Modify exact reminder revisions and append the existing update event in the same item transaction. |
| `batch_update_content_approvals` | Existing editorial owner, to verify | Record content review decisions on exact draft revisions. Tool exposure depends on confirming the owner, revision identity and review record. |

All four declare write side effects in MCP annotations (`readOnlyHint:false`) and require explicit user confirmation of the full reviewed list, values and intended outcome. Derive actor identity from authenticated context. Publish the schemas through the existing domain catalogs and Unified gateway. Follow MCP tool error and structured output conventions and retain the text form for current clients. [MCP tools specification](https://modelcontextprotocol.io/specification/2025-11-25/server/tools).

## Common input

```json
{
  "confirmed": true,
  "items": [
    {
      "item_key": "ea767747-b1c3-4784-ba85-d0b248474e07",
      "data": {}
    }
  ]
}
```

- `confirmed` is the literal Boolean `true`. Each item carries a stable UUID `item_key` chosen before submission. Scope keys to the authenticated owner and tool operation. Reuse the same keys and arguments across split batches, uncertain responses and retry attempts. A deliberate change is a new operation with a new key.
- `items` has 1–10 entries. Reject unknown envelope and item keys, repeated `item_key` values, repeated update targets, and a decoded JSON request above 128 KiB. Envelope rejection happens before any write. Validate per-item `data` against the tool's schema and domain rules. For content, the duplicate target is the underlying review target, even if the revision values differ.
- Execute independent entries in input order, one at a time. The read-side revision must come from an authoritative response. For Projects and Reminders updates, use the exact `updated_at` string from that response as `expected_updated_at`, with full precision. The write compares it atomically as a timestamp. Refresh before proposing changes to a stale record.

## Tool-specific `data`

| Tool | Required fields | Optional mutable fields |
| --- | --- | --- |
| `batch_create_project_actions` | `project_id` UUID, `title` string ≤500 characters | `details` string ≤10,000, `due_at` RFC 3339 exact instant, `due_on` date `YYYY-MM-DD` |
| `batch_update_project_actions` | `action_id` UUID, `expected_updated_at` | `project_id` UUID, `title` string ≤500, `details` string ≤10,000 or null, `due_at` instant or null, `due_on` date or null, `status` one of `open`, `completed`, `cancelled` |
| `batch_update_reminders` | `reminder_id` UUID, `expected_updated_at` | `title` string ≤300, `details` string ≤5,000 or null, `due_at` instant or null, `due_on` date or null, `next_review_at` instant, `priority_override` one of `low`, `normal`, `high`, `urgent`, or null, `contact_id`, `company_id`, `deal_id` UUIDs |
| `batch_update_content_approvals` | `content_id` UUID under the proposed Projects-backed adapter, `expected_revision` opaque token from the owning read, `decision` enum (`approved`, `changes_requested`) | `reason` string ≤1,000, subject to the existing editorial audit rules. Require a reason for `changes_requested` in the proposed adapter. |

For updates, require at least one supplied mutable field. Omission preserves the field, except that setting a non-null due kind clears the other. Null explicitly clears a supported field. Reject two non-null due values. Dates must represent valid calendar dates. Exact timestamps require an offset. Keep account-specific review scheduling in existing logic. For batch reminders, edits to Projects-owned linked reminder fields return `source_owned`; update through Projects instead. Preserve distinct status/lifecycle tools for reminders.

For content, `content_id` maps to the authoritative draft and `expected_revision` binds the exact reviewed snapshot. If Projects owns the draft, derive and verify the token from the draft source and store the approved revision with the verified actor and server timestamp. If an existing owner uses different identifiers or transitions, revise this proposed schema before exposure. The result is an editorial decision. Deny publication markers and dispatch parameters in content tools, including destination, scheduling and provider state. Protect the general Projects batch tools from creating or modifying publication authorization. The existing publication operation still requires its own review of exact content, destination and schedule.

## Output and failure semantics

Use `structuredContent` with the same compact JSON in a text content block for older clients. `request_id` is a new opaque per-call correlation ID. Results are returned in input order. The proposed shape below includes three distinct item outcomes.

```json
{
  "request_id": "8db0e8d1-ec37-4cb4-b2e3-644966861ef6",
  "summary": {"total": 3, "applied": 1, "replayed": 0, "failed": 1, "unknown": 0, "not_attempted": 1},
  "items": [
    {"item_key": "fc026d44-5047-45a0-bf37-b15cbcfd12ad", "status": "applied", "resource_id": "65533a47-8fa0-4347-aa17-65626216ec49", "resource_version": "2026-12-08T09:00:00.123456Z", "reminder_linked": true},
    {"item_key": "831821bd-41ec-4139-9505-620e19907381", "status": "failed", "code": "stale_revision", "retryable": false},
    {"item_key": "74e4d1ef-2aa1-41d5-a928-d269403cb14e", "status": "not_attempted", "code": "execution_budget", "retryable": true}
  ]
}
```

| Result | Meaning and retry contract |
| --- | --- |
| `applied` | This item committed. Return its resource ID and committed version. Where relevant, return `reminder_created`, `reminder_linked`, `updated_fields` or the recorded editorial decision. |
| `replayed` | The same actor and normalized input already committed under the key. Return the original compact receipt after authorizing access. The recorded version may be historical. No new audit or reminder side effect. |
| `failed` | Rollback or validation failure is known. Stable codes include `invalid_item`, `not_found_or_forbidden`, `stale_revision`, `idempotency_conflict`, `replay_expired`, `source_owned`, `publication_workflow_required`, `busy`, and `temporarily_unavailable`. Only transient busy/unavailable results are retryable as-is. For corrected input or a deliberate new edit, obtain confirmation for the updated set and use a new key. |
| `unknown` | Commit outcome could not be verified after a timeout or connection loss. Stop admission. Retry unchanged with the original key to reconcile. Avoid a fallback single write while the outcome is uncertain. |
| `not_attempted` | The item was never admitted, for example because the execution budget ran out or an earlier outcome became uncertain. Resubmit eligible items with their original keys. |

Use MCP `isError:true` for a rejected tool envelope, no dispatch due to service unavailability, or a gateway/domain tool-level failure. An accepted batch returns the summary and item statuses even if every attempted item was rejected by item-level rules. Reserve JSON-RPC protocol errors for protocol/routing errors and preserve the single-tool error contracts. Return controlled error codes and a non-sensitive message or field path where appropriate. An optional retry delay in batch output is authoritative only when known. Honor a valid `Retry-After` on transport throttling, add jitter and cap automatic retry attempts at two in a client workflow. When a legacy error supplies only a generic message, avoid automatic retries of mutations. For transient or unknown items in the new idempotent contract, retry only the eligible subset and reconcile remaining items explicitly.
