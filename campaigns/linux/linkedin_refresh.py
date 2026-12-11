"""One LinkedIn profile per Chromium lifetime. Run from a systemd oneshot timer."""
import argparse
import fcntl
import json
import os
import re
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from playwright.sync_api import TimeoutError as BrowserTimeout, sync_playwright

import linkedin_recovery as recovery

RUNTIME = Path.home() / "projects/.lef-runtime"
PROFILE = RUNTIME / "state/campaign-linkedin"
EXTENSION = RUNTIME / "current/extension"

def recipient_on_page(page, *, wait=False):
    path = Path(__file__).with_name("linkedin-recipient.js")
    if not path.exists():
        repo_path = Path(__file__).resolve().parents[2] / "src/content/linkedin-recipient.js"
        path = repo_path if repo_path.exists() else EXTENSION / "src/content/linkedin-recipient.js"
    check = "() => {\n" + path.read_text(encoding="utf-8") + "\nreturn verifiedLinkedInRecipientUrn();\n}"
    return page.wait_for_function(check, timeout=8000).json_value() if wait else page.evaluate(check)


def canonical_key(url):
    parsed = urlsplit(url)
    match = re.fullmatch(r"/in/((?:[a-z0-9_-]|%[0-9a-f]{2})+)/?", parsed.path, re.I | re.ASCII)
    if parsed.scheme == "https" and parsed.netloc in {"www.linkedin.com", "br.linkedin.com", "linkedin.com"} and match:
        return match[1].lower()
    return None


@contextmanager
def browser(headless=True, *, load_extension=True):
    os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", str(RUNTIME / "current/browsers"))
    os.environ.setdefault("PLAYWRIGHT_HOST_PLATFORM_OVERRIDE", "ubuntu24.04-x64")
    args = [f"--disable-extensions-except={EXTENSION}", f"--load-extension={EXTENSION}"] if load_extension else []
    with (PROFILE.parent / "campaign-linkedin.lock").open("a") as lock, sync_playwright() as pw:
        fcntl.flock(lock, fcntl.LOCK_EX)
        ctx = pw.chromium.launch_persistent_context(str(PROFILE), channel="chromium", headless=headless,
            env={k: v for k, v in os.environ.items()
                 if k not in {"BRIDGE_TOKEN", "CAMPAIGN_ORIGIN", "CREDENTIALS_DIRECTORY"}},
            args=args, service_workers="allow" if load_extension else "block")
        try:
            yield ctx
        finally:
            ctx.close()


