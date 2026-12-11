import { attributionMedia } from "./attribution-options.js";

const mediumLabels = {
  organic_social: "Social orgânico",
  paid_social: "Social pago",
  organic_video: "Vídeo orgânico",
  paid_video: "Vídeo pago",
  messaging: "Mensagens",
  email: "E-mail",
  cpc: "Custo por clique",
  referral: "Referência",
};

export function setupAttribution({ el, api, run, node, button }) {
  const namespace = "attribution/v1/";
  const create = el("link-create");
  const edit = el("link-edit");
  const filter = el("link-campaign-filter");
  const list = el("short-links");
  const campaignForm = el("marketing-campaign-form");
  const campaign = create.elements.campaign_id;
  const publication = create.elements.publication_id;
  const channel = create.elements.channel;
  const source = create.elements.utm_source;
  const medium = create.elements.utm_medium;
  const sources = Array.from(channel.options, (option) => ({ id: option.value, label: option.text }))
    .filter(({ id }) => Object.hasOwn(attributionMedia, id));
  let campaigns = [], publications = [], selected, nextCursor, listVersion = 0, publicationVersion = 0;

  const get = (resource) => api(namespace + resource, {}, "GET");
  const send = (resource, data, method) => api(namespace + resource, data, method);
  const formValues = (form) => Object.fromEntries(new FormData(form));
  const status = (message) => { el("status").textContent = message; };
  const localTime = (timestamp) => {
    if (!timestamp) return "";
    const value = new Date(timestamp);
    return new Date(value.getTime() - value.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  };
  const utcTime = (value) => value ? new Date(value).toISOString() : null;

  async function all(resource, query = {}) {
    const items = [];
    let after;
    do {
      const params = new URLSearchParams(query);
      if (after) params.set("after", after);
      const page = await get(resource + "?" + params);
      items.push(...page.items);
      after = page.next_cursor;
    } while (after);
    return items;
  }

  function populate(select, options, placeholder) {
    const previous = select.value;
    select.replaceChildren(new Option(placeholder, ""), ...options.map((item) => new Option(item.label || item.name, item.id)));
    select.value = options.some((item) => item.id === previous) ? previous : "";
  }

  async function loadCampaigns() {
    campaigns = await all("campaigns");
    campaigns.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    populate(campaign, campaigns, "+ Nova campanha");
    populate(filter, campaigns, "Todas as campanhas");
    el("marketing-campaign-list").replaceChildren(...campaigns.map((item) => {
      const row = node("article");
      row.append(node("strong", item.name), node("p", [item.slug, item.objective].filter(Boolean).join(" · ")));
      return row;
    }));
  }

  function showForm(form) {
    create.hidden = form !== create;
    edit.hidden = form !== edit;
    el("new-link").hidden = form === create;
    el("links-list-panel").hidden = Boolean(form);
  }

  function setPublicationFields() {
    const fields = el("link-new-publication");
    fields.hidden = fields.disabled = Boolean(publication.value);
    updateTrackingOptions();
  }

  function updateTrackingOptions() {
    const publicationChannel = publications.find(({ id }) => id === publication.value)?.channel ?? channel.value;
    const defaultSource = sources.find(({ id }) => id === publicationChannel)?.label ?? publicationChannel;
    populate(source, sources, "Automático (" + defaultSource + ")");
    const available = attributionMedia[source.value || publicationChannel];
    const options = available.map((id) => ({ id, label: mediumLabels[id] ?? id }));
    populate(medium, options, "Automático (" + options[0].label + ")");
  }

  async function loadPublications() {
    const version = ++publicationVersion;
    const newCampaign = !campaign.value;
    const fields = el("link-new-campaign");
    fields.hidden = fields.disabled = !newCampaign;
    el("link-publication-select").hidden = publication.disabled = newCampaign;
    const items = newCampaign ? [] : await all("publications", { campaign: campaign.value });
    if (version !== publicationVersion) return;
    publications = items;
    populate(publication, publications, "+ Nova publicação");
    setPublicationFields();
  }

  async function copy(url) {
    await navigator.clipboard.writeText(url);
    status("URL curta copiada.");
  }

  const titleFor = (link) => link.display_name || link.utm_content.replaceAll("_", " ");
  const sourceFor = (link) => link.utm_source === "email" ? "E-mail" : sources.find((item) => item.id === link.utm_source)?.label || link.utm_source;
  const sourceLine = (link) => "Origem do acesso: " + sourceFor(link) + " · " + (mediumLabels[link.utm_medium] || link.utm_medium);

  async function openLink(linkId) {
    const [link, preview] = await Promise.all([get("links/" + linkId), get("links/" + linkId + "/preview")]);
    selected = link;
    el("link-edit-title").textContent = titleFor(link);
    edit.elements.display_name.value = titleFor(link);
    el("link-edit-context").textContent = sourceLine(link) + " · Campanha: " + link.campaign_name + " · Publicação: " + link.publication_label + " · " + link.accesses + " acessos nos últimos 90 dias";
    for (const name of ["short_url", "destination"]) {
      edit.elements[name === "destination" ? "destination_url" : name].value = link[name];
    }
    edit.elements.active.checked = link.active;
    edit.elements.expires_at.value = localTime(link.expires_at);
    el("link-edit-utm").textContent = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"]
      .filter((name) => link[name]).map((name) => name + "=" + link[name]).join("\n");
    el("link-preview").href = preview.destination;
    showForm(edit);
    edit.elements.destination_url.focus();
  }

  function linkCard(link) {
    const card = node("article");
    card.className = "attribution-link";
    const heading = node("div");
    heading.className = "attribution-link-header";
    const title = node("h3", titleFor(link));
    const expired = link.expires_at && Date.parse(link.expires_at) <= Date.now();
    heading.append(title, node("strong", expired ? "Expirado" : link.active ? "Ativo" : "Inativo"));
    const info = node("dl");
    info.className = "link-facts";
    info.append(node("dt", "Origem"), node("dd", sourceFor(link)), node("dt", "Destino"), node("dd", link.destination));
    const context = node("details");
    context.className = "link-context";
    context.append(node("summary", "Detalhes do link"), node("p", "Campanha: " + link.campaign_name),
      node("p", "Publicação: " + link.publication_label), node("p", sourceLine(link)));
    const created = new Date(link.created_at).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
    const shortUrl = node("a", link.short_url);
    shortUrl.href = link.short_url;
    shortUrl.target = "_blank";
    shortUrl.rel = "noopener noreferrer";
    const accesses = node("p", link.accesses + (link.accesses === 1 ? " acesso" : " acessos") + " em 90 dias · Criado em " + created);
    accesses.className = "link-metrics";
    context.append(shortUrl);
    const actions = node("div");
    actions.className = "attribution-button-row";
    const copyButton = button("Copiar URL", () => copy(link.short_url));
    copyButton.className = "secondary-button";
    actions.append(button("Gerenciar link", () => openLink(link.id)), copyButton);
    card.append(heading, info, accesses, actions, context);
    return card;
  }

  async function loadLinks(append = false) {
    const filterCount = [filter.value, el("link-source-filter").value, el("link-destination-filter").value.trim()].filter(Boolean).length;
    el("toggle-link-filters").textContent = filterCount ? "Filtros (" + filterCount + ")" : "Filtros";
    const version = ++listVersion;
    const params = new URLSearchParams();
    if (filter.value) params.set("campaign", filter.value);
    params.set("sort", el("link-sort").value);
    params.set("source", el("link-source-filter").value);
    params.set("destination", el("link-destination-filter").value);
    if (append && nextCursor) params.set("after", nextCursor);
    const page = await get("links?" + params);
    if (version !== listVersion) return;
    nextCursor = page.next_cursor;
    const cards = page.items.map(linkCard);
    if (append) list.append(...cards);
    else list.replaceChildren(...(cards.length ? cards : [node("p", "Nenhum link nesta seleção.")]));
    el("more-links").hidden = !nextCursor;
  }

  el("new-link").onclick = run(async () => {
    create.reset();
    campaign.value = filter.value;
    await loadPublications();
    showForm(create);
    create.elements.display_name.focus();
  });
  el("cancel-link").onclick = () => { showForm(null); el("new-link").focus(); };
  el("close-link").onclick = run(async () => { showForm(null); await loadLinks(); });
  el("copy-short-url").onclick = run(() => copy(selected.short_url));
  el("refresh-links").onclick = run(async () => { await loadLinks(); status("Acessos atualizados."); });
  el("more-links").onclick = run(() => loadLinks(true));
  el("toggle-link-filters").onclick = () => {
    const panel = el("link-filters");
    panel.hidden = !panel.hidden;
    el("toggle-link-filters").setAttribute("aria-expanded", String(!panel.hidden));
  };
  el("clear-link-filters").onclick = run(async () => {
    filter.value = el("link-source-filter").value = el("link-destination-filter").value = "";
    await loadLinks();
  });
  populate(el("link-source-filter"), sources.some((item) => item.id === "email") ? sources : [...sources, { id: "email", label: "E-mail" }], "Todas as origens");
  el("link-source-filter").onchange = el("link-sort").onchange = run(() => loadLinks());
  el("link-destination-filter").oninput = run(() => loadLinks());
  filter.onchange = run(() => loadLinks());
  campaign.onchange = run(loadPublications);
  publication.onchange = setPublicationFields;
  channel.onchange = updateTrackingOptions;
  source.onchange = updateTrackingOptions;
  campaignForm.onsubmit = run(async () => {
    await send("campaigns", formValues(campaignForm));
    campaignForm.reset();
    await loadCampaigns();
    status("Campanha criada.");
  });

  create.onsubmit = run(async () => {
    const fields = formValues(create);
    const link = await send("links", {
      display_name: fields.display_name,
      campaign_id: fields.campaign_id || undefined,
      campaign: { name: fields.campaign_name, slug: fields.campaign_slug, objective: fields.objective },
      publication_id: fields.publication_id || undefined,
      publication: {
        label: fields.publication_label, channel: fields.channel, profile_type: fields.profile_type,
        profile_label: fields.profile_label, format: fields.format, method: fields.method, topic: fields.topic,
      },
      code: fields.code || undefined, destination_url: fields.destination_url,
      expires_at: utcTime(fields.expires_at), utm_source: fields.utm_source || undefined,
      utm_medium: fields.utm_medium || undefined,
      utm_content: fields.utm_content.replaceAll("-", "_"), utm_term: fields.utm_term,
    });
    await loadCampaigns();
    filter.value = link.campaign_id;
    await loadLinks();
    await openLink(link.id);
    status("Link criado. Ative o redirecionamento para disponibilizá-lo.");
  });

  edit.onsubmit = run(async () => {
    const fields = formValues(edit);
    await send("links/" + selected.id, {
      display_name: fields.display_name, version: selected.version, destination_url: fields.destination_url,
      expires_at: utcTime(fields.expires_at), active: edit.elements.active.checked,
    }, "PATCH");
    await openLink(selected.id);
    status("Alterações salvas.");
  });

  return { refresh: async () => { await loadCampaigns(); await loadLinks(); } };
}
