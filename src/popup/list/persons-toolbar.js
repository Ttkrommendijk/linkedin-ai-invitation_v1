// The extension and the hosted Persons screen use the same controls and rows.
const personsListUi = (() => {
  const byId = id => document.getElementById(id);
  const filters = {campaign:"filterCampaign",archived:"overviewArchivedFilter",status:"overviewStatusFilter",accepted:"filterAccepted",company_city:"overviewCompanyCityFilter"};
  let pills, sort, direction, lastScroll;
  let decorateRows;
  function scrollPosition() {
    return [byId("innerContentContainer").scrollTop,byId("overviewTbody").closest(".overview-grid-wrap").scrollTop];
  }
  function restoreScroll() {
    if (!lastScroll) return;
    byId("innerContentContainer").scrollTop = lastScroll[0];
    byId("overviewTbody").closest(".overview-grid-wrap").scrollTop = lastScroll[1];
    lastScroll = null;
  }
  function toolbar() {
    if (pills) return;
    const panel = byId("personsListPanel");
    const fields = panel.querySelector(".overview-filters");
    const bar = document.createElement("div");
    bar.className = "persons-toolbar";
    const search = byId("overviewSearch").closest(".filter-field");
    const toggle = document.createElement("button");
    toggle.type="button"; toggle.textContent="Filters";
    fields.id="persons-filters";
    toggle.setAttribute("aria-controls",fields.id);
    toggle.setAttribute("aria-expanded","false");
    toggle.onclick=()=>toggle.setAttribute("aria-expanded",String(fields.classList.toggle("expanded")));
    sort=document.createElement("select");
    sort.setAttribute("aria-label","Sort persons by");
    for (const header of panel.querySelectorAll("[data-overview-sort]")) {
      sort.add(new Option(header.firstChild.textContent.trim(),header.dataset.overviewSort));
    }
    direction=document.createElement("button");
    direction.type="button";
    direction.setAttribute("aria-label","Reverse sort direction");
    const changeSort = () => {
      overviewSortDir = sort.value===overviewSortField && overviewSortDir==="asc" ? "desc" : "asc";
      overviewSortField=sort.value;
      overviewPage=1;
      Object.assign(personGridState,{page:1,sortField:overviewSortField,sortDir:overviewSortDir});
      persistOverviewFiltersToStorage().catch(()=>{});
      fetchOverviewPage();
    };
    sort.onchange=changeSort; direction.onclick=changeSort;
    pills=document.createElement("div"); pills.className="persons-filter-pills";
    fields.before(bar);
    bar.append(search,toggle,sort,direction);
    fields.after(pills);
    for (const option of byId(filters.archived).options) {
      if (option.value==="0") option.textContent="Active";
      if (option.value==="1") option.textContent="Archived";
    }
  }
  function refresh(rows) {
    toolbar();
    sort.value=overviewSortField;
    direction.textContent=overviewSortDir==="asc"?"Ascending":"Descending";
    pills.replaceChildren();
    for (const id of Object.values(filters)) {
      const field=byId(id);
      if (!field.value) continue;
      const text=field.selectedOptions?.[0]?.textContent || field.value;
      const value=field.labels[0].textContent.trim()+" · "+text;
      const pill=document.createElement("button");
      pill.type="button"; pill.textContent=value+" ×"; pill.setAttribute("aria-label","Remove "+value);
      pill.onclick=()=>{field.value="";field.dispatchEvent(new Event(field.tagName==="SELECT"?"change":"input",{bubbles:true}));};
      pills.append(pill);
    }
    const body = byId("overviewTbody");
    for (const [i,tr] of [...body.rows].entries()) {
      if (!rows[i]) continue;
      const labels=["Contact","Person","Company","Company city","Role","Status","Most relevant date","Tags","Next reminder"];
      [...tr.cells].forEach((cell,j)=>cell.dataset.label=labels[j]);
      const active = [];
      if (overviewFilters.accepted) active.push(isOverviewRowAccepted(rows[i])?"Accepted":"Not accepted");
      if (overviewFilters.archived) active.push(isOverviewRowArchived(rows[i])?"Archived":"Active");
      if (active.length) {
        const info=document.createElement("span"); info.className="persons-card-state"; info.textContent=active.join(" · ");
        tr.cells[1].append(info);
      }
    }
    decorateRows?.(body, rows);
    requestAnimationFrame(restoreScroll);
  }
  function open(row,addNote) {
    lastScroll=scrollPosition();
    if (document.documentElement.dataset.screen!=="persons-list") return false;
    const q=buildOverviewQueryState();
    const back=new URLSearchParams({page:q.page,size:q.pageSize,sort:q.sortField,dir:q.sortDir,q:q.search,
      ...q.filters,campaign: q.filters.noCampaign?"__no_campaign__":q.filters.campaign,scroll:lastScroll.join(","),outer:parent.scrollY});
    if (byId("persons-filters")?.classList.contains("expanded")) back.set("filtersOpen","1");
    const returnRoute="#persons?"+back;
    parent.history.replaceState(null,"",returnRoute);
    const person=row.person_id ? {id:row.person_id} : {url:row.url};
    parent.location.hash="#persons?"+new URLSearchParams({...person,back:returnRoute,...(addNote?{addNote:"1"}:{})});
    return true;
  }
  function restore(params) {
    if (!params.has("page") && !params.has("campaign") && !params.has("q")) return;
    if (params.get("filtersOpen")==="1") {
      toolbar();
      byId("persons-filters").classList.add("expanded");
      document.querySelector('[aria-controls="persons-filters"]').setAttribute("aria-expanded","true");
    }
    for (const [key,id] of Object.entries(filters)) {
      const field=byId(id);
      const value=params.get(key)||"";
      field.value=key==="campaign" && value!=="__no_campaign__"
        ? [...field.options].find(o=>o.dataset.campaignName===value)?.value || "" : value;
      overviewFilters[key]=field.value;
    }
    overviewSearchEl.value=overviewSearch=params.get("q")||"";
    updateFilterClearButton(overviewSearchEl,overviewSearchClearBtnEl);
    const header=[...byId("personsListPanel").querySelectorAll("[data-overview-sort]")].find(h=>h.dataset.overviewSort===params.get("sort"));
    overviewSortField=header?.dataset.overviewSort || "most_relevant_date";
    overviewSortDir=params.get("dir")==="asc"?"asc":"desc";
    overviewPageSizeEl.value=["10","25","50"].includes(params.get("size"))?params.get("size"):"25";
    overviewPageSize=Number(overviewPageSizeEl.value);
    overviewPage=Math.max(1,parseInt(params.get("page"),10)||1);
    Object.assign(personGridState,{page:overviewPage,pageSize:overviewPageSize,sortField:overviewSortField,sortDir:overviewSortDir,search:overviewSearch,filters:{...overviewFilters}});
    lastScroll=(params.get("scroll")||"0,0").split(",").map(Number);
  }
  return {refresh,open,restore,setRowDecorator:callback => { decorateRows = callback; }};
})();
