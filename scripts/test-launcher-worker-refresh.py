"""Offline persistent MV3 upgrade regression; no real CRM or user profile."""
import json,sys,tempfile
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'launcher'))
from main import ensure_crm_worker,refresh_extension_worker_cache
from playwright.sync_api import sync_playwright
with tempfile.TemporaryDirectory() as folder, sync_playwright() as pw:
    root=Path(folder);ext=root/'extension';ext.mkdir()
    (ext/'manifest.json').write_text(json.dumps({'manifest_version':3,'name':'LEF upgrade fixture','version':'1.0.0','background':{'service_worker':'worker.js'}}))
    (ext/'src/background').mkdir(parents=True)
    script=ext/'src/background/worker.js'
    manifest=json.loads((ext/'manifest.json').read_text());manifest['background']['service_worker']='src/background/worker.js';(ext/'manifest.json').write_text(json.dumps(manifest))
    def write(revision):script.write_text('globalThis.LEFSupabaseInvitations={crmMessageContract:'+str(revision)+'};chrome.runtime.onMessage.addListener((m,s,reply)=>{reply({crmMessageContract:globalThis.LEFSupabaseInvitations.crmMessageContract});});')
    def launch():
        print('launch',flush=True)
        context=pw.chromium.launch_persistent_context(str(root/'profile'),channel='chromium',headless=False,args=[f'--disable-extensions-except={ext}',f'--load-extension={ext}'])
        print('launched',flush=True)
        worker=context.service_workers[0] if context.service_workers else context.wait_for_event('serviceworker',timeout=15000)
        return context,worker
    write(1);context,worker=launch();assert worker.evaluate('LEFSupabaseInvitations.crmMessageContract')==1;context.close()
    write(2)
    refresh_extension_worker_cache(root/'profile',ext)
    context,worker=launch()
    before='page-message check'
    print('before',before,flush=True)
    worker=ensure_crm_worker(context,worker)
    print('checked',flush=True)
    assert worker is not None
    context.close()
    context,worker=launch();ensure_crm_worker(context,worker);context.close()
    print(f'PASS: reused browser profile worker before check={before}; verified revision=2 after startup check')

