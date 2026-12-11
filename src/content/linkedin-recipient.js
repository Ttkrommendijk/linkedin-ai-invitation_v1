function verifiedLinkedInRecipientUrn() {
  const visible = node => node.getClientRects().length > 0;
  const title = document.title.split("|")[0].replace(/^\(\d+\)\s*/, "").trim();
  const headings = [...document.querySelectorAll("main h1, main h2")].filter(visible);
  const heading = headings.find(node => node.innerText.trim() === title);
  const section = heading?.closest("section, article");
  const recipients = new Set();
  const urn = value => {
    if (!value) return "";
    const normalized = value.startsWith("urn:") ? value : "urn:li:fsd_profile:" + value;
    return /^urn:li:fsd_profile:[A-Za-z0-9_-]{8,120}$/.test(normalized) ? normalized : "";
  };
  for (let box = heading; box && box.tagName !== "MAIN"; box = box.parentElement) {
    if (headings.some(node => node !== heading && box.contains(node))) break;
    const links = [...box.querySelectorAll('a[href*="/messaging/compose"]')].filter(visible);
    for (const link of links) {
      const url = new URL(link.href);
      if (url.origin !== "https://www.linkedin.com" || !/^\/messaging\/compose\/?$/.test(url.pathname)) return "";
      const profile = url.searchParams.getAll("profileUrn");
      const recipient = url.searchParams.getAll("recipient");
      const id = urn(profile[0]);
      if (!id || profile.length !== 1 || recipient.length !== 1 || id !== urn(recipient[0])) return "";
      recipients.add(id);
    }
    if (links.length || box === section) break;
  }
  return recipients.size === 1 ? [...recipients][0] : "";
}
