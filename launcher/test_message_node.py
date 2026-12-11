"""Offline chat fixtures: no LinkedIn, CRM, or LLM requests."""
import tempfile,time,unittest
import json
from pathlib import Path
from unittest.mock import Mock,patch
from playwright.sync_api import sync_playwright
from ledger import Ledger
from message_node import MessageLedger,MessageRunner,PROFILE_IDENTITY_LINKS
from linkedin_chat import LinkedInChat,ChatLoading
from scheduler import Scheduler,ScheduleWait,SAO_PAULO
from datetime import datetime

URL='https://www.linkedin.com/in/fixture-person/'
TEXT='Hello person,\n\nA personalized paragraph.\n\nWould you like to talk?'

class ChatTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw=sync_playwright().start()
        cls.browser=cls.pw.chromium.launch(channel='chromium',headless=True)
    @classmethod
    def tearDownClass(cls):
        cls.browser.close();cls.pw.stop()
    def setUp(self):
        self.page=self.browser.new_page()
        self.page.set_content(f'''<div class="msg-overlay-conversation-bubble">
          <div class="msg-overlay-bubble-header"><a href="{URL}">Person</a></div>
          <div class="msg-s-message-list"></div>
          <div contenteditable="true" class="msg-form__contenteditable" style="min-height:80px;white-space:pre-wrap"></div>
          <button onclick="window.clicked=true">Enviar</button></div>''')
        pointer=Mock();pointer.mouse=lambda locator:locator.click()
        self.chat=LinkedInChat(self.page,pointer)
    def tearDown(self):self.page.close()
    def test_profile_message_link_binds_only_topcard_single_recipient(self):
        self.page.set_content('''<main><section><h1>Person</h1>
          <a href="https://www.linkedin.com/messaging/compose/?recipient=urn%3Ali%3Afsd_profile%3AACoRight">Enviar mensagem</a>
          </section><section><a href="https://www.linkedin.com/messaging/compose/?recipient=ACoWrong">Message</a></section></main>
          <div class="msg-overlay-conversation-bubble"><a href="https://www.linkedin.com/messaging/compose/?recipient=ACoChat">Message</a></div>''')
        self.assertEqual(self.page.evaluate(PROFILE_IDENTITY_LINKS),['https://www.linkedin.com/in/ACoRight/'])
        link=self.page.locator('main section').first.locator('a')
        for href in ['https://example.com/messaging/compose/?recipient=ACoRight',
                     'https://www.linkedin.com/messaging/compose/?recipient=ACoRight&recipient=ACoOther',
                     'https://www.linkedin.com/messaging/compose/?recipient=ACoRight,ACoOther']:
            link.evaluate('(e,url)=>e.href=url',href)
            self.assertEqual(self.page.evaluate(PROFILE_IDENTITY_LINKS),[])

    def test_confirmation_reports_missing_outgoing_markup(self):
        self.assertFalse(self.chat.confirmed(URL,TEXT))
        evidence=self.chat.confirmation_diagnostic()
        self.assertEqual(evidence['reason'],'no_server_identified_outgoing_message')
        self.assertEqual(evidence['eligible_outgoing_count'],0)

    def test_server_message_with_sent_indicator_without_self_class(self):
        self.echo()
        event=self.page.locator('.msg-s-event-listitem')
        event.evaluate('''e=>{
            e.classList.remove('msg-s-event-listitem--self');
            const indicator=document.createElement('span');
            indicator.className='msg-s-event-with-indicator__sending-indicator--sent';
            indicator.title='Enviado em 24/09/2026 ?s 15:05';e.append(indicator);
        }''')
        self.assertTrue(self.chat.confirmed(URL,TEXT))
        self.assertFalse(self.chat.confirmed(URL,'Different text'))
        event.locator('span').evaluate("e=>e.className='msg-s-event-with-indicator__sending-indicator--pending'")
        self.assertFalse(self.chat.confirmed(URL,TEXT))
        event.locator('span').evaluate("e=>e.className='msg-s-event-with-indicator__sending-indicator--sent'")
        event.evaluate("e=>e.removeAttribute('data-event-urn')")
        self.assertFalse(self.chat.confirmed(URL,TEXT))

    def test_close_chat_clicks_close_and_keeps_drafts(self):
        self.page.locator('.msg-overlay-conversation-bubble').evaluate('''e=>{
          const b=document.createElement('button');b.textContent='Fechar conversa com Person';
          b.onclick=()=>e.remove();e.append(b);
        }''')
        self.page.locator('[contenteditable]').fill('Unsent draft')
        with self.assertRaisesRegex(RuntimeError,'contains a draft'):self.chat.close(URL)
        self.assertEqual(self.page.locator('.msg-overlay-conversation-bubble').count(),1)
        self.page.locator('[contenteditable]').fill('')
        self.chat.close(URL)
        self.assertEqual(self.page.locator('.msg-overlay-conversation-bubble').count(),0)
        self.assertFalse(self.page.is_closed())

    def echo(self,urn='urn:li:msg_message:123',pending=False):
        self.page.evaluate('''({text,urn,pending})=>{
          document.querySelector('[contenteditable]').textContent='';
          const item=document.createElement('div');item.className='msg-s-event-listitem msg-s-event-listitem--self'+(pending?' msg-s-event-listitem--pending':'');
          item.dataset.eventUrn=urn;const body=document.createElement('p');body.className='msg-s-event-listitem__body';body.style.whiteSpace='pre-wrap';body.textContent=text;
          item.append(body);document.querySelector('.msg-s-message-list').append(item);
        }''',dict(text=TEXT,urn=urn,pending=pending))
    def test_exact_multiline_send_and_confirm(self):
        self.chat.prepare(URL,TEXT)
        self.assertFalse(self.page.evaluate('Boolean(window.clicked)'))
        self.chat.send(URL,TEXT)
        self.assertTrue(self.page.evaluate('window.clicked'))
        self.assertFalse(self.chat.confirmed(URL,TEXT))
        self.echo();self.assertTrue(self.chat.confirmed(URL,TEXT))
        self.assertEqual(self.chat.confirmation_details['message_id'],'urn:li:msg_message:123')
        self.assertFalse(self.chat.confirmed(URL,'different text'))

    def test_reply_monitor_requires_anchor_and_exact_sender(self):
        def incoming(urn, sender, body):
            self.page.evaluate('''({urn,sender,body})=>{
              const group=document.createElement('div');group.className='msg-s-message-group';
              const profile=document.createElement('a');profile.className='msg-s-message-group__profile-link';profile.href=sender;
              const event=document.createElement('div');event.className='msg-s-event-listitem';event.dataset.eventUrn=urn;
              const text=document.createElement('p');text.className='msg-s-event-listitem__body';text.textContent=body;
              group.append(profile,event);event.append(text);document.querySelector('.msg-s-message-list').append(group);
            }''',{'urn':urn,'sender':sender,'body':body})
        incoming('urn:li:msg_message:101',URL,'Before the campaign message')
        self.echo()
        incoming('urn:li:msg_message:102','https://www.linkedin.com/in/different-person/','Wrong sender')
        incoming('urn:li:msg_message:103',URL,'Thanks, let us talk.')
        self.echo('urn:li:msg_message:104')
        self.assertEqual(self.chat.replies_after(URL,'urn:li:msg_message:123'),
                         [{'id':'urn:li:msg_message:103','body':'Thanks, let us talk.'}])
        self.assertFalse(self.page.evaluate('Boolean(window.clicked)'))
        with self.assertRaisesRegex(RuntimeError,'confirmed campaign message'):
            self.chat.replies_after(URL,'urn:li:msg_message:101')
    def test_echo_without_server_identity_is_not_confirmation(self):
        self.echo('local-echo');self.assertFalse(self.chat.confirmed(URL,TEXT))
    def test_pending_message_is_not_confirmation(self):
        self.echo(pending=True);self.assertFalse(self.chat.confirmed(URL,TEXT))

    def test_confirmation_waits_through_loading_without_repeating_send(self):
        self.chat.prepare(URL,TEXT);self.chat.send(URL,TEXT)
        self.page.locator('.msg-overlay-conversation-bubble').evaluate('(e)=>e.insertAdjacentHTML("beforeend",\'<div role="progressbar">Loading</div>\')')
        self.assertFalse(self.chat.confirmed(URL,TEXT))
        self.page.locator('[role="progressbar"]').evaluate('(e)=>e.remove()')
        self.echo();self.assertTrue(self.chat.confirmed(URL,TEXT))

    def test_shared_extractor_loading_is_transient_only_for_confirmation(self):
        self.shadow_extractor()
        self.page.locator('#interop-outlet section').evaluate('(e)=>e.insertAdjacentHTML("beforeend",\'<div role="progressbar">Loading</div>\')')
        self.assertFalse(self.chat.confirmed(URL,TEXT))
        with self.assertRaisesRegex(RuntimeError,'loading'):self.chat.prepare(URL,TEXT)

    def test_absent_composer_is_loading_but_multiple_composers_are_not(self):
        self.shadow_extractor()
        editor=self.page.locator('#interop-outlet [contenteditable]')
        editor.evaluate('(e)=>e.hidden=true')
        with self.assertRaises(ChatLoading):self.chat.first_message_ready(URL)
        self.assertFalse(self.chat.confirmed(URL,TEXT))
        editor.evaluate('(e)=>{e.hidden=false;e.after(e.cloneNode(true));}')
        with self.assertRaises(RuntimeError) as caught:self.chat.first_message_ready(URL)
        self.assertNotIsInstance(caught.exception,ChatLoading)

    def test_mismatch_reports_invisible_character_and_retains_actual_text(self):
        expected='Hello person'
        actual='Hello\u00a0person'
        self.page.locator('[contenteditable]').fill(actual)
        with self.assertRaises(RuntimeError) as caught:self.chat.send(URL,expected)
        diagnostic=json.loads(str(caught.exception).split('Text comparison: ',1)[1])
        self.assertEqual(diagnostic['first_difference_index'],5)
        self.assertIn('U+00A0',diagnostic['actual_character'])
        self.assertTrue(diagnostic['whitespace_only'])
        self.assertEqual(diagnostic['actual_raw'],actual)
        self.assertFalse(self.page.evaluate('Boolean(window.clicked)'))

    def test_difference_identifies_added_break_and_missing_tail(self):
        diff=LinkedInChat.text_difference('Hello\n\nPerson','Hello\n\n\nPerson')
        self.assertTrue(diff['whitespace_only'])
        self.assertEqual(diff['changes'][0]['actual'],'\n')
        diff=LinkedInChat.text_difference('Hello person','Hello')
        self.assertEqual(diff['actual_character'],'END OF TEXT')
        self.assertFalse(diff['whitespace_only'])

    def test_rich_editor_extra_blank_lines_can_send_and_confirm(self):
        rendered=TEXT.replace('\n\n','\n\n\n\n\n')
        self.page.locator('[contenteditable]').fill(rendered)
        self.chat.send(URL,TEXT)
        self.assertTrue(self.page.evaluate('window.clicked'))
        self.echo()
        self.page.locator('.msg-s-event-listitem__body').evaluate('(e,t)=>e.textContent=t',rendered)
        self.assertTrue(self.chat.confirmed(URL,TEXT))

    def test_paragraph_tolerance_does_not_accept_content_or_boundary_changes(self):
        editor=self.page.locator('[contenteditable]')
        for changed in [TEXT.replace('person','someone'),TEXT.replace(',','!'),
                        TEXT.replace('\n\n',' '),TEXT.replace('\n\n','\n'),
                        TEXT.replace('personalized paragraph','personalized  paragraph')]:
            editor.fill(changed)
            with self.assertRaisesRegex(RuntimeError,'Text comparison'):self.chat.send(URL,TEXT)
        self.assertFalse(self.page.evaluate('Boolean(window.clicked)'))

    def shadow_extractor(self):
        source=(Path(__file__).resolve().parents[1]/'src/content/content.js').read_text(encoding='utf-8')
        source=source[source.index('function getLinkedInChatRoot()'):source.index('function extractChatHistoryFromInteropShadow()')]
        self.page.evaluate('window.cleanText=s=>String(s).replace(/\\s+/g," ").trim();'+source+';window.chatContext=extractLinkedInChatContext;')
        self.page.set_content('<div id="interop-outlet"></div>')
        self.page.evaluate('''url=>{
          const root=document.querySelector('#interop-outlet').attachShadow({mode:'open'});
          root.innerHTML='<section role="dialog"><h2>Nova mensagem</h2><span class="artdeco-pill">Person</span><a href="'+url+'">Person</a><div contenteditable="true" style="min-height:80px;white-space:pre-wrap"></div><button onclick="window.clicked=true">Enviar</button></section>';
        }''',URL)
        pointer=Mock();pointer.mouse=lambda loc:loc.click()
        self.chat=LinkedInChat(self.page,pointer,extract_context=lambda:self.page.evaluate('chatContext()'))

    def test_two_chats_selects_recipient_and_rejects_duplicates_or_cover(self):
        self.shadow_extractor()
        self.page.evaluate('''()=>{
          const root=document.querySelector('#interop-outlet').shadowRoot;
          const copy=root.querySelector('section').cloneNode(true);
          copy.querySelector('a').href='https://www.linkedin.com/in/someone-else/';root.prepend(copy);
        }''')
        result=self.page.evaluate('(url)=>chatContext([url])',URL)
        self.assertTrue(result['ok'],result)
        self.assertEqual(result['diag']['chatCount'],2)
        self.assertEqual(result['recipient_urls'],[URL])
        self.assertEqual(self.page.locator('[data-lef-chat-root="active"] a').get_attribute('href'),URL)
        self.page.locator('#interop-outlet section').first.locator('a').evaluate('(e,url)=>e.href=url',URL)
        self.assertFalse(self.page.evaluate('(url)=>chatContext([url])',URL)['ok'])
        self.page.locator('#interop-outlet section').evaluate_all("els=>els.forEach((e,i)=>e.style.cssText='position:fixed;left:10px;top:10px;width:300px;background:white;z-index:'+i)")
        self.assertTrue(self.page.evaluate('(url)=>chatContext([url])',URL)['ok'])
        self.page.locator('#interop-outlet section').first.evaluate("e=>e.style.cssText='position:fixed;left:-2000px;top:0;width:300px'")
        self.assertTrue(self.page.evaluate('(url)=>chatContext([url])',URL)['ok'])
        self.page.evaluate('''()=>{const cover=document.createElement('div');cover.style.cssText='position:fixed;inset:0;background:white;z-index:9999';document.body.append(cover);}''')
        result=self.page.evaluate('(url)=>chatContext([url])',URL)
        self.assertIn('covered',result['error'])

    def test_shared_shadow_extractor_locates_generic_chat_and_sends_exact_draft(self):
        self.shadow_extractor()
        self.assertTrue(self.chat.first_message_ready(URL))
        self.chat.prepare(URL,TEXT);self.chat.send(URL,TEXT)
        self.assertTrue(self.page.evaluate('window.clicked'))
        self.assertFalse(self.chat.confirmed(URL,TEXT))

    def test_shared_extractor_reports_missing_identity_and_unknown_history(self):
        self.shadow_extractor()
        self.page.locator('#interop-outlet a').evaluate('(e)=>e.remove()')
        with self.assertRaisesRegex(RuntimeError,'recipient profile link.*Details'):self.chat.view(URL)
        self.shadow_extractor()
        self.page.locator('#interop-outlet h2').evaluate('(e)=>e.textContent="Person"')
        with self.assertRaises(RuntimeError):self.chat.first_message_ready(URL)

    def test_shared_extractor_existing_message_and_group_are_not_empty(self):
        self.shadow_extractor()
        self.page.locator('#interop-outlet section').evaluate('(e)=>e.insertAdjacentHTML("beforeend","<p>Person enviou a seguinte mensagem</p>")')
        self.assertFalse(self.chat.first_message_ready(URL))
        self.shadow_extractor()
        self.page.locator('#interop-outlet section').evaluate('(e)=>e.insertAdjacentHTML("beforeend",\'<span class="artdeco-pill">Other person</span>\')')
        with self.assertRaisesRegex(RuntimeError,'Multiple'):self.chat.first_message_ready(URL)

    def test_shared_extractor_normalizes_accented_recipient_urls(self):
        self.shadow_extractor()
        self.page.locator('#interop-outlet a').evaluate('(e)=>e.href="https://www.linkedin.com/in/érica-rocha/?tracking=1"')
        self.assertTrue(self.chat.first_message_ready('https://www.linkedin.com/in/%C3%A9rica-rocha/'))

    def test_alternate_recipient_requires_verified_mapping(self):
        self.shadow_extractor()
        alias='https://www.linkedin.com/in/ACoFixture/'
        self.page.locator('#interop-outlet a').evaluate('(e,url)=>e.href=url',alias)
        with self.assertRaisesRegex(RuntimeError,'mismatch'):self.chat.view(URL)
        self.chat.resolve_recipient=Mock(return_value=False)
        with self.assertRaisesRegex(RuntimeError,'mismatch'):self.chat.view(URL)
        self.chat.resolve_recipient=Mock(return_value=True)
        self.assertTrue(self.chat.first_message_ready(URL))
        self.chat.resolve_recipient.assert_called_once_with(alias,URL)

    def test_verification_only_opens_existing_history_without_typing(self):
        self.echo()
        self.chat.open(URL,verification_only=True)
        self.assertFalse(self.page.evaluate('Boolean(window.clicked)'))
        self.assertTrue(self.chat.confirmed(URL,TEXT))
    def test_new_message_composer_without_history_can_prepare_and_send(self):
        self.page.locator('.msg-s-message-list').evaluate('(e)=>e.remove()')
        self.page.locator('.msg-overlay-bubble-header').evaluate('(e)=>e.textContent="Nova mensagem"')
        self.page.locator('.msg-overlay-conversation-bubble').evaluate('''(e,url)=>{
          e.setAttribute('role','dialog');
          const chip=document.createElement('span');chip.className='msg-connections-typeahead__recipient';chip.textContent='Person';e.append(chip);
          const card=document.createElement('div');card.className='msg-conversation-card';const a=document.createElement('a');a.href=url;a.textContent='Person';card.append(a);e.append(card);
        }''',URL)
        self.chat.open(URL)
        self.chat.prepare(URL,TEXT);self.chat.send(URL,TEXT)
        self.assertTrue(self.page.evaluate('window.clicked'))
        self.assertFalse(self.chat.confirmed(URL,TEXT))
    def test_missing_history_without_new_composer_evidence_stops(self):
        self.page.locator('.msg-s-message-list').evaluate('(e)=>e.remove()')
        with self.assertRaisesRegex(RuntimeError,'unsupported'):self.chat.prepare(URL,TEXT)
    def test_message_action_supports_link_and_dialog_exception_is_scoped(self):
        from linkedin import LinkedIn
        self.page.route('**/*',lambda route:route.fulfill(body='<html></html>'))
        self.page.goto(URL)
        self.page.set_content('<main><section><h1>Person</h1><span class="dist-value">1st</span><a href="#" onclick="window.opened=true">Enviar mensagem</a></section></main><div class="msg-overlay-conversation-bubble" role="dialog">Chat</div>')
        li=LinkedIn(self.page)
        with self.assertRaisesRegex(RuntimeError,'dialog'):li.inspect(URL)
        self.assertEqual(li.inspect(URL,allow_message_chat=True)['state'],'connected')
        self.page.locator('.msg-overlay-conversation-bubble').evaluate('(e)=>e.remove()')
        pointer=Mock();pointer.header=li.header;pointer.unique=li.unique;pointer.mouse=lambda loc:loc.click()
        LinkedInChat(self.page,pointer).open(URL)
        self.assertTrue(self.page.evaluate('window.opened'))
        self.page.evaluate('()=>document.body.insertAdjacentHTML("beforeend",\'<div role="dialog">Unknown dialog</div>\')')
        with self.assertRaisesRegex(RuntimeError,'dialog'):li.inspect(URL,allow_message_chat=True)
    def test_wrong_or_multiple_recipients_refused(self):
        with self.assertRaisesRegex(RuntimeError,'recipient URL'):self.chat.prepare(URL.replace('fixture-person','other'),TEXT)
        self.page.locator('.msg-overlay-bubble-header').evaluate('(e)=>e.insertAdjacentHTML("beforeend",\'<a href="https://www.linkedin.com/in/other/">Other</a>\')')
        with self.assertRaisesRegex(RuntimeError,'recipient URL'):self.chat.prepare(URL,TEXT)
    def test_existing_history_and_user_draft_preserved(self):
        self.echo();self.assertFalse(self.chat.first_message_ready(URL))
        self.page.locator('[contenteditable]').fill('User draft')
        with self.assertRaisesRegex(RuntimeError,'not overwritten'):self.chat.prepare(URL,TEXT)
        self.assertEqual(self.page.locator('[contenteditable]').inner_text(),'User draft')
    def test_mutated_draft_and_loading_history_refused(self):
        self.chat.prepare(URL,TEXT)
        with self.assertRaisesRegex(RuntimeError,'changed'):self.chat.send(URL,'other')
        self.page.locator('.msg-overlay-conversation-bubble').evaluate('(e)=>e.insertAdjacentHTML("beforeend",\'<div role="progressbar">Loading</div>\')')
        with self.assertRaisesRegex(RuntimeError,'still loading'):self.chat.send(URL,TEXT)

class NodeTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
        self.common=Ledger(self.root/'invitations.db')
        self.ledger=MessageLedger(self.root/'messages.db',self.common)
        self.ledger.snapshot([URL],'owner')
        self.runner=MessageRunner(Mock(),Mock(),self.ledger,Scheduler(self.common))
        self.runner.context.pages=[]
        self.runner.owner=Mock(return_value='owner')
        self.runner.person_read=Mock(return_value={'id':'person','linkedin_url':URL})
        self.runner.check_warning=Mock();self.runner.check_batch=Mock();self.runner.render=Mock()
        self.runner.scheduler.due=Mock()
        self.runner.current=self.ledger.next();self.runner.running=True
        self.runner.profile_page=Mock();self.runner.profile_page.is_closed.return_value=False
        self.ledger.meta('message_drafts',{URL:{'text':TEXT,'generated_at':'2026-09-23T12:00:00Z'}})
        self.runner.rpc=Mock(side_effect=lambda kind,payload: {'row':{'id':'person','linkedin_url':URL,**self.runner.person_read(URL)}} if kind=='DB_GET_INVITATION_BY_ID' else {'ok':True,'row':{'id':'person','first_message':payload.get('first_message')}})
    def tearDown(self):
        self.ledger.db.close();self.common.db.close();self.temp.cleanup()
    def test_independent_queue_shared_hold_and_budget(self):
        self.assertFalse(self.common.rows())
        self.ledger.meta('execution_hold','warning')
        self.assertEqual(self.common.meta('execution_hold'),'warning')
        self.assertIs(self.runner.scheduler.ledger,self.common)
    def test_send_intent_precedes_click_and_restart_blocks_retry(self):
        self.runner.dry=False;self.runner.stage='message_send'
        with patch('message_node.LinkedInChat') as cls:
            cls.return_value.send.side_effect=lambda *_:self.assertTrue(self.ledger.get(URL)['send_attempted'])
            self.runner.tick();cls.return_value.send.assert_called_once_with(URL,TEXT)
        self.assertFalse(self.ledger.get(URL)['confirmed'])
        self.runner.rpc.assert_not_called()
        self.ledger.db.close();self.ledger=MessageLedger(self.root/'messages.db',self.common)
        self.assertEqual(self.ledger.get(URL)['outcome'],'ambiguous')
        self.assertIsNone(self.ledger.next())
        self.assertEqual(len(self.runner.scheduler.usage('message')),1)
    def test_crm_write_requires_confirmed_send_and_uses_existing_operations(self):
        with self.assertRaisesRegex(RuntimeError,'No LinkedIn'):self.runner.sync_confirmed(URL)
        self.runner.rpc.assert_not_called()
        self.ledger.record(URL,'confirmation','confirmed',attempted=True,confirmed=True)
        self.runner.person_read.side_effect=[{'id':'person','linkedin_url':URL},{'first_message_sent_at':'now','first_message':TEXT}]
        self.runner.sync_confirmed(URL)
        self.assertEqual([c.args[0] for c in self.runner.rpc.call_args_list],['DB_UPDATE_FIRST_MESSAGE','DB_MARK_FIRST_MESSAGE_SENT','DB_GET_INVITATION_BY_ID'])
        self.assertEqual(self.ledger.get(URL)['outcome'],'message_sent')
    def test_finish_closes_chat_before_tab_and_preserves_confirmation_on_cleanup_failure(self):
        order=[]
        self.runner.profile_page.close.side_effect=lambda:order.append('tab')
        with patch.object(self.runner,'chat') as chat:
            chat.return_value.close.side_effect=lambda url:order.append('chat')
            self.runner.finish('message_sent')
        self.assertEqual(order,['chat','tab'])
        self.runner.current=self.ledger.get(URL)
        self.runner.profile_page=Mock();self.runner.profile_page.is_closed.return_value=False
        with patch.object(self.runner,'chat') as chat:
            chat.return_value.close.side_effect=RuntimeError('Close button missing')
            self.runner.finish('message_sent')
        self.runner.profile_page.close.assert_not_called()
        self.assertEqual(self.ledger.get(URL)['outcome'],'message_sent')
        self.assertIn('tab left open',self.ledger.get(URL)['error'])

    def test_partial_crm_sync_repairs_missing_text_without_re_marking_sent(self):
        self.ledger.record(URL,'confirmation','confirmed',attempted=True,confirmed=True)
        self.runner.person_read.side_effect=[{'id':'person','first_message_sent_at':'original-date','first_message':None},
            {'id':'person','first_message_sent_at':'original-date','first_message':TEXT}]
        self.runner.sync_confirmed(URL)
        self.assertEqual([c.args[0] for c in self.runner.rpc.call_args_list],['DB_UPDATE_FIRST_MESSAGE','DB_GET_INVITATION_BY_ID'])
        self.assertEqual(self.runner.rpc.call_args.args[1]['id'],'person')
        self.assertEqual(self.ledger.get(URL)['outcome'],'message_sent')

    def test_text_write_response_reports_missing_text_before_marking_sent(self):
        self.ledger.record(URL,'confirmation','confirmed',attempted=True,confirmed=True)
        self.runner.person_read.return_value={'id':'person','linkedin_url':URL}
        self.runner.rpc.return_value={'ok':True,'row':{'id':'person','first_message':None}}
        self.runner.rpc.side_effect=None
        with self.assertRaisesRegex(RuntimeError,'text write did not return'):self.runner.sync_confirmed(URL)
        self.assertEqual(self.runner.rpc.call_count,1)
        self.assertFalse(self.ledger.meta('last_crm_text_write')['text_matches'])

    def test_crm_sync_does_not_overwrite_different_sent_text(self):
        self.ledger.record(URL,'confirmation','confirmed',attempted=True,confirmed=True)
        self.runner.person_read.return_value={'id':'person','first_message_sent_at':'original-date','first_message':'Different message'}
        with self.assertRaisesRegex(RuntimeError,'different sent text'):self.runner.sync_confirmed(URL)
        self.runner.rpc.assert_not_called()

    def test_ambiguous_timeout_does_not_update_crm(self):
        self.runner.dry=False;self.runner.stage='message_confirm';self.runner.deadline=0
        self.ledger.record(URL,'message_send','working',attempted=True)
        with patch('message_node.LinkedInChat') as cls:
            cls.return_value.confirmed.return_value=False
            with self.assertRaisesRegex(RuntimeError,'uncertain'):self.runner.tick()
        self.runner.rpc.assert_not_called()
    def test_existing_crm_message_skips_before_navigation(self):
        self.runner.person_read.return_value={'first_message_sent_at':'yesterday'}
        self.runner.navigate=Mock();self.runner.tick()
        self.assertEqual(self.ledger.get(URL)['outcome'],'skipped_message')
        self.runner.navigate.assert_not_called()
    def test_dry_run_saves_draft_without_send_or_crm_write(self):
        self.runner.stage='message_draft';self.runner.extract=Mock(return_value={'profile':{'url':URL,'name':'Person'}})
        frame=self.runner.ui.locator.return_value.element_handle.return_value.content_frame.return_value
        frame.evaluate.return_value={'ok':True,'data':{'ok':True,'text':TEXT}}
        with patch('message_node.LinkedInChat') as cls:
            cls.return_value.first_message_ready.return_value=True
            self.runner.tick();cls.return_value.open.assert_not_called();cls.return_value.send.assert_not_called();cls.return_value.prepare.assert_not_called()
        self.assertEqual(self.ledger.get(URL)['outcome'],'dry_run')
        self.assertEqual(self.runner.drafts()[URL]['text'],TEXT)
        self.runner.rpc.assert_not_called()
    def test_snapshot_used_only_for_drafting_when_extraction_fails(self):
        self.runner.stage='message_draft'
        self.runner.extract=Mock(side_effect=RuntimeError('Profile unavailable'))
        profile={'url':URL,'name':'Person','about':'Saved fixture'}
        self.runner.rpc=Mock(return_value={'profile':profile})
        self.runner.generate=Mock()
        self.runner.tick()
        self.runner.generate.assert_called_once_with(URL,profile)
        self.runner.rpc.assert_called_once_with('GET_PROFILE_SNAPSHOT',{'url':URL})
        self.runner.dry=False
        self.assertFalse(self.runner.draft_from_snapshot(URL))

    def test_settings_change_invalidates_drafts_and_approval(self):
        self.runner.running=False
        self.ledger.record(URL,'draft','dry_run')
        self.runner.approved_batch={'old':True}
        before=self.runner.batch_snapshot()
        self.runner.command({'action':'save_message_node','config':{'prompt':'New prompt'}})
        self.assertNotEqual(before,self.runner.batch_snapshot())
        self.assertEqual(self.runner.drafts(),{})
        self.assertIsNone(self.runner.approved_batch)
        self.assertEqual(self.ledger.get(URL)['outcome'],'queued')

    def test_changed_text_revokes_content_bound_approval(self):
        from main import Runner
        self.runner.linkedin_session=Mock(return_value='session')
        self.runner.approved_batch={'expires':time.time()+60,'owner':'owner','session':'session','urls':[URL],'snapshot':self.runner.batch_snapshot()}
        Runner.check_batch(self.runner)
        self.ledger.meta('message_drafts',{URL:{'text':'changed'}})
        with self.assertRaisesRegex(RuntimeError,'changed'):Runner.check_batch(self.runner)

    def test_different_sent_crm_text_is_not_overwritten(self):
        self.ledger.record(URL,'confirmation','confirmed',attempted=True,confirmed=True)
        self.runner.person_read.return_value={'id':'person','first_message_sent_at':'now','first_message':'Another message'}
        with self.assertRaisesRegex(RuntimeError,'different sent text'):self.runner.sync_confirmed(URL)
        self.runner.rpc.assert_not_called()

    def test_non_connection_skips_before_chat(self):
        self.runner.stage='message_browse';self.runner.review_actions=[];self.runner.deadline=0
        with patch('message_node.LinkedIn') as cls,patch('message_node.LinkedInChat') as chat:
            cls.return_value.inspect.return_value={'state':'pending'}
            self.runner.tick();chat.return_value.open.assert_not_called();chat.return_value.send.assert_not_called()
        self.assertEqual(self.ledger.get(URL)['outcome'],'skipped_message')

    def test_non_composer_dialog_does_not_trigger_premature_chat_lookup(self):
        self.runner.dry=False;self.runner.stage='message_browse';self.runner.review_actions=[];self.runner.deadline=0
        self.runner.profile_page.locator.return_value.filter.return_value.count.return_value=0
        with patch('message_node.LinkedIn') as li,patch('message_node.LinkedInChat') as chat:
            li.return_value.inspect.return_value={'state':'connected'}
            self.runner.tick()
            chat.return_value.view.assert_not_called()
            chat.return_value.open.assert_called_once_with(URL)
        self.assertEqual(self.runner.stage,'message_chat')

    def test_composer_load_wait_is_bounded_and_never_sends(self):
        self.runner.dry=False;self.runner.stage='message_chat';self.runner.deadline=time.monotonic()+15
        with patch('message_node.LinkedInChat') as chat:
            chat.return_value.first_message_ready.side_effect=ChatLoading('Still loading')
            self.runner.tick()
            self.assertEqual(self.runner.stage,'message_chat')
            chat.return_value.prepare.assert_not_called();chat.return_value.send.assert_not_called()
            self.runner.deadline=0
            with self.assertRaisesRegex(RuntimeError,'before typing'):self.runner.tick()
        self.assertFalse(self.ledger.get(URL)['send_attempted'])

    def test_connected_preparation_never_opens_chat(self):
        self.runner.stage='message_browse';self.runner.review_actions=[];self.runner.deadline=0
        with patch('message_node.LinkedIn') as cls,patch('message_node.LinkedInChat') as chat:
            cls.return_value.inspect.return_value={'state':'connected'}
            self.runner.tick();chat.return_value.open.assert_not_called();chat.return_value.send.assert_not_called()
        self.assertEqual(self.runner.stage,'message_draft')

    def test_preparation_does_not_reserve_live_spacing(self):
        self.ledger.meta('message_drafts',{})
        self.runner.navigate=Mock()
        self.runner.tick()
        self.runner.scheduler.due.assert_any_call('profile',spacing=False,working_hours=False)
        self.assertEqual(self.runner.scheduler.usage('person_start'),[])
        self.assertEqual(self.runner.scheduler.usage('message'),[])

    def test_saved_draft_survives_requeue_without_regeneration(self):
        self.runner.navigate=Mock();self.runner.generate=Mock()
        self.runner.tick()
        self.runner.navigate.assert_not_called();self.runner.generate.assert_not_called()
        self.assertEqual(self.runner.drafts()[URL]['text'],TEXT)
        self.assertEqual(self.ledger.get(URL)['outcome'],'dry_run')

    def test_force_current_wait_is_one_person_and_does_not_retry_attempt(self):
        self.runner.wait_until=time.time()+3600
        self.ledger.record(URL,'schedule_wait','working')
        self.runner.command({'action':'force_start'})
        self.assertEqual(self.runner.wait_until,0)
        self.assertGreater(self.runner.scheduler.force_until,time.time())
        self.runner.finish('dry_run')
        self.assertEqual(self.runner.scheduler.force_until,0)
        self.runner.current=self.ledger.get(URL)
        self.runner.wait_until=time.time()+3600
        self.ledger.record(URL,'schedule_wait','ambiguous',attempted=True)
        with self.assertRaisesRegex(RuntimeError,'attempted'):self.runner.command({'action':'force_start'})

    def test_live_force_still_checks_batch_approval(self):
        self.runner.dry=False;self.runner.wait_until=time.time()+3600
        self.ledger.record(URL,'schedule_wait','working')
        self.runner.check_batch.side_effect=RuntimeError('Approval expired')
        with self.assertRaisesRegex(RuntimeError,'Approval'):self.runner.command({'action':'force_start'})
        self.assertEqual(self.runner.scheduler.force_until,0)

    def test_original_error_survives_restart_and_restores_overwritten_message(self):
        self.ledger.record(URL,'message_confirm','ambiguous','Recipient URL mismatch',attempted=True)
        self.ledger.db.close();self.ledger=MessageLedger(self.root/'messages.db',self.common)
        self.assertEqual(self.ledger.get(URL)['error'],'Recipient URL mismatch')
        self.ledger.db.execute("update profiles set error='Interrupted after send intent; manual review required'")
        self.ledger.db.commit();self.ledger.db.close()
        self.ledger=MessageLedger(self.root/'messages.db',self.common)
        self.assertEqual(self.ledger.get(URL)['error'],'Recipient URL mismatch')
        self.assertIsNone(self.ledger.next())

    def test_alias_uses_current_profile_message_link_without_new_tab(self):
        alias='https://www.linkedin.com/in/ACoFixture/'
        self.runner.profile_page.url=URL
        self.runner.profile_page.evaluate.return_value=[alias]
        self.assertTrue(self.runner.resolve_recipient(alias,URL))
        self.runner.context.new_page.assert_not_called()
        self.assertEqual(self.runner.scheduler.usage('profile'),[])

    def test_alias_requires_matching_loaded_profile_canonical_metadata(self):
        alias='https://www.linkedin.com/in/ACoFixture/'
        page=Mock();page.url=alias
        page.evaluate.return_value=[]
        page.locator.side_effect=lambda selector:Mock(evaluate_all=Mock(return_value=[URL] if selector.startswith('link') else []))
        self.runner.context.new_page.return_value=page
        with patch('message_node.LinkedIn'):
            self.assertTrue(self.runner.resolve_recipient(alias,URL))
            with self.assertRaisesRegex(RuntimeError,'Identity evidence'):
                self.runner.resolve_recipient(alias,URL.replace('fixture-person','other'))
        self.assertEqual(len(self.runner.scheduler.usage('profile')),2)
        page.close.assert_called()
        self.assertTrue(self.ledger.meta('verified_recipient_aliases'))

    def test_alias_resolves_in_reverse_from_own_profile_link(self):
        alias='https://www.linkedin.com/in/ACoFixture/'
        page=Mock();page.url=alias
        page.goto.side_effect=lambda url,**kwargs:setattr(page,'url',url)
        page.locator.side_effect=lambda selector:Mock(evaluate_all=Mock(side_effect=lambda *_:[page.url] if selector.startswith('link') else []))
        page.evaluate.side_effect=lambda *_:[alias] if page.url==URL else [alias]
        self.runner.context.new_page.return_value=page
        self.assertTrue(self.runner.resolve_recipient(alias,URL))
        self.assertEqual(page.goto.call_count,2)
        self.assertEqual(self.ledger.meta('last_recipient_alias_check')['observations'][1]['requested'],URL)
        self.assertEqual(len(self.runner.scheduler.usage('profile')),2)

    def test_unproven_alias_keeps_diagnostics_and_never_becomes_trusted(self):
        alias='https://www.linkedin.com/in/ACoFixture/'
        page=Mock();page.url=alias
        page.goto.side_effect=lambda url,**kwargs:setattr(page,'url',url)
        page.locator.side_effect=lambda selector:Mock(evaluate_all=Mock(side_effect=lambda *_:[page.url] if selector.startswith('link') else []))
        page.evaluate.return_value=[]
        self.runner.context.new_page.return_value=page
        with self.assertRaisesRegex(RuntimeError,'Identity evidence'):self.runner.resolve_recipient(alias,URL)
        self.assertFalse(self.ledger.meta('verified_recipient_aliases'))
        self.assertEqual(len(self.ledger.meta('last_recipient_alias_check')['observations']),2)

    def test_recovery_checks_existing_message_and_syncs_without_sending(self):
        self.runner.running=False;self.runner.navigate=Mock()
        self.ledger.record(URL,'message_confirm','ambiguous','Unconfirmed',attempted=True)
        self.runner.command({'action':'verify_message','url':URL,'dry':False})
        with patch('message_node.LinkedIn') as li,patch('message_node.LinkedInChat') as chat:
            li.return_value.load_state.return_value='ready'
            chat.return_value.confirmed.return_value=True
            self.runner.tick();self.runner.tick();self.runner.tick()
            chat.return_value.open.assert_called_once_with(URL,verification_only=True)
            self.assertTrue(self.ledger.get(URL)['confirmed'])
            self.runner.person_read.side_effect=[{'id':'person','linkedin_url':URL},{'first_message_sent_at':'now','first_message':TEXT}]
            self.runner.tick()
            chat.return_value.prepare.assert_not_called();chat.return_value.send.assert_not_called()
        self.assertEqual(self.ledger.get(URL)['outcome'],'message_sent')
        self.assertEqual(self.runner.scheduler.usage('message'),[])
        self.assertFalse(self.runner.running)

    def test_recovery_limit_waits_without_new_tabs_or_losing_recovery_mode(self):
        self.runner.running=False
        self.ledger.record(URL,'message_confirm','ambiguous','Unconfirmed',attempted=True)
        self.runner.command({'action':'verify_message','url':URL,'dry':False})
        limit=ScheduleWait('Profile rolling 12-hour limit reached',time.time()+3600)
        with patch.object(self.runner.scheduler,'due',side_effect=limit):
            self.runner.tick()
        self.assertTrue(self.runner.running)
        self.assertTrue(self.runner.reconciling)
        self.assertEqual(self.runner.stage,'verify_open')
        self.assertIn('Verification waiting',self.ledger.get(URL)['error'])
        self.assertIn('12-hour limit',self.runner.status)
        self.runner.context.new_page.assert_not_called()
        self.runner.tick()
        self.runner.context.new_page.assert_not_called()
        self.runner.rpc.assert_not_called()
        self.runner.wait_until=0
        self.runner.tick_verify=Mock()
        self.runner.tick()
        self.runner.tick_verify.assert_called_once()
        self.runner.command({'action':'pause'})
        self.assertFalse(self.runner.running)
        self.assertIn('verification paused',self.ledger.get(URL)['error'])
        self.assertTrue(self.ledger.get(URL)['send_attempted'])
        self.assertFalse(self.ledger.get(URL)['confirmed'])

    def test_failed_recovery_never_writes_crm_or_sends(self):
        self.runner.running=False
        self.ledger.record(URL,'message_confirm','ambiguous','Unconfirmed',attempted=True)
        self.runner.command({'action':'verify_message','url':URL,'dry':False})
        self.runner.stage='verify_chat';self.runner.deadline=0
        with patch('message_node.LinkedInChat') as chat:
            chat.return_value.confirmed.return_value=False
            with self.assertRaisesRegex(RuntimeError,'not resent'):self.runner.tick()
            chat.return_value.send.assert_not_called()
        self.runner.rpc.assert_not_called()
        self.assertFalse(self.ledger.get(URL)['confirmed'])

    def test_recovery_requires_live_mode_before_crm_reconciliation(self):
        self.runner.running=False
        self.ledger.record(URL,'message_confirm','ambiguous','Unconfirmed',attempted=True)
        with self.assertRaisesRegex(RuntimeError,'Turn off dry-run'):
            self.runner.command({'action':'verify_message','url':URL,'dry':True})
        self.runner.rpc.assert_not_called()
        self.assertFalse(self.runner.running)

