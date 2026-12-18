(() => {
  "use strict";

  const PUSH_API = "https://serie-a-live-push.alessio-canniz.workers.dev";
  const TOKEN_KEY = "serie-a-live-push-token";
  const SUBSCRIPTION_PATH = "/matches/all";
  const PREFERENCES_PATH = "/notifications/preferences";
  const TEST_PATH = "/notifications/test";
  const button = document.getElementById("appPushButton");
  const panel = document.getElementById("appPushPanel");
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  panel.classList.toggle("no-push",!supported);
  const showToday = document.getElementById("showToday");
  showToday.onchange = ()=>catalog.setToday(editingLeague,showToday.checked);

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

  const editor = document.getElementById("leagueSettings");
  const leagueAll = document.getElementById("leagueAll");
  const teamSummary = document.getElementById("teamSummary");
  let editingLeague = null;
  let opener = button;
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
    if(!supported) return;
    // push.js may finish loading preferences before app.js attaches its listeners.
    queueMicrotask(()=>{ lastPublishedSettings = undefined; render(); });
  },{once:true});

  function updateScope(){
    if(!catalog) return;
    const saved = JSON.parse(savedFilters);
    const leagues = followed ? saved.leagues : [];
    const teams = followed ? saved.teams : [];
    const leagueName = id=>catalog.leagues.find(l=>l.id===id)?.name || id;
    document.getElementById("countLeagues").textContent = leagues.length;
    leagueList.textContent = leagues.map(leagueName).join(" · ") || "Nessuna competizione attiva.";
    document.getElementById("countTeams").textContent = new Set(teams.map(t=>t.id)).size;
    teamSummary.replaceChildren();
    if(!teams.length) teamSummary.textContent = "Nessuna squadra selezionata singolarmente.";
    for(const {league,id} of teams){
      const row = document.createElement("div");
      const name = rosters.get(league)?.teams?.find(t=>t.id===id)?.name;
      row.textContent = (name || (rosters.get(league)?.error ? "Squadra "+id : "Caricamento…"))+" · "+leagueName(league);
      teamSummary.append(row);
    }
    const active = fixtures.filter(f=>followed && f.until>Date.now() && !muted.includes(f.id));
    document.getElementById("countFixtures").textContent = active.length;
    fixtureList.replaceChildren();
    if(!active.length) fixtureList.textContent = "Usa la campanella nei dettagli di una partita per seguirla.";
    for(const f of active){
      const row = document.createElement("div");
      row.className = "ios-row";
      const name = names[f.id] || (catalog.leagues.find(l=>l.id===f.league)?.name || f.league)+" · "+f.id;
      row.textContent = name;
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

  const picker = document.getElementById("clubPicker");
  const search = document.getElementById("clubSearch");
  picker.addEventListener("toggle",loadRoster);
  search.addEventListener("input",showRoster);
  const normalize = s=>String(s).normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().trim();
  function rosterIds(){
    if(editingLeague) return picker.open ? [editingLeague] : [];
    if(!teamGroup.open || !followed) return [];
    return [...new Set(JSON.parse(savedFilters).teams.map(t=>t.league))];
  }

  function showRoster(){
    if(!panel.open || !catalog) return;
    const ids = rosterIds();
    const failed = ids.some(id=>rosters.get(id)?.error);
    const loading = ids.some(id=>!rosters.get(id)?.teams && !rosters.get(id)?.error);
    teamsRetry.hidden = !failed;
    teamStatus.textContent = failed ? "Elenco squadre incompleto." : loading ? "Caricamento squadre…" : "";
    leagueAll.checked = filters.leagues.includes(editingLeague);
    document.getElementById("allHelp").hidden = !leagueAll.checked;
    if(!editingLeague || !picker.open) return;
    const query = normalize(search.value);
    const all = filters.leagues.includes(editingLeague);
    const teams = new Map((rosters.get(editingLeague)?.teams || []).map(team=>[team.id,team]));
    const chosen = new Set(filters.teams.filter(t=>t.league===editingLeague).map(t=>t.id));
    if(failed) for(const id of chosen) if(!teams.has(id)) teams.set(id,{id,name:"Squadra "+id});
    const rows = document.createDocumentFragment();
    for(const {id,name,logo} of teams.values()){
      if(query && !normalize(name).includes(query)) continue;
      const row = document.createElement("button");
      row.type = "button";
      row.className = "ios-row club-bell";
      row.dataset.club = id;
      row.disabled = all;
      const active = all || chosen.has(id);
      row.setAttribute("aria-pressed",String(active));
      row.setAttribute("aria-label","Notifiche "+name);
      if(logo){
        const img = document.createElement("img");
        img.alt = "";
        img.className = "club-crest";
        img.dataset.club = name;
        img.loading = "lazy";
        img.src = logo;
        row.append(img);
      }
      const bell = document.createElement("i");
      bell.setAttribute("aria-hidden","true");
      bell.className = active ? "ph ph-bell-ringing" : "ph ph-bell-slash";
      row.append(name,bell);
      rows.append(row);
    }
    if(!rows.childElementCount && query && !failed && !loading) rows.append("Nessuna squadra trovata");
    clubList.replaceChildren(rows);
  }

  function loadRoster(){
    if(!catalog || !panel.open) return;
    for(const id of rosterIds()){
      if(rosters.has(id)) continue;
      rosters.set(id,{});
      catalog.teams(id).then(teams=>{
        if(!teams.length) throw new Error();
        rosters.set(id,{teams});
      }).catch(()=>rosters.set(id,{error:true})).finally(()=>{
        if(panel.open){updateScope();showRoster();}
      });
    }
    showRoster();
  }

  teamGroup.addEventListener("toggle",loadRoster);
  teamsRetry.addEventListener("click",()=>{
    for(const id of rosterIds()) if(rosters.get(id)?.error) rosters.delete(id);
    loadRoster();
  });
  leagueAll.addEventListener("change",()=>{
    filters.leagues = filters.leagues.filter(id=>id!==editingLeague);
    if(leagueAll.checked) filters.leagues.push(editingLeague);
    autoSave();
  });
  clubList.addEventListener("click",event=>{
    const row = event.target.closest("button[data-club]");
    if(!row || busy || !editingLeague || leagueAll.checked) return;
    const id = row.dataset.club;
    const selected = filters.teams.find(t=>t.league===editingLeague && t.id===id);
    if(selected) filters.teams = filters.teams.filter(t=>t!==selected);
    else filters.teams.push({league:editingLeague,id});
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

  async function prepare(){
    if(setup) return setup;
    // Fetch registration and remote preferences in parallel. Older workers
    // still support the separate key and preferences endpoints.
    const remote=localStorage.getItem(TOKEN_KEY) ? authenticated(SUBSCRIPTION_PATH) : request("/vapid-key");
    const local=(window.calcioRegistration ||= navigator.serviceWorker.register("./service-worker.js",{scope:"./"}))
      .then(()=>navigator.serviceWorker.ready)
      .then(async worker=>({worker,existing:await worker.pushManager.getSubscription()}));
    let timer;
    const timeout=new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error("Registrazione notifiche non disponibile.")),10000);
    });
    setup=Promise.all([Promise.race([local,timeout]),remote]).then(async ([{worker,existing},state])=>{
      const data=state.key ? state : await request("/vapid-key");
      const base64=data.key.replace(/-/g,"+").replace(/_/g,"/");
      const padded=base64.padEnd(Math.ceil(base64.length / 4)*4,"=");
      applicationKey=Uint8Array.from(atob(padded),char=>char.charCodeAt(0));
      registration=worker;
      subscription=existing;
      return state;
    }).catch(error=>{
      window.calcioRegistration=null;
      setup=null;
      throw error;
    }).finally(()=>clearTimeout(timer));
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
    editor.disabled = busy || needsReload;
    toggle.parentElement.hidden = Boolean(editingLeague && followed && !needsReload);
    if(editingLeague && !followed && !needsReload) document.getElementById("pushLabel").textContent = "Attiva notifiche generali";
    updateScope();
    if(panel.open) loadRoster();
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
  function openSettings(trigger,league=null){
    if(panel.open || !catalog) return;
    opener = trigger;
    editingLeague = league;
    search.value = "";
    document.getElementById("todaySetting").hidden = !league;
    if(league) showToday.checked = catalog.visibleToday(league);
    document.getElementById("appPushHeading").textContent = catalog.leagues.find(l=>l.id===league)?.name || "Notifiche";
    editor.hidden = !editingLeague;
    document.getElementById("pushOverview").hidden = !!editingLeague;
    pageScrollY = window.scrollY;
    for(const group of panel.querySelectorAll("details")) group.open = false;
    panel.showModal();
    if(supported) render();
    document.body.style.setProperty("--app-push-scroll-top",`-${pageScrollY}px`);
    document.body.classList.add("app-push-open");
    document.getElementById("pushScroll").scrollTop = 0;
    opener.setAttribute("aria-expanded","true");
  }
  button.addEventListener("click",()=>openSettings(button));
  document.addEventListener("click",event=>{
    const gear = event.target.closest("[data-push-league]");
    if(gear) openSettings(gear,gear.dataset.pushLeague);
  });
  trial.addEventListener("toggle",checkTest);
  const closePanel = ()=>appMotion.dismiss(panel,()=>panel.close());
  panel.addEventListener("cancel",event=>{event.preventDefault();closePanel();});
  document.getElementById("appPushClose").addEventListener("click",closePanel);
  panel.addEventListener("close",()=>{
    document.body.classList.remove("app-push-open");
    document.body.style.removeProperty("--app-push-scroll-top");
    window.scrollTo({top:pageScrollY,behavior:"instant"});
    opener.setAttribute("aria-expanded","false");
    clearTimeout(testTimer);
    opener.focus({preventScroll:true});
  });
  panel.addEventListener("click",event=>{
    if(event.target !== panel) return;
    const rect = panel.getBoundingClientRect();
    if(event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom){
      closePanel();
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
      setup=null;
      const state=await prepare();
      if(state.subscribed!==undefined){
        remoteFollowing = state.subscribed;
        if(remoteFollowing){
          applyPreferences(state.preferences || await authenticated(PREFERENCES_PATH));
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

  if(supported){
    window.addEventListener("online",()=>{if(needsReload && !busy) load();});
    if("serviceWorker" in navigator) navigator.serviceWorker.addEventListener?.("controllerchange",()=>{
      if(needsReload && !busy) load();
    });
    load();
  }
})();
