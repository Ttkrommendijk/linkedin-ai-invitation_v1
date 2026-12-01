// Manual message handoff and user-confirmed notes. Never sends messages itself.
(function initFreePromptDelivery(globalObj) {
  const dom = globalObj.PopupDom || {};
  const whatsapp = document.getElementById("freePromptWhatsappBtn");
  const email = document.getElementById("freePromptEmailBtn");
  let prepared = null;
  let busy = false;
  const trim = (value) => String(value || "").trim();
  const contactValue = (value) => trim(value) === "-" ? "" : trim(value);
  const normalizeUrl = (value) => trim(value).split(/[?#]/)[0].replace(/\/$/, "");

  function captureRecipient() {
    if (globalObj.isCompanyProfileMode?.()) return null;
    const row = globalObj.PopupState?.dbInvitationRow;
    if (!row?.id) return null;
    const profile = globalObj.PopupState?.currentProfileContext;
    const profileUrl = globalObj.getLinkedinUrlFromContext?.(profile) || "";
    if (profileUrl && row.linkedin_url && normalizeUrl(profileUrl) !== normalizeUrl(row.linkedin_url)) return null;
    return {
      personId: row.id,
      companyId: row.company_id || null,
      name: row.full_name || profile?.name || "this person",
      profileKey: normalizeUrl(profileUrl || row.linkedin_url),
      phone: globalObj.PopupCompanyController.normalizeWhatsappPhone(row.phone),
      email: contactValue(row.email),
    };
  }

  function isCurrent(recipient) {
    const current = captureRecipient();
    return current && recipient && ["personId", "profileKey", "phone", "email"].every((key) => current[key] === recipient[key]);
  }

  function refresh() {
    const ready = prepared && isCurrent(prepared.recipient) &&
      dom.freePromptPreviewEl?.textContent === prepared.text;
    if (whatsapp) {
      whatsapp.hidden = !(ready && prepared.recipient.phone);
      whatsapp.disabled = busy || Boolean(prepared?.noted.whatsapp);
    }
    if (email) {
      email.hidden = !(ready && prepared.recipient.email);
      email.disabled = busy || Boolean(prepared?.noted.email);
    }
  }

  function showConfirmation(message, channel, destination) {
    const dialog = document.createElement("dialog");
    dialog.className = "sent-message-dialog";
    dialog.setAttribute("aria-labelledby", "sentMessageTitle");
    const title = document.createElement("h3");
    title.id = "sentMessageTitle";
    title.textContent = "Was the message sent?";
    const instructions = document.createElement("p");
    instructions.textContent = `Send the message to ${message.recipient.name} in ${channel === "whatsapp" ? "WhatsApp" : "your email app"}, then return here. Click OK only after sending.`;
    const target = document.createElement("p");
    target.textContent = `To: ${destination}`;
    const preview = document.createElement("pre");
    preview.textContent = message.text;
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    const actions = document.createElement("div");
    actions.className = "row";
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.textContent = "OK, sent";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Not sent";
    actions.append(confirm, cancel);
    dialog.append(title, instructions, target, preview, status, actions);
    document.body.appendChild(dialog);
    let saving = false;
    dialog.addEventListener("cancel", (event) => {
      if (saving) event.preventDefault();
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      busy = false;
      refresh();
    }, { once: true });
    cancel.addEventListener("click", () => dialog.close());
    confirm.addEventListener("click", async () => {
      if (saving || confirm.disabled || message.noted[channel]) return;
      saving = true;
      confirm.disabled = true;
      cancel.disabled = true;
      status.textContent = "Saving sent-message note...";
      try {
        await globalObj.PopupNotesController.createSentMessageNote({
          ...message.recipient,
          channel,
          destination,
          text: message.text,
          sentAt: new Date().toISOString(),
        });
        message.noted[channel] = true;
        globalObj.setFooterStatus?.("Message confirmed sent. Note saved.");
        dialog.close();
        if (isCurrent(message.recipient)) globalObj.PopupNotesController.refreshNotes({ force: true });
      } catch (error) {
        status.textContent = `Could not confirm the note was saved: ${error.message || error}. Check Notes before trying again.`;
        // A failed/ambiguous POST can already have saved the note. Do not retry
        // it automatically or re-enable this confirmation while in doubt.
        message.noted[channel] = true;
        cancel.textContent = "Close";
        cancel.disabled = false;
      } finally {
        saving = false;
        refresh();
      }
    });
    dialog.showModal();
  }

  async function openMessage(channel) {
    const message = prepared;
    if (busy || !message || !isCurrent(message.recipient) || message.noted[channel]) return;
    const destination = channel === "whatsapp" ? message.recipient.phone : message.recipient.email;
    if (!destination || dom.freePromptPreviewEl?.textContent !== message.text) return;
    busy = true;
    refresh();
    try {
      if (channel === "whatsapp") {
        const opened = await globalObj.PopupCompanyController.openWhatsappForPhone(
          globalObj.PopupState.dbInvitationRow.phone, message.text, message.recipient.name, message.recipient.personId);
        if (opened?.submitted) { message.noted.whatsapp = true; busy = false; refresh(); return; }
        if (!opened?.text || !isCurrent(message.recipient)) { busy = false; refresh(); return; }
        showConfirmation({...message, text:opened.text}, channel, destination);
        return;
      } else {
        globalObj.PopupCompanyController.openEmailForAddress(destination, message.text);
      }
      showConfirmation(message, channel, destination);
    } catch (error) {
      busy = false;
      refresh();
      globalObj.setFooterStatus?.(`Could not open message: ${error.message || error}`);
    }
  }

  whatsapp?.addEventListener("click", () => openMessage("whatsapp"));
  email?.addEventListener("click", () => openMessage("email"));
  globalObj.PopupFreePromptDelivery = Object.freeze({
    captureRecipient,
    refresh,
    clear() { prepared = null; refresh(); },
    setGeneratedMessage(recipient, text) {
      prepared = recipient && trim(text) && isCurrent(recipient)
        ? { recipient, text, noted: {} } : null;
      refresh();
    },
  });
  refresh();
})(typeof globalThis !== "undefined" ? globalThis : self);
