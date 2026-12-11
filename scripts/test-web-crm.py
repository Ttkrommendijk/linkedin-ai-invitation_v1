"""Verify responsive record lists and CRM actions with isolated browser fixtures."""
import json
import os
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", str(root / ".launcher-browsers"))
company = {"company_id": "c1", "company_name": "Studio Ara", "sector": "Design", "linked_person_count": 1}
person = {"id": "00000000-0000-4000-8000-000000000001", "name": "Ana Silva", "full_name": "Ana Silva", "company": "Studio Ara",
          "url": "https://www.linkedin.com/in/anas/", "linkedin_url": "https://www.linkedin.com/in/anas/",
          "company_id": "c1", "email": "ana@example.test", "phone": "+5511999991111", "headline": "Director"}
history, memberships = [], []
manual_requests = []
scheduled_messages = []
exclusions = {}
prompts = []
campaigns = [{"campaign_id": "a1", "campaign_name": "November"}, {"campaign_id": "a3", "campaign_name": "Partners"}]

person["person_id"] = person["id"]
manual_person = {}
overview_people = [person]
captured_companies = {}
captured_deals = []
additional_companies = []
unlinked_person = {"id": "00000000-0000-4000-8000-000000000003", "full_name": "Rita Fixture", "company_id": None}
linked_company_url = "https://www.linkedin.com/company/fixture-company/"

