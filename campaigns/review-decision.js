const channels = ["email", "whatsapp", "linkedin_dm"];

export const reviewInstructions = `Evaluate email, whatsapp and linkedin_dm together using the campaign strategy.
Return a JSON object with status (active, review, or stopped), reason, channels and nextReview.
For each of the three channel keys return {action, reason, timing}. Actions are schedule, keep or skip.
Use keep only for an existing booking. Never replace a booking or select an unavailable channel.
For schedule, timing is {after, minutes}: after is "now" or the channel of a send scheduled or kept by this plan.
Offsets from a send start at its confirmed dispatch. Use null timing for keep and skip.
For active status, nextReview uses the same timing format and must be in the future.
For review or stopped, skip all channels and use null nextReview. Return no message copy.`;

export function validateReview(plan, available, booked) {
  const invalid = () => { throw Error("Invalid campaign review decision"); };
  const hasReason = value => typeof value === "string" && value.trim().length > 0;
  if (!plan || !["active","review","stopped"].includes(plan.status) || !hasReason(plan.reason) ||
      !plan.channels || Object.keys(plan.channels).length !== channels.length) invalid();
  const timing = value => {
    if (!value || !Number.isSafeInteger(value.minutes) || value.minutes < 0 ||
        value.minutes > 365 * 24 * 60) invalid();
    if (value.after !== "now" && (!channels.includes(value.after) ||
        !["schedule","keep"].includes(plan.channels[value.after]?.action))) invalid();
  };
  for (const channel of channels) {
    const entry = plan.channels[channel];
    if (!entry || !hasReason(entry.reason) || !["schedule","keep","skip"].includes(entry.action)) invalid();
    if (plan.status !== "active" && entry.action !== "skip") invalid();
    if (plan.status === "active" && booked.includes(channel) && entry.action !== "keep") invalid();
    if (entry.action === "keep" && !booked.includes(channel)) invalid();
    if (entry.action === "schedule") {
      if (!available.includes(channel) || booked.includes(channel)) invalid();
      timing(entry.timing);
    } else if (entry.timing !== null) invalid();
  }
  for (const channel of channels) {
    const seen = new Set();
    let current = channel;
    while (plan.channels[current]?.action === "schedule") {
      if (seen.has(current)) invalid();
      seen.add(current);
      current = plan.channels[current].timing.after;
    }
  }
  if (plan.status === "active") {
    timing(plan.nextReview);
    if (plan.nextReview.after === "now" && !plan.nextReview.minutes) invalid();
  } else if (plan.nextReview !== null) invalid();
  return plan;
}
