"""Company heading regression fixtures in Chromium; no network or CRM access."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
os.environ['PLAYWRIGHT_BROWSERS_PATH'] = str(root / '.launcher-browsers')
source = (root / 'src/content/content.js').read_text(encoding='utf-8').split('function isUiNoiseLine')[0]
cases = [
    ('new h2', '<main><aside><h2>Advertisement</h2></aside><div id="pages.topCard.281590"><h2>Brink’s Inc</h2></div><h2>Affiliated company</h2></main>', 'Brink’s Inc'),
    ('component key', '<main><div componentkey="pages.topCard.281590"><h2>Brink’s Inc</h2></div></main>', 'Brink’s Inc'),
    ('old h1', '<main><h1>Legacy Company</h1><h2>Affiliated company</h2></main>', 'Legacy Company'),
    ('unrelated h2', '<main><aside><h2>Advertisement</h2></aside><h2>Affiliated company</h2></main>', ''),
    ('top card priority', '<main><h1>Other heading</h1><div id="pages.topCard.281590"><h2>Brink’s Inc</h2></div></main>', 'Brink’s Inc'),
]
with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, channel='chromium')
    page = browser.new_page()
    for label, html, expected in cases:
        page.set_content(html)
        page.add_script_tag(content=source)
        actual = page.evaluate('extractCompanyProfile().company_name')
        assert actual == expected, (label, actual)
        print('PASS:', label)
    browser.close()
