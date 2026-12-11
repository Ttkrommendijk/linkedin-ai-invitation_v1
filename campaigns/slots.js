import { rows, owner } from "./db.js";

const minute = 60000;

// All callers hold the same owner lock throughout reservation and persistence.
export function slotPlanner(policy, bookings = [], random = Math.random) {
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: policy.zone, year: "numeric", month: "2-digit", day: "2-digit",
    weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const local = time => {
    const parts = Object.fromEntries(clock.formatToParts(time).map(p => [p.type,p.value]));
    return { day: parts.year + parts.month + parts.day, weekday: parts.weekday,
      offset: (Number(parts.hour) - policy.start) * 60 + Number(parts.minute) };
  };
  const days = new Map();
  function record(booking, day) {
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(booking);
  }
  for (const b of bookings) record(b, local(b.at).day);
  const width = (policy.end - policy.start) * 60;
  return (channel, person, earliest, book = true, journey = null) => {
    const separate = channel === "linkedin_dm";
    const cap = separate ? policy[channel] : Math.min(policy[channel], policy.daily);
    if (!cap) return null;
    const hourly = policy.hourly[channel] ?? Infinity;
    // Vary the separation for this channel. The rolling count below is the hard limit.
    const channelGap = Math.max(policy.gap*minute, Math.round((0.65+0.3*random())*60*minute/hourly));
    let time = Math.ceil(earliest.getTime()/1000)*1000;
    for (;;) {
      const l = local(time);
      if (!policy.days.includes(l.weekday) || l.offset < 0 || l.offset >= width) {
        time += Math.min(15, 60 - (l.offset % 60 + 60) % 60) * minute;
        continue;
      }
      const day = days.get(l.day) || [];
      const same = day.filter(b => b.channel === channel);
      if ((!separate && day.filter(b => b.channel !== "linkedin_dm").length >= policy.daily) ||
          same.length >= cap || day.some(b => b.person === person && (!journey || b.journey !== journey || b.channel === channel))) {
        time += (width - l.offset) * minute;
        continue;
      }
      // Also consider adjoining dates for windows that touch at midnight.
      const reach = Math.max(60,policy.gap) * minute;
      const dates = new Set([l.day,local(time - reach).day,local(time + reach).day]);
      const neighbors = [...dates].flatMap(date => days.get(date) || []);
      const separation = b => b.channel===channel ? channelGap : policy.gap*minute;
      const clash = neighbors.find(b => Math.abs(time - b.at.getTime()) < separation(b));
      if (clash) {
        time = clash.at.getTime() + separation(clash);
        continue;
      }
      // A later insertion can precede already reserved slots. Check every
      // rolling hour containing the candidate, including across midnight.
      const nearby = neighbors.filter(b => b.channel === channel).map(b => +b.at).filter(at => Math.abs(time-at) < 60*minute);
      nearby.push(time);
      nearby.sort((a,b) => a-b);
      if (nearby.some((at,i) => i >= hourly && at-nearby[i-hourly] < 60*minute)) {
        time += minute;
        continue;
      }
      const at = new Date(time);
      if (book) record({ person, channel, at, journey }, l.day);
      return at;
    }
  };
}

export async function reservationPlanner(db, policy, includeQueue, skipId = null) {
  const booked = await rows(db, `select t.person,t.channel,case when t.channel_review then t.journey end as journey,
    case when t.state='queued' then t.due else greatest(t.sent,t.claimed) end as at
    from lef_journey.touch t join lef_journey.campaign j on j.id=t.journey
    where j.owner_id=$1 and ($3::uuid is null or t.id<>$3)
    and (($2 and t.state='queued' and t.after_touch is null) or (t.claimed is not null and greatest(t.sent,t.claimed)>now()-interval '2 days'))`,
    [owner(), includeQueue, skipId]);
  return slotPlanner(policy, booked);
}

export async function rebuildQueue(db, policy) {
  const reserve = await reservationPlanner(db, policy, false);
  const queue = await rows(db, `select t.id,t.person,t.channel,case when t.channel_review then t.journey end as journey,coalesce(t.earliest_send,t.due) earliest
    from lef_journey.touch t join lef_journey.campaign j on j.id=t.journey
    where j.owner_id=$1 and t.state='queued' and t.after_touch is null order by earliest,t.due,t.id`, [owner()]);
  for (const t of queue) {
    const at = reserve(t.channel, t.person, new Date(Math.max(Date.now(), +t.earliest)),true,t.journey);
    if (at) await db.query("update lef_journey.touch set earliest_send=$2,due=$3 where id=$1", [t.id,t.earliest,at]);
    else await db.query("update lef_journey.touch set state='cancelled' where id=$1", [t.id]);
  }
  return queue.length;
}
