const companies = LEFSupabaseCompany;
const persons = LEFSupabaseInvitations;
const campaigns = LEFSupabaseCampaigns;
const notes = LEFSupabaseNotes;
const $ = (id) => document.getElementById(id);
let generation = 0;
let savedPersonRoute = "";

function el(tag, text, attrs = {}) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}
function route(tab, values = {}) {
  const params = new URLSearchParams(values);
  return "#" + tab + (params.size ? "?" + params : "");
}
function link(text, href) { return el("a", text, {href}); }
function labelled(text, field) {
  const label = el("label", text);
  field.setAttribute("aria-label", text);
  label.append(field);
  return label;
}
function form(buttonText, fields, onSubmit) {
  const node = el("form");
  const button = el("button", buttonText, {class:"primary"});
  node.append(...fields, button);
  node.onsubmit = async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    const feedback = $("status");
    feedback.textContent = "";
    try { await onSubmit(event); }
    catch (error) { feedback.textContent = error.message; }
    finally { button.disabled = false; }
  };
  return node;
}
function table(labels, rows, sorting) {
  const node = el("table",null,{class:"overview-grid standard-grid"});
  node.createTHead().insertRow();
  const body = node.createTBody();
  const columns = labels.map((label,i)=>({
    key: sorting?.fields[i] || label, label,
    sortable: sorting ? Boolean(sorting.fields[i]) : true,
    value: row=>row[i] ?? "—",
    sortValue: row=>row[i] instanceof Node ? row[i].textContent : row[i],
  }));
  const draw = state => initPopupGridUtils().renderStandardGrid({
    tableEl:node, tbodyEl:body, rows, columns, state,
    serverSorted:Boolean(sorting),
    onStateChange:sorting?.change || draw, emptyText:"No matching records.",
  });
  draw(sorting?.state);
  return node;
}
function companyContactLink(url) {
  const box = el("div",null,{class:"actions"});
  try {
    const profile = new URL(url);
    if (profile.protocol === "https:" && /(^|\.)linkedin\.com$/i.test(profile.hostname)) {
      box.append(el("a","in",{href:profile.href,class:"contact-icon linkedin",title:"LinkedIn","aria-label":"LinkedIn"}));
    }
  } catch {}
  return box;
}
function showLogin() {
  lushaPreviews.clear();
  generation++;
  $("login").hidden = false;
  $("view").replaceChildren();
  $("nav").hidden = $("logout").hidden = true;
  $("status").textContent = "";
}
function campaignForm(done) {
  const field = el("input",null,{required:"",maxlength:"200"});
  return form("Create tag",[labelled("New tag name",field)],async () => {
    const name = field.value.trim();
    if (!name) throw new Error("Enter a tag name.");
    const result = await campaigns.supabaseCreateCampaign({campaign_name:name});
    if (!result?.campaign_id) throw new Error("Refresh to check whether the tag was created.");
    field.value = "";
    await done(result);
  });
}
async function listScreen(tab, params, box) {
  const page = Math.max(1, parseInt(params.get("page"),10)||1);
  const search = params.get("q") || "";
  const campaign = params.get("campaign") || "";
  const title = {companies:"Companies",persons:"Persons",campaigns:"Tags"}[tab];
  box.append(el("h1",title));
  if (tab === "persons") {
    const query = new URLSearchParams(params);
    query.set("tab","persons-list");
    box.append(el("iframe",null,{
      src:"detail.html?"+query,title:"Persons list",class:"extension-screen"
    }));
    return;
  }
  if (tab === "campaigns") {
    const rows = await campaigns.supabaseListCampaigns();
    box.append(campaignForm(render), table(["Tag","Members"], rows.map(r=>[
      r.campaign_name,link("View persons",route("persons",{campaign:r.campaign_name}))])));
    return;
  }
  const field = el("input",null,{type:"search"});
  field.value = search;
  const searchForm=form("Search",[labelled("Search "+title.toLowerCase(),field)],() => {
    location.hash = route(tab,{q:field.value.trim(),campaign});
  });
  const clear=el("button","×",{type:"button","aria-label":"Clear search",class:"clear-search"});
  clear.hidden=!search;
  field.oninput=()=>{clear.hidden=!field.value && !search;};
  clear.onclick=()=>{field.value=""; location.hash=route(tab); clear.hidden=true;field.focus();};
  field.onsearch=()=>{if(!field.value) clear.click();};
  searchForm.firstChild.append(clear);
  box.append(searchForm);
  if (campaign) box.append(el("p","Tag · "+campaign), link("Clear filter",route(tab)));
  const fields=["company_name","sector","linked_person_count","campaigns",null];
  const sortField=fields.includes(params.get("sort")) && params.get("sort") ? params.get("sort"):fields[0];
  const sortDir=params.get("dir")==="desc"?"desc":"asc";
  const options = {page,pageSize:25,includeEmail:true,sortField,sortDir,
    filters:{archived:"0",campaign},search};
  const result = await companies.supabaseListCompaniesOverview(options);
  const back = route(tab,Object.fromEntries(params));
  const rows = result.rows.map(r =>
    [link(r.company_name || "Unnamed company",route(tab,{id:r.company_id,back})),r.sector,r.linked_person_count,r.campaigns,companyContactLink(r.linkedin_url)]);
  box.append(table(["Company","Sector","Persons","Tags","Contact"],rows,{
    fields,state:{sortField,sortDir},change:next=>{location.hash=route(tab,{q:search,campaign,sort:next.sortField,dir:next.sortDir});}
  }));
  const pager = el("div",null,{class:"pager"});
  const pageLink = n => route(tab,{q:search,campaign,page:n,sort:sortField,dir:sortDir});
  if (page>1) pager.append(link("Previous",pageLink(page-1)));
  pager.append(el("span","Page "+page));
  if (result.total != null ? page*25<result.total : rows.length===25) pager.append(link("Next",pageLink(page+1)));
  box.append(pager);
}
function extensionScreen(tab,params,box) {
  const back=params.get("back");
  box.append(el("h1",tab==="todo"?"Comunicação":tab==="companies"?"Company details":"Person details"));
  if(tab!=="todo") box.append(link("← Back",back?.startsWith("#")?back:route(tab)));
  const query=new URLSearchParams(params);
  query.set("tab",tab);
  box.append(el("iframe",null,{src:"detail.html?"+query,title:tab==="todo"?"Comunicação":"CRM details",class:"extension-screen"}));
}
function sharedProfile(value) { return LEFUtils.personProfileUrl(value); }
async function profileRequest(action, data) {
  const response = await gateway(action, data);
  if (response.status === 401) {
    userId = "";
    showLogin();
    throw new Error("Sign in to continue.");
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not check this profile.");
  return result;
}
function showProfileMatches(box, matches) {
  box.append(el("p", "Already in CRM. Review the matching contact:"));
  for (const row of matches) {
    const name = row.full_name || "Saved contact";
    box.append(row.linkedin_url ? link(name, route("persons", {url:row.linkedin_url})) :
      link(name, route("persons", {q:name})));
  }
}
async function lookupCaptureName(url) {
  const reference = crypto.randomUUID();
  const response = await LEFLushaWeb.provider("search", {
    contacts:[{linkedinUrl:url, clientReferenceId:reference}], options:{includePartialProfiles:false}
  });
  const rows = response.results;
  const match = Array.isArray(rows) && rows.length === 1 && rows[0];
  if (!match || match.error || !match.id || match.clientReferenceId !== reference) return "";
  const returnedUrl = match.socialLinks?.linkedin;
  if (returnedUrl && sharedProfile(returnedUrl).toLowerCase() !== url.toLowerCase()) return "";
  return (match.fullName?.trim() || [match.firstName, match.lastName].filter(Boolean).join(" ").trim());
}
async function captureScreen(params, box) {
  box.append(el("h1", "Add LinkedIn profile"));
  const shared = params.get("url") || "";
  const url = sharedProfile(shared);
  if (!url) {
    const field = el("input", null, {type:"url", required:"", placeholder:"https://www.linkedin.com/in/…"});
    field.value = shared;
    if (params.has("url")) box.append(el("p", shared
      ? "The shortcut sent the text below. Paste the full LinkedIn profile link to continue."
      : "The shortcut opened LEF without a link. In Shortcuts, check the variable after url= in the Text action."));
    box.append(form("Continue", [labelled("LinkedIn profile link", field)], () => {
      const clean = sharedProfile(field.value);
      if (!clean) throw new Error("Enter a LinkedIn person profile URL.");
      location.hash = route("capture", {url:clean});
    }));
    return;
  }
  box.append(el("p", url));
  const token = generation;
  const captureHash = location.hash;
  const active = () => token === generation && location.hash === captureHash;
  const name = el("input", null, {required:"", maxlength:"500", autocomplete:"off"});
  name.value = "@" + new URL(url).pathname.split("/")[2].slice(0, 499);
  const resultBox = el("div");
  async function save() {
    const fullName = name.value.trim();
    if (!fullName) throw new Error("Enter the person's name.");
    $("status").textContent = "Saving contact…";
    const result = await profileRequest("capture-profile", {url, name:fullName, confirmed:true});
    if (!active()) return;
    if (result.created) {
      savedPersonRoute = route("persons", {url});
      location.replace(savedPersonRoute);
      return;
    }
    const matches = result.matches || [];
    if (matches.length === 1 && sharedProfile(matches[0].linkedin_url || "") === url) {
      location.replace(route("persons", {url:matches[0].linkedin_url}));
      return;
    }
    if (!matches.length) throw new Error("The CRM could not confirm the save.");
    resultBox.replaceChildren();
    showProfileMatches(resultBox, matches);
    $("status").textContent = "";
  }
  let message;
  try {
    const {matches} = await profileRequest("lookup-profile", {url});
    if (!active()) return;
    if (matches.length === 1 && matches[0].linkedin_url) {
      location.replace(route("persons", {url:matches[0].linkedin_url}));
      return;
    }
    if (matches.length) return showProfileMatches(box, matches);
    const settings = await LEFLushaWeb.settings();
    if (!active()) return;
    if (settings.revision) {
      $("status").textContent = "Looking up name in Lusha…";
      const matchedName = await lookupCaptureName(url);
      if (!active()) return;
      if (matchedName) {
        name.value = matchedName;
        box.append(resultBox);
        await save();
        return;
      }
      message = "No matching name from Lusha.";
    } else {
      message = "Set a Lusha key in Configuration to look up names automatically.";
    }
  } catch (error) {
    if (!active()) return;
    message = error.message;
  }
  box.append(el("p", message), form("Save without lookup", [labelled("Contact name", name)], save), resultBox);

}
async function render() {
  if (!userId) return showLogin();
  const token = ++generation;
  $("login").hidden = true;
  $("nav").hidden = $("logout").hidden = false;
  $("view").replaceChildren();
  $("status").textContent = "Loading…";
  const hash = location.hash.slice(1);
  const [part] = hash.split("?");
  const query = hash.slice(part.length + 1);
  const tab = ["companies","persons","campaigns","todo","configuration","capture"].includes(part) ? part : "companies";
  for (const a of $("nav").children) {
    if (a.hash === "#"+tab) {
      a.setAttribute("aria-current","page");
      const bar = a.parentElement;
      const bounds = bar.getBoundingClientRect();
      const item = a.getBoundingClientRect();
      if (item.left < bounds.left) bar.scrollLeft += item.left - bounds.left;
      else if (item.right > bounds.right) bar.scrollLeft += item.right - bounds.right;
    }
    else a.removeAttribute("aria-current");
  }
  const box = document.createDocumentFragment();
  const params = new URLSearchParams(query);
  try {
    if (tab === "capture") await captureScreen(params, box);
    else if (tab === "configuration") await configurationScreen(box);
    else if (tab === "todo" || (tab !== "campaigns" && (params.has("id") || params.has("url")))) extensionScreen(tab,params,box);
    else await listScreen(tab,params,box);
    if (token !== generation || location.hash.slice(1) !== hash) return;
    $("view").replaceChildren(box);
    $("status").textContent = savedPersonRoute === location.hash ? "Contact saved." : "";
    savedPersonRoute = "";
  } catch (error) {
    if (token === generation) $("status").textContent=error.message;
  }
}
async function signIn(action,data) {
  const response = await gateway(action,data);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Sign-in failed.");
  userId = result.userId;
  await render();
}
$("credentials").onsubmit=async e=>{
  e.preventDefault();
  const f=e.currentTarget;
  f.querySelector("button").disabled=true;
  try { await signIn("login",Object.fromEntries(new FormData(f))); f.reset(); }
  catch(error) { $("status").textContent=error.message; }
  finally { f.querySelector("button").disabled=false; }
};
$("logout").onclick=async ()=>{
  try {
    const r=await gateway("logout");
    if (!r.ok) throw new Error("Sign-out failed. Please retry.");
    userId=""; showLogin();
  } catch(error) { $("status").textContent=error.message; }
};
window.addEventListener("hashchange",render);
signIn("session").catch(showLogin);

