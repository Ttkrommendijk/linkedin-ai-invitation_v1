import { assert, assertEquals } from "jsr:@std/assert@1.0.19";

const base = "https://lef-mcp.test";
type Handler = (request: Request) => Promise<Response>;

Deno.test("Unified discovers locally, forwards once and records tool errors", async () => {
  const serve = Deno.serve;
  const fetch = globalThis.fetch;
  const saved = new Map<string, string | undefined>();
  const settings = {
    SUPABASE_URL: base,
    SUPABASE_ANON_KEY: "fixture-publishable",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service-key",
    LEF_MCP_PROJECT_BATCHES_ENABLED: "false",
    LEF_MCP_REMINDER_BATCHES_ENABLED: "false",
  };
  let handler: Handler | undefined;
  let workspaceAllowed = true;
  let edgeBudget: number | null = null;
  const edges: string[] = [];
  const diagnostics: Record<string, unknown>[] = [];
  const request = (method: string, params?: unknown, bearer = true) => new Request(`${base}/functions/v1/lef-unified-mcp`, {
    method: "POST",
    headers: bearer ? { authorization: "Bearer fixture-user-token", "mcp-protocol-version": "2025-06-18" } : {},
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  try {
    for (const [key, value] of Object.entries(settings)) {
      saved.set(key, Deno.env.get(key));
      Deno.env.set(key, value);
    }
    Deno.serve = ((registered: Handler) => { handler = registered; }) as typeof Deno.serve;
    globalThis.fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === "/auth/v1/user") return Response.json({ id: "fixture-owner" });
      if (path === "/rest/v1/admin_workspaces") {
        assertEquals(new URL(String(input)).searchParams.get("owner_user_id"), "eq.fixture-owner");
        return Response.json(workspaceAllowed ? [{ id: "fixture-workspace" }] : []);
      }
      if (path === "/rest/v1/assistant_mcp_diagnostic_events") {
        const row = JSON.parse(String(init?.body));
        diagnostics.push(row);
        return new Response(null, { status: 201 });
      }
      if (path.startsWith("/functions/v1/")) {
        edges.push(path);
        if (edgeBudget !== null && edges.length > edgeBudget) {
          throw Object.assign(new Error("Fixture trace budget exceeded"), { name: "RateLimitError" });
        }
        const headers = new Headers(init?.headers);
        assertEquals(headers.get("authorization"), "Bearer fixture-user-token");
        assertEquals(headers.get("mcp-protocol-version"), "2025-06-18");
        const body = JSON.parse(String(init?.body));
        assertEquals(body.method, "tools/call");
        return Response.json({ jsonrpc: "2.0", id: body.id, result: { isError: edgeBudget === null, content: [] } });
      }
      throw new Error(`Unexpected mock call to ${path}`);
    };
    await import("./index.ts");
    assert(handler);
    assertEquals((await handler(request("tools/list", undefined, false))).status, 401);
    const catalog = await (await handler(request("tools/list"))).json();
    assertEquals(catalog.result.tools.length, 136);
    for (const name of ["prepare_campaign_links", "get_campaign_links", "insert_campaign_link_in_draft", "activate_campaign_links", "replace_campaign_link_in_publication"]) {
      assert(catalog.result.tools.some((tool: { name: string }) => tool.name === name));
    }
    assertEquals(edges, []);
    assertEquals(diagnostics.map((row) => row.event_type), ["tools_list"]);
    assertEquals(Object.hasOwn(diagnostics[0].details as object, "tool_names"), false);

    const outcome = await (await handler(request("tools/call", { name: "list_project_items" }))).json();
    assertEquals(outcome.result.isError, true);
    assertEquals(edges, ["/functions/v1/lef-projects-mcp"]);
    assertEquals(diagnostics.at(-1)?.success, false);
    assertEquals((diagnostics.at(-1)?.details as Record<string, unknown>).error_kind, "downstream_tool_error");

    const unknown = await (await handler(request("tools/call", { name: "batch_create_project_actions" }))).json();
    assertEquals(unknown.error.code, -32602);
    assertEquals(edges.length, 1);

    workspaceAllowed = false;
    for (const method of ["tools/list", "tools/call"]) {
      const inaccessible = await (await handler(request(method, { name: "list_project_items" }))).json();
      assertEquals(inaccessible.error.code, -32603);
    }
    assertEquals(edges.length, 1);

    workspaceAllowed = true;
    Deno.env.set("LEF_MCP_PROJECT_BATCHES_ENABLED", "true");
    await import(`${new URL("./index.ts", import.meta.url).href}?project-batches`);
    const enabledCatalog = await (await handler(request("tools/list"))).json();
    const batchNames = enabledCatalog.result.tools.filter((tool: { name: string }) => tool.name.startsWith("batch_")).map((tool: { name: string }) => tool.name);
    assertEquals(batchNames, []);
    await handler(request("tools/call", { name: "get_campaign_links" }));
    assertEquals(edges, ["/functions/v1/lef-projects-mcp", "/functions/v1/lef-projects-mcp"]);

    const start = edges.length;
    edgeBudget = start + 30;
    const workflow = [
      ["list_calendar_events", "lef-microsoft365-oauth"],
      ["create_calendar_block", "lef-microsoft365-oauth"],
      ["get_project_context", "lef-projects-mcp"],
      ["create_project_action", "lef-projects-mcp"],
      ["update_project_action", "lef-projects-mcp"],
      ["update_reminder", "lef-reminders-mcp"],
    ];
    for (let pass = 0; pass < 3; pass++) {
      for (const [tool, domain] of workflow) {
        const result = await (await handler(request("tools/call", { name: tool }))).json();
        assertEquals(result.result.isError, false);
        assertEquals(edges.at(-1), `/functions/v1/${domain}`);
      }
    }
    assertEquals(edges.length - start, 18);

    edgeBudget = edges.length;
    const limited = await (await handler(request("tools/call", { name: "create_calendar_block" }))).json();
    assertEquals(limited.error.code, -32603);
    const failure = diagnostics.at(-1);
    assertEquals(failure?.tool_domain, "microsoft365");
    assertEquals((failure?.details as Record<string, unknown>).error_kind, "RateLimitError");
    assertEquals((failure?.details as Record<string, unknown>).stage, "invocation");
    assertEquals(edges.length - start, 19);
  } finally {
    Deno.serve = serve;
    globalThis.fetch = fetch;
    for (const [key, value] of saved) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
});
