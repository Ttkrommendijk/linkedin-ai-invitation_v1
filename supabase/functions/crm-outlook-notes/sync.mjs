const graphRoot = "https://graph.microsoft.com/v1.0";
const day = 86400000;
const utc = v => new Date(/[zZ]|[+-]\d\d:\d\d$/.test(v) ? v : v+"Z").toISOString();
const addr = p => String(p?.emailAddress?.address || "").trim().toLowerCase();
const join = list => (list || []).map(addr).filter(Boolean).join(", ");
const fields = "id,subject,toRecipients,ccRecipients,sentDateTime,webLink,isDraft";
const eventFields = "id,subject,attendees,organizer,start,end,body,webLink,isCancelled,location";

export function pageRequest(s, now) {
  const c = s.cursor_data;
  if (c.url && (s.kind==="email" || c.paging || Date.parse(c.until)>now+83*day)) return c;
  if (s.kind==="email") {
    const since = Math.max(Date.parse(s.started),Date.parse(c.through || s.started)-300000);
    const through = new Date(now).toISOString();
    const q = new URLSearchParams({$select:fields,$filter:`sentDateTime ge ${new Date(since).toISOString()} and sentDateTime le ${through}`,$orderby:"sentDateTime asc",$top:"20"});
    return {url:graphRoot+"/me/mailFolders/sentitems/messages?"+q,through,since:new Date(since).toISOString()};
  }
  const since = new Date(Math.max(Date.parse(s.started),now-7*day)).toISOString();
  const until = new Date(now+90*day).toISOString();
  return {url:graphRoot+"/me/calendarView/delta?"+new URLSearchParams({startDateTime:since,endDateTime:until}),since,until,paging:true};
}

export function nextCursor(kind, c, data) {
  if (data["@odata.nextLink"]) return {...c,url:data["@odata.nextLink"],paging:true};
  if (kind==="email") return {through:c.through};
  if (!data["@odata.deltaLink"]) throw Error("Calendar delta checkpoint missing");
  return {...c,url:data["@odata.deltaLink"],paging:false};
}

export async function itemFor(kind, row, addresses, get, plainText) {
  const meeting = kind==="meeting";
  let item = row;
  if (meeting) {
    // A delta tombstone can also mean the meeting moved outside the tracked window.
    item = await get(graphRoot+"/me/events/"+encodeURIComponent(row.id)+"?$select="+eventFields,true);
    if (!item) return {id:row.id,removed:true};
  }
  if (item.isDraft) return null;
  const recipients = meeting ? [...(item.attendees || []),item.organizer] : [...(item.toRecipients || []),...(item.ccRecipients || [])];
  const matches = [...new Set(recipients.map(addr).filter(v=>addresses.has(v)))];
  if (!matches.length) return meeting ? {id:item.id,addresses:[]} : null;
  if (!meeting) {
    item = await get(graphRoot+"/me/messages/"+encodeURIComponent(row.id)+"?$select="+fields+",body",true);
    if (!item || item.isDraft) return null;
  }
  if (!item.body || typeof item.body.content!=="string") throw Error("Outlook body missing");
  const body = item.body.contentType?.toLowerCase()==="html" ? plainText(item.body.content) : item.body.content;
  const at = meeting ? utc(item.start.dateTime) : item.sentDateTime;
  const end = meeting ? utc(item.end.dateTime) : null;
  const meta = meeting ? ["Organizer: "+addr(item.organizer),"Attendees: "+join(item.attendees),"Start: "+at,"End: "+end,item.location?.displayName && "Location: "+item.location.displayName]
    : ["To: "+join(item.toRecipients),item.ccRecipients?.length && "Cc: "+join(item.ccRecipients),"Sent: "+at];
  return {id:item.id,addresses:matches,subject:item.subject,at,minutes:end ? Math.round((Date.parse(end)-Date.parse(at))/60000) : null,
    cancelled:Boolean(item.isCancelled),description:[...meta,item.webLink].filter(Boolean).join("\n")+"\n\n"+body};
}
