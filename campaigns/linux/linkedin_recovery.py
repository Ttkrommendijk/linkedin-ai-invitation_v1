"""Recover the existing Linux LinkedIn login once per confirmed sign-in incident."""

import argparse
import getpass
import json
import os
import re
import subprocess
import sys
import warnings
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from playwright.sync_api import Error as BrowserError

ORIGIN = "https://www.linkedin.com"
CREDENTIAL_NAME = "linkedin-login"
CREDENTIAL_FILE = Path.home() / ".local/share/lef-profile/credentials/linkedin-login.cred"
HOLD = Path.home() / "projects/.lef-runtime/state/campaign-linkedin-recovery"
LOGIN_PATHS = {"/login", "/uas/login"}
FORM_ACTIONS = {ORIGIN + "/checkpoint/lg/login-submit", ORIGIN + "/uas/login-submit"}


class SignInRequired(RuntimeError):
    def __init__(self, reason):
        super().__init__("LinkedIn sign-in is required")
        self.reason = reason


def linkedin_path(url):
    location = urlsplit(url)
    if location.scheme == "https" and location.netloc == "www.linkedin.com":
        return location.path.rstrip("/")
    return ""


def interruption(url):
    path = linkedin_path(url)
    if path in LOGIN_PATHS or path == "/authwall":
        return "sign-in"
    if path in {"/checkpoint", "/challenge"} or path.startswith(("/checkpoint/", "/challenge/")):
        return "verification"
    return None


def on_feed(url):
    path = linkedin_path(url)
    return path == "/feed" or path.startswith("/feed/")


def held():
    return CREDENTIAL_FILE.is_file() and HOLD.exists()


def request_recovery(reason):
    if not CREDENTIAL_FILE.is_file() or reason not in {"sign-in", "verification"}:
        return
    try:
        with HOLD.open("x", encoding="ascii") as incident:
            incident.write(reason)
    except FileExistsError:
        return
    try:
        subprocess.run(["systemctl", "--user", "start", "--no-block", "lef-linkedin-recovery.service"],
                       check=True, timeout=5, capture_output=True)
    except (OSError, subprocess.SubprocessError):
        print("LinkedIn needs manual sign-in. The recovery service could not start.", flush=True)


def clear_hold():
    HOLD.unlink(missing_ok=True)


def sign_in(page, credentials):
    response = page.goto(ORIGIN + "/login", wait_until="domcontentloaded", timeout=15000)
    if not response or not response.ok:
        return False
    if on_feed(page.url):
        return True
    if linkedin_path(page.url) not in LOGIN_PATHS:
        return False
    username = page.locator('input#username:visible, input[autocomplete="username"]:visible')
    password = page.locator('input#password[type=password]:visible, input[type=password][autocomplete="current-password"]:visible')
    password.wait_for(state="visible", timeout=5000)
    form = page.locator("form").filter(has=password)
    if form.count() == 1:
        submit = form.locator("button[type=submit]:visible")
        actual = submit.evaluate("""button => ({
            action: button.hasAttribute('formaction') ? button.formAction : button.form.action,
            method: button.hasAttribute('formmethod') ? button.formMethod : button.form.method
        })""", timeout=5000)
        if actual["method"].lower() != "post" or actual["action"] not in FORM_ACTIONS:
            return False
    elif form.count() == 0:
        submit = page.get_by_role("button", name=re.compile(r"^(Sign in|Entrar)$", re.I))
    else:
        return False
    if linkedin_path(page.url) not in LOGIN_PATHS or any(field.count() != 1 for field in (username, password, submit)):
        return False
    username.fill(credentials["username"], timeout=5000)
    password.fill(credentials["password"], timeout=5000)
    submit.click(timeout=5000)
    page.wait_for_url(lambda url: on_feed(url) or interruption(url) == "verification",
                      wait_until="domcontentloaded", timeout=15000)
    return on_feed(page.url)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, newurl):
        return None


