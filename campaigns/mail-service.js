import { randomUUID } from "node:crypto";
import { locked, required } from "./db.js";

export async function campaignMail(operation, argument = null) {
  const ticket = randomUUID();
  await locked(db => db.query(
    "insert into lef_journey.mail_ticket(ticket,operation,argument) values($1,$2,$3)",
    [ticket, operation, argument],
  ));
  return fetch(required("SUPABASE_URL") + "/functions/v1/lef-campaign-mail", {
    method:"POST", headers:{"x-campaign-ticket":ticket}, signal:AbortSignal.timeout(45000),
  });
}
