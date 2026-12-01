let userId = "";
async function gateway(action, data = {}) {
  return fetch("api.php", {
    method: "POST", cache: "no-store",
    headers: {"Content-Type":"application/json", "X-LEF-CRM":"1"},
    body: JSON.stringify({action, ...data}),
  });
}
const LEFSupabaseService = {
  async getSupabaseRequestContext() {
    if (!userId) throw new Error("Please sign in.");
    return {supabaseUrl: location.origin, userId};
  },
};
globalThis.LEFSupabaseService = LEFSupabaseService;
globalThis.LEFOpenAIService = {
  async fetchWithTimeout(path, options) {
    const url = new URL(path);
    const response = await gateway("data", {
      resource: url.pathname.replace("/rest/v1/", ""), query: url.search.slice(1),
      method: options.method, prefer: options.headers?.Prefer || "",
      body: options.body ? JSON.parse(options.body) : null,
    });
    if (response.status === 401) {
      userId = "";
      showLogin();
    }
    return response;
  },
  createProviderHttpError(provider, status) {
    return new Error(status === 401 ? "Please sign in again." : "CRM request failed (" + status + "). Refresh the record before retrying.");
  },
};
