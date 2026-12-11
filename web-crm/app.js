const companies = LEFSupabaseCompany;
const persons = LEFSupabaseInvitations;
const campaigns = LEFSupabaseCampaigns;
const notes = LEFSupabaseNotes;
const $ = (id) => document.getElementById(id);
let generation = 0;
let captureFeedback;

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
      const anchor = el("a", null, {href:profile.href,class:"contact-icon linkedin",title:"LinkedIn","aria-label":"LinkedIn"});
      anchor.append(el("span", "in", {"aria-hidden":"true"}));
      box.append(anchor);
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
  await companyListScreen(params, box);
}
async function companyListScreen(params, box) {
  const labels = ["Company", "Sector", "Persons", "Tags", "Contact"];
  const fields = ["company_name", "sector", "linked_person_count", "campaigns", null];
  const pageSizes = [10, 25, 50];
  const requestedSort = params.get("sort");
  const requestedArchive = params.get("archived");
  const requestedSize = Number(params.get("size"));
  const state = {
    page: Math.max(1, parseInt(params.get("page"), 10) || 1),
    size: pageSizes.includes(requestedSize) ? requestedSize : 25,
    q: params.get("q") || "",
    campaign: params.get("campaign") || "",
    archived: ["", "1"].includes(requestedArchive) ? requestedArchive : "0",
    sort: requestedSort && fields.includes(requestedSort) ? requestedSort : fields[0],
    dir: params.get("dir") === "desc" ? "desc" : "asc",
    filtersOpen: params.get("filtersOpen") === "1" ? "1" : "",
  };
  const listRoute = changes => route("companies", {...state, ...changes});
  const loadRows = ({page, size, q, campaign, archived, sort, dir}) => companies.supabaseListCompaniesOverview({
    page, pageSize:size, search:q, filters:{archived,campaign}, sortField:sort, sortDir:dir,
  });
  const [initial, tags] = await Promise.all([loadRows(state), campaigns.supabaseListCampaigns()]);
  const panel = el("section", null, {class:"company-list"});
  box.append(panel);
  const actions = el("div", null, {class:"record-add-actions"});
  const manual = el("button", "Add company", {type:"button"});
  const linkedin = el("button", "Add LinkedIn profile", {type:"button"});
  manual.onclick = () => { location.hash = route("capture", {company:"manual", back:listRoute()}); };
  linkedin.onclick = () => { location.hash = route("capture", {back:listRoute()}); };
  actions.append(manual, linkedin);
  panel.append(actions);

  const search = el("input", null, {type:"search", placeholder:"Search company/tag"});
  search.value = state.q;
  const clear = el("button", "×", {type:"button", "aria-label":"Clear search", class:"clear-search"});
  clear.hidden = !search.value;
  const searchLabel = labelled("Search", search);
  searchLabel.append(clear);
  const searchForm = el("form", null, {class:"company-search"});
  searchForm.append(searchLabel);

  const controls = el("div", null, {class:"company-mobile-controls"});
  const filters = el("div", null, {id:"company-filters", class:"company-filters"});
  const toggle = el("button", "Filters", {type:"button", "aria-controls":filters.id});
  const sort = el("select", null, {"aria-label":"Sort companies by"});
  fields.forEach((field, i) => { if (field) sort.add(new Option(labels[i], field)); });
  const direction = el("button", null, {type:"button", "aria-label":"Reverse sort direction"});
  controls.append(toggle, sort, direction);

  const tagFilter = el("select");
  tagFilter.append(el("option", "All tags", {value:""}));
  const tagNames = new Set(tags.map(row => row.campaign_name?.trim()).filter(Boolean));
  if (state.campaign) tagNames.add(state.campaign);
  for (const name of tagNames) tagFilter.append(el("option", name, {value:name}));
  tagFilter.value = state.campaign;
  const archiveFilter = el("select");
  for (const [value, label] of [["", "All"], ["0", "Active"], ["1", "Archived"]]) {
    archiveFilter.append(el("option", label, {value}));
  }
  archiveFilter.value = state.archived;
  filters.append(labelled("Tag", tagFilter), labelled("Archived", archiveFilter));
  const pills = el("div", null, {class:"company-filter-pills"});
  const results = el("div");
  const pager = el("div", null, {class:"pager company-pager"});
  const size = el("select", null, {"aria-label":"Companies per page"});
  for (const count of pageSizes) size.add(new Option(count, count));
  size.value = state.size;
  const previous = el("button", "Prev", {type:"button"});
  const next = el("button", "Next", {type:"button"});
  const range = el("span", null, {"aria-live":"polite"});
  pager.append(size, previous, next, range);
  panel.append(searchForm, controls, filters, pills, results, pager);

  let result = initial;
  let searchTimer;
  let request = 0;
  let listHash = location.hash;
  const isCurrent = () => panel.isConnected && location.hash === listHash;
  function saveListState() {
    history.replaceState(null, "", listRoute());
    listHash = location.hash;
  }
  function updateControls() {
    const expanded = state.filtersOpen === "1";
    toggle.setAttribute("aria-expanded", String(expanded));
    filters.classList.toggle("expanded", expanded);
    sort.value = state.sort;
    direction.textContent = state.dir === "asc" ? "Ascending" : "Descending";
    pills.replaceChildren();
    for (const [label, field, defaultValue] of [["Tag",tagFilter,""], ["Archived",archiveFilter,"0"]]) {
      if (field.value === defaultValue) continue;
      const name = label + " · " + field.selectedOptions[0].textContent;
      const pill = el("button", name + " ×", {type:"button", "aria-label":"Remove " + name});
      pill.onclick = () => { field.value = defaultValue; refresh(); };
      pills.append(pill);
    }
  }
  function drawRows() {
    const back = listRoute();
    const rows = result.rows.map(r => [
      link(r.company_name || "Unnamed company", route("companies", {id:r.company_id,back})),
      r.sector, r.linked_person_count, r.campaigns, companyContactLink(r.linkedin_url),
    ]);
    const grid = table(labels, rows, {
      fields, state:{sortField:state.sort, sortDir:state.dir},
      change:next => refresh({sort:next.sortField, dir:next.sortDir}),
    });
    const offset = (state.page-1)*state.size;
    const visibleRange = rows.length ? `${offset+1}–${offset+rows.length}` : "0";
    range.textContent = result.total == null ? visibleRange : `${visibleRange} of ${result.total}`;
    previous.disabled = state.page <= 1;
    next.disabled = result.total == null ? rows.length < state.size : offset+rows.length >= result.total;
    results.replaceChildren(grid);
  }
  async function refresh(changes) {
    clearTimeout(searchTimer);
    if (!isCurrent()) return;
    Object.assign(state, {page:1, q:search.value.trim(), campaign:tagFilter.value, archived:archiveFilter.value}, changes);
    saveListState();
    updateControls();
    const token = ++request;
    results.setAttribute("aria-busy", "true");
    $("status").textContent = "";
    try {
      const next = await loadRows(state);
      if (token === request && isCurrent()) {
        result = next;
        drawRows();
      }
    } catch (error) {
      if (token === request && isCurrent()) $("status").textContent = error.message;
    } finally {
      if (token === request) results.removeAttribute("aria-busy");
    }
  }
  search.oninput = () => {
    clear.hidden = !search.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(refresh, 250);
  };
  searchForm.onsubmit = event => { event.preventDefault(); refresh(); };
  clear.onclick = () => { search.value = ""; clear.hidden = true; search.focus(); refresh(); };
  tagFilter.onchange = archiveFilter.onchange = () => refresh();
  toggle.onclick = () => {
    state.filtersOpen = state.filtersOpen ? "" : "1";
    saveListState();
    updateControls();
    if (!results.hasAttribute("aria-busy")) drawRows();
  };
  sort.onchange = () => refresh({sort:sort.value, dir:"asc"});
  direction.onclick = () => refresh({dir:state.dir === "asc" ? "desc" : "asc"});
  size.onchange = () => refresh({size:Number(size.value)});
  previous.onclick = () => refresh({page:state.page-1});
  next.onclick = () => refresh({page:state.page+1});
  updateControls();
  drawRows();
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
function sharedCompany(value) {
  try {
    let input = value.trim();
    if (/^https?%3a/i.test(input)) input = decodeURIComponent(input);
    const links = input.match(/https:\/\/[^\s<>"\u201c\u201d]+/gi) || [];
    if (links.length !== 1) return "";
    const page = new URL(links[0]);
    if (page.protocol !== "https:" || page.username || page.password || page.port ||
        !/^(?:[a-z]+\.)?linkedin\.com$/i.test(page.hostname) ||
        !/^\/(company|school)\/(?:[a-z0-9_-]|%[a-f0-9]{2})+(?:\/|$)/i.test(page.pathname)) return "";
    const url = LEFUtils.canonicalizeLinkedInUrl(page.href);
    return url.length <= 500 ? url : "";
  } catch { return ""; }
}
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
function finishCapture(destination, message) {
  captureFeedback = {destination, message};
  location.replace(destination);
}
function companyCaptureRoute(company, back) {
  return route("companies", {id:company.company_id, back:back.startsWith("#companies") ? back : "#companies"});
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
  const shared = params.get("url") || "";
  const personId = params.get("person") || "";
  const companyUrl = sharedCompany(shared);
  const personUrl = personId ? "" : sharedProfile(shared);
  const back = params.get("back") || "";
  const manualCompany = params.get("company") === "manual" && !shared && !personId;
  box.append(el("h1", manualCompany ? "Add company" : personId ? "Add and link a company" : "Add LinkedIn profile"));
  if (/^#(?:companies|persons)(?:\?|$)/.test(back)) box.append(link("← Back", back));
  if (manualCompany) {
    const name = el("input", null, {required:"", maxlength:"500", autocomplete:"organization"});
    const captureHash = location.hash;
    box.append(form("Save company", [labelled("Company name", name)], async () => {
      const value = name.value.trim();
      if (!value) throw new Error("Enter the company name.");
      const result = await profileRequest("create-company", {name:value, confirmed:true});
      if (location.hash === captureHash) {
        finishCapture(companyCaptureRoute(result.company, back), result.created ? "Company saved." : "Company already in CRM.");
      }
    }));
    return;
  }
  if (!companyUrl && !personUrl) {
    const placeholder = personId ? "https://www.linkedin.com/company/…" : "https://www.linkedin.com/in/…";
    const field = el("input", null, {inputmode:"url", required:"", placeholder});
    field.value = shared;
    if (params.has("url")) box.append(el("p", shared
      ? "Paste the full LinkedIn link to continue."
      : "The shortcut opened LEF without a link. In Shortcuts, check the variable after url= in the Text action."));
    box.append(form("Continue", [labelled(personId ? "LinkedIn company link" : "LinkedIn profile link", field)], () => {
      const clean = sharedCompany(field.value) || (!personId && sharedProfile(field.value));
      if (!clean) throw new Error(personId ? "Enter a LinkedIn company or school URL." :
        "Enter a LinkedIn person, company, or school URL.");
      const values = {url:clean};
      if (personId) values.person = personId;
      if (back) values.back = back;
      location.hash = route("capture", values);
    }));
    return;
  }
  const token = generation;
  const captureHash = location.hash;
  const active = () => token === generation && location.hash === captureHash;
  box.append(el("p", companyUrl || personUrl));
  if (companyUrl) return captureCompanyScreen(companyUrl, personId, back, box, active);
  return capturePersonScreen(personUrl, box, active);
}
async function captureCompanyScreen(url, personId, back, box, active) {
  const {company} = await profileRequest("lookup-company-profile", {url});
  if (!active()) return;
  if (company && !personId) {
    location.replace(companyCaptureRoute(company, back));
    return;
  }
  const name = el("input", null, {required:"", maxlength:"500", autocomplete:"organization"});
  if (company) box.append(el("p", company.company_name));
  const fields = company ? [] : [labelled("Company name", name)];
  const submitLabel = company ? "Link company" : personId ? "Save and link company" : "Save company";
  box.append(form(submitLabel, fields, async () => {
    const companyName = name.value.trim();
    if (!company && !companyName) throw new Error("Enter the company name.");
    const result = await profileRequest("capture-company-profile", {url, name:companyName, personId, confirmed:true});
    if (!active()) return;
    if (personId) {
      finishCapture(route("persons", {id:personId}), "Company linked to person.");
    } else {
      finishCapture(companyCaptureRoute(result.company, back), result.created ? "Company saved." : "");
    }
  }));
}
async function capturePersonScreen(url, box, active) {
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
      finishCapture(route("persons", {url}), "Contact saved.");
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
    $("status").textContent = captureFeedback?.destination === location.hash ? captureFeedback.message : "";
    captureFeedback = undefined;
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

