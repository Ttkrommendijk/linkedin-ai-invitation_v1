(() => {
  if (new URLSearchParams(location.search).get("tab")==="persons-list") document.documentElement.dataset.screen="persons-list";
  const prefs = {
    async get(keys) {
      const result = {};
      for (const key of [].concat(keys || [])) {
        const stored = sessionStorage.getItem("lef-pref-"+key);
        if (stored !== null) result[key] = JSON.parse(stored);
      }
      return result;
    },
    async set(values) { for(const [k,v] of Object.entries(values)) sessionStorage.setItem("lef-pref-"+k, JSON.stringify(v)); },
    async remove(keys) { for(const k of [].concat(keys)) sessionStorage.removeItem("lef-pref-"+k); }
  };
  function openContact(input) {
    const url = new URL(input);
    if (url.hostname === "web.whatsapp.com" && url.searchParams.has("phone")) {
      const phone = url.searchParams.get("phone").replace(/\D/g,"");
      window.open("https://wa.me/"+phone,"_blank","noopener");
    } else if (url.protocol === "mailto:" || (url.protocol === "https:" && /(^|\.)linkedin\.com$/.test(url.hostname))) {
      window.open(url.href,"_blank","noopener");
    }
  }
  window.chrome ||= {};
  Object.assign(window.chrome, {
    storage:{local:prefs,sync:prefs},
    tabs:{query:async()=>[],create:async ({url})=>openContact(url)},
    runtime:{
      onMessage:{addListener(){}},
      sendMessage(message,cb) {
        const request = message.type === "OPEN_LINKEDIN_URL" ? Promise.resolve(openContact(message.payload.url)) : parent.crmDetailMessage(message);
        return request.then(data=>{const result={ok:true,...data};cb?.(result);return result;},
          err=>{const result={ok:false,error:{message:err.message}};cb?.(result);return result;});
      }
    },
  });
})();

