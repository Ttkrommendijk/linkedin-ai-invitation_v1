import { setupAttribution } from "./attribution.js";

const el = (id) => document.getElementById(id);
const messageView = el("message-view");
let messagePageY = 0;
function openMessageView() {
  messagePageY = window.scrollY;
  document.body.style.setProperty("--message-page-top", -messagePageY + "px");
  messageView.showModal();
}
messageView.addEventListener("close", () => {
  document.body.style.removeProperty("--message-page-top");
  window.scrollTo(0, messagePageY);
});
let token = "",
  state;
const tabs = [...document.querySelectorAll('[role="tab"]')];
const promptFields = {strategy:"strategy-prompt",email:"email-prompt",whatsapp:"whatsapp-prompt",linkedin_dm:"linkedin-dm-prompt"};
const actionNames = {email:"E-mail",whatsapp:"WhatsApp",linkedin_dm:"LinkedIn",wait:"Aguardar",review:"Revisar",stop:"Encerrar",linkedin:"LinkedIn"};
const campaignDate = value => new Date(value).toLocaleString("pt-BR", {timeZone: state.pacing.zone, dateStyle:"short", timeStyle:"short"});
function selectTab(selected) {
  for (const tab of tabs) {
    const active = tab === selected;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    el(tab.getAttribute("aria-controls")).hidden = !active;
  }
}
for (const tab of tabs) {
  tab.onclick = () => selectTab(tab);
  tab.onkeydown = (event) => {
    const available = tabs.filter(tab => !tab.disabled);
    const index = available.indexOf(tab);
    const target = { ArrowRight: (index + 1) % available.length, ArrowLeft: (index + available.length - 1) % available.length, Home: 0, End: available.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    selectTab(available[target]);
    available[target].focus();
  };
}
let renewal;
function restoreSession() {
  renewal ??= api("session", {}, "POST", false).then(result => { token = result.token; })
    .finally(() => { renewal = undefined; });
  return renewal;
}
async function api(name, data = {}, method = "POST", retry = true) {
  const sentToken = token;
  const r = await fetch("/api/" + name, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    },
    ...(method === "GET" ? {} : { body: JSON.stringify(data) }),
  });
  const value = await r.json();
  if (r.status === 401 && retry && sentToken && name !== "login") {
    if (token === sentToken) await restoreSession();
    return api(name,data,method,false);
  }
  if (!r.ok) {
    if (r.status === 401 && name !== "login") {
      token = "";
      el("panel").hidden = el("logout").hidden = true;
      el("login").hidden = false;
    }
    throw Object.assign(Error(value.error),{status:r.status});
  }
  return value;
}
function run(fn) {
  return async (e) => {
    e?.preventDefault();
    el("status").textContent = "";
    try {
      await fn();
    } catch (err) {
      el("status").textContent = err.message;
    }
  };
}
function node(tag, text = "") {
  const n = document.createElement(tag);
  n.textContent = text;
  return n;
}
function button(text, fn) {
  const n = node("button", text);
  n.type = "button";
  n.onclick = run(fn);
  return n;
}
async function refresh(preferred) {
  const initial = !state;
  const selected = preferred ?? el("campaign").value;
  state = await api("status");
  el("mode").textContent = state.live
    ? "Live delivery enabled"
    : "Preview only";
  el("campaign").replaceChildren(
    ...state.campaigns.map((c) => new Option(c.campaign_name, c.campaign_id)), new Option("+ Criar campanha",""),
  );
  if (state.campaigns.some((c) => c.campaign_id === selected))
    el("campaign").value = selected;
  else if (initial && state.campaigns.some(c => c.active)) el("campaign").value = state.campaigns.find(c => c.active).campaign_id;
  el("audience-tag").replaceChildren(new Option("Todas",""), ...state.tags.map(t=>new Option(t.campaign_name,t.campaign_id)));
  renderPacing();
  render();
  if (initial) selectCampaignTab();
}
function selectCampaignTab() {
  selectTab(el(campaign()?.active ? "persons-tab" : "settings-tab"));
}
const campaign = () =>
  state.campaigns.find((c) => c.campaign_id === el("campaign").value);
