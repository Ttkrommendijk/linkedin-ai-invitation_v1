"""Deliver an approved campaign draft through the signed-in LinkedIn session."""

import argparse
import json
import os
import re
import secrets
import sqlite3
import stat
from contextlib import closing, contextmanager
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import quote, urlsplit
from uuid import UUID

from playwright.sync_api import Error as BrowserError, TimeoutError as BrowserTimeout, sync_playwright

import linkedin_recovery as recovery
from linkedin_refresh import PROFILE, api, browser, canonical_key, recipient_on_page


ORIGIN = "https://www.linkedin.com"
GRAPHQL = "/voyager/api/voyagerMessagingGraphQL/graphql"
SEND = "/voyager/api/voyagerMessagingDashMessengerMessages?action=createMessage"
CONVERSATIONS_QUERY = "messengerConversations.63990ee9d2202d495e1dbbbbbc7b330c"
MESSAGES_QUERY = "messengerMessages.b88ffdf26effae7a346a4df9ee0e764c"
PROFILE_URN = re.compile(r"urn:li:fsd_profile:[A-Za-z0-9_-]{8,120}")
MESSAGE_URN = re.compile(r"urn:li:(?:msg_message|fsd_message):\S{1,500}")
CONVERSATION_URN = re.compile(r"urn:li:msg_conversation:\([^\s]{1,500}\)")
SESSION_FILE = PROFILE.parent / "campaign-linkedin-api-session.json"
SESSION_COOKIES = {"li_at", "JSESSIONID"}


class LinkedInError(RuntimeError):
    pass


def campaign(action, data=None):
    return api(action, data or {}, bridge="linkedin-dm")


def profile_urn(value):
    if not isinstance(value, str):
        raise LinkedInError("Unexpected LinkedIn profile reference")
    prefix = "urn:li:fsd_profile:"
    candidate = value if value.startswith("urn:") else prefix + value
    if not PROFILE_URN.fullmatch(candidate):
        raise LinkedInError("Unexpected LinkedIn profile reference")
    return candidate


class LinkedIn:
    def __init__(self, context):
        context.route("**/*", lambda route: route.continue_()
                      if route.request.method in {"GET", "HEAD"} else route.abort())
        self.page = context.pages[0] if context.pages else context.new_page()
        response = self.page.goto(ORIGIN + "/feed/", wait_until="domcontentloaded", timeout=15000)
        location = urlsplit(self.page.url)
        if reason := recovery.interruption(self.page.url):
            raise recovery.SignInRequired(reason)
        if not response or not response.ok or location.hostname != "www.linkedin.com" or not location.path.startswith("/feed/"):
            raise LinkedInError("LinkedIn sign-in required on the Linux campaign profile")
        self.authenticate(context.request, context.cookies(ORIGIN))

    def authenticate(self, transport, cookies):
        self.transport = transport
        self.cookies = [item for item in cookies if item["name"] in SESSION_COOKIES]
        cookies = {item["name"]: item["value"] for item in self.cookies}
        if not cookies.get("li_at") or not cookies.get("JSESSIONID"):
            raise LinkedInError("LinkedIn session is incomplete")
        self.headers = {"accept": "application/json", "csrf-token": cookies["JSESSIONID"].strip('"'),
                        "x-restli-protocol-version": "2.0.0"}
        mini = self.request("/voyager/api/me").get("miniProfile") or {}
        self.mailbox = profile_urn(mini.get("dashEntityUrn", ""))

    def request(self, path, body=None):
        options = {"headers": self.headers, "timeout": 12000, "max_redirects": 0}
        if body is None:
            response = self.transport.get(ORIGIN + path, **options)
        else:
            headers = {**self.headers, "content-type": "text/plain;charset=UTF-8", "origin": ORIGIN,
                       "referer": ORIGIN + "/messaging/compose/"}
            response = self.transport.post(ORIGIN + path, data=json.dumps(body), **{**options, "headers": headers})
        if not response.ok or "json" not in response.headers.get("content-type", "").lower():
            raise LinkedInError(f"Unexpected LinkedIn API response (HTTP {response.status})")
        value = response.json()
        if not isinstance(value, dict) or value.get("errors"):
            raise LinkedInError("LinkedIn API response contains errors")
        return value

    def recipient(self, url):
        key = canonical_key(url)
        if not key:
            raise LinkedInError("Invalid LinkedIn profile URL")
        response = self.page.goto(ORIGIN + "/in/" + key + "/", wait_until="domcontentloaded", timeout=15000)
        if not response or not response.ok or canonical_key(self.page.url) != key:
            raise LinkedInError("LinkedIn profile could not be verified")
        recipient = profile_urn(recipient_on_page(self.page, wait=True))
        if recipient == self.mailbox:
            raise LinkedInError("LinkedIn recipient does not resolve to one distinct account")
        return recipient

    def collection(self, query, variables, key):
        response = self.request(f"{GRAPHQL}?queryId={query}&variables={variables}")
        entries = ((response.get("data") or {}).get(key) or {}).get("elements")
        if not isinstance(entries, list) or not all(isinstance(entry, dict) for entry in entries):
            raise LinkedInError("LinkedIn did not return the expected collection")
        return entries

    def conversations(self, recipient):
        variables = f"(mailboxUrn:{quote(self.mailbox, safe='')},recipients:List({quote(recipient, safe='')}))"
        entries = self.collection(CONVERSATIONS_QUERY, variables, "messengerConversationsByRecipients")
        conversations = [entry.get("entityUrn", "") for entry in entries]
        if not all(CONVERSATION_URN.fullmatch(item) for item in conversations):
            raise LinkedInError("LinkedIn returned an unknown conversation reference")
        return conversations

    def messages(self, conversation):
        if not CONVERSATION_URN.fullmatch(conversation):
            raise LinkedInError("Invalid LinkedIn conversation reference")
        return self.collection(MESSAGES_QUERY, f"(conversationUrn:{quote(conversation, safe='')})",
                               "messengerMessagesBySyncToken")

    def send(self, origin_token, recipient, message):
        payload = {"message": {"body": {"attributes": [], "text": message}, "originToken": origin_token,
                               "renderContentUnions": []}, "mailboxUrn": self.mailbox,
                   "trackingId": secrets.token_bytes(16).decode("latin-1"),
                   "dedupeByClientGeneratedToken": False, "hostRecipientUrns": [recipient]}
        return self.request(SEND, payload).get("value") or {}


