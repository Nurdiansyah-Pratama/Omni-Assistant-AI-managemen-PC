(function () {
  const BASE_URL = "http://127.0.0.1:17878";

  function getSessionToken() {
    const meta = document.querySelector('meta[name="omni-token"]');
    return meta ? meta.getAttribute("content") || "" : "";
  }

  async function requestJson(path, payload) {
    const headers = { "Content-Type": "application/json" };
    const token = getSessionToken();
    if (token) {
      headers["X-Omni-Token"] = token;
    }

    const response = await fetch(`${BASE_URL}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => ({
      success: false,
      result: "Response backend tidak valid.",
      warnings: [],
    }));
    return data;
  }

  async function health() {
    try {
      const response = await fetch(`${BASE_URL}/api/health`);
      return response.ok;
    } catch {
      return false;
    }
  }

  window.OmniApiClient = {
    health,
    requestJson,
  };
})();
