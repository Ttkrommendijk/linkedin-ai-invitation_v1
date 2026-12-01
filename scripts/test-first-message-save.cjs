const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
let updated=[],responseRows=[{id:'person'}];
const ctx={URL,console,setTimeout,clearTimeout,
 LEFSupabaseService:{getSupabaseRequestContext:async()=>({supabaseUrl:'https://example.test',supabaseAnonKey:'test',accessToken:'test'})},
 LEFOpenAIService:{fetchWithTimeout:async(url,options)=>{
   const u=new URL(url);
   if(options.method==='GET')return {ok:true,json:async()=>[{id:'person',linkedin_url:'https://br.linkedin.com/in/test/'}]};
   assert.equal(u.searchParams.get('id'),'eq.person');assert.equal(u.searchParams.has('linkedin_url'),false);
   assert.equal(options.headers.Prefer,'return=representation');updated.push(JSON.parse(options.body));
   return {ok:true,json:async()=>responseRows};
 }}};
vm.createContext(ctx);
for(const file of ['src/shared/utils.js','src/background/supabase-invitations.js'])vm.runInContext(fs.readFileSync(file,'utf8'),ctx);
(async()=>{
 const save=ctx.LEFSupabaseInvitations.supabaseUpdateFirstMessage;
 await save({linkedin_url:'https://www.linkedin.com/in/test/',first_message:'Hello',first_message_generated_at:'date'});
 assert.equal(updated[0].first_message,'Hello');
 await save({id:'person',first_message:'Exact text'});
 responseRows=[];await assert.rejects(save({id:'person',first_message:'Text'}),/not updated/);
 console.log('PASS: first-message saves resolve legacy URL to ID and reject zero-row updates');
})().catch(e=>{console.error(e);process.exitCode=1;});
