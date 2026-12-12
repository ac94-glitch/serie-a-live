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
  const trial = document.getElementById("appPushTrial");
  const previewTitle = document.getElementById("appPushPreviewTitle");
  const previewBody = document.getElementById("appPushPreviewBody");
  const typeButtons = [...panel.querySelectorAll("[data-push-type]")];
  const defaults = { goal: "⚽ Gol", final: "🏁 Finale" };
  const previews = {
    goal: { title: "Milan [2] - 0 Inter", body: "10’ - A. Rabiot" },
    final: { title: "Milan 3 - 1 Inter", body: "Risultato Finale" }
  };

  const leagueSelect = document.getElementById("appPushLeague");
  const allTeams = document.getElementById("appPushAllTeams");
  const teamPicker = document.getElementById("appPushTeams");
  const teamSelect = document.getElementById("appPushTeamSelect");
  const teamStatus = document.getElementById("appPushTeamStatus");
  const teamsRetry = document.getElementById("appPushTeamsRetry");
  const goalsEnabled = document.getElementById("appPushGoals");
  const finalsEnabled = document.getElementById("appPushFinals");
  const stop = document.getElementById("appPushStop");
  const extra = [...panel.querySelectorAll("[data-alert]")];
  const mute = document.getElementById("matchMute");
  let muted = [];
  let fixtures = [];
  let catalog;
  let filters = {leagues:["ita.1"],teams:[],events:{goal:true,final:true}};
  let remoteFollowing = false;
  const rosters = new Map();

  function tidy(filters){
    const leagues = [...new Set(filters.leagues ?? ["ita.1"])].sort();
    const teams = (filters.teams ?? []).map(({league,id})=>({league,id:String(id)}))
      .sort((a,b)=>a.league.localeCompare(b.league) || a.id.localeCompare(b.id));
    const events = {goal:filters.events?.goal ?? true,final:filters.events?.final ?? true};
    for(const input of extra){
      const key = input.dataset.alert;
      events[key] = filters.events?.[key] ?? (key==="correction" && events.goal);
    }
    return {leagues,teams,events};
  }

  filters = tidy(filters);
  let savedFilters = JSON.stringify(filters);

  document.addEventListener("calcio:push-leagues",event=>{
    catalog = event.detail;
    leagueSelect.replaceChildren(...catalog.leagues.map(league=>new Option(league.name,league.id)));
    leagueSelect.value = catalog.current;
    // push.js may finish loading preferences before app.js attaches its listeners.
    queueMicrotask(()=>{ lastPublishedSettings = undefined; render(); });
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
    teamPicker.hidden = allTeams.checked;
    goalsEnabled.checked = filters.events.goal;
    finalsEnabled.checked = filters.events.final;
    for(const input of extra) input.checked = filters.events[input.dataset.alert];

  }

  function showRoster(){
    const id = leagueSelect.value;
    const entry = rosters.get(id);
    teamsRetry.hidden = !entry?.error;
    const teams = new Map((entry?.teams || []).map(team=>[team.id,team.name]));
    const selected = new Set(filters.teams.filter(team=>team.league === id).map(team=>team.id));
    for(const teamId of selected){
      if(!teams.has(teamId)) teams.set(teamId,`Squadra ${teamId}`);
    }
    teamSelect.replaceChildren(...Array.from(teams,([teamId,name])=>
      new Option(name,teamId,false,selected.has(teamId))
    ));
    teamSelect.disabled = !teams.size;
    teamStatus.textContent = entry?.error ? "Elenco squadre non disponibile." :
      entry?.teams ? "" : "Caricamento squadre…";
  }

  async function loadRoster(){
    if(!catalog || !panel.open || teamPicker.hidden) return;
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
    updateScope();
    loadRoster();
  });
  allTeams.addEventListener("change",()=>{
    const id = leagueSelect.value;
    filters.leagues = filters.leagues.filter(league=>league !== id);
    if(allTeams.checked) filters.leagues.push(id);
    render();
    loadRoster();
  });
  teamsRetry.addEventListener("click",()=>{rosters.delete(leagueSelect.value);loadRoster();});
  teamSelect.addEventListener("change",()=>{
    const league = leagueSelect.value;
    const selected = Array.from(teamSelect.selectedOptions,option=>({league,id:option.value}));
    filters.teams = [...filters.teams.filter(team=>team.league !== league),...selected];
    render();
  });
  for(const [control,key] of [[goalsEnabled,"goal"],[finalsEnabled,"final"],...extra.map(input=>[input,input.dataset.alert])]){
    control.addEventListener("change",()=>{
      filters.events[key] = control.checked;
      if(key === "goal" && !control.checked) filters.events.correction = false;
      render();
    });
  }

  let type = "goal";
  let titles = { ...defaults };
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
    toggle.classList.toggle("primary", !followed);
    toggle.textContent = needsReload ? "Ricarica preferenze" : followed ? "Disattiva avvisi" : remoteFollowing ? "Riattiva avvisi" : "Attiva avvisi";
    stop.hidden = !remoteFollowing || followed;
    stop.disabled = busy;
    document.getElementById("appPushScope").disabled = busy || needsReload;
    document.getElementById("appPushEvents").disabled = busy || needsReload;
    updateScope();
    toggle.disabled = busy;
    mute.disabled = busy || needsReload;
    const changed = JSON.stringify(tidy(filters)) !== savedFilters;
    save.hidden = !followed || !changed;
    save.disabled = busy || needsReload;
    trial.hidden = !followed;
    test.disabled = busy || needsReload;
    previewTitle.textContent = previews[type].title;
    previewBody.textContent = previews[type].body;
    if(!busy){
      const settings = needsReload ? null : {...JSON.parse(savedFilters),followed,muted,fixtures};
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
    titles = {goal:data.goal || defaults.goal,final:data.final || defaults.final};
    muted = data.muted || [];
    fixtures = data.fixtures || [];
    filters = tidy(data);
    savedFilters = JSON.stringify(filters);
    if(panel.open) loadRoster();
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
    if (!trial.open || trial.hidden || testCheckInProgress || !panel.open || document.hidden || !localStorage.getItem(TOKEN_KEY)) return;
    testCheckInProgress = true;
    try {
      const { state, code } = await authenticated(TEST_PATH);
      const labels = {
        none: "",
        queued: "Prova in attesa di invio.",
        accepted: "In attesa di conferma.",
        shown: "Il dispositivo ha confermato la ricezione.",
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

  let pageScrollY = 0;
  button.addEventListener("click", () => {
    pageScrollY = window.scrollY;
    panel.showModal();
    document.body.style.setProperty("--app-push-scroll-top",`-${pageScrollY}px`);
    document.body.classList.add("app-push-open");
    loadRoster();
    panel.scrollTop = 0;
    button.setAttribute("aria-expanded","true");
    trial.open = false;
  });
  trial.addEventListener("toggle",checkTest);
  document.getElementById("appPushClose").addEventListener("click",()=>panel.close());
  panel.addEventListener("close",()=>{
    document.body.classList.remove("app-push-open");
    document.body.style.removeProperty("--app-push-scroll-top");
    window.scrollTo({top:pageScrollY,behavior:"instant"});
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
    render();
  }));

  async function unsubscribe(){
    await authenticated(SUBSCRIPTION_PATH,"DELETE");
    remoteFollowing = followed = false;
    muted = [];
    fixtures = [];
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

  mute.addEventListener("click",()=>{
    const {matchId,league,date,single} = mute.dataset;
    if(!matchId || mute.hidden) return;
    const active = mute.getAttribute("aria-pressed")==="true";
    perform(async()=>{
      try{
        const saved = JSON.parse(savedFilters);
        if(!Object.values(saved.events).some(Boolean)){
          window.alert("Scegli almeno un tipo di avviso nella campanella generale.");
          return;
        }
        if(!followed){
          if(Notification.permission==="denied") throw new Error("Consenti le notifiche nelle impostazioni del dispositivo.");
          subscription ||= await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:applicationKey});
          const preferences = {...titles,leagues:[],teams:[],events:saved.events,fixture:{id:matchId,league,date}};
          const state = await authenticated(SUBSCRIPTION_PATH,"POST",{
            subscription:subscription.toJSON(),preferences:remoteFollowing ? undefined : preferences
          });
          if(!state.subscribed) throw new Error();
          const restored = remoteFollowing;
          remoteFollowing = followed = true;
          if(!restored){
            applyPreferences(await authenticated(PREFERENCES_PATH));
            if(!fixtures.some(f=>f.id===matchId && f.league===league)) throw new Error();
            return;
          }
        }
        const data = await authenticated(PREFERENCES_PATH,"PUT",{
          matchId,league,date,single:single==="true",muted:active
        });
        if(!Array.isArray(data.muted) || data.muted.includes(matchId)!==active ||
           !Array.isArray(data.fixtures)) throw new Error();
        muted = data.muted;
        fixtures = data.fixtures;
      }catch(error){
        window.alert(Notification.permission==="denied" ? "Consenti le notifiche nelle impostazioni del dispositivo." :
          "Impossibile aggiornare le notifiche della partita. Riprova.");
      }
    });
  });

  save.addEventListener("click", () => perform(async () => {
    const data = await authenticated(PREFERENCES_PATH,"PUT",preferences());
    confirmPreferences(data);
    message.textContent = "Preferenze salvate.";
  }));

  test.addEventListener("click", () => perform(async () => {
    await authenticated(TEST_PATH, "POST", { type, title: titles[type] });
    testMessage.textContent = "Prova programmata. Torna alla Home.";
    testDeadline = Date.now() + 35_000;
    checkTest();
  }));

  async function load() {
    busy = true;
    needsReload = false;
    button.hidden = false;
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
      loadRoster();
    }
  }

  load();
})();
