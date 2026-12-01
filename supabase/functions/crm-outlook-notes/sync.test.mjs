import test from "node:test";
import assert from "node:assert/strict";
import { itemFor,nextCursor,pageRequest } from "./sync.mjs";

test("match To and Cc once and preserve full message, time and link",async()=>{
  const body="First paragraph\n\n"+"Full body line\n".repeat(1500);
  const address={emailAddress:{address:" Person@Example.org "}};
  const mail={id:"fixed",subject:"Follow-up",sentDateTime:"2026-11-26T09:00:00Z",webLink:"https://outlook.example/item",toRecipients:[address],ccRecipients:[address]};
  const note=await itemFor("email",mail,new Set(["person@example.org"]),async()=>({...mail,body:{contentType:"text",content:body}}));
  assert.deepEqual(note.addresses,["person@example.org"]);
  assert.ok(note.description.endsWith(body));
  assert.ok(note.description.includes(mail.webLink));
  assert.equal(await itemFor("email",mail,new Set(),()=>assert.fail("Read unmatched body")),null);
});
test("calendar tombstones resolve moved events and flag deleted events",async()=>{
  const removed={id:"event","@removed":{reason:"deleted"}};
  assert.deepEqual(await itemFor("meeting",removed,new Set(),async()=>null),{id:"event",removed:true});
  const event={id:"event",subject:"Planning",attendees:[{emailAddress:{address:"a@b.test"}}],start:{dateTime:"2026-11-30T09:00:00"},end:{dateTime:"2026-11-30T09:30:00"},body:{contentType:"text",content:"Agenda"}};
  const note=await itemFor("meeting",removed,new Set(["a@b.test"]),async()=>event);
  assert.equal(note.minutes,30);
  assert.ok(note.description.endsWith("Agenda"));
  assert.equal(note.cancelled,false);
});
test("continue sent-mail pages before advancing the high-water mark",()=>{
  const s={kind:"email",started:"2026-11-25T00:00:00Z",cursor_data:{}};
  const first=pageRequest(s,Date.parse("2026-11-26T00:00:00Z"));
  s.cursor_data=nextCursor("email",first,{"@odata.nextLink":"next"});
  assert.equal(pageRequest(s,Date.now()).url,"next");
  assert.deepEqual(nextCursor("email",s.cursor_data,{}),{through:first.through});
});
