(function initLushaUI(root) {
  const button = document.getElementById('lushaLookupBtn');
  if (!button) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'lusha-dialog';
  dialog.setAttribute('aria-label','Lusha contact enrichment');
  dialog.innerHTML = '<h3>Lusha contact enrichment</h3><p id="lushaStatus" role="status"></p><div id="lushaMatch" hidden><p id="lushaCrmPerson"></p><p id="lushaMatchedPerson"></p><a id="lushaMatchedUrl" target="_blank" rel="noopener noreferrer">View LinkedIn profile</a><p id="lushaAvailability"></p><label class="checkbox-row"><input id="lushaConfirm" type="checkbox"> This is the correct person</label><p>Add missing fields:</p><div class="row inline"><button type="button" data-lusha-selection="email">Add email</button><button type="button" data-lusha-selection="phone">Add telephone</button><button type="button" data-lusha-selection="both">Add both</button></div></div><button id="lushaClose" type="button">Close</button>';
  document.body.append(dialog);
  const status = dialog.querySelector('#lushaStatus');
  const panel = dialog.querySelector('#lushaMatch');
  const confirm = dialog.querySelector('#lushaConfirm');
  const choices = [...dialog.querySelectorAll('[data-lusha-selection]')];
  let preview = null, selectedId = '', running = false, generation = 0;
  const currentId = () => root.PopupState?.dbInvitationRow?.id || '';
  const companyMode = () => typeof isCompanyProfileMode === 'function' && isCompanyProfileMode();
  const selectionFields = {email:['emails'],phone:['phones'],both:['emails','phones']};
  function selectable(selection) {
    return selectionFields[selection].every(f => preview?.match.available.includes(f) && !preview?.crm[f === 'emails' ? 'email' : 'phone']);
  }
  function controls() {
    for (const el of choices) el.disabled = running || !confirm.checked || !selectable(el.dataset.lushaSelection);
    confirm.disabled = running;
  }
  function render() {
    button.hidden = companyMode() || Boolean(root.isProfileEditMode) || !currentId();
    button.disabled = running;
    if (dialog.open && (companyMode() || selectedId !== currentId())) { generation++; dialog.close(); preview = null; }
  }
  async function rpc(type,payload) {
    const r = await chrome.runtime.sendMessage({type,payload});
    if (!r?.ok) throw new Error(r?.error?.message || 'Lusha operation failed.');
    return r.data;
  }
  button.addEventListener('click',async () => {
    if (running || !currentId() || companyMode()) return;
    selectedId = currentId(); preview = null; panel.hidden = true; confirm.checked = false;
    status.textContent = 'Searching Lusha for this CRM person…'; dialog.showModal(); running = true; render();
    const request = ++generation;
    try {
      const data = await rpc('LUSHA_LOOKUP',{contact_id:selectedId});
      if (request !== generation || selectedId !== currentId() || !dialog.open) return;
      if (!data.found) { status.textContent = 'No Lusha match found. Nothing was added.'; return; }
      preview = data; panel.hidden = false;
      dialog.querySelector('#lushaCrmPerson').textContent = `CRM: ${data.crm.name} · ${data.crm.company || 'No company'}`;
      dialog.querySelector('#lushaMatchedPerson').textContent = `Lusha: ${data.match.name || 'Name unavailable'} · ${data.match.company || 'No company'}${data.match.role ? ' · '+data.match.role : ''}`;
      const link = dialog.querySelector('#lushaMatchedUrl'); link.hidden = !data.match.linkedin_url; link.href = data.match.linkedin_url || '#';
      dialog.querySelector('#lushaAvailability').textContent = `Email: ${data.crm.email ? 'already in CRM' : data.match.available.includes('emails') ? 'available' : 'not available'}. Telephone: ${data.crm.phone ? 'already in CRM' : data.match.available.includes('phones') ? 'available' : 'not available'}.`;
      for (const el of choices) {
        const fields = selectionFields[el.dataset.lushaSelection];
        const costs = fields.map(f => data.match.costs.find(c => c.field === f)?.credits);
        const total = costs.every(c => c != null) ? costs.reduce((a,b) => a+b,0) : null;
        const label = {email:'Add email',phone:'Add telephone',both:'Add both'}[el.dataset.lushaSelection];
        el.textContent = label + (total != null ? ` (${total} ${total === 1 ? 'credit' : 'credits'})` : '');
      }
      const charged = data.billing?.creditsCharged;
      status.textContent = `Match found. Confirm the person before adding contact details.${charged != null ? ' Search used '+charged+' '+(charged === 1 ? 'credit.' : 'credits.') : ''} Existing CRM values will be kept.`;
    } catch (e) {
      if (request === generation && dialog.open) status.textContent = e.message;
    } finally { running = false; controls(); render(); }
  });
  confirm.addEventListener('change',controls);
  for (const el of choices) el.addEventListener('click',async () => {
    if (running || !preview || !confirm.checked || !selectable(el.dataset.lushaSelection) || selectedId !== currentId()) return;
    running = true; controls(); render(); status.textContent = 'Retrieving selected fields and updating CRM…';
    const request = generation;
    const savedPersonId = selectedId;
    try {
      const result = await rpc('LUSHA_ADD',{token:preview.token,contact_id:selectedId,selection:el.dataset.lushaSelection,confirmed:true});
      if (savedPersonId !== currentId()) return;
      if (request === generation && dialog.open) {
        status.textContent = result.message; panel.hidden = true; preview = null;
      }
      try {
        const latest = await chrome.runtime.sendMessage({type:'DB_GET_INVITATION_BY_ID',payload:{id:savedPersonId}});
        if (currentId() !== savedPersonId) return;
        if (!latest?.ok || latest.row?.id !== savedPersonId) throw new Error('Could not reload the saved person.');
        root.PopupState.dbInvitationRow = latest.row;
        if (typeof renderDetailHeader === 'function') renderDetailHeader({force:true});
      } catch { if (request === generation && dialog.open) status.textContent += ' Reopen this person to refresh the displayed fields.'; }
    } catch (e) {
      if (request === generation && dialog.open) status.textContent = e.message;
    } finally { running = false; controls(); render(); }
  });
  dialog.querySelector('#lushaClose').addEventListener('click',() => { generation++; dialog.close(); preview = null; });
  dialog.addEventListener('cancel',() => { generation++; preview = null; });
  root.LEFLushaUI = Object.freeze({render});
  button.title = 'Find a Lusha match. Search and selected reveals may use Lusha credits.';
  render();
})(globalThis);