class MessageScheduleTests(unittest.TestCase):
    def test_force_bypasses_schedule_without_resetting_counts_or_warning_hold(self):
        with tempfile.TemporaryDirectory() as path:
            ledger=Ledger(Path(path)/'journal.db')
            now=datetime(2026,9,26,22,tzinfo=SAO_PAULO).timestamp()
            s=Scheduler(ledger,lambda:now)
            for _ in range(10):s.record('message',URL)
            with self.assertRaises(ScheduleWait):s.due('message',spacing=True)
            s.force_once();s.due('message',spacing=True)
            self.assertEqual(len(s.usage('message')),10)
            ledger.meta('execution_hold','Warning')
            with self.assertRaises(RuntimeError):s.due('message',spacing=True)
            ledger.meta('execution_hold','')
            now+=601
            with self.assertRaises(ScheduleWait):s.due('message',spacing=True)
            ledger.db.close()
    def test_night_and_weekend_preparation_keeps_browsing_budget_and_live_hours(self):
        with tempfile.TemporaryDirectory() as path:
            ledger=Ledger(Path(path)/'journal.db')
            now=datetime(2026,9,26,22,tzinfo=SAO_PAULO).timestamp()
            s=Scheduler(ledger,lambda:now)
            self.assertEqual(s.start_estimate(True,'message',spacing=False,working_hours=False)['at'],now)
            s.due('continuation',working_hours=False)
            s.visit(URL,working_hours=False)
            self.assertEqual(len(s.usage('profile')),1)
            with self.assertRaises(ScheduleWait):s.visit(URL)
            with self.assertRaises(ScheduleWait):s.due('message',spacing=True)
            for _ in range(s.settings['profiles']-1):s.record('profile',URL)
            estimate=s.start_estimate(True,'message',spacing=False,working_hours=False)
            self.assertEqual(estimate['at'],now+24*3600)
            ledger.meta('execution_hold','Warning')
            with self.assertRaises(RuntimeError):s.visit(URL,working_hours=False)
            ledger.db.close()

    def test_preparation_ignores_send_gap_but_retains_limits_and_holds(self):
        with tempfile.TemporaryDirectory() as path:
            ledger=Ledger(Path(path)/'journal.db')
            now=datetime(2026,9,23,10,tzinfo=SAO_PAULO).timestamp()
            s=Scheduler(ledger,lambda:now)
            s.record('message',URL)
            self.assertEqual(s.start_estimate(True,'message',spacing=False)['reason'],'Ready now')
            self.assertGreater(s.start_estimate(False,'message')['at'],now)
            for _ in range(s.settings['profiles']):s.record('profile',URL)
            self.assertGreater(s.start_estimate(True,'message',spacing=False)['at'],now)
            ledger.meta('execution_hold','Warning')
            self.assertIsNone(s.start_estimate(True,'message',spacing=False)['at'])
            ledger.db.close()

    def test_shared_spacing_and_message_cap(self):
        with tempfile.TemporaryDirectory() as path:
            ledger=Ledger(Path(path)/'journal.db')
            now=datetime(2026,9,23,10,tzinfo=SAO_PAULO).timestamp()
            s=Scheduler(ledger,lambda:now)
            s.record('invite',URL)
            with self.assertRaises(ScheduleWait):s.due('message',spacing=True)
            now+=3600
            s.due('message',spacing=True)
            for _ in range(10):s.record('message',URL)
            with self.assertRaises(ScheduleWait):s.due('message')
            with self.assertRaises(ScheduleWait):s.due('invite',spacing=True)
            ledger.db.close()

if __name__=='__main__':unittest.main()