function render() {
  const c = campaign() || {};
  el("campaign-name").value = c.campaign_name || "";
  el("matches").replaceChildren();
  el("persons-tab").disabled = !c.id;
  if (!c.id && el("persons-tab").getAttribute("aria-selected") === "true") selectTab(el("settings-tab"));
  el("audience").replaceChildren();
  el("email-brand").value = c.email_brand || "";
  el("brief").value = c.brief || "";
  el("use-planner-prompts").checked = !c.id || !!c.planner_prompts;
  el("linkedin-dm-enabled").checked = !!c.linkedin_dm_enabled;
  for (const [key,id] of Object.entries(promptFields)) el(id).value = c.planner_prompts?.[key] || "";
  el("planner-prompts").hidden = !el("use-planner-prompts").checked;
  const total = c.max_attempts ?? 3;
  el("email-max").value = c.email_max ?? Math.ceil(total / 2);
  el("whatsapp-max").value = c.whatsapp_max ?? Math.floor(total / 2);
  el("legacy-max").hidden = c.max_attempts == null;
  el("legacy-max").textContent = "Current combined limit: " + total + " per person. Edit a channel limit to switch to separate limits.";
  el("days").value = c.min_days || 3;
  el("active").hidden = !c.id;
  el("preview-active").hidden = !c.id || c.active || !state.live;
  el("authorize-active").hidden = !c.id || !c.active || !!c.authorized_at || !state.live;
  el("active").textContent = c.active
    ? "Pause campaign"
    : state.live
      ? "Authorize campaign sends and activate"
      : "Activate preview";
  renderAudience(c);
}
function hasDraft(m) {
  return m.delivery === "queued" && m.state === "active" && !m.exclusion;
}
function personStatus(m) {
  if (m.delivery === "uncertain") return "Conferir se houve envio";
  if (m.delivery === "dispatching") return "Envio em andamento";
  if (m.exclusion) return "Contato automático bloqueado";
  if (m.state === "review") return "Envios pausados · decisão manual pendente";
  if (m.state === "stopped") return "Contato encerrado nesta campanha";
  if (hasDraft(m)) return "Rascunho · " + actionNames[m.channel];
  if (m.reason || m.sent_count) return "Aguardando reavaliação";
  if (m.delivery === "cancelled") return "Aguardando nova decisão";
  return "Aguardando primeira análise";
}
function sortAudience(members, order) {
  const names = new Intl.Collator("pt-BR", { sensitivity: "base" });
  function sortKey(m) {
    if (order === "next") {
      return hasDraft(m) ? Date.parse(m.scheduled) : Infinity;
    }
    if (order === "last") {
      const sends = [...m.timeline, ...(m.test_sends || [])]
        .filter(item => item.state === "sent" || item.state === "test_sent");
      return sends.reduce((latest, item) => Math.min(latest, -Date.parse(item.at)), Infinity);
    }
    if (order === "name") return 0;
    return hasDraft(m) ? 0 : m.delivery === "uncertain" || m.state === "review" ? 1 : m.reason ? 2 : 3;
  }
  const keys = new Map(members.map(m => [m, sortKey(m)]));
  return members.sort((a,b) => keys.get(a) - keys.get(b) || names.compare(a.full_name || "", b.full_name || ""));
}
function renderNextMessages(c, members, preview) {
  const slots = el("next-messages");
  slots.replaceChildren();
  for (const [channel, title] of Object.entries({email:"Próximo e-mail",whatsapp:"Próximo WhatsApp",linkedin_dm:"Próxima DM do LinkedIn"})) {
    const row = node("div");
    const open = members.find(m => m.channel === channel && (hasDraft(m) || m.delivery === "dispatching"));
    const enabled = state.pacing[channel] > 0 && (channel !== "linkedin_dm" || (c.linkedin_dm_enabled && c.planner_prompts));
    let status = c.active ? "Sem mensagem planejada" : "Campanha pausada";
    if (!enabled) status = "Canal desativado";
    if (c.active && enabled && open) {
      if (open.delivery === "dispatching") status = "Em envio";
      else if (preview) status = "Prévia · " + campaignDate(open.scheduled);

      else status = "A partir de " + campaignDate(open.scheduled);
      status = [open.full_name, status].filter(Boolean).join(" · ");
    } else if (c.active && enabled) {
      const reconsider = members.filter(m => m.state === "active" && !m.exclusion && m.planner_decision?.action === channel && m.due)
        .sort((a,b) => Date.parse(a.due) - Date.parse(b.due))[0];
      if (reconsider) status = [reconsider.full_name, "Reavaliar em " + campaignDate(reconsider.due)].filter(Boolean).join(" · ");
    }
    row.append(node("dt", title), node("dd", status));
    slots.append(row);
  }
}
function searchText(text) {
  return (text || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}
function renderAudience(c) {
  const audience = el("audience");
  audience.replaceChildren();
  const members = state.members.filter(m => m.journey === c.id);
  el("people-total").textContent = members.length + (members.length === 1 ? " pessoa" : " pessoas");
  const summary = el("people-summary");
  summary.replaceChildren();
  const preview = !state.live || !c.authorized_at;
  renderNextMessages(c, members, preview);
  if (!members.length) {
    audience.append(node("p", "Nenhuma pessoa nesta campanha."));
    return;
  }
  const drafts = members.filter(hasDraft).length;
  const activeMembers = members.filter(m => m.state === "active" && !m.exclusion);
  const active = activeMembers.length;
  const sent = members.reduce((total,m) => total + m.sent_count, 0);
  summary.append(node("div", active + " ativas · " + (members.length-active) + " inativas"),
    node("div", (drafts === 1 ? "1 mensagem preparada" : drafts ? `${drafts} mensagens preparadas` : "Nenhuma mensagem preparada") + " · " + sent + " envios"));
  if (preview) summary.append(node("small", "Prévia · envio automático desativado"));
  const candidates = state.shortlist.filter(candidate => candidate.journey===c.id);
  if (candidates.length) {
    const list = node("details");
    list.append(node("summary","Próximos candidatos"));
    const entries = node("ul");
    for (const candidate of candidates) entries.append(node("li",candidate.name+" · "+
      (candidate.followup ? "Acompanhamento pendente" : "Primeiro contato")));
    list.append(entries);
    summary.append(list);
  }
  const terms = searchText(el("member-search").value).trim().split(/\s+/).filter(Boolean);
  const visible = (el("active-only").checked ? activeMembers : members).filter(member => {
    const text = searchText([member.full_name,member.company].join(" "));
    return terms.every(term => text.includes(term));
  });
  if (!visible.length) audience.append(node("p", terms.length ? "Nenhuma pessoa corresponde à busca nos filtros atuais." : "Nenhum contato ativo nesta campanha."));
  sortAudience(visible, el("audience-order").value);
  for (const m of visible) {
    const a = node("article");
    a.className = "person-card";
    const heading = node("div");
    heading.className = "card-heading";
    const enabled = !m.exclusion;
    const toggle = button("", async () => {
      toggle.disabled = true;
      try {
        await api("outreach", { person: m.person, enabled: !enabled });
        await refresh();
      } finally {
        toggle.disabled = m.outreach_locked;
      }
    });
    toggle.className = "outreach-switch";
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-checked", String(enabled));
    toggle.setAttribute("aria-label", "Contato automático de " + m.full_name);
    toggle.disabled = m.outreach_locked;
    toggle.title = m.outreach_locked ? "Bloqueio protegido: " + m.exclusion : enabled ? "Bloquear contato automático" : "Habilitar contato automático";
    const nameHeading = node("h3");
    const crmLink = node("a", m.full_name || "Abrir no CRM");
    crmLink.href = "https://crm.lef.tec.br/#persons?" + new URLSearchParams({id:m.person});
    crmLink.target = "_blank";
    crmLink.rel = "noopener noreferrer";
    crmLink.title = "Abrir contato no CRM";
    nameHeading.append(crmLink);
    const remove = button("", async () => {
      await api("withdraw", { journey: c.id, person: m.person });
      await refresh();
    });
    remove.className = "remove-person";
    remove.title = "Remover da campanha";
    remove.setAttribute("aria-label", "Remover " + m.full_name + " da campanha");
    remove.innerHTML = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg>';
    const actions = node("div");
    actions.className = "person-actions";
    actions.append(toggle, remove);
    heading.append(nameHeading, actions);
    if (m.company) {
      const company = node("p", m.company);
      company.className = "card-company";
      heading.append(company);
    }
    a.append(heading);
    const timeline = node("ol");
    timeline.className = "timeline";
    const date = campaignDate;
    const reply = m.state === "review" && /^(?:Next step: ([\s\S]*?)\n)?Reply via (whatsapp|email|linkedin_dm): ([\s\S]*)$/.exec(m.reason || "");
    const replyChannel = reply && actionNames[reply[2]];
    const badge = (text, kind) => {
      const label = node("small", text);
      label.className = "contact-indicator " + kind;
      a.append(label);
    };
    if (m.exclusion) badge("Bloqueado · " + m.exclusion, "blocked");
    else if (m.whatsapp_opt_out) badge("WhatsApp bloqueado", "blocked");
    else if (m.email_blocked) badge("E-mail bloqueado", "blocked");
    if (m.replies) {
      for (const [channel, at] of Object.entries(m.replies)) {
        if (reply && channel === reply[2]) continue;
        badge("Resposta por " +
          actionNames[channel] + " · " + date(at),
          "history");
      }
    }
    const labels = {sent: "Enviado", test_sent: "Teste enviado", received: "Resposta recebida", queued: preview ? "Prévia" : "Planejado", dispatching: "Em envio", uncertain: "A conferir"};
    const messages = [...m.timeline, ...(m.test_sends || []), ...(m.received_messages || [])];
    messages.sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
    for (const item of messages) {
      const event = node("li");
      const channel = actionNames[item.channel];
      const meta = channel + " · " + (labels[item.state] || item.state) + " · " + date(item.at);
      const history = item.email_events || [];
      const eventLabel = ({type,detail}) => {
        if (type === "email.bounced") return ({
          permanent:"Hard bounce · devolução permanente", transient:"Soft bounce · devolução temporária",
        })[detail?.type?.toLowerCase()] || "Devolução sem classificação";
        return ({"email.sent":"Envio aceito","email.delivered":"Entregue ao servidor",
          "email.delivery_delayed":"Entrega atrasada","email.scheduled":"Agendado pelo provedor",
          "email.complained":"Denúncia de spam","email.failed":"Falha no envio","email.suppressed":"Envio suprimido",
          "email.clicked":"Clique","email.opened":"Abertura","email.unsubscribed":"Descadastro confirmado"})[type] || type;
      };
      const open = button("", () => {
        el("message-title").textContent = item.subject || channel;
        el("message-meta").textContent = m.full_name + " · " + meta;
        el("message-reason").textContent = item.reason || "";
        el("message-reason").hidden = !item.reason;
        const parts = item.channel === "email" && !["test_sent","received"].includes(item.state)
          ? item.body.split(/\*\*([^*\r\n]+)\*\*/g) : [item.body];
        el("message-body").replaceChildren(...parts.map((part,i) => i % 2 ? node("strong",part) : part));
        if (history.length) {
          const list=node("ol");
          for (const entry of history) {
            const d=entry.detail || {};
            list.append(node("li",[date(entry.at),eventLabel(entry),d.subtype,d.reason,d.link].filter(Boolean).join(" · ")));
          }
          el("message-body").append(node("h3","Histórico do e-mail"),list);
        }
        openMessageView();
      });
      open.className = "timeline-message " + item.state;
      open.setAttribute("aria-label", "Abrir " + meta);
      open.title = meta;
      open.innerHTML = item.channel === "linkedin_dm" ? '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 4h16v12H9l-5 4Z" fill="none" stroke="currentColor" stroke-width="2"/></svg>' : item.channel === "email"
        ? '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/></svg>'
        : '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M21 11.5a9 9 0 0 1-13.2 8L3 21l1.4-4.6A9 9 0 1 1 21 11.5Z"/><path d="M8 7c-2 2 3 9 7 9l1.3-2-2.6-1.3-1 1c-1.4-.7-2.6-1.9-3.2-3.2l1-1L9 7Z"/></svg>';
      open.append(node("span", labels[item.state]), node("time", date(item.at)));
      const outcome=history.filter(e=>!["email.clicked","email.opened","email.sent"].includes(e.type)).at(-1);
      if (outcome) open.append(node("small",eventLabel(outcome)));
      if (item.channel === "email" && (item.state === "sent" || item.state === "test_sent")) {
        let accessible = meta;
        for (const [count, at, singular, plural, last] of [
          [item.open_count, item.last_opened_at, "abertura", "aberturas", "Última abertura"],
          [item.click_count, item.last_clicked_at, "clique", "cliques", "Último clique"],
        ]) {
          const total = count + " " + (count === 1 ? singular : plural);
          open.append(node("small", total));
          accessible += " · " + total;
          if (at) {
            const latest = last + " · " + date(at);
            open.append(node("small", latest));
            accessible += " · " + latest;
          }
        }
        open.setAttribute("aria-label", "Abrir " + accessible);
      }
      event.append(open);
      timeline.append(event);
    }
    if (timeline.childElementCount) a.append(timeline);
    if (reply) {
      const at = m.replies?.[reply[2]];
      badge("Respondeu por " + replyChannel + (at ? " · " + date(at) : ""), m.exclusion ? "history" : "responded");
    } else if (m.planner_decision && !m.exclusion && !hasDraft(m)) {
      const next = m.planner_decision;
      const at = next.earliest || (next.action === "wait" ? m.due : null);
      a.append(node("small",[actionNames[next.action],at && date(at)].filter(Boolean).join(" · ")),node("p",next.reason));
    } else if (!timeline.childElementCount || m.state !== "active") {
      const reconsider = m.state==="active" && !m.exclusion && !hasDraft(m) && Date.parse(m.due)>Date.now();
      a.append(node("small", reconsider ? "Reavaliar em "+date(m.due) : personStatus(m)));
      if (!m.exclusion && m.reason && m.reason !== "Last message sent") a.append(node("p", m.reason));
    }
    const details = a;
    if (!m.exclusion && c.planner_prompts) {
      const previewAction = button("Prévia da próxima ação", async () => {
        previewAction.disabled = true;
        try {
          const result = await api("preview",{journey:c.id,person:m.person});
          if (campaign()?.id !== c.id || !previewAction.isConnected) return;
          el("message-title").textContent = result.subject || actionNames[result.action];
          el("message-meta").textContent = [m.full_name,"Prévia",actionNames[result.action],result.earliest && date(result.earliest)].filter(Boolean).join(" · ");
          el("message-reason").textContent = result.reason;
          el("message-reason").hidden = false;
          el("message-body").textContent = result.body || "";
          openMessageView();
        } finally {
          previewAction.disabled = false;
        }
      });
      const planButton = button("Simular plano por canal", async () => {
        planButton.disabled = true;
        try {
          const plan = await api("preview",{journey:c.id,person:m.person,mode:"channels"});
          if (campaign()?.id !== c.id || !planButton.isConnected) return;
          const labels = {email:"E-mail",whatsapp:"WhatsApp",linkedin_dm:"LinkedIn DM"};
          const actions = {schedule:"Agendar",keep:"Manter agendamento",skip:"Pular"};
          const when = timing => {
            if (!timing) return "";
            const anchor = timing.after === "now" ? "a partir desta revisão" : "após o envio de " + labels[timing.after];
            const n = timing.minutes;
            const delay = n % 1440 === 0 && n ? n / 1440 + " d" : n % 60 === 0 && n ? n / 60 + " h" : n + " min";
            return n ? delay + " " + anchor : anchor;
          };
          el("message-title").textContent = "Simulação do plano por canal";
          el("message-meta").textContent = m.full_name;
          el("message-reason").textContent = plan.reason;
          el("message-reason").hidden = false;
          el("message-body").textContent = [...Object.entries(labels).map(([key,label]) => {
            const entry = plan.channels[key];
            return [label,actions[entry.action],when(entry.timing),entry.reason].filter(Boolean).join(" · ");
          }), "Próxima revisão · " + (when(plan.nextReview) || "Sem agendamento")].join("\n\n");
          openMessageView();
        } finally {
          planButton.disabled = false;
        }
      });
      details.append(previewAction,planButton);
    }
    if (m.state === "review" && !reply && !m.exclusion) {
      details.append(button("Retomar contato automático", async () => {
        await api("member", { journey: c.id, person: m.person });
        await refresh();
      }));
    }

    if (m.delivery === "uncertain") {
      if (m.channel === "linkedin_dm") details.append(node("p", "Aguardando confirmação do envio pelo serviço de campanha."));
      for (const sent of [true, false]) {
        if (sent && m.channel === "linkedin_dm") continue;
        details.append(
          button(
            sent
              ? "Confirm sent from evidence"
              : "Confirm unsent from evidence",
            async () => {
              const evidence = prompt("Describe how you verified the outcome.");
              if (!evidence) return;
              const provider = sent ? prompt("Provider message ID") : null;
              if (sent && !provider) return;
              await api("reconcile", {
                journey: c.id,
                touch: m.touch_id,
                sent,
                provider,
                evidence,
              });
              await refresh();
            },
          ),
        );
      }
    }
    el("audience").append(a);
  }
}
el("member-search").oninput = el("audience-order").onchange = el("active-only").onchange = () => {
  const selected = campaign();
  if (selected) renderAudience(selected);
};
el("refresh-audience").onclick = async () => {
  const control = el("refresh-audience");
  const result = el("refresh-result");
  control.disabled = true;
  result.textContent = "Atualizando…";
  try {
    const latest = await api("status");
    const selected = latest.campaigns.find(c => c.campaign_id === el("campaign").value);
    if (!selected) throw Error("Campanha indisponível.");
    state = latest;
    el("mode").textContent = state.live ? "Live delivery enabled" : "Preview only";
    renderAudience(selected);
    result.textContent = "Atualizado às " + new Date().toLocaleTimeString("pt-BR", {timeZone: state.pacing.zone});
  } catch (error) {
    result.textContent = "Não foi possível atualizar. Tente novamente.";
    if (error.message === "Sign in required") {
      el("panel").hidden = true;
      el("logout").hidden = true;
      el("login").hidden = false;
      el("status").textContent = "Sua sessão expirou. Entre novamente para atualizar.";
      el("login").querySelector("input").focus();
    }
  } finally {
    control.disabled = false;
  }
};
async function block(person) {
  const reason = prompt(
    "Why should LEF exclude this person across campaigns?",
    "Personal relationship",
  );
  if (!reason) return;
  await api("exclude", { person, reason });
  el("people").replaceChildren();
  await refresh();
}
const attribution = setupAttribution({ el, api, run, node, button });
const areas = [
  { nav: el("outreach-nav"), element: el("outreach-area"), refresh },
  { nav: el("attribution-nav"), element: el("attribution-area"), refresh: attribution.refresh },
];
async function showArea() {
  const selected = location.pathname === "/atribuicao" ? areas[1] : areas[0];
  for (const area of areas) {
    area.element.hidden = area !== selected;
    if (area === selected) area.nav.setAttribute("aria-current", "page");
    else area.nav.removeAttribute("aria-current");
  }
  el("mode").hidden = selected !== areas[0];
  await selected.refresh();
}
for (const area of areas) {
  area.nav.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (location.pathname !== area.nav.pathname) history.pushState(null, "", area.nav.pathname);
    run(showArea)();
  });
}
window.addEventListener("popstate", () => { if (token) run(showArea)(); });
el("login").onsubmit = run(async () => {
  const form = el("login");
  token = (await api("login", Object.fromEntries(new FormData(form)))).token;
  form.reset();
  await enterDashboard();
});
async function enterDashboard() {
  el("login").hidden = true;
  el("panel").hidden = false;
  el("logout").hidden = false;
  await showArea();
}
el("logout").onclick = run(async () => {
  if (renewal) await renewal.catch(() => {});
  await api("session/logout",{},"POST",false);
  location.reload();
});
el("campaign").onchange = () => { render(); selectCampaignTab(); };
el("use-planner-prompts").onchange = () => {
  el("planner-prompts").hidden = !el("use-planner-prompts").checked;
};
el("brief").addEventListener("invalid", () => { el("brief").closest("details").open = true; });
el("setup").onsubmit = run(async () => {
  const c = campaign();
  const emailMax = Number(el("email-max").value), whatsappMax = Number(el("whatsapp-max").value);
  const useLegacyLimit = c?.max_attempts != null && emailMax === Math.ceil(c.max_attempts / 2) && whatsappMax === Math.floor(c.max_attempts / 2);
  const saved = await api("configure", {
    name: el("campaign-name").value,
    campaign: el("campaign").value,
    emailBrand: el("email-brand").value,
    brief: el("brief").value,
    ...(useLegacyLimit ? {max:c.max_attempts} : {emailMax,whatsappMax}),
    plannerPrompts: el("use-planner-prompts").checked
      ? Object.fromEntries(Object.entries(promptFields).map(([key,id]) => [key,el(id).value])) : null,
    linkedinDmEnabled: el("use-planner-prompts").checked && el("linkedin-dm-enabled").checked,
    days: Number(el("days").value),
  });
  await refresh(saved.id);
});
async function activate(active, preview) {
  const c = campaign();
  if (active && !preview && !confirm("Authorize unattended delivery to eligible campaign members under these settings?")) return;
  await api("active", { journey:c.id, active, preview, revision:c.planner_revision });
  await refresh();
  if (active) selectTab(el("persons-tab"));
}
el("active").onclick = run(() => activate(!campaign().active, !state.live));
el("preview-active").onclick = run(() => activate(true, true));
el("authorize-active").onclick = run(() => activate(true, false));
el("searchForm").onsubmit = run(async () => {
  const people = await api("people", { search: el("search").value });
  el("people").replaceChildren(
    ...people.map((p) => {
      const a = node("article", p.full_name + " ");
      a.append(
        p.reason
          ? node("span", p.reason)
          : button("Bloquear contato automático", () => block(p.id)),
      );
      return a;
    }),
  );
});

