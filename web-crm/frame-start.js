function sizeMobilePersonFrame(restoreY = null) {
  const frame = window.frameElement;
  const mobile = parent.matchMedia("(max-width:700px)");
  function resize() {
    if (!mobile.matches || !frame.isConnected) return;
    const height = Math.ceil(document.body.getBoundingClientRect().height + frame.offsetHeight - frame.clientHeight);
    frame.style.height = height + "px";
    positionDialog();
    if (restoreY !== null && document.querySelector("#overviewTbody tr[data-person-id], #overviewTbody .overview-person-name-clickable")) {
      parent.scrollTo(0,restoreY);
      restoreY = null;
    }
  }
  const observer = new ResizeObserver(resize);
  function positionDialog() {
    if (!mobile.matches || !frame.isConnected) return;
    const bounds = frame.getBoundingClientRect();
    const top = Math.max(0,-bounds.top);
    const bottom = Math.min(bounds.height,parent.innerHeight-bounds.top);
    document.documentElement.style.setProperty("--dialog-top", (top+8)+"px");
    document.documentElement.style.setProperty("--dialog-height", Math.max(0,bottom-top-16)+"px");
  }
  function configure() {
    document.documentElement.toggleAttribute("data-page-scroll",mobile.matches);
    if (mobile.matches) {
      observer.observe(document.body);
      resize();
    } else {
      observer.disconnect();
      frame.style.removeProperty("height");
    }
  }
  configure();
  mobile.addEventListener("change",configure);
  parent.addEventListener("scroll",positionDialog,{passive:true});
  parent.addEventListener("resize",positionDialog);
  window.addEventListener("pagehide",() => {
    observer.disconnect();
    mobile.removeEventListener("change",configure);
    parent.removeEventListener("scroll",positionDialog);
    parent.removeEventListener("resize",positionDialog);
  },{once:true});
}

window.addEventListener("load",async ()=>{
  if (window === parent) { location.replace("./"); return; }
  try {
    const params=new URLSearchParams(location.search);
    if (params.get("tab")==="persons-list") {
      const manual = document.getElementById("addManualPerson");
      const actions = document.createElement("div");
      actions.className = "person-add-actions";
      const linkedin = document.createElement("button");
      linkedin.type = "button";
      linkedin.textContent = "Add LinkedIn profile";
      linkedin.onclick = () => { parent.location.hash = "#capture"; };
      manual.before(actions);
      actions.append(manual, linkedin);
      sizeMobilePersonFrame(params.has("outer") ? Number(params.get("outer")) : null);
      await globalThis.overviewPreferencesReady;
      personsListUi.restore(params);
      setActiveTab("overview",{userInitiated:true});
      if (!document.documentElement.hasAttribute("data-page-scroll") && params.has("outer")) parent.scrollTo(0,Number(params.get("outer")) || 0);
    } else if (params.get("tab")==="todo") setActiveTab("todo",{userInitiated:true});
    else if (params.get("tab")==="companies") {
      const {company}=await parent.crmDetailMessage({type:"DB_GET_COMPANY_BY_ID",payload:{company_id:params.get("id")}});
      if (!company) throw new Error("Company not found.");
      dbCompanyRow=company;
      selectedCompanyFromListLinkedinUrl=company.linkedin_id || "";
      PopupState.currentProfileContext={url:selectedCompanyFromListLinkedinUrl,linkedin_id:selectedCompanyFromListLinkedinUrl,is_company_profile:true,company_name:company.company_name};
      setNoProfileStateVisible(false);
      renderDetailHeader({force:true});
      setActiveTab("detail",{userInitiated:true});
      PopupCompanyController.setCompanyDetailTab("persons");
      await refreshCompanyPeopleList();
      await refreshCompanyUrlMismatchBanner();
    } else {
      sizeMobilePersonFrame();
      const {row}=await parent.crmDetailMessage(params.has("id") ?
        {type:"DB_GET_INVITATION_BY_ID",payload:{id:params.get("id")}} :
        {type:"DB_GET_INVITATION",payload:{linkedin_url:params.get("url")}});
      if(!row) throw new Error("Person not found.");
      if(isLinkedInProfileLikeUrl(row.linkedin_url)) {
        await openPersonDetailsFromOverviewRow({...row,url:row.linkedin_url,name:row.full_name});
      } else {
        PopupState.currentProfileContext={...row,crmPersonId:row.id,name:row.full_name};
        PopupState.dbInvitationRow=row;
        setNoProfileStateVisible(false);
        renderDetailHeader({force:true});
        setActiveTab("detail",{userInitiated:true});
        await refreshPersonCampaignLinks();
      }
      setDetailInnerTab("notes");
      if (params.get("addNote")==="1") PopupNotesController.startNewNote();
    }
    for(const input of document.querySelectorAll('input[placeholder*="Search" i],#todoNotesSearch,#todoDealsSearch')) {
      if(input.parentElement.querySelector('[aria-label="Clear search"]')) continue;
      const clear=document.createElement("button");
      clear.type="button"; clear.className="web-clear"; clear.textContent="×"; clear.setAttribute("aria-label","Clear search");
      clear.hidden=!input.value;
      input.after(clear);
      input.addEventListener("input",()=>{clear.hidden=!input.value;});
      clear.onclick=()=>{input.value="";input.dispatchEvent(new Event("input",{bubbles:true}));input.focus();};
    }
    for (const id of ["enrichProfileBtn"]) {
      const button = document.getElementById(id);
      if (!button) continue;
      button.title = "Available in the Chrome extension";
      button.setAttribute("aria-disabled","true");
      button.addEventListener("click",event=>{
        event.preventDefault();
        event.stopImmediatePropagation();
        setFooterStatus(button.title);
      },true);
    }
    document.body.dataset.ready="true";
  } catch(error) { document.body.replaceChildren(document.createTextNode(error.message)); }
});

