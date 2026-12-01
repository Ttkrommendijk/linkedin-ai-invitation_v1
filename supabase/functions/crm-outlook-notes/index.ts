import { accessToken, ownConnection, db } from "../lef-microsoft365-oauth/connection.ts";
import { convert } from "npm:html-to-text@9.0.5";
import { pageRequest,nextCursor,itemFor } from "./sync.mjs";

const rpc = (name:string,args:unknown) => db("rpc/crm_outlook_"+name,{method:"POST",body:JSON.stringify(args)});
Deno.serve(async req => {
  const ticket = req.headers.get("x-crm-sync-ticket") || "";
  if (req.method!=="POST" || !/^[0-9a-f-]{36}$/i.test(ticket)) return new Response(null,{status:403});
  const job = await rpc("begin",{t:ticket});
  if (!job) return new Response(null,{status:403});
  const [stream] = job.streams;
  const connection = await ownConnection(stream.owner_id);
  if (connection?.status!=="active" || connection.microsoft_user_id!==stream.mailbox_id) return new Response(null,{status:409});
  const token = await accessToken(stream.owner_id);
  const deadline = Date.now()+70000;
  const results: Record<string,string> = {};
  const addresses = new Set(job.addresses);
  const get = async (input:string,allowMissing=false) => {
    const url = new URL(input);
    if (url.origin!=="https://graph.microsoft.com" || !url.pathname.startsWith("/v1.0/") || url.username || url.password) throw Error("Invalid Graph URL");
    const response = await fetch(url,{redirect:"error",headers:{Authorization:"Bearer "+token,
      Prefer:'IdType="ImmutableId", outlook.body-content-type="text", outlook.timezone="UTC", odata.maxpagesize=10'},signal:AbortSignal.timeout(18000)});
    if (allowMissing && response.status===404) return null;
    if (!response.ok) throw Error("Graph "+response.status);
    return response.json();
  };
  await Promise.all(job.streams.map(async (s:any) => {
    try {
      for (let pages=0;pages<6 && Date.now()<deadline;pages++) {
        const request = pageRequest(s,Date.now());
        let data;
        try { data=await get(request.url); }
        catch (error) {
          if (String(error)==="Error: Graph 410" && s.cursor_data.url) {
            await rpc("apply",{k:s.kind,rev:s.revision,items:[],next_cursor:s.kind==="email"?{through:s.cursor_data.since || s.started}:{}});
          }
          throw error;
        }
        if (!Array.isArray(data.value)) throw Error("Graph response missing items");
        const items=[];
        for (const row of data.value) {
          const item=await itemFor(s.kind,row,addresses,get,(html:string)=>convert(html,{wordwrap:false,limits:{maxInputLength:Infinity,maxChildNodes:Infinity,maxBaseElements:Infinity,maxDepth:Infinity}}));
          if (item) items.push(item);
        }
        const cursor=nextCursor(s.kind,request,data);
        if (!await rpc("apply",{k:s.kind,rev:s.revision,items,next_cursor:cursor})) break;
        s.cursor_data=cursor; s.revision++;
        if (!data["@odata.nextLink"]) break;
      }
      results[s.kind]="ok";
    } catch(error) {
      results[s.kind]=/^Error: Graph \d+$/.test(String(error)) ? String(error) : "Page processing failed";
    }
  }));
  return Response.json(results,{status:Object.values(results).every(s=>s==="ok")?200:502});
});
