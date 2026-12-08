(() => {
  "use strict";

  const PUSH_API = "https://serie-a-live-push.alessio-canniz.workers.dev";
  const TOKEN_KEY = "serie-a-live-push-token";
  const SUBSCRIPTION_PATH = "/matches/all";
  const PREFERENCES_PATH = "/notifications/preferences";
  const TEST_PATH = "/notifications/test";
  const button = document.getElementById("appPushButton");
  const panel = document.getElementById("appPushPanel");
  if (!button || !panel || !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return;

  const icon = button.querySelector("i");
  const toggle = document.getElementById("appPushToggle");
  const save = document.getElementById("appPushSave");
  const test = document.getElementById("appPushTest");
  const message = document.getElementById("appPushMessage");
  const testMessage = document.getElementById("appPushTestStatus");
  const input = document.getElementById("appPushTitle");
  const previewTitle = document.getElementById("appPushPreviewTitle");
  const previewBody = document.getElementById("appPushPreviewBody");
  const typeButtons = [...panel.querySelectorAll("[data-push-type]")];
  const defaults = { goal: "⚽ Gol", final: "🏁 Finale" };
  const previews = {
    goal: { score: "Napoli 1–0 Lecce", body: "Matteo Politano" },
    final: { score: "Napoli 2–1 Lecce", body: "Risultato finale" }
  };

  let type = "goal";
  let titles = { ...defaults };
  let savedTitles = { ...defaults };
  let subscription = null;
  let registration;
  let applicationKey;
  let followed = false;
  let busy = true;
  let setup;
  let testTimer;
  let testDeadline = 0;
  let testCheckInProgress = false;

  function token() {
    let value = localStorage.getItem(TOKEN_KEY);
    if (!/^[a-f0-9]{64}$/.test(value || "")) {
      value = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
      localStorage.setItem(TOKEN_KEY, value);
    }
    return value;
  }

  async function request(path, { method = "GET", headers = {}, body } = {}) {
    const response = await fetch(PUSH_API + path, {
      method, headers, body, signal: AbortSignal.timeout(12_000)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Servizio avvisi non disponibile.");
    return data;
  }

  function authenticated(path, method = "GET", payload) {
    const headers = { "X-Subscription-Token": token() };
    if (payload) headers["Content-Type"] = "application/json";
    return request(path, { method, headers, body: payload && JSON.stringify(payload) });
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
      subscription = await worker.pushManager.getSubscription();
    }).catch(error => {
      setup = null;
      throw error;
    });
    return setup;
  }

  function render() {
    button.classList.toggle("is-active", followed);
    icon.className = followed ? "ph ph-bell-ringing" : "ph ph-bell";
    toggle.setAttribute("aria-pressed", String(followed));
    toggle.textContent = followed ? "Disattiva avvisi" : "Attiva avvisi";
    toggle.disabled = busy;
    input.disabled = busy;
    save.hidden = test.hidden = !followed;
    save.disabled = busy || !titles.goal.trim() || !titles.final.trim() ||
      Object.keys(titles).every(key => titles[key].trim() === savedTitles[key]);
    test.disabled = busy || !titles[type].trim();
    previewTitle.textContent = `${titles[type].trim() || defaults[type]} · ${previews[type].score}`;
    previewBody.textContent = previews[type].body;
  }

  function setOpen(open) {
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) checkTest();
    else clearTimeout(testTimer);
  }

  async function checkTest() {
    clearTimeout(testTimer);
    if (!testMessage || testCheckInProgress || panel.hidden || document.hidden || !localStorage.getItem(TOKEN_KEY)) return;
    testCheckInProgress = true;
    try {
      const { state, code } = await authenticated(TEST_PATH);
      const labels = {
        none: "",
        queued: "Prova in attesa di invio.",
        accepted: "Il servizio push ha accettato la prova. In attesa della conferma del dispositivo.",
        shown: "Il dispositivo ha confermato la visualizzazione della prova.",
        expired: "Iscrizione scaduta. Tocca Attiva avvisi per registrare di nuovo il dispositivo.",
        failed: `Il servizio push ha rifiutato la prova (HTTP ${code}).`
      };
      testMessage.textContent = labels[state] || "";
      if (state === "expired") {
        const remote = await authenticated(SUBSCRIPTION_PATH);
        if (!remote.subscribed) {
          if (subscription) await subscription.unsubscribe();
          subscription = null;
          followed = false;
          render();
        }
      }
      if (["queued", "accepted"].includes(state) && Date.now() < testDeadline && !panel.hidden && !document.hidden) {
        testTimer = setTimeout(checkTest, 3_000);
      }
    } catch {
      testMessage.textContent = "Esito della prova temporaneamente non disponibile.";
    } finally {
      testCheckInProgress = false;
    }
  }

  async function perform(action) {
    if (busy) return;
    busy = true;
    message.textContent = "";
    render();
    try {
      await action();
    } catch (error) {
      message.textContent = error.name === "NotAllowedError"
        ? "Apri l’app dalla schermata Home e consenti le notifiche."
        : error.message || "Impossibile aggiornare gli avvisi.";
    } finally {
      busy = false;
      render();
    }
  }

  button.addEventListener("click", () => setOpen(panel.hidden));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(testTimer);
    else checkTest();
  });
  panel.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    setOpen(false);
    button.focus();
  });
  typeButtons.forEach(control => control.addEventListener("click", () => {
    type = control.dataset.pushType;
    typeButtons.forEach(item => item.setAttribute("aria-pressed", String(item === control)));
    input.value = titles[type];
    render();
  }));
  input.addEventListener("input", () => {
    titles[type] = input.value;
    render();
  });

  toggle.addEventListener("click", () => perform(async () => {
    if (!followed && Notification.permission === "denied") {
      throw new Error("Consenti le notifiche dalle impostazioni dell’iPhone.");
    }
    if (!registration || !applicationKey) {
      await prepare();
      message.textContent = "Tocca di nuovo Attiva avvisi.";
      return;
    }
    if (followed) {
      await authenticated(SUBSCRIPTION_PATH, "DELETE");
      followed = false;
      savedTitles = { ...defaults };
      message.textContent = "Avvisi disattivati.";
      if (testMessage) testMessage.textContent = "";
      return;
    }
    // Initiate the permission request directly from the tap, before any fetch.
    subscription ||= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationKey });
    const state = await authenticated(SUBSCRIPTION_PATH, "POST", { subscription: subscription.toJSON() });
    followed = state.subscribed;
    message.textContent = "Avvisi Gol e Finale attivi per tutta la Serie A.";
  }));

  save.addEventListener("click", () => perform(async () => {
    savedTitles = await authenticated(PREFERENCES_PATH, "PUT", titles);
    titles = { ...savedTitles };
    input.value = titles[type];
    message.textContent = "Intestazioni salvate.";
  }));

  test.addEventListener("click", () => perform(async () => {
    await authenticated(TEST_PATH, "POST", { type, title: titles[type] });
    message.textContent = "Prova programmata. Torna ora alla schermata Home.";
    testDeadline = Date.now() + 35_000;
    checkTest();
  }));

  async function load() {
    button.hidden = false;
    input.value = titles[type];
    render();
    try {
      await prepare();
      if (subscription && localStorage.getItem(TOKEN_KEY)) {
        const state = await authenticated(SUBSCRIPTION_PATH);
        followed = state.subscribed;
        if (followed) {
          savedTitles = await authenticated(PREFERENCES_PATH);
          titles = { ...savedTitles };
          input.value = titles[type];
        }
      }
    } catch {
      message.textContent = "Impostazioni avvisi non disponibili. Riprova tra poco.";
    } finally {
      busy = false;
      render();
    }
  }

  load();
})();
