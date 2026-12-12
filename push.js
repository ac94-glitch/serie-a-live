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

  const clubFilters = document.getElementById("clubFilters");
  const clubList = document.getElementById("clubList");
  const teamGroup = document.getElementById("followTeams");
  const leagueList = document.getElementById("leagueList");
  const fixtureList = document.getElementById("fixtureList");
  const localKey = "calcio-live-push-filters";
  const namesKey = "calcio-live-fixtures";
  let names = {};
  try { names = JSON.parse(localStorage.getItem(namesKey)) || {}; } catch {}
  function cache(key,value){
    try { localStorage.setItem(key,JSON.stringify(value)); } catch {}
  }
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
  try {
    const local = JSON.parse(localStorage.getItem(localKey));
    if(local) filters = tidy(local);
  } catch {}
  let savedFilters = JSON.stringify(filters);

  document.addEventListener("calcio:push-leagues",event=>{
    catalog = event.detail;
    for(const league of catalog.leagues){
      const label = document.createElement("label");
      label.className = "ios-row";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.setAttribute("role","switch");
      input.value = league.id;
      label.append(league.name,input);
      leagueList.append(label);
    }
    // push.js may finish loading preferences before app.js attaches its listeners.
    queueMicrotask(()=>{ lastPublishedSettings = undefined; render(); });
  },{once:true});

  function updateScope(){
    if(!catalog) return;
    for(const input of leagueList.querySelectorAll("input")) input.checked = filters.leagues.includes(input.value);
    document.getElementById("countLeagues").textContent = filters.leagues.length;
    document.getElementById("countTeams").textContent = new Set(filters.teams.map(t=>t.id)).size;
    const active = fixtures.filter(f=>f.until>Date.now() && !muted.includes(f.id));
    document.getElementById("countFixtures").textContent = active.length;
    fixtureList.replaceChildren();
    if(!active.length) fixtureList.textContent = "Usa la campanella nei dettagli di una partita per seguirla.";
    for(const f of active){
      const row = document.createElement("div");
      row.className = "ios-row";
      const name = names[f.id] || (catalog.leagues.find(l=>l.id===f.league)?.name || f.league)+" · "+f.id;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Silenzia";
      remove.setAttribute("aria-label","Silenzia "+name);
      remove.addEventListener("click",()=>perform(async()=>{
        const data = await authenticated(PREFERENCES_PATH,"PUT",{matchId:f.id,league:f.league,single:false,muted:true});
        muted = data.muted;
        fixtures = data.fixtures;
      }));
      row.append(name,remove);
      fixtureList.append(row);
    }
    goalsEnabled.checked = filters.events.goal;
    finalsEnabled.checked = filters.events.final;
    for(const input of extra){
      const on = filters.events[input.dataset.alert];
      if(input.tagName==="SELECT") input.value = on ? "on" : "off";
      else input.checked = on;
    }

  }

  const normalizeClub = name=>name.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();

  function filterClubs(){
    const range = clubFilters.querySelector("[aria-pressed=true]").dataset.range;
    let count = 0;
    for(const row of clubList.children){
      const visible = range==="all" || (range==="saved"
        ? row.querySelector("input").checked
        : [...row.dataset.initials].some(c=>c>=range[0] && c<=range[1]));
      row.hidden = !visible;
      if(!row.hidden) count++;
    }
    const missing = catalog.leagues.filter(l=>rosters.get(l.id)?.error);
    const loading = catalog.leagues.some(l=>!rosters.get(l.id)?.teams && !rosters.get(l.id)?.error);
    teamsRetry.hidden = !missing.length;
    teamStatus.textContent = loading ? "Caricamento squadre…" :
      missing.length ? "Dati non disponibili per " + missing.map(l=>l.name).join(", ") :
      count ? "" : range==="saved" ? "Nessuna squadra selezionata singolarmente." : "Nessuna squadra trovata.";
  }

  function showRoster(){
    if(!catalog || !teamGroup.open) return;
    const entries = [];
    for(const league of catalog.leagues){
      const teams = new Map((rosters.get(league.id)?.teams || []).map(t=>[String(t.id),t.name]));
      for(const saved of filters.teams){
        if(saved.league===league.id && !teams.has(saved.id)) teams.set(saved.id,"Squadra "+saved.id);
      }
      for(const [id,name] of teams) entries.push({id,name,league});
    }
    entries.sort((a,b)=>a.name.localeCompare(b.name,"it"));
    const position = clubList.scrollTop;
    const rows = document.createDocumentFragment();
    for(const {id,name,league} of entries){
      const row = document.createElement("label");
      row.className = "ios-row";
      // Include anche il nome senza prefisso, per esempio AC Milan sotto A e M.
      const normalized = normalizeClub(name).toUpperCase().replace(/^[^A-Z]+/,"");
      const short = normalized.replace(/^(?:(?:AC|AS|SS|FC|CF|SC|US|RC|CD|UD|SSC|VFB|VFL|SV)\s+)+/,"");
      row.dataset.initials = normalized.slice(0,1)+short.slice(0,1);
      const text = document.createElement("span");
      const note = document.createElement("small");
      note.textContent = league.name + (filters.leagues.includes(league.id) ? " · già inclusa" : "");
      text.append(name,note);
      const input = document.createElement("input");
      input.type = "checkbox";
      input.setAttribute("role","switch");
      input.dataset.league = league.id;
      input.value = id;
      input.checked = filters.teams.some(t=>t.league===league.id && t.id===id);
      row.append(text,input);
      rows.append(row);
    }
    clubList.replaceChildren(rows);
    filterClubs();
    clubList.scrollTop = position;
  }

  function loadRoster(){
    if(!catalog || !panel.open || !teamGroup.open) return;
    for(const {id} of catalog.leagues){
      if(rosters.has(id)) continue;
      rosters.set(id,{});
      catalog.teams(id).then(teams=>{
        if(!teams.length) throw new Error();
        rosters.set(id,{teams});
      }).catch(()=>rosters.set(id,{error:true})).finally(showRoster);
    }
    showRoster();
  }

  function setClubRange(range){
    for(const button of clubFilters.children){
      button.setAttribute("aria-pressed",String(button.dataset.range===range));
    }
    filterClubs();
    clubList.scrollTop = 0;
  }
  teamGroup.addEventListener("toggle",()=>{
    if(!teamGroup.open || !catalog) return;
    setClubRange("all");
    loadRoster();
  });
  clubFilters.addEventListener("click",event=>{
    const button = event.target.closest("button[data-range]");
    if(button) setClubRange(button.dataset.range);
  });
  leagueList.addEventListener("change",event=>{
    const id = event.target.value;
    filters.leagues = filters.leagues.filter(league=>league !== id);
    if(event.target.checked) filters.leagues.push(id);
    autoSave();
    loadRoster();
  });
  teamsRetry.addEventListener("click",()=>{
    for(const [id,entry] of rosters) if(entry.error) rosters.delete(id);
    loadRoster();
  });
  clubList.addEventListener("change",({target})=>{
    const league = target.dataset.league;
    const id = target.value;
    filters.teams = filters.teams.filter(t=>t.league!==league || t.id!==id);
    if(target.checked) filters.teams.push({league,id});
    filterClubs();
    autoSave();
  });
  for(const [control,key] of [[goalsEnabled,"goal"],[finalsEnabled,"final"],...extra.map(input=>[input,input.dataset.alert])]){
    control.addEventListener("change",()=>{
      filters.events[key] = control.tagName==="SELECT" ? control.value==="on" : control.checked;
      autoSave();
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
    toggle.setAttribute("aria-checked",String(followed));
    document.getElementById("pushLabel").textContent = needsReload ? "Ricarica preferenze" : "Notifiche attive";
    stop.hidden = !remoteFollowing || followed;
    stop.disabled = busy;
    document.getElementById("appPushScope").disabled = busy || needsReload;
    document.getElementById("appPushEvents").disabled = busy || needsReload;
    updateScope();
    toggle.disabled = busy;
    mute.disabled = busy || needsReload;
    const changed = JSON.stringify(tidy(filters)) !== savedFilters;
    save.hidden = busy || !followed || !changed;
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
    cache(localKey,filters);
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
    for(const group of panel.querySelectorAll("details")) group.open = false;
    panel.showModal();
    render();
    document.body.style.setProperty("--app-push-scroll-top",`-${pageScrollY}px`);
    document.body.classList.add("app-push-open");
    loadRoster();
    document.getElementById("pushScroll").scrollTop = 0;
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

  }));

  mute.addEventListener("click",()=>{
    const {matchId,league,date,single} = mute.dataset;
    if(!matchId || mute.hidden) return;
    if(single==="true" && mute.dataset.matchName){
      names[matchId] = mute.dataset.matchName;
      names = Object.fromEntries(Object.entries(names).filter(([id])=>id===matchId || fixtures.some(f=>f.id===id)));
      cache(namesKey,names);
    }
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

  function autoSave(){
    if(!followed){
      savedFilters = JSON.stringify(tidy(filters));
      cache(localKey,filters);
      render();
      return;
    }
    perform(async()=>{
      panel.setAttribute("aria-busy","true");
      try {
        confirmPreferences(await authenticated(PREFERENCES_PATH,"PUT",preferences()));
      } catch {
        throw new Error("Modifiche non salvate. Riprova.");
      } finally { panel.removeAttribute("aria-busy"); }
    });
  }
  save.addEventListener("click",autoSave);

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
