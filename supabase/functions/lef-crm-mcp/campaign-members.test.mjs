import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { emailTools, createEmailService } from './email.mjs';
const source=readFileSync(new URL('./index.ts',import.meta.url),'utf8');
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const owner=id(1),other=id(2),campaignId=id(3),companyId=id(4);
function harness({cap=50,duplicate=false,missing=false,fail=false,stuck=false,name='HDI EXPERIENCE 26'}={}) {
 const calls=[];
 const people=Array.from({length:121},(_,i)=>({id:id(i+100),uuid:owner,full_name:'Person '+i,email:i?'p'+i+'@example.test':null,headline:'IT manager',company_id:i%2?companyId:null,company:'Registered company',status:'invited',accepted:false,archived:i===120,linkedin_url:null,person_campaign:[{campaign_id:campaignId,person_id:id(i+100)}]}));
 people.push({...people[0],id:id(500),uuid:other});
 const db=async(path,init={})=>{
  calls.push(path);assert.equal(init.method||'GET','GET');
  const u=new URL('https://example.test/'+path),p=u.searchParams;
  if(u.pathname==='/campaign'){
   if(missing)return [];
   assert.equal(p.get('select'),'campaign_id,campaign_name,archived');
   if(p.has('campaign_id'))assert.equal(p.get('campaign_id'),'eq.'+campaignId);
   else assert.equal(p.get('campaign_name'),'eq.'+name);
   return [{campaign_id:campaignId,campaign_name:name,archived:false},...(duplicate?[{campaign_id:id(5),campaign_name:name,archived:false}]:[])];
  }
  if(u.pathname==='/company'){
   assert.equal(p.get('company_id'),'in.('+companyId+')');
   return [{company_id:companyId,company_name:'Linked company'}];
  }
  assert.equal(u.pathname,'/linkedin_invitations');
  assert.equal(p.get('uuid'),'eq.'+owner);assert.equal(p.get('person_campaign.campaign_id'),'eq.'+campaignId);
  assert.match(p.get('select'),/person_campaign!inner/);assert.equal(p.get('order'),'id.asc');
  if(fail&&p.has('id'))throw Error('later page failed');
  let rows=people.filter(x=>x.uuid===owner&&(!p.has('archived')||!x.archived));
  if(p.has('id')&&!stuck)rows=rows.filter(x=>x.id>p.get('id').slice(3));
  return rows.slice(0,Math.min(cap,Number(p.get('limit'))));
 };
 const ctx=vm.createContext({URL,Response,Request,console,Date,emailTools,createEmailService,Deno:{env:{get:()=>''},serve:()=>{}},mockDb:db});
 vm.runInContext(stripTypeScriptTypes(source.replace(/^import .*;\r?\n/gm,''))+'\ndb=mockDb;globalThis.api={callTool,tools};',ctx);
 return {calls,api:ctx.api,call:args=>ctx.api.callTool('list_campaign_members',args,{id:owner})};
}
test('read-only tool is in actual catalog and returns requested fields',async()=>{
 const h=harness(),tool=h.api.tools.find(t=>t.name==='list_campaign_members');assert.ok(tool);assert.equal(tool.annotations.readOnlyHint,true);
 const r=await h.call({campaign_id:campaignId,limit:2});assert.equal(r.campaign.campaign_id,campaignId);assert.equal(r.count,2);
 const [a,b]=r.members;assert.equal(a.person_id,id(100));assert.equal(a.person_name,'Person 0');assert.equal(a.company_name,'Registered company');assert.equal(a.company_id,null);assert.equal(a.email,null);
 assert.equal(b.company_id,companyId);assert.equal(b.company_name,'Linked company');assert.equal(b.role,'IT manager');assert.equal(b.status,'invited');assert.equal(b.membership.person_id,b.person_id);
 assert.equal(r.status_source,'linkedin_invitations.status');
 const empty=await h.call({campaign_id:campaignId,after:id(9999)});assert.equal(empty.count,0);assert.equal(empty.next_after,null);assert.equal(empty.campaign.campaign_id,campaignId);
});
test('exact campaign names including punctuation stay literal',async()=>{
 const name='Event & extra=eq.injected, \"quoted\" \\ group';const h=harness({name});const r=await h.call({campaign_name:name});assert.equal(r.campaign.campaign_name,name);
});
test('TOPdesk client name is sent without synthetic quotation marks',async()=>{
 const h=harness({name:'TOPdesk client'});const r=await h.call({campaign_name:'TOPdesk client'});
 assert.equal(r.campaign.campaign_name,'TOPdesk client');
 const p=new URL('https://example.test/'+h.calls[0]).searchParams;
 assert.equal(p.get('campaign_name'),'eq.TOPdesk client');assert.equal(p.has('extra'),false);
});
test('duplicate name is ambiguous; no member query follows',async()=>{
 const h=harness({duplicate:true});const r=await h.call({campaign_name:'HDI EXPERIENCE 26'});assert.equal(r.ambiguous,true);assert.equal(r.matches.length,2);assert.equal(h.calls.length,1);
});
test('missing campaign fails instead of inventing empty membership',async()=>{await assert.rejects(harness({missing:true}).call({campaign_id:campaignId}),/not found/);});
test('pagination traverses server-capped short pages and excludes other owner/archived',async()=>{
 const h=harness({cap:7});let after,all=[];
 do{const r=await h.call({campaign_id:campaignId,after});all.push(...r.members);after=r.next_after;}while(after);
 assert.equal(all.length,120);assert.equal(new Set(all.map(m=>m.person_id)).size,120);assert.equal(all.some(m=>m.person_id===id(500)),false);
 const included=await h.call({campaign_id:campaignId,after:id(219),include_archived:true});assert.equal(included.members[0].archived,true);
});
test('bad inputs fail before database access',async()=>{
 const h=harness();for(const args of [{},{campaign_id:campaignId,campaign_name:'x'},{campaign_id:'invalid'},{campaign_name:'  '},{campaign_id:campaignId,after:'invalid'},{campaign_id:campaignId,include_archived:'true'}])await assert.rejects(h.call(args));assert.equal(h.calls.length,0);
});
test('page failure or non-advancing cursor stays an error',async()=>{
 await assert.rejects(harness({fail:true}).call({campaign_id:campaignId,after:id(100)}),/later page failed/);
 await assert.rejects(harness({stuck:true}).call({campaign_id:campaignId,after:id(110)}),/did not advance/);
});
