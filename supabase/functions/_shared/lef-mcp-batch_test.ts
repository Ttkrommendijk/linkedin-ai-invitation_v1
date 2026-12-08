import { assertEquals } from "jsr:@std/assert@1.0.19";
import { BATCH_MAX_BYTES, batchUpdateProjectActionsTool, runBatch } from "./lef-mcp-batch.ts";

const tool = batchUpdateProjectActionsTool;
const action = () => ({
  item_key: crypto.randomUUID(),
  data: { action_id: crypto.randomUUID(), expected_updated_at: "2026-12-08T12:00:00.123456Z", title: "Fixture" },
});

Deno.test("batch rejects duplicate and oversized envelopes before dispatch", async () => {
  const item = action();
  const options = {
    byteLength: 100, tool, targetField: "action_id", prepare: (data: Record<string, unknown>) => data,
    apply: () => { throw new Error("unexpected dispatch"); },
  };
  const duplicate = await runBatch({ ...options, args: { confirmed: true, items: [item, { ...item, item_key: crypto.randomUUID() }] } });
  assertEquals(duplicate.isError, true);
  assertEquals(duplicate.structuredContent.code, "invalid_batch");
  const oversize = await runBatch({ ...options, byteLength: BATCH_MAX_BYTES + 1, args: { confirmed: true, items: [item] } });
  assertEquals(oversize.structuredContent.code, "request_too_large");
});

Deno.test("batch validates dates and stops dispatch after an uncertain outcome", async () => {
  const first = action();
  const second = action();
  const invalid = action();
  const third = action();
  const attempted: string[] = [];
  const response = await runBatch({
    args: { confirmed: true, items: [first, { ...invalid, data: { ...invalid.data, due_on: "2026-02-30" } }, second, third] },
    byteLength: 100, tool, targetField: "action_id", prepare: (data) => data,
    apply: async (key, _target, version) => {
      assertEquals(version, first.data.expected_updated_at);
      attempted.push(key);
      return key === first.item_key ? { status: "applied" } : { status: "unknown" };
    },
  });
  assertEquals(attempted, [first.item_key, second.item_key]);
  assertEquals(response.structuredContent.summary, { total: 4, applied: 1, replayed: 0, failed: 1, unknown: 1, not_attempted: 1 });
});
