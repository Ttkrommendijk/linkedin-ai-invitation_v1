import assert from "node:assert/strict";
import test from "node:test";
import {validateReview} from "../review-decision.js";

const schedule = (after, minutes) => ({action:"schedule", reason:"Campaign strategy", timing:{after, minutes}});
const skip = {action:"skip", reason:"No relevant click", timing:null};
const plan = () => ({status:"active", reason:"Follow-up due", channels:{
  email:schedule("now",0), whatsapp:skip, linkedin_dm:schedule("now",1440)
}, nextReview:{after:"email", minutes:4320}});
test("one review can schedule two sends and anchor a review to actual email dispatch", () => {
  const p = plan();
  assert.equal(validateReview(p, ["email","linkedin_dm"], []), p);
});
test("third email can depend on WhatsApp while a DM booking is kept", () => {
  const p = plan();
  p.channels.email = schedule("whatsapp",120);
  p.channels.whatsapp = schedule("now",0);
  p.channels.linkedin_dm = {action:"keep", reason:"Already booked", timing:null};
  assert.equal(validateReview(p, ["email","whatsapp"], ["linkedin_dm"]), p);
  p.channels.whatsapp = schedule("email",0);
  assert.throws(() => validateReview(p, ["email","whatsapp"], ["linkedin_dm"]));
});
test("reject duplicate, unavailable, and unanchored decisions", () => {
  assert.throws(() => validateReview(plan(), ["email","linkedin_dm"], ["email"]));
  assert.throws(() => validateReview(plan(), ["email"], []));
  const p = plan();
  p.nextReview.after = "whatsapp";
  assert.throws(() => validateReview(p, ["email","linkedin_dm"], []));
});
