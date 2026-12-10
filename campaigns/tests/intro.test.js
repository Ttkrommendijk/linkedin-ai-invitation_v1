import test from "node:test";
import assert from "node:assert/strict";
import {decide} from "../agent.js";

test("first email uses the resource links supplied by each campaign and rejects unlisted destinations", async t => {
  t.mock.method(globalThis,"fetch",async () => Response.json({choices:[{message:{content:JSON.stringify(drafts.shift())}}]}));
  const oldKey=process.env.OPENAI_API_KEY, oldModel=process.env.OPENAI_MODEL;
  process.env.OPENAI_API_KEY="fixture";
  process.env.OPENAI_MODEL="fixture";
  t.after(()=>{
    for (const [k,v] of [["OPENAI_API_KEY",oldKey],["OPENAI_MODEL",oldModel]]) {
      if(v===undefined) delete process.env[k]; else process.env[k]=v;
    }
  });
  const link=k=>"https://example.org/resources/"+k;
  const ctx={brief:["itsm","diagnostico","ia","academy","tecnico"].map(link).join("\n"),attempts:0,
    profile:{role:"Managing Director"},sentEmailCount:0};
  const email=(focus,body)=>({action:"email",days:0,reason:"Fixture",subject:"Fixture",focus,evidence:"Managing Director",body});
  const both=email("ambas","- [ITSM]("+link("itsm")+")\n- [Governança de IA]("+link("ia")+")\nQual tema é prioridade?");
  const wrong=email("ambas",both.body.replace(link("ia"),link("itsm")));
  const generic=email("itsm","[Diagnóstico]("+link("diagnostico")+")");
  const resources=email("ambas",both.body.replace(link("itsm"),link("diagnostico")).replace(link("ia"),link("academy")));
  const unlisted={...generic,body:"[Material](https://unknown.example/resource)"};
  const drafts=[wrong,both,unlisted,unlisted,resources];
  assert.equal((await decide(ctx,["email"])).action,"email");
  assert.equal((await decide(ctx,["email"])).action,"review");
  assert.equal((await decide(ctx,["email"])).action,"email");
  assert.equal(drafts.length,0);
});
