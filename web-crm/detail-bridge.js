async function crmDetailMessage(message) {
  const p = message.payload || {};
  const inv = LEFSupabaseInvitations, co = LEFSupabaseCompany, ca = LEFSupabaseCampaigns;
  const n = LEFSupabaseNotes, d = LEFSupabaseDeals, r = LEFSupabaseReminders;
  switch (message.type) {
    case "GET_PROFILE_SNAPSHOT": return {profile:await inv.profileSnapshot(p.url)};
    case "DB_SET_ARCHIVED": await inv.supabaseSetArchived(p); break;
    case "CRM_MANUAL_WHATSAPP": return {data:await configurationRequest("manual-whatsapp", {request:p})};
    case "LUSHA_LOOKUP": return {data:await LEFLushaService.lookup(p)};
    case "LUSHA_ADD": return {data:await LEFLushaService.add(p)};
    case "GENERATE_FREE_PROMPT": {
      const response = await configurationRequest("generate", {
        instructions:p.prompt, input:LEFPrompts.buildPromptContextInput({...await inv.withSavedPromptProfile(p), paragraphs:true}),
        model:p.modelOverride || "", reasoning:p.reasoningOverride || "",
      });
      return {text:LEFUtils.clampText(response.text,1200,true)};
    }
    case "LEF_RUNTIME_CONTRACT": return {crmMessageContract:inv.crmMessageContract};
    case "DB_MARK_STATUS": await inv.supabaseMarkStatus(p); break;
    case "DB_MARK_FIRST_MESSAGE_SENT": await inv.supabaseMarkFirstMessageSent(p); break;
    case "DB_SET_STATUS_ONLY": await inv.supabaseSetStatusOnly(p); break;
    case "DB_SET_ACCEPTED_AT_NOW": await inv.supabaseSetAcceptedAtNow(p); break;
    case "DB_CLEAR_ACCEPTED_AT": await inv.supabaseClearAcceptedAt(p); break;
    case "DB_INCREMENT_MESSAGE_COUNT": await inv.supabaseIncrementMessageCount(p); break;
    case "DB_SET_MESSAGE_COUNT": await inv.supabaseSetMessageCount(p); break;
    case "SUPABASE_AUTH_GET_SESSION": return {session:{user:{id:userId,email:"CRM owner"}}};
    case "DB_GET_INVITATION": return {row:await inv.supabaseGetInvitationByLinkedinUrl(p.linkedin_url)};
    case "CRM_CREATE_MANUAL_PERSON": return {result:await inv.createManualPerson(p)};
    case "CRM_ATTACH_PERSON_PROFILE": return {result:await inv.attachPersonProfile(p)};
    case "DB_GET_INVITATION_BY_ID": return {row:await inv.supabaseGetInvitationById(p.id)};
    case "DB_UPDATE_PROFILE_FIELDS": await inv.supabaseUpdateProfileFields(p); break;
    case "DB_UPDATE_PROFILE_DETAILS_ONLY": await inv.supabaseUpdateProfileDetailsOnly(p); break;
    case "DB_GET_COMPANY_BY_ID": return {company:await co.supabaseGetCompanyById(p)};
    case "DB_GET_COMPANY_BY_LINKEDIN_ID": return {company:await co.supabaseGetCompanyByLinkedinId(p)};
    case "DB_FIND_COMPANY_BY_NAME": return {company:await co.supabaseFindCompanyByName(p)};
    case "DB_UPDATE_COMPANY_BY_ID": return {company:await co.supabaseUpdateCompanyById(p)};
    case "DB_SEARCH_COMPANIES": return {companies:await co.supabaseSearchCompanies(p)};
    case "DB_SEARCH_UNLINKED_COMPANIES": return {companies:await co.supabaseSearchUnlinkedCompanies(p)};
    case "DB_CONFIRM_COMPANY_LINK": await co.supabaseConfirmCompanyLink(p); break;
    case "DB_LIST_INVITATIONS_BY_COMPANY": return {rows:await co.supabaseListInvitationsByCompany(p)};
    case "DB_LIST_CAMPAIGNS": {
      const rows=await ca.supabaseListCampaigns();
      return {campaign_rows:rows,campaigns:rows.map(c=>c.campaign_name)};
    }
    case "DB_PERSON_JOURNEYS": return {journeys:await ca.personJourneys(p)};
    case "DB_CONTACT_CAMPAIGN_EXCLUSION": return {exclusion:await ca.contactCampaignExclusion(p)};
    case "DB_LIST_PERSON_CAMPAIGNS": return {rows:await ca.supabaseListPersonCampaigns(p)};
    case "DB_CREATE_CAMPAIGN": return {campaign:await ca.supabaseCreateCampaign(p)};
    case "DB_UPDATE_CAMPAIGN": return {campaign:await ca.supabaseUpdateCampaign(p)};
    case "DB_ARCHIVE_CAMPAIGN": return {campaign:await ca.supabaseArchiveCampaign(p)};
    case "DB_LINK_PERSON_CAMPAIGN": await ca.supabaseLinkPersonCampaign(p); break;
    case "DB_UNLINK_PERSON_CAMPAIGN": await ca.supabaseUnlinkPersonCampaign(p); break;
    case "DB_LIST_NOTES": return {rows:await n.supabaseListNotes(p)};
    case "DB_CREATE_NOTE": return {note:await n.supabaseCreateNote(p)};
    case "DB_UPDATE_NOTE": return {note:await n.supabaseUpdateNote(p)};
    case "DB_DELETE_NOTE": await n.supabaseDeleteNote(p); break;
    case "DB_CREATE_NOTE_WITH_REMINDER": return await r.createNoteWithOptionalReminder(p);
    case "DB_LIST_REMINDERS": return {rows:await r.listReminders(p)};
    case "DB_LIST_DEALS": return {rows:await d.supabaseListDeals(p)};
    case "DB_CREATE_DEAL": return {deal:await d.supabaseCreateDeal(p)};
    case "DB_UPDATE_DEAL": return {deal:await d.supabaseUpdateDeal(p)};
    case "GET_PROMPTS": return {prompts:await LEFSupabasePrompts.supabaseGetPrompts()};
    case "CREATE_PROMPT": return {prompt:await LEFSupabasePrompts.supabaseCreatePrompt(p)};
    case "UPDATE_PROMPT": return {prompt:await LEFSupabasePrompts.supabaseUpdatePrompt(p)};
    case "UPDATE_PROMPT_NAME": return {prompt:await LEFSupabasePrompts.supabaseUpdatePromptName(p)};
    case "DB_LIST_INVITATIONS_OVERVIEW": return LEFSupabaseOverview.supabaseListInvitationsOverview(p);
    case "DB_LIST_COMPANIES": return co.supabaseListCompaniesOverview(p);
    case "GET_ACTIVE_TAB_CONTEXT": return {tab:null};
    default: throw new Error("This action requires the desktop extension.");
  }
  return {};
}