def needs_attention(credentials):
    print("LinkedIn needs manual sign-in. LinkedIn work is held.", flush=True)
    webhook = credentials.get("teams_webhook")
    if not webhook:
        return
    card = {"type": "message", "attachments": [{
        "contentType": "application/vnd.microsoft.card.adaptive",
        "content": {"type": "AdaptiveCard", "version": "1.2", "body": [
            {"type": "TextBlock", "text": "LinkedIn needs sign-in", "weight": "Bolder"},
            {"type": "TextBlock", "text": "Open the LEF desktop and complete LinkedIn sign-in. "
             "LinkedIn campaign work is on hold.", "wrap": True},
        ]},
    }]}
    try:
        request = Request(webhook, data=json.dumps(card).encode(), headers={"Content-Type": "application/json"})
        with build_opener(NoRedirect()).open(request, timeout=8):
            print("LinkedIn recovery alert accepted by Teams workflow.", flush=True)
    except (OSError, ValueError):
        print("LinkedIn recovery alert could not reach Teams.", flush=True)


def recover():
    from linkedin_dm import LinkedIn, LinkedInError, save_session
    from linkedin_refresh import browser

    if not held():
        return
    incident = HOLD.read_text(encoding="ascii")
    if incident not in {"sign-in", "verification"}:
        return
    # Keep the hold after an error or restart. A verified manual sign-in clears it.
    HOLD.write_text("handled", encoding="ascii")
    credential_directory = Path(os.environ["CREDENTIALS_DIRECTORY"])
    credentials = json.loads((credential_directory / CREDENTIAL_NAME).read_text(encoding="utf-8"))
    if incident == "verification":
        needs_attention(credentials)
        return
    try:
        with browser(load_extension=False) as context:
            page = context.pages[0] if context.pages else context.new_page()
            signed_in = sign_in(page, credentials)
        if signed_in:
            with browser(load_extension=False) as context:
                linkedin = LinkedIn(context)
                if linkedin.mailbox == credentials["mailbox"]:
                    save_session(linkedin)
                    clear_hold()
                    print("LinkedIn session restored and verified after a browser restart.", flush=True)
                    return
    except (BrowserError, OSError, LinkedInError, SignInRequired):
        pass
    needs_attention(credentials)


def configure():
    from linkedin_dm import LinkedIn, LinkedInError, profile_urn, read_saved_session
    from linkedin_refresh import browser

    if not sys.stdin.isatty():
        raise RuntimeError("Use a private interactive Ubuntu terminal.")
    try:
        mailbox = profile_urn((read_saved_session() or {}).get("mailbox"))
    except LinkedInError:
        try:
            with browser(load_extension=False) as context:
                mailbox = LinkedIn(context).mailbox
        except (BrowserError, LinkedInError, SignInRequired):
            raise RuntimeError("Sign into the existing Linux LinkedIn account once before enrolling credentials.") from None
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        username = getpass.getpass("LinkedIn email or username: ").strip()
        password = getpass.getpass("LinkedIn password: ")
        webhook = getpass.getpass("Teams Workflow URL (optional, press Enter to skip): ").strip()
    if not username or not password:
        raise RuntimeError("Enter both the LinkedIn username and password.")
    if webhook:
        address = urlsplit(webhook)
        if address.scheme != "https" or not address.hostname or address.username or address.fragment:
            raise RuntimeError("Use an HTTPS Teams Workflow URL.")
    payload = json.dumps({"username": username, "password": password, "mailbox": mailbox, "teams_webhook": webhook})
    encrypted = subprocess.run(["systemd-creds", "--user", "--name=" + CREDENTIAL_NAME, "encrypt", "-", "-"],
                               input=payload.encode(), capture_output=True, check=True, timeout=15).stdout
    CREDENTIAL_FILE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=CREDENTIAL_FILE.parent, delete=False) as pending:
        temporary = Path(pending.name)
        try:
            pending.write(encrypted)
            pending.flush()
            os.fsync(pending.fileno())
            os.replace(temporary, CREDENTIAL_FILE)
        finally:
            temporary.unlink(missing_ok=True)
    print("Ubuntu LinkedIn recovery credentials saved.", flush=True)


if __name__ == "__main__":
    # The browser workers import this module while a recovery command is running.
    sys.modules["linkedin_recovery"] = sys.modules[__name__]
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("configure", "recover"))
    args = parser.parse_args()
    try:
        (configure if args.action == "configure" else recover)()
    except RuntimeError as error:
        if args.action == "configure" and type(error) is RuntimeError:
            print(str(error), file=sys.stderr)
        else:
            print("LinkedIn recovery needs operator attention.", file=sys.stderr)
        raise SystemExit(1) from None
    except Exception as error:
        print(f"LinkedIn recovery could not finish ({type(error).__name__}).", file=sys.stderr)
        raise SystemExit(1) from None
