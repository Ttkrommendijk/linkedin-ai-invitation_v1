const MAX_ITEMS = 10;
export const BATCH_MAX_BYTES = 128 * 1024;
const DISPATCH_BUDGET_MS = 10_000;
const ITEM_REQUEST_MAX_MS = 4_000;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const instantPattern = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Fields = Record<string, unknown>;
type Field = {
  type: string | string[];
  format?: "uuid" | "date" | "date-time";
  maxLength?: number;
  enum?: (string | null)[];
};
const uuid: Field = { type: "string", format: "uuid" };
const revision: Field = { type: "string", format: "date-time" };
const dueAt: Field = { type: ["string", "null"], format: "date-time" };
const dueOn: Field = { type: ["string", "null"], format: "date" };

function batchTool(name: string, description: string, properties: Record<string, Field>, required: string[]) {
  return {
    name,
    description: `${description} Explicitly confirm the full list first. Keep each item_key UUID stable for retries with unchanged input. Returns an ordered outcome for each item.`,
    inputSchema: {
      type: "object", additionalProperties: false, required: ["confirmed", "items"],
      properties: {
        confirmed: { type: "boolean", const: true },
        items: {
          type: "array", minItems: 1, maxItems: MAX_ITEMS,
          items: {
            type: "object", additionalProperties: false, required: ["item_key", "data"],
            properties: {
              item_key: uuid,
              data: { type: "object", additionalProperties: false, properties, required },
            },
          },
        },
      },
    },
    annotations: { readOnlyHint: false },
  };
}

export const batchCreateProjectActionsTool = batchTool(
  "batch_create_project_actions", "Create up to ten project actions under exact owned projects. Due dates synchronize to reminders.",
  {
    project_id: uuid, title: { type: "string", maxLength: 500 },
    details: { type: "string", maxLength: 10000 },
    due_at: revision, due_on: { type: "string", format: "date" },
  }, ["project_id", "title"],
);

export const batchUpdateProjectActionsTool = batchTool(
  "batch_update_project_actions", "Update up to ten exact project actions. Use the action's current updated_at as expected_updated_at. Publication changes require their separate workflow.",
  {
    action_id: uuid, expected_updated_at: revision, project_id: uuid,
    title: { type: "string", maxLength: 500 },
    details: { type: ["string", "null"], maxLength: 10000 },
    due_at: dueAt, due_on: dueOn,
    status: { type: "string", enum: ["open", "completed", "cancelled"] },
  }, ["action_id", "expected_updated_at"],
);

export const batchUpdateRemindersTool = batchTool(
  "batch_update_reminders", "Update up to ten exact reminders. Use the reminder's current updated_at as expected_updated_at. Change project-owned deadlines through Projects.",
  {
    reminder_id: uuid, expected_updated_at: revision,
    title: { type: "string", maxLength: 300 },
    details: { type: ["string", "null"], maxLength: 5000 },
    due_at: dueAt, due_on: dueOn, next_review_at: revision,
    priority_override: { type: ["string", "null"], enum: ["low", "normal", "high", "urgent", null] },
    contact_id: uuid, company_id: uuid, deal_id: uuid,
  }, ["reminder_id", "expected_updated_at"],
);

type BatchTool = ReturnType<typeof batchTool>;
type BatchOperation = "create_project_action" | "update_project_action" | "update_reminder";
type Outcome = { status: "applied" | "replayed" | "failed" | "unknown" | "not_attempted"; [key: string]: unknown };
type Item = { item_key: string; data: unknown };

export function batchToolEnabled(name: unknown): boolean {
  switch (name) {
    case batchCreateProjectActionsTool.name:
    case batchUpdateProjectActionsTool.name:
      return Deno.env.get("LEF_MCP_PROJECT_BATCHES_ENABLED") === "true";
    case batchUpdateRemindersTool.name:
      return Deno.env.get("LEF_MCP_REMINDER_BATCHES_ENABLED") === "true";
    default:
      return true;
  }
}

export function isBatchTool(name: unknown): boolean {
  return name === batchCreateProjectActionsTool.name || name === batchUpdateProjectActionsTool.name || name === batchUpdateRemindersTool.name;
}

export async function readRequestJson(req: Request) {
  const content = await req.text();
  return { body: JSON.parse(content), byteLength: new TextEncoder().encode(content).byteLength };
}

