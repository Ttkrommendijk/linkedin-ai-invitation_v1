"""First-message node: local checkpoints; existing extension owns AI and CRM."""
import hashlib,json,time
from ledger import Ledger,canonical,now
from main import Runner,ReviewInterrupted
from linkedin import LinkedIn
from linkedin_chat import LinkedInChat,ChatLoading
from scheduler import ScheduleWait,SAO_PAULO
from datetime import datetime
from playwright.sync_api import Error as BrowserError


PROFILE_IDENTITY_LINKS = r'''()=>{
                  const main=document.querySelector('main');
                  const photo=main?.querySelector('[componentkey="topcard-logo-image-referencekey"]');
                  const card=photo?.closest('section') || main?.querySelector('h1')?.closest('section');
                  const name=card?.querySelector('h1,h2') || main?.querySelector('h1');
                  const links=[photo?.closest('a[href]'),name?.closest('a[href]')].filter(Boolean).map(a=>{
                    const u=new URL(a.href);const parts=u.pathname.split('/').filter(Boolean);
                    if(parts[0]==='in' && parts[1])u.pathname='/in/'+parts[1]+'/';return u.href;
                  });
                  // Only the loaded profile's top-card Message action may bind a
                  // compose recipient ID. Never scan chat/history/recommendations.
                  for(const a of card?.querySelectorAll('a[href]') || []){
                    if(a.closest('.msg-overlay-conversation-bubble,[role="dialog"]'))continue;
                    const label=(a.getAttribute('aria-label') || a.innerText || '').trim();
                    if(!/^(?:Message|Enviar mensagem|Mensagem)$/i.test(label))continue;
                    const u=new URL(a.href);
                    if(u.hostname!=='www.linkedin.com' || u.pathname.replace(/\/$/,'')!=='/messaging/compose')continue;
                    const values=u.searchParams.getAll('recipient');
                    if(values.length!==1)continue;
                    const id=values[0].replace(/^urn:li:(?:fsd_profile|fs_miniProfile):/,'');
                    if(/^ACo[A-Za-z0-9_-]+$/.test(id))links.push('https://www.linkedin.com/in/'+id+'/');
                  }
                  return links;
                }'''


class MessageLedger(Ledger):
    def __init__(self,path,common):
        self.common=common
        super().__init__(path)

    def meta(self,key,value=None):
        if key in ('execution_hold','execution_schedule'):
            return self.common.meta(key,value)
        return super().meta(key,value)


