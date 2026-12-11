import { one, owner } from "./db.js";

export function profileKey(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username || u.password || !/^(?:(?:www|br)\.)?linkedin\.com$/.test(u.host)) return "";
    const key = u.pathname.match(/^\/in\/((?:[\w-]|%[\da-f]{2})+)\/?$/i)?.[1];
    return key && key.length <= 600 ? key.toLowerCase() : "";
  } catch { return ""; }
}

const pending = `from lef_journey.member m join lef_journey.campaign j on j.id=m.journey
  join public.linkedin_invitations p on p.id=m.person and p.uuid=j.owner_id
  where j.owner_id=$1 and j.active and m.withdrawn_at is null and m.state='active' and not p.archived
    and m.profile_request is not null and m.profile_requested_at > now()-interval '2 minutes'
    and not exists(select from lef_journey.exclusion x where x.owner_id=j.owner_id and x.person=m.person)`;

export async function profileBridge(db, action, b) {
  const claiming = action === "claim";
  if (!claiming && action !== "result") throw Error("Unknown profile refresh action");
  if (claiming) await db.query("update lef_journey.installation set profile_worker_seen=now() where owner_id=$1",[owner()]);
  const job = await one(db, `select m.profile_key,m.profile_request,p.linkedin_url ${pending}
    and ${claiming ? "not m.profile_claimed order by m.profile_requested_at limit 1" : "m.profile_claimed and m.profile_request=$2"}`,
    claiming ? [owner()] : [owner(),b.id]);
  if (!job) return {};
  const id = job.profile_request;
  const key = profileKey(job.linkedin_url);
  if (claiming && key && key === job.profile_key) {
    await db.query("update lef_journey.member set profile_claimed=true where profile_request=$1",[id]);
    return {id,url:"https://www.linkedin.com/in/"+key+"/"};
  }
  const raw = b.profile;
  if (!claiming && key && key === job.profile_key && raw && profileKey(raw.url) === key) {
    const profile = {};
    for (const field of ["name","first_name","headline","company","location","about","recent_experience","excerpt_fallback"]) {
      if (typeof raw[field] === "string" && raw[field].trim()) profile[field] = raw[field].trim().slice(0,field === "about" ? 4000 : 1200);
    }
    if (Object.hasOwn(raw,"linkedin_recipient_urn")) {
      profile.linkedin_recipient_urn = /^urn:li:fsd_profile:[A-Za-z0-9_-]{8,120}$/.test(raw.linkedin_recipient_urn || "")
        ? raw.linkedin_recipient_urn : null;
    }
    if (Array.isArray(raw.recent_activity)) profile.recent_activity = raw.recent_activity.filter(post =>
      typeof post?.text === "string" && typeof post.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(post.date) &&
      /^https:\/\/www\.linkedin\.com\/feed\/update\/urn:li:activity:\d+\/?$/.test(post.url)
    ).slice(0,3).map(({date,url,text}) => ({date,url,text:text.slice(0,950)}));
    if (profile.name && (profile.headline || profile.about || profile.recent_experience || profile.recent_activity?.length || profile.linkedin_recipient_urn)) {
      await db.query(`insert into public.linkedin_profile_snapshots(owner_id,profile_key,profile) values($1,$2,$3)
        on conflict(owner_id,profile_key) do update set profile=excluded.profile`,[owner(),key,profile]);
    }
  }
  await db.query("update lef_journey.member set profile_request=null,due=least(due,now()) where profile_request=$1",[id]);
  return {};
}