function renderPacing() {
  const fields = el("pacing").elements;
  const p = state.pacing;
  fields.EMAIL_LIMIT.value = p.email;
  fields.WHATSAPP_LIMIT.value = p.whatsapp;
  fields.LINKEDIN_DM_DAILY_LIMIT.value = p.linkedin_dm;
  fields.DAILY_LIMIT.value = p.daily;
  fields.EMAIL_HOURLY_LIMIT.value = p.hourly.email;
  fields.WHATSAPP_HOURLY_LIMIT.value = p.hourly.whatsapp;
  fields.START_HOUR.value = p.start;
  fields.END_HOUR.value = p.end;
  for (const input of fields.SEND_DAYS) input.checked = p.days.includes(input.value);
  fields.MIN_GAP_MINUTES.value = p.gap;
  el("timezone").textContent = "Working timezone " + p.zone;
}
el("pacing").onsubmit = run(async () => {
  const fields = Object.fromEntries(
    [...new FormData(el("pacing"))].map(([k, v]) => [k, Number(v)]),
  );
  fields.SEND_DAYS = new FormData(el("pacing")).getAll("SEND_DAYS");
  if (!fields.SEND_DAYS.length) throw Error("Select at least one sending day.");
  const result = await api("pacing", fields);
  const latest = await api("status");
  state.members = latest.members;
  state.shortlist = latest.shortlist;
  state.pacing = latest.pacing;
  if (campaign()) renderAudience(campaign());
  el("status").textContent = "Sending settings saved. Queued times recalculated: " + result.recalculated + ".";
});

