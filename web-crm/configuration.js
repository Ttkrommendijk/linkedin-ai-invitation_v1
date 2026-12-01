async function configurationRequest(action, values = {}) {
  const response = await gateway(action, values);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

async function configurationScreen(box) {
  const [rows, settings, lusha] = await Promise.all([
    LEFSupabasePrompts.supabaseGetPrompts(), configurationRequest("ai-settings"), LEFLushaWeb.settings(),
  ]);
  box.append(el("h1","Configuration"));
  const prompts = el("article",null,{class:"settings-panel"});
  prompts.append(el("h2","Prompts"));
  const picker = el("select");
  picker.append(el("option","Create a new prompt",{value:""}));
  for (const row of rows) picker.append(el("option",row.prompt_name,{value:row.prompt_id}));
  const name = el("input",null,{required:""});
  const body = el("textarea",null,{required:"",rows:"7"});
  picker.onchange = () => {
    const row = rows.find(r=>String(r.prompt_id)===picker.value);
    name.value = row?.prompt_name || "";
    name.readOnly = Boolean(row);
    body.value = row?.prompt_text || "";
  };
  const editor = form("Save prompt",[labelled("Saved prompts",picker),labelled("Prompt name",name),labelled("Prompt text",body)],async ()=>{
    if (!name.value.trim() || !body.value.trim()) throw new Error("Enter a name and prompt text.");
    const row = picker.value
      ? await LEFSupabasePrompts.supabaseUpdatePrompt({id:picker.value,prompt:body.value})
      : await LEFSupabasePrompts.supabaseCreatePrompt({name:name.value,prompt:body.value});
    if (!row?.prompt_id) throw new Error("Refresh the prompt list to check whether the save succeeded.");
    const existing = rows.find(r=>r.prompt_id===row.prompt_id);
    if (existing) Object.assign(existing,row);
    else { rows.push(row); picker.append(el("option",row.prompt_name,{value:row.prompt_id})); }
    picker.value=String(row.prompt_id);
    picker.onchange();
    $("status").textContent="Prompt saved.";
  });
  prompts.append(editor);
  const panel=el("article",null,{class:"settings-panel"});
  const key=el("input",null,{type:"password",autocomplete:"off"});
  const model=el("input",null,{required:""});
  model.value=settings.model || "gpt-4.1";
  const state=el("p",settings.configured?"API key saved for this session.":"Add an API key to generate text from a person’s Prompts tab.");
  panel.append(el("h2","AI generation"),state,form("Save AI settings",[labelled("OpenAI API key",key),labelled("Model",model)],async ()=>{
    await configurationRequest("save-ai-settings",{key:key.value.trim(),model:model.value.trim()});
    key.value="";
    state.textContent="API key saved for this session.";
    $("status").textContent="AI settings saved.";
  }));
  const contactPanel=el("article",null,{class:"settings-panel"});
  const contactKey=el("input",null,{type:"password",required:"",autocomplete:"off"});
  const contactStatus=el("p",lusha.revision?"Lusha key saved on Hostinger for the web CRM and extension.":"Save one Lusha key for the web CRM and extension.");
  contactPanel.append(el("h2","Lusha"),contactStatus,form("Save Lusha key",[labelled("Lusha API key",contactKey)],async ()=>{
    await configurationRequest("save-lusha-settings",{key:contactKey.value.trim()});
    contactKey.value="";
    contactStatus.textContent="Lusha key saved on Hostinger for the web CRM and extension.";
  }));
  const whatsapp=el("article",null,{class:"settings-panel"});
  const number=el("input",null,{type:"tel",required:"",placeholder:"+55…"});
  const status=el("p","",{role:"status"});
  const request=body=>configurationRequest("manual-whatsapp",{request:body});
  let poll;
  async function display(action) {
    if (!whatsapp.isConnected) return;
    clearTimeout(poll);
    const {personal}=await request(action);
    if (!whatsapp.isConnected) return;
    status.textContent = personal?.code ? "No WhatsApp, abra Aparelhos conectados → Conectar um aparelho → Conectar com número de telefone. Digite "+personal.code :
      personal?.pairing ? "Aguardando código de conexão…" : personal?.phone ?
      "Meu WhatsApp: "+personal.phone+(personal.online ? " · conectado" : " · offline") : "Informe seu número com o código do país para conectar.";
    if (personal?.pairing) poll=setTimeout(()=>display({action:"senders"}).catch(err=>{status.textContent=err.message;}),3500);
  }
  whatsapp.append(el("h2","Meu WhatsApp"),form("Conectar meu número",[labelled("Número com código do país",number)],async()=>{
    await display({action:"pair",phone:number.value.trim()});
  }),status);
  box.append(prompts,panel,contactPanel,whatsapp);
  setTimeout(()=>display({action:"senders"}).catch(err=>{status.textContent=err.message;}),0);
}
