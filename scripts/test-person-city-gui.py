"""Isolated extension UI verification; CRM responses are fixtures, no writes."""
import os
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
os.environ['PLAYWRIGHT_BROWSERS_PATH'] = str(root / '.launcher-browsers')
out = root / 'build/person-actions-verification'
out.mkdir(parents=True, exist_ok=True)
fixture = """() => {
 globalThis.cityTestCalls=[];
 chrome.runtime.sendMessage=(message,callback)=>{
   cityTestCalls.push(message);
   const all=[
    {name:'Ana Silva',company:'Example',company_city:'São Paulo',url:'https://www.linkedin.com/in/ana/',status:'invited'},
    {name:'Bruno Costa',company:'Other',company_city:'Recife',url:'https://www.linkedin.com/in/bruno/',status:'registered'},
    {name:'No company city',company:'Unknown',company_city:null,url:'https://www.linkedin.com/in/unknown/'}
   ];
   if(message.type==='DB_LIST_INVITATIONS_OVERVIEW'){
     const p=message.payload;
     let rows=all.filter(r=>!p.filters.company_city || (r.company_city||'').toLowerCase().includes(p.filters.company_city.toLowerCase()));
     if(p.filters.status)rows=rows.filter(r=>r.status===p.filters.status);
     if(p.sortField==='company_city')rows.sort((a,b)=>(a.company_city||'').localeCompare(b.company_city||'')*(p.sortDir==='desc'?-1:1));
     callback({rows:rows.slice((p.page-1)*p.pageSize,p.page*p.pageSize),total:rows.length});
   }else callback({ok:true,rows:[],campaigns:[]});
 };
}"""

with tempfile.TemporaryDirectory(prefix='lef-company-city-') as profile, sync_playwright() as pw:
    ctx = pw.chromium.launch_persistent_context(profile, channel='chromium', headless=True,
        viewport={'width':1100,'height':850},
        args=[f'--disable-extensions-except={root}',f'--load-extension={root}'])
    ctx.route('https://nkhujuqjnbzsfqyqfndc.supabase.co/**', lambda r:r.abort())
    worker = next(iter(ctx.service_workers),None) or ctx.wait_for_event('serviceworker')
    # Contacts is enabled in the sidepanel/embedded CRM; the small popup
    # intentionally hides this tab. Keep both HTML definitions in sync.
    for filename in ['sidepanel.html']:
        page = ctx.new_page()
        page.goto(f"chrome-extension://{worker.url.split('/')[2]}/src/popup/{filename}")
        page.wait_for_function("() => typeof renderOverviewTable==='function'")
        page.wait_for_timeout(300)
        page.evaluate(fixture)
        page.locator('#tabOverviewBtn').click()
        page.wait_for_timeout(300)
        city = page.locator('#overviewCompanyCityFilter')
        city.fill('')
        page.locator('#overviewStatusFilter').select_option('')
        page.wait_for_timeout(400)
        rows = page.locator('#overviewTbody tr')
        assert rows.count()==3
        assert rows.nth(0).locator('td').count()==9
        assert rows.nth(0).locator('td').nth(3).inner_text()=='São Paulo'
        assert rows.nth(2).locator('td').nth(3).inner_text()==''
        page.evaluate('() => {overviewPage=3;personGridState.page=3;}')
        city.fill('São')
        page.wait_for_function("() => document.querySelectorAll('#overviewTbody tr').length===1 && document.querySelector('#overviewTbody tr').innerText.includes('Ana Silva')")
        request = page.evaluate("() => cityTestCalls.filter(c=>c.type==='DB_LIST_INVITATIONS_OVERVIEW').at(-1).payload")
        assert request['page']==1 and request['filters']['company_city']=='São', request
        page.locator('#overviewStatusFilter').select_option('invited')
        page.wait_for_timeout(100)
        assert rows.count()==1
        page.locator('[data-overview-sort="company_city"]').click()
        page.wait_for_timeout(100)
        assert page.evaluate("() => cityTestCalls.filter(c=>c.type==='DB_LIST_INVITATIONS_OVERVIEW').at(-1).payload.sortField")=='company_city'
        page.wait_for_function("async()=> (await chrome.storage.local.get('lef_list_filters_v1')).lef_list_filters_v1.persons.company_city==='São'")
        page.reload()
        page.wait_for_function("() => document.getElementById('overviewCompanyCityFilter').value==='São'")
        page.evaluate(fixture)
        page.locator('#tabOverviewBtn').click()
        page.wait_for_timeout(200)
        assert page.locator('#overviewStatusFilter').input_value()=='invited'
        assert page.locator('#overviewTbody tr').count()==1
        page.set_viewport_size({'width':390,'height':800})
        assert rows.first.evaluate("e => getComputedStyle(e).display")=='flex'
        assert city.is_hidden()
        page.get_by_role('button',name='Filters',exact=True).click()
        assert city.is_visible()
        page.get_by_role('button',name='Remove Company city · São').click()
        assert page.locator('#overviewStatusFilter').input_value()=='invited' and city.input_value()==''
        page.screenshot(path=str(out/f'company-city-{filename}.png'))
        page.close()
    ctx.close()
for filename in ['sidepanel.html','popup.html']:
    html = (root / 'src/popup' / filename).read_text(encoding='utf-8')
    assert html.count('id="overviewCompanyCityFilter"')==1
    assert html.count('data-overview-sort="company_city"')==1
print('PASS: city display/blank values, server filter payload, page reset, combined status, sorting and persisted filter in sidepanel; both HTML definitions match. Mocked CRM only.')