el("enrollment").oninput = () => el("matches").replaceChildren();
el("enrollment").onsubmit = run(async () => {
  const journey = campaign()?.id;
  if (!journey) return;
  const filter = () => Object.fromEntries(new FormData(el("enrollment")));
  const selected = filter();
  const {matches,snapshot} = await api("audience",{journey,...selected});
  if (journey !== campaign()?.id || JSON.stringify(selected) !== JSON.stringify(filter())) return;
  const box = el("matches");
  const labels = {available:"disponíveis",enrolled:"já na campanha",blocked:"bloqueados",unavailable:"sem canal"};
  const counts = Object.keys(labels).map(key => matches.filter(p=>p.status===key).length+" "+labels[key]);
  box.replaceChildren(node("p",matches.length+" encontrados · "+counts.join(" · ")));
  const add = async person => {
    const result = await api("enroll",{journey,...selected,snapshot,person});
    await refresh(journey);
    el("status").textContent = result.added+" adicionados · "+result.skipped+" ignorados";
  };
  if (matches.some(p=>p.status==="available")) box.append(button("Adicionar todos os disponíveis",()=>add(null)));
  for (const p of matches) {
    const row = node("p",[p.full_name,p.company].filter(Boolean).join(" · ")+" ");
    row.append(p.status==="available" ? button("Adicionar",()=>add(p.id)) : node("small",labels[p.status]));
    box.append(row);
  }
});

el("login").hidden = true;
restoreSession().then(enterDashboard).catch(error => {
  if (!token) el("login").hidden = false;
  if (error.status !== 401) el("status").textContent = error.message;
});
