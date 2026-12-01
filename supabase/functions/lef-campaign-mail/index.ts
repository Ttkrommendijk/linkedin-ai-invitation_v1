import { accessToken, ownConnection, db, PROJECT_URL } from "../lef-microsoft365-oauth/connection.ts";
import { renderEmail } from "../lef-crm-mcp/email.mjs";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response(null, {status:405});
  const ticket = req.headers.get("x-campaign-ticket");
  if (!ticket || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(ticket))
    return new Response(null, {status:401});
  try {
    const job = await db("rpc/consume_campaign_mail_ticket", {method:"POST", body:JSON.stringify({p_ticket:ticket})});
    if (!job) return new Response(null, {status:403});
    if (job.operation === "inbox") {
      const connection = await ownConnection(job.owner);
      if (connection?.status !== "active" || connection.email?.trim().toLowerCase() !== job.mailbox)
        return Response.json({error:"CRM reply mailbox does not match the active Outlook connection"}, {status:409});
      const url = new URL(job.url);
      const path = decodeURIComponent(url.pathname);
      const allowed = /^\/v1\.0\/(me|users\('[a-f0-9-]+'\)|users\/[a-f0-9-]+)\/mailfolders(?:\/inbox|\('inbox'\))\/messages\/(?:microsoft\.graph\.)?delta(?:\(\))?$/i;
      if (url.origin !== "https://graph.microsoft.com" || !allowed.test(path) || url.username || url.password ||
          [...url.searchParams.keys()].some(k=>!["$select","$filter","$skiptoken","$deltatoken"].includes(k.toLowerCase())))
        return Response.json({error:"Invalid inbox continuation"}, {status:400});
      if (!path.toLowerCase().startsWith("/v1.0/me/") && !path.toLowerCase().includes(connection.microsoft_user_id.toLowerCase()))
        return new Response(null, {status:403});
      const graph = await fetch(url, {redirect:"error",headers:{authorization:"Bearer "+await accessToken(job.owner),Prefer:"odata.maxpagesize=50"},signal:AbortSignal.timeout(20000)});
      if (!graph.ok) return Response.json({error:"Graph inbox request failed"}, {status:graph.status});
      const data = await graph.json();
      const enrolled = new Set(job.addresses);
      const value = data.value.filter((m:any)=>enrolled.has(m.from?.emailAddress?.address?.trim().toLowerCase()))
        .map((m:any)=>({id:m.id,from:m.from,receivedDateTime:m.receivedDateTime,bodyPreview:m.bodyPreview}));
      return Response.json({value,"@odata.nextLink":data["@odata.nextLink"],"@odata.deltaLink":data["@odata.deltaLink"]});
    }
    const key = Deno.env.get("RESEND_API_KEY") || await db("rpc/crm_resend_api_key",{method:"POST",body:"{}"});
    if (job.operation === "status") return Response.json({sender_ready:Boolean(key && job.sender_ready),mailbox:job.mailbox});
    if (job.operation !== "send" || !key || !job.message) return new Response(null,{status:409});
    const r = await fetch("https://api.resend.com/emails",{method:"POST",
      headers:{Authorization:"Bearer "+key,"Content-Type":"application/json","Idempotency-Key":"crm-email/"+job.message.id},
      body:JSON.stringify(renderEmail(job.message,PROJECT_URL+"/functions/v1/lef-crm-email-events")),signal:AbortSignal.timeout(15000)});
    if (!r.ok) return Response.json({error:"CRM email provider rejected submission"}, {status:502});
    return Response.json({id:(await r.json()).id});
  } catch {
    return Response.json({error:"Campaign mail service failed"}, {status:502});
  }
});
