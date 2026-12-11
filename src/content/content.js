function cleanText(s) {
  return (s || "")
    .replace(/\u00A0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeExcerpt(text, maxChars = 800) {
  if (!text) return "";
  let cleaned = String(text);
  cleaned = cleaned.replace(
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
    "[redacted-email]",
  );
  cleaned = cleaned.replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, "[redacted-phone]");
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  if (cleaned.length > maxChars) cleaned = cleaned.slice(0, maxChars).trim();
  return cleaned;
}

function nameFromTitle() {
  const t = cleanText(document.title);
  if (!t) return "";
  return cleanText(t.split("|")[0]);
}

function extractFirstName(fullName) {
  const name = cleanText(fullName);
  if (!name) return "";

  const prefixes = [
    "dr.",
    "dr",
    "dra.",
    "dra",
    "sr.",
    "sr",
    "sra.",
    "sra",
    "mr.",
    "mr",
    "mrs.",
    "mrs",
    "ms.",
    "ms",
  ];
  const parts = name.split(" ").filter(Boolean);

  while (parts.length && prefixes.includes(parts[0].toLowerCase())) {
    parts.shift();
  }

  if (!parts.length) return "";
  return parts[0];
}

function firstNonEmptyText(selectors) {
  for (const sel of selectors) {
    const text = cleanText(document.querySelector(sel)?.innerText || "");
    if (text) return text;
  }
  return "";
}

function extractProfile() {
  const url = window.location.href;

  let name =
    cleanText(document.querySelector("h1")?.innerText) ||
    cleanText(
      document.querySelector('[data-anonymize="person-name"]')?.innerText,
    );

  if (!name) name = nameFromTitle();

  const first_name = extractFirstName(name);

  let headline =
    cleanText(document.querySelector("main .text-body-medium")?.innerText) ||
    cleanText(document.querySelector('[data-anonymize="headline"]')?.innerText);

  if (!headline) {
    const candidates = Array.from(
      document.querySelectorAll("main .text-body-medium"),
    )
      .map((el) => cleanText(el.innerText))
      .filter(Boolean);
    headline = candidates.find((t) => t.length > 10) || "";
  }

  const profile_location = firstNonEmptyText([
    '[data-anonymize="location"]',
    "main .pv-text-details__left-panel .text-body-small",
    "main .text-body-small.inline.t-black--light.break-words",
  ]);

  const about = firstNonEmptyText([
    'section[id*="about"] .display-flex.ph5.pv3',
    'section[id*="about"] span[aria-hidden="true"]',
    'section[id*="about"] .inline-show-more-text',
  ]);

  const recent_experience = firstNonEmptyText([
    'section[id*="experience"] li:first-child span[aria-hidden="true"]',
    'section[id*="experience"] li:first-child .t-14.t-normal',
  ]);

  const main = cleanText(document.querySelector("main")?.innerText || "");
  const truncatedMain = main.slice(0, 6000);
  const excerptFallback = sanitizeExcerpt(truncatedMain, 800);

  const profile = {
    url,
    name,
    first_name,
    headline,
    company: "",
    location: profile_location,
    about,
    recent_experience,
  };

  if (excerptFallback) {
    profile.excerpt_fallback = excerptFallback;
  }

  return profile;
}


function extractLinkedInCompanyIdFromUrl(url) {
  const value = String(url || "");
  const match = value.match(/^https:\/\/www\.linkedin\.com\/(company|school)\/[^/?#]+\/?/i);
  return match ? match[0].replace(/\/+$/, "/") : value.split(/[?#]/)[0];
}

function textAfterLabel(text, labels) {
  const source = String(text || "").replace(/\r/g, "");
  if (!source) return "";
  for (const label of labels) {
    const pattern = new RegExp(`${label}\\s*[:\\n]\\s*([^\\n|•]+)`, "i");
    const match = source.match(pattern);
    if (match?.[1]) return cleanText(match[1]);
  }
  return "";
}

function extractCompanyNumberFromText(text) {
  const source = cleanText(text);
  if (!source) return "";
  const patterns = [
    /(?:tamanho da empresa|company size)\s*[:\n]?\s*([^\n|•]{2,80}?(?:funcion[aá]rios|employees|employee))/i,
    /([^\n|•]{1,80}?(?:funcion[aá]rios|employees|employee))/i,
  ];
  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (match?.[1]) return cleanText(match[1]);
  }
  return "";
}

function extractCompanyItMembersFromText(text) {
  const source = cleanText(text);
  if (!source) return "";
  const patterns = [
    /([^\n|•]{1,80}?(?:profissionais|pessoas|members|employees)[^\n|•]{0,40}?(?:ti|it|technology|tecnologia))/i,
    /(?:ti|it|technology|tecnologia)[^\n|•]{0,40}?([0-9][0-9.,\s]*(?:\+| mil|k)?[^\n|•]{0,40}?(?:profissionais|pessoas|members|employees)?)/i,
  ];
  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (match?.[1]) return cleanText(match[1]);
  }
  return "";
}

function extractCompanyProfile() {
  const url = window.location.href;
  const linkedin_id = extractLinkedInCompanyIdFromUrl(url);
  const mainText = document.querySelector("main")?.innerText || "";
  // LinkedIn's newer company layout uses h2 inside pages.topCard.*.
  // Scope h2 to that card so ads and affiliated companies cannot supply the name.
  const name = firstNonEmptyText([
    'main [id^="pages.topCard."] h1',
    'main [id^="pages.topCard."] h2',
    'main [componentkey^="pages.topCard."] h1',
    'main [componentkey^="pages.topCard."] h2',
    "main h1",
    "h1",
  ]);

  const sector = firstNonEmptyText([
    '[data-test-org-about-company-module__industry]',
    '.org-top-card-summary-info-list__info-item',
  ]) || textAfterLabel(mainText, ["Setor", "Industry"]);

  const locationCandidate =
    textAfterLabel(mainText, ["Sede", "Headquarters", "Localidade", "Location"]) ||
    firstNonEmptyText([
      '[data-test-org-about-company-module__headquarters]',
      '.org-top-card-summary-info-list__info-item--location',
    ]);
  const isAudienceCount = (text) => /seguidores|followers|funcion[aá]rios|employees|conexões|connections/i.test(text);
  const locationSummary = Array.from(document.querySelectorAll('.org-top-card-summary-info-list__info-item'))
    .map((element) => cleanText(element.innerText))
    .find((text) => text !== sector && !isAudienceCount(text) && /^[^\d,]+,\s*[^\d,]+$/.test(text));
  const city = locationCandidate && !isAudienceCount(locationCandidate)
    ? locationCandidate
    : locationSummary || "";

  const company_page_excerpt = sanitizeExcerpt(mainText.slice(0, 6000), 1500);

  return {
    url: linkedin_id,
    linkedin_id,
    is_company_profile: true,
    company_name: name,
    employee_number: "",
    sector,
    city,
    it_members: "",
    company_page_excerpt,
  };
}

function isUiNoiseLine(text) {
  const t = cleanText(text).toLowerCase();
  if (!t) return true;
  const noise = [
    "arraste",
    "selecione seu arquivo",
    "anexar",
    "abrir teclado",
    "emoji",
    "emojis",
    "gif",
    "gifs",
    "pressione enter",
    "clique enviar",
    "abrir opções",
    "maximizar",
    "campo da mensagem",
    "enviar abrir",
    "ver perfil",
  ];
  if (noise.some((n) => t.includes(n))) return true;
  if (/^\S.+\s+\d{1,2}:\d{2}$/.test(cleanText(text))) return true;
  return false;
}

function getLinkedInChatRoot() {
  return document.querySelector('#interop-outlet')?.shadowRoot || null;
}

function chatMessageHeadings(root) {
  return Array.from(root.querySelectorAll('*')).filter(el =>
    /(enviou a seguinte mensagem|enviou as seguintes mensagens|sent the following messages?)/i.test(cleanText(el.textContent || '')));
}

// Additive context contract for the launcher. Missing history is never silently
// interpreted as empty. Markers identify read DOM nodes, not actions to execute.
function extractLinkedInChatContext(expectedUrls = []) {
  const visible = el => {
    const r=el.getBoundingClientRect(),style=getComputedStyle(el);
    return !!el.getClientRects().length && style.visibility!=='hidden' && style.opacity!=='0' &&
      r.width>0 && r.height>0 && r.bottom>0 && r.right>0 && r.top<innerHeight && r.left<innerWidth;
  };
  const key = value => {
    try { const u=new URL(value); if(!/^(www\.|br\.)?linkedin\.com$/i.test(u.hostname))return '';
      const m=u.pathname.match(/^\/in\/([^/]+)\/?$/);return m?decodeURIComponent(m[1]).normalize('NFC'):'';
    } catch { return ''; }
  };
  const recipientLinks = scope => {
    const header=scope.querySelector('.msg-overlay-bubble-header,header,[role="heading"],h2,h3');
    const isNew=/\b(Nova mensagem|New message)\b/i.test(cleanText(header?.textContent || ''));
    return [...new Set(Array.from(scope.querySelectorAll('a[href*="/in/"]')).filter(el=>visible(el) &&
      !el.closest('.msg-s-event-listitem,[data-event-urn],.msg-s-message-list,[role="log"]') &&
      (isNew || el.closest('.msg-overlay-bubble-header,header,.msg-conversation-card,.msg-conversation-card__row,.msg-connections-typeahead__recipient'))).map(el=>el.href))];
  };
  const roots = [document];
  const interop = getLinkedInChatRoot();
  if (interop) roots.unshift(interop);
  for (let i=0;i<roots.length;i++) {
    for (const el of roots[i].querySelectorAll('*')) {
      if (el.shadowRoot && !roots.includes(el.shadowRoot)) roots.push(el.shadowRoot);
    }
  }
  const find = selector => roots.flatMap(root => Array.from(root.querySelectorAll(selector)));
  for (const el of find('[data-lef-chat-root],[data-lef-chat-editor]')) {
    el.removeAttribute('data-lef-chat-root');el.removeAttribute('data-lef-chat-editor');
  }
  const editors = find('[contenteditable="true"],textarea').filter(el => visible(el) &&
    !el.closest('main') && (el.getRootNode()!==document || el.closest('.msg-overlay-conversation-bubble,[role="dialog"]')));
  const candidates=[];
  for (const editor of editors) {
    const scope=editor.closest('.msg-overlay-conversation-bubble,[role="dialog"]');
    if (scope && !candidates.some(c=>c.scope===scope)) candidates.push({scope,editor});
  }
  const diag={interopFound:!!interop,composerCount:editors.length,chatCount:candidates.length};
  diag.visibleDialogs=find('[role="dialog"]').filter(visible).map(el=>({tag:el.tagName,label:el.getAttribute('aria-label') || '',className:el.className})).slice(0,5);
  const fail = error => ({ok:false,error,diag});
  if (!editors.length && !candidates.length) return {...fail('No visible chat composer yet.'),state:'loading'};
  const usable = ({editor}) => {
    const r=editor.getBoundingClientRect();
    const x=(Math.max(0,r.left)+Math.min(innerWidth,r.right))/2;
    const y=(Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2;
    let hit=document.elementFromPoint(x,y);
    while(hit?.shadowRoot){const next=hit.shadowRoot.elementFromPoint(x,y);if(!next || next===hit)break;hit=next;}
    return !!hit && (editor===hit || editor.contains(hit));
  };
  const expected=new Set((Array.isArray(expectedUrls)?expectedUrls:[]).map(key).filter(Boolean));
  const matches=candidates.filter(c=>{
    const urls=recipientLinks(c.scope).map(key);
    return urls.length && urls.every(url=>url && expected.has(url));
  });
  diag.candidateRecipients=candidates.map(c=>recipientLinks(c.scope));
  // A single unknown alias can still be resolved by the launcher. Never choose
  // between multiple chats using active CSS, names, or document order.
  const accessible=matches.filter(usable);
  const selected=accessible.length===1?accessible[0]:matches.length===1?matches[0]:(!matches.length && candidates.length===1?candidates[0]:null);
  if(!selected) return fail('No unique chat for the selected recipient.');
  const {scope,editor}=selected;
  if(editors.filter(e=>scope.contains(e)).length!==1)return fail('Selected chat has multiple visible editors.');
  if(!usable(selected))return fail('Selected chat editor is covered by another element.');
  if (scope.querySelector('[role="progressbar"],.artdeco-loader') &&
      Array.from(scope.querySelectorAll('[role="progressbar"],.artdeco-loader')).some(visible)) return {...fail('Chat is still loading.'),state:'loading'};
  const headings=chatMessageHeadings(scope);
  const events=scope.querySelectorAll('.msg-s-event-listitem,[data-event-urn]');
  const history=scope.querySelector('.msg-s-message-list,[role="log"]');
  const header=scope.querySelector('.msg-overlay-bubble-header,header,[role="heading"],h2,h3');
  const isNew=/\b(Nova mensagem|New message)\b/i.test(cleanText(header?.textContent || ''));
  const profileLinks=Array.from(scope.querySelectorAll('a[href*="/in/"]')).filter(el => visible(el) &&
    !el.closest('.msg-s-event-listitem,[data-event-urn],.msg-s-message-list,[role="log"]') &&
    (isNew || el.closest('.msg-overlay-bubble-header,header,.msg-conversation-card,.msg-conversation-card__row,.msg-connections-typeahead__recipient')));
  const urls=[...new Set(profileLinks.map(el=>el.href))];
  const chips=Array.from(scope.querySelectorAll('.msg-connections-typeahead__recipient,.artdeco-pill')).filter(visible);
  const recipientCount=chips.filter(el=>!chips.some(other=>other!==el && other.contains(el))).length;
  Object.assign(diag,{recipientUrls:urls,recipientCount,newMessage:isNew,historyFound:!!history,messageHeadings:headings.length});
  if (!urls.length) return fail('Chat has no readable recipient profile link.');
  if (recipientCount>1) return fail('Multiple chat recipients.');
  const hasMessages=events.length>0 || headings.length>0;
  if (!hasMessages && !history && !(isNew && recipientCount===1)) return fail('Chat history could not be verified as empty.');
  scope.setAttribute('data-lef-chat-root','active');editor.setAttribute('data-lef-chat-editor','active');
  return {ok:true,recipient_urls:urls,history_state:hasMessages?'present':'empty',diag};
}

function extractChatHistoryFromInteropShadow() {
  const host = document.querySelector("#interop-outlet");
  const root = getLinkedInChatRoot();
  console.log("[LEF][chat] interop", {
    hostFound: !!host,
    shadowRootFound: !!root,
  });

  if (!root) {
    const err = new Error(
      "interop shadow root not found; open the message overlay first",
    );
    err.diag = { hostFound: !!host, shadowRootFound: !!root };
    throw err;
  }

  const headingCandidates = chatMessageHeadings(root);
  console.log("[LEF][chat] heading candidates", {
    count: headingCandidates.length,
  });
  if (!headingCandidates.length) {
    const err = new Error(
      "Message overlay not open or no messages rendered. Open the message box and try again.",
    );
    err.diag = { headingCount: 0 };
    throw err;
  }

  let threadRoot = null;
  let bestCount = -1;
  for (const heading of headingCandidates) {
    let node = heading;
    while (node && node !== root) {
      const count = node.querySelectorAll
        ? Array.from(node.querySelectorAll("*")).filter((el) =>
            /(enviou a seguinte mensagem|enviou as seguintes mensagens)/i.test(
              cleanText(el.textContent || ""),
            ),
          ).length
        : 0;
      if (count > bestCount) {
        bestCount = count;
        threadRoot = node;
      }
      node = node.parentElement;
    }
  }

  console.log("[LEF][chat] thread root", {
    found: !!threadRoot,
    tag: threadRoot?.tagName || "",
    className: threadRoot?.className || "",
    headingCountInRoot: bestCount,
  });
  if (!threadRoot) {
    const err = new Error("Could not locate message thread root in overlay.");
    err.diag = { headingCount: headingCandidates.length };
    throw err;
  }

  const profileName = cleanText(
    document.querySelector("main h1")?.innerText || "",
  ).toLowerCase();
  const seen = new Set();
  const messages = [];
  const headingsInRoot = headingCandidates.filter((h) =>
    threadRoot.contains(h),
  );

  for (const heading of headingsInRoot) {
    const headingText = cleanText(heading.textContent || "");
    const senderMatch = headingText.match(/^(.+?)\s+enviou/i);
    const sender = cleanText(senderMatch?.[1] || "");
    const tsMatch = headingText.match(/às\s+(\d{1,2}:\d{2})/i);
    const ts = cleanText(tsMatch?.[1] || "");
    const group =
      heading.closest("li,article,section,div") || heading.parentElement;
    if (!group) continue;

    let bestText = "";
    const candidates = Array.from(group.querySelectorAll("div,span,p")).map(
      (el) => cleanText(el.textContent || ""),
    );
    for (const txt of candidates) {
      if (!txt) continue;
      if (txt === headingText) continue;
      if (isUiNoiseLine(txt)) continue;
      if (txt.length > bestText.length) bestText = txt;
    }
    if (!bestText) continue;

    const key = `${sender}|${ts}|${bestText}`;
    if (seen.has(key)) continue;
    seen.add(key);

    let direction = "unknown";
    if (sender && profileName) {
      direction = sender.toLowerCase() === profileName ? "them" : "me";
    }

    messages.push({ text: bestText, direction, sender, ts });
  }

  const firstTs = messages[0]?.ts;
  const lastTs = messages[messages.length - 1]?.ts;
  if (firstTs && lastTs) {
    const toMinutes = (v) => {
      const [h, m] = v.split(":").map((n) => Number(n));
      return h * 60 + m;
    };
    if (toMinutes(firstTs) > toMinutes(lastTs)) {
      messages.reverse();
    }
  }

  console.log("[LEF][chat] extracted", {
    count: messages.length,
    sample: messages.slice(0, 3),
  });
  if (!messages.length) {
    const err = new Error(
      "Message overlay not open or no messages rendered. Open the message box and try again.",
    );
    err.diag = {
      headingCount: headingsInRoot.length,
      bodiesInRoot: threadRoot.querySelectorAll("*").length,
      rootClass: threadRoot.className || "",
      composerFound: !!root.querySelector("textarea, [contenteditable='true']"),
      url: window.location.href,
    };
    throw err;
  }

  return {
    messages,
    diag: {
      headingCount: headingsInRoot.length,
      rootClass: threadRoot.className || "",
      composerFound: !!root.querySelector("textarea, [contenteditable='true']"),
      url: window.location.href,
    },
  };
}

(function initLefWhatsappContentBridge() {
  const LEF_WA_OUTBOUND_TYPE = "LEF_WA_ACTIVE_CHAT_PHONE";
  const LEF_WA_REQUEST_TYPE = "LEF_WA_REQUEST_ACTIVE_CHAT";

  function isWhatsappWebPage() {
    return location.hostname === "web.whatsapp.com";
  }

  function normalizeWhatsappPhone(value) {
    return cleanText(value).replace(/\D+/g, "");
  }

  function getState() {
    const state = window.__LEF_WA_CONTENT_STATE__ || {
      bridgeRequested: false,
      lastPhone: "",
      lastPayload: null,
      pendingRequestId: 0,
      lastRequestId: 0,
      listenersInstalled: false,
    };
    window.__LEF_WA_CONTENT_STATE__ = state;
    return state;
  }

  function requestWhatsappActiveChat(reason = "request") {
    if (!isWhatsappWebPage()) return 0;
    const state = getState();
    const requestId = Date.now();
    state.pendingRequestId = requestId;
    window.postMessage(
      {
        type: LEF_WA_REQUEST_TYPE,
        source: "LEF_EXTENSION_CONTENT",
        reason,
        requestId,
      },
      "*",
    );
    return requestId;
  }

  function requestWhatsappBridgeInjection() {
    const state = getState();
    if (!isWhatsappWebPage() || state.bridgeRequested) return;
    state.bridgeRequested = true;

    chrome.runtime.sendMessage({ type: "INJECT_WHATSAPP_PAGE_BRIDGE" }, () => {
      void chrome.runtime.lastError;
    });
  }

  function handleWhatsappBridgeMessage(event) {
    if (event.source !== window) return;
    const data = event.data || {};
    if (data.source !== "LEF_WHATSAPP_PAGE_BRIDGE") return;

    if (data.type === "LEF_WA_BRIDGE_READY") {
      getState().bridgeReady = true;
      return;
    }

    if (data.type !== LEF_WA_OUTBOUND_TYPE) return;

    const state = getState();
    const phone = normalizeWhatsappPhone(data.phone);
    const extractReason = data.extractReason || data.extract_reason || "";
    const requestId = Number(data.requestId || state.pendingRequestId || 0);
    state.lastPayload = {
      phone,
      url: data.url || location.href,
      reason: data.reason || "bridge",
      extract_reason: extractReason,
      extractReason,
      titleText: cleanText(data.titleText || ""),
      historyChatId: cleanText(data.historyChatId || ""),
      extractPath: cleanText(data.extractPath || ""),
      requestId,
      receivedAt: Date.now(),
    };
    state.lastRequestId = requestId;

    if (!phone || phone === state.lastPhone) return;
    state.lastPhone = phone;

    chrome.runtime.sendMessage(
      {
        type: "WHATSAPP_ACTIVE_CHAT_CHANGED",
        payload: state.lastPayload,
      },
      () => {
        void chrome.runtime.lastError;
      },
    );
  }

  window.__LEF_WA_CONTENT_API__ = {
    requestActiveChat(reason = "api_request") {
      requestWhatsappBridgeInjection();
      return requestWhatsappActiveChat(reason);
    },
    getLastPayload() {
      return getState().lastPayload;
    },
  };

  const state = getState();
  if (!state.listenersInstalled) {
    state.listenersInstalled = true;
    window.addEventListener("message", handleWhatsappBridgeMessage);

    if (isWhatsappWebPage()) {
      requestWhatsappBridgeInjection();
    }
  } else if (isWhatsappWebPage()) {
    requestWhatsappBridgeInjection();
  }
})();

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "EXTRACT_PROFILE_CONTEXT") {
    try {
      const profile = extractProfile();
      if (msg.persistSnapshot !== false && profile.name) {
        const snapshot = typeof verifiedLinkedInRecipientUrn === "function"
          ? {...profile,linkedin_recipient_urn:verifiedLinkedInRecipientUrn()} : profile;
        chrome.runtime.sendMessage({type:"SAVE_PROFILE_SNAPSHOT",payload:{profile:snapshot}})
          .then(result => { if (!result?.ok) console.warn("[LEF] Profile snapshot was not saved."); })
          .catch(() => console.warn("[LEF] Profile snapshot was not saved."));
      }
      sendResponse({ ok: true, profile });
    } catch (e) {
      sendResponse({
        ok: false,
        error: {
          code: "EXTRACTION_FAILED",
          message: e instanceof Error ? e.message : String(e || "unknown"),
        },
      });
    }
    return true;
  }


  if (msg?.type === "EXTRACT_COMPANY_CONTEXT") {
    try {
      const company = extractCompanyProfile();
      sendResponse({ ok: true, company });
    } catch (e) {
      sendResponse({
        ok: false,
        error: {
          code: "COMPANY_EXTRACTION_FAILED",
          message: e instanceof Error ? e.message : String(e || "unknown"),
        },
      });
    }
    return true;
  }

  if (msg?.type === "EXTRACT_WHATSAPP_ACTIVE_CHAT") {
    const requestId =
      window.__LEF_WA_CONTENT_API__?.requestActiveChat("runtime_request") || 0;
    setTimeout(() => {
      const payload = window.__LEF_WA_CONTENT_API__?.getLastPayload?.() || null;
      const isFresh = Boolean(
        payload?.phone && requestId && payload.requestId === requestId,
      );
      sendResponse({
        ok: isFresh,
        phone: isFresh ? payload.phone : "",
        url: isFresh ? payload.url || location.href : location.href,
        payload: isFresh ? payload : null,
      });
    }, 350);
    return true;
  }

  if (msg?.type === 'EXTRACT_CHAT_CONTEXT') {
    try { sendResponse(extractLinkedInChatContext(msg.expected_urls || [])); }
    catch (e) { sendResponse({ok:false,error:e?.message || String(e)}); }
    return true;
  }

  if (msg?.type === "EXTRACT_CHAT_HISTORY") {
    console.log("[LEF][chat] handler entry", { href: location.href });
    try {
      const { messages, diag } = extractChatHistoryFromInteropShadow();
      sendResponse({ ok: true, messages, diag });
    } catch (e) {
      console.error(
        "[LEF][chat] handler exception",
        e?.message || String(e),
        e?.stack,
      );
      sendResponse({
        ok: false,
        error: e?.message || String(e || "unknown"),
        stack: e?.stack || "",
        diag: e?.diag || null,
      });
    }
    return true;
  }

  return false;
});
