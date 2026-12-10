export function liveDeliveryEnabled(value = process.env.OUTREACH_LIVE) {
  return typeof value === "string" && value.trim().toLowerCase() === "true";
}

// Shared by campaign audience selection, planning and dispatch. All queries alias the CRM person as p.
export const gmailAddressSQL = "lower(split_part(trim(p.email), '@', 2)) in ('gmail.com','googlemail.com')";
export const phone = (value) =>
  /^\+[1-9]\d{7,14}$/.test(String(value || "").replace(/[ ()-]/g, ""))
    ? String(value).replace(/[ ()-]/g, "")
    : "";
export function linkedInProfile(value) {
  try {
    const url = new URL(value);
    const profile = url.pathname.match(/^\/in\/([^/]+)\/?$/)?.[1];
    if (url.protocol !== "https:" || url.username || url.password || url.port || !profile ||
      !["www.linkedin.com","br.linkedin.com","linkedin.com"].includes(url.hostname)) return "";
    const slug = decodeURIComponent(profile).normalize("NFC");
    if (/[\\/\s?#]/.test(slug)) return "";
    return "https://www.linkedin.com/in/" + encodeURIComponent(slug).replace(/[!'()*]/g, ch => "%" + ch.charCodeAt(0).toString(16).toUpperCase()) + "/";
  } catch {
    return "";
  }
}
export function limits(env = process.env) {
  const combinedDailyCeiling = 40;
  const num = (key, fallback, min, max) => {
    const n = Number(env[key] ?? fallback);
    if (!Number.isInteger(n) || n < min || n > max)
      throw Error("Invalid " + key);
    return n;
  };
  const start = num("START_HOUR", 9, 0, 23),
    end = num("END_HOUR", 18, start + 1, 24);
  const week = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const selected = env.SEND_DAYS ?? week.slice(0, 5);
  if (!Array.isArray(selected) || !selected.length || selected.some(d => !week.includes(d)))
    throw Error("Select at least one valid sending day");
  return {
    days: week.filter(d => selected.includes(d)),
    zone: env.CAMPAIGN_TIMEZONE || "America/Sao_Paulo",
    start,
    end,
    daily: num("DAILY_LIMIT", 20, 1, combinedDailyCeiling),
    hourly: {
      email: num("EMAIL_HOURLY_LIMIT", 10, 1, 40),
      whatsapp: num("WHATSAPP_HOURLY_LIMIT", 10, 1, 40),
    },
    email: num("EMAIL_LIMIT", 12, 0, combinedDailyCeiling),
    whatsapp: num("WHATSAPP_LIMIT", 8, 0, 20),
    linkedin_dm: num("LINKEDIN_DM_DAILY_LIMIT", 0, 0, 20),
    gap: num("MIN_GAP_MINUTES", 12, 1, 240),
  };
}
const formatters = new Map();
export function workTime(at, p) {
  if (!formatters.has(p.zone))
    formatters.set(
      p.zone,
      new Intl.DateTimeFormat("en-US", {
        timeZone: p.zone,
        weekday: "short",
        hour: "numeric",
        hourCycle: "h23",
      }),
    );
  const parts = Object.fromEntries(
    formatters
      .get(p.zone)
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return (
    p.days.includes(parts.weekday) &&
    Number(parts.hour) >= p.start &&
    Number(parts.hour) < p.end
  );
}
export function schedule(start, p, random = Math.random) {
  const delay = Math.floor((1 + random() * 42) * 60000);
  let t = start.getTime() + delay;
  if (workTime(new Date(t), p)) return new Date(t);
  // Local sending windows start on a whole hour. Modern UTC offsets are
  // multiples of 15 minutes, including half-hour and quarter-hour zones.
  const step = 15 * 60000;
  t = Math.ceil(t / step) * step;
  while (!workTime(new Date(t), p)) t += step;
  return new Date(t + delay);
}
export function nextAction(input, eligible, manualLinkedIn = false) {
  const { action, reason, days } = input;
  if (
    ![...eligible, "wait", "stop", "review", ...(manualLinkedIn ? ["linkedin"] : [])].includes(action) ||
    typeof reason !== "string" ||
    !reason.trim() ||
    reason.length > 1200 ||
    !Number.isInteger(days) ||
    days < 0 ||
    days > 365
  )
    throw Error("Invalid agent decision");
  return { action, reason, days };
}
export function decision(input, eligible) {
  const choice = nextAction(input, eligible, true);
  const { action } = choice;
  const { subject, body } = input;
  if (
    eligible.includes(action) &&
    (typeof body !== "string" ||
      !body.trim() ||
      body.length > 4000 ||
      typeof subject !== "string" ||
      subject.length > 200 ||
      /[\r\n]/.test(subject) ||
      (action === "email" && !subject.trim()))
  )
    throw Error("Invalid message");
  return { ...choice, body, subject };
}