function record(value: unknown): value is Fields {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validDate(value: string): boolean {
  const parsed = new Date(`${value}T00:00:00Z`);
  return datePattern.test(value) && value.slice(0, 4) !== "0000" &&
    Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validField(value: unknown, field: Field): boolean {
  const types = Array.isArray(field.type) ? field.type : [field.type];
  if (field.enum && !field.enum.includes(value as string | null)) return false;
  if (value === null) return types.includes("null");
  if (typeof value !== "string" || !types.includes("string")) return false;
  if (field.maxLength !== undefined && value.length > field.maxLength) return false;
  if (field.format === "uuid") return uuidPattern.test(value);
  if (field.format === "date") return validDate(value);
  if (field.format === "date-time") {
    return instantPattern.test(value) && validDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
  }
  return true;
}

function validData(value: unknown, tool: BatchTool): value is Fields {
  if (!record(value)) return false;
  const { properties, required } = tool.inputSchema.properties.items.items.properties.data;
  return required.every((key) => Object.hasOwn(value, key)) &&
    Object.entries(value).every(([key, input]) => Object.hasOwn(properties, key) && validField(input, properties[key])) &&
    !(value.due_at && value.due_on);
}

function failure(code: string, retryable = false): Outcome {
  return { status: "failed", code, retryable };
}

function parseItems(args: unknown, targetField: string | undefined): Item[] | null {
  if (!record(args) || Object.keys(args).length !== 2 || args.confirmed !== true ||
    !Array.isArray(args.items) || args.items.length < 1 || args.items.length > MAX_ITEMS) return null;
  const keys = new Set<string>();
  const targets = new Set<string>();
  const items: Item[] = [];
  for (const item of args.items) {
    if (!record(item) || Object.keys(item).length !== 2 || !Object.hasOwn(item, "data") ||
      typeof item.item_key !== "string" || !uuidPattern.test(item.item_key)) return null;
    const key = item.item_key.toLowerCase();
    if (keys.has(key)) return null;
    keys.add(key);
    const target = targetField && record(item.data) ? item.data[targetField] : undefined;
    if (typeof target === "string" && uuidPattern.test(target)) {
      const id = target.toLowerCase();
      if (targets.has(id)) return null;
      targets.add(id);
    }
    items.push({ item_key: key, data: item.data });
  }
  return items;
}

function toolResult(value: Fields, isError = false) {
  return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError };
}

export async function runBatch(options: {
  args: unknown;
  byteLength: number;
  tool: BatchTool;
  targetField?: string;
  prepare: (input: Fields) => Fields;
  apply: (key: string, target: string | null, version: string | null, data: Fields, timeoutMs: number) => Promise<Outcome>;
}) {
  const { args, byteLength, tool, targetField, prepare, apply } = options;
  if (byteLength > BATCH_MAX_BYTES) return toolResult({ code: "request_too_large" }, true);
  const items = parseItems(args, targetField);
  if (!items) return toolResult({ code: "invalid_batch", message: "Confirm 1–10 items with unique item keys and update targets." }, true);

  const deadline = performance.now() + DISPATCH_BUDGET_MS;
  const results: (Outcome & { item_key: string })[] = [];
  const summary = { total: items.length, applied: 0, replayed: 0, failed: 0, unknown: 0, not_attempted: 0 };
  for (const { item_key, data } of items) {
    const remaining = Math.floor(deadline - performance.now());
    let outcome: Outcome;
    if (summary.unknown || remaining <= 0) {
      outcome = { status: "not_attempted", code: summary.unknown ? "previous_outcome_unknown" : "execution_budget", retryable: true };
    } else if (!validData(data, tool)) {
      outcome = failure("invalid_item");
    } else {
      let prepared: Fields | undefined;
      try {
        const fields = tool.inputSchema.properties.items.items.properties.data.properties;
        const input = Object.fromEntries(Object.entries(data).map(([key, value]) => [
          key, fields[key].format === "uuid" ? String(value).toLowerCase() : value,
        ]));
        prepared = prepare(input);
      } catch {
        prepared = undefined;
      }
      if (prepared) {
        outcome = await apply(
          item_key,
          targetField ? String(data[targetField]) : null,
          targetField ? String(data.expected_updated_at) : null,
          prepared,
          Math.min(remaining, ITEM_REQUEST_MAX_MS),
        );
      } else outcome = failure("invalid_item");
    }
    summary[outcome.status]++;
    results.push({ item_key, ...outcome });
  }
  return toolResult({ request_id: crypto.randomUUID(), summary, items: results });
}

export async function applyBatchItem(
  projectUrl: string, serviceKey: string, owner: string, operation: BatchOperation,
  key: string, target: string | null, version: string | null, data: Fields, timeoutMs: number,
): Promise<Outcome> {
  try {
    const response = await fetch(`${projectUrl}/rest/v1/rpc/lef_apply_batch_item`, {
      method: "POST",
      headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, "content-type": "application/json" },
      signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
      body: JSON.stringify({ p_owner: owner, p_operation: operation, p_item_key: key, p_target: target, p_version: version, p_data: data }),
    });
    if ([401, 403, 404, 429].includes(response.status)) {
      await response.body?.cancel().catch(() => {});
      return failure("temporarily_unavailable", true);
    }
    const result = await response.json();
    if (response.ok && ["applied", "replayed", "failed"].includes(result?.status)) return result;
    if (["57014", "55P03", "40P01"].includes(result?.code)) return failure("temporarily_unavailable", true);
    if (typeof result?.code === "string" && /^(22|23)/.test(result.code)) return failure("invalid_item");
  } catch {
    // The database may have committed before the client lost the response.
  }
  return { status: "unknown", code: "outcome_unknown", retryable: true };
}
