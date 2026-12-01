import { verificationMail } from './mail.mjs';

async function rpc(name:string, body:object) {
  const service=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const r=await fetch(Deno.env.get('SUPABASE_URL')+'/rest/v1/rpc/'+name,{method:'POST',
    headers:{apikey:service,Authorization:'Bearer '+service,'content-type':'application/json'},body:JSON.stringify(body)});
  if(!r.ok) throw Error('CRM unavailable');
  return r.json();
}
Deno.serve(async req=>{
  if(req.method!=='POST') return new Response(null,{status:405});
  const ticket=req.headers.get('x-verification-ticket');
  if(!ticket || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(ticket)) return new Response(null,{status:403});
  try {
    const job=await rpc('consume_website_verification_ticket',{p_ticket:ticket});
    if (!job) return new Response(null,{status:403});
    const key=Deno.env.get('RESEND_API_KEY') || await rpc('crm_resend_api_key',{});
    if(!key) throw Error('Sender unavailable');
    const r=await fetch('https://api.resend.com/emails',{method:'POST',
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json','Idempotency-Key':'verify/'+job.brand.replaceAll(' ','-')+'/'+job.id},
      body:JSON.stringify(verificationMail(job)),signal:AbortSignal.timeout(12000)});
    return new Response(null,{status:r.ok?204:502});
  } catch { return new Response(null,{status:502}); }
});
