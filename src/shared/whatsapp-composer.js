globalThis.LEFWhatsAppComposer = (() => {
  // Mobile contact apps wrap copied numbers in bidi controls and use typographic separators.
  function cleanPhoneFormatting(value) {
    return String(value || "").replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
      .replace(/[\u2010-\u2015\u2212]/g, "-").replace(/[\u00a0\u2007\u202f]/g, " ").trim();
  }

  function phoneDigits(value) {
    const input = cleanPhoneFormatting(value);
    const compact = input.replace(/[\s().-]/g, "");
    if (/^[1-9][1-9](?:9\d{8}|[2-9]\d{7})$/.test(compact)) return "55" + compact;
    return /^\+?[1-9]\d{7,14}$/.test(compact) ? compact.replace(/^\+/, "") : "";
  }

  async function submit(payload) {
    if (typeof configurationRequest === "function") return configurationRequest("manual-whatsapp", {request:payload});
    const reply = await chrome.runtime.sendMessage({type:"CRM_MANUAL_WHATSAPP", payload});
    if (!reply?.ok) throw Error(reply?.error?.message || "WhatsApp service unavailable.");
    return reply.data;
  }

  function open(value, draft = "", name = "", personId) {
    const digits = phoneDigits(value);
    if (!digits) return Promise.resolve(null);
    const dialog = document.createElement("dialog");
    dialog.className = "whatsapp-composer";
    dialog.setAttribute("aria-label", "WhatsApp message");
    const title = document.createElement("h3");
    title.textContent = "WhatsApp message";
    const recipient = document.createElement("p");
    recipient.textContent = [name, "+" + digits].filter(Boolean).join(" · ");
    const label = document.createElement("label");
    label.textContent = "Message";
    const input = document.createElement("textarea");
    input.rows = 3;
    input.maxLength = 4000;
    input.value = draft;
    label.append(input);
    const dateLabel = document.createElement("label");
    dateLabel.textContent = "Programar para (horário local, opcional)";
    const dateInput = document.createElement("input");
    dateInput.type = "datetime-local";
    dateInput.id = "whatsapp-schedule-" + crypto.randomUUID();
    dateLabel.htmlFor = dateInput.id;
    const scheduleRow = document.createElement("div");
    scheduleRow.className = "whatsapp-schedule-row";
    const schedule = document.createElement("button");
    schedule.type = "button";
    schedule.title = "Programar mensagem";
    schedule.setAttribute("aria-label", "Programar");
    schedule.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/></svg>';
    scheduleRow.append(dateInput, schedule);
    const openChat = document.createElement("a");
    openChat.textContent = "Open WhatsApp";
    openChat.target = "_blank";
    openChat.rel = "noopener noreferrer";
    const updateLink = () => {
      const url = new URL("https://wa.me/" + digits);
      if (input.value.trim()) url.searchParams.set("text", input.value.trim());
      openChat.href = url.href;
    };
    input.addEventListener("input", updateLink);
    updateLink();
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    cancel.onclick = () => dialog.close();
    const send = document.createElement("button");
    send.type = "button";
    send.textContent = "Send";
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    const key = "lef-whatsapp-pending:" + personId;
    let pending = JSON.parse(sessionStorage.getItem(key) || "null");
    const history = document.createElement("section");
    history.setAttribute("aria-label", "Scheduled WhatsApp messages");
    const heading = document.createElement("h4");
    heading.textContent = "Scheduled messages";
    const list = document.createElement("div");
    history.append(heading, list);
    const labels = {scheduled:"Planned", queued:"Planned", dispatching:"Awaiting confirmation", uncertain:"Delivery unconfirmed", cancelled:"Cancelled", sent:"Sent"};
    let version = 0, historyTimer, previousStates;
    async function refreshHistory() {
      if (!personId || !dialog.open) return;
      const request = ++version;
      clearTimeout(historyTimer);
      try {
        const {messages} = await submit({action:"person-history",person:personId});
        if (!dialog.open || request !== version) return;

        const cards = messages.map(row => {
          const card = document.createElement("article");
          const state = document.createElement("strong");
          state.textContent = labels[row.state] || row.state;
          const body = document.createElement("p");
          body.textContent = row.body;
          card.append(state, body);
          for (const [label, when] of [["Scheduled",row.scheduled_at],["Sent",row.sent]]) {
            if (!when) continue;
            const line = document.createElement("div");
            const time = document.createElement("time");
            time.dateTime = when;
            time.textContent = new Date(when).toLocaleString();
            line.append(label + " ", time);
            card.append(line);
          }
          return card;
        });
        if (cards.length) list.replaceChildren(...cards);
        else list.textContent = "No scheduled messages for this person.";
        const states = JSON.stringify(messages.map(({id,state}) => [id,state]));
        if (states !== previousStates && (previousStates !== undefined || submitted) &&
            globalThis.PopupState?.dbInvitationRow?.id === personId) globalThis.refreshNotes?.({force:true});
        previousStates = states;
        if (messages.some(row => ["scheduled","queued","dispatching","uncertain"].includes(row.state))) {
          historyTimer = setTimeout(refreshHistory,15000);
        }
      } catch {
        if (!dialog.open || request !== version) return;
        list.textContent = "Could not load scheduled messages.";
        historyTimer = setTimeout(refreshHistory,30000);
      }
    }
    list.textContent = personId ? "Loading scheduled messages..." : "Open the saved contact to view scheduled messages.";
    history.tabIndex = -1;
    const from = document.createElement("label");
    from.textContent = "Enviar de";
    const sender = document.createElement("select");
    sender.disabled = true;
    from.append(sender);
    const manage = document.createElement("a");
    manage.href = "https://crm.lef.tec.br/#configuration";
    manage.target = "_blank";
    manage.rel = "noopener";
    manage.textContent = "Conectar meu WhatsApp";
    let sendersReady = false;
    dateInput.oninput = () => {
      dateInput.setCustomValidity("");
      update();
    };
    let timer, inFlight = false, submitted = false;
    const update = () => {
      send.disabled = inFlight || (!sendersReady && !pending) || !personId || !input.value.trim() || submitted;
      schedule.disabled = send.disabled || send.hidden || Boolean(pending) || !dateInput.value || dateInput.disabled;
      if (!pending && !submitted) send.textContent = dateInput.value ? "Schedule" : "Send";
    };
    schedule.onclick = () => {
      if (!schedule.disabled && dateInput.value) dispatch();
    };
    submit({action:"senders"}).then(accounts => {
      sender.add(new Option(["Número da empresa",accounts.company].filter(Boolean).join(" · "),"company"));
      sender.options[0].dataset.phone = accounts.company || "";
      if (accounts.personal?.phone) {
        sender.add(new Option("Meu número · "+accounts.personal.phone,"personal"));
        sender.options[1].dataset.phone = accounts.personal.phone;
        manage.hidden = true;
      }
      sender.value = pending ? pending.sender || "company" : accounts.personal?.phone ? "personal" : "company";
      sendersReady = true;
      sender.disabled = Boolean(pending);
      update();
    }).catch(() => { status.textContent = "Não foi possível carregar os números. Reabra a mensagem."; });
    input.addEventListener("input", update);
    async function dispatch() {
      if (inFlight || submitted || !personId) return;
      const confirmed = !pending;
      if (confirmed) {
        if (!input.value.trim()) return;
        const scheduled = dateInput.value ? new Date(dateInput.value) : null;
        if (!dateInput.validity.valid || (scheduled && !(scheduled > new Date()))) {
          dateInput.setCustomValidity("Escolha um dia e horário futuros.");
          dateInput.reportValidity();
          return;
        }
        pending = {sender:sender.value,senderPhone:sender.selectedOptions[0].dataset.phone,
          ...(scheduled ? {scheduledAt:scheduled.toISOString()} : {}),id:crypto.randomUUID(), person:personId, phone:"+"+digits, body:input.value.trim(), confirmed:true};
        sessionStorage.setItem(key,JSON.stringify(pending));
      }
      inFlight = true;
      update();
      input.readOnly = true;
      dateInput.disabled = true;
      sender.disabled = true;
      openChat.hidden = true;
      cancel.textContent = "Close";
      status.textContent = "Checking WhatsApp delivery…";
      try {
        const {state,scheduledAt} = await submit({...pending, confirmed});
        if (!dialog.isConnected) return;
        if (state === "scheduled") {
          submitted = true;
          history.focus();
          history.scrollIntoView({block:"nearest"});
          refreshHistory();
          sessionStorage.removeItem(key);
          send.hidden = true;
          status.textContent = "Programada para " + new Date(scheduledAt).toLocaleString() + ". Veja em Comunicação → Programadas.";
        } else if (state === "queued" || state === "dispatching") {
          status.textContent = state === "queued" ? "Queued for WhatsApp." : "Waiting for WhatsApp to acknowledge the message.";
          timer = setTimeout(dispatch, 4000);
          send.textContent = "Check status";
        } else if (["absent","offline","blocked"].includes(state)) {
          status.textContent = {absent:"No message was queued.",offline:"WhatsApp is offline. No message was queued.",blocked:"Contact details or permissions changed. Reopen this contact."}[state];
          sessionStorage.removeItem(key);
          pending = null;
          input.readOnly = false;
          dateInput.disabled = false;
          sender.disabled = !sendersReady;
          send.hidden = state === "blocked";
          send.textContent = "Send";
          openChat.hidden = false;
          updateLink();
        } else {
          submitted = state === "sent" || state === "uncertain";
          status.textContent = state === "sent" ? "Sent. Saved in contact notes." : state === "cancelled" ? "Message expired or contact changed. Reopen the contact before sending." : "Delivery is uncertain. Check the conversation before sending again.";
          sessionStorage.removeItem(key);
          send.hidden = true;
        }
      } catch (error) {
        status.textContent = error.message || "Could not confirm delivery.";
        send.textContent = "Check status";
      } finally { inFlight = false; update(); }
    }
    send.onclick = () => { clearTimeout(timer); dispatch(); };
    if (pending) { recipient.textContent = [name,pending.phone].filter(Boolean).join(" · "); input.value = pending.body; input.readOnly = true; openChat.hidden = true; send.textContent = "Check status"; }
    update();
    const actions = document.createElement("div");
    actions.className = "whatsapp-actions";
    send.classList.add("whatsapp-send");
    actions.append(cancel, openChat, send);
    dialog.append(title, recipient, history, from, manage, label, dateLabel, scheduleRow, status, actions);
    // The hosted Persons list can be many screens tall. Position its modal in the page viewport.
    const hostedFrame = window.parent !== window && document.documentElement.dataset.profileSource === "crm-record";
    const hostDocument = hostedFrame ? window.parent.document : document;
    hostDocument.body.append(dialog);
    const closeOnNavigation = () => dialog.close();
    if (hostedFrame) window.addEventListener("pagehide", closeOnNavigation, {once:true});
    return new Promise(resolve => {
      let opened = null;
      openChat.addEventListener("click", () => {
        opened = {text:input.value.trim()};
        setTimeout(() => dialog.close(), 0);
      });
      dialog.addEventListener("close", () => { clearTimeout(timer); clearTimeout(historyTimer); window.removeEventListener("pagehide", closeOnNavigation); dialog.remove(); resolve(opened || (submitted || pending ? {submitted:true} : null)); }, {once:true});
      title.tabIndex = -1;
      title.autofocus = true;
      dialog.showModal();
      refreshHistory();
      title.focus({preventScroll:true});
    });
  }
  return {open, phoneDigits, cleanPhoneFormatting};
})();
