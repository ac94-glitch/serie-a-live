(() => {
  "use strict";

  // Paste the public URL printed by `npm run deploy` in the Cloudflare folder.
  const PUSH_API = "https://serie-a-live-push.alessio-canniz.workers.dev";
  const TOKEN_KEY = "serie-a-live-push-token";
  const button = document.getElementById("matchPushButton");
  const message = document.getElementById("matchPushMessage");
  const icon = button.querySelector("i");

  if (!PUSH_API || !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return;

  let currentMatch = "";
  let standaloneSubscription = null;
  let registration;
  let applicationKey;
  let followed = false;
  let busy = false;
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
    button.setAttribute("aria-label", followed ? "Disattiva notifiche Gol e Finale" : "Attiva notifiche Gol e Finale");
    button.title = button.getAttribute("aria-label");
    icon.className = followed ? "ph ph-bell-ringing" : "ph ph-bell";
    button.disabled = busy;
  }

  function announce(text) {
    message.hidden = !text;
    message.textContent = text;
  }

  window.serieAMatchPush = async match => {
    const id = match && !match.fixtureNote && ["live", "pre"].includes(match.status) && /^\d{1,20}$/.test(String(match.id))
      ? String(match.id) : "";
    if (id === currentMatch) return;
    currentMatch = id;
    followed = false;
    busy = Boolean(id);
    button.hidden = !id;
    announce("");
    render();
    if (!id) return;

    try {
      await prepare();
      const lastToken = localStorage.getItem(TOKEN_KEY);
      const data = standaloneSubscription && lastToken
        ? await request("/matches/" + id, { headers: { "X-Subscription-Token": lastToken } })
        : { subscribed: false };
      if (currentMatch === id) followed = data.subscribed;
    } catch {
      if (currentMatch === id) announce("Servizio avvisi non disponibile. Riprova tra poco.");
    } finally {
      if (currentMatch === id) {
        busy = false;
        render();
      }
    }
  };

  button.addEventListener("click", async () => {
    const id = currentMatch;
    if (!id || busy) return;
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
      const path = "/matches/" + id;
      let state;
      if (followed) {
        state = await request(path, { method: "DELETE", headers });
      } else {
        // Calling subscribe before awaiting a network request preserves the tap
        // gesture required by Safari for the first notification permission.
        standaloneSubscription ||= await registration.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey: applicationKey
        });
        state = await request(path, {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ subscription: standaloneSubscription.toJSON() })
        });
      }
      if (currentMatch === id) {
        followed = state.subscribed;
        announce(followed ? "Avvisi Gol e Finale attivi." : "Avvisi disattivati.");
      }
    } catch (error) {
      if (currentMatch === id) announce(error.name === "NotAllowedError"
        ? "Per ricevere gli avvisi, apri l’app dalla schermata Home e consenti le notifiche."
        : error.message || "Impossibile aggiornare gli avvisi.");
    } finally {
      if (currentMatch === id) {
        busy = false;
        render();
      }
    }
  });
})();
