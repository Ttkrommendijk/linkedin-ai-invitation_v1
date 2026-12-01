// Provider lookup/reveal only. Existing CRM MCP owns contact reads and updates.
(function initLushaService(root) {
  const KEY = 'lushaApiKey';
  const PREFIX = 'lefLushaPreview:';
  const busy = new Set();
  const web = root.LEFLushaWeb;
  const previews = () => web?.previews || chrome.storage.session;
  const trim = v => String(v ?? '').trim();
  // The detail screen treats a legacy dash as an empty contact field.
  const contactValue = v => trim(v) === '-' ? '' : trim(v);
  const uuid = v => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(trim(v));
  function linkedin(value) {
    try {
      const u = new URL(value);
      if (u.protocol !== 'https:' || !/^(?:www\.|br\.)?linkedin\.com$/.test(u.hostname) || !/^\/in\/[^/]+\/?$/.test(u.pathname)) return '';
      return 'https://www.linkedin.com' + u.pathname.replace(/\/$/, '');
    } catch { return ''; }
  }
  async function request(url, init, provider) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await fetch(url, {...init, signal: controller.signal});
      if (!response.ok) {
        // Do not echo provider bodies, keys or sensitive request headers.
        const error = provider === 'Hosted CRM' ? (await response.json().catch(() => ({})))?.error : '';
        throw new Error(`${provider} HTTP ${response.status}. ${typeof error === 'string' && error || 'CRM request failed.'}`);

      }
      return await response.json();
    } catch (error) {
      if (error.name === 'AbortError') throw new Error(`${provider} timed out. The request was not automatically retried.`);
      throw error;
    } finally { clearTimeout(timer); }
  }
  async function crm(context, name, args) {
    if (web) return web.crm(name,args);
    const response = await request(`${context.supabaseUrl}/functions/v1/lef-crm-mcp`, {
      method:'POST', headers:{'Content-Type':'application/json',Authorization:`Bearer ${context.accessToken}`,apikey:context.supabaseAnonKey},
      body:JSON.stringify({jsonrpc:'2.0',id:crypto.randomUUID(),method:'tools/call',params:{name,arguments:args}})
    }, 'CRM');
    if (response.error) throw new Error('CRM operation failed.');
    const result = response.result;
    const text = result?.content?.find(c => c.type === 'text')?.text;
    const data = text ? JSON.parse(text) : null;
    if (result?.isError || data?.error || !data) throw new Error(typeof data?.error === 'string' ? data.error : 'CRM operation failed.');
    return data;
  }
  function hosted(context, action, fields = {}) {
    return request('https://crm.lef.tec.br/api.php', {
      method:'POST', credentials:'omit', redirect:'error',
      headers:{'Content-Type':'application/json','X-LEF-CRM':'1',Authorization:`Bearer ${context.accessToken}`},
      body:JSON.stringify({action,...fields})
    }, 'Hosted CRM');
  }
  async function contextAndKey() {
    const context = await root.LEFSupabaseService.getSupabaseRequestContext();
    if (!uuid(context.userId)) throw new Error('Sign in to LEF before using Lusha.');
    let settings = web ? await web.settings() : await hosted(context,'lusha-settings');
    if (!web) {
      const legacy = (await chrome.storage.local.get(KEY))[KEY];
      if (legacy && !settings.revision) settings = await hosted(context,'migrate-lusha-settings',{key:legacy});
      if (settings.revision && legacy !== undefined) await chrome.storage.local.remove(KEY);
    }
    if (!settings.revision) throw new Error('Save the Lusha API key in web CRM Configuration first.');
    return {context,keyHash:settings.revision};
  }
  const provider = (context,operation,body) => web ? web.provider(operation,body) :
    hosted(context,'lusha-provider',{operation,body});
  async function contact(context, id) {
    if (!uuid(id)) throw new Error('Select a registered CRM person first.');
    const data = await crm(context,'get_contact_context',{contact_id:id,interaction_limit:1});
    if (data.contact?.id !== id) throw new Error('CRM person could not be verified.');
    return data;
  }
  async function cleanup() {
    const items = await previews().get(null);
    const expired = Object.keys(items).filter(k => k.startsWith(PREFIX) && items[k]?.expires < Date.now());
    if (expired.length) await previews().remove(expired);
  }
  async function lookup({contact_id} = {}) {
    const {context,keyHash} = await contextAndKey();
    const {contact:person,company} = await contact(context,contact_id);
    const identifier = {clientReferenceId:person.id};
    const url = linkedin(person.linkedin_url);
    if (url) identifier.linkedinUrl = url;
    else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trim(person.email))) identifier.email = trim(person.email);
    else {
      const names = trim(person.full_name).split(/\s+/);
      const companyName = trim(company?.company_name || person.company);
      if (names.length < 2 || !companyName) throw new Error('Lusha needs a LinkedIn profile URL, email, or full name and company.');
      identifier.firstName = names[0]; identifier.lastName = names.slice(1).join(' '); identifier.companyName = companyName;
    }
    await cleanup();
    const response = await provider(context,'search',{contacts:[identifier],options:{includePartialProfiles:false}});
    if (!Array.isArray(response.results)) throw new Error('Unexpected Lusha search response.');
    const results = response.results.filter(r => !r.error && trim(r.id));
    if (!results.length) return {found:false,billing:response.billing || null};
    if (results.length !== 1 || results[0].clientReferenceId !== person.id) throw new Error('Lusha returned an ambiguous or unlinked match. Nothing was added.');
    const result = results[0];
    const preview = {id:trim(result.id),name:trim(result.fullName || `${result.firstName || ''} ${result.lastName || ''}`),company:trim(result.company?.name),role:trim(result.jobTitle?.title),linkedin_url:linkedin(result.socialLinks?.linkedin),
      available:['emails','phones'].filter(f => result.canReveal?.some(v => v.field === f)),
      costs:(Array.isArray(result.canReveal) ? result.canReveal : []).filter(v => ['emails','phones'].includes(v.field)).map(v => ({field:v.field,credits:Number.isFinite(v.credits) ? v.credits : null}))};
    const token = crypto.randomUUID();
    await previews().set({[PREFIX+token]:{owner:context.userId,keyHash,contactId:person.id,linkedin:person.linkedin_url || '',name:person.full_name,companyId:person.company_id || '',company:person.company || '',lushaId:preview.id,available:preview.available,expires:Date.now()+30*60*1000,status:'preview'}});
    return {found:true,token,match:preview,crm:{name:person.full_name,company:company?.company_name || person.company || '',email:contactValue(person.email),phone:contactValue(person.phone)},billing:response.billing || null};
  }
  function choose(data, reveal) {
    const fields = {};
    if (reveal.includes('emails')) {
      const emails = (Array.isArray(data.emails) ? data.emails : []).filter(v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trim(v.email))).sort((a,b) => (a.type === 'work' ? 0 : 1)-(b.type === 'work' ? 0 : 1));
      if (emails.length) fields.email = trim(emails[0].email);
    }
    if (reveal.includes('phones')) {
      const phones = (Array.isArray(data.phones) ? data.phones : []).filter(v => /^\+?[\d\s().-]{7,30}$/.test(trim(v.number)) && trim(v.number).replace(/\D/g,'').length >= 7).sort((a,b) => (a.type === 'mobile' ? 0 : 1)-(b.type === 'mobile' ? 0 : 1));
      if (phones.length) fields.phone = trim(phones[0].number);
    }
    return fields;
  }
  function samePerson(record, person) {
    return record.contactId === person.id && record.linkedin === (person.linkedin_url || '') && record.name === person.full_name && record.companyId === (person.company_id || '') && record.company === (person.company || '');
  }
  async function add({token,contact_id,selection,confirmed} = {}) {
    if (confirmed !== true) throw new Error('Confirm the Lusha person match first.');
    const selections = {email:['emails'],phone:['phones'],both:['emails','phones']};
    if (!selections[selection] || !uuid(token)) throw new Error('Choose email, telephone, or both.');
    if (busy.has(token)) throw new Error('This enrichment is already running.');
    busy.add(token);
    try {
      const {context,keyHash} = await contextAndKey();
      const key = PREFIX+token;
      const record = (await previews().get(key))[key];
      if (!record || record.owner !== context.userId || record.keyHash !== keyHash || record.contactId !== contact_id || record.expires < Date.now()) throw new Error('Lusha preview expired or account changed. Look up this person again.');
      if (record.status === 'saved') return record.result;
      if (record.status === 'revealing') throw new Error('Previous Lusha request is uncertain. Check Lusha usage before starting another lookup.');
      const {contact:before} = await contact(context,record.contactId);
      if (!samePerson(record,before)) throw new Error('CRM person changed since lookup. Look up again.');
      const reveal = selections[selection].filter(f => !contactValue(before[f === 'emails' ? 'email' : 'phone']));
      if (!reveal.length) return {added:[],preserved:['email','phone'],message:'Selected fields already exist in CRM. Nothing was revealed or changed.'};
      if (reveal.some(f => !record.available.includes(f))) throw new Error('Lusha does not have all selected fields. Choose an available field.');
      if (record.status === 'revealed' && JSON.stringify(record.reveal) !== JSON.stringify(reveal)) throw new Error('Retry with the same field selection used before.');
      if (record.status === 'preview') {
        record.status = 'revealing'; record.reveal = reveal;
        await previews().set({[key]:record});
        const response = await provider(context,'enrich',{ids:[record.lushaId],reveal,waterfallEnabled:false});
        const matches = response.results?.filter(r => trim(r.id) === record.lushaId && !r.error) || [];
        if (response.job || matches.length !== 1) throw new Error('Lusha enrichment could not be confirmed. Nothing saved; check usage before another lookup.');
        const match = matches[0];
        record.fields = choose(match,reveal); record.billing = response.billing || null; record.status = 'revealed';
        record.requestId = trim(response.requestId);
        record.emailCount = Array.isArray(match.emails) ? match.emails.length : 0;
        await previews().set({[key]:record});
      }
      const {contact:latest} = await contact(context,record.contactId);
      if (!samePerson(record,latest)) throw new Error('CRM person changed during enrichment. Nothing saved.');
      const patch = {};
      const preserved = [];
      for (const [field,value] of Object.entries(record.fields)) {
        if (contactValue(latest[field])) preserved.push(field); else patch[field] = value;
      }
      if (Object.keys(patch).length) {
        const result = await crm(context,'update_contact',{contact_id:record.contactId,confirmed:true,...patch});
        if (!Object.keys(patch).every(f => result.contact?.[f] === patch[f])) throw new Error('CRM update could not be verified. Retry the same selection to check/save the revealed data.');
      }
      const added = Object.keys(patch);
      const missing = reveal.map(f => f === 'emails' ? 'email' : 'phone').filter(f => !record.fields[f]);
      const messages = [];
      if (added.length) messages.push(`Added ${added.join(' and ')} to CRM.`);
      if (preserved.length) messages.push(`Kept existing ${preserved.join(' and ')}.`);
      if (missing.includes('email')) messages.push(record.emailCount ? 'Lusha returned email entries, but none contained a valid address to save.' : 'Lusha listed email in the search preview, then returned no email address to save.');
      if (missing.includes('phone')) messages.push('Lusha returned no usable telephone number.');
      if (missing.length) {
        if (Number.isFinite(record.billing?.creditsCharged)) messages.push(`Reveal credits charged: ${record.billing.creditsCharged}.`);
        if (record.requestId) messages.push(`Lusha request ID: ${record.requestId}.`);
      }
      record.result = {added,preserved,billing:record.billing,message:messages.join(' ')};
      record.status = 'saved'; await previews().set({[key]:record});
      return record.result;
    } finally { busy.delete(token); }
  }
  root.LEFLushaService = Object.freeze({lookup,add});
})(globalThis);
