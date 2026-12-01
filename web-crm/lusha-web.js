// Preview data lasts only for this open CRM page. API keys stay in the PHP session.
const lushaPreviews = new Map();
globalThis.LEFLushaWeb = {
  settings: () => configurationRequest("lusha-settings"),
  provider: (operation,body) => configurationRequest("lusha-provider",{operation,body}),
  crm: (name,args) => configurationRequest("lusha-crm",{name,args}),
  previews: {
    get(key) {
      return key === null ? Object.fromEntries(lushaPreviews) : {[key]:lushaPreviews.get(key)};
    },
    set(values) { for (const [key,value] of Object.entries(values)) lushaPreviews.set(key,structuredClone(value)); },
    remove(keys) { for (const key of [].concat(keys)) lushaPreviews.delete(key); },
  },
};
