"""Visible LinkedIn chat actions. Unknown layouts fail before sending."""
import re
import json
import difflib
import unicodedata
from urllib.parse import quote,unquote
from ledger import canonical
from linkedin import LinkedIn


class ChatLoading(RuntimeError):
    """Transient chat loading; confirmation may poll without repeating Send."""


class LinkedInChat:
    def __init__(self, page, pointer=None, extract_context=None, resolve_recipient=None):
        self.page = page
        self.pointer = pointer or LinkedIn(page)
        self.extract_context = extract_context
        self.history_state = None
        self.resolve_recipient=resolve_recipient

    @staticmethod
    def profile_key(url):
        value=canonical(url)
        slug=value.rstrip('/').rsplit('/',1)[1]
        return 'https://www.linkedin.com/in/'+quote(unicodedata.normalize('NFC',unquote(slug)),safe='-._~')+'/'

    def open(self, url=None, verification_only=False):
        existing=self.page.locator('.msg-overlay-conversation-bubble:visible,[data-lef-chat-root="active"]:visible').filter(
            has=self.page.locator('[contenteditable="true"]:visible,textarea:visible'))
        if existing.count():
            if not url:raise RuntimeError('Close existing LinkedIn chat windows before starting this node.')
            # Resume only a verified empty composer for this exact recipient.
            if verification_only:self.view(url)
            elif not self.first_message_ready(url):raise RuntimeError('An existing conversation is open; first-message node will not send.')
            return
        button = self.pointer.unique(self.pointer.header(),r'(?:Message|Enviar mensagem|Mensagem)')
        self.pointer.mouse(button)

    def view(self, url):
        if self.extract_context:
            result=self.extract_context()
            diagnostic=json.dumps(result.get('diag',{}),ensure_ascii=False)
            if not result.get('ok'):
                if result.get('state')=='loading':raise ChatLoading('Chat is still loading. Details: '+diagnostic)
                raise RuntimeError(f"{result.get('error','Chat extraction failed')} Details: {diagnostic}")
            recipients={self.profile_key(value) for value in result.get('recipient_urls',[])}
            if recipients!={self.profile_key(url)}:
                if not recipients or not self.resolve_recipient or not all(
                        value==self.profile_key(url) or self.resolve_recipient(value,url) for value in recipients):
                    raise RuntimeError(f'Chat recipient URL mismatch. Expected {url}. Details: {diagnostic}')
                # Resolution can navigate another tab. Re-read the original chat
                # before trusting its markers or content again.
                refreshed=self.extract_context()
                if not refreshed.get('ok') or {self.profile_key(v) for v in refreshed.get('recipient_urls',[])}!=recipients:
                    raise RuntimeError('Chat changed while verifying alternate profile URL.')
                result=refreshed
            self.history_state=result.get('history_state')
            self.verified_recipients=recipients | {self.profile_key(url)}
            if self.history_state not in ('empty','present'):raise RuntimeError('Chat history is unknown; no message sent.')
            chat=self.page.locator('[data-lef-chat-root="active"]')
            editor=chat.locator('[data-lef-chat-editor="active"]')
            if chat.count()!=1 or editor.count()!=1:raise RuntimeError('Extracted chat changed before use; no message sent.')
            return chat,editor,chat
        windows = self.page.locator('.msg-overlay-conversation-bubble:visible')
        if windows.count() != 1: raise RuntimeError('No unique LinkedIn chat window. No message sent.')
        chat = windows.first
        links = chat.locator('.msg-overlay-bubble-header a[href*="/in/"], .msg-conversation-card a[href*="/in/"], .msg-conversation-card__row a[href*="/in/"], .msg-connections-typeahead__recipient a[href*="/in/"]')
        recipients = set()
        for href in links.evaluate_all('(nodes)=>nodes.map(e=>e.href)'):
            recipients.add(self.profile_key(href))
        if recipients != {self.profile_key(url)}: raise RuntimeError('Chat recipient URL could not be verified. No message sent.')
        self.verified_recipients=recipients
        editors = chat.locator('[contenteditable="true"].msg-form__contenteditable:visible')
        history = chat.locator('.msg-s-message-list')
        chips = chat.locator('.msg-connections-typeahead__recipient')
        if chips.count()>1:raise RuntimeError('Multiple chat recipients; no message sent.')
        if history.count()==0:
            # LinkedIn's new-message composer can have a recipient card instead of
            # a history list. Require all three signals, never infer emptiness from
            # a missing history selector alone.
            heading=chat.locator('.msg-overlay-bubble-header').inner_text().strip()
            if re.search(r'\b(Nova mensagem|New message)\b',heading,re.I) and chips.count()==1 and chat.locator('.msg-conversation-card').count()==1:
                history=chat
        if editors.count() != 1 or history.count() != 1:
            raise RuntimeError('Chat editor or history layout is unsupported. No message sent.')
        if chat.locator('[role="progressbar"]:visible, .artdeco-loader:visible').count():
            raise ChatLoading('Chat history is still loading. No message sent.')
        return chat, editors.first, history

    def first_message_ready(self, url):
        chat, editor, history = self.view(url)
        if self.editor_text(editor).strip(): raise RuntimeError('Chat contains an existing draft; it was not overwritten.')
        if self.history_state=='present' or history.locator('.msg-s-event-listitem').count(): return False
        return True

    @staticmethod
    def editor_text(editor):
        return editor.evaluate('(e)=>e.tagName==="TEXTAREA" ? e.value : e.innerText')

    @staticmethod
    def message_text(value):
        # Rich editors can expose multiple rendered blank lines for one paragraph
        # separator. Preserve words, spaces within lines, and single line breaks.
        return re.sub(r'\n{2,}', '\n\n', value.replace('\r\n','\n').strip())

    @staticmethod
    def text_difference(expected, actual):
        # Preserve raw differences for failures beyond paragraph rendering.
        left,right=expected.strip(),actual.replace('\r\n','\n').strip()
        index=next((i for i,(a,b) in enumerate(zip(left,right)) if a!=b),min(len(left),len(right)))
        def character(value):
            if index>=len(value):return 'END OF TEXT'
            ch=value[index]
            return f'{ascii(ch)} U+{ord(ch):04X} {unicodedata.name(ch,"CONTROL CHARACTER")}'
        changes=[]
        for kind,a,b,c,d in difflib.SequenceMatcher(None,left,right,autojunk=False).get_opcodes():
            if kind!='equal':changes.append({'change':kind,'expected_range':[a,b],'actual_range':[c,d],
                'expected':left[a:b],'actual':right[c:d]})
        return {'expected_length':len(left),'actual_length':len(right),'first_difference_index':index,
            'expected_line':left[:index].count('\n')+1,'expected_character':character(left),
            'actual_character':character(right),'whitespace_only':' '.join(left.split())==' '.join(right.split()),
            'expected_context':left[max(0,index-40):index+80],'actual_context':right[max(0,index-40):index+80],
            'changes':changes,'expected_raw':expected,'actual_raw':actual}

    def verify_draft(self,editor,text,message):
        actual=self.editor_text(editor)
        if self.message_text(actual)!=self.message_text(text):
            difference=self.text_difference(text,actual)
            difference['editor']=editor.evaluate('(e)=>({tag:e.tagName,textContent:e.textContent})')
            # The Runner persists this error in the local journal and displays it in
            # Details/activity. Escapes expose otherwise invisible characters.
            raise RuntimeError(message+' Text comparison: '+json.dumps(difference,ensure_ascii=True))

    def prepare(self, url, text):
        if not self.first_message_ready(url): raise RuntimeError('A conversation already exists; first-message node will not send.')
        chat, editor, _ = self.view(url)
        self.pointer.mouse(editor)
        # Chromium insert_text(multiline) can add extra block breaks. Explicit soft
        # breaks preserve paragraphs; never press bare Enter (which may send).
        for index,line in enumerate(text.replace('\r\n','\n').split('\n')):
            if index: self.page.keyboard.press('Shift+Enter')
            if line: self.page.keyboard.insert_text(line)
        self.verify_draft(editor,text,'Chat draft differs from the approved text. No message sent.')

    def send(self, url, text):
        chat, editor, history = self.view(url)
        if self.history_state=='present' or history.locator('.msg-s-event-listitem').count(): raise RuntimeError('Chat history changed; no message sent.')
        self.verify_draft(editor,text,'Chat draft changed after approval. No message sent.')
        button = chat.get_by_role('button', name=re.compile(r'^(Send|Enviar)$', re.I))
        if button.count() != 1 or not button.is_enabled(): raise RuntimeError('No unique enabled Send button.')
        self.pointer.mouse(button)

    def close(self, url):
        editors=self.page.locator('.msg-overlay-conversation-bubble [contenteditable="true"]:visible, [data-lef-chat-root] [contenteditable="true"]:visible, [role="dialog"] [contenteditable="true"]:visible, [role="dialog"] textarea:visible')
        if not editors.count():return
        chat,editor,_=self.view(url)
        if self.editor_text(editor).strip():
            raise RuntimeError('Chat contains a draft; chat and tab were left open.')
        button=chat.get_by_role('button',name=re.compile(r'^(?:Close (?:conversation|chat)|Fechar (?:conversa|chat))\b',re.I))
        if button.count()!=1:
            raise RuntimeError('No unique close-chat button; LinkedIn tab was left open.')
        self.pointer.mouse(button)
        chat.wait_for(state='hidden',timeout=5000)

    def confirmed(self, url, text):
        self.confirmation_details={}
        try:
            chat, editor, history = self.view(url)
        except ChatLoading as exc:
            self.confirmation_details={'reason':'chat_loading','details':str(exc)}
            return False
        self.confirmation_details=chat.evaluate('''e=>({
            event_count:e.querySelectorAll('.msg-s-event-listitem').length,
            self_count:e.querySelectorAll('.msg-s-event-listitem--self').length,
            urns:Array.from(e.querySelectorAll('[data-event-urn]')).map(n=>n.getAttribute('data-event-urn')).slice(-20),
            body_count:e.querySelectorAll('.msg-s-event-listitem__body').length
        })''')
        if self.editor_text(editor).strip():
            self.confirmation_details['reason']='composer_not_empty';return False
        if chat.locator('.msg-s-event-listitem--error, .msg-s-event-listitem--pending, .msg-s-event-listitem__error, .msg-s-event-with-indicator__sending-indicator--pending, .msg-s-event-with-indicator__sending-indicator--sending, .msg-s-event-with-indicator__sending-indicator--failed, .msg-s-event-with-indicator__sending-indicator--error').count():
            self.confirmation_details['reason']='message_pending_or_error';return False
        # A locally echoed draft is insufficient: require a server message URN.
        events=history.locator('.msg-s-event-listitem[data-event-urn^="urn:li:msg_message:"], .msg-s-event-listitem[data-event-urn^="urn:li:fsd_message:"]')
        # Observed LinkedIn layout omits --self but has an explicit sent indicator
        # inside the server-identified event. Never infer direction from names.
        outgoing=events.filter(has=history.page.locator('.msg-s-event-with-indicator__sending-indicator--sent'))
        legacy=history.locator('.msg-s-event-listitem--self[data-event-urn^="urn:li:msg_message:"], .msg-s-event-listitem--self[data-event-urn^="urn:li:fsd_message:"]')
        sent=legacy.or_(outgoing).locator('.msg-s-event-listitem__body')
        values=sent.all_inner_texts()
        matches=[index for index,value in enumerate(values) if self.message_text(value)==self.message_text(text)]
        matched=bool(matches)
        self.confirmation_details.update(reason='confirmed' if matched else 'outgoing_text_differs' if values else 'no_server_identified_outgoing_message',eligible_outgoing_count=len(values))
        if len(matches)==1:
            self.confirmation_details['message_id']=sent.nth(matches[0]).evaluate('(e)=>e.closest("[data-event-urn]")?.getAttribute("data-event-urn")')
        if not matched and values:self.confirmation_details['comparison']=self.text_difference(text,values[-1])
        return matched

    def replies_after(self, url, anchor):
        """Return only sender-verified messages following the exact outgoing event."""
        _, _, history=self.view(url)
        events=history.locator('.msg-s-event-listitem[data-event-urn]').evaluate_all('''nodes=>nodes.map(event=>{
          const group=event.closest('.msg-s-message-group, .msg-s-message-list__event');
          const selector='.msg-s-message-group__profile-link[href*="/in/"], .msg-s-message-group__name a[href*="/in/"], a.msg-s-message-group__name[href*="/in/"]';
          const sender=event.querySelector(selector) || group?.querySelector(selector);
          return {id:event.getAttribute('data-event-urn'),body:event.querySelector('.msg-s-event-listitem__body')?.innerText||'',
            sender:sender?.href||'',outgoing:event.classList.contains('msg-s-event-listitem--self') ||
              !!event.querySelector('.msg-s-event-with-indicator__sending-indicator--sent')};
        })''')
        matches=[index for index,event in enumerate(events) if event['id']==anchor and event['outgoing']]
        if len(matches)!=1:
            raise RuntimeError('The confirmed campaign message is not visible in this chat.')
        replies=[]
        for event in events[matches[0]+1:]:
            if event['outgoing'] or not re.fullmatch(r'urn:li:(?:msg_message|fsd_message):\S{1,500}',event['id'] or ''):
                continue
            try:sender=self.profile_key(event['sender'])
            except ValueError:continue
            body=event['body'].strip()
            if sender in self.verified_recipients and body:
                replies.append({'id':event['id'],'body':body[:4000]})
        return replies

    def confirmation_diagnostic(self):
        details=dict(getattr(self,'confirmation_details',{}))
        # Capture only the selected chat, locally, to diagnose actual markup.
        root=self.page.locator('[data-lef-chat-root="active"]')
        if root.count()==1:
            details['chat_html']=root.evaluate('(e)=>e.outerHTML.slice(0,60000)')
        return details

