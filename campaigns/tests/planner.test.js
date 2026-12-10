import assert from "node:assert/strict";
import test from "node:test";
import { decideWithPrompts } from "../agent.js";

test("separate campaign prompts select once and draft only the selected action", async t => {
  const replies = [], calls = [];
  const env = {...process.env};
  process.env.OPENAI_API_KEY = "fixture";
  process.env.OPENAI_MODEL = "fixture";
  t.after(() => {
    for (const key of ["OPENAI_API_KEY","OPENAI_MODEL"]) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
  });
  t.mock.method(globalThis,"fetch",async (_url, options) => {
    calls.push(JSON.parse(options.body).messages);
    assert.ok(replies.length);
    return Response.json({choices:[{message:{content:JSON.stringify(replies.shift())}}]});
  });
  const context = {brief:"Help with a documented project",profile:{name:"Ana"},attempts:0,sentEmailCount:0};
  const prompts = {strategy:"Strategy fixture",email:"Email fixture",whatsapp:"WhatsApp fixture"};
  const choice = {action:"email",reason:"Relevant to the project",days:0};
  replies.push(choice,{subject:"Project",body:"Olá, Ana."});
  assert.deepEqual(await decideWithPrompts(context,["email","whatsapp"],prompts),{...choice,subject:"Project",body:"Olá, Ana."});
  assert.match(JSON.stringify(calls[0]),/Strategy fixture/);
  assert.doesNotMatch(JSON.stringify(calls[0]),/Email fixture|WhatsApp fixture/);
  assert.match(JSON.stringify(calls[1]),/Email fixture/);
  assert.doesNotMatch(JSON.stringify(calls[1]),/Strategy fixture|WhatsApp fixture|mensagem para o celular/);

  const wait = {action:"wait",reason:"Await the agreed date",days:2};
  replies.push(wait);
  assert.deepEqual(await decideWithPrompts(context,["email"],prompts),wait);
  assert.equal(calls.length,3);

  replies.push({...choice,action:"whatsapp"});
  await assert.rejects(decideWithPrompts(context,["email"],prompts),/Invalid agent decision/);
  assert.equal(calls.length,4);

  replies.push(choice,{action:"whatsapp",body:"Incorrect channel"});
  await assert.rejects(decideWithPrompts(context,["email","whatsapp"],prompts),/Draft changed the selected action/);
  replies.push({...choice,action:"whatsapp"},{body:"Olá, Ana."});
  const whatsapp = await decideWithPrompts(context,["whatsapp"],prompts);
  assert.equal(whatsapp.action,"whatsapp");
  assert.equal(whatsapp.subject,"");
  assert.match(JSON.stringify(calls.at(-1)),/WhatsApp fixture/);
  assert.doesNotMatch(JSON.stringify(calls.at(-1)),/Email fixture|cada e-mail/);
});
