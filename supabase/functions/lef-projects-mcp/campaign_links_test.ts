import { assert, assertEquals } from "jsr:@std/assert@1.0.19";

Deno.test("Projects exposes scoped link tools with separate draft confirmation and preserved revision", async () => {
  type Handler = (request: Request) => Promise<Response>;
  let handler: Handler | undefined;
  const source = "https://fixture.supabase.test";
  const owner = "fe0b73ab-0b94-46cc-b477-7879ab7ac29a";
  const action = "b4b874c4-a0a0-4879-8031-21c1c29d3be7";
  const exactRevision = "2026-12-08T12:12:13.123456+00:00";
  const linkId = "fcd60b02-6a97-478c-b871-7aecc5575f72";
  const article = "https://lef.tec.br/servicos/itsm/";
  const token = "Bearer fixture-owner-token";
  const calls: string[] = [];
  const auth = { authorization: token, "content-type": "application/json" };
  const fetch = globalThis.fetch;
  const serve = Deno.serve;
  const settings = {
    SUPABASE_URL: source, SUPABASE_ANON_KEY: "fixture-anon",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service", LEF_CAMPAIGN_ORIGIN: "https://campaigns.lef.tec.br",
  };
  const saved = Object.keys(settings).map((name) => [name, Deno.env.get(name)] as const);
  try {
    for (const [name, value] of Object.entries(settings)) Deno.env.set(name, value);
    Deno.serve = ((fn: Handler) => { handler = fn; }) as typeof Deno.serve;
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      if (url.origin === source && url.pathname === "/auth/v1/user") {
        if (headers.get("authorization") !== token) return new Response(null, { status: 401 });
        return Response.json({ id: owner });
      }
      calls.push(url.pathname);
      if (url.origin === "https://campaigns.lef.tec.br") {
        assertEquals(headers.get("authorization"), token);
        assertEquals(init?.redirect, "error");
        if (url.pathname === "/api/attribution/v1/links/batch") {
          assertEquals(JSON.parse(String(init?.body)), { confirmed: true, items: [{ action_id: action }] });
          return Response.json({ results: [{ outcome: "created" }] });
        }
        if (url.pathname === "/api/attribution/v1/links/activate") {
          assertEquals(JSON.parse(String(init?.body)), { confirmed: true, items: [{ link_id: linkId, expected_version: 1 }] });
          return Response.json({ results: [{ outcome: "activated" }] });
        }
        if (url.pathname === "/api/attribution/v1/action-links") {
          assertEquals(url.searchParams.getAll("action_id"), [action]);
          assertEquals(url.searchParams.get("start_date"), "2026-12-01");
          assertEquals(url.searchParams.get("end_date"), "2026-12-07");
          return Response.json({ total_accesses: 6 });
        }
      }
      if (url.origin === source && url.pathname === "/rest/v1/rpc/lef_project_insert_campaign_link") {
        assertEquals(headers.get("authorization"), "Bearer fixture-service");
        assertEquals(JSON.parse(String(init?.body)), {
          p_owner: owner, p_action: action, p_placement: "primary", p_expected_updated_at: exactRevision,
        });
        return Response.json({ outcome: "inserted", short_url: "https://lef.tec.br/go/ia01" });
      }
      if (url.origin === source && url.pathname === "/rest/v1/rpc/lef_project_replace_campaign_link") {
        assertEquals(headers.get("authorization"), "Bearer fixture-service");
        assertEquals(JSON.parse(String(init?.body)), {
          p_owner: owner, p_action: action, p_placement: "primary", p_expected_updated_at: exactRevision,
          p_original_url: article,
        });
        return Response.json({ outcome: "replaced", short_url: "https://lef.tec.br/go/ia01", content_review_required: true });
      }
      throw new Error("Unexpected fixture request " + url.pathname);
    };
    await import("./index.ts");
    assert(handler);
    const request = (method: string, params?: unknown, authenticated = true) => new Request(source, {
      method: "POST", headers: authenticated ? auth : {},
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const catalog = await (await handler(request("tools/list"))).json();
    const names = catalog.result.tools.map((tool: { name: string }) => tool.name);
    for (const name of ["prepare_campaign_links", "get_campaign_links", "insert_campaign_link_in_draft",
      "activate_campaign_links", "replace_campaign_link_in_publication"]) assert(names.includes(name));
    assertEquals((await handler(request("tools/list", undefined, false))).status, 401);
    const call = async (name: string, args: unknown) => {
      const reply = await (await handler!(request("tools/call", { name, arguments: args }))).json();
      return { error: reply.result.isError, result: JSON.parse(reply.result.content[0].text) };
    };
    assertEquals((await call("prepare_campaign_links", { items: [{ action_id: action }] })).error, true);
    assertEquals((await call("insert_campaign_link_in_draft", { action_id: action })).error, true);
    assertEquals((await call("activate_campaign_links", { items: [{ link_id: linkId, expected_version: 1 }] })).error, true);
    assertEquals((await call("replace_campaign_link_in_publication", { action_id: action, original_url: article })).error, true);
    assertEquals(calls, []);
    assertEquals((await call("prepare_campaign_links", { confirmed: true, items: [{ action_id: action }] })).result.results[0].outcome, "created");
    assertEquals((await call("get_campaign_links", { action_ids: [action], start_date: "2026-12-01", end_date: "2026-12-07" })).result.total_accesses, 6);
    assertEquals((await call("insert_campaign_link_in_draft", {
      confirmed: true, action_id: action, expected_updated_at: exactRevision,
    })).result.outcome, "inserted");
    assertEquals((await call("activate_campaign_links", {
      confirmed: true, items: [{ link_id: linkId, expected_version: 1 }],
    })).result.results[0].outcome, "activated");
    assertEquals((await call("replace_campaign_link_in_publication", {
      confirmed: true, action_id: action, original_url: article, expected_updated_at: exactRevision,
    })).result.content_review_required, true);
    assertEquals(calls, [
      "/api/attribution/v1/links/batch", "/api/attribution/v1/action-links", "/rest/v1/rpc/lef_project_insert_campaign_link",
      "/api/attribution/v1/links/activate", "/rest/v1/rpc/lef_project_replace_campaign_link",
    ]);
  } finally {
    Deno.serve = serve;
    globalThis.fetch = fetch;
    for (const [name, value] of saved) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
});
