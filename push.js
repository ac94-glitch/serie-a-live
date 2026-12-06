(() => {
  "use strict";

  // Paste the public URL printed by `npm run deploy` in the Cloudflare folder.
  const PUSH_API = "https://serie-a-live-push.alessio-canniz.workers.dev";
  const TOKEN_KEY = "serie-a-live-push-token";
  const SUBSCRIPTION_PATH = "/matches/all";
  const button = document.getElementById("appPushButton");
  const message = document.getElementById("appPushMessage");

  if (!button || !message || !PUSH_API || !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return;

  const icon = button.querySelector("i");
  let standaloneSubscription = null;
  let registration;
  let applicationKey;
  let followed = false;
  let busy = true;
  let setup;

  function token() {
    let value = localStorage.getItem(TOKEN_KEY);
    if (!/^[a-f0-9]{64}$/.test(value || "")) {
      value = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
      localStorage.setItem(TOKEN_KEY, value);
    }
    return value;
  }

  async function request(path, { method = "GET", headers = {}, body } = {}) {
    const response = await fetch(PUSH_API.replace(/\/$/, "") + path, {
      method, headers, body, signal: AbortSignal.timeout(12_000)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Servizio avvisi non disponibile.");
    return data;
  }

  function prepare() {
    setup ||= Promise.all([
      navigator.serviceWorker.register("./service-worker.js", { scope: "./" }).then(() => navigator.serviceWorker.ready),
      request("/vapid-key")
    ]).then(async ([worker, data]) => {
      registration = worker;
      const base64 = data.key.replace(/-/g, "+").replace(/_/g, "/");
      const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
      applicationKey = Uint8Array.from(atob(padded), char => char.charCodeAt(0));
      standaloneSubscription = await worker.pushManager.getSubscription();
    }).catch(error => {
      setup = null;
      throw error;
    });
    return setup;
  }

  function render() {
    button.setAttribute("aria-pressed", String(followed));
    button.setAttribute("aria-label", followed ? "Disattiva avvisi per tutta la Serie A" : "Attiva avvisi per tutta la Serie A");
    button.title = button.getAttribute("aria-label");
    icon.className = followed ? "ph ph-bell-ringing" : "ph ph-bell";
    button.disabled = busy;
  }

  function announce(text) {
    message.textContent = text;
  }

  async function load() {
    button.hidden = false;
    render();
    try {
      await prepare();
      const lastToken = localStorage.getItem(TOKEN_KEY);
      if (standaloneSubscription && lastToken) {
        const data = await request(SUBSCRIPTION_PATH, { headers: { "X-Subscription-Token": lastToken } });
        followed = data.subscribed;
      }
    } catch {
      announce("Servizio avvisi non disponibile. Riprova tra poco.");
    } finally {
      busy = false;
      render();
    }
  }

  button.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    render();
    announce("");
    try {
      if (!followed && Notification.permission === "denied") {
        throw new Error("Consenti le notifiche dalle impostazioni dell’iPhone.");
      }
      if (!registration || !applicationKey) {
        await prepare();
        announce("Tocca di nuovo la campanella per attivare gli avvisi.");
        return;
      }
      const headers = { "X-Subscription-Token": token() };
      let state;
      if (followed) {
        state = await request(SUBSCRIPTION_PATH, { method: "DELETE", headers });
      } else {
        // Calling subscribe before awaiting a network request preserves the tap
        // gesture required by Safari for the first notification permission.
        standaloneSubscription ||= await registration.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey: applicationKey
        });
        state = await request(SUBSCRIPTION_PATH, {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ subscription: standaloneSubscription.toJSON() })
        });
      }
      followed = state.subscribed;
      announce(followed ? "Avvisi Gol e Finale attivi per tutta la Serie A." : "Avvisi disattivati.");
    } catch (error) {
      announce(error.name === "NotAllowedError"
        ? "Per ricevere gli avvisi, apri l’app dalla schermata Home e consenti le notifiche."
        : error.message || "Impossibile aggiornare gli avvisi.");
    } finally {
      busy = false;
      render();
    }
  });

  load();
})();
