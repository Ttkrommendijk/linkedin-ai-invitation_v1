"""Isolated extension UI + worker tests; no real Lusha/CRM requests or keys."""
import json
import os
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
os.environ['PLAYWRIGHT_BROWSERS_PATH'] = str(root / '.launcher-browsers')
out = root / 'build/lusha-verification'
out.mkdir(parents=True, exist_ok=True)
fixture_js = """() => {
 globalThis.fixturePerson={id:'00000000-0000-4000-8000-000000000001',full_name:'Ana Silva',company:'Example',company_id:null,linkedin_url:'https://www.linkedin.com/in/ana/',email:'',phone:''};
 globalThis.fixtureCalls=[];
 globalThis.LEFSupabaseService={getSupabaseRequestContext:async()=>({supabaseUrl:'https://crm.example',accessToken:'test',supabaseAnonKey:'test',userId:'00000000-0000-4000-8000-000000000002'})};
 globalThis.fetch=async(url,init)=>{
   let body=JSON.parse(init.body);
   if(url==='https://crm.lef.tec.br/api.php'){
     if(body.action==='lusha-settings')return Response.json({revision:'hosted'});
     url+='/'+body.operation;body=body.body;
   }
   fixtureCalls.push({url,body});
   if(url.includes('/lef-crm-mcp')){
     if(body.params.name==='update_contact')for(const f of ['email','phone'])if(f in body.params.arguments)fixturePerson[f]=body.params.arguments[f];
     return Response.json({result:{content:[{type:'text',text:JSON.stringify({contact:fixturePerson,company:null})}]}});
   }
   if(url.endsWith('/search'))return Response.json({results:[{clientReferenceId:fixturePerson.id,id:'lusha-123',firstName:'Ana',lastName:'Silva',company:{name:'Example'},has:['emails','phones'],canReveal:[{field:'emails',credits:1},{field:'phones',credits:5}]}],billing:{creditsCharged:1}});
   if(url.endsWith('/enrich'))return Response.json({results:[{id:'lusha-123',emails:[{email:'ana@example.test',type:'work'}],phones:[{number:'+5511999998888',type:'mobile'}]}]});
   throw Error('Unexpected test URL');
 };
}"""
with tempfile.TemporaryDirectory(prefix='lef-lusha-gui-') as profile, sync_playwright() as pw:
    context = pw.chromium.launch_persistent_context(profile, channel='chromium', headless=True,
        viewport={'width':650,'height':980}, args=[f'--disable-extensions-except={root}',f'--load-extension={root}'])
    worker = next(iter(context.service_workers), None) or context.wait_for_event('serviceworker')
    ext = worker.url.split('/')[2]
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    # No real backend traffic, including unrelated popup startup operations.
    context.route('https://nkhujuqjnbzsfqyqfndc.supabase.co/**', lambda route: route.abort())
    page.goto(f'chrome-extension://{ext}/src/popup/sidepanel.html')
    page.wait_for_function('!!globalThis.LEFLushaUI')
    page.locator('#tabConfigBtn').click()
    assert page.get_by_role('link',name='Manage Lusha key in web CRM').get_attribute('href')=='https://crm.lef.tec.br/#configuration'
    assert page.locator('#lushaApiKey').count()==0
    worker.evaluate(fixture_js)
    page.evaluate("""() => {
      PopupState.dbInvitationRow={id:'00000000-0000-4000-8000-000000000001',full_name:'Ana Silva',company:'Example',linkedin_url:'https://www.linkedin.com/in/ana/'};
      PopupState.currentProfileContext={linkedin_url:'https://www.linkedin.com/in/ana/'};
      globalThis.refreshInvitationRowFromDb=async()=>{};
      PopupProfileController.setNoProfileStateVisible(false);setActiveTab('detail',{userInitiated:true});LEFLushaUI.render();
    }""")
    assert page.locator('#lushaLookupBtn').is_visible(), page.evaluate("({row:PopupState.dbInvitationRow,company:isCompanyProfileMode(),edit:globalThis.isProfileEditMode,hidden:document.getElementById('lushaLookupBtn').hidden,main:document.getElementById('tabMain').className,errors:document.body.innerText.slice(-400)})")
    page.locator('#lushaLookupBtn').click()
    page.locator('#lushaMatch').wait_for(state='visible')
    assert 'Ana Silva' in page.locator('#lushaMatchedPerson').inner_text()
    assert page.locator('[data-lusha-selection=both]').is_disabled()
    assert '6 credits' in page.locator('[data-lusha-selection=both]').inner_text()
    assert worker.evaluate("fixtureCalls.filter(c=>c.url.endsWith('/enrich')).length")==0
    page.screenshot(path=str(out/'match.png'))
    page.locator('#lushaConfirm').check()
    page.locator('[data-lusha-selection=email]').click()
    page.wait_for_function("document.getElementById('lushaStatus').textContent.includes('Added email')")
    assert worker.evaluate('fixturePerson.email')=='ana@example.test'
    assert worker.evaluate('fixturePerson.phone')==''
    assert worker.evaluate("fixtureCalls.find(c=>c.url.endsWith('/enrich')).body.reveal")==['emails']
    page.screenshot(path=str(out/'saved.png'))
    page.locator('#lushaClose').click()
    # Changing selected person while a preview is open closes it.
    page.locator('#lushaLookupBtn').click()
    page.locator('#lushaMatch').wait_for(state='visible')
    page.evaluate("PopupState.dbInvitationRow=null;LEFLushaUI.render()")
    assert not page.locator('.lusha-dialog').is_visible()
    assert page.locator('#lushaLookupBtn').is_hidden()
    assert not errors, errors
    (out/'result.json').write_text(json.dumps({'passed':True,'errors':errors,'lookup_then_email_only':True,'key_local_only':True}),encoding='utf-8')
    context.close()
print('Lusha GUI verification passed')