def open_journal():
    journal = sqlite3.connect(PROFILE.parent / "campaign-linkedin-dm.sqlite3")
    journal.row_factory = sqlite3.Row
    journal.execute("""create table if not exists send_attempt (
        touch text primary key, mailbox text not null, recipient text not null,
        conversation text, message text, delivered integer
    )""")
    return journal


def save_session(linkedin):
    temporary = None
    try:
        with NamedTemporaryFile(mode="w", dir=SESSION_FILE.parent, delete=False) as output:
            temporary = Path(output.name)
            json.dump({"mailbox": linkedin.mailbox, "cookies": linkedin.cookies}, output)
        os.replace(temporary, SESSION_FILE)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)

def prime_delivery_session(context):
    linkedin = LinkedIn.__new__(LinkedIn)
    try:
        linkedin.authenticate(context.request, context.cookies(ORIGIN))
        save_session(linkedin)
    except (BrowserError, OSError, LinkedInError):
        print("LinkedIn API session could not be cached.", flush=True)
        return False
    return True


def read_saved_session():
    try:
        with os.fdopen(os.open(SESSION_FILE, os.O_RDONLY | os.O_NOFOLLOW)) as source:
            info = os.fstat(source.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise LinkedInError("LinkedIn API session is not private")
            saved = json.load(source)
    except (OSError, ValueError, LinkedInError):
        return None
    return saved if isinstance(saved, dict) else None


@contextmanager
def direct_session():
    saved = read_saved_session()
    if saved is None:
        yield None
        return
    with sync_playwright() as driver:
        context = None
        linkedin = None
        try:
            context = driver.request.new_context(storage_state={"cookies": saved["cookies"], "origins": []})
            candidate = LinkedIn.__new__(LinkedIn)
            candidate.authenticate(context, saved["cookies"])
            if candidate.mailbox == saved["mailbox"]:
                linkedin = candidate
        except (BrowserError, KeyError, TypeError, ValueError, LinkedInError):
            pass
        try:
            yield linkedin
        finally:
            if context is not None:
                context.dispose()


def record_receipt(journal, touch, receipt, mailbox):
    message = receipt.get("entityUrn", "")
    conversation = receipt.get("conversationUrn", "")
    delivered = receipt.get("deliveredAt")
    if (not MESSAGE_URN.fullmatch(message) or not CONVERSATION_URN.fullmatch(conversation)
            or type(delivered) is not int or delivered <= 0 or receipt.get("originToken") != touch
            or receipt.get("senderUrn") != "urn:li:msg_messagingParticipant:" + mailbox):
        raise LinkedInError("LinkedIn send receipt could not be verified")
    with journal:
        journal.execute("update send_attempt set conversation=?,message=?,delivered=? where touch=?",
                        (conversation, message, delivered, touch))


def verify_delivery(linkedin, journal, attempt, job, evidence):
    if attempt["mailbox"] != linkedin.mailbox:
        raise LinkedInError("LinkedIn account changed since the campaign send attempt")
    touch = attempt["touch"]
    conversations = ([attempt["conversation"]] if attempt["conversation"]
                     else linkedin.conversations(attempt["recipient"]))
    matches = []
    for conversation in conversations:
        for entry in linkedin.messages(conversation):
            if (entry.get("originToken") == touch and (entry.get("sender") or {}).get("hostIdentityUrn") == linkedin.mailbox
                    and (entry.get("body") or {}).get("text") == evidence["body"]
                    and (entry.get("conversation") or {}).get("entityUrn") == conversation
                    and (not attempt["message"] or entry.get("entityUrn") == attempt["message"])):
                matches.append({**entry, "conversationUrn": conversation,
                                "senderUrn": "urn:li:msg_messagingParticipant:" + linkedin.mailbox})
    if len(matches) == 1:
        record_receipt(journal, touch, matches[0], linkedin.mailbox)
        return campaign("sent", {**evidence, "message_id": matches[0]["entityUrn"]}).get("recorded", False)
    campaign("defer", {"id": touch, "url": job["destination"]})
    return False


def deliver(linkedin, journal, job):
    touch = str(UUID(job["id"]))
    target = {"id": touch, "url": job["destination"]}
    if journal.execute("select 1 from send_attempt where touch=?", (touch,)).fetchone():
        campaign("defer", target)
        return
    try:
        if job.get("recipient_urn"):
            recipient = profile_urn(job["recipient_urn"])
        else:
            recipient = linkedin.recipient(job["destination"])
            if not campaign("recipient", {**target, "recipient_urn": recipient}).get("saved"):
                raise LinkedInError("LinkedIn recipient evidence could not be saved")
        if recipient == linkedin.mailbox:
            raise LinkedInError("The destination matches the sender account")
        existing = linkedin.conversations(recipient)
    except (BrowserTimeout, TimeoutError, LinkedInError) as error:
        campaign("defer", target)
        print(f"LinkedIn recipient verification deferred: {type(error).__name__}", flush=True)
        return
    if existing:
        campaign("skip", target)
        return
    evidence = {**target, "body": job["body"], "recipient_urn": recipient}
    if not campaign("claim", evidence).get("claimed") or not campaign("verify", evidence).get("verified"):
        return
    # Persist intent before submitting. A timeout or restart can only trigger readback.
    with journal:
        journal.execute("insert into send_attempt(touch,mailbox,recipient) values (?,?,?)",
                        (touch, linkedin.mailbox, recipient))
    receipt = linkedin.send(touch, recipient, job["body"])
    record_receipt(journal, touch, receipt, linkedin.mailbox)
    attempt = journal.execute("select * from send_attempt where touch=?", (touch,)).fetchone()
    if verify_delivery(linkedin, journal, attempt, job, evidence):
        print("LinkedIn campaign delivery verified", flush=True)


def monitor(linkedin, journal, job):
    target = {"id": job["id"], "url": job["destination"]}
    attempt = journal.execute("select * from send_attempt where touch=?", (job["id"],)).fetchone()
    if not attempt:
        return campaign("defer", target)
    if job.get("verify_body") is not None:
        return verify_delivery(linkedin, journal, attempt, job, {**target, "body": job["verify_body"]})
    if attempt["mailbox"] != linkedin.mailbox or not attempt["conversation"] or attempt["message"] != job["provider_id"]:
        raise LinkedInError("LinkedIn reply monitor could not verify the saved receipt")
    replies = []
    for entry in linkedin.messages(attempt["conversation"]):
        received = entry.get("deliveredAt")
        body = (entry.get("body") or {}).get("text") or ""
        message = entry.get("entityUrn", "")
        if (type(received) is int and received > attempt["delivered"] and body.strip()
                and (entry.get("sender") or {}).get("hostIdentityUrn") == attempt["recipient"]
                and (entry.get("conversation") or {}).get("entityUrn") == attempt["conversation"]
                and MESSAGE_URN.fullmatch(message)):
            replies.append({"id": message, "body": body[:4000]})
    if not replies:
        return campaign("defer", target)
    for start in range(0, len(replies), 20):
        campaign("replies", {**target, "anchor": attempt["message"], "messages": replies[start:start + 20]})


def process_jobs(linkedin, journal, queue, monitoring):
    if monitoring:
        monitor(linkedin, journal, monitoring[0])
    if queue:
        deliver(linkedin, journal, queue[0])


def run():
    if recovery.held():
        return
    queue = campaign("queue")
    monitoring = campaign("monitor")
    if not queue and not monitoring:
        return
    with closing(open_journal()) as journal:
        if not queue or queue[0].get("recipient_urn"):
            with direct_session() as linkedin:
                if linkedin is not None:
                    process_jobs(linkedin, journal, queue, monitoring)
                    return
        try:
            with browser(load_extension=False) as context:
                linkedin = LinkedIn(context)
                try:
                    save_session(linkedin)
                except OSError:
                    print("LinkedIn API session could not be cached.", flush=True)
                process_jobs(linkedin, journal, queue, monitoring)
        except recovery.SignInRequired as error:
            recovery.request_recovery(error.reason)
            if not recovery.held():
                raise


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("--check-profile", help="Verify a recipient and check for conversation history without sending")
    args = parser.parse_args()
    try:
        if args.check_profile:
            with browser(load_extension=False) as context:
                linkedin = LinkedIn(context)
                recipient = linkedin.recipient(args.check_profile)
                print(json.dumps({"recipient_verified": True, "existing_conversations": len(linkedin.conversations(recipient))}))
        else:
            run()
    except (LinkedInError, recovery.SignInRequired) as error:
        print(f"LinkedIn campaign connector: {error}", flush=True)
        raise SystemExit(1) from None
    except Exception as error:
        print(f"LinkedIn campaign connector failed: {type(error).__name__}", flush=True)
        raise SystemExit(1) from None