def mock(route):
    req = route.request.post_data_json
    table = req.get("resource")
    data = {"userId": "00000000-0000-4000-8000-000000000002"}
    content_range = "0-0/1"
    if req.get("action") == "lookup-profile":
        data = {"matches":[person] if req["url"] == person["url"] else []}
    elif req.get("action") == "capture-profile":
        expected = {"https://www.linkedin.com/in/new/":"@new", "https://www.linkedin.com/in/lu/":"Lu Silva"}
        assert req["name"] == expected[req["url"]] and req["confirmed"] is True
        assert set(req) == {"action","url","name","confirmed"}
        data = {"created":True}
    elif req.get("action") == "lookup-company-profile":
        data = {"company": captured_companies.get(req["url"])}
    elif req.get("action") in ("capture-company-profile", "create-company"):
        assert req["confirmed"] is True
        key = req.get("url") or req["name"]
        created = key not in captured_companies
        if created:
            assert req["name"] == ("Fixture Company" if req.get("url") else "Manual Company")
            captured_companies[key] = {"company_id": f"fixture-{len(captured_companies)}",
                                       "company_name": req["name"], "linkedin_id": req.get("url")}
        saved = captured_companies[key]
        if req.get("personId"):
            assert req["personId"] == unlinked_person["id"]
            unlinked_person.update(company_id=saved["company_id"], company=saved["company_name"])
        data = {"company": saved, "created": created}
    elif req.get("action") == "manual-whatsapp":
        job = req["request"]
        if job.get("action") == "senders":
            data = {"company":"+5511000000001","personal":{"phone":"+5511000000002","online":True}}
        elif job.get("action") == "person-history":
            data = {"messages":scheduled_messages}
        elif job.get("action") == "list-communications":
            data = {"messages":[{"full_name":"Ana Silva","company":"Studio Ara","channel":"whatsapp","body":"Scheduled fixture","scheduled_at":"2031-07-01T12:00:00Z"},
                                {"full_name":"Ana Silva","company":"Studio Ara","channel":"email","campaign":"HDI","subject":"Campaign subject","body":"Campaign fixture","preview":True,"scheduled_at":"2031-07-01T13:00:00Z"}]}
        elif job.get("scheduledAt"):
            assert job["confirmed"] and job["body"]=="Scheduled fixture"
            assert job["sender"]=="company" and job["senderPhone"]=="+5511000000001"
            scheduled_messages.append({"id":job["id"],"state":"scheduled","body":job["body"],"scheduled_at":job["scheduledAt"],"sent":None})
            data = {"state":"scheduled","scheduledAt":job["scheduledAt"]}
        else:
            assert job["person"] == person["id"] and job["phone"] == "+5511999991111"
            assert job["body"] == "Olá & hello"
            if not manual_requests:
                assert job["confirmed"]
                manual_requests.append(job["id"])
                data = {"state":"queued"}
            else:
                assert job["confirmed"] is False and manual_requests == [job["id"]]
                data = {"state":"sent"}
    elif req.get("action") == "lusha-settings":
        data = {"revision":"test-revision"}
    elif req.get("action") == "lusha-crm":
        if req["name"] == "update_contact":
            assert req["args"]["confirmed"] and req["args"]["contact_id"] == person["id"]
            for field in ["email", "phone"]:
                if field in req["args"]:
                    person[field] = req["args"][field]
        data = {"contact":person, "company":company}
    elif req.get("action") == "lusha-provider":
        if req["operation"] == "search" and req["body"]["contacts"][0].get("linkedinUrl") == "https://www.linkedin.com/in/lu/":
            identifier = req["body"]["contacts"][0]
            data = {"results":[{"id":"fixture","clientReferenceId":identifier["clientReferenceId"],
                                "firstName":"Lu","lastName":"Silva","socialLinks":{"linkedin":identifier["linkedinUrl"]}}]}
        elif req["operation"] == "search":
            data = {"results":[{"id":"fixture","clientReferenceId":person["id"],"fullName":"Ana Silva","canReveal":[{"field":"phones","credits":5},{"field":"emails","credits":1}]}]}
        else:
            assert req["body"]["reveal"] in (["phones"],["emails"])
            data = {"results":[{"id":"fixture","phones":[{"number":"+5511999991111","type":"mobile"}],
                                "emails":[{"email":"verified@example.test","type":"work"}]}]}
    elif req.get("action") == "generate":
        assert req["instructions"] == "Draft a follow-up."
        data = {"text":"Test draft"}
    elif table == "linkedin_profile_snapshots":
        assert "profile_key=eq.anas" in req["query"]
        data = [{"profile":{"about":"Synthetic saved biography"},"scraped_at":"2026-11-26T12:00:00Z"}]
    elif table == "rpc/crm_create_manual_person":
        body = req["body"]
        assert body["p_phone"] == "+55 11 98484-6005"
        manual_person.update(id=body["p_id"], full_name=body["p_name"], linkedin_url=None)
        data = {"id":manual_person["id"]}
    elif table == "rpc/crm_attach_person_profile":
        body = req["body"]
        assert body == {"p_id":manual_person["id"],"p_url":"https://www.linkedin.com/in/manual-test/"}
        manual_person["linkedin_url"] = body["p_url"]
        data = {"id":manual_person["id"]}
    elif table == "linkedin_invitations" and manual_person and manual_person["id"] in req.get("query",""):
        data = [manual_person]
    elif table == "linkedin_invitations" and unlinked_person["id"] in req.get("query",""):
        data = [unlinked_person]
    elif table == "company" and any(row["company_id"] in req.get("query","") for row in captured_companies.values()):
        data = [row for row in captured_companies.values() if row["company_id"] in req["query"]]
    elif table == "deal" and req.get("method") == "POST":
        body = req["body"]
        assert body["company_id"] == unlinked_person["company_id"]
        data = [dict(body, deal_id="fixture-deal")]
        captured_deals.extend(data)
    elif table == "deal":
        data = [row for row in captured_deals if row["company_id"] in req.get("query","")]
    elif table == "rpc/crm_person_journeys":
        data = {"subject":"Preview subject","body":"Campaign fixture body"} if req["body"].get("p_touch") else [
            {"name":"HDI preview","state":"active","active":True,"authorized":False,"touch":"fixture",
             "channel":"email","due":"2026-11-27T12:00:00Z"}]
    elif table == "rpc/crm_automatic_outreach":
        body = req["body"]
        if body["p_enabled"] is not None:
            exclusions[body["p_person"]] = not body["p_enabled"]
        data = {"person_id":body["p_person"], "enabled":not exclusions.get(body["p_person"],False), "locked":False}
    elif table == "linkedin_invitations" and req.get("method") == "PATCH":
        person.update(req["body"])
        data = [{"id":person["id"]}]
    elif req.get("method") == "POST":
        row = req["body"][0]
        if table == "prompt":
            data = [dict(row, prompt_id="prompt1")]
            prompts.extend(data)
        elif table == "note":
            data = [dict(row, note_id="n1")]
            history.extend(data)
        elif table == "campaign":
            data = [dict(row, campaign_id="a2")]
            campaigns.extend(data)
        elif table == "person_campaign":
            memberships.append(row)
            data = []
    elif table == "vw_company_reminder_overview":
        query = parse_qs(req["query"])
        rows = [dict(company, archived=0, campaigns="November"),
                {"company_id":"c2", "company_name":"Archived Studio", "archived":1, "campaigns":"Partners"},
                *additional_companies]
        archived = query.get("archived", [""])[0]
        tag = query.get("campaigns", [""])[0].removeprefix("ilike.").strip("*")
        search = query.get("or", [""])[0]
        term = search.split("*")[1].casefold() if search else ""
        matching = [row for row in rows if (not archived or archived == f"eq.{row['archived']}")
                    and tag in row["campaigns"] and term in row["company_name"].casefold()]
        offset, limit = int(query["offset"][0]), int(query["limit"][0])
        data = matching[offset:offset+limit]
        content_range = f"{offset}-{offset+len(data)-1}/{len(matching)}" if data else f"*/{len(matching)}"
    elif table:
        data = {"vw_linkedin_persons_city_overview": overview_people,
                "company": [company], "linkedin_invitations": [person], "campaign": campaigns,
                "prompt": prompts, "deal": [], "vw_deals_overview": [], "crm_reminders": [], "person_campaign": [{"campaign_id":m["campaign_id"],"campaign":campaigns[0]} for m in memberships], "notes_with_reminders_view": history}[table]
    route.fulfill(status=200, content_type="application/json", body=json.dumps(data),
                  headers={"Content-Range": content_range})

