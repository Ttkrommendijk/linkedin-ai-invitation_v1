const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');
const ID = '00000000-0000-4000-8000-000000000001';
const OWNER = '00000000-0000-4000-8000-000000000002';
function fixture(options={}) {
 const session={}; const local={lushaApiKey:'not-a-real-key'};
 const person={id:ID,full_name:'Ana Silva',company:'Example',company_id:null,linkedin_url:'https://www.linkedin.com/in/ana/',email:'',phone:'',...options.person};
 const context={supabaseUrl:'https://crm.example',supabaseAnonKey:'public',accessToken:'owner-token',userId:OWNER};
 let revision=options.hosted?'host-key':null;
 const calls=[],writes=[];let searches=0,enriches=0;
 const storage=bag=>({get:async keys=>keys===null?{...bag}:typeof keys==='string'?{[keys]:bag[keys]}:Object.fromEntries(keys.map(k=>[k,bag[k]])),set:async values=>Object.assign(bag,values),remove:async keys=>{for(const k of [].concat(keys))delete bag[k];}});
 const fetch=async(url,init)=>{
  let body=JSON.parse(init.body);
  if(url.includes('/lef-crm-mcp')) {
   const {name,arguments:a}=body.params;
   if(options.unowned)return Response.json({result:{isError:true,content:[{type:'text',text:JSON.stringify({error:'contact was not found or is not owned by this user'})}]}});
   if(name==='update_contact') {
    if(options.failSave && !writes.length) {writes.push({failed:true});return new Response('',{status:500});}
    writes.push(a);for(const f of ['email','phone'])if(f in a)person[f]=a[f];
   }
   return Response.json({result:{content:[{type:'text',text:JSON.stringify({contact:{...person},company:null})}]}});
  }
  assert.equal(url,'https://crm.lef.tec.br/api.php');
  assert.equal(init.headers.Authorization,'Bearer owner-token');
  assert.equal(init.credentials,'omit');
  assert.equal(init.headers.api_key,undefined);
  if(body.action==='lusha-settings')return Response.json({revision});
  if(body.action==='migrate-lusha-settings'){
   assert.equal(body.key,'not-a-real-key');assert.equal(revision,null);
   return Response.json({revision:revision='host-key'});
  }
  assert.equal(body.action,'lusha-provider');assert.equal(body.key,undefined);
  url+='/'+body.operation;body=body.body;calls.push({url,body});
  if(url.endsWith('/search')) {
   searches++;
   if(options.http)return new Response('SECRET SHOULD NOT LEAK',{status:options.http});
   return Response.json({results:options.noMatch?[]:[{clientReferenceId:options.wrongReference?'other':ID,id:'lusha-123',firstName:'Ana',lastName:'Silva',company:{name:'Example'},socialLinks:{linkedin:person.linkedin_url},has:['emails','phones'],canReveal:[{field:'emails',credits:1},{field:'phones',credits:5}]}],billing:{creditsCharged:1}});
  }
  assert.ok(url.endsWith('/enrich'));enriches++;
  if(options.timeout) {const e=Error('timed out');e.name='AbortError';throw e;}
  assert.equal(body.waterfallEnabled,false);
  if(options.concurrentChange)person.phone='existing-number';
  return Response.json({results:[{id:options.wrongRevealId?'other':'lusha-123',emails:[{email:'private@example.test',type:'private'},{email:'ana@example.test',type:'work'}],phones:[{number:'+5511999998888',type:'mobile'}]}],billing:{creditsCharged:6}});
 };
 const ctx=vm.createContext({URL,TextEncoder,Uint8Array,crypto:webcrypto,Date,AbortController,setTimeout,clearTimeout,fetch,chrome:{storage:{local:storage(local),session:storage(session)}},LEFSupabaseService:{getSupabaseRequestContext:async()=>context}});
 vm.runInContext(fs.readFileSync('src/background/lusha-service.js','utf8'),ctx);
 return {api:ctx.LEFLushaService,calls,writes,person,context,local,session,counts:()=>({searches,enriches}),lookup:()=>ctx.LEFLushaService.lookup({contact_id:ID}),add:(preview,selection='both')=>ctx.LEFLushaService.add({token:preview.token,contact_id:ID,selection,confirmed:true})};
}
test('lookup uses LinkedIn and returns a preview only, without revealing or writing',async()=>{
 const f=fixture();const p=await f.lookup();assert.equal(p.found,true);assert.equal(p.match.name,'Ana Silva');assert.equal(p.match.costs[1].credits,5);assert.equal(f.counts().enriches,0);assert.equal(f.writes.length,0);
 const search=f.calls.find(c=>c.url.endsWith('/search'));assert.equal(search.body.contacts[0].linkedinUrl,'https://www.linkedin.com/in/ana');assert.equal(JSON.stringify(p).includes('not-a-real-key'),false);
});
for(const [selection,fields] of [['email',['emails']],['phone',['phones']],['both',['emails','phones']]])test(`only reveals and saves selected ${selection} fields; replay does not charge again`,async()=>{
 const f=fixture();const p=await f.lookup();const r=await f.add(p,selection);const call=f.calls.find(c=>c.url.endsWith('/enrich'));assert.deepEqual(call.body.reveal,fields);assert.equal(f.writes.length,1);
 assert.equal('email' in f.writes[0],selection!=='phone');assert.equal('phone' in f.writes[0],selection!=='email');if(selection!=='phone')assert.equal(f.person.email,'ana@example.test');
 await f.add(p,selection);assert.equal(f.counts().enriches,1);assert.equal(f.writes.length,1);assert.ok(r.added.length);
});
test('existing values are neither revealed nor overwritten, including a change during request',async()=>{
 const f=fixture({person:{email:'existing@example.test'},concurrentChange:true});const p=await f.lookup();const r=await f.add(p);assert.equal(f.calls.find(c=>c.url.endsWith('/enrich')).body.reveal[0],'phones');assert.equal(f.writes.length,0);assert.equal(f.person.email,'existing@example.test');assert.equal(r.preserved[0],'phone');
});
test('confirmed preview, exact contact, owner, key and unchanged identity required before reveal',async()=>{
 const f=fixture();const p=await f.lookup();await assert.rejects(f.api.add({token:p.token,contact_id:ID,selection:'both'}),/Confirm/);
 f.context.userId='00000000-0000-4000-8000-000000000003';await assert.rejects(f.add(p),/account changed/);f.context.userId=OWNER;
 f.person.full_name='Different Person';await assert.rejects(f.add(p),/person changed/);assert.equal(f.counts().enriches,0);
});
test('missing key or unowned/unregistered person does not call Lusha',async()=>{
 const a=fixture();delete a.local.lushaApiKey;await assert.rejects(a.lookup(),/API key/);assert.equal(a.counts().searches,0);
 const b=fixture({unowned:true});await assert.rejects(b.lookup(),/not owned/);assert.equal(b.counts().searches,0);
});
test('fallback identifiers require usable name and company; no arbitrary search URL',async()=>{
 const f=fixture({person:{linkedin_url:'https://www.linkedin.com/search/results/all/',email:''}});await f.lookup();const q=f.calls.find(c=>c.url.endsWith('/search')).body.contacts[0];assert.equal(q.firstName,'Ana');assert.equal(q.lastName,'Silva');assert.equal(q.companyName,'Example');assert.equal('linkedinUrl' in q,false);
 const b=fixture({person:{linkedin_url:'',company:''}});await assert.rejects(b.lookup(),/needs/);assert.equal(b.counts().searches,0);
});
test('no match and wrong search reference cannot reveal',async()=>{
 assert.equal((await fixture({noMatch:true}).lookup()).found,false);await assert.rejects(fixture({wrongReference:true}).lookup(),/ambiguous/);
});
test('bad reveal identity does not write; uncertain reveal is not retried',async()=>{
 const f=fixture({wrongRevealId:true});const p=await f.lookup();await assert.rejects(f.add(p),/not be confirmed/);await assert.rejects(f.add(p),/uncertain/);assert.equal(f.counts().enriches,1);assert.equal(f.writes.length,0);
 const t=fixture({timeout:true});const q=await t.lookup();await assert.rejects(t.add(q),/timed out/);await assert.rejects(t.add(q),/uncertain/);assert.equal(t.counts().enriches,1);
});
test('CRM failure retries cached revealed data without another provider charge',async()=>{
 const f=fixture({failSave:true});const p=await f.lookup();await assert.rejects(f.add(p),/CRM HTTP/);const r=await f.add(p);assert.equal(f.counts().enriches,1);assert.equal(r.added.length,2);
});
test('provider permission/credit failures are readable and do not leak response body',async()=>{
 for(const http of [401,402,403,429]){const f=fixture({http});await assert.rejects(f.lookup(),e=>e.message.includes('HTTP '+http)&&!e.message.includes('SECRET'));assert.equal(f.writes.length,0);}
});

test('a hosted key works across installations and clears the legacy copy',async()=>{
 const a=fixture({hosted:true});await a.lookup();assert.equal(a.local.lushaApiKey,undefined);
 const b=fixture({hosted:true});delete b.local.lushaApiKey;await b.lookup();assert.equal(b.counts().searches,1);
});
