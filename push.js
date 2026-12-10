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
    goal: { score: "Milan 2–0 Inter", body: "A. Rabiot · 10′" },
    final: { score: "Milan 3–1 Inter", body: "Risultato finale" }
  };

  const leagueSelect = document.getElementById("appPushLeague");
  const allTeams = document.getElementById("appPushAllTeams");
  const teamDetails = document.getElementById("appPushTeams");
  const teamSearch = document.getElementById("appPushTeamSearch");
  const teamList = document.getElementById("appPushTeamList");
  const teamsRetry = document.getElementById("appPushTeamsRetry");
  const goalsEnabled = document.getElementById("appPushGoals");
  const finalsEnabled = document.getElementById("appPushFinals");
  const stop = document.getElementById("appPushStop");
  let catalog;
  let filters = {leagues:["ita.1"],teams:[],events:{goal:true,final:true}};
  let remoteFollowing = false;
  const rosters = new Map();

  function tidy(filters){
    const leagues = [...new Set(filters.leagues ?? ["ita.1"])].sort();
    const teams = (filters.teams ?? []).map(({league,id})=>({league,id:String(id)}))
      .sort((a,b)=>a.league.localeCompare(b.league) || a.id.localeCompare(b.id));
    const events = {goal:filters.events?.goal ?? true,final:filters.events?.final ?? true};
    return {leagues,teams,events};
  }

  let savedFilters = JSON.stringify(tidy(filters));

  document.addEventListener("calcio:push-leagues",event=>{
    catalog = event.detail;
    leagueSelect.replaceChildren(...catalog.leagues.map(league=>new Option(league.name,league.id)));
    leagueSelect.value = catalog.current;
    render();
  },{once:true});

  function updateScope(){
    if(!catalog) return;
    const id = leagueSelect.value;
    for(const option of leagueSelect.options){
      const name = catalog.leagues.find(league=>league.id === option.value).name;
      const count = filters.teams.filter(team=>team.league === option.value).length;
      const status = filters.leagues.includes(option.value) ? " · tutte" : count ? ` · ${count}` : "";
      option.textContent = name + status;
    }
    allTeams.checked = filters.leagues.includes(id);
    teamDetails.hidden = allTeams.checked;
    goalsEnabled.checked = filters.events.goal;
    finalsEnabled.checked = filters.events.final;
    const teamCount = filters.teams.filter(team=>!filters.leagues.includes(team.league)).length;
    const summary = [
      filters.leagues.length ? `${filters.leagues.length} competizion${filters.leagues.length === 1 ? "e" : "i"}` : "",
      teamCount ? `${teamCount} squadr${teamCount === 1 ? "a" : "e"}` : ""
    ].filter(Boolean);
    document.getElementById("appPushScopeSummary").textContent = summary.length
      ? "Selezione: " + summary.join(" e ") : "Nessuna partita selezionata.";
    if(!filters.events.goal && !filters.events.final){
      document.getElementById("appPushScopeSummary").textContent += " Avvisi gol e finale sospesi.";
    }
  }

  function showRoster(){
    const id = leagueSelect.value;
    const entry = rosters.get(id);
    teamsRetry.hidden = !entry?.error;
    const search = teamSearch.value.trim().toLocaleLowerCase("it");
    const teams = new Map((entry?.teams || []).map(team=>[team.id,team.name]));
    for(const team of filters.teams){
      if(team.league === id && !teams.has(team.id)) teams.set(team.id,`Squadra ${team.id}`);
    }
    const items = [];
    if(entry?.error || !entry?.teams){
      const status = document.createElement("p");
      status.setAttribute("role","status");
      status.textContent = entry?.error ? "Elenco squadre non disponibile." : "Caricamento squadre…";
      items.push(status);
    }
    for(const [teamId,name] of teams){
      if(search && !name.toLocaleLowerCase("it").includes(search)) continue;
      const label = document.createElement("label");
      label.className = "push-choice";
      const choice = document.createElement("input");
      choice.type = "checkbox";
      choice.value = teamId;
      choice.checked = filters.teams.some(team=>team.league === id && team.id === teamId);
      label.append(choice,name);
      items.push(label);
    }
    teamList.replaceChildren(...items);
    if(!items.length) teamList.textContent = "Nessuna squadra trovata.";
  }

  async function loadRoster(){
    if(!catalog || !teamDetails.open || teamDetails.hidden) return;
    const id = leagueSelect.value;
    if(rosters.has(id)){showRoster(); return;}
    rosters.set(id,{});
    showRoster();
    try{
      const teams = await catalog.teams(id);
      if(!teams.length) throw new Error();
      rosters.set(id,{teams});
    }catch{rosters.set(id,{error:true});}
    if(id === leagueSelect.value) showRoster();
  }

  leagueSelect.addEventListener("change",()=>{
    teamSearch.value = "";
    updateScope();
    loadRoster();
  });
  allTeams.addEventListener("change",()=>{
    const id = leagueSelect.value;
    filters.leagues = filters.leagues.filter(league=>league !== id);
    if(allTeams.checked) filters.leagues.push(id);
    else teamDetails.open = true;
    render();
    loadRoster();
  });
  teamDetails.addEventListener("toggle",loadRoster);
  teamsRetry.addEventListener("click",()=>{rosters.delete(leagueSelect.value);loadRoster();});
  teamSearch.addEventListener("input",showRoster);
  teamList.addEventListener("change",event=>{
    const choice = event.target;
    if(choice.type !== "checkbox") return;
    const id = leagueSelect.value;
    filters.teams = filters.teams.filter(team=>team.league !== id || team.id !== choice.value);
    if(choice.checked) filters.teams.push({league:id,id:choice.value});
    render();
  });
  for(const [control,key] of [[goalsEnabled,"goal"],[finalsEnabled,"final"]]){
    control.addEventListener("change",()=>{filters.events[key] = control.checked;render();});
  }

  let type = "goal";
  let titles = { ...defaults };
  let savedTitles = { ...defaults };
  let subscription = null;
  let registration;
  let applicationKey;
  let followed = false;
  let busy = true;
  let needsReload = false;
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

  let lastPublishedSettings;

  function render() {
    button.classList.toggle("is-active", followed);
    icon.className = followed ? "ph ph-bell-ringing" : "ph ph-bell";
    toggle.setAttribute("aria-pressed", String(followed));
    toggle.textContent = needsReload ? "Ricarica preferenze" : followed ? "Disattiva avvisi" : remoteFollowing ? "Riattiva avvisi" : "Attiva avvisi";
    stop.hidden = !remoteFollowing || followed;
    stop.disabled = busy;
    document.getElementById("appPushScope").disabled = busy || needsReload;
    document.getElementById("appPushEvents").disabled = busy || needsReload;
    updateScope();
    toggle.disabled = busy;
    input.disabled = busy;
    save.hidden = test.hidden = !followed;
    save.disabled = busy || needsReload || !titles.goal.trim() || !titles.final.trim() ||
      (Object.keys(titles).every(key => titles[key].trim() === savedTitles[key]) && JSON.stringify(tidy(filters)) === savedFilters);
    test.disabled = busy || !titles[type].trim();
    previewTitle.textContent = `${titles[type].trim() || defaults[type]} · ${previews[type].score}`;
    previewBody.textContent = previews[type].body;
    if(!busy){
      const settings = needsReload ? null : {...JSON.parse(savedFilters),followed};
      const serialized = JSON.stringify(settings);
      if(serialized !== lastPublishedSettings){
        lastPublishedSettings = serialized;
        document.dispatchEvent(new CustomEvent("calcio:push-saved",{detail:settings}));
      }
    }
  }

  function preferences(){
    return {goal:titles.goal.trim(),final:titles.final.trim(),...tidy(filters)};
  }

  function applyPreferences(data){
    savedTitles = {goal:data.goal || defaults.goal,final:data.final || defaults.final};
    titles = {...savedTitles};
    filters = tidy(data);
    savedFilters = JSON.stringify(filters);
    input.value = titles[type];
    if(teamDetails.open) showRoster();
  }

  function confirmPreferences(data){
    const wanted = preferences();
    if(JSON.stringify(tidy(wanted)) !== JSON.stringify(tidy(data)) ||
       wanted.goal !== data.goal || wanted.final !== data.final){
      throw new Error("Il server non ha confermato le preferenze. Controlla il deploy del Worker e riprova.");
    }
    applyPreferences(data);
  }

  async function checkTest() {
    clearTimeout(testTimer);
    if (!testMessage || testCheckInProgress || !panel.open || document.hidden || !localStorage.getItem(TOKEN_KEY)) return;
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
          followed = remoteFollowing = false;
          render();
        }
      }
      if (["queued", "accepted"].includes(state) && Date.now() < testDeadline && panel.open && !document.hidden) {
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

  button.addEventListener("click", () => {
    panel.showModal();
    panel.scrollTop = 0;
    button.setAttribute("aria-expanded","true");
    checkTest();
  });
  document.getElementById("appPushClose").addEventListener("click",()=>panel.close());
  panel.addEventListener("close",()=>{
    button.setAttribute("aria-expanded","false");
    clearTimeout(testTimer);
    button.focus({preventScroll:true});
  });
  panel.addEventListener("click",event=>{
    if(event.target !== panel) return;
    const rect = panel.getBoundingClientRect();
    if(event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom){
      panel.close();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(testTimer);
    else checkTest();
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

  async function unsubscribe(){
    await authenticated(SUBSCRIPTION_PATH,"DELETE");
    remoteFollowing = followed = false;
    message.textContent = "Avvisi disattivati su questo dispositivo.";
    testMessage.textContent = "";
    clearTimeout(testTimer);
    testDeadline = 0;
    if(subscription){
      await subscription.unsubscribe();
      subscription = await registration.pushManager.getSubscription();
    }
  }

  stop.addEventListener("click",()=>perform(unsubscribe));
  toggle.addEventListener("click", () => perform(async () => {
    if(needsReload) return load();
    if(followed) return unsubscribe();
    if(Notification.permission === "denied"){
      throw new Error("Consenti le notifiche nelle impostazioni del dispositivo.");
    }
    if(!registration || !applicationKey){
      await prepare();
      message.textContent = "Tocca di nuovo Attiva avvisi.";
      return;
    }
    subscription ||= await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:applicationKey});
    const state = await authenticated(SUBSCRIPTION_PATH,"POST",{
      subscription:subscription.toJSON(),preferences:preferences()
    });
    remoteFollowing = followed = state.subscribed;
    if(!followed) throw new Error("Iscrizione non confermata. Riprova.");
    confirmPreferences(await authenticated(PREFERENCES_PATH));
    message.textContent = "Preferenze salvate. Avvisi attivi su questo dispositivo.";
  }));

  save.addEventListener("click", () => perform(async () => {
    const data = await authenticated(PREFERENCES_PATH,"PUT",preferences());
    confirmPreferences(data);
    message.textContent = "Preferenze salvate.";
  }));

  test.addEventListener("click", () => perform(async () => {
    await authenticated(TEST_PATH, "POST", { type, title: titles[type] });
    message.textContent = "Prova programmata. Torna ora alla schermata Home.";
    testDeadline = Date.now() + 35_000;
    checkTest();
  }));

  async function load() {
    busy = true;
    needsReload = false;
    button.hidden = false;
    input.value = titles[type];
    render();
    try {
      await prepare();
      if(localStorage.getItem(TOKEN_KEY)){
        const state = await authenticated(SUBSCRIPTION_PATH);
        remoteFollowing = state.subscribed;
        if(remoteFollowing){
          applyPreferences(await authenticated(PREFERENCES_PATH));
          const usable = subscription && Notification.permission === "granted";
          if(usable && state.endpoint && state.endpoint !== subscription.endpoint){
            await authenticated(SUBSCRIPTION_PATH,"POST",{subscription:subscription.toJSON()});
          }
          followed = Boolean(usable);
        }
      }
    } catch {
      needsReload = true;
      message.textContent = "Impostazioni avvisi non disponibili. Tocca Ricarica preferenze.";
    } finally {
      busy = false;
      render();
    }
  }

  load();
})();
