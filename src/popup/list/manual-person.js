(() => {
  function element(tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }

  function openPersonDialog(person) {
    const dialog = element("dialog");
    dialog.className = "person-dialog";
    const form = element("form");
    const heading = element("h3", person ? "Add LinkedIn profile" : "Add person");
    heading.id = "person-dialog-title";
    dialog.setAttribute("aria-labelledby", heading.id);
    form.append(heading);
    if (person) form.append(element("p", person.full_name));
    const inputs = {};
    function field(key, label, type, required = false) {
      const wrapper = element("label", label);
      const input = element("input");
      input.type = type;
      input.required = required;
      input.name = key;
      wrapper.append(input);
      form.append(wrapper);
      inputs[key] = input;
    }
    if (person) {
      field("url", "LinkedIn profile URL", "text", true);
    } else {
      field("name", "Full name", "text", true);
      field("company", "Company", "text");
      field("role", "Role", "text");
      field("email", "Email", "email");
      field("phone", "Phone", "tel");
    }
    const status = element("p");
    status.setAttribute("role", "status");
    const matches = element("div");
    matches.className = "matches";
    const actions = element("div");
    actions.className = "actions";
    const submit = element("button", person ? "Save LinkedIn profile" : "Create person");
    const close = element("button", "Cancel");
    close.type = "button";
    close.onclick = () => dialog.close();
    actions.append(submit, close);
    form.append(status, matches, actions);
    dialog.append(form);
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();

    const draftId = person?.id || crypto.randomUUID();
    let reviewed = [];
    form.oninput = () => {
      reviewed = [];
      matches.replaceChildren();
      status.textContent = "";
      submit.disabled = false;
      submit.textContent = person ? "Save LinkedIn profile" : "Create person";
    };
    async function openRecord(id, url) {
      dialog.close();
      if (document.documentElement.dataset.profileSource === "crm-record" &&
          document.documentElement.dataset.screen !== "persons-list") {
        const params = new URLSearchParams(parent.location.hash.split("?")[1]);
        if (params.get("id") === id) location.reload();
        else parent.location.hash = "#persons?" + new URLSearchParams({id, back: parent.location.hash});
        return;
      }
      await openPersonDetailsFromOverviewRow({person_id: id, url});
    }
    function offerRecord(id, label) {
      const button = element("button", label);
      button.type = "button";
      button.onclick = () => openRecord(id);
      matches.append(button);
    }
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      const payload = {p_id: draftId};
      if (person) {
        payload.p_url = LEFUtils.personProfileUrl(inputs.url.value);
        if (!payload.p_url) {
          status.textContent = "Paste a LinkedIn person profile link containing /in/.";
          return;
        }
      } else {
        for (const [key, input] of Object.entries(inputs)) payload["p_" + key] = input.value.trim() || null;
        payload.p_phone = formatProfilePhone(payload.p_phone) || null;
        payload.p_reviewed = reviewed;
      }
      submit.disabled = true;
      for (const input of Object.values(inputs)) input.readOnly = true;
      matches.replaceChildren();
      status.textContent = "Saving…";
      try {
        const response = await LEFUtils.sendRuntimeMessage(person ? "CRM_ATTACH_PERSON_PROFILE" : "CRM_CREATE_MANUAL_PERSON", {payload});
        if (!response.ok) throw Error(LEFUtils.getErrorMessage(response.error));
        const result = response.data.result;
        if (result.id) {
          await openRecord(result.id, payload.p_url);
        } else if (result.conflict_id) {
          status.textContent = "This profile belongs to another CRM person.";
          offerRecord(result.conflict_id, "Open existing person");
        } else {
          status.textContent = "Possible duplicate. Review the existing contact details.";
          for (const row of result.matches) {
            offerRecord(row.id, [row.full_name, row.company, row.email, row.archived && "Archived"].filter(Boolean).join(" · "));
          }
          reviewed = reviewed.concat(result.matches.map(row => row.id));
          if (!result.matches.some(row => row.email_match)) {
            submit.textContent = "Create a different person";
            submit.disabled = false;
          }
        }
      } catch (error) {
        status.textContent = error.message;
        submit.disabled = false;
      } finally {
        for (const input of Object.values(inputs)) input.readOnly = false;
      }
    };
  }
  document.getElementById("addManualPerson")?.addEventListener("click", () => openPersonDialog(null));
  document.getElementById("attachPersonProfile")?.addEventListener("click", () => {
    if (PopupState.dbInvitationRow?.id) openPersonDialog(PopupState.dbInvitationRow);
  });
})();