class MessageRunner(Runner):
    node='messages'

    def before_navigation(self,url):
        if self.review_interrupted:raise ReviewInterrupted()
        self.scheduler.visit(url,working_hours=not self.dry)

    def config(self):
        return self.ledger.meta('message_config') or {}

    def chat(self):
        return LinkedInChat(self.profile_page,self.linkedin(self.profile_page),
            extract_context=self.chat_context,
            resolve_recipient=self.resolve_recipient)

    def chat_context(self):
        expected=LinkedInChat.profile_key(self.current['url'])
        allowed={expected}
        for alias,target in getattr(self,'verified_aliases',set()):
            if target==expected:allowed.add(alias)
        if LinkedInChat.profile_key(self.profile_page.url)==expected:
            links=self.profile_page.evaluate(PROFILE_IDENTITY_LINKS)
            identities=set()
            for value in links:
                try:identities.add(LinkedInChat.profile_key(value))
                except ValueError:continue
            aliases={v for v in identities if v.split('/in/')[1].startswith('ACo')}
            if len(aliases)==1 and not identities-{expected,*aliases}:allowed.update(aliases)
        return self.extract(self.profile_page,'EXTRACT_CHAT_CONTEXT',expected_urls=sorted(allowed))

    def resolve_recipient(self,alias,expected):
        alias=LinkedInChat.profile_key(alias);expected=LinkedInChat.profile_key(expected)
        key=(alias,expected)
        cache=getattr(self,'verified_aliases',set())
        if key in cache:return True
        # Resolve only LinkedIn's internal member URL, not arbitrary different slugs.
        if not alias.split('/in/')[1].startswith('ACo'):return False
        # Reuse the expected profile already open before spending another visit.
        try:current_identity=LinkedInChat.profile_key(self.profile_page.url) if self.profile_page and not self.profile_page.is_closed() else None
        except ValueError:current_identity=None
        if current_identity==expected:
            links=self.profile_page.evaluate(PROFILE_IDENTITY_LINKS)
            if isinstance(links,list):
                identities=set()
                for link in links:
                    try:identities.add(LinkedInChat.profile_key(link))
                    except ValueError:continue
                if alias in identities and not identities-{alias,expected}:
                    cache.add(key);self.verified_aliases=cache
                    self.ledger.meta('last_recipient_alias_check',{'alias':alias,'expected':expected,'source':'current_profile_message_link','at':now()})
                    return True
        self.status='Verifying the chat recipient against the profile Message link and identity links.'
        self.owner()
        self.scheduler.visit(alias,working_hours=False)
        page=self.context.new_page()
        observations=[]
        try:
            matched=False
            for target,other in ((alias,expected),(expected,alias)):
                if observations:self.scheduler.visit(target,working_hours=False)
                page.goto(target,wait_until='domcontentloaded',timeout=30000)
                self.check_warning(page)
                if LinkedInChat.profile_key(page.url) not in (alias,expected):
                    raise RuntimeError('Alternate profile navigation redirected to a different identity.')
                page.locator('main h1, main [componentkey="topcard-logo-image-referencekey"]').first.wait_for(state='visible',timeout=15000)
                candidates=[page.url,*page.locator('link[rel="canonical"]').evaluate_all('(els)=>els.map(e=>e.href)'),
                    *page.locator('meta[property="og:url"]').evaluate_all('(els)=>els.map(e=>e.content)')]
                # Only links attached to the profile's own photo or name, never
                # arbitrary profile links (recommendations, connections, chat).
                self_links=page.evaluate(PROFILE_IDENTITY_LINKS)
                normalized=set()
                for value in [*candidates,*self_links]:
                    try:normalized.add(LinkedInChat.profile_key(value))
                    except ValueError:continue
                observations.append({'requested':target,'observed_urls':sorted(normalized),'self_links':self_links})
                if normalized-{alias,expected}:break
                if other in normalized:
                    matched=True;break
            if not matched:
                raise RuntimeError('Alternate LinkedIn profile URL could not be verified. Identity evidence: '+json.dumps(observations,ensure_ascii=False))
            cache.add(key);self.verified_aliases=cache
            evidence=self.ledger.meta('verified_recipient_aliases') or []
            evidence.append({'alias':alias,'expected':expected,'observations':observations,'at':now()})
            self.ledger.meta('verified_recipient_aliases',evidence)
            return True
        finally:
            if observations:self.ledger.meta('last_recipient_alias_check',{'alias':alias,'expected':expected,'observations':observations,'at':now()})
            page.close()

    def drafts(self):
        return self.ledger.meta('message_drafts') or {}

    def batch_snapshot(self):
        return {**super().batch_snapshot(),'config':self.config(),'drafts':self.drafts()}

    def scheduler_state(self):
        state=self.scheduler.state()
        state['start_estimate']={key:self.scheduler.start_estimate(dry,'message',spacing=not dry,working_hours=not dry) for key,dry in [('live',False),('dry',True)]}
        return state

    def command(self,cmd):
        action=cmd['action']
        if action=='pause' and getattr(self,'reconciling',False):
            self.running=False;self.reconciling=False;self.wait_until=0
            self.scheduler.clear_force();self.verified_aliases=set()
            if self.current:
                saved=self.ledger.get(self.current['url'])
                self.ledger.record(saved['url'],self.stage,'confirmed_sync_error' if saved['confirmed'] else 'ambiguous',
                    'Sent-message verification paused. No new message was sent; verification can be resumed.')
            self.current=None;self.stage='open'
            self.status='Verification paused. Click Verify sent message to resume checking; no resend.'
            return
        if action in ('start','pause'):
            self.verified_aliases=set();self.reconciling=False
        if action=='verify_message':
            if self.running:raise RuntimeError('Pause before verifying a previous send.')
            if cmd.get('dry',True):raise RuntimeError('Turn off dry-run to verify a sent message and synchronize CRM. No message will be sent.')
            url=canonical(cmd.get('url',''));row=self.ledger.get(url)
            if not row or not row['send_attempted'] or row['confirmed'] or not self.drafts().get(url,{}).get('text'):
                raise RuntimeError('Select an uncertain attempted message with a saved draft.')
            self.owner();self.scheduler.clear_force();self.verified_aliases=set()
            self.approved_batch=self.batch_request=None
            self.current=row;self.stage='verify_open';self.wait_until=0
            self.reconciling=True;self.running=True;self.dry=True
            self.status='Checking the existing sent message. No text will be entered and Send will not be clicked.'
            return
        if action=='sync':
            if self.running: raise RuntimeError('Pause before synchronizing confirmed messages.')
            if cmd.get('dry',True): raise RuntimeError('Turn off dry-run to synchronize confirmed messages.')
            self.owner();self.dry=False
            for row in self.ledger.rows():
                if row['confirmed'] and row['outcome']!='message_sent': self.sync_confirmed(row['url'])
            self.status='Confirmed messages synchronized to CRM; no LinkedIn clicks.'
            return
        if action=='save_message_node':
            if self.running: raise RuntimeError('Pause before editing the message node.')
            config={k:str(cmd.get('config',{}).get(k,'')).strip() for k in ('prompt_id','prompt','strategy','language','model','reasoning')}
            if not config['prompt']: raise RuntimeError('Choose or enter a message prompt.')
            if len(config['prompt'])+len(config['strategy'])>50000: raise RuntimeError('Prompt and strategy are too long.')
            self.ledger.meta('message_config',config)
            drafts=self.drafts()
            for row in self.ledger.rows():
                if not row['send_attempted']: drafts.pop(row['url'],None)
            self.ledger.meta('message_drafts',drafts)
            self.ledger.review_dry()
            self.approved_batch=self.batch_request=None
            self.status='Message node saved. Prepare drafts before live sending.'
            return
        if action=='start':
            if not self.config().get('prompt'): raise RuntimeError('Save a prompt in the message node first.')
            if not cmd.get('dry',True):
                self.ledger.review_dry()
                missing=[url for url in self.eligible_urls() if not self.drafts().get(url,{}).get('text')]
                if missing: raise RuntimeError('Prepare drafts in dry-run before reviewing the live batch.')
                if not cmd.get('batch'): raise RuntimeError('Message sends require review of the exact draft batch.')
        super().command(cmd)
        if action=='start' and self.batch_request:
            self.batch_request['drafts']={url:self.drafts()[url]['text'] for url in self.batch_request['urls']}
            self.status='Review every recipient and exact message below. Approve once to send this batch.'
        if action=='approve_batch':
            self.ledger.meta('last_batch_approval',{'urls':self.approved_batch['urls'],'approved_at':time.time(),
                'content':'Exact saved LinkedIn first-message drafts','snapshot':self.batch_snapshot()})
            self.status='Message batch approved for this workday, subject to shared activity limits.'
        if action=='pause': self.status='Paused. No further message clicks will be made.'

    def finish(self,outcome,detail=''):
        close_tab=outcome in ('dry_run','message_sent','skipped_message') and self.profile_page and not self.profile_page.is_closed()
        if close_tab:
            try:self.chat().close(self.current['url'])
            except Exception as exc:
                # Cleanup failure must not undo a confirmed delivery or discard a draft.
                close_tab=False
                detail+=' | Chat cleanup needs attention; tab left open: '+str(exc)
        super().finish(outcome,detail)
        if close_tab:
            self.profile_page.close();self.profile_page=None

    @staticmethod
    def already_messaged(row):
        return bool(row and (row.get('first_message_sent_at') or (row.get('message_count') or 0)>0 or row.get('status') in ('first message sent','message responded')))

    def generate(self,url,profile):
        config=self.config()
        frame=self.ui.locator('#crm').element_handle().content_frame()
        result=frame.evaluate('''async ({config,profile})=>{
          const {apiKey}=await chrome.storage.local.get('apiKey');
          return await window.sendRuntimeMessage('GENERATE_FREE_PROMPT',{payload:{apiKey:apiKey || '',
            prompt:config.prompt,strategyCore:config.strategy,language:config.language || 'Portuguese',
            includeProfile:true,includeStrategy:Boolean(config.strategy),profile,
            modelOverride:config.model,reasoningOverride:config.reasoning}});
        }''',{'config':config,'profile':profile})
        data=result.get('data') or {}
        if not result.get('ok') or not data.get('ok') or not str(data.get('text','')).strip():
            raise RuntimeError(str(result.get('error') or data.get('error') or 'No message generated'))
        drafts=self.drafts()
        drafts[url]={'text':data['text'].strip(),'generated_at':now(),
            'config_hash':hashlib.sha256(json.dumps(config,sort_keys=True).encode()).hexdigest()}
        self.ledger.meta('message_drafts',drafts)

    def sync_confirmed(self,url):
        if not self.ledger.get(url)['confirmed']: raise RuntimeError('No LinkedIn message confirmation; CRM was not changed.')
        self.owner()
        row=self.person_read(url)
        if not row: raise RuntimeError('CRM person is missing after message confirmation.')
        draft=self.drafts()[url]
        person_id=row['id']
        def save_text():
            result=self.rpc('DB_UPDATE_FIRST_MESSAGE',{'id':person_id,'linkedin_url':url,'first_message':draft['text'],'first_message_generated_at':draft['generated_at']})
            returned=result.get('row') if isinstance(result,dict) else None
            if not isinstance(returned,dict):
                raise RuntimeError('CRM text-save response is missing the updated record. The extension handler is outdated or incompatible; no sent status was changed.')
            if isinstance(returned,dict):
                checks={'record_id':person_id,'returned_id':returned.get('id'),'text_present':bool(returned.get('first_message')),'text_matches':returned.get('first_message')==draft['text']}
                self.ledger.meta('last_crm_text_write',{'url':url,'at':now(),**checks})
                if returned.get('id')!=person_id or returned.get('first_message')!=draft['text']:
                    raise RuntimeError('CRM text write did not return the saved message. Checks: '+json.dumps(checks))
        if row.get('first_message_sent_at') and row.get('first_message') and row.get('first_message')!=draft['text']:
            raise RuntimeError('Message confirmed, but CRM records different sent text. Review synchronization manually.')
        if row.get('first_message_sent_at') and not row.get('first_message'):
            # Repair a partial historical sync without incrementing/re-dating send.
            save_text()
        if not row.get('first_message_sent_at'):
            if self.already_messaged(row): raise RuntimeError('Message confirmed, but CRM has a later message state. Review synchronization manually.')
            save_text()
            self.rpc('DB_MARK_FIRST_MESSAGE_SENT',{'id':row['id'],'linkedin_url':url})
        result=self.rpc('DB_GET_INVITATION_BY_ID',{'id':person_id})
        row=result.get('row')
        if row and (row.get('id')!=person_id or canonical(row.get('linkedin_url',''))!=canonical(url)):
            raise RuntimeError('CRM verification returned a different person; no further changes made.')
        if not row or not row.get('first_message_sent_at') or row.get('first_message')!=draft['text']:
            checks={'person_found':bool(row),'sent_timestamp_present':bool(row and row.get('first_message_sent_at')),'text_matches':bool(row and row.get('first_message')==draft['text']),'text_present':bool(row and row.get('first_message'))}
            self.ledger.meta('last_crm_sync_check',{'url':url,**checks,'at':now()})
            raise RuntimeError('Message sent; CRM synchronization could not be verified. Checks: '+json.dumps(checks))
        self.ledger.record(url,'crm_sync','message_sent','LinkedIn message confirmed; CRM synchronized')

    def tick(self):
        self.review_interrupted=False
        if getattr(self,'reconciling',False):
            if time.time()<self.wait_until:return
            self.wait_until=0
            try:self.tick_verify()
            except ScheduleWait as exc:
                self.wait_until=exc.until
                self.status=f'Verification waiting: {exc}. Resumes {datetime.fromtimestamp(exc.until,SAO_PAULO):%d/%m/%Y %H:%M} (Sao Paulo). No new message will be sent.'
                if hasattr(self,'deadline'):self.deadline=max(self.deadline,time.monotonic())+max(0,exc.until-time.time())+30
                saved=self.ledger.get(self.current['url'])
                self.ledger.record(saved['url'],self.stage,'confirmed_sync_error' if saved['confirmed'] else 'ambiguous',self.status)
            return
        if time.monotonic()-self.last_warning_check>5:
            for page in self.context.pages:
                if 'linkedin.com/' in page.url:self.check_warning(page)
            self.last_warning_check=time.monotonic()
        if time.time()<self.wait_until: return
        self.wait_until=0
        self.current=self.current or self.ledger.next()
        if not self.current:
            self.running=False;self.approved_batch=None
            self.status='Message node finished. Review drafts/results; nothing else will start automatically.'
            return
        url=self.current['url']
        if not self.dry: self.check_batch()
        saved=self.ledger.get(url)
        if saved['step']!=self.stage and not saved['confirmed']:
            self.ledger.record(url,self.stage,'working')
        if self.stage not in ('message_confirm','message_sync'): self.scheduler.due('continuation',working_hours=not self.dry)
        self.check_warning(self.profile_page)
        if self.stage=='open':
            self.owner();self.person=self.person_read(url)
            if not self.person: self.finish('skipped_message','Person not found in CRM');return
            if self.already_messaged(self.person): self.finish('skipped_message','CRM records an existing message; first-message node skipped');return
            if self.dry and self.drafts().get(url,{}).get('text'):
                self.finish('dry_run','Saved draft retained for review; not regenerated');return
            self.scheduler.due('profile',spacing=not self.dry,working_hours=not self.dry)
            if not self.dry:self.scheduler.due('message',spacing=True)
            if not self.dry:self.scheduler.record('person_start',url)
            self.ledger.record(url,'open_profile','working')
            if not self.profile_page or self.profile_page.is_closed():self.profile_page=self.context.new_page()
            try:
                self.navigate(self.profile_page,url)
            except BrowserError:
                if not self.draft_from_snapshot(url): raise
                return
            self.deadline=time.monotonic()+45;self.stage='message_profile'
            self.status='Opening the profile and checking the connection.';return
        if self.stage=='message_profile':
            li=LinkedIn(self.profile_page)
            if li.load_state(url)!='ready':
                if time.monotonic()>self.deadline:
                    if self.draft_from_snapshot(url):return
                    raise RuntimeError('Profile did not load; no message sent.')
                return
            self.review_actions=LinkedIn.review_plan(45 if self.dry else self.scheduler.review_pace()['profile_seconds'])
            self.deadline=0;self.stage='message_browse';return
        if self.stage=='message_browse':
            if time.monotonic()<self.deadline:return
            if self.review_actions:
                self.deadline=time.monotonic()+LinkedIn(self.profile_page).review_step(self.review_actions.pop(0))
                self.status='Reading the profile before opening chat. Pause and Skip remain available.'
                return
            if not self.dry and self.profile_page.locator('[role="dialog"]:visible').filter(
                    has=self.profile_page.locator('[contenteditable="true"]:visible,textarea:visible')).count():
                self.chat().view(url)
            evidence=LinkedIn(self.profile_page).inspect(url,allow_message_chat=True)
            if evidence['state']!='connected':self.finish('skipped_message','Only existing first-degree connections can receive this node');return
            self.evidence=evidence
            if self.dry:
                self.stage='message_draft';return
            self.status='Opening the verified person’s chat.'
            self.chat().open(url)
            self.deadline=time.monotonic()+15;self.wait_until=time.time()+2;self.stage='message_chat';return
        if self.stage=='message_draft':
            if not self.dry:raise RuntimeError('Draft generation requires preparation mode.')
            self.status='Generating a personalized draft. No chat will be opened.';self.render()
            try:
                profile=self.extract(self.profile_page,'EXTRACT_PROFILE_CONTEXT')['profile']
            except (RuntimeError,BrowserError):
                if self.draft_from_snapshot(url):return
                raise
            if canonical(profile['url'])!=url:raise RuntimeError('Profile changed before message generation.')
            self.generate(url,profile)
            self.finish('dry_run','Draft ready for review; chat eligibility will be checked before sending')
            return
        chat=self.chat()
        if self.stage=='message_chat':
            try:
                ready=chat.first_message_ready(url)
            except ChatLoading as exc:
                if time.monotonic()>=self.deadline:raise RuntimeError('Chat did not become ready before typing. '+str(exc))
                self.status='Waiting for the LinkedIn chat composer to become ready.'
                return
            if not ready:self.finish('skipped_message','Existing conversation found; no first message sent');return
            if self.dry:raise RuntimeError('Chat checks belong to live sending, not draft preparation.')
            self.scheduler.due('message',spacing=True)
            if self.already_messaged(self.person_read(url)):self.finish('skipped_message','CRM message state changed; skipped');return
            self.check_batch()
            self.stage='message_send'
            chat.prepare(url,self.drafts()[url]['text'])
            return
        if self.stage=='message_send':
            self.check_batch();self.owner()
            self.scheduler.due('message',spacing=True)
            if self.already_messaged(self.person_read(url)):
                raise RuntimeError('CRM now records a message. Nothing sent; review the open draft manually.')
            # Persist intent before Send; all uncertainty is quarantined on restart.
            self.scheduler.record('message',url)
            self.ledger.record(url,'message_send','working',attempted=True)
            chat.send(url,self.drafts()[url]['text'])
            self.stage='message_confirm';self.deadline=time.monotonic()+20
            self.status='Waiting for LinkedIn to confirm the outgoing message.';return
        if self.stage=='message_confirm':
            if chat.confirmed(url,self.drafts()[url]['text']):
                self.ledger.record(url,'message_confirmation','confirmed','New outgoing chat message matches the approved text',confirmed=True)
                self.stage='message_sync';return
            if time.monotonic()>self.deadline:raise RuntimeError('Message send is uncertain. Inspect chat manually; it will not be retried automatically.')
            return
        if self.stage=='message_sync':
            self.sync_confirmed(url)
            self.finish('message_sent','Confirmed in LinkedIn and synchronized to CRM')

    def draft_from_snapshot(self,url):
        if not self.dry:return False
        profile=self.rpc('GET_PROFILE_SNAPSHOT',{'url':url}).get('profile')
        if not profile or canonical(profile['url'])!=url:return False
        self.generate(url,profile)
        self.finish('dry_run','Draft prepared using the saved LinkedIn profile; review before sending.')
        return True

    def tick_verify(self):
        url=self.current['url'];self.owner();self.check_warning(self.profile_page)
        saved=self.ledger.get(url)
        if saved['step']!=self.stage:
            self.ledger.record(url,self.stage,'confirmed' if saved['confirmed'] else 'ambiguous','Verifying existing message; no new send.')
        self.scheduler.due('continuation',working_hours=False)
        if self.stage=='verify_open':
            self.status='Opening the selected profile to verify an existing sent message.'
            self.scheduler.due('profile',working_hours=False)
            self.profile_page=self.context.new_page()
            self.navigate(self.profile_page,url)
            self.deadline=time.monotonic()+45;self.stage='verify_profile';return
        if self.stage=='verify_profile':
            if LinkedIn(self.profile_page).load_state(url)!='ready':
                if time.monotonic()>self.deadline:raise RuntimeError('Profile did not load for sent-message verification.')
                return
            self.status='Opening the existing chat; no message will be typed or sent.'
            self.chat().open(url,verification_only=True)
            self.deadline=time.monotonic()+30;self.stage='verify_chat';return
        if self.stage=='verify_chat':
            self.status='Checking recipient identity and looking for the saved outgoing message.'
            chat=self.chat()
            if chat.confirmed(url,self.drafts()[url]['text']):
                self.ledger.record(url,'message_confirmation','confirmed','Existing outgoing message verified; no new send',confirmed=True)
                self.stage='verify_sync';return
            if time.monotonic()>self.deadline:
                evidence=chat.confirmation_diagnostic()
                if not isinstance(evidence,dict):evidence={}
                self.ledger.meta('last_message_confirmation_check',{'url':url,'at':now(),**evidence})
                summary={key:value for key,value in evidence.items() if key!='chat_html'}
                raise RuntimeError('Existing sent message could not be confirmed. It was not resent. Checks: '+json.dumps(summary,ensure_ascii=True))
            return
        if self.stage=='verify_sync':
            self.status='Existing outgoing message confirmed. Updating CRM.'
            self.dry=False
            self.sync_confirmed(url)
            self.finish('message_sent','Existing message verified and CRM synchronized; no new send')
            self.running=False;self.reconciling=False