server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(root / "build/web-crm")))
threading.Thread(target=server.serve_forever, daemon=True).start()
with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="chromium", headless=True)
    page = browser.new_page()
    page.route("**/api.php", mock)
    url = f"http://127.0.0.1:{server.server_port}/"
    page.goto(url + "#capture?url=https%3A%2F%2Fbr.linkedin.com%2Fin%2Fanas%3Ftrk%3Dshare")
    page.get_by_role("heading", name="Person details").wait_for()
    assert person["url"] == page.locator("iframe").evaluate("f => new URL(f.src).searchParams.get('url')")
    assert not page.get_by_role("button", name="Save to CRM").count()
    page.goto(url + "#capture?url=https://example.com/in/new")
    page.get_by_label("LinkedIn profile link").fill("https://www.linkedin.com/in/new")
    page.get_by_role("button", name="Continue").click()
    assert page.get_by_label("Contact name").input_value() == "@new"
    page.get_by_text("No matching name from Lusha.",exact=False).wait_for()
    page.get_by_role("button", name="Save without lookup").click()
    page.get_by_text("Contact saved.", exact=True).wait_for()
    page.get_by_role("heading", name="Person details").wait_for()
    assert "/in/new/" in page.locator("iframe").evaluate("f => new URL(f.src).searchParams.get('url')")
    page.goto(url + "#capture?url=https://www.linkedin.com/in/lu/")
    page.get_by_text("Contact saved.", exact=True).wait_for()
    assert "/in/lu/" in page.locator("iframe").evaluate("f => new URL(f.src).searchParams.get('url')")
    for mode in ["missing-key", "search-error", "save-error"]:
        actions = []
        def capture_failure(route):
            action = route.request.post_data_json["action"]
            actions.append(action)
            if mode == "missing-key" and action == "lusha-settings":
                route.fulfill(json={"revision":None})
            elif (mode, action) in [("search-error","lusha-provider"), ("save-error","capture-profile")]:
                route.fulfill(status=502, json={"error":"Fixture error"})
            else:
                mock(route)
        page.route("**/api.php", capture_failure)
        page.goto(url + "#capture?url=https://www.linkedin.com/in/lu/")
        page.get_by_role("button", name="Save without lookup").wait_for()
        assert page.get_by_label("Contact name").input_value() == ("Lu Silva" if mode=="save-error" else "@lu")
        assert actions.count("lusha-provider") == (0 if mode=="missing-key" else 1)
        assert actions.count("capture-profile") == (1 if mode=="save-error" else 0)
        page.unroute("**/api.php", capture_failure)
        page.goto(url + "#companies")
        page.get_by_role("heading",name="Companies").wait_for()
    page.get_by_role("button", name="Add company", exact=True).click()
    page.get_by_label("Company name").fill("Manual Company")
    page.get_by_role("button", name="Save company").click()
    page.get_by_text("Company saved.", exact=True).wait_for()
    assert captured_companies["Manual Company"]["company_id"] in page.url
    page.goto(url + "#persons")
    capture_frame = page.frame_locator("iframe")
    capture_frame.get_by_role("button", name="Add LinkedIn profile", exact=True).click()
    page.get_by_label("LinkedIn profile link").fill("https://br.linkedin.com/company/fixture-company/about/?trk=share")
    page.get_by_role("button", name="Continue").click()
    page.get_by_label("Company name").fill("Fixture Company")
    page.get_by_role("button", name="Save company").click()
    page.get_by_text("Company saved.", exact=True).wait_for()
    linked_company = captured_companies[linked_company_url]
    assert linked_company["company_id"] in page.url
    page.goto(url + "#companies")
    company_actions = page.locator(".record-add-actions")
    company_actions.get_by_role("button", name="Add company", exact=True).wait_for()
    assert company_actions.get_by_role("button").all_text_contents() == ["Add company", "Add LinkedIn profile"]
    company_actions.get_by_role("button", name="Add LinkedIn profile", exact=True).click()
    page.get_by_label("LinkedIn profile link").fill(linked_company_url)
    page.get_by_role("button", name="Continue").click()
    page.get_by_role("heading", name="Company details").wait_for()
    assert linked_company["company_id"] in page.url
    page.goto(url + "#persons?id=" + unlinked_person["id"])
    capture_frame.get_by_role("button", name="Add company by LinkedIn link").click()
    page.get_by_label("LinkedIn company link").fill(linked_company_url)
    page.get_by_role("button", name="Continue").click()
    page.get_by_role("button", name="Link company", exact=True).click()
    page.get_by_text("Company linked to person.", exact=True).wait_for()
    assert unlinked_person["company_id"] == linked_company["company_id"]
    capture_frame.get_by_role("button", name="Deals", exact=True).click()
    capture_frame.locator("#dealsList").get_by_text("No deals found.", exact=True).wait_for()
    capture_frame.locator("#addDealBtn").click()
    capture_frame.get_by_placeholder("Deal title").fill("Fixture Deal")
    capture_frame.locator(".deal-phase-input").select_option("identification")
    capture_frame.get_by_role("button", name="Save deal", exact=True).click()
    capture_frame.get_by_text("Fixture Deal", exact=True).wait_for()
    page.set_viewport_size({"width":390, "height":844})
    page.goto(url + "#companies?page=2")
    search = page.get_by_role("searchbox", name="Search", exact=True)
    search.wait_for()
    filters_toggle = page.get_by_role("button", name="Filters", exact=True)
    archived_filter = page.get_by_label("Archived", exact=True)
    assert filters_toggle.get_attribute("aria-expanded") == "false"
    assert not archived_filter.is_visible()
    assert search.bounding_box()["y"] < filters_toggle.bounding_box()["y"]
    filters_toggle.click()
    archived_filter.wait_for()
    assert archived_filter.input_value() == "0"
    assert not page.get_by_role("link", name="Archived Studio").is_visible()
    archived_filter.select_option("")
    page.get_by_role("link", name="Archived Studio").wait_for()
    assert parse_qs(urlsplit(page.url).fragment.partition("?")[2])["page"] == ["1"]
    tag_filter = page.get_by_label("Tag", exact=True)
    tag_filter.select_option("Partners")
    page.get_by_role("link", name="Studio Ara").wait_for(state="hidden")
    archived_filter.select_option("1")
    page.locator(".company-list").get_by_role("link", name="Archived Studio").wait_for()
    search.fill("No match")
    page.get_by_text("No matching records.").wait_for()
    assert search.evaluate("element => document.activeElement === element")
    page.get_by_role("button", name="Clear search").click()
    page.get_by_role("link", name="Archived Studio").wait_for()
    assert tag_filter.input_value() == "Partners" and archived_filter.input_value() == "1"
    sort = page.get_by_label("Sort companies by")
    sort.select_option("sector")
    page.wait_for_function("() => location.hash.includes('sort=sector')")
    direction = page.get_by_role("button", name="Reverse sort direction")
    direction.click()
    page.wait_for_function("() => location.hash.includes('dir=desc')")
    page.locator('[aria-busy="true"]').wait_for(state="hidden")
    page.get_by_role("link", name="Archived Studio").click()
    page.get_by_role("link", name="← Back", exact=True).click()
    page.get_by_role("link", name="Archived Studio").wait_for()
    assert tag_filter.input_value() == "Partners" and archived_filter.input_value() == "1"
    assert filters_toggle.get_attribute("aria-expanded") == "true" and sort.input_value() == "sector"
    additional_companies.extend(
        dict(company, company_id=f"extra-{i}", company_name=f"Extra {i}", archived=0, campaigns="")
        for i in range(11)
    )
    page.goto(url + "#companies")
    page.get_by_label("Companies per page").select_option("10")
    page.get_by_text("1–10 of 12").wait_for()
    assert page.get_by_role("button", name="Prev", exact=True).is_disabled()
    page.get_by_role("button", name="Next", exact=True).click()
    page.get_by_text("11–12 of 12").wait_for()
    assert page.get_by_role("button", name="Next", exact=True).is_disabled()
    additional_companies.clear()
    page.goto(url + "#persons")
    person_list = page.frame_locator(".extension-screen")
    outreach = person_list.get_by_role("switch", name="Automatic outreach for Ana Silva")
    person_list.get_by_text("Automatic outreach on", exact=True).wait_for()
    assert outreach.get_attribute("aria-checked") == "true"
    outreach.click()
    person_list.get_by_text("Automatic outreach off", exact=True).wait_for()
    assert exclusions[person["id"]] is True
    page.reload()
    person_list.get_by_text("Automatic outreach off", exact=True).wait_for()
    assert outreach.get_attribute("aria-checked") == "false"
    person_list.locator(".overview-person-name-clickable").click()
    person_list.get_by_text("Automatic outreach off", exact=True).wait_for()
    person_list.get_by_role("switch", name="Automatic outreach", exact=True).click()
    person_list.get_by_text("Automatic outreach on", exact=True).wait_for()
    assert exclusions[person["id"]] is False
    for width in [320, 390, 700, 701, 1100]:
        overview_people = [dict(person, name=f"Person {i+1}", company=f"Company {i+1}") for i in range(25)]
        page.set_viewport_size({"width": width, "height": 850})
        for tab in ["companies", "persons", "campaigns"]:
            page.goto(url + "#" + tab)
            if tab=="persons":
                row=page.frame_locator(".extension-screen").locator("#overviewTbody tr").first
                row.wait_for(timeout=6000)
                assert row.evaluate("e => getComputedStyle(e).display === (innerWidth <= 700 ? 'flex' : 'table-row')")
                if width == 390:
                    toolbar = page.frame_locator(".extension-screen").locator(".persons-toolbar")
                    assert toolbar.evaluate("""bar => {
                        const centers = [...bar.querySelectorAll(':scope > button, :scope > select')].map(control => {
                            const {top, height} = control.getBoundingClientRect();
                            return top + height / 2;
                        });
                        return centers.length === 3 && Math.max(...centers) - Math.min(...centers) < 1;
                    }""")
                assert row.evaluate("""row => [...row.parentElement.rows].every((card, i) => {
                    const rect = card.getBoundingClientRect();
                    return [1,2].every(col => {
                        const cell = card.cells[col];
                        if (!cell || !cell.textContent.includes((col===1?'Person ':'Company ')+(i+1))) return false;
                        const range = document.createRange();
                        range.selectNodeContents(cell);
                        const text = range.getBoundingClientRect(), box = cell.getBoundingClientRect();
                        return text.height > 0 && box.height >= text.height - 1 && text.bottom <= rect.bottom + 1;
                    });
                }) && row.parentElement.rows.length === 25"""), "Person and company text must fit inside every card"
            else:
                page.wait_for_selector("tbody tr")
                mobile_row = "flex" if tab == "companies" else "block"
                assert page.locator("tbody tr").first.evaluate("(e)=>getComputedStyle(e).display") == (mobile_row if width <= 700 else "table-row")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    overview_people = [person]
    page.set_viewport_size({"width": 320, "height": 760})
    assert page.locator("#nav").evaluate("""bar => {
        const first = bar.firstElementChild, last = bar.lastElementChild;
        bar.scrollLeft = bar.scrollWidth;
        return bar.scrollWidth > bar.clientWidth && bar.scrollLeft > 0
            && first.offsetTop === last.offsetTop
            && last.getBoundingClientRect().right <= bar.getBoundingClientRect().right + 1
            && document.documentElement.scrollWidth === innerWidth;
    }""")
    page.set_viewport_size({"width": 360, "height": 760})
    page.get_by_role("link",name="Configuration").click()
    page.get_by_label("Prompt name").fill("Follow-up")
    assert page.get_by_label("Prompt name").evaluate("e => parseFloat(getComputedStyle(e).fontSize) >= 16")
    page.get_by_label("Prompt text").fill("Draft a follow-up.")
    page.get_by_role("button",name="Save prompt").click()
    page.get_by_text("Prompt saved.",exact=True).wait_for()
    page.get_by_label("OpenAI API key").fill("test-only")
    page.get_by_role("button",name="Save AI settings").click()
    page.get_by_text("AI settings saved.",exact=True).wait_for()
    page.get_by_role("link", name="Companies", exact=True).click()
    page.get_by_role("link", name="Studio Ara").click()
    frame = page.frame_locator(".extension-screen")
    frame.locator("body[data-ready]").wait_for(timeout=7000)
    frame.locator("#companyCampaignComboToggle").click(timeout=4000)
    with page.expect_response(lambda r: r.url.endswith("api.php") and r.request.post_data_json.get("resource")=="person_campaign" and r.request.post_data_json.get("method")=="POST"):
        frame.locator("#companyCampaignComboList").get_by_text("November",exact=True).click()
    page.wait_for_function("()=>document.querySelector('iframe').contentDocument.querySelector('#companyLinkedCampaignsList').textContent.includes('November')")
    assert memberships == [{"person_id":"00000000-0000-4000-8000-000000000001","campaign_id":"a1"}]
    page.goto(url+"#persons")
    frame.get_by_role("button",name="Open LinkedIn profile",exact=True).wait_for(timeout=6000)
    frame.locator("#overviewTbody").get_by_role("button",name="Email",exact=True).wait_for()
    page.set_viewport_size({"width":390,"height":520})
    frame.locator("html[data-page-scroll]").wait_for(state="attached")
    page.locator("iframe").scroll_into_view_if_needed()
    page.evaluate("window.scrollTo(0,0)")
    frame_top = page.locator("iframe").bounding_box()["y"]
    page.mouse.move(150,min(frame_top+50,500))
    page.mouse.wheel(0,180)
    page.wait_for_function("() => scrollY > 0 && document.querySelector('iframe').contentDocument.getElementById('innerContentContainer').scrollTop === 0")
    frame.get_by_role("button",name="Open WhatsApp chat",exact=True).click()
    composer = page.get_by_role("dialog",name="WhatsApp message")
    composer.get_by_text("No scheduled messages for this person.", exact=True).wait_for()
    assert composer.locator("section").evaluate("e => e.getBoundingClientRect().bottom <= e.closest(\'dialog\').querySelector(\'textarea\').getBoundingClientRect().top")
    composer.get_by_label("Message",exact=True).fill("Olá & hello")
    assert composer.get_by_role("link",name="Open WhatsApp").get_attribute("href") == "https://wa.me/5511999991111?text=Ol%C3%A1+%26+hello"
    for width in [320, 390]:
        page.set_viewport_size({"width":width,"height":520})
        assert composer.locator(".whatsapp-actions").evaluate("""row => {
          const [cancel, open, send] = Array.from(row.children, el => el.getBoundingClientRect());
          const bounds = row.getBoundingClientRect();
          return Math.abs(cancel.left - bounds.left) < 1 && open.left > cancel.right &&
            open.left - cancel.right < 10 && send.left > open.right && Math.abs(send.right - bounds.right) < 1 &&
            Math.abs(send.top - open.top) < 1 && Math.abs(cancel.top - open.top) < 1;
        }""")
    composer.get_by_role("button",name="Send",exact=True).click()
    composer.get_by_text("Sent. Saved in contact notes.",exact=True).wait_for(timeout=8000)
    composer.get_by_role("button",name="Close").click()
    frame.get_by_role("button",name="Open WhatsApp chat",exact=True).click()
    composer.get_by_label("Message",exact=True).fill("Scheduled fixture")
    composer.get_by_label("Enviar de").select_option("company")
    composer.locator('input[type=datetime-local]').fill("2031-07-01T09:00")
    schedule = composer.get_by_role("button",name="Programar",exact=True)
    for width in [320,390]:
        page.set_viewport_size({"width":width,"height":520})
        schedule.scroll_into_view_if_needed()
        assert schedule.evaluate("""b => {
          const r = b.getBoundingClientRect(), date = b.previousElementSibling.getBoundingClientRect();
          return r.left > date.left && r.right <= date.right && date.right - r.right <= 3 &&
            r.top >= date.top && r.bottom <= date.bottom && Math.abs((r.top+r.bottom)-(date.top+date.bottom)) < 2 &&
            r.right <= innerWidth && r.bottom <= innerHeight && r.top >= 0;
        }""")
        schedule_action = composer.get_by_role("button",name="Schedule",exact=True)
        assert schedule_action.is_visible() and schedule_action.is_enabled()
    schedule_action.click()
    composer.get_by_text("Programada para",exact=False).wait_for()
    scheduled_activity = composer.locator("article").filter(has_text="Scheduled fixture")
    scheduled_activity.get_by_text("Planned",exact=True).wait_for()
    for width in [320,390]:
        page.set_viewport_size({"width":width,"height":520})
        assert composer.evaluate("""d => {
          const r = d.getBoundingClientRect();
          d.scrollLeft = 150;
          return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight + 1
            && d.scrollWidth <= d.clientWidth && d.scrollLeft === 0 && d.scrollHeight > d.clientHeight;
        }""")

    composer.get_by_role("button",name="Close").click()
    frame.get_by_role("button",name="Open WhatsApp chat",exact=True).click()
    scheduled_activity.get_by_text("Planned",exact=True).wait_for()
    composer.get_by_role("button",name="Cancel").click()
    scheduled_messages[0].update(state="sent", sent="2031-07-01T12:04:12Z")
    frame.get_by_role("button",name="Open WhatsApp chat",exact=True).click()
    scheduled_activity.get_by_text("Sent",exact=True).wait_for()
    assert scheduled_activity.locator("time").count()==2
    composer.get_by_role("button",name="Cancel").click()
    frame.get_by_role("button",name="Filters",exact=True).click()
    frame.locator("#filterCampaign").select_option(label="November")
    frame.locator("#overviewStatusFilter").select_option("accepted")
    frame.locator("#overviewCompanyCityFilter").fill("São")
    frame.get_by_role("button",name="Remove Company city · São").wait_for()
    frame.locator("#overviewSearch").fill("Ana")
    frame.locator("#overviewSearchClear").click()
    assert frame.locator("#overviewStatusFilter").input_value()=="accepted"
    frame.get_by_label("Sort persons by").select_option("company")
    frame.get_by_role("button",name="Reverse sort direction").click()
    frame.locator(".overview-person-name-clickable").click()
    frame.locator("body[data-ready]").wait_for(timeout=7000)
    assert frame.locator("#detailPersonName").input_value() == "Ana Silva"
    for include in (True, False):
        prompt = page.evaluate("""async include => {
            const args = await LEFSupabaseInvitations.withSavedPromptProfile({
                includeProfile:include,profile:{url:'https://br.linkedin.com/in/anas/?trk=test',name:'Ana Silva'}});
            return LEFPrompts.buildPromptContextInput(args);
        }""", include)
        assert ("Synthetic saved biography" in prompt) == include
    frame.locator("html[data-page-scroll]").wait_for(state="attached")
    page.evaluate("scrollTo(0,0)")
    frame_top = page.locator("iframe").bounding_box()["y"]
    page.mouse.move(150,min(frame_top+50,500))
    page.mouse.wheel(0,180)
    page.wait_for_function("""() => scrollY > 0 &&
        document.querySelector('iframe').contentDocument.getElementById('innerContentContainer').scrollTop === 0""")
    page.get_by_role("link",name="Back",exact=False).click()
    frame.locator(".overview-person-name-clickable").wait_for(timeout=6000)
    page.wait_for_function("""() => {
        const y = Number(new URLSearchParams(location.hash.split('?')[1]).get('outer'));
        return y > 0 && Math.abs(scrollY-y) < 3;
    }""")
    assert frame.locator("#overviewStatusFilter").input_value()=="accepted"
    assert frame.locator("#overviewCompanyCityFilter").input_value()=="São"
    assert frame.locator("#filterCampaign option:checked").inner_text()=="November"
    assert frame.get_by_label("Sort persons by").input_value()=="company"
    frame.get_by_role("button",name="Remove Company city · São").click()
    frame.locator(".overview-person-name-clickable").click()
    frame.locator("#detailPersonName").wait_for(state="attached")
    frame.locator("#editProfileBtn").click()
    frame.locator("#detailPhone").fill("\u202a+55\u00a011\u00a097482\u20118253\u202c")
    frame.locator("#saveProfileFieldsBtn").click()
    frame.locator("#detailPhoneDisplay", has_text="+55 11 97482-8253").wait_for(timeout=5000)
    assert person["phone"] == "+55 11 97482-8253"
    frame.locator("#whatsappProfileBtn").click()
    composer = page.get_by_role("dialog",name="WhatsApp message")
    assert composer.get_by_role("link",name="Open WhatsApp").get_attribute("href").split("?")[0] == "https://wa.me/5511974828253"
    composer.get_by_role("button",name="Cancel").click()
    switch = frame.get_by_role("switch",name="Automatic outreach")
    frame.get_by_role("button",name="Ver mensagem").click()
    frame.get_by_text("Campaign fixture body",exact=False).wait_for()
    switch.click()
    frame.get_by_text("Automatic outreach off",exact=True).wait_for()
    assert exclusions[person["id"]] is True
    switch.click()
    frame.get_by_text("Automatic outreach on",exact=True).wait_for()
    assert exclusions[person["id"]] is False
    frame.locator("#detailPromptsTabBtn").click()
    assert frame.locator("#freePromptInput").evaluate("e => parseFloat(getComputedStyle(e).fontSize) >= 16")
    frame.locator("#promptSelect").select_option(label="Follow-up")
    frame.locator("#generateFreePrompt").click()
    frame.get_by_text("Test draft",exact=True).wait_for(timeout=5000)
    person["phone"] = ""
    frame.locator("#lushaLookupBtn").click()
    add_phone = frame.get_by_role("button",name="Add telephone (5 credits)")
    add_phone.wait_for(timeout=4000)
    assert add_phone.is_disabled()
    frame.locator("#lushaConfirm").check()
    add_phone.click()
    frame.get_by_text("Added phone to CRM.",exact=True).wait_for(timeout=4000)
    frame.locator("#lushaClose").click()
    assert person["phone"] == "+5511999991111"
    person["email"] = "-"
    frame.locator("#lushaLookupBtn").click()
    frame.locator("#lushaConfirm").check()
    frame.get_by_role("button",name="Add email (1 credit)").click()
    frame.get_by_text("Added email to CRM.",exact=True).wait_for(timeout=4000)
    frame.locator("#lushaClose").click()
    frame.locator("#detailEmailDisplay",has_text="verified@example.test").wait_for(timeout=4000)
    page.reload()
    frame.locator("#detailEmailDisplay",has_text="verified@example.test").wait_for(timeout=4000)
    assert frame.locator("#noProfileState").count() == 0
    for width in [360, 1024]:
        page.set_viewport_size({"width":width, "height":850})
        for control in ["#campaignComboToggle","#statusStepper","#detailNotesTabBtn","#detailDealsTabBtn","#detailPromptsTabBtn"]:
            assert frame.locator(control).is_visible(), control
    frame.locator("#detailNotesTabBtn").click()
    frame.locator("#addNoteBtn").click(timeout=3500)
    frame.locator(".note-card-new .note-description-input").fill("Parity note")
    frame.locator(".note-card-new").get_by_role("button",name="Save",exact=True).click()
    page.wait_for_timeout(120)
    assert history[-1]["main_person_id"]=="00000000-0000-4000-8000-000000000001" and history[-1]["note_description"]=="Parity note"
    frame.locator("#campaignComboToggle").click()
    tag_row = frame.locator("#campaignComboList .campaign-combo-option-row").filter(has_text="Partners")
    assert tag_row.get_by_role("button",name="Edit Partners").inner_text() == "\u270e"
    assert tag_row.locator(".campaign-combo-archive").inner_text() == "\U0001f5d1\ufe0e"
    tag_row.get_by_role("button",name="Edit Partners").click()
    assert frame.locator("#campaignComboList .campaign-combo-save").inner_text() == "\u2713"
    frame.locator("#campaignComboList .campaign-combo-edit-row button").last.click()
    frame.locator("#campaignComboInput").fill("December")
    frame.locator("#campaignComboList").get_by_text("December",exact=False).first.click()
    page.goto(url+"#todo")
    frame.locator("#todoNotesTabBtn").wait_for()
    frame.locator("#todoDealsTabBtn").click()
    frame.locator("#todoDealsPanel").wait_for()
    frame.get_by_role("button",name="Programadas").click()
    panel = frame.locator("#todoScheduledPanel")
    whatsapp = panel.locator("summary").filter(has_text="WhatsApp")
    email = panel.locator("summary").filter(has_text="E-mail")
    whatsapp.locator("svg").wait_for()
    for summary in (whatsapp,email):
        assert summary.locator(".scheduled-recipient").is_visible()
        assert summary.locator(".scheduled-recipient").inner_text() == "Ana Silva \u00b7 Studio Ara"

    assert email.locator("time").get_attribute("datetime") == "2031-07-01T13:00:00Z"
    assert not panel.get_by_text("Scheduled fixture").is_visible()
    assert not panel.get_by_text("Campaign subject").is_visible()
    whatsapp.click()
    panel.get_by_text("Scheduled fixture").wait_for()
    whatsapp.press("Enter")
    assert not panel.get_by_text("Scheduled fixture").is_visible()
    email.click()
    panel.get_by_text("Campaign subject",exact=True).wait_for()
    panel.get_by_text("Campanha HDI · Prévia",exact=False).wait_for()
    panel.get_by_text("Campaign fixture").wait_for()
    page.goto(url+"#persons?q=Ana")
    frame.locator("#overviewSearchClear").click()
    assert frame.locator("#overviewSearch").input_value() == ""
    actions = frame.locator(".person-add-actions")
    actions.get_by_role("button",name="Add person",exact=True).wait_for()
    actions.get_by_role("button",name="Add LinkedIn profile",exact=True).click()
    page.get_by_role("heading",name="Add LinkedIn profile").wait_for()
    page.go_back()
    frame.get_by_role("button",name="Add person",exact=True).click()
    dialog = frame.get_by_role("dialog")
    dialog.get_by_label("Full name").fill("Manual Test")
    dialog.get_by_label("Phone").fill("11984846005")
    dialog.get_by_role("button",name="Create person",exact=True).click()
    attach = frame.get_by_role("button",name="Add LinkedIn profile",exact=True)
    page.set_viewport_size({"width":390,"height":844})
    attach.wait_for()
    assert attach.evaluate("""button => {
        const actions = button.closest('.detail-person-actions');
        const name = document.getElementById('detailPersonName').getBoundingClientRect();
        const header = actions.parentElement.getBoundingClientRect();
        return name.width >= header.width - 2 && actions.getBoundingClientRect().top >= name.bottom &&
               button.getBoundingClientRect().right <= header.right + 1;
    }""")
    attach.click(timeout=6000)
    dialog.get_by_label("LinkedIn profile URL").fill("https://br.linkedin.com/in/manual-test?trk=share")
    dialog.get_by_role("button",name="Save LinkedIn profile").click()
    page.wait_for_function("() => document.querySelector('iframe')?.contentWindow.PopupState?.dbInvitationRow?.linkedin_url?.includes('manual-test')")
    assert manual_person["id"] in page.url and not attach.is_visible()
    browser.close()
server.shutdown()
print("Responsive lists, extension detail screens, campaigns and To Do passed.")
