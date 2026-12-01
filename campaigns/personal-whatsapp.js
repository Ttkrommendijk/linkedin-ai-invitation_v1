import {conversationBridge} from "./conversation.js";
import {one, owner} from "./db.js";
import {phone} from "./policy.js";
import {claimManual, manualBridge} from "./manual-whatsapp.js";

export async function senderSettings(db,user,request) {
  const company = await one(db,"select campaign_phone from lef_journey.installation where owner_id=$1",[owner()]);
  if (request.action==="pair") {
    const number = phone(request.phone);
    if (!number || number===company.campaign_phone) throw Error("Enter your personal WhatsApp number with country code.");
    const updated = await one(db,`update lef_journey.personal_whatsapp set pairing_id=gen_random_uuid(),pairing_phone=$3,
      pairing_until=now()+interval '2 minutes',pairing_code=null
      where installation_owner=$1 and user_id=$2 and (phone is null or phone=$3)
      and (synced is null or synced<now()-interval '75 seconds') returning user_id`,[owner(),user,number]);
    if (!updated) throw Error("This personal sender is already connected or unavailable for pairing.");
  }
  const personal = await one(db,`select phone,synced>now()-interval '75 seconds' online,
    case when pairing_until>now() then pairing_code end code,pairing_until>now() pairing
    from lef_journey.personal_whatsapp where installation_owner=$1 and user_id=$2`,[owner(),user]);
  return {company:company.campaign_phone,personal:personal || null};
}

export async function personalBridge(db,user,path,b) {
  const ids = [owner(),user];
  if (path==="pair") {
    return await one(db,`select pairing_id as id,pairing_phone as phone from lef_journey.personal_whatsapp
      where installation_owner=$1 and user_id=$2 and pairing_until>now()`,ids) || null;
  }
  if (path==="code") {
    if (!/^[A-Z0-9]{8}$/i.test(b.code)) throw Error("Invalid link code.");
    await db.query(`update lef_journey.personal_whatsapp set pairing_code=$4 where installation_owner=$1 and user_id=$2
      and pairing_id=$3 and pairing_until>now()`,[...ids,b.id,b.code]);
    return {};
  }
  if (!phone(b.account)) throw Error("Linked account required.");
  const linked = await one(db,`update lef_journey.personal_whatsapp set phone=$3,synced=now(),pairing_code=null,pairing_until=null
    where installation_owner=$1 and user_id=$2 and (phone=$3 or (phone is null and pairing_phone=$3))
    and $3 is distinct from (select campaign_phone from lef_journey.installation where owner_id=$1)
    returning user_id`,[...ids,b.account]);
  if (!linked) throw Error("Linked account mismatch.");
  if (path==="claim") return await claimManual(db,user) || null;
  if (path==="verify" || path==="result") {
    const result = await manualBridge(db,"/bridge/"+path,b,user);
    return result ?? false;
  }
  if (path==="conversations" || path==="conversation") return conversationBridge(db,user,path,b);
  if (path==="reply") {
    if (!b.id || typeof b.body!=="string" || !b.body.trim() || !Number.isFinite(Date.parse(b.at))) throw Error("Invalid reply.");
    const job = await one(db,`select person from lef_journey.manual_whatsapp where id=$1 and owner_id=$2 and sender_user_id=$3
      and sender_phone=$4 and destination=$5 and claimed<=$6 and state in ('sent','dispatching','uncertain')`,
      [b.job,...ids,b.account,b.phone,b.at]);
    if (job && await one(db,"insert into lef_journey.personal_whatsapp_reply values($1,$2) on conflict do nothing returning event_id",[user,b.id]))
      await db.query(`insert into public.note(creator,main_person_id,note_title,note_description,notes_type,date,status,archived)
        values($1,$2,$3,$4,'whatsapp',$5,'ready',false)`,[user,job.person,"WhatsApp reply · "+b.account,b.body.slice(0,4000),b.at]);
    return {};
  }
  throw Error("Unknown personal bridge operation.");
}
