"""Manual draft handoff/confirmation with mocked LLM, apps and CRM only."""
import os
import tempfile
from pathlib import Path
from urllib.parse import urlparse, parse_qs, unquote
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
os.environ['PLAYWRIGHT_BROWSERS_PATH'] = str(root / '.launcher-browsers')
out = root / 'build/free-prompt-delivery-verification'
out.mkdir(parents=True, exist_ok=True)
message = 'Olá Ana!\n\nPodemos conversar sobre suporte & serviços?\nhttps://example.test/?a=1&b=2'

with tempfile.TemporaryDirectory(prefix='lef-message-handoff-') as profile, sync_playwright() as pw:
    ctx = pw.chromium.launch_persistent_context(profile, channel='chromium', headless=True,
        viewport={'width':650,'height':1000},
        args=[f'--disable-extensions-except={root}', f'--load-extension={root}'])
    ctx.route('https://nkhujuqjnbzsfqyqfndc.supabase.co/**', lambda r:r.abort())
    worker = next(iter(ctx.service_workers), None) or ctx.wait_for_event('serviceworker')
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(f"chrome-extension://{worker.url.split('/')[2]}/src/popup/sidepanel.html")
    page.wait_for_function('() => !!globalThis.PopupFreePromptDelivery')
    page.evaluate("""async () => {
      await chrome.storage.local.set({apiKey:'fixture-only'});
      globalThis.deliveryCalls=[];globalThis.deliveryOpened=[];globalThis.failNote=false;
      globalThis.fixtureText='';
      chrome.runtime.sendMessage=(message,callback)=>{
        deliveryCalls.push(message);
        if(message.type==='GENERATE_FREE_PROMPT') callback({ok:true,text:fixtureText});
        else if(message.type==='DB_CREATE_NOTE') callback(failNote ? {ok:false,error:'fixture failure'} : {ok:true,note:{note_id:'fixture-note'}});
        else callback({ok:true,rows:[]});
      };
      chrome.tabs.query=async()=>[];
      chrome.tabs.create=async opts=>{deliveryOpened.push(opts.url);return {id:99}};
      window.open=url=>{deliveryOpened.push(url);return {}};
      PopupState.dbInvitationRow={id:'ana-id',full_name:'Ana Silva',company_id:'company-id',company:'Example',linkedin_url:'https://www.linkedin.com/in/ana/',phone:'+55 (11) 99999-8888',email:'ana@example.test'};
      PopupState.currentProfileContext={name:'Ana Silva',url:'https://www.linkedin.com/in/ana/'};
      PopupProfileController.setNoProfileStateVisible(false);
      setActiveTab('detail',{userInitiated:true});
      PopupCompanyController.renderDetailHeader({force:true});
      PopupNotesController.setActiveSubtab('prompts');
      document.getElementById('freePromptInput').value='Write a message.';
    }""")
    page.evaluate('(text) => {fixtureText=text;}', message)
    whatsapp = page.locator('#freePromptWhatsappBtn')
    email = page.locator('#freePromptEmailBtn')
    assert whatsapp.is_hidden() and email.is_hidden()
    page.locator('#generateFreePrompt').click()
    whatsapp.wait_for(state='visible')
    assert email.is_visible()
    assert page.locator('#freePromptPreview').inner_text()==message
    page.screenshot(path=str(out/'generated.png'))
    whatsapp.click()
    composer = page.get_by_role('dialog', name='WhatsApp message')
    open_chat = composer.get_by_role('link', name='Open WhatsApp')
    url = open_chat.get_attribute('href')
    assert urlparse(url).path == '/5511999998888' and parse_qs(urlparse(url).query)['text'] == [message]
    open_chat.evaluate("a => a.addEventListener('click', e => e.preventDefault(), {once:true})")
    open_chat.click()
    dialog = page.locator('.sent-message-dialog')
    dialog.wait_for(state='visible')
    assert not page.evaluate("() => deliveryCalls.some(c=>c.type==='DB_CREATE_NOTE')")
    dialog.get_by_role('button', name='Not sent', exact=True).click()
    assert not page.evaluate("() => deliveryCalls.some(c=>c.type==='DB_CREATE_NOTE')")
    whatsapp.click()
    open_chat.evaluate("a => a.addEventListener('click', e => e.preventDefault(), {once:true})")
    open_chat.click()
    dialog.wait_for(state='visible')
    page.screenshot(path=str(out/'confirmation.png'))
    dialog.get_by_role('button', name='OK, sent', exact=True).click()
    dialog.wait_for(state='detached')
    notes = page.evaluate("() => deliveryCalls.filter(c=>c.type==='DB_CREATE_NOTE')")
    assert len(notes)==1
    payload = notes[0]['payload']
    assert payload['main_person_id']=='ana-id' and payload['company_id']=='company-id'
    assert payload['notes_type']=='whatsapp' and payload['status']=='ready'
    assert payload['note_description']=='To: 5511999998888\n\n'+message
    assert whatsapp.is_disabled(), 'One confirmed note per channel/generated message'
    email.click()
    dialog.wait_for(state='visible')
    url = page.evaluate('() => deliveryOpened.at(-1)')
    assert url.startswith('mailto:') and unquote(urlparse(url).path)=='ana@example.test'
    assert parse_qs(urlparse(url).query)['body']==[message.replace('\n','\r\n')]
    # Changing selection during confirmation must not attach the note to another person.
    page.evaluate("() => {PopupState.dbInvitationRow={id:'other-id',full_name:'Other'};PopupState.currentProfileContext={};}")
    dialog.get_by_role('button', name='OK, sent', exact=True).click()
    dialog.wait_for(state='detached')
    notes = page.evaluate("() => deliveryCalls.filter(c=>c.type==='DB_CREATE_NOTE')")
    assert len(notes)==2 and notes[1]['payload']['main_person_id']=='ana-id'
    assert notes[1]['payload']['notes_type']=='email'
    assert whatsapp.is_hidden() and email.is_hidden()
    # Only available destinations appear; clearing/regenerating hides previous actions.
    page.evaluate("""() => {
      PopupState.dbInvitationRow={id:'ana-id',full_name:'Ana Silva',company_id:'company-id',linkedin_url:'https://www.linkedin.com/in/ana/',phone:'',email:'ana@example.test'};
      PopupState.currentProfileContext={name:'Ana Silva',url:'https://www.linkedin.com/in/ana/'};
      PopupFreePromptController.clearFreePromptPreview();
    }""")
    assert whatsapp.is_hidden() and email.is_hidden()
    page.locator('#generateFreePrompt').click()
    email.wait_for(state='visible')
    assert whatsapp.is_hidden()
    # Ambiguous note errors stay visible and cannot create a duplicate through double clicks.
    page.evaluate('() => {failNote=true;}')
    email.click()
    dialog.wait_for(state='visible')
    dialog.get_by_role('button', name='OK, sent', exact=True).click()
    page.wait_for_function("() => document.querySelector('.sent-message-dialog [role=status]').textContent.includes('Check Notes')")
    assert dialog.get_by_role('button',name='OK, sent',exact=True).is_disabled()
    assert len(page.evaluate("() => deliveryCalls.filter(c=>c.type==='DB_CREATE_NOTE')"))==3
    dialog.get_by_role('button',name='Close',exact=True).click()
    # WhatsApp only is also supported; no destination means no handoff button.
    page.evaluate("() => {PopupState.dbInvitationRow.phone='+5511999998888';PopupState.dbInvitationRow.email='';}")
    page.locator('#generateFreePrompt').click()
    whatsapp.wait_for(state='visible')
    assert email.is_hidden()
    page.evaluate("() => {PopupState.dbInvitationRow.phone='-';}")
    page.locator('#generateFreePrompt').click()
    page.wait_for_function("() => document.getElementById('generateFreePrompt').disabled===false")
    assert whatsapp.is_hidden() and email.is_hidden()
    # A generation completing after selection changes must not offer a handoff
    # of the old recipient's message to the newly selected contact.
    page.evaluate("""() => {
      PopupState.dbInvitationRow.phone='+5511999998888';
      globalThis.originalDeliverySend=chrome.runtime.sendMessage;
      globalThis.heldGeneration=null;
      chrome.runtime.sendMessage=(message,callback)=>{
        if(message.type==='GENERATE_FREE_PROMPT') heldGeneration=callback;
        else originalDeliverySend(message,callback);
      };
    }""")
    page.locator('#generateFreePrompt').click()
    page.wait_for_function('() => !!heldGeneration')
    assert whatsapp.is_hidden() and email.is_hidden()
    page.evaluate("""() => {
      PopupState.dbInvitationRow={id:'other-id',full_name:'Other',phone:'+5511888887777',email:'other@example.test',linkedin_url:'https://www.linkedin.com/in/other/'};
      PopupState.currentProfileContext={url:'https://www.linkedin.com/in/other/'};
      heldGeneration({ok:true,text:fixtureText});
    }""")
    page.wait_for_function("() => document.getElementById('generateFreePrompt').disabled===false")
    assert whatsapp.is_hidden() and email.is_hidden()
    assert not errors, errors
    ctx.close()
print('PASS: actual Generate, conditional icons, encoded WhatsApp/email text, Not sent cancels, confirmed notes with original recipient/channel/body, duplicate guard and visible note errors. Mocked only.')