def extract(url):
    key = canonical_key(url)
    if not key:
        raise ValueError("Invalid LinkedIn profile URL")
    with browser() as ctx:
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        page.route("**/*", lambda route: route.abort() if route.request.resource_type in
                   {"image", "font", "media"} else route.fallback())
        page.goto(url, wait_until="domcontentloaded", timeout=25000)
        if canonical_key(page.url) != key:
            if reason := recovery.interruption(page.url):
                raise recovery.SignInRequired(reason)
            raise ValueError("LinkedIn sign-in or profile redirect")
        heading = page.wait_for_function("""() => {
          const visible = e => e.getClientRects().length && e.innerText.trim();
          const legacy = [...document.querySelectorAll('main h1, main [data-anonymize=person-name]')].find(visible);
          if (legacy) return {name: legacy.innerText.trim()};
          const title = document.title.split('|')[0].replace(/^\\(\\d+\\)\\s*/, '').trim();
          const name = [...document.querySelectorAll('main h2')].find(e => visible(e) && e.innerText.trim() === title);
          if (!name) return false;
          // The modern profile header puts the professional headline after the name/badge group.
          // Ignore pronouns and connection badges and require the headline to appear in the compact header too.
          for (let node = name; node && node.tagName !== 'MAIN'; node = node.parentElement) {
            const sibling = node.nextElementSibling;
            const text = sibling?.innerText?.trim();
            if (sibling?.tagName === 'P' && text?.length >= 5 && !text.includes('\\n') &&
                !/^(?:he\\/|she\\/|they\\/|ele\\/|ela\\/|[•·])/i.test(text) &&
                document.body.innerText.split('\\n').filter(s => s.trim() === text).length >= 2)
              return {name:title, headline:text, modern:true};
          }
          return {name:title, modern:true};
        }""", timeout=12000).json_value()
        if heading.get("modern"):
            result = {"ok":True, "profile":{"url":page.url,"name":heading["name"],"first_name":heading["name"].split()[0]}}
        else:
            worker = next(iter(ctx.service_workers), None) or ctx.wait_for_event("serviceworker", timeout=5000)
            result = worker.evaluate("""async url => {
          const tab = (await chrome.tabs.query({})).find(t => t.url === url);
          if (!tab) throw Error("Profile tab closed");
          return Promise.race([chrome.tabs.sendMessage(tab.id,{type:"EXTRACT_PROFILE_CONTEXT",persistSnapshot:false}),
            new Promise((_,reject)=>setTimeout(()=>reject(Error("Profile extraction timeout")),6000))]);
        }""", page.url)
        profile = result.get("profile") if result and result.get("ok") else None
        if not profile or canonical_key(profile.get("url", "")) != key:
            raise ValueError("Profile extraction failed")
        profile["name"] = heading["name"]
        if heading.get("modern"):
            # This layout includes recommended people's profiles in the main element.
            profile.pop("excerpt_fallback", None)
        if heading.get("headline") and not profile.get("headline"):
            profile["headline"] = heading["headline"]
        try:
            profile["linkedin_recipient_urn"] = recipient_on_page(page, wait=True)
        except BrowserTimeout:
            profile["linkedin_recipient_urn"] = ""
        from linkedin_dm import prime_delivery_session
        prime_delivery_session(ctx)
        activity = page.get_by_role("heading", name=re.compile(r"^(Atividades?|Activity)$", re.I)).first
        try:
            activity.scroll_into_view_if_needed(timeout=9000)
            page.locator('main a[href*="/feed/update/urn:li:activity:"]').first.wait_for(state="attached", timeout=5000)
        except Exception:
            return profile
        if activity.count():
            page.wait_for_timeout(800)
            profile["recent_activity"] = activity.evaluate("""(heading, key) => {
              const section = heading.closest('main');
              if (!section) return [];
              const posts = new Map();
              for (const link of section.querySelectorAll('a[href*="/feed/update/urn:li:activity:"]')) {
                const match = link.pathname.match(/^\\/feed\\/update\\/urn:li:activity:(\\d{15,20})\\/?$/);
                if (!match || link.hostname !== 'www.linkedin.com') continue;
                const time = Number(BigInt(match[1]) >> 22n);
                if (time > Date.now() || Date.now()-time > 90*86400000) continue;
                const card = link.closest('li,article') || link.parentElement;
                const author = card.querySelector('a[href*="/in/"]');
                if (author?.pathname.replace(/\\/$/,'').toLowerCase() !== '/in/'+key) continue;
                if (card.innerText.trim().split('\\n')[0].trim() !== document.title.split('|')[0].replace(/^\\(\\d+\\)\\s*/, '').trim()) continue;
                const body = link.innerText.trim();
                if (body.length < 40 || posts.has(match[1])) continue;
                posts.set(match[1],{date:new Date(time).toISOString().slice(0,10),url:link.origin+link.pathname,text:body.slice(0,950)});
              }
              return [...posts.values()].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,3);
            }""",key)
        return profile


def api(action, data, *, bridge="profile"):
    origin = os.environ["CAMPAIGN_ORIGIN"].rstrip("/")
    if urlsplit(origin).scheme != "https":
        raise ValueError("Expected HTTPS campaign origin")
    req = Request(origin + "/bridge/" + bridge + "/" + action, data=json.dumps(data).encode(),
                  headers={"Authorization": "Bearer " + os.environ["BRIDGE_TOKEN"], "Content-Type": "application/json"})
    with urlopen(req, timeout=8) as response:
        return json.load(response)


def run():
    if recovery.held():
        return
    job = api("claim", {})
    if not job.get("id"):
        return
    result = {"id": job["id"]}
    sign_in = None
    try:
        result["profile"] = extract(job["url"])
    except recovery.SignInRequired as error:
        sign_in = error.reason
        print("LinkedIn profile refresh requires sign-in.", flush=True)
    except Exception as error:
        print("Profile unavailable:", type(error).__name__, flush=True)
    try:
        api("result", result)
    finally:
        if sign_in:
            recovery.request_recovery(sign_in)


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("--sign-in", action="store_true")
    if parser.parse_args().sign_in:
        with browser(headless=False) as ctx:
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            page.goto("https://www.linkedin.com/login", wait_until="domcontentloaded")
            page.wait_for_url(recovery.on_feed, timeout=600000)
            if recovery.HOLD.exists():
                from linkedin_dm import prime_delivery_session
                if not prime_delivery_session(ctx):
                    raise recovery.SignInRequired("verification")
                recovery.clear_hold()
    else:
        run()
