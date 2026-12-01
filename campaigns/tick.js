import { retryVerifications } from "./website-inquiry.js";
import { pool, locked, owner, one } from "./db.js";
import { plan, reviewReply, syncAudience, sendingPolicy } from "./journey.js";
import { setTimeout as sleep } from "node:timers/promises";
import { workTime, liveDeliveryEnabled } from "./policy.js";
import { rebuildQueue } from "./slots.js";
import { sendEmail } from "./mail.js";
try {
  await locked((db) =>
    db.query(
      "update lef_journey.touch set state='uncertain' where state='dispatching' and claimed<now()-interval '5 minutes'",
    ),
  );
  await retryVerifications();
  await syncAudience();
  await locked(async db => {
    const pacing = await one(db, "select settings from lef_journey.pacing where owner_id=$1",[owner()]);
    if (pacing?.settings.slot_version === 2) return;
    await rebuildQueue(db, await sendingPolicy(db));
    await db.query(`insert into lef_journey.pacing(owner_id,settings) values($1,'{"slot_version":2}')
      on conflict(owner_id) do update set settings=lef_journey.pacing.settings || excluded.settings`, [owner()]);
  });
  await reviewReply();
  // Hostinger launches this finite job every five minutes. During a sending
  // window, pick up completions between launches (including WhatsApp receipts).
  const until = Date.now() + 275000;
  const live = liveDeliveryEnabled();
  do {
    if (live) await sendEmail();
    await plan();
    if (!live || !workTime(new Date(),await locked(sendingPolicy)) || Date.now()+15000>=until) break;
    await sleep(15000);
  } while (Date.now()<until);
} catch (error) {
  console.error("Campaign tick failed:", error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
