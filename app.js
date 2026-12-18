(() => {
  "use strict";

  const COMPETITIONS = {
    "uefa.champions": {name:"Champions League", country:"Europa", logo:2, cup:true},
    "uefa.europa": {name:"Europa League", country:"Europa", logo:2310, cup:true},
    "uefa.europa.conf": {name:"Conference League", country:"Europa", logo:20296, cup:true},
    "ita.1": {name:"Serie A", country:"Italia", logo:12},
    "ita.coppa_italia": {name:"Coppa Italia", country:"Italia", logo:2192, cup:true},
    "esp.1": {
      name:"LaLiga", country:"Spagna", logo:15,
      // The 2026/27 ESPN fixture IDs form 38 verified blocks of 10.
      matchdays:{season:2026, firstId:401882926, lastId:401882547}
    },
    "esp.copa_del_rey": {name:"Copa del Rey", country:"Spagna", logo:80, cup:true},
    "eng.1": {name:"Premier League", country:"Inghilterra", logo:23},
    "eng.fa": {name:"FA Cup", country:"Inghilterra", logo:40, cup:true},
    "eng.league_cup": {name:"Carabao Cup", country:"Inghilterra", logo:41, cup:true},
    "ger.1": {name:"Bundesliga", country:"Germania", logo:10},
    "ger.dfb_pokal": {name:"DFB-Pokal", country:"Germania", logo:2061, cup:true},
    "fra.1": {name:"Ligue 1", country:"Francia", logo:9},
    "fra.coupe_de_france": {name:"Coupe de France", country:"Francia", logo:182, cup:true}
  };
  const cups = globalThis.CalcioCups;
  const tableTitle = id=>cups.stages[id] ? "Tabellone" : "Classifica";
  const COMPETITION_KEY = "serie-a-live-competition";
  const pageUrl = new URL(window.location.href);
  const requestedStats = pageUrl.searchParams.get("stats");
  if(requestedStats){
    pageUrl.searchParams.delete("stats");
    history.replaceState(history.state,"",pageUrl);
  }
  const requestedLeague = pageUrl.searchParams.get("league");
  const isMatchDeepLink = /^\d{1,20}$/.test(pageUrl.searchParams.get("match") || "");
  const defaultLeague = "ita.1";
  let preferredLeague;
  try{
    preferredLeague = localStorage.getItem(COMPETITION_KEY);
    if(!isMatchDeepLink && !requestedStats && Object.hasOwn(COMPETITIONS,requestedLeague)){
      localStorage.setItem(COMPETITION_KEY,requestedLeague);
    }
  }catch(_){}
  const leagueId = Object.hasOwn(COMPETITIONS,requestedLeague)
    ? requestedLeague
    : !isMatchDeepLink && Object.hasOwn(COMPETITIONS,preferredLeague) ? preferredLeague : defaultLeague;
  const competition = COMPETITIONS[leagueId];
  const SITE_ROOT = "https://site.api.espn.com/apis/site/v2/sports/soccer";
  const SITE = `${SITE_ROOT}/${leagueId}`;
  const STANDINGS = `https://site.api.espn.com/apis/v2/sports/soccer/${leagueId}/standings`;
  const CORE_ROOT = "https://sports.core.api.espn.com/v2/sports/soccer/leagues";
  const REFRESH_MS = 60000;

  const content = document.getElementById("content");
  const errorBox = document.getElementById("error");
  const updated = document.getElementById("updated");
  const seasonLabel = document.getElementById("seasonLabel");
  const leagueBrand = document.getElementById("leagueBrand");
  const themeBtn = document.getElementById("themeBtn");
  const themeIcon = document.getElementById("themeIcon");
  const refreshBtn = document.getElementById("refreshBtn");
  const matchPage = document.getElementById("matchPage");
  const matchPageClose = document.getElementById("matchPageClose");
  const matchPageScroll = document.getElementById("matchPageScroll");
  const matchPageContent = document.getElementById("matchPageContent");
  const teamSheetBackdrop = document.getElementById("teamSheetBackdrop");
  const teamSheet = document.getElementById("teamSheet");
  const teamSheetContent = document.getElementById("teamSheetContent");

  const THEME_KEY = "serie-a-live-theme";
  let activeTab = "matches";
  let activeStatsTab = "standings";
  let rounds = {};
  let currentRound = 1;
  let selectedRound = 1;
  let seasonYear = new Date().getFullYear();
  let allEvents = [];
  let matchDetailsCache = new Map();
  let summaryCache = new Map();
  let standingsCache = null;
  let standingsBaseFetchedAt = 0;
  let standingsRequest = null;
  const pendingStandingFinals = new Map();
  const leaderLimit = 50;
  let scorersCache = null;
  let leadersRenderToken = 0;
  let cardPlaysCache = new Map();
  let seasonCalendarLoaded = false;
  let seasonCalendarPromise = null;
  let seasonStartDate = null;
  let seasonEndDate = null;
  let seasonHydrationTimer = null;
  let seasonLoadPromise = null;
  let seasonLoaded = false;
  let roundRefreshInFlight = false;
  let calendarRoundByDate = new Map();
  // Solo le date ESPN caricate con successo. Non cambia lo stato dell'interfaccia.
  const loadedCalendarDays = new Set();
  let matchesRenderToken = 0;
  let todayLiveOnly = false;
  const todayRange = 7;
  let todayOffset = 0;
  const todayBoards = new Map();
  let todayRenderToken = 0;
  let todayEvents = new Map();
  const todayEventLeagues = new WeakMap();
  let teamSheetRequestToken = 0;
  let teamSheetScrollY = 0;
  let matchPageRequestToken = 0;
  let matchPageRefreshToken = 0;
  let matchPageScrollY = 0;
  let matchPageOpenId = "";
  let matchPageSource = "matches";
  let matchPageModel = null;
  let matchPageTimelineMode = null;
  let teamSheetOpener = null;

  const expandedMatchDetails = new Set();
  const matchDetailTabs = new Map();

  const esc = value => String(value ?? "")
    .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
    .replace(/"/g,"&quot;").replace(/'/g,"&#039;");

  function statsSwitcher(){
    return `<div class="stats-switch ui-segments" role="group" aria-label="Statistiche">
      ${[["standings",tableTitle(leagueId)],["scorers","Marcatori"],["assists","Assist"]].map(([key,label])=>
        `<button type="button" data-stats-tab="${key}" class="${activeStatsTab===key?"active":""}" aria-pressed="${activeStatsTab===key}">${label}</button>`).join("")}
    </div>`;
  }
  function wrapStatsHtml(html,{live=false}={}){
    const title = {standings:tableTitle(leagueId),scorers:"Marcatori",assists:"Assist"}[activeStatsTab];
    return `<div class="stats-heading">
        <h2 class="page-title">${title}</h2>
        ${live ? '<span class="stand-live-badge"><span class="stand-live-dot"></span>LIVE</span>' : ""}
      </div>${statsSwitcher()}
      ${live ? '<div class="stand-live-note">Proiezione sui risultati delle partite in corso</div>' : ""}
      ${html}`;
  }
  function leagueLogoHtml(logo){
    const source = window.competitionLogos[logo];
    return `<span class="league-crest">
      <img class="competition-crest" data-logo="${logo}" src="${source}" alt="">
    </span>`;
  }

  function renderBrand(){
    if(activeTab === "today"){
      leagueBrand.innerHTML = '<img class="today-brand-icon" src="calcio-live-icon-180.png" alt=""><h1>Calcio Live</h1>';
      seasonLabel.textContent = hiddenToday.size ? "Le mie competizioni" : "Tutte le competizioni";
      return;
    }

    leagueBrand.innerHTML = `${leagueLogoHtml(competition.logo)}<h1>${competition.name}</h1>`;
    const nextYear = String(seasonYear + 1).slice(-2);
    seasonLabel.textContent = seasonStartDate ? `Stagione ${seasonYear}/${nextYear}` : "Stagione";
  }

  const orderKey = "calcio-ordine-competizioni";
  const defaultOrder = Object.keys(COMPETITIONS);
  let competitionOrder = defaultOrder.slice();
  try{
    const saved = JSON.parse(localStorage.getItem(orderKey));
    if(Array.isArray(saved)){
      competitionOrder = [...new Set([...saved.filter(id=>defaultOrder.includes(id)),...defaultOrder])];
      // Keep existing preferences and insert each new cup after its league.
      if(new Set(saved).size===7 && saved.length===7 && saved.every(id=>defaultOrder.includes(id) && !cups.stages[id] && id!=="uefa.europa.conf")){
        competitionOrder = saved.slice();
        for(const [i,id] of defaultOrder.entries()){
          if(!competitionOrder.includes(id)) competitionOrder.splice(competitionOrder.indexOf(defaultOrder[i-1])+1,0,id);
        }
      }
    }
  }catch(_){}
  const hiddenKey = "calcio-oggi-nascoste";
  const hiddenToday = new Set();
  try{
    for(const id of JSON.parse(localStorage.getItem(hiddenKey) || "[]")){
      if(defaultOrder.includes(id)) hiddenToday.add(id);
    }
  }catch(_){}
  let editingOrder = false;
  document.dispatchEvent(new CustomEvent("calcio:push-leagues", {detail:{
    current:leagueId,
    visibleToday:id=>!hiddenToday.has(id),
    setToday(id,show){
      if(show) hiddenToday.delete(id);
      else hiddenToday.add(id);
      try{localStorage.setItem(hiddenKey,JSON.stringify([...hiddenToday]));}catch(_){}
      todayLiveOnly = false;
    },
    leagues:competitionOrder.map(id=>({id,name:COMPETITIONS[id].name})),
    async teams(id){
      if(!Object.hasOwn(COMPETITIONS,id)) return [];
      if(cups.stages[id]){
        const data = await getJson(`${SITE_ROOT}/${id}/teams?limit=500`);
        return (data.sports?.[0]?.leagues?.[0]?.teams || []).map(c=>({
          id:String(c.team.id),logo:teamLogo(c),name:teamName(c)
        })).sort((a,b)=>a.name.localeCompare(b.name,"it"));
      }
      const data = await getJson(`https://site.api.espn.com/apis/v2/sports/soccer/${id}/standings`);
      return standingsEntriesFromPayload(data).map(entry=>({
        id:String(entry.team.id),logo:teamLogo(entry),
        name:entry.team.displayName || entry.team.shortDisplayName || entry.team.name
      })).sort((a,b)=>a.name.localeCompare(b.name,"it"));
    }
  }}));

  function renderCompetitions(){
    clearError();
    content.innerHTML = `<div class="order-heading"><h2 class="page-title">Competizioni</h2>
      <button id="editOrder" type="button" aria-pressed="${editingOrder}"><i class="ph ph-${editingOrder ? "check" : "arrows-down-up"}" aria-hidden="true"></i>${editingOrder ? "Fine" : "Riordina"}</button></div>
      <div class="competition-list">
        ${competitionOrder.map((id,index)=>{
          const league = COMPETITIONS[id];
          if(editingOrder){
            return `<div class="competition-card order-row">${leagueLogoHtml(league.logo)}
              <strong>${league.name}</strong><div>
              ${[[-1,"su","arrow-up"],[1,"giù","arrow-down"]].map(([step,label,arrow])=>
                `<button class="ui-icon" type="button" data-move="${step}" data-league="${id}" aria-label="Sposta ${league.name} ${label}" ${competitionOrder[index+step] ? "" : "disabled"}><i class="ph ph-${arrow}" aria-hidden="true"></i></button>`).join("")}
              </div></div>`;
          }
          const url = new URL(pageUrl);
          url.searchParams.delete("match");
          url.searchParams.set("league",id);
          const isCurrent = id === leagueId;
          const gear =
            `<button type="button" class="ui-icon league-gear" data-push-league="${id}" aria-label="Impostazioni ${league.name}" aria-haspopup="dialog" aria-controls="appPushPanel"><i class="ph ph-gear" aria-hidden="true"></i></button>`;
          return `<div class="competition-entry"><a class="competition-card" href="${esc(url.href)}"${isCurrent ? ' aria-current="true"' : ""}>
            ${leagueLogoHtml(league.logo)}
            <span><strong>${league.name}</strong><small>${league.country}</small></span>
            <i class="ph ph-${isCurrent ? "check" : "caret-right"}" aria-hidden="true"></i>
          </a>${gear}</div>`;
        }).join("")}
      </div>`;
    document.getElementById("editOrder").onclick = ()=>{
      editingOrder = !editingOrder;
      renderCompetitions();
      document.getElementById("editOrder").focus({preventScroll:true});
    };
    content.querySelectorAll("[data-move]").forEach(button=>{
      button.onclick = ()=>{
        const id = button.dataset.league;
        const index = competitionOrder.indexOf(id);
        const next = index + Number(button.dataset.move);
        if(!competitionOrder[next]) return;
        competitionOrder.splice(index,1);
        competitionOrder.splice(next,0,id);
        try{localStorage.setItem(orderKey,JSON.stringify(competitionOrder));}catch(_){}
        renderCompetitions();
        const controls = [...content.querySelectorAll("[data-move]:enabled")].filter(b=>b.dataset.league === id);
        (controls.find(b=>b.dataset.move === button.dataset.move) || controls[0])?.focus({preventScroll:true});
      };
    });
  }

  function shortPlayerName(name){
    const clean = String(name || "").trim().replace(/\s+/g," ");
    if(!clean) return "—";

    // Se ESPN fornisce già "N. Cognome", lo lasciamo così.
    if(/^[A-ZÀ-ÖØ-Ý]\.\s+/u.test(clean)) return clean;

    const parts = clean.split(" ");
    if(parts.length === 1) return clean;

    const firstInitial = parts[0].charAt(0).toUpperCase();
    const particle = new Set([
      "de","del","della","di","da","do","dos","das",
      "van","von","der","den","la","le"
    ]);

    // Mantiene cognomi come "Di Lorenzo", "De Roon", "Van de Ven".
    let surnameStart = parts.length - 1;
    while(surnameStart > 1 && particle.has(parts[surnameStart - 1].toLowerCase())){
      surnameStart--;
    }

    return `${firstInitial}. ${parts.slice(surnameStart).join(" ")}`;
  }

  const two = n => String(n).padStart(2,"0");
  const fmtDateKey = d => `${d.getUTCFullYear()}${two(d.getUTCMonth()+1)}${two(d.getUTCDate())}`;

  function activeTheme(){
    return document.documentElement.classList.contains("theme-dark")
      ? "dark"
      : "light";
  }

  function savedThemePreference(){
    try{
      const value = localStorage.getItem(THEME_KEY);
      return value === "light" || value === "dark"
        ? value
        : null;
    }catch(_){
      return null;
    }
  }

  function updateThemeButton(){
    if(!themeBtn || !themeIcon) return;

    const dark = activeTheme() === "dark";

    // Icon shows the ACTION:
    // moon in Light -> tap for Dark
    // sun in Dark -> tap for Light
    themeIcon.className = dark
      ? "ph ph-sun"
      : "ph ph-moon";

    const label = dark
      ? "Attiva modalità chiara"
      : "Attiva modalità scura";

    themeBtn.setAttribute("aria-label",label);
    themeBtn.setAttribute("title",label);
  }

  function syncIOSSystemChrome(theme){
    const dark = theme === "dark";
    const systemColor = dark ? "#101114" : "#f2f2f7";

    const sync = ()=>{
      const themeMeta = document.getElementById("themeColor");
      if(themeMeta){
        themeMeta.setAttribute("content",systemColor);
      }

      document.getElementById("statusBarStyle").content = dark ? "black" : "default";
      document.documentElement.style.backgroundColor = systemColor;

      if(document.body){
        document.body.style.backgroundColor = systemColor;
      }
    };

    sync();

    // Safari/PWA sometimes keeps the status-bar snapshot from the previous
    // frame. Re-apply after style/layout commits so iOS re-reads the metadata.
    requestAnimationFrame(()=>{
      sync();
      setTimeout(sync,80);
    });
  }

  function applyTheme(theme,{persist=false}={}){
    const dark = theme === "dark";

    document.documentElement.classList.toggle("theme-dark",dark);
    document.documentElement.classList.toggle("theme-light",!dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";

    syncIOSSystemChrome(dark ? "dark" : "light");

    if(persist){
      try{
        localStorage.setItem(THEME_KEY,dark ? "dark" : "light");
      }catch(_){}
    }

    updateThemeButton();
    syncCrests();
  }

  function setupThemeControl(){
    updateThemeButton();

    themeBtn?.addEventListener("click",()=>{
      applyTheme(
        activeTheme() === "dark" ? "light" : "dark",
        {persist:true}
      );
    });

    const systemTheme = matchMedia("(prefers-color-scheme: dark)");

    const followSystem = event=>{
      // The iPhone theme continues to drive the app only until
      // the user makes an explicit manual choice.
      if(savedThemePreference()) return;
      applyTheme(event.matches ? "dark" : "light");
    };

    if(systemTheme.addEventListener){
      systemTheme.addEventListener("change",followSystem);
    }else if(systemTheme.addListener){
      systemTheme.addListener(followSystem);
    }
  }

  function setUpdated(date=new Date()){
    updated.textContent = "Aggiornato " + date.toLocaleTimeString(
      "it-IT",
      {hour:"2-digit",minute:"2-digit"}
    );
  }

  function clearLegacyUiState(){
    // V3.2 briefly remembered tab and matchday.
    // From V3.2.4 every fresh app launch always starts on
    // PARTITE + the current Serie A matchday.
    try{
      localStorage.removeItem("serie-a-live-ui-v3");
    }catch(_){}
  }


  function showError(text){
    errorBox.textContent = text;
    errorBox.style.display = "block";
  }

  function clearError(){
    errorBox.style.display = "none";
  }

  // Share only concurrent reads. Keep calendar tracking separate from Today.
  const pendingReads = new Map();
  function getJson(url,{trackCalendarDays=true}={}){
    const key = trackCalendarDays + ":" + url.replace(/([?&])_=\d+/,"$1");
    if(!pendingReads.has(key)){
      const read = fetchJson(url,trackCalendarDays).finally(()=>pendingReads.delete(key));
      pendingReads.set(key,read);
    }
    return pendingReads.get(key);
  }

  async function fetchJson(url,trackCalendarDays){
    if(navigator.onLine === false) throw new Error("Offline");
    // ESPN scoreboard: interroga solo i giorni di partita, non tutti i
    // giorni dell'intervallo (che produrrebbero troppe richieste).
    const rangeMatch = /[?&]dates=(\d{8})-(\d{8})(?=&|$)/.exec(url);
    if(url.includes("/scoreboard") && rangeMatch){
      const start = rangeMatch[1];
      const end = rangeMatch[2];
      if(start > end) throw new Error("Intervallo ESPN non valido");

      let days = [...calendarRoundByDate.keys()]
        .filter(day=>day >= start && day <= end)
        .sort();

      // Se il calendario non e' ancora disponibile, limita la ricerca
      // a pochi giorni anziche' interrogare l'intera stagione.
      if(!calendarRoundByDate.size){
        const toDate = key=>new Date(Date.UTC(
          +key.slice(0,4),+key.slice(4,6)-1,+key.slice(6,8)
        ));
        const first = toDate(start);
        const last = toDate(end);
        const span = Math.round((last-first)/86400000);
        if(!Number.isFinite(span) || span < 0 || span > 30){
          throw new Error("Calendario ESPN non disponibile");
        }
        days = Array.from({length:span+1},(_,i)=>
          fmtDateKey(new Date(first.getTime()+i*86400000))
        );
      }

      if(!days.length) return {events:[]};

      const results = await mapConcurrent(days,3,async day=>{
        try{
          const singleUrl = url.replace(
            /([?&]dates=)\d{8}-\d{8}(?=&|$)/,
            "$1" + day
          );
          return {ok:true,data:await getJson(singleUrl)};
        }catch(error){
          return {ok:false,error};
        }
      });

      const good = results.filter(result=>result.ok);
      if(!good.length) throw results[0]?.error || new Error("ESPN non disponibile");

      const merged = new Map();
      for(const result of good){
        for(const ev of result.data.events){
          if(ev?.id != null) merged.set(String(ev.id),ev);
        }
      }
      return {...good[0].data,events:[...merged.values()]};
    }

    // Un errore temporaneo su un giorno non deve bloccare tutta l'app.
    // I 4xx non transitori non vengono ripetuti, per non sovraccaricare ESPN.
    for(let attempt=0;attempt<2;attempt++){
      const controller = new AbortController();
      const report = url.includes("/summary?") || url.includes("/plays?");
      const timeout = setTimeout(()=>controller.abort(),report ? 8500 : 12000);
      try{
        const response = await fetch(url,{
          cache:"no-store",signal:controller.signal,priority:report && matchPageOpenId && url.includes(String(matchPageOpenId)) ? "high" : "auto"
        });
        if(!response.ok){
          const error = new Error("HTTP " + response.status);
          error.status = response.status;
          throw error;
        }
        const result = await response.json();
        if(url.includes("/scoreboard")){
          if(!Array.isArray(result?.events)) throw new Error("Calendario non valido");
          const valid = result.events.filter(ev=>ev?.id && Number.isFinite(Date.parse(ev.date))
            && Array.isArray(ev.competitions?.[0]?.competitors));
          if(result.events.length && !valid.length) throw new Error("Partite non valide");
          result.events = valid;
        }
        const singleDay = url.includes("/scoreboard")
          ? /[?&]dates=(\d{8})(?=&|$)/.exec(url)
          : null;
        if(singleDay && trackCalendarDays) loadedCalendarDays.add(singleDay[1]);
        return result;
      }catch(error){
        const retry = navigator.onLine !== false && attempt === 0 && !report && (
          !error.status || error.status >= 500
        );
        if(!retry) throw error;
        await new Promise(resolve=>setTimeout(resolve,500));
      }finally{
        clearTimeout(timeout);
      }
    }
  }

  function skeletonMatchHtml(){
    return `<div class="skeleton-match">
      <div class="skeleton-team">
        <span class="skeleton-block skeleton-logo"></span>
        <span class="skeleton-block skeleton-name"></span>
      </div>
      <div>
        <div class="skeleton-block skeleton-score"></div>
        <div class="skeleton-block skeleton-status"></div>
      </div>
      <div class="skeleton-team">
        <span class="skeleton-block skeleton-logo"></span>
        <span class="skeleton-block skeleton-name"></span>
      </div>
    </div>`;
  }

  function skeletonTableHtml(rows=8){
    return `<div class="skeleton-table">
      <div class="skeleton-table-head"></div>
      ${Array.from({length:rows},()=>`
        <div class="skeleton-table-row">
          <span class="skeleton-block skeleton-rank"></span>
          <span class="skeleton-club">
            <span class="skeleton-block skeleton-mini-logo"></span>
            <span class="skeleton-block skeleton-text"></span>
          </span>
          <span class="skeleton-block skeleton-value"></span>
        </div>
      `).join("")}
    </div>`;
  }

  function loading(){
    if(activeTab === "matches"){
      content.innerHTML = `<div class="skeleton-stack">
        ${skeletonMatchHtml()}
        ${skeletonMatchHtml()}
        ${skeletonMatchHtml()}
      </div>`;
      return;
    }

    content.innerHTML = wrapStatsHtml(skeletonTableHtml(activeStatsTab === "standings" ? 10 : 8));
  }

  function dateLabel(iso){
    const d = new Date(iso);
    return d.toLocaleDateString("it-IT",{weekday:"long",day:"numeric",month:"long",timeZone:"Europe/Rome"});
  }

  function shortMatchDateLabel(iso){
    return new Date(iso).toLocaleDateString("it-IT",{
      weekday:"short",day:"numeric",month:"short",timeZone:"Europe/Rome"
    });
  }

  function timeLabel(iso){
    return new Date(iso).toLocaleTimeString("it-IT",{hour:"2-digit",minute:"2-digit",timeZone:"Europe/Rome"});
  }

  function teamName(c){
    return c?.team?.shortDisplayName || c?.team?.displayName || c?.team?.name || "—";
  }
  function clubCrestClass(name="",id=""){
    const juventus = String(id) === "111" || /\b(juventus|juve)\b/i.test(name || "");
    return juventus ? " club-crest juve-logo" : " club-crest";
  }

  function espnDarkCrestUrl(url){
    try{
      const parsed = new URL(url,location.href);
      if(!/(^|\.)espncdn\.com$/i.test(parsed.hostname)) return "";
      const changed = parsed.pathname.replace(
        /^(\/i\/(?:teamlogos|leaguelogos)\/soccer\/)(50|100|200|500)\//i,
        "$1$2-dark/"
      );
      if(changed === parsed.pathname) return "";
      parsed.pathname = changed;
      return parsed.href;
    }catch(_){return "";}
  }

  const crestSelector = "img.club-crest,img.competition-crest";
  const crestSources = new WeakMap();
  const unavailableDarkCrests = new Set();

  function syncCrest(img,dark){
    let source = crestSources.get(img);
    if(!source){
      const original = img.getAttribute("src");
      if(!original) return;
      source = {original,alternative:img.dataset.logo ? window.competitionLogos["d"+img.dataset.logo] : espnDarkCrestUrl(original)};
      crestSources.set(img,source);
      img.addEventListener("error",()=>{
        if(img.getAttribute("src") !== source.alternative){
          if(img.getAttribute("src") !== source.original || !img.matches(".club-crest")) return;
          if(source.original.startsWith("data:image/svg+xml,")) return;
          const id = source.original.match(/teamlogos\/soccer\/[^/]+\/(\d+)\./)?.[1];
          const backup = alternateClubLogo(id);
          source.original = backup || clubMonogram(img.dataset.club || img.alt || img.parentElement.textContent);
          source.alternative = "";
          img.src = source.original;
          return;
        }
        unavailableDarkCrests.add(source.alternative);
        syncCrest(img,document.documentElement.classList.contains("theme-dark"));
      });
    }
    const useDark = dark && source.alternative && !unavailableDarkCrests.has(source.alternative);
    const target = useDark ? source.alternative : source.original;
    img.classList.toggle("crest-fallback",Boolean(dark && !useDark));
    if(img.getAttribute("src") !== target) img.setAttribute("src",target);
  }

  function syncCrests(){
    const dark = document.documentElement.classList.contains("theme-dark");
    document.querySelectorAll(crestSelector).forEach(img=>syncCrest(img,dark));
  }

  function setupCrests(){
    syncCrests();
    const observer = new MutationObserver(records=>{
      const dark = document.documentElement.classList.contains("theme-dark");
      for(const record of records){
        for(const node of record.addedNodes){
          if(node.nodeType !== Node.ELEMENT_NODE) continue;
          if(node.matches(crestSelector)) syncCrest(node,dark);
          node.querySelectorAll(crestSelector).forEach(img=>syncCrest(img,dark));
        }
      }
    });
    observer.observe(document.body,{childList:true,subtree:true});
  }

  // V5.13: Atalanta officially replaced its oval crest on 22 May 2026.
  // ESPN may still return the former crest; use the authentic 2026 image.
  const ATALANTA_2026_LOGO = "https://thumb.wikimedia.org/wikipedia/commons/thumb/0/0c/Atalanta_BC.png/250px-Atalanta_BC.png";
  function officialTeamLogo(url,name=""){
    return /\batalanta\b/i.test(String(name||"")) ? ATALANTA_2026_LOGO : (url || "");
  }

  // ESPN team ID to FotMob crest ID for clubs without ESPN artwork.
  const alternateClubs = {
    4002:6099, // Potenza
    131836:189481, // Union Brescia
    4347:8545, // Ravenna
    131787:1175594, // SC St. Tönis
    6610:9743, // SV Waldhof Mannheim
    131218:1073473, // Hemelingen
    18747:145630, // Lüneburger SK Hansa
    17492:276267, // Viktoria Köln
    7891:7774, // Eintracht Trier
    6631:94941, // SG Sonnenhof Großaspch
    19233:343377, // SSV Jeddeloh II
    7277:2393, // Bahlinger SC 1929
    21508:555501, // Schott
    131786:860781, // VFB Krieschow
    21957:208110, // Westfalia Rhynern
    22272:1072445, // 1. FC Phönix Lübeck
    9705:8296, // Rot-Weiss Essen
    6325:7783, // SC Verl 1924
    20735:339999, // VSG Altglienicke
    6318:7761, // Hallescher FC
    21306:7826, // AS Cannes
    9009:8582, // Rouen
    7733:4089, // Bayonne
    134120:801217, // Oberlauterbach
    134148:238901, // Stade Bordelais
    14439:291993, // Pontarlier
    134085:292031, // Les Ulis
    10689:191091, // St-Ouen L'Aumone
    21303:238957, // ES Thaon
    9010:6378, // Epinal
    19388:402309, // FC Limonest
    21769:297586, // La Tamponnaise
    19386:6253, // Saint-Pryvé Saint Hilaire
    7729:47205, // Chateaubriant
    21772:238930, // Lannion
    22139:402290, // Racing Club de France
    134089:1827872, // St Paul en Jarez
    134092:1198323, // Union Cosnoise
    134087:1103615, // Saint-Pierre Milizac
    134106:293333, // Castanet
    12957:238967, // Sablé FC
    16925:293303, // Bressuire
    17621:2513, // Anglet Genets
    18400:238687, // FC Fleury 91
    134101:1656, // Pays de Saint-Omer
    18064:7785, // Racing Besancon
    134135:2390685, // Riviera
    17623:591794, // US Marseille Endoume
    134129:292125, // Reipertswiller
    131403:190104, // Atlético Calatayud
    20776:357266, // Anaitasuna
    133844:477697, // UB Lebrijana
    133847:2341117, // Auriense Cented Academy
    133842:189591, // Ribadesella
    133843:190128, // Sporting de Alcázar
    133832:2341166, // Atlético Pinatarense
    133846:2341167, // Tavernes de la Valldigna
    131412:210147, // Maracena
    133831:2360741, // Sporting Hortaleza
    18334:189638, // AE Prat
    22432:190105, // CD Cuarte
    133839:2066167, // CF Calamocha
    21290:189639, // CE Europa
    6856:8228, // Sestao
    133845:2066184, // UD Castellonense
    131463:8316, // Alcalá
    131465:189690, // Atlético Tordesillas
    133834:627898, // Ciudad De Lucena
    6825:2244, // Gimnastica Segoviana
    20824:770923, // Llanera
    9141:2243, // Don Benito
    22430:1686598, // CD Extremadura
    21722:1394294, // Manresa
    5424:8229, // Sant Andreu
    22080:474525, // Arosa
    3748:7862, // Pontevedra
    21717:1394299, // Atlético Paso
    12585:190055, // CD Tudelano
    21713:209025, // Manacor
    2571:8479, // Recreativo Huelva
    7041:8211, // Peña Sport
    14263:141784, // Atlético Baleares
    8961:96929, // Coruxo
    17565:4031, // Zamora CF
    9414:189750, // Poblense
    18342:2428, // San Sebastián de los Reyes
    20821:189807, // Coria
    131466:189778, // Cieza
    9449:161849, // Antequera CF
    21299:278806, // Aguilas
    17888:189609, // CD Laredo
    17569:210848, // CD Varea
    4475:6256, // Conquense
    22084:189602, // Covadonga
    6858:161741, // Guijuelo
    22439:189689, // Real Ávila
    19294:780591, // Unionistas de Salamanca
    17570:8356, // Gimnástica Torrelavega
    131474:1784666, // UD Ourense
    3835:9868, // Xerez
    2804:6314, // Weston-super-Mare
  };
  function alternateClubLogo(id){
    return Object.hasOwn(alternateClubs,id) ?
      `https://images.fotmob.com/image_resources/logo/teamlogo/${alternateClubs[id]}.png` : "";
  }

  function clubMonogram(name){
    const code = String(name || "").trim().replace(/^(AC|FC|AS|SS|US|CD|SC|UD)\s+/i,"")
      .replace(/[^\p{L}\d]/gu,"").slice(0,3).toUpperCase() || "—";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path fill="#213956" stroke="#9bbceb" stroke-width="2" d="M6 6H58V30Q58 50 32 61Q6 50 6 30Z"/><text x="32" y="36" text-anchor="middle" fill="white" font-family="sans-serif" font-size="17" font-weight="bold">${code}</text></svg>`;
    return "data:image/svg+xml,"+encodeURIComponent(svg);
  }

  function clubLogoById(id){
    return alternateClubLogo(id) || (/^\d+$/.test(id) ? `https://a.espncdn.com/i/teamlogos/soccer/500/${id}.png` : "");
  }

  function teamLogo(c){
    const name = teamName(c);
    return officialTeamLogo(c?.team?.logo || c?.team?.logos?.[0]?.href || clubLogoById(c?.team?.id || c?.id),name) || clubMonogram(name);
  }

  function cleanHexColor(value){
    const raw = String(value || "").trim().replace(/^#/,"");
    if(/^[0-9a-f]{6}$/i.test(raw)) return `#${raw.toUpperCase()}`;
    if(/^[0-9a-f]{3}$/i.test(raw)){
      return `#${raw.split("").map(x=>x+x).join("").toUpperCase()}`;
    }
    return "";
  }

  function teamPrimaryColor(c){
    const key = String(teamName(c) || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g,"");

    // Small visual overrides for the most recognizable Serie A identities.
    const overrides = [
      [["juventus"],"#FFFFFF"],
      [["milan"],"#D71920"],
      [["inter","internazionale"],"#0057B8"],
      [["sassuolo"],"#168447"],
      [["como"],"#4B9CD3"],
      [["napoli"],"#43A7E1"],
      [["lazio"],"#78C7E8"],
      [["fiorentina"],"#6F2DA8"],
      [["roma"],"#8E1F2D"],
      [["atalanta"],"#1765A7"],
      [["genoa"],"#C52032"],
      [["torino"],"#8A1538"]
    ];

    for(const [names,color] of overrides){
      if(names.some(name=>key === name || key.includes(name))) return color;
    }

    return (
      cleanHexColor(c?.team?.color) ||
      cleanHexColor(c?.team?.alternateColor) ||
      "#344054"
    );
  }

  function isActuallyLive(ev){
    const status = ev?.status || {};
    const type = status?.type || {};
    const state = String(type?.state || "").toLowerCase();

    if(state !== "in" || type?.completed === true) return false;

    // ESPN can occasionally expose state="in" for other fixtures on the
    // same matchday. A future kickoff must never be promoted as LIVE.
    const kickoff = new Date(ev?.date).getTime();
    const now = Date.now();

    if(Number.isFinite(kickoff)){
      // Small tolerance for ESPN switching state just before kickoff.
      if(now < kickoff - 2 * 60 * 1000) return false;

      // Safety net against a stale "in" state many hours after kickoff.
      if(now > kickoff + 4 * 60 * 60 * 1000) return false;
    }

    const typeName = String(type?.name || "").toUpperCase();
    const description = String(type?.description || "").toLowerCase();
    const detail = String(
      type?.detail ||
      type?.shortDetail ||
      status?.displayClock ||
      ""
    ).toLowerCase();

    const explicitLiveStatus =
      /STATUS_(IN_PROGRESS|HALFTIME|FIRST_HALF|SECOND_HALF|EXTRA_TIME|PENALTY_SHOOTOUT|END_PERIOD)/.test(typeName) ||
      /half[\s-]?time|intervallo|first half|second half|extra time|penalt/.test(description) ||
      /half[\s-]?time|intervallo/.test(detail);

    const period = Number(
      status?.period ??
      ev?.competitions?.[0]?.status?.period ??
      0
    );

    const clock = String(status?.displayClock || "").trim();

    // Match clocks such as 12', 45'+2, 90+4, 105' are real live evidence.
    const hasMatchClock =
      /^\d{1,3}(?:['’])?(?:\+\d{1,2})?(?:['’])?$/.test(clock) ||
      /^\d{1,3}:\d{2}$/.test(clock);

    return explicitLiveStatus || period > 0 || hasMatchClock;
  }

  function stateOf(ev){
    const type = ev?.status?.type || {};
    const state = String(type?.state || "").toLowerCase();

    if(state === "post" || type?.completed === true) return "done";
    if(isActuallyLive(ev)) return "live";
    return "pre";
  }

  function buildCalendarRoundMap(calendar){
    const dayMs = 86400000;

    const days = [...new Set(
      (calendar || [])
        .map(value=>new Date(value))
        .filter(d=>Number.isFinite(d.getTime()))
        .map(d=>Date.UTC(
          d.getUTCFullYear(),
          d.getUTCMonth(),
          d.getUTCDate()
        ))
    )].sort((a,b)=>a-b);

    const map = new Map();
    if(!days.length) return map;

    let round = 1;
    let previous = null;

    for(const ms of days){
      if(
        previous !== null &&
        (ms - previous) / dayMs >= 2
      ){
        round += 1;
      }

      const d = new Date(ms);
      map.set(fmtDateKey(d),round);
      previous = ms;
    }

    return map;
  }

  function roundNumberFromEvent(ev){
    const candidates = [
      ev?.week?.number,
      ev?.competitions?.[0]?.week?.number,
      ev?.season?.week?.number
    ];

    for(const n of candidates){
      const x = Number(n);
      if(Number.isFinite(x) && x > 0) return x;
    }

    const matchdays = competition.matchdays;
    const id = Number(ev?.id);
    if(matchdays?.season === seasonYear && id >= matchdays.lastId && id <= matchdays.firstId){
      return Math.floor((matchdays.firstId - id) / 10) + 1;
    }

    // ESPN soccer events often omit week.number.
    // Use the season calendar already included in the league response
    // so a partial near-today load keeps the real matchday number.
    const eventDate = new Date(ev?.date);
    if(Number.isFinite(eventDate.getTime())){
      const mapped = Number(
        calendarRoundByDate.get(fmtDateKey(eventDate))
      );

      if(Number.isFinite(mapped) && mapped > 0){
        return mapped;
      }
    }

    return null;
  }

  function groupIntoRounds(events){
    const explicit = {};
    let explicitCount = 0;

    for(const ev of events){
      const n = roundNumberFromEvent(ev);
      if(n){
        (explicit[n] ||= []).push(ev);
        explicitCount++;
      }
    }
    const explicitThreshold = events.length < 20
      ? Math.ceil(events.length * 0.7)
      : Math.max(20, Math.ceil(events.length * 0.7));

    if(explicitCount >= explicitThreshold){
      Object.values(explicit).forEach(list => list.sort((a,b)=>new Date(a.date)-new Date(b.date)));
      return explicit;
    }

    const out = {};
    let n = 1, current = [], seen = new Set();
    const sorted = [...events].sort((a,b)=>new Date(a.date)-new Date(b.date));
    for(const ev of sorted){
      const ids = (ev?.competitions?.[0]?.competitors || []).map(c => String(c.id));
      if(current.length && ids.some(id => seen.has(id))){
        out[n++] = current;
        current = [];
        seen = new Set();
      }
      current.push(ev);
      ids.forEach(id => seen.add(id));
    }
    if(current.length) out[n] = current;
    return out;
  }

  function mainRoundFixtures(fixtures){
    // A postponed or advanced fixture retains its round. Use the main block
    // of dates to decide which round to open on quiet days.
    let main = [];
    let block = [];
    let previous = -Infinity;
    for(const fixture of fixtures){
      const day = Math.floor(Date.parse(fixture.date) / 86400000);
      if(!Number.isFinite(day)) continue;
      if(day - previous > 1) block = [];
      block.push(fixture);
      if(block.length > main.length) main = block;
      previous = day;
    }
    return main;
  }

  const romeCalendar = new Intl.DateTimeFormat("en-GB",{
    timeZone:"Europe/Rome",
    year:"numeric",
    month:"2-digit",
    day:"2-digit"
  });

  function italyCalendarDayKey(value){
    const date = value instanceof Date ? value : new Date(value);
    if(Number.isNaN(date.getTime())) return null;

    const parts = romeCalendar.formatToParts(date);

    const values = {};
    for(const part of parts){
      if(part.type !== "literal") values[part.type] = part.value;
    }

    const key = Number(`${values.year || ""}${values.month || ""}${values.day || ""}`);
    return Number.isFinite(key) ? key : null;
  }

  function detectCurrentRound(now=new Date()){
    const nums = Object.keys(rounds).map(Number).sort((a,b)=>a-b);
    if(!nums.length) return 1;

    const live = nums.find(n=>rounds[n].some(event=>stateOf(event) === "live"));
    if(live) return live;

    const today = italyCalendarDayKey(now);
    const useMainBlock = competition.matchdays?.season === seasonYear;
    const scheduled = new Map(nums.map(n=>[n,useMainBlock ? mainRoundFixtures(rounds[n]) : rounds[n]]));
    const regularRounds = useMainBlock ? nums.filter(n=>scheduled.get(n).length > 2) : [];
    const eligibleRounds = regularRounds.length ? regularRounds : nums;
    let latest = eligibleRounds[0];
    let lastDay = null;

    for(const n of eligibleRounds){
      const fixtures = scheduled.get(n);
      const days = fixtures
        .map(event=>event?.date ? italyCalendarDayKey(event.date) : null)
        .filter(Number.isFinite);
      if(days.length && Math.min(...days) <= today){
        latest = n;
        lastDay = Math.max(...days);
      }
    }

    const next = latest + 1;
    if(lastDay === null || lastDay >= today || !rounds[next]?.length) return latest;
    if(regularRounds.length && !regularRounds.includes(next)) return latest;

    const fixtures = scheduled.get(latest);
    const settled = fixtures.every(event=>
      stateOf(event) === "done" ||
      /^STATUS_(POSTPONED|CANCELED|CANCELLED|ABANDONED)$/.test(event?.status?.type?.name || "")
    );
    if(!settled) return latest;

    // Una risposta parziale non chiude una giornata se ESPN indica altre date.
    const usesCalendarRound = !useMainBlock && fixtures.some(event=>{
      const date = new Date(event.date);
      return Number.isFinite(date.getTime()) &&
        calendarRoundByDate.get(fmtDateKey(date)) === latest;
    });
    if(usesCalendarRound){
      for(const [key, round] of calendarRoundByDate){
        if(round === latest && (Number(key) >= today || !loadedCalendarDays.has(key))){
          return latest;
        }
      }
    }

    return next;
  }

  function syncCurrentRoundFromClock(){
    const detected = detectCurrentRound();
    if(!rounds[detected] || Number(detected) === Number(currentRound)){
      return false;
    }

    const previousCurrent = currentRound;
    const wasFollowingCurrent =
      Number(selectedRound) === Number(previousCurrent);

    currentRound = detected;

    if(wasFollowingCurrent){
      selectedRound = currentRound;
    }

    invalidateStandings();

    return true;
  }

  function buildDateRanges(start,end,blockDays=13){
    const ranges = [];
    let cur = new Date(Date.UTC(
      start.getUTCFullYear(),
      start.getUTCMonth(),
      start.getUTCDate()
    ));

    while(cur <= end){
      const blockEnd = new Date(
        Math.min(
          cur.getTime() + blockDays * 86400000,
          end.getTime()
        )
      );

      ranges.push(`${fmtDateKey(cur)}-${fmtDateKey(blockEnd)}`);
      cur = new Date(blockEnd.getTime() + 86400000);
    }

    return ranges;
  }

  async function mapConcurrent(items,limit,worker){
    const queue = [...items];
    const results = new Array(items.length);
    let cursor = 0;

    const run = async ()=>{
      while(queue.length){
        const item = queue.shift();
        const index = cursor++;
        results[index] = await worker(item,index);
      }
    };

    const count = Math.min(limit,Math.max(1,items.length));
    await Promise.all(Array.from({length:count},run));
    return results;
  }

  // One monthly ESPN board replaces many single-day calendar calls.
  // Preserve already loaded days, especially the current live scores.
  async function seasonMonth(month,days){
    const board=await monthBoard(SITE+"/scoreboard",month,getJson);
    const wanted=new Set(days);
    const events=board.events.filter(ev=>wanted.has(fmtDateKey(new Date(ev.date))));
    const received=new Set(events.map(ev=>fmtDateKey(new Date(ev.date))));
    for(const day of received) loadedCalendarDays.add(day);
    // A postponed date may be empty. A capped board requires a daily check.
    if(board.events.length<200 && events.length){
      for(const day of wanted) loadedCalendarDays.add(day);
    }else{
      const missing=days.filter(day=>!received.has(day));
      for(const day of missing){
        const result=await getJson(`${SITE}/scoreboard?dates=${day}&limit=200`);
        events.push(...result.events);
      }
    }
    return {events};
  }

  async function hydrateSeasonCalendar(){
    if(seasonCalendarLoaded) return;
    if(seasonCalendarPromise) return seasonCalendarPromise;
    if(!seasonStartDate || !seasonEndDate) return;

    seasonCalendarPromise = (async()=>{
      // Skip months already covered by the first render.
      const days = [...calendarRoundByDate.keys()].sort();
      if(!days.length) throw new Error("Calendario ESPN non disponibile");
      const remaining = days.filter(day=>!loadedCalendarDays.has(day));
      const months = [...new Set(remaining.map(day=>day.slice(0,6)))];
      const chunks = await mapConcurrent(months,1,async month=>{
        try{
          while(document.hidden){
            await new Promise(resolve=>document.addEventListener("visibilitychange",resolve,{once:true}));
          }
          return await seasonMonth(month,remaining.filter(day=>day.startsWith(month)));
        }catch(_){
          return null;
        }
      });

      const merged = new Map(allEvents.map(ev=>[String(ev.id),ev]));
      for(const chunk of chunks){
        for(const ev of chunk?.events || []){
          if(ev?.id != null) merged.set(String(ev.id),ev);
        }
      }

      const previousCurrent = currentRound;
      const previousSelected = selectedRound;
      const previousFixtures = (rounds[previousSelected] || []).map(event=>event.id).join(",");
      const wasOnCurrentRound =
        Number(previousSelected) === Number(previousCurrent);

      allEvents = [...merged.values()];
      rounds = groupIntoRounds(allEvents);
      currentRound = detectCurrentRound();

      if(wasOnCurrentRound){
        selectedRound = currentRound;
      }else if(rounds[previousSelected]){
        selectedRound = previousSelected;
      }else{
        selectedRound = currentRound;
      }

      const selectedFixtures = (rounds[selectedRound] || []).map(event=>event.id).join(",");
      if(activeTab === "matches" && (selectedRound !== previousSelected || selectedFixtures !== previousFixtures)){
        renderMatches().catch(()=>{});
      }

      seasonCalendarLoaded = days.every(day=>loadedCalendarDays.has(day));
      // Evita classifiche marcatori/assist incomplete se qualche
      // giornata non e' stata restituita da ESPN.
      if(!seasonCalendarLoaded){
        throw new Error("Calendario stagionale ESPN incompleto");
      }
    })();

    try{
      await seasonCalendarPromise;
    }finally{
      seasonCalendarPromise = null;
    }
  }

  function scheduleSeasonHydration(){
    if(seasonCalendarLoaded || seasonCalendarPromise || seasonHydrationTimer) return;

    const startHydration = ()=>{
      seasonHydrationTimer = null;
      hydrateSeasonCalendar().catch(()=>{});
    };

    if("requestIdleCallback" in window){
      seasonHydrationTimer = requestIdleCallback(startHydration,{timeout:2000});
    }else{
      seasonHydrationTimer = setTimeout(startHydration,1400);
    }
  }

  async function ensureSeasonCalendar(){
    if(seasonCalendarLoaded) return;
    await hydrateSeasonCalendar();
  }

  const cupRoundLabels = new Map();

  async function monthBoard(site,month,read){
    const url = site+"?dates="+month+"&limit=200";
    const now = new Date();
    const distant = month<fmtDateKey(new Date(+now-3*86400000)).slice(0,6) ||
      month>fmtDateKey(new Date(+now+3*86400000)).slice(0,6);
    let cache;
    if(distant && !refreshBtn.disabled){
      try{
        cache = await caches.open("calcio-months-v1");
        const saved = await (await cache.match(url))?.json();
        if(saved?.expires>Date.now()) return saved;
      }catch{}
    }
    const data = await read(url);
    if(cache && data.events?.length && !data.events.some(ev=>stateOf(ev)==="live")){
      cache.put(url,new Response(JSON.stringify({events:data.events,expires:Date.now()+3600000}))).catch(()=>{});
    }
    return data;
  }

  async function loadCupFixtures(board){
    const months = [];
    const cursor = new Date(Date.UTC(seasonStartDate.getUTCFullYear(),seasonStartDate.getUTCMonth(),1));
    while(cursor <= seasonEndDate){
      months.push(fmtDateKey(cursor).slice(0,6));
      cursor.setUTCMonth(cursor.getUTCMonth()+1);
    }
    const batches = await mapConcurrent(months,2,async month=>{
      const data = await monthBoard(SITE+"/scoreboard",month,getJson);
      if(!Array.isArray(data.events)) throw new Error("Calendario della coppa non disponibile");
      return data.events;
    });
    const unique = new Map();
    for(const ev of [...batches.flat(),...(board.events || [])]){
      if(ev.id && cups.includes(leagueId,ev) && ev.season?.year === seasonYear && Number.isFinite(Date.parse(ev.date))){
        unique.set(String(ev.id),ev);
      }
    }
    allEvents = [...unique.values()].sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
    // Keep the knockout slots in bracket order even before the draw.
    const domestic = cups.stages[leagueId];
    const knockout = new Map(domestic ? domestic.map(stage=>[stage,cups.labels[stage]]) : [
      ["playoff","Playoff"],["round-of-16","Ottavi"],
      ["quarterfinals","Quarti"],["semifinals","Semifinali"],["final","Finale"]
    ]);
    const aliases = {
      "knockout-round-playoffs":"playoff","knockout-phase-play-offs":"playoff",
      "knockout-round-play-offs":"playoff","knockout-phase-playoffs":"playoff",
      "quarter-finals":"quarterfinals","semi-finals":"semifinals"
    };
    const weeks = new Map();
    const stages = new Map();
    const other = new Map();
    for(const ev of allEvents){
      const slug = ev.season.slug || "";
      const stage = aliases[slug] || slug;
      if(knockout.has(stage)){
        if(!stages.has(stage)) stages.set(stage,[]);
        stages.get(stage).push(ev);
        continue;
      }
      const date = new Date(ev.date);
      date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);
      const key = stage+"-"+fmtDateKey(date);
      const bucket = stage==="league-phase" ? weeks : other;
      if(!bucket.has(key)) bucket.set(key,[]);
      bucket.get(key).push(ev);
    }
    cupRoundLabels.clear();
    calendarRoundByDate.clear();
    rounds = {};
    function addRound(label,events){
      const number = cupRoundLabels.size+1;
      cupRoundLabels.set(number,label);
      rounds[number] = events;
      for(const ev of events){
        const day = fmtDateKey(new Date(ev.date));
        calendarRoundByDate.set(day,number);
        loadedCalendarDays.add(day);
      }
    }
    for(const events of other.values()){
      addRound(events[0].competitions?.[0]?.series?.title || "Turno UEFA",events);
    }
    const matchdays = [...weeks.values()];
    for(let i=0;i<Math.max(domestic ? 0 : leagueId==="uefa.europa.conf" ? 6 : 8,matchdays.length);i++){
      addRound("Giornata "+(i+1),matchdays[i] || []);
    }
    for(const [stage,label] of knockout){
      const events = stages.get(stage) || [];
      if(stage==="final" || (domestic && !cups.doubleLeg(leagueId,stage))){
        addRound(label,events);
        continue;
      }
      const legs = [[],[]];
      for(const ev of events){
        const leg = ev.competitions?.[0]?.leg;
        const value = Number(leg?.value ?? leg);
        const second = value===2 || (value!==1 && Date.parse(ev.date)-Date.parse(events[0].date)>=5*86400000);
        legs[second ? 1 : 0].push(ev);
      }
      addRound(label+" · Andata",legs[0]);
      addRound(label+" · Ritorno",legs[1]);
    }
    seasonCalendarLoaded = true;
    currentRound = detectCurrentRound();
    selectedRound = currentRound;
    setUpdated();
  }

  async function loadSeason(){
    const board = await getJson(`${SITE}/scoreboard?_=${Date.now()}`);
    const league = board?.leagues?.[0];

    if(!league?.season?.startDate || !league?.season?.endDate){
      throw new Error("Stagione non disponibile");
    }

    seasonYear =
      Number(league.season.year) ||
      new Date(league.season.startDate).getFullYear();

    seasonStartDate = new Date(league.season.startDate);
    seasonEndDate = new Date(league.season.endDate);
    if(activeTab !== "today") renderBrand();

    if(competition.cup) return loadCupFixtures(board);

    // Build the real chronological matchday numbering immediately from
    // ESPN's season calendar. This keeps partial first-paint data aligned
    // with the matchdays shown by the selected competition.
    calendarRoundByDate = buildCalendarRoundMap(
      league?.calendar || []
    );

    // First paint only needs the matchdays around today.
    // The entire season is hydrated later, in background.
    const now = new Date();
    const nearStart = new Date(
      Math.max(
        seasonStartDate.getTime(),
        now.getTime() - 10 * 86400000
      )
    );
    const nearEnd = new Date(
      Math.min(
        seasonEndDate.getTime(),
        now.getTime() + 10 * 86400000
      )
    );

    const nearRange = `${fmtDateKey(nearStart)}-${fmtDateKey(nearEnd)}`;
    const nearDays = [...calendarRoundByDate.keys()].filter(day=>day>=fmtDateKey(nearStart) && day<=fmtDateKey(nearEnd));
    const nearMonths = [...new Set(nearDays.map(day=>day.slice(0,6)))];
    const nearBoard = {events:[]};
    if(nearDays.length>3){
      const boards=await Promise.all(nearMonths.map(async month=>{
        const dates=[...calendarRoundByDate.keys()].filter(day=>day.startsWith(month));
        try{
          return await seasonMonth(month,dates);
        }catch(error){
          if(error.status===429 || navigator.onLine===false) return {events:[]};
          const nearby=nearDays.filter(day=>day.startsWith(month));
          return getJson(`${SITE}/scoreboard?dates=${nearby[0]}-${nearby.at(-1)}`).catch(()=>({events:[]}));
        }
      }));
      nearBoard.events=boards.flatMap(b=>b.events);
    }else{
      const data=await getJson(`${SITE}/scoreboard?dates=${nearRange}`).catch(()=>({events:[]}));
      nearBoard.events=data.events;
    }

    const map = new Map();

    for(const ev of board?.events || []){
      map.set(String(ev.id),ev);
    }
    for(const ev of nearBoard?.events || []){
      map.set(String(ev.id),ev);
    }

    allEvents = [...map.values()];

    // Mostra subito i risultati disponibili: il download del calendario
    // completo non deve bloccare l'avvio anche se ESPN e' temporaneamente lento.
    rounds = groupIntoRounds(allEvents);
    currentRound = detectCurrentRound();
    selectedRound = currentRound;
    scheduleSeasonHydration();

    setUpdated();
  }

  function requestSeasonLoad(){
    if(!seasonLoadPromise){
      seasonLoadPromise = loadSeason().then(()=>{
        roundFetchedAt = Date.now();
        seasonLoaded = true;
      }).finally(()=>{
        seasonLoadPromise = null;
      });
    }
    return seasonLoadPromise;
  }

  function showSeasonError(){
    if(activeTab !== "matches" && activeTab !== "stats") return;
    if(activeTab === "matches" && showSavedResults()) return;
    const message = '<div class="message" role="status">Impossibile caricare la stagione. Tocca Aggiorna per riprovare.</div>';
    content.innerHTML = activeTab === "stats" ? wrapStatsHtml(message) : message;
  }

  function normalizeFootballMinute(value){
    const raw = String(value || "")
      .trim()
      .replace(/[’′]/g,"'");

    if(!raw) return "";

    // ESPN commonly exposes stoppage time as 45'+3' or 90'+5'.
    // Normalize visually to 45+3' / 90+5'.
    let m = raw.match(/^(\d{1,3})'\s*\+\s*(\d{1,2})'?$/);
    if(m) return `${Number(m[1])}+${Number(m[2])}'`;

    m = raw.match(/^(\d{1,3})\s*\+\s*(\d{1,2})'?$/);
    if(m) return `${Number(m[1])}+${Number(m[2])}'`;

    m = raw.match(/^(\d{1,3})'$/);
    if(m) return `${Number(m[1])}'`;

    m = raw.match(/^(\d{1,3})$/);
    if(m) return `${Number(m[1])}'`;

    return raw;
  }

  function minuteOf(detail){
    const display = detail?.clock?.displayValue || "";
    return normalizeFootballMinute(display);
  }

  function extractMatchEvents(summary, homeId){
    const details = summary?.header?.competitions?.[0]?.details || [];
    const events = [];

    for(const d of details){
      const raw = d.participants || d.athletesInvolved || [];
      const athletes = raw.map(x => x?.athlete || x).filter(Boolean);
      const athlete = athletes?.[0] || {};
      const displayName =
        athlete?.displayName ||
        athlete?.fullName ||
        athlete?.shortName ||
        "—";

      const teamId = d?.team?.id;
      const side = String(teamId) === String(homeId) ? "home" : "away";
      const minute = minuteOf(d);
      const typeText = String([
        d?.type?.text,
        d?.type?.description,
        d?.text,
        d?.description
      ].filter(Boolean).join(" ")).toLowerCase();

      if(d?.scoringPlay && !d?.shootout){
        let assist = "";
        if(!d.penaltyKick && !d.ownGoal && athletes.length > 1){
          const assister = athletes[1] || {};
          assist =
            assister?.displayName ||
            assister?.fullName ||
            assister?.shortName ||
            "";
        }

        events.push({
          kind:"goal",
          side,
          player:displayName,
          assist,
          minute,
          penalty:!!d.penaltyKick,
          ownGoal:!!d.ownGoal
        });
        continue;
      }

      const isMissedPenalty =
        !d?.scoringPlay && (
          !!d?.penaltyKick ||
          typeText.includes("penalty missed") ||
          typeText.includes("penalty saved") ||
          typeText.includes("missed penalty") ||
          typeText.includes("misses a penalty") ||
          typeText.includes("failed penalty") ||
          typeText.includes("fails to convert the penalty") ||
          typeText.includes("failed to convert the penalty")
        );

      if(isMissedPenalty){
        // A saved penalty is one unsuccessful attempt, not both a miss
        // and a save. Prefer ESPN's explicit saved classification.
        const saved =
          typeText.includes("penalty saved") ||
          typeText.includes("penalty is saved") ||
          typeText.includes("penalty was saved") ||
          /penalty.{0,80}saved by/.test(typeText);

        events.push({
          kind:saved ? "pensaved" : "penmiss",
          side,
          player:displayName,
          minute
        });
        continue;
      }

      // Keep a second-yellow dismissal distinct from a direct red.
      const isSecondYellow =
        typeText.includes("second yellow") ||
        typeText.includes("2nd yellow");

      const isRed =
        !isSecondYellow && (
          !!d?.redCard ||
          typeText.includes("red card")
        );

      const isYellow =
        !isSecondYellow && !isRed && (
          !!d?.yellowCard ||
          typeText.includes("yellow card")
        );

      if(isSecondYellow || isRed || isYellow){
        events.push({
          kind:isSecondYellow ? "secondyellow" : (isRed ? "red" : "yellow"),
          side,
          player:displayName,
          minute
        });
      }
    }

    return events;
  }

  function normalizedTeamText(value){
    return String(value || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g,"")
      .replace(/[^a-z0-9]/g,"");
  }

  function playText(play){
    return String(
      play?.text ||
      play?.shortText ||
      play?.description ||
      play?.headline ||
      ""
    ).trim();
  }

  function playMinute(play){
    const direct =
      play?.clock?.displayValue ||
      play?.time?.displayValue ||
      play?.period?.displayValue ||
      "";

    if(direct) return normalizeFootballMinute(direct);

    const txt = playText(play);

    let m = txt.match(
      /^\s*(\d{1,3})['’]?\s*\+\s*(\d{1,2})['’]?/
    );
    if(m){
      return normalizeFootballMinute(`${m[1]}+${m[2]}'`);
    }

    m = txt.match(/^\s*(\d{1,3})['’]?/);
    return m ? normalizeFootballMinute(m[1]) : "";
  }

  function playAthleteName(play){
    const raw =
      play?.athletesInvolved ||
      play?.participants ||
      (play?.athlete ? [play.athlete] : []);

    const list = Array.isArray(raw) ? raw : [];
    const athlete = list?.[0]?.athlete || list?.[0] || {};

    const direct =
      athlete?.displayName ||
      athlete?.fullName ||
      athlete?.shortName ||
      "";

    if(direct) return direct;

    let txt = playText(play).replace(/^\s*\d+(?:'\+\d+)?'\s*/,"");

    // Esempi:
    // "Martin Baturina (Como) is shown the yellow card."
    // "Patrick Cutrone (Como) has a penalty saved."
    // "Patrick Cutrone (Como) misses a penalty."
    const generic = txt.match(/^(.+?)\s+\(([^)]+)\)/);
    return generic ? generic[1].trim() : "";
  }

  function playTeamId(play){
    if(play?.team?.id) return String(play.team.id);
    const ref = String(play?.team?.$ref || "");
    const m = ref.match(/\/teams\/(\d+)/);
    return m ? m[1] : "";
  }

  function eventCompetitorAliases(ev){
    const competitors = ev?.competitions?.[0]?.competitors || [];
    const sides = {};

    for(const c of competitors){
      const side = c?.homeAway;
      if(side !== "home" && side !== "away") continue;

      sides[side] = [
        c?.team?.displayName,
        c?.team?.shortDisplayName,
        c?.team?.name,
        c?.team?.abbreviation
      ]
        .filter(Boolean)
        .map(String)
        .sort((a,b)=>b.length-a.length);
    }

    return sides;
  }

  function sideFromTeamText(value,ev){
    const mentioned = normalizedTeamText(value);
    if(!mentioned) return "";

    const aliases = eventCompetitorAliases(ev);

    for(const side of ["home","away"]){
      for(const alias of aliases[side] || []){
        const normalized = normalizedTeamText(alias);
        if(!normalized) continue;

        if(
          normalized === mentioned ||
          (normalized.length >= 4 && mentioned.includes(normalized)) ||
          (mentioned.length >= 4 && normalized.includes(mentioned))
        ){
          return side;
        }
      }
    }

    return "";
  }

  function substitutionNamesFromPlay(play,ev){
    let txt = playText(play)
      .replace(/^\s*\d+(?:'\+\d+)?'\s*/,"")
      .trim();

    if(!/substitution/i.test(txt) || !/\sreplaces\s/i.test(txt)){
      return null;
    }

    // Mark injury only when ESPN explicitly states it as the
    // reason for the substitution.
    const injury =
      /\b(?:because of|due to)\s+(?:an?\s+)?injury\b/i.test(txt) ||
      /\bforced off\s+(?:with|because of|due to)\s+(?:an?\s+)?injury\b/i.test(txt);

    const replaceMatch = txt.match(/\sreplaces\s/i);
    if(!replaceMatch) return null;

    const splitAt = replaceMatch.index;
    let left = txt.slice(0,splitAt).trim();
    let playerOut = txt
      .slice(splitAt + replaceMatch[0].length)
      .trim();

    playerOut = playerOut
      .replace(/\s+(?:because of|due to)\b.*$/i,"")
      .replace(/[.!?]+\s*$/,"")
      .trim();

    left = left.replace(/^substitution,\s*/i,"").trim();

    const aliases = eventCompetitorAliases(ev);
    const allAliases = [
      ...(aliases.home || []).map(name=>({name,side:"home"})),
      ...(aliases.away || []).map(name=>({name,side:"away"}))
    ].sort((a,b)=>b.name.length-a.name.length);

    let playerIn = left;
    let side = "";

    for(const item of allAliases){
      const prefix = `${item.name}.`;
      if(left.toLowerCase().startsWith(prefix.toLowerCase())){
        playerIn = left.slice(prefix.length).trim();
        side = item.side;
        break;
      }
    }

    if(playerIn === left){
      const pieces = left.split(/\.\s+/);
      if(pieces.length >= 2){
        const possibleTeam = pieces.slice(0,-1).join(". ");
        const possiblePlayer = pieces[pieces.length-1].trim();
        const detectedSide = sideFromTeamText(possibleTeam,ev);

        if(detectedSide){
          side = detectedSide;
          playerIn = possiblePlayer;
        }else{
          const firstSeparator = left.indexOf(". ");
          if(firstSeparator >= 0){
            playerIn = left.slice(firstSeparator+2).trim();
          }
        }
      }
    }

    playerIn = playerIn
      .replace(/[.!?]+\s*$/,"")
      .trim();

    if(!playerIn || !playerOut) return null;

    return {playerIn,playerOut,side,injury};
  }

  function playSpecialKind(play){
    const typeId = String(play?.type?.id || "");
    const typeText = String(
      play?.type?.text ||
      play?.type?.description ||
      ""
    ).toLowerCase();

    const txtRaw = playText(play);
    const txt = txtRaw.toLowerCase();

    // Explicit ESPN VAR decision phrases.
    if(/^var decision:\s*no goal\b/i.test(txtRaw)){
      return "varnogoal";
    }

    if(/^var decision:\s*no penalty\b/i.test(txtRaw)){
      return "varnopenalty";
    }

    if(/^var decision:\s*penalty\b/i.test(txtRaw)){
      return "varpenalty";
    }

    if(/^var decision:\s*goal\b/i.test(txtRaw)){
      return "vargoal";
    }

    if(
      /^goal overturned by var:/i.test(txtRaw) ||
      txt.includes("goal overturned by var") ||
      (
        txt.includes("goal is ruled out") &&
        txt.includes("var review")
      )
    ){
      return "goaldisallowed";
    }

    if(
      /^var (?:check|review)\b/i.test(txtRaw) ||
      /^video assistant referee (?:check|review)\b/i.test(txtRaw)
    ){
      return "varreview";
    }

    const secondYellow =
      typeText.includes("second yellow") ||
      typeText.includes("2nd yellow") ||
      txt.includes("second yellow card") ||
      txt.includes("second yellow");

    if(secondYellow) return "secondyellow";

    if(
      typeId === "95" ||
      play?.redCard ||
      typeText.includes("red card") ||
      txt.includes("shown the red card")
    ) return "red";

    if(
      typeId === "94" ||
      play?.yellowCard ||
      typeText.includes("yellow card") ||
      txt.includes("shown the yellow card")
    ) return "yellow";

    const savedPenalty =
      txt.includes("penalty saved") ||
      txt.includes("penalty is saved") ||
      txt.includes("penalty was saved") ||
      /penalty.{0,80}saved by/.test(txt);

    if(savedPenalty) return "pensaved";

    const missedPenalty =
      txt.includes("penalty missed") ||
      txt.includes("misses a penalty") ||
      txt.includes("missed a penalty") ||
      txt.includes("failed to convert the penalty") ||
      txt.includes("fails to convert the penalty") ||
      txt.includes("failed penalty");

    if(missedPenalty) return "penmiss";

    // "Penalty Napoli. Player draws a foul in the penalty area."
    // Do NOT mistake "Penalty conceded by..." for a new award.
    if(
      /^penalty\s+(?!conceded\b|saved\b|missed\b)[^.]+\./i.test(txtRaw)
    ){
      return "penaltyawarded";
    }

    if(
      typeText.includes("substitution") ||
      (txt.includes("substitution") && txt.includes("replaces"))
    ) return "sub";

    return "";
  }

  function specialSide(play, ev, homeId){
    const teamId = playTeamId(play);
    if(teamId) return String(teamId) === String(homeId) ? "home" : "away";

    const txt = playText(play);

    const subTeam = txt.match(/substitution,\s*(.+?)\.\s*/i);
    if(subTeam){
      const side = sideFromTeamText(subTeam[1],ev);
      if(side) return side;
    }

    const teamMatch = txt.match(/\(([^)]+)\)/);
    if(teamMatch){
      const side = sideFromTeamText(teamMatch[1],ev);
      if(side) return side;
    }

    // VAR Decision / Penalty lines often name the team without parentheses.
    const fromWholeText = sideFromTeamText(txt,ev);
    if(fromWholeText) return fromWholeText;

    return "";
  }

  function varGoalPlayerFromText(text){
    const m = String(text || "").match(/\(([^)]+)\)\s*\.?\s*$/);
    return m ? m[1].trim() : "";
  }

  function penaltyWinnerFromText(text){
    const m = String(text || "").match(
      /^Penalty\s+[^.]+\.\s*(.+?)\s+draws a foul\b/i
    );
    return m ? m[1].trim() : "";
  }

  function specialEventFromPlay(play, ev, homeId){
    const kind = playSpecialKind(play);
    if(!kind) return null;

    if(kind === "sub"){
      const sub = substitutionNamesFromPlay(play,ev);
      if(!sub) return null;

      const side =
        specialSide(play,ev,homeId) ||
        sub.side;

      if(!side) return null;

      return {
        kind:"sub",
        side,
        playerIn:sub.playerIn,
        playerOut:sub.playerOut,
        injury:!!sub.injury,
        minute:playMinute(play)
      };
    }

    const txt = playText(play);
    // ESPN can attribute the foul to the defender's team. The "Penalty <team>"
    // text identifies the team that actually receives the penalty.
    const awardedTeam = kind === "penaltyawarded"
      ? txt.match(/^Penalty\s+([^.!?]+)[.!?]/i)?.[1]
      : "";
    const side = (awardedTeam && sideFromTeamText(awardedTeam,ev)) ||
      specialSide(play,ev,homeId);
    if(!side) return null;

    const minute = playMinute(play);

    if(
      kind === "varnogoal" ||
      kind === "varnopenalty" ||
      kind === "varpenalty" ||
      kind === "vargoal" ||
      kind === "varreview" ||
      kind === "penaltyawarded"
    ){
      let player = "";

      if(kind === "vargoal"){
        player = varGoalPlayerFromText(txt);
      }else if(kind === "penaltyawarded"){
        player = penaltyWinnerFromText(txt);
      }

      return {
        kind,
        side,
        player,
        minute,
        text:txt
      };
    }

    const player = playAthleteName(play);

    if(kind === "goaldisallowed"){
      return {
        kind,
        side,
        player:player || "—",
        minute,
        text:txt
      };
    }

    if(!player) return null;

    return {
      kind,
      side,
      player,
      minute,
      text:txt
    };
  }

  function specialEventKey(e){
    if(e.kind === "sub"){
      return [
        e.kind,
        e.side,
        normalizedTeamText(e.playerIn),
        normalizedTeamText(e.playerOut),
        String(e.minute || "")
      ].join("|");
    }

    return [
      e.kind,
      e.side,
      normalizedTeamText(e.player || ""),
      String(e.minute || "")
    ].join("|");
  }

  function mergeDuplicateSpecial(existing,incoming){
    if(!existing) return incoming;

    if(
      existing.kind === "sub" &&
      incoming.kind === "sub" &&
      incoming.injury &&
      !existing.injury
    ){
      return {
        ...existing,
        ...incoming,
        injury:true
      };
    }

    return existing;
  }

  function specialEventsFromSummaryDeep(summary, ev, homeId){
    const events = [];
    const seenObjects = new WeakSet();

    function walk(node,depth=0){
      if(!node || typeof node !== "object" || depth > 8) return;
      if(seenObjects.has(node)) return;
      seenObjects.add(node);

      if(!Array.isArray(node)){
        const kind = playSpecialKind(node);
        const txt = playText(node).toLowerCase();
        const eventLike =
          !!node?.clock ||
          !!node?.time ||
          !!node?.athletesInvolved ||
          !!node?.participants ||
          txt.includes("is shown the yellow card") ||
          txt.includes("is shown the red card") ||
          txt.includes("second yellow") ||
          txt.includes("penalty saved") ||
          txt.includes("penalty is saved") ||
          txt.includes("penalty was saved") ||
          txt.includes("misses a penalty") ||
          txt.includes("penalty missed") ||
          txt.startsWith("penalty ") ||
          txt.startsWith("var decision:") ||
          txt.startsWith("var check") ||
          txt.startsWith("var review") ||
          txt.includes("goal overturned by var") ||
          (txt.includes("goal is ruled out") && txt.includes("var review")) ||
          (txt.includes("substitution") && txt.includes("replaces"));

        if(kind && eventLike){
          const parsed = specialEventFromPlay(node,ev,homeId);
          if(parsed) events.push(parsed);
        }
      }

      if(Array.isArray(node)){
        node.forEach(x=>walk(x,depth+1));
      }else{
        for(const value of Object.values(node)){
          if(value && typeof value === "object") walk(value,depth+1);
        }
      }
    }

    walk(summary);

    const unique = new Map();
    events.forEach(e=>{
      const key = specialEventKey(e);
      unique.set(
        key,
        mergeDuplicateSpecial(unique.get(key),e)
      );
    });
    return [...unique.values()];
  }

  function minuteDistance(a,b){
    const av = eventMinuteValue(a);
    const bv = eventMinuteValue(b);

    if(
      av === Number.MAX_SAFE_INTEGER ||
      bv === Number.MAX_SAFE_INTEGER
    ) return Number.MAX_SAFE_INTEGER;

    // eventMinuteValue uses baseMinute*100 + stoppage.
    return Math.abs(av-bv);
  }

  // ESPN may describe one event more than once (summary, deep summary,
  // play-by-play), often with an abbreviated name or a one-minute shift.
  // Only deduplicate when the episode can be identified safely.
  function timelinePersonSignature(name){
    const words = String(name || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    if(!words.length || words.join("") === "unknown") return null;
    return {
      full:words.join(""),
      surname:words[words.length-1],
      first:words.length > 1 ? words[0][0] : ""
    };
  }

  function sameTimelinePerson(a,b){
    const one = timelinePersonSignature(a);
    const two = timelinePersonSignature(b);
    if(!one || !two) return false;
    if(one.full === two.full) return true;
    if(one.surname !== two.surname || one.surname.length < 3) return false;
    return !one.first || !two.first || one.first === two.first;
  }

  // ESPN feeds sometimes disagree on the initial for the same incident.
  // Allow a cautious fallback only for abbreviated names and exact-minute,
  // same-team, same-kind incidents (checked by the caller).
  function sameTimelineAbbreviatedAlias(a,b){
    const one = timelinePersonSignature(a);
    const two = timelinePersonSignature(b);
    if(!one || !two || one.surname.length < 4 || one.surname !== two.surname) return false;
    const abbreviated = value => /^\s*[A-Za-zÀ-ÿ]\.\s+/.test(String(value || ""));
    return abbreviated(a) && abbreviated(b);
  }

  function timelineMinuteParts(value){
    const normalized = normalizeFootballMinute(value);
    const match = normalized.match(/^(\d{1,3})(?:\+(\d{1,2}))?'?$/);
    if(!match) return null;
    const minute = Number(match[1]);
    const added = Number(match[2] || 0);
    return {minute, added, absolute:minute+added};
  }

  function sameTimelineMinute(a,b,tolerance=0){
    const one = timelineMinuteParts(a);
    const two = timelineMinuteParts(b);
    if(!one || !two) return false;
    if(one.minute === two.minute && one.added === two.added) return true;
    // Different stoppage-time formats may refer to the same episode.
    return Math.abs(one.absolute - two.absolute) <= tolerance;
  }

  function sameTimelineIncident(a,b){
    const penalties = new Set(["penmiss","pensaved"]);
    const cards = new Set(["yellow","red","secondyellow"]);
    const aPenalty = penalties.has(a.kind);
    const bPenalty = penalties.has(b.kind);

    // ESPN sometimes credits a save to the goalkeeper's team and
    // the unsuccessful penalty to the taker's team.
    if(aPenalty && bPenalty){
      if(!sameTimelineMinute(a.minute,b.minute,0)) return false;
      if(a.side === b.side){
        // ESPN may label the taker in the summary and the goalkeeper
        // in the play feed. One side cannot have two separate penalty
        // attempts in the exact same minute under normal match play.
        return true;
      }
      return a.kind !== b.kind;
    }

    if(a.side !== b.side) return false;

    if(a.kind === "sub" || b.kind === "sub"){
      return a.kind === "sub" && b.kind === "sub" &&
        sameTimelineMinute(a.minute,b.minute,1) &&
        sameTimelinePerson(a.playerIn,b.playerIn) &&
        sameTimelinePerson(a.playerOut,b.playerOut);
    }

    if(cards.has(a.kind) && cards.has(b.kind)){
      // A second yellow may appear again as a yellow or a red card.
      if(a.kind !== b.kind &&
         a.kind !== "secondyellow" && b.kind !== "secondyellow") return false;
      if(!sameTimelineMinute(a.minute,b.minute,1)) return false;
      if(sameTimelinePerson(a.player,b.player)) return true;
      // Some ESPN feeds disagree on the first initial for one booking,
      // e.g. E. Perez / K. Pérez. Restrict this fallback to the exact
      // minute, same team and same card type (or second-yellow variant).
      // Never collapse different surnames or different minutes.
      if(!sameTimelineMinute(a.minute,b.minute,0)) return false;
      const one = timelinePersonSignature(a.player);
      const two = timelinePersonSignature(b.player);
      return !!(one && two && one.surname.length >= 4 &&
        one.surname === two.surname);
    }

    if(a.kind !== b.kind) return false;
    if(!sameTimelineMinute(a.minute,b.minute,0)) return false;

    if(a.kind === "goal"){
      // Two different scorers at the same minute must remain distinct.
      return sameTimelinePerson(a.player,b.player);
    }

    if(a.kind === "goaldisallowed"){
      if(sameTimelinePerson(a.player,b.player) ||
         sameTimelineAbbreviatedAlias(a.player,b.player)) return true;
      // A disallowed goal can be reported with inconsistent first names
      // across ESPN feeds (e.g. G. Frigan / M. Frigan). For this event
      // type only, same team + exact minute + same surname is sufficient.
      // The side and exact-minute checks are already performed above.
      const one = timelinePersonSignature(a.player);
      const two = timelinePersonSignature(b.player);
      return !!(one && two && one.surname.length >= 4 &&
        one.surname === two.surname);
    }

    // Repeated VAR decisions are removed only if their descriptions match.
    if(a.kind.startsWith("var") || a.kind === "penaltyawarded"){
      return normalizedTeamText(a.text || "") === normalizedTeamText(b.text || "");
    }

    return sameTimelinePerson(a.player,b.player);
  }

  function mergeTimelineIncident(existing,incoming){
    const aPenalty = existing.kind === "penmiss" || existing.kind === "pensaved";
    const bPenalty = incoming.kind === "penmiss" || incoming.kind === "pensaved";

    if(aPenalty && bPenalty && existing.kind !== incoming.kind){
      const saved = existing.kind === "pensaved" ? existing : incoming;
      const missed = existing.kind === "penmiss" ? existing : incoming;
      return {
        ...saved,
        // The taker's team and player are associated with the penalty.
        side:missed.side || saved.side,
        player:timelinePersonSignature(missed.player)
          ? missed.player : saved.player
      };
    }

    if(existing.kind === "secondyellow" || incoming.kind === "secondyellow"){
      return existing.kind === "secondyellow" ? existing : incoming;
    }

    if(existing.kind === "sub" && incoming.kind === "sub"){
      return mergeDuplicateSpecial(existing,incoming);
    }

    // Preserve more informative scorer data and the original event order.
    if(existing.kind === "goal" && incoming.kind === "goal"){
      return {
        ...existing,
        assist:existing.assist || incoming.assist || "",
        penalty:!!(existing.penalty || incoming.penalty),
        ownGoal:!!(existing.ownGoal || incoming.ownGoal)
      };
    }

    return existing;
  }

  function deduplicateTimelineEvents(events){
    const unique = [...events];
    for(let i=0;i<unique.length;i++){
      for(let j=i+1;j<unique.length;){
        if(sameTimelineIncident(unique[i],unique[j])){
          unique[i] = mergeTimelineIncident(unique[i],unique[j]);
          unique.splice(j,1);
          // The richer type (e.g. second yellow) can now match events
          // which were distinct before the merge.
          j = i+1;
        }else{
          j++;
        }
      }
    }
    return unique;
  }

  function normalizeAdvancedTimeline(items){
    const sorted = items
      .map((e,index)=>({...e,_mergeOrder:index}))
      .sort((a,b)=>
        eventMinuteValue(a.minute)-eventMinuteValue(b.minute) ||
        a._mergeOrder-b._mergeOrder
      );

    const out = [];

    for(const item of sorted){
      // GOAL OVERTURNED BY VAR is richer than the later
      // "VAR Decision: No Goal" line because it contains the player.
      if(item.kind === "varnogoal"){
        const richer = out.some(prev=>
          prev.kind === "goaldisallowed" &&
          prev.side === item.side &&
          minuteDistance(prev.minute,item.minute) <= 500
        );
        if(richer) continue;
      }

      // If a generic penalty award is immediately followed by an explicit
      // VAR Penalty decision, keep one event and mark it as VAR-confirmed.
      if(item.kind === "varpenalty"){
        let merged = false;

        for(let i=out.length-1;i>=0;i--){
          const prev = out[i];

          if(
            prev.kind === "penaltyawarded" &&
            prev.side === item.side &&
            minuteDistance(prev.minute,item.minute) <= 400
          ){
            out[i] = {
              ...prev,
              minute:item.minute || prev.minute,
              varConfirmed:true
            };
            merged = true;
            break;
          }
        }

        if(merged) continue;
      }

      if(item.kind === "varnopenalty"){
        const hadAward = [...out]
          .reverse()
          .find(prev=>
            prev.kind === "penaltyawarded" &&
            prev.side === item.side &&
            minuteDistance(prev.minute,item.minute) <= 500
          );

        if(hadAward){
          item.penaltyRevoked = true;
        }
      }

      out.push(item);
    }

    return deduplicateTimelineEvents(out)
      .map(({_mergeOrder,...event})=>event);
  }

  async function specialPlaysFor(ev, homeId){
    const id = String(ev.id);
    if(cardPlaysCache.has(id)) return cardPlaysCache.get(id);

    const promise = (async()=>{
      const compId = ev?.competitions?.[0]?.id || ev.id;
      const eventLeague = todayEventLeagues.get(ev) || leagueId;
      try{
        const data = await getJson(
          `${CORE_ROOT}/${eventLeague}/events/${encodeURIComponent(ev.id)}/competitions/${encodeURIComponent(compId)}/plays?limit=300`
        );

        const plays =
          data?.items ||
          data?.plays ||
          data?.events ||
          [];

        const events = [];
        if(Array.isArray(plays)){
          for(const play of plays){
            const parsed = specialEventFromPlay(play,ev,homeId);
            if(parsed) events.push(parsed);
          }
        }

        const unique = new Map();
        events.forEach(e=>{
          const key = specialEventKey(e);
          unique.set(
            key,
            mergeDuplicateSpecial(unique.get(key),e)
          );
        });
        return [...unique.values()];
      }catch{
        cardPlaysCache.delete(id);
        return [];
      }
    })();

    cardPlaysCache.set(id,promise);
    try{
      return await promise;
    }catch{
      cardPlaysCache.delete(id);
      return [];
    }
  }
  function personDisplayName(person){
    if(!person) return "";
    if(typeof person === "string") return person.trim();

    const p = person?.athlete || person?.person || person;

    const direct =
      p?.displayName ||
      p?.fullName ||
      p?.shortName ||
      p?.name ||
      "";

    if(direct) return String(direct).trim();

    const combined = [p?.firstName,p?.lastName]
      .filter(Boolean)
      .join(" ")
      .trim();

    return combined;
  }

  function teamIdFromObject(obj){
    const direct =
      obj?.team?.id ||
      obj?.id ||
      obj?.teamId ||
      "";
    if(direct) return String(direct);

    const ref = String(obj?.team?.$ref || obj?.$ref || "");
    const m = ref.match(/\/teams\/(\d+)/);
    return m ? m[1] : "";
  }

  function normalizeFormation(value){
    if(value == null) return "";

    if(typeof value === "object"){
      value =
        value?.displayValue ??
        value?.displayName ??
        value?.name ??
        value?.value ??
        "";
    }

    let clean = String(value || "").trim();
    if(!clean) return "";

    // ESPN/feeds sometimes expose a compact numeric formation, e.g. 4231.
    if(/^\d{3,5}$/.test(clean)){
      clean = clean.split("").join("-");
    }

    return /^\d(?:-\d){2,4}$/.test(clean) ? clean : "";
  }

  function formationFromContainer(container){
    if(!container || typeof container !== "object") return "";
    const candidates = [
      container?.formation,
      container?.formationName,
      container?.formationText,
      container?.team?.formation
    ];
    for(const c of candidates){
      const value = normalizeFormation(c);
      if(value) return value;
    }
    return "";
  }

  function flattenRosterEntries(roster){
    if(!Array.isArray(roster)) return [];

    const out = [];
    for(const item of roster){
      if(!item) continue;

      if(Array.isArray(item?.athletes)){
        for(const nested of item.athletes){
          out.push(nested);
        }
      }else{
        out.push(item);
      }
    }
    return out;
  }

  function lineupPlayer(entry){
    const athlete = entry?.athlete || entry?.player || entry;
    const name = personDisplayName(athlete);
    if(!name) return null;

    const jersey = String(
      entry?.jersey ??
      athlete?.jersey ??
      entry?.shirtNumber ??
      athlete?.shirtNumber ??
      ""
    ).trim();

    const starter =
      entry?.starter === true ||
      entry?.isStarter === true ||
      String(entry?.status?.type || "").toLowerCase() === "starter";

    const positionObj =
      entry?.position ||
      athlete?.position ||
      {};

    // Keep every useful ESPN position label instead of only the first one.
    // Different matches can expose D/M/F, CB/RB/LB, or full names.
    const position = [
      positionObj?.abbreviation,
      positionObj?.name,
      positionObj?.displayName,
      entry?.positionName,
      athlete?.position?.abbreviation,
      athlete?.position?.name,
      athlete?.position?.displayName
    ]
      .filter(Boolean)
      .map(String)
      .join(" ")
      .trim();

    const tacticalOrder = Number(
      entry?.formationPlace ??
      entry?.formationPosition ??
      entry?.order ??
      athlete?.formationPlace ??
      NaN
    );

    return {
      id:String(athlete?.id||""),
      name,
      jersey,
      starter,
      position,
      tacticalOrder:Number.isFinite(tacticalOrder) ? tacticalOrder : null
    };
  }

  function fallbackTeamContainer(summary, teamId){
    const id = String(teamId || "");
    const candidates = [
      ...(summary?.boxscore?.teams || []),
      ...(summary?.header?.competitions?.[0]?.competitors || [])
    ];

    return candidates.find(item => teamIdFromObject(item) === id) || null;
  }

  function lineupSideFromSummary(summary, teamId){
    const id = String(teamId || "");
    const blocks = Array.isArray(summary?.rosters) ? summary.rosters : [];
    const block = blocks.find(r => teamIdFromObject(r) === id) || null;
    const fallback = fallbackTeamContainer(summary,id);

    const rawRoster = flattenRosterEntries(
      block?.roster ||
      block?.athletes ||
      []
    );

    const players = rawRoster
      .map(lineupPlayer)
      .filter(Boolean);

    let starters = players.filter(p=>p.starter);
    let bench = players.filter(p=>!p.starter);

    // If starter flags are absent but the match roster is ordered,
    // use the first 11 only when the feed clearly contains >11 players.
    const hasStarterFlags = rawRoster.some(
      x => x?.starter === true || x?.starter === false || x?.isStarter === true || x?.isStarter === false
    );

    if(!hasStarterFlags && players.length > 11){
      starters = players.slice(0,11);
      bench = players.slice(11);
    }

    const formation =
      formationFromContainer(block) ||
      formationFromContainer(fallback);

    return {
      starters,
      bench,
      formation
    };
  }

  function lineupsFromSummary(summary, homeId, awayId){
    return {
      home:lineupSideFromSummary(summary,homeId),
      away:lineupSideFromSummary(summary,awayId)
    };
  }

  function hasLineupData(lineups){
    return !!(
      lineups?.home?.starters?.length ||
      lineups?.away?.starters?.length ||
      lineups?.home?.bench?.length ||
      lineups?.away?.bench?.length
    );
  }


  function normalizeStatKey(value){
    return String(value || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g,"")
      .replace(/[^a-z0-9]/g,"");
  }

  function numericStatValue(stat){
    const candidates = [
      stat?.value,
      stat?.displayValue,
      stat?.summary,
      stat?.text
    ];

    for(const candidate of candidates){
      if(typeof candidate === "number" && Number.isFinite(candidate)){
        return candidate;
      }

      if(candidate === null || candidate === undefined) continue;

      const match = String(candidate)
        .replace(",",".")
        .match(/-?\d+(?:\.\d+)?/);

      if(match){
        const n = Number(match[0]);
        if(Number.isFinite(n)) return n;
      }
    }

    return null;
  }

  function summaryStatsForTeam(summary,teamId){
    const id = String(teamId ?? "");

    const candidates = [
      ...(summary?.boxscore?.teams || []),
      ...(summary?.header?.competitions?.[0]?.competitors || [])
    ];

    return candidates.filter(entry=>String(entry?.team?.id ?? entry?.id ?? "")===id)
      .flatMap(entry=>[entry.statistics,entry.stats].filter(Array.isArray).flat());
  }

  function findSummaryStat(stats,aliases){
    const wanted = aliases.map(normalizeStatKey);

    // Exact key match first.
    for(const stat of stats){
      const keys = [
        stat?.name,
        stat?.abbreviation,
        stat?.displayName,
        stat?.shortDisplayName,
        stat?.label,
        stat?.description
      ].map(normalizeStatKey).filter(Boolean);

      if(keys.some(key=>wanted.includes(key))) return stat;
    }

    if(wanted.includes("xg")) return null;

    // ESPN occasionally varies labels slightly between competitions.
    for(const stat of stats){
      const keys = [
        stat?.name,
        stat?.abbreviation,
        stat?.displayName,
        stat?.shortDisplayName,
        stat?.label,
        stat?.description
      ].map(normalizeStatKey).filter(Boolean);

      if(keys.some(key=>
        wanted.some(alias=>
          alias.length >= 5 &&
          (key.includes(alias) || alias.includes(key))
        )
      )){
        return stat;
      }
    }

    return null;
  }

  function formatMatchStat(value,isPercent=false,decimals=1){
    if(!Number.isFinite(value)) return "—";

    const factor = 10 ** decimals;
    const rounded = Math.round(value * factor) / factor;

    let display;
    if(decimals <= 0){
      display = String(Math.round(rounded));
    }else{
      display = rounded
        .toFixed(decimals)
        .replace(".",",")
        .replace(/,0+$/,"")
        .replace(/(,\d*?)0+$/,"$1");
    }

    return isPercent ? `${display}%` : display;
  }

  function statsFromSummary(summary,homeId,awayId){
    const homeStats = summaryStatsForTeam(summary,homeId);
    const awayStats = summaryStatsForTeam(summary,awayId);

    const definitions = [
      {
        key:"possession",
        label:"Possesso",
        aliases:["possessionPct","possessionPercentage","possession"],
        percent:true
      },
      {
        key:"expectedGoals",
        label:"Gol attesi (xG)",
        aliases:[
          "expectedGoals",
          "expectedGoalsFor",
          "expectedGoalsTotal",
          "totalExpectedGoals",
          "xG",
          "xg"
        ],
        decimals:2
      },
      {
        key:"shots",
        label:"Tiri",
        aliases:["totalShots","shots","shotsTotal"]
      },
      {
        key:"shotsOnTarget",
        label:"Tiri in porta",
        aliases:["shotsOnTarget","shotsOnGoal"]
      },
      {
        key:"corners",
        label:"Calci d’angolo",
        aliases:["wonCorners","cornerKicks","corners"]
      },
      {
        key:"fouls",
        label:"Falli",
        aliases:["foulsCommitted","fouls"]
      },
      {
        key:"offsides",
        label:"Fuorigioco",
        aliases:["offsides","offside"]
      },
      {
        key:"saves",
        label:"Parate",
        aliases:["saves","goalkeeperSaves"]
      },
      {
        key:"yellowCards",
        label:"Cartellini gialli",
        aliases:["yellowCards","yellow"]
      },
      {
        key:"redCards",
        label:"Cartellini rossi",
        aliases:["redCards","red"]
      }
    ];

    const rows = [];

    for(const def of definitions){
      const homeStat = findSummaryStat(homeStats,def.aliases);
      const awayStat = findSummaryStat(awayStats,def.aliases);

      if(!homeStat && !awayStat) continue;

      const homeValue = numericStatValue(homeStat);
      const awayValue = numericStatValue(awayStat);

      if(homeValue === null && awayValue === null) continue;

      if(def.key==="expectedGoals" && (homeValue===null || awayValue===null || homeValue<0 || awayValue<0)) continue;
      const h = homeValue ?? 0;
      const a = awayValue ?? 0;

      rows.push({
        key:def.key,
        label:def.label,
        homeValue:h,
        awayValue:a,
        homeDisplay:formatMatchStat(
          h,
          !!def.percent,
          Number.isFinite(def.decimals) ? def.decimals : 1
        ),
        awayDisplay:formatMatchStat(
          a,
          !!def.percent,
          Number.isFinite(def.decimals) ? def.decimals : 1
        )
      });
    }

    return rows;
  }

  async function summaryFor(ev){
    if(summaryCache.has(ev.id)) return summaryCache.get(ev.id);
    const eventLeague = todayEventLeagues.get(ev) || leagueId;
    const promise = getJson(`${SITE_ROOT}/${eventLeague}/summary?event=${encodeURIComponent(ev.id)}`);
    summaryCache.set(ev.id,promise);
    try{
      return await promise;
    }catch(e){
      summaryCache.delete(ev.id);
      throw e;
    }
  }

  async function detailsFor(ev, homeId, awayId,preview){
    if(matchDetailsCache.has(ev.id)) return matchDetailsCache.get(ev.id);

    try{
      const extra = stateOf(ev)==="pre" ? null : specialPlaysFor(ev,homeId);
      const sm = await summaryFor(ev);
      const ids = [String(homeId),String(awayId)];
      const comparison = {ids,...MatchComparison.history(sm,ev,ids)};
      const lineups = lineupsFromSummary(sm,homeId,awayId);
      const statistics = statsFromSummary(sm,homeId,awayId);

      // Coach data must be match-specific.
      // If ESPN does not provide it in the match summary, we leave it blank
      // instead of using the team's current coach for an older fixture.
      const status = stateOf(ev);

      if(status === "pre"){
        const value = {events:[],lineups,statistics,comparison};
        matchDetailsCache.set(ev.id,value);
        return value;
      }

      const baseEvents = extractMatchEvents(sm,homeId);

      // Per cartellini, rigori sbagliati e sostituzioni integriamo anche il play-by-play ESPN.
      const deepSpecials = specialEventsFromSummaryDeep(sm,ev,homeId);
      preview?.({matchEvents:normalizeAdvancedTimeline([...baseEvents,...deepSpecials]),lineups,statistics,comparison});
      const playSpecials = await extra || [];

      const combined = [...baseEvents];
      const specialIndex = new Map();

      combined.forEach((item,index)=>{
        if(item.kind !== "goal"){
          specialIndex.set(specialEventKey(item),index);
        }
      });

      for(const item of [...deepSpecials,...playSpecials]){
        const key = specialEventKey(item);
        const existingIndex = specialIndex.get(key);

        if(existingIndex === undefined){
          specialIndex.set(key,combined.length);
          combined.push(item);
          continue;
        }

        combined[existingIndex] = mergeDuplicateSpecial(
          combined[existingIndex],
          item
        );
      }

      const advancedEvents = normalizeAdvancedTimeline(combined);
      const value = {events:advancedEvents,lineups,statistics,comparison};
      matchDetailsCache.set(ev.id,value);
      return value;
    }catch(error){
      summaryCache.delete(ev.id);
      throw error;
    }
  }

  function cupResult(ev,fixtures=allEvents){
    const c = ev.competitions?.[0];
    const sides = c?.competitors || [];
    const home = sides.find(t=>t.homeAway==="home"), away = sides.find(t=>t.homeAway==="away");
    const stage = cups.stage(ev);
    const id = todayEventLeagues.get(ev) || leagueId;
    const status = stateOf(ev);
    const leg = Number(c?.leg?.value ?? c?.leg);
    const week = Number(ev.week?.number || c?.week?.number);
    const label = cups.labels[stage] || (/play-?off/.test(stage) ? "Playoff" :
      stage==="league-phase" ? (week>0 ? week+"ª giornata" : "Fase campionato") : "");
    const roundLabel = label + (label && (leg===1 || leg===2) ? (leg===1 ? " · Andata" : " · Ritorno") : "");
    if(!home || !away || status==="pre") return {roundLabel};
    const notes = [];
    let winner = "";
    const score = t=>competitorScoreNumber(t,null);
    const team = t=>String(t.team?.id || t.id || "");
    let h = home.aggregateScore, a = away.aggregateScore;
    if(leg===2 && (h==null || a==null) && team(home) && team(away) && id===leagueId){
      const first = fixtures.find(f=>f.id!==ev.id && cups.stage(f)===stage &&
        f.season?.year===ev.season?.year && Date.parse(f.date)<Date.parse(ev.date) &&
        stateOf(f)==="done" && [home,away].every(t=>f.competitions[0].competitors.some(x=>team(x)===team(t))));
      if(first){
        const total = t=>{
          const before = score(first.competitions[0].competitors.find(x=>team(x)===team(t)));
          return before==null || score(t)==null ? null : before+score(t);
        };
        h=total(home); a=total(away);
      }
    }
    if(leg!==1 && (leg===2 || +h>0 || +a>0) && h!=null && a!=null && Number.isFinite(+h) && Number.isFinite(+a)){
      notes.push(`Tot. ${+h}–${+a}`);
      if(+h!==+a) winner = +h>+a ? "home" : "away";
    }
    if(status==="done" && home.shootoutScore!=null && away.shootoutScore!=null && +home.shootoutScore!==+away.shootoutScore){
      notes.push(`Rig. ${home.shootoutScore}–${away.shootoutScore}`);
      winner = +home.shootoutScore>+away.shootoutScore ? "home" : "away";
    }else if(ev.status?.type?.name==="STATUS_FINAL_AET") notes.push("DTS");
    else if(ev.status?.type?.name==="STATUS_FINAL_PEN") notes.push("Ai rigori");
    return {roundLabel,decision:notes.join(" · "),winner:status==="done" ? winner : ""};
  }

  async function matchModel(ev){
    const comp = ev?.competitions?.[0];
    const cs = comp?.competitors || [];
    const home = cs.find(x=>x.homeAway==="home") || cs[0];
    const away = cs.find(x=>x.homeAway==="away") || cs[1];
    const status = stateOf(ev);

    let matchEvents = [];
    let statistics = [];
    let lineups = {
      home:{starters:[],bench:[],formation:""},
      away:{starters:[],bench:[],formation:""}
    };

    if(home && away){
      const id = String(ev.id);
      // Match cards stay lightweight. Detailed ESPN data is loaded only
      // after the user explicitly opens the Match Page (or if already cached).
      const shouldLoadDetails =
        matchDetailsCache.has(ev.id);

      if(shouldLoadDetails){
        const details = await detailsFor(ev,home.id,away.id);
        matchEvents = details.events || [];
        statistics = details.statistics || [];
        lineups = details.lineups || lineups;
      }
    }

    const fixtureNote = {
      STATUS_POSTPONED:"Rinviata",
      STATUS_CANCELED:"Annullata",
      STATUS_CANCELLED:"Annullata",
      STATUS_ABANDONED:"Interrotta",
      STATUS_SUSPENDED:"Sospesa"
    }[ev?.status?.type?.name] || "";
    const kickoff = ev?.date && Number.isFinite(Date.parse(ev.date)) && comp?.timeValid !== false
      ? timeLabel(ev.date) : "";

    let statusText = "Da giocare";
    if(status === "done") statusText = "Finale";
    if(status === "live"){
      const t = ev?.status?.type || {};
      const typeName = String(t?.name || "");
      const description = String(t?.description || "");
      const isHalftime =
        typeName === "STATUS_HALFTIME" ||
        /^half[\s-]?time$/i.test(description) ||
        /^halftime$/i.test(description);

      statusText = isHalftime
        ? "Intervallo"
        : (ev?.status?.displayClock || t?.shortDetail || t?.detail || "LIVE");
    }

    return {
      id:ev.id,
      ...cupResult(ev),
      date:ev.date,
      status,
      statusText,
      fixtureNote,
      kickoff,
      home:{
        id:home?.id,
        name:teamName(home),
        code:home?.team?.abbreviation,
        logo:teamLogo(home),
        score:competitorScoreNumber(home,null),
        color:teamPrimaryColor(home)
      },
      away:{
        id:away?.id,
        name:teamName(away),
        code:away?.team?.abbreviation,
        logo:teamLogo(away),
        score:competitorScoreNumber(away,null),
        color:teamPrimaryColor(away)
      },
      matchEvents,
      comparison:matchDetailsCache.get(ev.id)?.comparison,
      statistics,
      lineups
    };
  }

  function eventMinuteValue(minute){
    const clean = String(minute || "");
    const match = clean.match(/(\d+)(?:\D*\+(\d+))?/);
    if(!match) return Number.MAX_SAFE_INTEGER;

    const base = Number(match[1]) || 0;
    const extra = Number(match[2]) || 0;
    return base * 100 + extra;
  }

  function soccerBallIcon(extraClass=""){
    return `<i class="ph ph-soccer-ball event-ph ${extraClass}" aria-hidden="true"></i>`;
  }

  function missedPenaltyIcon(){
    return '<i class="ph ph-x event-ph" aria-hidden="true"></i>';
  }

  function savedPenaltyIcon(){
    return `<i class="ph ph-hand event-ph pen-saved" aria-label="Rigore parato"></i>`;
  }

  function varMonitorIcon(state="neutral"){
    const label =
      state === "positive"
        ? "Decisione positiva"
        : (state === "negative" ? "Decisione negativa" : "Decisione VAR");

    return `<i class="ph ph-monitor event-ph" aria-label="${label}"></i>`;
  }

  function disallowedGoalIcon(){
    return `<span class="pen-miss-wrap" aria-label="Gol annullato">
      <i class="ph ph-soccer-ball" aria-hidden="true"></i>
      <i class="ph ph-x" aria-hidden="true"></i>
    </span>`;
  }

  function secondYellowIcon(){
    return `<span class="second-yellow-cards" aria-label="Secondo giallo ed espulsione">
      <span class="event-card yellow" aria-hidden="true"></span>
      <span class="event-card red" aria-hidden="true"></span>
    </span>`;
  }

  function substitutionIcon(){
    return `<span class="substitution-ph-wrap" aria-label="Sostituzione">
      <i class="ph ph-arrows-clockwise substitution-ph in" aria-hidden="true"></i>
      <i class="ph ph-arrows-clockwise substitution-ph out" aria-hidden="true"></i>
    </span>`;
  }

  function assistPassIcon(){
    return `<i class="ph ph-sneaker assist-icon" aria-hidden="true"></i>`;
  }

  function eventIcon(e){
    if(e.kind === "goal"){
      return soccerBallIcon(e.ownGoal ? "own-goal" : "");
    }

    if(e.kind === "goaldisallowed" || e.kind === "varnogoal"){
      return disallowedGoalIcon();
    }

    if(e.kind === "vargoal"){
      return varMonitorIcon("positive");
    }

    if(e.kind === "varreview"){
      return varMonitorIcon();
    }

    if(e.kind === "penaltyawarded" && !e.varConfirmed){
      return '<span class="timeline-penalty-symbol" aria-hidden="true"></span>';
    }

    if(e.kind === "penaltyawarded" || e.kind === "varpenalty"){
      return varMonitorIcon("positive");
    }

    if(e.kind === "varnopenalty"){
      return varMonitorIcon("negative");
    }

    if(e.kind === "pensaved") return savedPenaltyIcon();
    if(e.kind === "penmiss") return missedPenaltyIcon();

    if(e.kind === "injury"){
      return `<i class="ph ph-plus event-ph injury" aria-label="Infortunio"></i>`;
    }
    if(e.kind === "secondyellow") return secondYellowIcon();
    if(e.kind === "red") return `<span class="event-card red" aria-label="Cartellino rosso"></span>`;
    if(e.kind === "sub") return substitutionIcon();

    return `<span class="event-card yellow" aria-label="Cartellino giallo"></span>`;
  }

  function timelineEventLabel(e){
    switch(e.kind){
      case "goal": return e.ownGoal ? "Autogol" : e.penalty ? "Gol su rigore" : "Gol";
      case "sub": return "Sostituzione";
      case "injury": return "Infortunio";
      case "red": return "Cartellino rosso";
      case "secondyellow": return "Espulsione per doppia ammonizione";
      case "goaldisallowed":
      case "varnogoal": return "Gol annullato";
      case "vargoal": return "Gol convalidato dal VAR";
      case "varreview": return "Controllo VAR";
      case "varnopenalty": return e.penaltyRevoked ? "Rigore revocato" : "Rigore negato";
      case "penaltyawarded": return e.varConfirmed ? "Rigore assegnato dopo VAR" : "Rigore assegnato";
      case "varpenalty": return "Rigore assegnato dopo VAR";
      case "penmiss": return "Rigore sbagliato";
      case "pensaved": return "Rigore parato";
      default: return "Cartellino giallo";
    }
  }

  function eventInfoHtml(e,label,score){
    if(e.kind === "sub"){
      return `<div class="timeline-sub-in">${esc(shortPlayerName(e.playerIn))}</div>
        <span class="timeline-sub-out">${esc(shortPlayerName(e.playerOut))}</span>`;
    }

    const player = e.player && e.player !== "—" ? esc(shortPlayerName(e.player)) : "";

    if(e.kind === "goal"){
      const suffix = e.ownGoal ? "(OG)" : e.penalty ? "(Rig.)" : "";
      const assist = e.assist && !e.ownGoal && !e.penalty
        ? `<span class="timeline-assist">${assistPassIcon()}${esc(shortPlayerName(e.assist))}</span>`
        : "";
      return `<div class="timeline-main timeline-goal">
        ${score ? `<span class="timeline-running-score">${esc(score)}</span>` : ""}
        <span class="timeline-name">${player || "Gol"}</span>
        ${suffix ? `<abbr title="${esc(label)}">${suffix}</abbr>` : ""}
      </div>${assist}`;
    }

    if(e.kind.startsWith("var") || e.kind === "penaltyawarded" || e.kind === "goaldisallowed"){
      return `<div class="timeline-main">${esc(label)}</div>`;
    }

    const note = player && (e.kind === "penmiss" || e.kind === "pensaved")
      ? `<span class="timeline-event-note">${esc(label)}</span>`
      : "";
    return `<div class="timeline-main">${player || esc(label)}</div>${note}`;
  }

  function eventMinuteHtml(e){
    return `${esc(e.minute || "")}`;
  }

  function eventBaseMinute(minute){
    const m = String(minute || "").match(/(\d+)/);
    return m ? Number(m[1]) : 0;
  }

  function timelineDisplayEvents(timeline){
    return timeline.flatMap(e=>{
      if(e.kind === "sub" && e.injury){
        return [
          {
            kind:"injury",
            side:e.side,
            player:e.playerOut,
            minute:e.minute
          },
          {
            ...e,
            injury:false
          }
        ];
      }

      return [e];
    });
  }

  const keyTimelineKinds = new Set(["goal","penmiss","pensaved"]);
  const finalTimelineKinds = new Set(["goal","penmiss","pensaved","yellow","secondyellow","red","sub"]);

  function timelineGoalScores(match,events){
    const score = {home:0,away:0};
    const goals = new Map();
    for(const event of events){
      if(event.kind !== "goal") continue;
      if(event.side !== "home" && event.side !== "away") return new Map();
      score[event.side]++;
      goals.set(event,`${score.home}–${score.away}`);
    }
    // Partial event feeds cannot establish the running score reliably.
    return score.home === match.home.score && score.away === match.away.score ? goals : new Map();
  }

  function timelineRowsHtml(events,goalScores){
    return events.map(event=>{
      const side = event.side === "away" ? "away" : "home";
      const isKey = keyTimelineKinds.has(event.kind);
      const eventLabel = timelineEventLabel(event);
      return `<div class="timeline-feed-row ${side}${isKey ? " is-key" : ""}">
        <div class="timeline-feed-minute">${eventMinuteHtml(event) || "—"}</div>
        <div class="timeline-icon${event.ownGoal ? " own-goal" : ""}" role="img" data-event-kind="${esc(event.kind)}"
          aria-label="${esc(eventLabel)}" title="${esc(eventLabel)}"><span aria-hidden="true">${eventIcon(event)}</span></div>
        <div class="timeline-feed-info">${eventInfoHtml(event,eventLabel,goalScores.get(event))}</div>
      </div>`;
    }).join("");
  }

  function halftimeScoreFromEvents(events){
    let home = 0;
    let away = 0;

    for(const e of events){
      if(
        e.kind !== "goal" ||
        eventBaseMinute(e.minute) > 45
      ){
        continue;
      }

      if(e.side === "home") home += 1;
      if(e.side === "away") away += 1;
    }

    return {home,away};
  }

  function eventsDescending(events){
    return [...events].sort((a,b)=>
      eventMinuteValue(b.minute) - eventMinuteValue(a.minute) ||
      b._sourceOrder - a._sourceOrder
    );
  }

  function eventsPanelHtml(m,timeline){
    if(m.status === "pre"){
      return `<div class="detail-message">Partita non iniziata.</div>`;
    }

    const finished = m.status === "done";
    const displayEvents = finished
      ? timeline.filter(event=>finalTimelineKinds.has(event.kind))
      : timelineDisplayEvents(timeline);

    if(!displayEvents.length){
      return `<div class="detail-message">Nessun evento disponibile.</div>`;
    }

    const goalScores = timelineGoalScores(m,displayEvents);

    const firstHalf = eventsDescending(
      displayEvents.filter(
        e=>eventBaseMinute(e.minute) <= 45
      )
    );

    const secondHalf = eventsDescending(
      displayEvents.filter(
        e=>eventBaseMinute(e.minute) >= 46
      )
    );

    const halftime = halftimeScoreFromEvents(displayEvents);

    const hasReachedHalftime =
      secondHalf.length > 0 ||
      finished ||
      String(m.statusText || "").toLowerCase() === "intervallo";

    const secondHtml = secondHalf.length
      ? timelineRowsHtml(secondHalf,goalScores)
      : "";

    const intervalHtml = hasReachedHalftime
      ? `<div class="timeline-period interval">
          <span>
            INTERVALLO
            <strong class="timeline-period-score">
              ${esc(halftime.home)}–${esc(halftime.away)}
            </strong>
          </span>
        </div>`
      : "";

    const firstHtml = firstHalf.length
      ? timelineRowsHtml(firstHalf,goalScores)
      : "";

    // LIVE-first reading: newest events at the top.
    const timelineMode = matchPageTimelineMode ?? (finished ? "key" : "all");
    const showsKeyEvents = timelineMode === "key";
    const hasKeyEvents = displayEvents.some(event=>keyTimelineKinds.has(event.kind));
    return `<div class="timeline-feed" data-timeline-mode="${timelineMode}">
      <div class="timeline-filters ui-segments" role="group" aria-label="Filtra gli eventi">
        <button type="button" data-timeline-filter="all" aria-pressed="${!showsKeyEvents}">Tutti</button>
        <button type="button" data-timeline-filter="key" aria-pressed="${showsKeyEvents}">Momenti chiave</button>
      </div>
      <div class="timeline-feed-events">
        ${secondHtml}
        ${intervalHtml}
        ${firstHtml}
      </div>
      ${hasKeyEvents ? "" : '<p class="timeline-key-empty detail-message">Nessun momento chiave da mostrare.</p>'}
    </div>`;
  }

  function lineupRowsHtml(homePlayers,awayPlayers){
    const max = Math.max(homePlayers?.length || 0,awayPlayers?.length || 0);
    if(!max) return "";

    const rows = [];
    for(let i=0;i<max;i++){
      const h = homePlayers?.[i] || null;
      const a = awayPlayers?.[i] || null;

      rows.push(`<div class="lineup-row">
        <div class="lineup-player home">
          ${h ? `
            <span class="lineup-number">${esc(h.jersey || "")}</span>
            <span class="lineup-dash">-</span>
            <span class="lineup-name">${esc(shortPlayerName(h.name))}</span>
          ` : ""}
        </div>
        <div class="lineup-player away">
          ${a ? `
            <span class="lineup-name">${esc(shortPlayerName(a.name))}</span>
            <span class="lineup-dash">-</span>
            <span class="lineup-number">${esc(a.jersey || "")}</span>
          ` : ""}
        </div>
      </div>`);
    }
    return rows.join("");
  }

  function statisticPercentages(homeValue,awayValue){
    const h = Math.max(0,Number(homeValue) || 0);
    const a = Math.max(0,Number(awayValue) || 0);
    const total = h + a;

    if(total <= 0) return [0,0];

    return [
      (h / total) * 100,
      (a / total) * 100
    ];
  }

  function statisticsPanelHtml(m){
    const rows = Array.isArray(m?.statistics)
      ? m.statistics
      : [];

    if(!rows.length){
      return `<div class="detail-message">Statistiche non ancora disponibili.</div>`;
    }

    return `<div class="match-stats">
      ${rows.map(row=>{
        const [homePct,awayPct] = statisticPercentages(
          row.homeValue,
          row.awayValue
        );

        return `<div class="match-stat-row">
          <div class="match-stat-head">
            <span class="match-stat-value home">${esc(row.homeDisplay)}</span>
            <span class="match-stat-label">${esc(row.label)}</span>
            <span class="match-stat-value away">${esc(row.awayDisplay)}</span>
          </div>

          <div class="match-stat-bars" aria-hidden="true">
            <div class="match-stat-half home">
              <span
                class="match-stat-fill"
                style="--stat-width:${homePct.toFixed(2)}%;--stat-color:${esc(m.home.color)}"
              ></span>
            </div>
            <div class="match-stat-half away">
              <span
                class="match-stat-fill"
                style="--stat-width:${awayPct.toFixed(2)}%;--stat-color:${esc(m.away.color)}"
              ></span>
            </div>
          </div>
        </div>`;
      }).join("")}
    </div>`;
  }

  function miniCrest(team){
    const code = team.code || team.name.replace(/^(AC|FC|AS|SS|US|SSC)\s+/i,"")
      .replace(/[^\p{L}\d]/gu,"").slice(0,3).toUpperCase();
    const logo = team.logo || clubLogoById(team.id);
    return `<span class="mini-crest" aria-hidden="true">
      ${logo ? `<img class="${clubCrestClass(team.name,team.id).trim()}" data-club="${esc(team.name)}" src="${esc(logo)}" alt="" width="46" height="46">` : ""}
      <span>${esc(code || "—")}</span></span>`;
  }

  // Keep the club code visible until a usable image loads, including dark-mode retries.
  for(const type of ["load","error"]){
    document.addEventListener(type,event=>{
      const img = event.target;
      if(img.matches?.(".mini-crest img")) img.classList.toggle("ready",type==="load" && img.naturalWidth>0);
    },true);
  }

  function miniMatch(home,away,{h,a,fixtureId,date:fixtureDate="",kickoff="",live="",decision="",winner="",leg=""}){
    const upcoming = Boolean(kickoff);
    const date = Number.isFinite(Date.parse(fixtureDate))
      ? upcoming ? shortMatchDateLabel(fixtureDate) : new Date(fixtureDate).toLocaleDateString("it-IT",{
          day:"numeric",month:"short",year:"numeric",timeZone:"Europe/Rome"
        })
      : upcoming ? "Da definire" : "Data n.d.";
    const tint = matchAppearance({status:live?"live":upcoming?"pre":"done",winner,home:{score:h==null?null:+h},away:{score:a==null?null:+a}});
    const value = upcoming ? kickoff : h==null || a==null ? "—" : `${h}–${a}`;
    const caption = [leg,live || date,decision].filter(Boolean).join(" · ");
    const tag = fixtureId==null ? "div" : "button";
    const attrs = fixtureId==null ? 'role="img"' : `type="button" data-team-fixture="${esc(fixtureId)}"`;
    const label = `${home.name} – ${away.name}, ${value}${caption ? ", "+caption : ""}`;
    return `<${tag} class="mini-match match-tint ${tint}" ${attrs} aria-label="${esc(label)}">
      ${miniCrest(home)}
      <span class="mini-center"><strong>${esc(value)}</strong>${caption ? `<small>${esc(caption)}</small>` : ""}</span>
      ${miniCrest(away)}
    </${tag}>`;
  }

  function comparisonHtml(m){
    const data = m.comparison;
    if(!data) return m.status==="pre" ? '<p class="detail-message">Confronto non disponibile.</p>' : "";
    const teams = [m.home,m.away];
    const form = teams.map((team,i)=>{
      const games = data.form[i];
      if(!games.length) return `<div class="comparison-team">${esc(team.name)}<small>Non disponibile</small></div>`;
      return `<details class="form-details"><summary><span>${esc(team.name)}</span><span class="recent-results">
        ${games.map(g=>`<span class="team-form-pill ${({V:"win",N:"draw",P:"loss"})[g.outcome]}">${g.outcome}</span>`).join("")}
        </span><i class="ph ph-caret-down" aria-hidden="true"></i></summary>
        ${games.map(g=>{
          const rival = {id:g.opponentId,name:g.opponent,logo:g.logo,code:g.code};
          return g.home ? miniMatch(team,rival,g) : miniMatch(rival,team,g);
        }).join("")}
      </details>`;
    }).join("");
    const byId = id=>teams[data.ids.indexOf(id)];
    const meetings = data.meetings.map(g=>miniMatch(byId(g.home),byId(g.away),g)).join("");
    return `<div class="comparison">
      <section><h3>Ultime 5 partite</h3><p class="comparison-note">Dalla più recente · Tutte le competizioni</p>${form}</section>
      <section><h3>Precedenti</h3>${meetings || '<p class="comparison-note">Nessun precedente disponibile.</p>'}</section>
    </div>`;
  }

  function formationsPanelHtml(m){
    const lineups = m?.lineups || {};
    const home = lineups?.home || {};
    const away = lineups?.away || {};

    if(!hasLineupData(lineups)){
      return `<div class="detail-message">Formazioni non ancora disponibili.</div>`;
    }

    const formationRow = (home.formation || away.formation)
      ? `<div class="formation-row">
          <div class="formation-value">${esc(home.formation || "")}</div>
          <div class="formation-value">${esc(away.formation || "")}</div>
        </div>`
      : "";

    const starters = (home.starters?.length || away.starters?.length)
      ? `<div class="lineup-heading">Titolari</div>
         <div class="lineup-grid">
           ${lineupRowsHtml(home.starters || [],away.starters || [])}
         </div>`
      : "";

    const bench = (home.bench?.length || away.bench?.length)
      ? `<div class="lineup-heading">Panchina</div>
         <div class="lineup-grid">
           ${lineupRowsHtml(home.bench || [],away.bench || [])}
         </div>`
      : "";

    return `<div class="lineups">
      ${formationRow}
      ${starters}
      ${bench}
    </div>`;
  }

  let notificationFixture = null;
  function findMatchEventById(id,source="matches"){
    const wanted = String(id || "");
    if(source === "today") return todayEvents.get(wanted) || null;

    for(const ev of allEvents){
      if(String(ev?.id || "") === wanted) return ev;
    }

    for(const evs of Object.values(rounds)){
      const found = (evs || []).find(
        ev=>String(ev?.id || "") === wanted
      );
      if(found) return found;
    }

    return notificationFixture?.id === wanted ? notificationFixture : null;
  }

  function matchScoreText(m){
    return m.home.score == null || m.away.score == null ? "—" : `${m.home.score}–${m.away.score}`;
  }

  function matchAppearance(m){
    if(m.fixtureNote) return "";
    if(m.status === "live") return "is-live";
    if(m.status === "pre") return "is-scheduled";
    if(m.winner) return "result-"+m.winner;
    if(m.home.score == null || m.away.score == null || m.home.score === m.away.score){
      return "result-neutral";
    }
    return m.home.score > m.away.score ? "result-home" : "result-away";
  }

  function matchPageSummaryHtml(m){
    const statusClass =
      m.fixtureNote ? "" : m.status === "live"
        ? "live"
        : m.status === "done"
          ? "done"
          : "";

    const scoreCenter = m.fixtureNote ? "" : m.status === "pre"
      ? `<div class="match-page-ko">${esc(m.kickoff || "TBD")}</div>`
      : `<div class="match-page-score">${esc(matchScoreText(m))}</div>`;
    const statusText = m.fixtureNote || [m.decision && m.status==="done" ? "" : m.statusText,m.decision,
      m.winner ? "Vince "+(m.winner==="home" ? m.home.name : m.away.name) : ""].filter(Boolean).join(" · ");

    const appearance = matchAppearance(m);
    return `<div class="match-page-summary match-tint ${appearance}">
      <div class="match-page-team">
        ${m.home.logo
          ? `<img class="${clubCrestClass(m.home.name,m.home.id).trim()}" data-club="${esc(m.home.name)}" src="${esc(m.home.logo)}" alt="${esc(m.home.name)}" loading="eager">`
          : `<span class="match-page-team-only">${esc(m.home.name)}</span>`
        }
      </div>

      <div class="match-page-scorebox">
        ${scoreCenter}
        <span class="match-page-status ${statusClass}">
          ${esc(statusText)}
        </span>
      </div>

      <div class="match-page-team">
        ${m.away.logo
          ? `<img class="${clubCrestClass(m.away.name,m.away.id).trim()}" data-club="${esc(m.away.name)}" src="${esc(m.away.logo)}" alt="${esc(m.away.name)}" loading="eager">`
          : `<span class="match-page-team-only">${esc(m.away.name)}</span>`
        }
      </div>
    </div>`;
  }

  function renderMatchPageModel(m,{loading=false}={}){
    if(!m || !matchPageContent) return;

    updateMuteButton(m);
    const id = String(m.id);
    const defaultTab = m.status === "pre" ? "statistics" : "events";
    const activeDetailTab = matchDetailTabs.get(id) || defaultTab;
    const timeline = (m.matchEvents || [])
      .map((e,index)=>({...e,_sourceOrder:index}))
      .sort((a,b)=>
        eventMinuteValue(a.minute) - eventMinuteValue(b.minute) ||
        a._sourceOrder - b._sourceOrder
      );

    const details = loading
      ? `<div class="match-page-loading">
          <div><div class="spinner"></div>Carico i dettagli…</div>
        </div>`
      : detailTabsHtml(m,timeline,activeDetailTab);

    matchPageContent.innerHTML = `
      ${matchPageSummaryHtml(m)}
      ${details}
    `;

    if(!loading){
      const timelineFeed = matchPageContent.querySelector(".timeline-feed");
      timelineFeed?.querySelectorAll("[data-timeline-filter]").forEach(button=>{
        button.addEventListener("click",()=>{
          matchPageTimelineMode = button.dataset.timelineFilter;
          timelineFeed.dataset.timelineMode = matchPageTimelineMode;
          timelineFeed.querySelectorAll("[data-timeline-filter]").forEach(filter=>{
            filter.setAttribute("aria-pressed",String(filter === button));
          });
        });
      });
      matchPageContent.querySelectorAll("[data-detail-tab]").forEach(btn=>{
        btn.addEventListener("click",()=>{
          const tab = String(btn.dataset.detailTab || "");
          if(!["events","statistics","formations"].includes(tab)) return;

          if(tab===activeDetailTab) return;
          matchDetailTabs.set(id,tab);
          const top = matchPageScroll.getBoundingClientRect().top;
          const offset = matchPageContent.querySelector(".match-details").getBoundingClientRect().top;
          matchPageScroll.scrollTop = Math.min(matchPageScroll.scrollTop,Math.max(0,matchPageScroll.scrollTop+offset-top+10));
          renderMatchPageModel(m);
          const order = ["events","formations","statistics"];
          appMotion.enter(matchPageContent.querySelector(".detail-panel"),order.indexOf(tab)-order.indexOf(activeDetailTab));
        });
      });
    }
  }

  async function fullMatchModel(ev,preview){
    const comp = ev?.competitions?.[0];
    const competitors = comp?.competitors || [];
    const home =
      competitors.find(x=>x.homeAway === "home") ||
      competitors[0];

    const away =
      competitors.find(x=>x.homeAway === "away") ||
      competitors[1];

    if(home && away){
      await detailsFor(ev,home.id,away.id,preview);
    }

    return matchModel(ev);
  }

  // Dettagli partita è un <dialog> modale: il browser tiene già il focus e i
  // clic dentro. Resta da bloccare la pagina dietro la scheda squadra.
  function syncModals(){
    const open = !teamSheetBackdrop.hidden;

    for(const element of [
      document.querySelector(".top"),
      document.querySelector("main"),
      document.getElementById("bottomNavLayer")
    ]){
      element?.toggleAttribute("inert",open);
    }
  }

  function focusOpener(element){
    if(!element || element === document.body || !element.isConnected || !element.getClientRects().length) return;
    element.focus({preventScroll:true});
  }

  function lockMatchPageScroll(){
    matchPageScrollY = window.scrollY || window.pageYOffset || 0;

    document.body.classList.add("match-page-open");
    document.body.style.top = `-${matchPageScrollY}px`;
    document.body.style.position = "fixed";
    document.body.style.width = "100%";
    document.body.style.left = "0";
    document.body.style.right = "0";
  }

  function unlockMatchPageScroll(){
    const y = matchPageScrollY || 0;

    document.body.classList.remove("match-page-open");
    document.body.style.top = "";
    document.body.style.position = "";
    document.body.style.width = "";
    document.body.style.left = "";
    document.body.style.right = "";

    window.scrollTo(0,y);
  }

  function closeMatchPage(){
    if(!matchPage.open) return;

    return appMotion.dismiss(matchPage.querySelector(".match-page-shell"),finishMatchClose);
  }

  function finishMatchClose(){
    matchPage.close();

    matchPageRequestToken++;
    matchPageOpenId = "";
    matchPageSource = "matches";
    matchPageModel = null;

    unlockMatchPageScroll();
  }

  async function openMatchPage(id,source="matches"){
    const ev = findMatchEventById(id,source);
    if(!ev) return;

    const token = ++matchPageRequestToken;
    matchPageOpenId = String(id);
    matchPageSource = source;
    matchPageTimelineMode = null;

    const basicModel = await matchModel(ev);
    if(token !== matchPageRequestToken) return;

    matchPageModel = basicModel;
    renderMatchPageModel(basicModel,{loading:true});

    if(!matchPage.open){
      lockMatchPageScroll();
      matchPage.showModal();
    }

    matchPageScroll.scrollTop = 0;

    try{
      const model = await fullMatchModel(ev,details=>{
        if(token!==matchPageRequestToken || !matchPage.open || matchPageOpenId!==String(id)) return;
        matchPageModel={...basicModel,...details};
        renderMatchPageModel(matchPageModel);
      });
      if(
        token !== matchPageRequestToken ||
        matchPageOpenId !== String(id)
      ){
        return;
      }

      matchPageModel = model;
      const scrollTop = matchPageScroll.scrollTop;
      const expanded = [...matchPageContent.querySelectorAll(".form-details")].map(el=>el.open);
      renderMatchPageModel(model);
      matchPageContent.querySelectorAll(".form-details").forEach((el,i)=>el.open=!!expanded[i]);
      matchPageScroll.scrollTop = scrollTop;
    }catch(_){
      if(token !== matchPageRequestToken) return;

      matchPageContent.innerHTML = `
        ${matchPageSummaryHtml(basicModel)}
        <div class="detail-message">
          Dettagli partita non disponibili in questo momento. <button type="button" class="retry-details">Riprova</button>
        </div>
      `;
      matchPageContent.querySelector(".retry-details").onclick=()=>openMatchPage(id,source);
    }
  }

  async function refreshOpenMatchPage(){
    if(!matchPageOpenId || !matchPage?.open) return;

    const id = String(matchPageOpenId);
    const token = matchPageRequestToken;
    const ev = findMatchEventById(id,matchPageSource);
    if(!ev) return;
    const refresh = ++matchPageRefreshToken;

    matchDetailsCache.delete(ev.id);
    summaryCache.delete(ev.id);
    cardPlaysCache.delete(String(ev.id));

    try{
      const model = await fullMatchModel(ev);

      if(refresh !== matchPageRefreshToken || token !== matchPageRequestToken || matchPageOpenId !== id || !matchPage?.open) return;

      matchPageModel = model;
      const scrollTop = matchPageScroll.scrollTop;
      const expanded = [...matchPageContent.querySelectorAll(".form-details")].map(el=>el.open);
      renderMatchPageModel(model);
      matchPageContent.querySelectorAll(".form-details").forEach((el,i)=>el.open=!!expanded[i]);
      matchPageScroll.scrollTop = scrollTop;
    }catch(_){}
  }

  function setupMatchPage(){
    // Escape, focus, Tab e ritorno del focus li gestisce il browser.
    matchPageClose?.addEventListener("click",closeMatchPage);
    matchPage.addEventListener("cancel",event=>{event.preventDefault();closeMatchPage();});
  }

  function detailTabsHtml(m,timeline,activeDetailTab){
    const statisticsActive = activeDetailTab === "statistics";
    const formationsActive = activeDetailTab === "formations";

    let panel;
    if(statisticsActive){
      panel = (m.status==="pre" ? "" : statisticsPanelHtml(m)) + comparisonHtml(m);
    }else if(formationsActive){
      panel = formationsPanelHtml(m);
    }else{
      panel = eventsPanelHtml(m,timeline);
    }

    return `<div class="match-details">
      <div class="detail-tabs ui-segments" role="tablist" aria-label="Dettagli partita">
        ${[["events","Eventi"],["formations","Formazioni"],["statistics","Statistiche"]].map(([key,label])=>
          `<button class="detail-tab ${key===activeDetailTab?"active":""}" type="button" role="tab"
            aria-selected="${key===activeDetailTab}" data-detail-tab="${key}" data-detail-match="${esc(m.id)}">${label}</button>`
        ).join("")}
      </div>

      <div class="detail-panel">
        ${panel}
      </div>
    </div>`;
  }

  function matchTeamHtml(team,side,{interactive=true,showName=true}={}){
    const crest = team.logo
      ? `<img class="${clubCrestClass(team.name,team.id).trim()}" data-club="${esc(team.name)}" src="${esc(team.logo)}" alt="" loading="lazy">`
      : esc(String(team.name || "—").charAt(0));
    const logo = `<span class="team-crest" aria-hidden="true">${crest}</span>`;
    const control = interactive ? `<button class="team-open" type="button" data-team-open
        data-team-id="${esc(team.id)}" data-team-name="${esc(team.name)}"
        data-team-logo="${esc(team.logo || "")}" aria-label="Apri scheda ${esc(team.name)}">${logo}</button>` : logo;
    return `<div class="team team-${side}">${control}
      ${showName ? `<span class="team-name">${esc(team.name)}</span>` : ""}</div>`;
  }

  function matchHtml(m){
    const dayLeague = COMPETITIONS[m.todayLeague];
    const appearance = dayLeague && m.fixtureNote ? "today-variation" : matchAppearance(m);
    const scheduled = appearance === "is-scheduled";
    const finished = m.status === "done" && !m.fixtureNote;
    const compact = scheduled || finished;
    const hasKickoff = scheduled && m.kickoff;
    const scoreCenter = m.fixtureNote ? "" : m.status === "pre"
      ? hasKickoff ? `<time class="ko" datetime="${esc(m.date)}">${esc(m.kickoff)}</time>` : `<div class="ko" title="Orario da definire">TBD</div>`
      : `<div class="score">${esc(matchScoreText(m))}</div>`;
    const statusText = m.fixtureNote || (m.status === "pre" && !hasKickoff ? "Orario da definire" : m.statusText);
    const statusClass = m.fixtureNote ? "" : m.status;
    const subline = m.fixtureNote || (!dayLeague && m.status==="live")
      ? `<span class="status ${esc(statusClass)}">${esc(statusText)}</span>` : "";
    const liveClock = dayLeague && !m.fixtureNote && m.status === "live"
      ? `<span class="match-kickoff-date live-clock">${esc(statusText)}</span>` : "";
    const id = String(m.id);
    const pushDot = !m.fixtureNote && (m.status === "live" || m.status === "pre")
      ? `<span class="match-push-dot" role="img" hidden
          data-league="${esc(m.todayLeague || leagueId)}"
          data-home="${esc(m.home.id ?? "")}" data-away="${esc(m.away.id ?? "")}"></span>` : "";

    return `<article class="match match-card match-tint ${esc(m.status)} ${appearance}${compact ? " compact" : ""}" data-match-id="${esc(id)}">
      ${pushDot}
      <div class="match-main">
        ${matchTeamHtml(m.home,"home",{interactive:!dayLeague,showName:false})}
        <div class="scorebox">
          ${liveClock}
          ${scoreCenter}
          ${m.decision ? `<small class="cup-note">${esc(m.decision)}</small>` : ""}
          ${subline}
        </div>
        ${matchTeamHtml(m.away,"away",{interactive:!dayLeague,showName:false})}
      </div>
      <button class="open-match" type="button" data-match-open="${esc(id)}"
        aria-label="Apri dettagli ${esc(m.home.name)} – ${esc(m.away.name)}${dayLeague ? `, ${esc(dayLeague.name)}, ${esc(statusText)}` : ""}"></button>
    </article>`;
  }

  function groupFinished(rows){
    return rows.every(m=>m.status==="done" && !m.fixtureNote);
  }

  // Capture positions before the refresh replaces the cards. Only animate
  // a completed group moving down, never navigation or partial loading.
  function captureGroupMove(){
    if(matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const before = new Map([...content.querySelectorAll(".fixture-group")].map(el=>[
      el.dataset.group,{top:el.getBoundingClientRect().top,finished:el.dataset.finished==="true"}
    ]));
    return ()=>{
      const moves = [...content.querySelectorAll(".fixture-group")].map(el=>{
        const old = before.get(el.dataset.group);
        const delta = old ? old.top-el.getBoundingClientRect().top : 0;
        return {el,delta,finished:old && !old.finished && el.dataset.finished==="true"};
      });
      if(!moves.some(m=>m.finished && m.delta < -1)) return;
      for(const {el,delta,finished} of moves){
        if(Math.abs(delta)<1) continue;
        el.animate?.([
          {transform:`translateY(${delta}px)`,opacity:1},
          {opacity:finished ? .78 : 1},
          {transform:"translateY(0)",opacity:1}
        ],{duration:380,easing:"cubic-bezier(.22,.7,.25,1)"});
      }
    };
  }

  function fixtureGroup(key,title,icon,rows,footer="",subtitle=""){
    return `<section class="fixture-group" data-group="${esc(key)}" data-finished="${groupFinished(rows)}">
      <header>${icon}<div><h2>${esc(title)}</h2>${subtitle ? `<small>${esc(subtitle)}</small>` : ""}</div></header>
      ${rows.map(matchHtml).join("")}${footer}
    </section>`;
  }

  function matchSectionsHtml(models,byLeague=false){
    const time = m=>Number.isFinite(Date.parse(m.date)) ? Date.parse(m.date) : Infinity;
    const groups = new Map();
    for(const m of [...models].sort((a,b)=>time(a)-time(b))){
      const key = byLeague ? m.todayLeague : time(m) === Infinity ? "" : italyCalendarDayKey(m.date);
      if(!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(m);
    }
    // Stable partition preserves date order or the user's competition order.
    const keys = byLeague ? competitionOrder.filter(id=>groups.has(id)) : [...groups.keys()];
    keys.sort((a,b)=>Number(groupFinished(groups.get(a)))-Number(groupFinished(groups.get(b))));
    if(!byLeague){
      return keys.map(day=>[day,groups.get(day)]).map(([day,rows])=>fixtureGroup(day,
        day ? dateLabel(rows[0].date) : "Data da definire",
        '<i class="ph ph-calendar-blank" aria-hidden="true"></i>',rows
      )).join("");
    }
    return keys.map(id=>{
      const league = COMPETITIONS[id];
      const links = [["standings","list-numbers",tableTitle(id)],["scorers","chart-line-up","Marcatori"]].map(([tab,icon,label])=>{
        return `<button type="button" data-quick="${tab}" data-league="${id}" aria-haspopup="dialog" aria-label="${label} ${esc(league.name)}"><i class="ph ph-${icon}" aria-hidden="true"></i>${label}</button>`;
      }).join("");
      const rows = groups.get(id);
      const week = rows[0].week;
      const subtitle = league.cup && rows[0].roundLabel && rows.every(m=>m.roundLabel===rows[0].roundLabel) ? rows[0].roundLabel : !league.cup && Number.isInteger(week) && week>0 && rows.every(m=>m.week===week)
        ? `${week}ª giornata` : "";
      return fixtureGroup(id,league.name,leagueLogoHtml(league.logo),rows,`<footer>${links}</footer>`,subtitle);
    }).join("");
  }

  let savedPushSettings = null;

  function coveredByPush(league,home,away){
    if(!savedPushSettings?.followed) return false;
    const {events,leagues,teams} = savedPushSettings;
    return Object.values(events).some(Boolean) && (leagues.includes(league) ||
      teams.some(team=>team.league === league && (team.id === String(home) || team.id === String(away))));
  }

  function matchAlertsEnabled(id,league,home,away){
    const settings = savedPushSettings;
    if(!settings?.followed || settings.muted.includes(id) || !Object.values(settings.events).some(Boolean)) return false;
    return coveredByPush(league,home,away) ||
      settings.fixtures.some(f=>f.id===id && f.league===league && f.until>Date.now());
  }

  function updateMuteButton(model){
    const button = document.getElementById("matchMute");
    button.hidden = !savedPushSettings || !model || model.status === "done" || !!model.fixtureNote;
    if(button.hidden) return;
    const id = String(model.id);
    const event = findMatchEventById(id,matchPageSource);
    const league = todayEventLeagues.get(event) || leagueId;
    const active = matchAlertsEnabled(id,league,model.home.id,model.away.id);
    Object.assign(button.dataset,{matchId:id,league,matchName:model.home.name+" – "+model.away.name,date:model.date || "",
      single:String(!coveredByPush(league,model.home.id,model.away.id))});
    button.setAttribute("aria-pressed",String(active));
    button.setAttribute("aria-label","Notifiche per questa partita");
    button.title = active ? "Silenzia questa partita" : "Attiva avvisi partita";
    button.firstElementChild.className = active ? "ph ph-bell-ringing" : "ph ph-bell-slash";
  }

  function updateMatchPushIndicators(){
    content.querySelectorAll(".match-push-dot").forEach(dot=>{
      dot.hidden = !savedPushSettings;
      if(!savedPushSettings) return;
      const {league,home,away} = dot.dataset;
      const id = dot.closest("[data-match-id]").dataset.matchId;
      const enabled = matchAlertsEnabled(id,league,home,away);
      const label = enabled ? "Notifiche attive" : "Notifiche disattivate";
      dot.dataset.enabled = String(enabled);
      dot.title = label;
      dot.setAttribute("aria-label",label);
    });
  }

  document.addEventListener("calcio:push-saved",event=>{
    savedPushSettings = event.detail;
    updateMuteButton(matchPageModel);
    updateMatchPushIndicators();
  });

  function setupMatchCards(source="matches"){
    updateMatchPushIndicators();
    content.querySelectorAll(".match[data-match-id]").forEach(card=>{
      card.addEventListener("click",event=>{
        const control = event.target.closest("button,a,input,select,textarea");
        if(control && !control.hasAttribute("data-match-open")) return;
        const id = card.dataset.matchId;
        if(id) openMatchPage(id,source);
      });
    });
  }

  function savedDay(key,events){
    try{
      const k="calcio-day:"+key;
      if(events){
        const compact=events.map(({id,date,status,season,week,competitions})=>{
          const {competitors,timeValid,leg}=competitions[0];
          return {id,date,status,season,week,competitions:[{competitors,timeValid,leg}]};
        });
        localStorage.setItem(k,JSON.stringify({events:compact,stamp:Date.now()}));
      }else return JSON.parse(localStorage.getItem(k));
    }catch{}
  }

  function todayFeed(league,date,force){
    const key = league + ":" + date;
    const entry = todayBoards.get(key) || {events:[],due:0,stamp:0};
    todayBoards.set(key,entry);
    if(entry.pending) return entry.pending;
    if(!force && entry.due > Date.now()) return Promise.resolve(entry);
    const request = getJson(`${SITE_ROOT}/${league}/scoreboard?dates=${date}&_=${Date.now()}`,{trackCalendarDays:false})
      .then(board=>{
        if(!Array.isArray(board.events)) throw new Error("Calendario non disponibile");
        entry.events = board.events;
        entry.restored = false;
        savedDay(key,board.events);
        entry.error = false;
        entry.stamp = Date.now();
        const currentDay = italyCalendarDayKey(entry.stamp);
        let delay = Number(date) === currentDay ? 15*60000 : 60*60000;
        for(const ev of board.events){
          if(stateOf(ev) === "live") delay = 60000;
          if(stateOf(ev) === "pre"){
            const until = Date.parse(ev.date)-entry.stamp;
            if(until > -2*3600000) delay = Math.min(delay, Math.max(60000,until));
          }
        }
        entry.due = entry.stamp + delay;
      }).catch(()=>{
        entry.error = true;
        entry.due = Date.now()+60000;
      }).finally(()=>{delete entry.pending;});
    entry.pending = request.then(()=>entry);
    return entry.pending;
  }

  function calendarButton(id,label){
    return `<button class="ui-icon round-btn round-current" id="${id}" type="button" aria-label="${label}" title="${label}">
      <i class="ph ph-calendar-dot" aria-hidden="true"></i>
    </button>`;
  }

  async function renderToday(force=false){
    clearError();
    const token = ++todayRenderToken;
    const currentDay = italyCalendarDayKey(new Date());
    const todayDate = Date.parse(String(currentDay).replace(/^(\d{4})(\d{2})(\d{2})$/,"$1-$2-$3"));
    const dayAt = offset=>new Date(todayDate+offset*86400000);
    const date = dayAt(todayOffset);
    const day = Number(fmtDateKey(date));
    const dateIso = date.toISOString().slice(0,10);
    const relative = ["Ieri","Oggi","Domani"][todayOffset+1];
    const weekday = date.toLocaleDateString("it-IT",{weekday:"long",timeZone:"Europe/Rome"});
    const headingLabel = relative || weekday.charAt(0).toUpperCase()+weekday.slice(1);
    const shortDate = dateIso.slice(8)+"/"+dateIso.slice(5,7);
    const leagues = competitionOrder.filter(id=>!hiddenToday.has(id)).map(id=>[id,COMPETITIONS[id]]);
    const heading = `<div class="round-nav today-heading">
      <h2 class="round-center page-title"><time datetime="${dateIso}">${headingLabel}${relative ? " - " : " "}${shortDate}</time></h2>
      <div class="round-controls" role="group" aria-label="Giorno delle partite">
        <button id="todayLiveOnly" class="ui-icon" type="button" hidden></button>
        ${todayOffset ? calendarButton("returnToday","Torna a oggi") : ""}
        <button class="ui-icon round-btn" id="prevToday" type="button" data-today-step="-1" ${todayOffset === -todayRange ? "disabled" : ""} aria-label="Giorno precedente"><i class="ph ph-caret-left" aria-hidden="true"></i></button>
        <button class="ui-icon round-btn" id="nextToday" type="button" data-today-step="1" ${todayOffset === todayRange ? "disabled" : ""} aria-label="Giorno successivo"><i class="ph ph-caret-right" aria-hidden="true"></i></button>
      </div>
    </div>`;
    function restoreFocus(id){
      let target = id && document.getElementById(id);
      if(id==="returnToday" && !target) target = document.getElementById("prevToday");
      if(target?.disabled && target.dataset.todayStep){
        target = content.querySelector("[data-today-step]:not(:disabled)");
      }
      target?.focus({preventScroll:true});
    }
    if(content.dataset.todayDay !== String(day)){
      const focus = content.querySelector(".today-heading :focus")?.id;
      content.innerHTML = heading + `<div class="skeleton-stack" role="status" aria-label="Caricamento delle partite">${skeletonMatchHtml()}${skeletonMatchHtml()}</div>`;
      content.dataset.todayDay = String(day);
      restoreFocus(focus);
    }

    // An Italian calendar day can start on the previous UTC scoreboard date.
    const dates = [fmtDateKey(dayAt(todayOffset-1)),fmtDateKey(date)];
    // Include the UTC day preceding the earliest Italian date.
    const retainedDates = new Set(Array.from({length:2*todayRange+2},(_,i)=>
      fmtDateKey(dayAt(i-todayRange-1))));
    try{
      for(const key of Object.keys(localStorage)){
        if(key.startsWith("calcio-day:") && !retainedDates.has(key.split(":")[2])) localStorage.removeItem(key);
      }
    }catch{}
    for(const key of todayBoards.keys()){
      if(!retainedDates.has(key.split(":")[1])) todayBoards.delete(key);
    }
    const current = ()=>token === todayRenderToken && activeTab === "today";
    const results = [];
    // Show completed leagues during slow initial loads. Keep controls stable on refresh.
    const preview = content.querySelector(".skeleton-stack");
    if(!force && !preview && content.querySelector("#todayResults:not([aria-busy])") &&
        leagues.every(([id])=>dates.every(d=>todayBoards.get(id+":"+d)?.due > Date.now()))) return;
    let frame = 0;
    let paintId = 0;
    if(preview){
      leagues.forEach(([id],i)=>{
        results[i]=dates.map(d=>{
          const key=id+":"+d;
          if(!todayBoards.has(key)){
            const data=savedDay(key);
            if(data?.stamp && Array.isArray(data.events)){
              const stable=Number(d)<currentDay && data.events.every(ev=>stateOf(ev)==="done" && italyCalendarDayKey(ev.date)<currentDay);
              const due=stable && navigator.onLine!==false ? data.stamp+10*60000 : 0;
              todayBoards.set(key,{...data,due,restored:true});
            }
          }
          return todayBoards.get(key) || {events:[],stamp:0};
        });
      });
      if(results.some(pair=>pair.some(feed=>feed.events.length))) await paintToday(true);
    }
    await mapConcurrent(leagues,2,async ([id],index)=>{
      if(!current()) return;
      results[index] = await Promise.all(dates.map(d=>todayFeed(id,d,force)));
      if(preview && current() && !frame){
        frame = requestAnimationFrame(()=>{
          frame = 0;
          if(current()) paintToday(true).catch(()=>{});
        });
      }
    });
    if(frame) cancelAnimationFrame(frame);
    if(token !== todayRenderToken || activeTab !== "today") return;
    if(italyCalendarDayKey(new Date()) !== currentDay) return renderToday();
    await paintToday(false);

    async function paintToday(partial){
      const paint = ++paintId;
      const eventsByLeague = new Map();
      const stale = new WeakSet();
      const unavailable = [];
      let lastUpdate = 0;
      results.forEach((feeds,i)=>{
        const [id,competition] = leagues[i];
        for(const feed of feeds) if(feed.error || feed.restored) feed.events.forEach(ev=>stale.add(ev));
        if(feeds.some(feed=>feed.error)) unavailable.push(competition.name);
        lastUpdate = Math.max(lastUpdate,...feeds.map(feed=>feed.stamp));
        eventsByLeague.set(id,feeds.flatMap(feed=>feed.events).filter(ev=>
          ev?.id && ev.date && cups.includes(id,ev) && italyCalendarDayKey(ev.date) === day));
      });
      const events = new Map();
      for(const [id,fixtures] of eventsByLeague){
        for(const fixture of fixtures){
          todayEventLeagues.set(fixture,id);
          events.set(String(fixture.id),fixture);
        }
      }
      const models = await Promise.all([...events.values()].map(async ev=>({
        ...await matchModel(ev),
        week:Number(ev.week?.number || ev.competitions?.[0]?.week?.number || ev.season?.week?.number),
        ...(stale.has(ev) && stateOf(ev)==="live" ? {statusText:"Salvato",saved:true} : {}),
        todayLeague:todayEventLeagues.get(ev)
      })));
      if(!current() || paint !== paintId || (partial && !events.size)) return;
      todayEvents = events;
      const notice = unavailable.length
        ? `<p class="today-notice" role="status">Aggiornamento non disponibile per ${esc(unavailable.join(", "))}.</p>`
        : "";
      const empty = !leagues.length ? "Attiva “Mostra in Oggi” nelle impostazioni di una competizione." : unavailable.length
        ? "Nessuna partita disponibile dai dati caricati."
        : `Nessuna partita in programma ${headingLabel.toLowerCase()}.`;
      const focus = content.querySelector(".today-heading :focus")?.id;
      const animateGroups = !partial && !preview && !todayLiveOnly ? captureGroupMove() : null;
      content.innerHTML = heading + '<div id="todayResults"></div>' + notice;
      const liveButton = document.getElementById("todayLiveOnly");
      const resultsPanel = document.getElementById("todayResults");
      const live = models.filter(m=>m.status === "live" && !m.fixtureNote && !m.saved);
      function applyFilters(){
        liveButton.hidden = !live.length && !todayLiveOnly;
        liveButton.setAttribute("aria-pressed",String(todayLiveOnly));
        liveButton.setAttribute("aria-label",`Solo partite in diretta (${live.length})`);
        liveButton.innerHTML = `<span>Live</span><strong>${live.length}</strong>`;
        const visible = todayLiveOnly ? live : models;
        const message = todayLiveOnly && !unavailable.length ? "Nessuna partita in diretta." : empty;
        resultsPanel.innerHTML = visible.length ? matchSectionsHtml(visible,true) : `<div class="message">${esc(message)}</div>`;
        if(partial){
          if(!visible.length) resultsPanel.innerHTML = "";
          resultsPanel.insertAdjacentHTML("beforeend",skeletonMatchHtml());
          resultsPanel.setAttribute("aria-busy","true");
        }
        setupMatchCards("today");
      }
      liveButton.addEventListener("click",()=>{
        todayLiveOnly = !todayLiveOnly;
        applyFilters();
      });
      applyFilters();
      animateGroups?.();
      restoreFocus(focus);
      if(lastUpdate) setUpdated(new Date(lastUpdate));
    }
  }

  async function moveToday(delta){
    const target = todayOffset + delta;
    if(Math.abs(target)>todayRange) return;
    todayOffset = target;
    todayLiveOnly = false;
    window.scrollTo({top:0,behavior:"instant"});
    await renderToday();
    if(activeTab === "today" && todayOffset === target) animateRoundEnter(delta);
  }

  function resetMatchDetailsAfterRefresh(){
    const liveIds = new Set();

    for(const evs of Object.values(rounds)){
      for(const ev of evs || []){
        if(stateOf(ev) === "live"){
          liveIds.add(String(ev.id));
        }
      }
    }

    // Finished / pre-match details close on refresh.
    // LIVE and halftime keep both the open state and the selected sub-tab.
    for(const id of [...expandedMatchDetails]){
      if(!liveIds.has(String(id))){
        expandedMatchDetails.delete(id);
      }
    }

    for(const id of [...matchDetailTabs.keys()]){
      if(!liveIds.has(String(id))) matchDetailTabs.delete(id);
    }

    // LIVE is normally auto-expanded by matchHtml().
    // Keeping it here as explicit state also prevents a visual collapse
    // if ESPN status changes during the refresh/render cycle.
    for(const id of liveIds){
      expandedMatchDetails.add(id);
    }
  }

  function roundNumbers(){
    return Object.keys(rounds).map(Number).sort((a,b)=>a-b);
  }

  function canMoveRound(delta){
    const nums = roundNumbers();
    if(!nums.length) return false;

    const index = nums.indexOf(Number(selectedRound));
    if(index < 0) return false;

    const nextIndex = index + delta;
    return nextIndex >= 0 && nextIndex < nums.length;
  }

  function animateRoundEnter(delta){
    appMotion.enter(content,delta);
  }

  async function moveRound(delta){
    const nums = roundNumbers();
    if(!nums.length) return;

    const index = nums.indexOf(Number(selectedRound));
    if(index < 0) return;

    const nextIndex = index + delta;
    if(nextIndex < 0 || nextIndex >= nums.length) return;

    selectedRound = nums[nextIndex];
    await renderMatches();
    animateRoundEnter(delta);
  }

  function setupRoundSwipe(){
    if(document.documentElement.dataset.roundSwipeReady === "1") return;
    document.documentElement.dataset.roundSwipeReady = "1";

    let pointerId = null;
    // Safari can handle pinch gestures independently of CSS touch-action.
    // Allow a recovery gesture if Safari magnifies the page on focus.
    const viewport = window.visualViewport;
    const syncScale = ()=>document.documentElement.classList.toggle("zoom-recovery",viewport?.scale>1.01);
    viewport?.addEventListener("resize",syncScale);
    syncScale();
    const blockPinch = event => {
      if(event.cancelable && !(viewport?.scale>1.01)) event.preventDefault();
      pointerId = null;
    };
    const gestureOptions = {capture:true, passive:false};
    for(const type of ["gesturestart", "gesturechange"]){
      document.addEventListener(type, blockPinch, gestureOptions);
    }
    document.addEventListener("touchstart", event => {
      if(event.touches.length > 1) blockPinch(event);
    }, gestureOptions);
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let startTab;
    let suppressTapUntil = 0;
    const canSwipe = ()=> (activeTab==="today" || activeTab==="matches") &&
      !matchPageOpenId && teamSheetBackdrop.hidden && !document.querySelector("dialog[open]") &&
      !(viewport?.scale>1.01);

    document.addEventListener("pointerdown",e=>{
      suppressTapUntil = 0;
      if(e.pointerType!=="touch" || !e.isPrimary || pointerId!==null || !canSwipe()) return;
      if(e.target.closest("input,select,textarea,[contenteditable=true]")) return;

      pointerId = e.pointerId;
      startTab = activeTab;
      startX = e.clientX;
      startY = e.clientY;
      startTime = performance.now();
    },{capture:true,passive:true});

    document.addEventListener("pointerup",async e=>{
      if(
        pointerId === null ||
        e.pointerId !== pointerId
      ){
        return;
      }

      pointerId = null;
      if(activeTab!==startTab || !canSwipe()) return;

      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const elapsed = performance.now() - startTime;

      const absX = Math.abs(dx);
      const absY = Math.abs(dy);

      const isHorizontal =
        absX >= 36 &&
        absX > absY * 1.18 &&
        elapsed <= 1400;

      if(!isHorizontal) return;
      suppressTapUntil = performance.now() + 450;

      const direction = dx < 0 ? 1 : -1;
      if(activeTab === "today"){
        await moveToday(direction);
        return;
      }
      if(!canMoveRound(direction)) return;

      await moveRound(direction);
    },{capture:true,passive:true});

    document.addEventListener("click",event=>{
      if(event.detail && performance.now() < suppressTapUntil){
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },true);

    document.addEventListener("pointercancel",e=>{
      if(e.pointerId !== pointerId) return;

      pointerId = null;

    },{capture:true,passive:true});
  }

  const resultKey = "calcio-live:results:" + leagueId;
  let roundFetchedAt = 0;
  function showSavedResults(refreshing=false){
    try{
      const data = JSON.parse(localStorage.getItem(resultKey));
      if(!Array.isArray(data?.rows) || !data.rows.length || !Number.isFinite(data.time)) return false;
      const date = new Date(data.time);
      const label = date.toLocaleString("it-IT",{dateStyle:"short",timeStyle:"short"});
      const cards = matchSectionsHtml(data.rows.map(row=>({...row, todayLeague:undefined,
        statusText:row.status === "live" ? "Salvato" : row.statusText
      })));
      const fragment = document.createElement("template");
      fragment.innerHTML = cards;
      fragment.content.querySelectorAll("button").forEach(button=>button.disabled=true);
      fragment.content.querySelectorAll(".match").forEach(card=>{
        const m=data.rows.find(row=>String(row.id)===card.dataset.matchId);
        if(m) card.setAttribute("aria-label",[m.home.name,m.kickoff && m.status==="pre" ? m.kickoff : matchScoreText(m),m.away.name,m.decision].filter(Boolean).join(" "));
      });
      const title = data.title ? `<div class="round-nav"><div class="round-center page-title">${esc(data.title)}</div></div>` : "";
      const status = refreshing ? "Aggiornamento in corso…" : "Diretta non disponibile";
      content.innerHTML = title + `<div class="stand-live-note" data-saved-results role="status">Dati salvati il ${esc(label)} · ${status}</div>`;
      content.append(fragment.content);
      delete content.dataset.matchesRound;
      setUpdated(date);
      return true;
    }catch{ return false; }
  }

  function saveResults(models){
    if(!roundFetchedAt || selectedRound !== currentRound || !models.length) return;
    try{
      const rows = models.map(({id,date,home,away,status,statusText,fixtureNote,kickoff,decision,winner})=>
        ({id,date,home,away,status,statusText,fixtureNote,kickoff,decision,winner}));
      const title = cupRoundLabels.get(selectedRound) || `Giornata ${selectedRound}`;
      localStorage.setItem(resultKey,JSON.stringify({time:roundFetchedAt,title,rows}));
    }catch{ /* Private browsing or quota exceeded. */ }
  }

  async function renderMatches(){
    clearError();

    const renderToken = ++matchesRenderToken;
    const requestedRound = Number(selectedRound);
    const nums = Object.keys(rounds).map(Number).sort((a,b)=>a-b);

    if(!nums.length){
      if(showSavedResults()) return;
      content.innerHTML = `<div class="message">Calendario non disponibile.</div>`;
      return;
    }

    selectedRound = Math.min(
      Math.max(selectedRound,nums[0]),
      nums[nums.length-1]
    );

    const alreadyShowingRound =
      content.dataset.matchesRound === String(selectedRound) &&
      content.querySelector(".match");

    if(!alreadyShowingRound && !content.querySelector("[data-saved-results]")){
      loading(`Carico la giornata ${selectedRound}…`);
    }

    const models = await Promise.all(
      (rounds[selectedRound] || []).map(matchModel)
    );

    if(
      renderToken !== matchesRenderToken ||
      activeTab !== "matches" ||
      requestedRound !== Number(selectedRound)
    ){
      return;
    }

    const prevDisabled = selectedRound <= nums[0] ? "disabled" : "";
    const nextDisabled = selectedRound >= nums[nums.length-1] ? "disabled" : "";
    const today = selectedRound !== currentRound
      ? calendarButton("todayBtn","Torna alla giornata corrente") : "";

    let html = `<div class="round-nav">
      <div class="round-center page-title">${esc(cupRoundLabels.get(selectedRound) || `Giornata ${selectedRound}`)}</div>
      <div class="round-controls">
        ${today}
        <button class="ui-icon round-btn" id="prevRound" ${prevDisabled} aria-label="Giornata precedente"><i class="ph ph-caret-left" aria-hidden="true"></i></button>
        <button class="ui-icon round-btn" id="nextRound" ${nextDisabled} aria-label="Giornata successiva"><i class="ph ph-caret-right" aria-hidden="true"></i></button>
      </div>
    </div>`;

    saveResults(models);
    html += matchSectionsHtml(models);
    if(!models.length){
      const pending = competition.cup && !cupRoundLabels.get(selectedRound)?.startsWith("Giornata");
      const message = pending ? "Partite in attesa di sorteggio o definizione." : "Nessuna partita disponibile per questa giornata.";
      html += `<div class="message" role="status">${message}</div>`;
    }

    const animateGroups = alreadyShowingRound ? captureGroupMove() : null;
    content.innerHTML = html;
    animateGroups?.();
    content.dataset.matchesRound = String(selectedRound);

    document.getElementById("prevRound")?.addEventListener("click",()=>{
      moveRound(-1);
    });
    document.getElementById("nextRound")?.addEventListener("click",()=>{
      moveRound(1);
    });
    document.getElementById("todayBtn")?.addEventListener("click",async()=>{
      const direction = currentRound >= selectedRound ? 1 : -1;
      selectedRound = currentRound;
      await renderMatches();
      animateRoundEnter(direction);
    });

    setupTeamLinks();
    setupMatchCards();


  }

  function stat(entry, names){
    const stats = entry?.stats || [];
    for(const name of names){
      const x = stats.find(s =>
        String(s.name||"").toLowerCase() === String(name).toLowerCase() ||
        String(s.abbreviation||"").toLowerCase() === String(name).toLowerCase()
      );
      if(x) return x.value ?? x.displayValue ?? 0;
    }
    return 0;
  }

  function leagueStandingZones(entries,leagueIdForTable=leagueId){
    const competition = COMPETITIONS[leagueIdForTable];
    const zones = new Map();
    if(competition.cup){
      for(let pos=1;pos<=36;pos++){
        zones.set(pos,pos<=8 ? "zone-last16" : pos<=24 ? "zone-playoff" : "zone-out");
      }
      return zones;
    }
    if(leagueIdForTable === "ita.1"){
      for(const position of [18,19,20]) zones.set(position,"zone-relegation");
    }
    for(const entry of entries){
      const position = Number(entry.note?.rank ?? stat(entry,["rank","position"]));
      const description = String(entry.note?.description || "").toLowerCase();
      if(description.includes("champions league")) zones.set(position,"zone-champions");
      else if(/conference league|\buecl\b/.test(description)) zones.set(position,"zone-conference");
      else if(description.includes("europa league")) zones.set(position,"zone-europa");
      else if(description.includes("relegation playoff")) zones.set(position,"zone-survival");
      else if(description.includes("relegation")) zones.set(position,"zone-relegation");
    }
    // LaLiga 2026/27: ESPN repeats last season's cup berth as a league place.
    if(leagueIdForTable === "esp.1" && seasonYear === 2026 &&
       zones.get(6) === "zone-europa" && zones.get(7) === "zone-conference" &&
       zones.get(10) === "zone-europa"){
      zones.delete(10);
    }
    return zones;
  }

  function numericStandingStat(entry,names){
    const value = Number(stat(entry,names));
    return Number.isFinite(value) ? value : 0;
  }

  function standingsEntriesFromPayload(payload){
    let entries = [];

    const walk = node => {
      if(!node || typeof node !== "object") return;

      if(
        Array.isArray(node?.standings?.entries) &&
        node.standings.entries.length
      ){
        entries.push(...node.standings.entries);
      }

      if(Array.isArray(node.children)){
        node.children.forEach(walk);
      }
    };

    walk(payload);

    const seen = new Set();

    return entries.filter(entry=>{
      const id = String(entry?.team?.id || "");
      if(!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }

  function liveLeagueEvents(){
    const seen = new Set();
    const live = [];

    for(const ev of allEvents){
      const id = String(ev?.id || "");
      if(!id || seen.has(id)) continue;
      if(stateOf(ev) !== "live") continue;
      if(competition.cup && ev.season?.slug !== "league-phase") continue;

      seen.add(id);
      live.push(ev);
    }

    return live.sort(
      (a,b)=>new Date(a.date)-new Date(b.date)
    );
  }

  function competitorScoreNumber(comp,fallback=0){
    const candidates = [
      comp?.score,
      comp?.score?.value,
      comp?.score?.displayValue
    ];

    for(const candidate of candidates){
      const n = Number.parseInt(candidate,10);
      if(Number.isFinite(n)) return n;
    }

    return fallback;
  }

  function normalizedStandingRows(entries){
    return entries.map((entry,index)=>{
      const team = entry?.team || {};
      const gf = numericStandingStat(
        entry,
        ["pointsFor","goalsFor","goalsScored","GF"]
      );
      const ga = numericStandingStat(
        entry,
        ["pointsAgainst","goalsAgainst","goalsConceded","GA"]
      );

      let gd = numericStandingStat(
        entry,
        ["pointDifferential","goalDifference","GD"]
      );

      // If ESPN exposes GF/GA but not GD, calculate it.
      if(!gd && (gf || ga)){
        gd = gf - ga;
      }

      return {
        entry,
        team,
        id:String(team?.id || ""),
        baseRank:
          numericStandingStat(entry,["rank"]) ||
          index + 1,
        gp:numericStandingStat(entry,["gamesPlayed","GP"]),
        w:numericStandingStat(entry,["wins","W"]),
        d:numericStandingStat(entry,["ties","draws","D"]),
        l:numericStandingStat(entry,["losses","L"]),
        gf,
        ga,
        gd,
        pts:numericStandingStat(entry,["points","P"]),
        isLive:false
      };
    });
  }

  function invalidateStandings(){
    standingsBaseFetchedAt = 0;
    standingsRequest = null;
  }

  async function officialStandingEntries(){
    if(!standingsCache || !standingsBaseFetchedAt || Date.now()-standingsBaseFetchedAt >= REFRESH_MS){
      const request = standingsRequest ||= getJson(`${STANDINGS}?season=${seasonYear}&_=${Date.now()}`);
      try{
        const data = await request;
        if(request !== standingsRequest && data !== standingsCache) return officialStandingEntries();
        if(!standingsEntriesFromPayload(data).length) throw new Error("Classifica vuota");
        standingsCache = data;
        standingsBaseFetchedAt = Date.now();
      }finally{
        if(request === standingsRequest) standingsRequest = null;
      }
    }
    return standingsEntriesFromPayload(standingsCache);
  }

  function trackStandingFinals(previous,updated){
    const changed = updated.filter(ev=>{
      if(competition.cup && ev.season?.slug !== "league-phase") return false;
      const before = previous.get(String(ev.id));
      return before && stateOf(before) !== "done" && stateOf(ev) === "done";
    });
    if(!changed.length) return;
    invalidateStandings();
    if(!standingsCache) return;

    const base = normalizedStandingRows(standingsEntriesFromPayload(standingsCache));
    const games = new Map(base.map(row=>[row.id,seasonCalendarLoaded ? 0 : row.gp]));
    if(seasonCalendarLoaded){
      // An official response can already include the final before the scoreboard flips.
      // Count completed league fixtures to identify the exact appearance being settled.
      const justFinished = new Set(changed.map(ev=>String(ev.id)));
      for(const ev of allEvents){
        if(justFinished.has(String(ev.id)) || stateOf(ev) !== "done") continue;
        if(competition.cup && ev.season?.slug !== "league-phase") continue;
        if(/CANCELED|CANCELLED|POSTPONED|ABANDONED/.test(ev.status?.type?.name || "")) continue;
        for(const team of ev.competitions?.[0]?.competitors || []){
          const id = teamCompetitorId(team);
          if(games.has(id)) games.set(id,games.get(id)+1);
        }
      }
    }else{
      for(const pending of pendingStandingFinals.values()){
        for(const [id,target] of pending.games) games.set(id,Math.max(games.get(id) || 0,target));
      }
    }
    for(const event of changed){
      const targets = new Map();
      for(const team of event.competitions?.[0]?.competitors || []){
        const id = teamCompetitorId(team);
        if(!games.has(id)) continue;
        const target = games.get(id)+1;
        games.set(id,target);
        targets.set(id,target);
      }
      if(targets.size === 2) pendingStandingFinals.set(String(event.id),{event,games:targets});
    }
  }

  function applyLiveResultsToStandings(rows,liveEvents,pendingFinals=pendingStandingFinals){
    const byTeam = new Map(rows.map(row=>[row.id,row]));
    const officialGames = new Map(rows.map(row=>[row.id,row.gp]));
    const apply = (event,targets)=>{
      const competitors = event.competitions?.[0]?.competitors || [];
      if(competitors.length !== 2) return;
      competitors.forEach((team,index)=>{
        const id = teamCompetitorId(team);
        const row = byTeam.get(id);
        if(!row || (targets && officialGames.get(id) >= targets.get(id))) return;
        const scored = competitorScoreNumber(team);
        const conceded = competitorScoreNumber(competitors[1-index]);
        row.gp++;
        row.gf += scored;
        row.ga += conceded;
        row.gd = row.gf-row.ga;
        if(scored > conceded){ row.w++; row.pts += 3; }
        else if(scored === conceded){ row.d++; row.pts++; }
        else row.l++;
        if(!targets) row.isLive = true;
      });
    };
    for(const [key,pending] of pendingFinals){
      if([...pending.games].every(([id,target])=>officialGames.get(id) >= target)){
        pendingFinals.delete(key);
      }else{
        apply(pending.event,pending.games);
      }
    }
    if(!pendingFinals.size && !liveEvents.length) return rows;
    for(const event of liveEvents) apply(event,null);

    // Live projection. Official Serie A tie-break rules can depend on
    // head-to-head data; base rank is retained as a final stable fallback.
    rows.sort((a,b)=>
      b.pts - a.pts ||
      b.gd - a.gd ||
      b.gf - a.gf ||
      a.baseRank - b.baseRank
    );

    rows.forEach((row,index)=>{
      row.liveRank = index + 1;
    });

    return rows;
  }

  function roundIsNearKickoff(roundNumber){
    const now = Date.now();

    return (rounds[roundNumber] || []).some(ev=>{
      if(stateOf(ev) === "done") return false;

      const kickoff = new Date(ev?.date).getTime();
      if(!Number.isFinite(kickoff)) return false;

      const deltaMinutes = (kickoff - now) / 60000;
      return deltaMinutes <= 10 && deltaMinutes >= -210;
    });
  }

  function standingsHtml(entries,id,liveEvents,quick=false){
      const zones = leagueStandingZones(entries,id);
      const legendItems = [
        ["last16","Ottavi · 1–8"],
        ["playoff","Playoff · 9–24"],
        ["out","Eliminazione · 25–36"],
        ["champions","Champions"],
        ["europa","Europa League"],
        ["conference","Conference League"],
        ["survival","Spareggio salvezza"],
        ["relegation","Retrocessione"]
      ].filter(([key])=>[...zones.values()].includes(`zone-${key}`));
      const legend = legendItems.length ? `<div class="stand-legend">${legendItems.map(([key,label])=>
        `<span class="legend-item"><span class="legend-dot ${key}"></span>${label}</span>`).join("")}</div>` : "";

      const finals = id===leagueId ? pendingStandingFinals : new Map();
      const isLiveProjection = liveEvents.length > 0;

      let rows = normalizedStandingRows(entries);

      rows = applyLiveResultsToStandings(rows,liveEvents,finals);
      const projected = isLiveProjection || finals.size > 0;
      if(!projected){
        rows.sort((a,b)=>
          a.baseRank - b.baseRank ||
          b.pts - a.pts
        );

        rows.forEach((row,index)=>{
          row.liveRank = row.baseRank || index + 1;
        });
      }

      let html = `<div class="table-card stats-table">
        <div class="stand-head">
          <div>#</div><div>Squadra</div><div>PG</div><div>V</div><div>N</div><div>P</div><div>DR</div><div>PT</div>
        </div>`;

      rows.forEach((row,index)=>{
        const team = row.team || {};
        const logo = teamLogo({team,id:row.id});
        const pos = projected
          ? index + 1
          : (row.baseRank || index + 1);

        const gdText =
          Number(row.gd) > 0
            ? `+${row.gd}`
            : String(row.gd);

        const zone = zones.get(pos) || "";
        const liveClass = row.isLive ? "live-team" : "";

        html += `<div class="stand-row ${zone} ${liveClass}">
          <div class="pos">${esc(pos)}</div>
          <button
            class="club team-open"
            type="button"
            ${quick ? "disabled" : "data-team-open"}
            data-team-id="${esc(row.id)}"
            data-team-name="${esc(team.shortDisplayName||team.displayName||team.name||"—")}"
            data-team-logo="${esc(logo)}"
            aria-label="${quick ? "" : "Apri scheda "}${esc(team.shortDisplayName||team.displayName||team.name||"—")}"
          >
            ${logo?`<img class="${clubCrestClass(team.shortDisplayName||team.displayName||team.name,row.id).trim()}" data-club="${esc(team.shortDisplayName||team.displayName||team.name)}" src="${esc(logo)}" alt="" loading="lazy">`:""}
            <span>${esc(team.shortDisplayName||team.displayName||team.name||"—")}</span>
          </button>
          <div class="num">${esc(row.gp)}</div>
          <div class="num">${esc(row.w)}</div>
          <div class="num">${esc(row.d)}</div>
          <div class="num">${esc(row.l)}</div>
          <div class="num">${esc(gdText)}</div>
          <div class="num pts">${esc(row.pts)}</div>
        </div>`;
      });

      html += `${legend}</div>`;

      return html;
  }

  function bracketHtml(id,events){
    const sorted = [...events].sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
    const current = sorted.find(ev=>stateOf(ev)==="live") || sorted.find(ev=>stateOf(ev)==="pre") || sorted.at(-1);
    return cups.stages[id].map(stage=>{
      const matches = events.filter(ev=>cups.stage(ev)===stage).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
      const rows = matches.map(ev=>{
        const players = ev.competitions?.[0]?.competitors || [];
        const home = players.find(c=>c.homeAway==="home"), away = players.find(c=>c.homeAway==="away");
        if(!home || !away) return "";
        const club = c=>({id:c.team?.id,name:teamName(c),logo:teamLogo(c)});
        return miniMatch(club(home),club(away),{date:ev.date,h:home.score,a:away.score,
          ...cupResult(ev,events),live:stateOf(ev)==="live" ? ev.status?.displayClock || "LIVE" : "",
          leg:({1:"Andata",2:"Ritorno"})[ev.competitions[0].leg?.value ?? ev.competitions[0].leg],
          kickoff:stateOf(ev)==="pre" ? ev.competitions[0].timeValid===false ? "TBD" : timeLabel(ev.date) : ""});
      }).join("");
      return `<details class="cup-stage" ${stage===cups.stage(current) || matches.some(ev=>stateOf(ev)==="live") ? "open" : ""}><summary>${cups.labels[stage]}</summary>
        ${rows || "<p>In attesa del calendario</p>"}</details>`;
    }).join("");
  }

  async function renderStandings(options={}){
    if(cups.stages[leagueId]){
      clearError();
      content.innerHTML = wrapStatsHtml(bracketHtml(leagueId,allEvents));
      return;
    }
    const {skipRoundRefresh=false} = options;

    clearError();

    if(!skipRoundRefresh){
      loading("Carico la classifica…");
    }

    try{
      // When the user opens CLASSIFICA, first refresh the current round.
      // This gives the projection the freshest live score available.
      if(!skipRoundRefresh && rounds[currentRound]?.length){
        await refreshRoundFromEspn(currentRound).catch(()=>{});
      }

      const entries = await officialStandingEntries();
      const liveEvents = liveLeagueEvents();
      const isLiveProjection = liveEvents.length > 0;
      const html = standingsHtml(entries,leagueId,liveEvents);

      if(activeTab !== "stats" || activeStatsTab !== "standings") return;

      content.innerHTML = wrapStatsHtml(html,{live:isLiveProjection});
      setupTeamLinks();
      setUpdated(new Date(standingsBaseFetchedAt));
    }catch(e){
      if(activeTab !== "stats" || activeStatsTab !== "standings") return;

      content.innerHTML = wrapStatsHtml(`<div class="message">Non riesco a caricare la classifica in questo momento.</div>`);
      showError("Errore nel collegamento ai dati della classifica.");
    }
  }

  function teamCompetitorId(comp){
    return String(comp?.id || comp?.team?.id || "");
  }

  function teamCompetitorForEvent(ev,teamId,teamNameText=""){
    const competitors = ev?.competitions?.[0]?.competitors || [];
    const wantedId = String(teamId || "");

    if(wantedId){
      const byId = competitors.find(
        c=>teamCompetitorId(c) === wantedId
      );
      if(byId) return byId;
    }

    const wantedName = normalizedTeamText(teamNameText);
    if(wantedName){
      return competitors.find(c=>{
        const names = [
          c?.team?.shortDisplayName,
          c?.team?.displayName,
          c?.team?.name,
          c?.team?.abbreviation
        ]
          .filter(Boolean)
          .map(normalizedTeamText);

        return names.includes(wantedName);
      }) || null;
    }

    return null;
  }

  function teamEventInfo(ev,teamId,teamNameText=""){
    const competitors = ev?.competitions?.[0]?.competitors || [];
    const mine = teamCompetitorForEvent(ev,teamId,teamNameText);
    if(!mine) return null;

    const opponent = competitors.find(c=>c !== mine) || null;
    if(!opponent) return null;

    const mineScore = competitorScoreNumber(mine,null);
    const opponentScore = competitorScoreNumber(opponent,null);
    const state = stateOf(ev);

    let result = "";
    if(state === "done" && mineScore != null && opponentScore != null &&
      !/^STATUS_(CANCELED|CANCELLED|ABANDONED|POSTPONED|SUSPENDED)$/.test(ev.status?.type?.name || "")){
      result =
        mineScore > opponentScore
          ? "V"
          : mineScore < opponentScore
            ? "P"
            : "N";
    }

    return {
      ev,
      mine,
      opponent,
      state,
      result,
      mineScore,
      opponentScore
    };
  }

  function teamEventsFor(teamId,teamNameText=""){
    return allEvents
      .map(ev=>teamEventInfo(ev,teamId,teamNameText))
      .filter(Boolean)
      .sort((a,b)=>new Date(a.ev.date)-new Date(b.ev.date));
  }

  function teamFormHtml(teamEvents){
    const lastFive = teamEvents
      .filter(x=>x.result)
      .slice(-5);

    if(!lastFive.length){
      return `<div class="team-form-empty">Nessun risultato disponibile.</div>`;
    }

    return `<div class="team-form" aria-label="Forma ultime cinque partite">
      ${lastFive.map(x=>{
        const cls =
          x.result === "V"
            ? "win"
            : x.result === "P"
              ? "loss"
              : "draw";

        const label =
          x.result === "V"
            ? "Vittoria"
            : x.result === "P"
              ? "Sconfitta"
              : "Pareggio";

        return `<span
          class="team-form-pill ${cls}"
          title="${label}"
          aria-label="${label}"
        >${x.result}</span>`;
      }).join("")}
    </div>`;
  }

  function teamScheduleHtml(matches,upcoming){
    if(!matches.length) return '<div class="team-form-empty">Nessuna partita disponibile.</div>';
    const club = c=>({id:teamCompetitorId(c),name:teamName(c),code:c.team?.abbreviation,logo:teamLogo(c)});
    return `<div class="team-schedule">${matches.map(item=>{
      const {ev,mine,opponent,mineScore,opponentScore} = item;
      const atHome = mine.homeAway==="home" || opponent.homeAway==="away";
      const parsed = Number.isFinite(Date.parse(ev.date));
      const knownTime = parsed && ev.competitions?.[0]?.timeValid !== false;
      return miniMatch(club(atHome ? mine : opponent),club(atHome ? opponent : mine),{
        fixtureId:ev.id,h:atHome ? mineScore : opponentScore,a:atHome ? opponentScore : mineScore,
        date:ev.date || ev.competitions?.[0]?.date,
        kickoff:upcoming ? (knownTime ? timeLabel(ev.date) : "TBD") : ""
      });
    }).join("")}</div>`;
  }

  function teamTopScorer(teamId,teamNameText=""){
    const totals = new Map();
    const wantedId = String(teamId || "");
    const wantedName = normalizedTeamText(teamNameText);

    for(const ev of allEvents){
      if(stateOf(ev) === "pre") continue;

      const details = ev?.competitions?.[0]?.details || [];

      for(const d of details){
        if(!d?.scoringPlay || d?.shootout || d?.ownGoal) continue;

        const raw = d.athletesInvolved || d.participants || [];
        const athletes = raw.map(x=>x?.athlete || x).filter(Boolean);
        const scorer = athletes[0];
        if(!scorer) continue;

        const scoreTeamId = String(
          d?.team?.id ||
          scorer?.team?.id ||
          ""
        );

        const scoreTeamName = normalizedTeamText(
          eventTeamName(ev,scoreTeamId)
        );

        const sameTeam =
          (wantedId && scoreTeamId === wantedId) ||
          (!wantedId && wantedName && scoreTeamName === wantedName);

        if(!sameTeam) continue;

        const id =
          scorer.id ||
          scorer.uid ||
          scorer.displayName ||
          scorer.fullName ||
          scorer.shortName;

        const name =
          scorer.displayName ||
          scorer.fullName ||
          scorer.shortName ||
          "—";

        const key = String(id || name);
        const row = totals.get(key) || {name,value:0};
        row.value += 1;
        totals.set(key,row);
      }
    }

    return [...totals.values()]
      .sort((a,b)=>
        b.value-a.value ||
        a.name.localeCompare(b.name,"it")
      )[0] || null;
  }

  async function teamStandingContext(teamId,teamNameText=""){
    const entries = await officialStandingEntries();
    if(!entries.length) return {row:null,position:null,isLive:false};

    const liveEvents = liveLeagueEvents();
    const isLive = liveEvents.length > 0;

    let rows = normalizedStandingRows(entries);

    rows = applyLiveResultsToStandings(rows,liveEvents);
    const projected = isLive || pendingStandingFinals.size > 0;
    if(!projected){
      rows.sort((a,b)=>
        a.baseRank-b.baseRank ||
        b.pts-a.pts
      );
    }

    const wantedId = String(teamId || "");
    const wantedName = normalizedTeamText(teamNameText);

    const index = rows.findIndex(row=>{
      if(wantedId && String(row.id) === wantedId) return true;

      const names = [
        row?.team?.shortDisplayName,
        row?.team?.displayName,
        row?.team?.name,
        row?.team?.abbreviation
      ]
        .filter(Boolean)
        .map(normalizedTeamText);

      return !!wantedName && names.includes(wantedName);
    });

    if(index < 0) return {row:null,position:null,isLive};

    const row = rows[index];

    return {
      row,
      position:projected ? index+1 : (row.baseRank || index+1),
      isLive
    };
  }

  function closeTeamSheet(){
    return appMotion.dismiss(teamSheet,finishTeamClose);
  }

  function finishTeamClose(){
    teamSheetRequestToken++;
    teamSheetBackdrop.hidden = true;

    const y = teamSheetScrollY || 0;

    document.body.classList.remove("team-sheet-open");
    document.body.style.top = "";
    document.body.style.position = "";
    document.body.style.width = "";
    document.body.style.left = "";
    document.body.style.right = "";

    window.scrollTo(0,y);
    syncModals();

    const opener = teamSheetOpener;
    teamSheetOpener = null;
    focusOpener(opener);
  }

  function focusTeamSheetTitle(){
    document.getElementById("teamSheetTitle")?.focus({preventScroll:true});
  }

  function teamSheetHeaderHtml(name,logo,meta=competition.name){
    logo = officialTeamLogo(logo,name);
    return `<div class="team-sheet-top">
      ${logo
        ? `<img class="team-sheet-logo${clubCrestClass(name)}" data-club="${esc(name)}" src="${esc(logo)}" alt="" loading="eager">`
        : `<span class="team-sheet-logo" aria-hidden="true"></span>`
      }

      <div>
        <div class="team-sheet-name" id="teamSheetTitle" tabindex="-1">${esc(name || "Squadra")}</div>
        <div class="team-sheet-meta">${esc(meta)}</div>
      </div>

      <button class="ui-icon ui-close team-sheet-close" id="teamSheetClose" type="button" aria-label="Chiudi scheda squadra">
        <i class="ph ph-x" aria-hidden="true"></i>
      </button>
    </div>`;
  }

  function bindTeamSheetClose(){
    document.getElementById("teamSheetClose")?.addEventListener(
      "click",
      closeTeamSheet
    );
  }

  async function openTeamSheet({id="",name="",logo=""}={}){
    const token = ++teamSheetRequestToken;

    teamSheetOpener = document.activeElement;

    teamSheetContent.innerHTML = `
      ${teamSheetHeaderHtml(name,logo)}
      <div class="team-sheet-loading">
        <div><div class="spinner"></div>Carico la squadra…</div>
      </div>
    `;

    teamSheetScrollY = window.scrollY || window.pageYOffset || 0;

    document.body.classList.add("team-sheet-open");
    document.body.style.top = `-${teamSheetScrollY}px`;
    document.body.style.position = "fixed";
    document.body.style.width = "100%";
    document.body.style.left = "0";
    document.body.style.right = "0";

    teamSheetBackdrop.hidden = false;
    syncModals();
    teamSheet.scrollTop = 0;
    bindTeamSheetClose();
    focusTeamSheetTitle();

    try{
      // Full-season data is loaded only when the user explicitly opens
      // a team sheet. Startup stays lightweight.
      await ensureSeasonCalendar().catch(()=>{});
      const standing = await teamStandingContext(id,name).catch(()=>({}));

      if(token !== teamSheetRequestToken) return;

      const row = standing.row;
      const team = row?.team || {};
      const resolvedName =
        team?.displayName ||
        team?.shortDisplayName ||
        team?.name ||
        name ||
        "Squadra";

      const resolvedLogo = officialTeamLogo(
        team?.logos?.[0]?.href ||
        team?.logo ||
        logo ||
        leaderTeamLogo(resolvedName),
        resolvedName
      );

      const teamEvents = teamEventsFor(
        row?.id || id,
        resolvedName
      );

      const completed = teamEvents.filter(x=>x.result).slice(-5).reverse();
      const upcoming = teamEvents.filter(x=>
        x.state === "pre" && Date.parse(x.ev.date) >= Date.now() &&
        !/^STATUS_(POSTPONED|CANCELED|CANCELLED|ABANDONED|SUSPENDED)$/.test(x.ev.status?.type?.name || "")
      ).slice(0,5);

      const scorer = teamTopScorer(
        row?.id || id,
        resolvedName
      );

      const gd = row
        ? (Number(row.gd) > 0 ? `+${row.gd}` : String(row.gd))
        : "—";

      const position = standing.position
        ? `${standing.position}°`
        : "—";

      const liveMeta = standing.isLive
        ? `${competition.name} · Classifica LIVE`
        : competition.name;

      teamSheetContent.innerHTML = `
        ${teamSheetHeaderHtml(resolvedName,resolvedLogo,liveMeta)}

        <div class="team-sheet-stats">
          <div class="team-sheet-stat">
            <div class="team-sheet-stat-label">Pos.</div>
            <div class="team-sheet-stat-value">${esc(position)}</div>
          </div>
          <div class="team-sheet-stat">
            <div class="team-sheet-stat-label">PT</div>
            <div class="team-sheet-stat-value">${esc(row?.pts ?? "—")}</div>
          </div>
          <div class="team-sheet-stat">
            <div class="team-sheet-stat-label">PG</div>
            <div class="team-sheet-stat-value">${esc(row?.gp ?? "—")}</div>
          </div>
          <div class="team-sheet-stat">
            <div class="team-sheet-stat-label">DR</div>
            <div class="team-sheet-stat-value">${esc(gd)}</div>
          </div>
        </div>

        <div class="team-record">
          <span>Vittorie <strong>${esc(row?.w ?? "—")}</strong></span>
          <span>Pareggi <strong>${esc(row?.d ?? "—")}</strong></span>
          <span>Sconfitte <strong>${esc(row?.l ?? "—")}</strong></span>
        </div>

        <div class="team-sheet-section">
          <div class="team-sheet-section-title">Forma ultime 5</div>
          ${teamFormHtml(teamEvents)}
        </div>

        <div class="team-sheet-section">
          <h3 class="team-sheet-section-title">Gol</h3>
          <div class="team-record team-goals">
            <span>Fatti <strong>${esc(row?.gf ?? "—")}</strong></span>
            <span>Subiti <strong>${esc(row?.ga ?? "—")}</strong></span>
          </div>
        </div>

        <div class="team-sheet-section">
          <h3 class="team-sheet-section-title">Ultimi risultati</h3>
          ${teamScheduleHtml(completed,false)}
        </div>

        <div class="team-sheet-section">
          <h3 class="team-sheet-section-title">Prossime partite</h3>
          ${teamScheduleHtml(upcoming,true)}
        </div>

        <div class="team-sheet-section">
          <div class="team-sheet-section-title">Miglior marcatore</div>
          ${scorer
            ? `<div class="team-top-scorer">
                <div class="team-top-scorer-name">${esc(scorer.name)}</div>
                <div class="team-top-scorer-value">${esc(scorer.value)}</div>
              </div>`
            : `<div class="team-form-empty">Dato non disponibile.</div>`
          }
        </div>
      `;

      teamSheetContent.querySelectorAll("[data-team-fixture]").forEach(button=>{
        button.addEventListener("click",()=>{
          closeTeamSheet().then(()=>openMatchPage(button.dataset.teamFixture));
        });
      });
      bindTeamSheetClose();
      focusTeamSheetTitle();
    }catch(_){
      if(token !== teamSheetRequestToken) return;

      teamSheetContent.innerHTML = `
        ${teamSheetHeaderHtml(name,logo)}
        <div class="message">Scheda squadra non disponibile in questo momento.</div>
      `;

      focusTeamSheetTitle();
      bindTeamSheetClose();
    }
  }

  function setupTeamLinks(){
    content.querySelectorAll("[data-team-open]").forEach(btn=>{
      btn.addEventListener("click",event=>{
        event.stopPropagation();

        openTeamSheet({
          id:String(btn.dataset.teamId || ""),
          name:String(btn.dataset.teamName || ""),
          logo:String(btn.dataset.teamLogo || "")
        });
      });
    });
  }

  function setupTeamSheet(){
    teamSheetBackdrop?.addEventListener("click",event=>{
      if(event.target === teamSheetBackdrop){
        closeTeamSheet();
      }
    });

    teamSheet?.addEventListener("click",event=>{
      event.stopPropagation();
    });

    document.addEventListener("keydown",event=>{
      if(event.key === "Escape" && !teamSheetBackdrop.hidden){
        closeTeamSheet();
      }
    });
  }

  function eventTeamName(ev, teamId){
    const competitors = ev?.competitions?.[0]?.competitors || [];
    const c = competitors.find(x => String(x?.id) === String(teamId));
    return c ? teamName(c) : "—";
  }

  function leaderTeamLogo(team,events=allEvents){
    if(/\batalanta\b/i.test(String(team||""))) return ATALANTA_2026_LOGO;
    const wanted = normalizedTeamText(team);
    if(!wanted || wanted === "—") return "";

    for(const ev of events){
      const competitors = ev?.competitions?.[0]?.competitors || [];

      for(const competitor of competitors){
        const names = [
          competitor?.team?.shortDisplayName,
          competitor?.team?.displayName,
          competitor?.team?.name,
          competitor?.team?.abbreviation
        ]
          .filter(Boolean)
          .map(normalizedTeamText);

        if(names.includes(wanted)){
          return teamLogo(competitor);
        }
      }
    }

    return "";
  }

  function missingGoals(ev){
    const c=ev.competitions?.[0];
    if(!c || stateOf(ev)==="pre") return false;
    const total=c.competitors.reduce((n,t)=>n+competitorScoreNumber(t),0);
    return total>(c.details || []).filter(d=>d.scoringPlay && !d.shootout &&
      (d.ownGoal || d.athletesInvolved?.length || d.participants?.length)).length;
  }
  const partialGoals="Marcatori parziali · Mancano alcuni tabellini.";
  async function completeGoals(events,id,current){
    await mapConcurrent(events.filter(missingGoals),2,async ev=>{
      if(!current()) return;
      try{
        const data=await getJson(`${SITE_ROOT}/${id}/summary?event=${encodeURIComponent(ev.id)}`);
        const details=data.header?.competitions?.[0]?.details;
        if(details && !missingGoals({...ev,competitions:[{...ev.competitions[0],details}]})){
          ev.competitions[0].details=details;
          if(id===leagueId && stateOf(ev)==="done"){
            const cache=loadAssistCache();
            cache[ev.id]={assists:assistsFromSummary(data,ev),checked:Date.now()};
            saveAssistCache(cache);
          }
        }
      }catch{}
    });
    return events.some(missingGoals);
  }

  function seasonScorerRows(events=allEvents){
    const totals = new Map();

    for(const ev of events){
      if(stateOf(ev) === "pre") continue;

      const details = ev?.competitions?.[0]?.details || [];
      for(const d of details){
        if(!d?.scoringPlay || d?.shootout || d?.ownGoal) continue;

        const raw = d.athletesInvolved || d.participants || [];
        const athletes = raw.map(x => x?.athlete || x).filter(Boolean);
        const scorer = athletes[0];
        if(!scorer) continue;

        const playerId = scorer.id || scorer.uid || scorer.displayName || scorer.fullName;
        const name = scorer.displayName || scorer.fullName || scorer.shortName || "—";
        const teamId = d?.team?.id || scorer?.team?.id || "";
        const team = eventTeamName(ev, teamId);
        const key = String(playerId);

        const row = totals.get(key) || {id:String(scorer.id||""),name, team, value:0};
        row.name = name;
        if(team && team !== "—") row.team = team;
        row.value += 1;
        totals.set(key,row);
      }
    }

    return [...totals.values()]
      .sort((a,b)=>b.value-a.value || a.name.localeCompare(b.name,"it"))
      .slice(0,leaderLimit)
      .map((r,i)=>({rank:i+1,...r}));
  }

  function assistStorageKey(){
    const scope = leagueId === defaultLeague ? "" : `${leagueId}-`;
    return `serie-a-live-assists-v3-${scope}${seasonYear}`;
  }

  function loadAssistCache(){
    try{
      const raw = localStorage.getItem(assistStorageKey());
      const obj = raw ? JSON.parse(raw) : {};
      return obj && typeof obj === "object" ? obj : {};
    }catch{
      return {};
    }
  }

  function saveAssistCache(cache){
    try{
      localStorage.setItem(assistStorageKey(), JSON.stringify(cache));
    }catch(_){}
  }

  function assistsFromSummary(summary, ev){
    const details = summary?.header?.competitions?.[0]?.details || [];
    const result = [];
    for(const detail of details){
      if(!detail.scoringPlay || detail.shootout || detail.penaltyKick || detail.ownGoal) continue;
      const raw = detail?.participants || detail?.athletesInvolved || [];
      const athletes = raw.map(x => x?.athlete || x).filter(Boolean);
      const assister = athletes?.[1];
      if(!assister) continue;

      const playerId = assister.id || assister.uid || assister.displayName || assister.fullName;
      const name = assister.displayName || assister.fullName || assister.shortName || "";
      const teamId = detail?.team?.id || assister?.team?.id || "";
      const team = eventTeamName(ev, teamId);

      result.push({id:String(playerId), name, team});
    }

    return result;
  }

  async function assistRows(token,progress){
    const cache = loadAssistCache();
    const live = {};
    let incomplete = false;
    const started = allEvents
      .filter(ev => stateOf(ev) !== "pre")
      .sort((a,b)=>new Date(a.date)-new Date(b.date));

    const toFetch = started.filter(ev => {
      if(stateOf(ev) === "live") return true;
      const teams = ev.competitions?.[0]?.competitors;
      if(teams?.length===2 && teams.every(t=>competitorScoreNumber(t,null)===0)){
        delete cache[ev.id];
        return false;
      }
      const record = cache[ev.id];
      if(!Array.isArray(record?.assists)) return true;
      // Recent match reports can still receive an assist after the final whistle.
      return Date.now()-Date.parse(ev.date) < 48*3600000 && Date.now()-record.checked > 10*60000;
    });

    const total = toFetch.length;
    const current = ()=>token===leadersRenderToken && activeTab==="stats" && activeStatsTab==="assists";
    let done = 0;
    if(total) progress(0,total);
    const worker = async () => {
      while(toFetch.length && current()){
        const ev = toFetch.shift();
        try{
          // Read the report without retaining a full season of summaries in memory.
          const summary = await getJson(`${SITE}/summary?event=${encodeURIComponent(ev.id)}`);
          if(!summary.header?.competitions?.length) throw new Error("Tabellino incompleto");
          const list = assistsFromSummary(summary, ev);
          const report = summary.header.competitions[0];
          const hasGoals = report.competitors?.some(team=>competitorScoreNumber(team,0)>0);
          if(stateOf(ev) === "done" && hasGoals && !report.details?.some(event=>event.scoringPlay)){
            throw new Error("Marcatori non ancora disponibili");
          }
          if(stateOf(ev) === "done"){
            if(missingGoals({...ev,competitions:[{...ev.competitions[0],details:report.details}]})) throw new Error("Gol incompleti");
            if(missingGoals(ev)) ev.competitions[0].details=report.details;
            cache[ev.id] = {assists:list,checked:Date.now()};
          }
          else live[ev.id] = list;
        }catch{
          incomplete = true;
        }
        done++;
        if(!current()) return;
        if(done%20===0) saveAssistCache(cache);
        if(done<total) progress(done,total);
      }
    };

    const concurrency = Math.min(2, Math.max(1, toFetch.length));
    await Promise.all(Array.from({length:concurrency}, worker));
    if(!current()) return null;
    saveAssistCache(cache);

    const totals = new Map();
    for(const ev of started){
      const list = live[ev.id] || cache[ev.id]?.assists || [];
      for(const a of list){
        const key = a.id || `${a.name}|${a.team}`;
        const row = totals.get(key) || {id:String(a.id||""),name:a.name, team:a.team, value:0};
        row.value += 1;
        totals.set(key,row);
      }
    }

    const rows = [...totals.values()]
      .sort((a,b)=>b.value-a.value || a.name.localeCompare(b.name,"it"))
      .slice(0,leaderLimit)
      .map((r,i)=>({rank:i+1,...r}));
    return {rows,incomplete};
  }

  function leadersHtml(rows){
      let html = '<div class="table-card stats-table">';
      rows.forEach(r=>{
        const logo = r.logo ?? leaderTeamLogo(r.team);

        html += `<div class="leader-row">
          <div class="rank">${r.rank}</div>
          <div class="player">
            ${logo
              ? `<img class="player-logo${clubCrestClass(r.team)}" data-club="${esc(r.team)}" src="${esc(logo)}" alt="" loading="lazy">`
              : `<span class="player-logo" aria-hidden="true"></span>`
            }
            <div class="player-name">${esc(r.name)}</div>
          </div>
          <div class="leader-value">${esc(r.value)}</div>
        </div>`;
      });
      html += `</div>`;
      return html;
  }

  async function renderLeaders(type){
    clearError();
    const token = ++leadersRenderToken;
    const current = ()=>token===leadersRenderToken && activeTab==="stats" && activeStatsTab===type;
    const goals = type==="scorers";
    const key = `calcio-top:${leagueId}:${seasonYear}:${type}`;
    let saved = [];
    try{
      const data = JSON.parse(localStorage.getItem(key));
      if(Array.isArray(data) && data.every(r=>r && Number.isInteger(r.rank))) saved = data.slice(0,leaderLimit);
    }catch{}
    const preview = saved.length ? leadersHtml(saved) : skeletonTableHtml(8);
    content.innerHTML = wrapStatsHtml(`<div class="stand-live-note" id="leaderProgress" role="status"></div>${preview}`);
    const status = document.getElementById("leaderProgress");
    const prefix = saved.length ? "Ultimi dati salvati · " : "";
    status.textContent = prefix+"Aggiornamento…";
    try{
      await ensureSeasonCalendar();
      if(!current()) return;
      let rows;
      if(goals){
        const partial=await completeGoals(allEvents,leagueId,current);
        if(!current()) return;
        if(partial){
          showError(partialGoals);
          const list=saved.length ? saved : seasonScorerRows();
          content.innerHTML=wrapStatsHtml((saved.length ? '<p class="today-notice">Ultima classifica salvata</p>' : "")+leadersHtml(list));
          return;
        }
        rows = scorersCache || seasonScorerRows();
        if(!liveLeagueEvents().length) scorersCache = rows;
      }else{
        const result = await assistRows(token,(done,total)=>{
          status.textContent = prefix+`Tabellini verificati: ${done}/${total}`;
        });
        if(!current() || !result) return;
        if(result.incomplete){
          if(saved.length) throw new Error("Dati parziali");
          showError("Classifica assist parziale. Alcuni tabellini sono temporaneamente indisponibili.");
        }
        rows = result.rows;
        if(result.incomplete && rows.length){
          content.innerHTML = wrapStatsHtml(leadersHtml(rows));
          return;
        }
      }
      if(!rows.length){
        content.innerHTML = wrapStatsHtml(`<div class="message">${goals ? "Nessun marcatore" : "Nessun assist"} disponibile al momento.</div>`);
        try{ localStorage.removeItem(key); }catch{}
        return;
      }
      const ranked = rows.map(r=>({...r,logo:leaderTeamLogo(r.team)}));
      try{ localStorage.setItem(key,JSON.stringify(ranked)); }catch{}
      content.innerHTML = wrapStatsHtml(leadersHtml(ranked));
    }catch{
      if(!current()) return;
      if(saved.length) status.textContent = "Ultimi dati salvati · Aggiornamento non disponibile";
      else content.innerHTML = wrapStatsHtml('<div class="message">Classifica non disponibile in questo momento.</div>');
    }
  }

  // La scheda di Oggi non modifica la competizione o la stagione dell'app.
  const quickStats = document.getElementById("quickStats");
  const quickBody = document.getElementById("quickBody");
  const quickLimit = 20;
  const quickCache = new Map();
  let quickRequest = 0;

  async function quickRows(id,tab,token){
    const read = url=>getJson(url,{trackCalendarDays:false});
    const bracket = tab==="standings" && cups.stages[id];
    if(tab==="standings" && !bracket){
      const data = await read(`https://site.api.espn.com/apis/v2/sports/soccer/${id}/standings`);
      return standingsEntriesFromPayload(data);
    }
    const top=async events=>{
      const partial=await completeGoals(events,id,()=>token===quickRequest && quickStats.open);
      const rows=seasonScorerRows(events).slice(0,quickLimit).map(row=>({...row,logo:leaderTeamLogo(row.team,events)}));
      rows.partial=partial;
      return rows;
    };
    if(id===leagueId && seasonCalendarLoaded) return bracket ? allEvents : top(allEvents);
    const site = `${SITE_ROOT}/${id}/scoreboard`;
    const board = await read(site);
    const season = board.leagues?.[0]?.season;
    const start = new Date(season?.startDate);
    const end = bracket ? Date.parse(season?.endDate) : Math.min(Date.now(),Date.parse(season?.endDate));
    if(!Number.isFinite(start.getTime()) || !Number.isFinite(end)) throw new Error();
    const months = [];
    start.setUTCDate(1);
    start.setUTCHours(0,0,0,0);
    while(start<=end && months.length<14){
      months.push(start.toISOString().slice(0,7).replace("-",""));
      start.setUTCMonth(start.getUTCMonth()+1);
    }
    const batches = await mapConcurrent(months,2,async month=>{
      if(token!==quickRequest || !quickStats.open) return [];
      const data = await monthBoard(site,month,read);
      if(!Array.isArray(data.events)) throw new Error();
      return data.events;
    });
    const events = new Map();
    for(const ev of batches.flat()){
      if(ev.id && cups.includes(id,ev) && Date.parse(ev.date)>=Date.parse(season.startDate) && Date.parse(ev.date)<=end &&
        (!ev.season?.year || !season.year || Number(ev.season.year)===Number(season.year))) events.set(ev.id,ev);
    }
    const fixtures = [...events.values()];
    if(bracket) return fixtures;
    return top(fixtures);
  }

  async function showQuickStats(id,tab){
    const token = ++quickRequest;
    const standings = tab==="standings";
    quickStats.dataset.league = id;
    quickStats.dataset.view = tab;
    document.getElementById("quickTitle").textContent = (standings ? tableTitle(id) : "Marcatori") + " · " + COMPETITIONS[id].name;
    quickBody.innerHTML = '<p class="message">Caricamento…</p>';
    quickBody.scrollTop = 0;
    if(!quickStats.open) quickStats.showModal();
    try{
      const key = id+":"+tab;
      const cached = quickCache.get(key);
      const rows = cached && cached.until>Date.now() ? cached.rows : await quickRows(id,tab,token);
      if(token!==quickRequest || !quickStats.open) return;
      if(!rows.length && !rows.partial) throw new Error();
      if(rows!==cached?.rows) quickCache.set(key,{rows,until:Date.now()+60000});
      if(standings && cups.stages[id]) quickBody.innerHTML = bracketHtml(id,rows);
      else if(standings){
        const live = [...todayEvents.values()].filter(ev=>todayEventLeagues.get(ev)===id &&
          stateOf(ev)==="live" && (!COMPETITIONS[id].cup || ev.season?.slug==="league-phase"));
        quickBody.innerHTML = (live.length ? '<div class="stand-live-note">Proiezione sui risultati delle partite in corso</div>' : "") +
          standingsHtml(rows,id,live,true);
      }else quickBody.innerHTML = (rows.partial ? `<p class="today-notice">${partialGoals}</p>` : "")+leadersHtml(rows);
    }catch{
      if(token===quickRequest) quickBody.innerHTML = '<p class="message">Dati non disponibili. <button type="button">Riprova</button></p>';
    }
  }

  function closeQuickStats(){
    return appMotion.dismiss(quickStats,()=>quickStats.close());
  }
  quickStats.addEventListener("cancel",event=>{event.preventDefault();closeQuickStats();});
  quickStats.addEventListener("click",event=>{
    const button = event.target.closest("button");
    if(event.target===quickStats || button?.id==="quickClose") return closeQuickStats();
    if(button) showQuickStats(quickStats.dataset.league,quickStats.dataset.view);
  });
  quickStats.addEventListener("close",()=>{ if(!quickStats.open) quickRequest++; });

  async function renderActive(){
    if(activeTab === "today") return renderToday();
    if(activeTab === "matches") return renderMatches();
    if(activeTab === "stats") return activeStatsTab === "standings" ? renderStandings() : renderLeaders(activeStatsTab);
    if(activeTab === "competitions") return renderCompetitions();
  }

content.addEventListener("click",e=>{
    const quick = e.target.closest("[data-quick]");
    if(quick) return showQuickStats(quick.dataset.league,quick.dataset.quick);
    if(activeTab==="today" && e.target.closest("#returnToday")) return moveToday(-todayOffset);
    const dayButton = e.target.closest("[data-today-step]");
    if(dayButton && activeTab === "today"){
      moveToday(Number(dayButton.dataset.todayStep));
      return;
    }
    const btn=e.target.closest("[data-stats-tab]");
    if(!btn || activeTab!=="stats")return;
    const next=btn.dataset.statsTab;
    if(!["standings","scorers","assists"].includes(next)||next===activeStatsTab)return;
    const order = ["standings","scorers","assists"];
    const direction = order.indexOf(next)-order.indexOf(activeStatsTab);
    activeStatsTab=next;
    renderActive();
    appMotion.enter(content,direction);
  });

document.querySelectorAll(".tab").forEach(btn=>{
    btn.addEventListener("click",()=>{
      const nextTab = btn.dataset.tab;
      if(nextTab === activeTab) return;

      // If the app stayed open across the start of a new matchday,
      // align "current round" before rendering the newly selected tab.
      syncCurrentRoundFromClock();

      document.querySelectorAll(".tab").forEach(tab=>{
        tab.classList.toggle("active",tab === btn);
        if(tab === btn) tab.setAttribute("aria-current","page");
        else tab.removeAttribute("aria-current");
      });
      const order = [...document.querySelectorAll(".tab")].map(tab=>tab.dataset.tab);
      const direction = order.indexOf(nextTab)-order.indexOf(activeTab);
      activeTab = nextTab;
      delete content.dataset.todayDay;
      delete content.dataset.matchesRound;
      renderBrand();
      renderActive();
      window.scrollTo({top:0,behavior:"instant"});
      appMotion.enter(content,direction);
    });
  });

  async function refreshRoundFromEspn(roundNumber){
    const evs = rounds[roundNumber] || [];
    if(!evs.length) return;

    const times = evs
      .map(e=>new Date(e.date))
      .filter(d=>!Number.isNaN(d.getTime()));

    if(!times.length) return;

    const min = new Date(Math.min(...times.map(d=>d.getTime())));
    const max = new Date(Math.max(...times.map(d=>d.getTime())));

    const stamp = Date.now();
    const dates = competition.matchdays?.season === seasonYear
      ? [...new Set(times.map(fmtDateKey))]
      : [`${fmtDateKey(min)}-${fmtDateKey(max)}`];
    const boards = (await mapConcurrent(dates,3,day=>
      getJson(`${SITE}/scoreboard?dates=${day}&_=${stamp}`).catch(()=>null)
    )).filter(Boolean);
    if(!boards.length) throw new Error("ESPN non disponibile");

    const fresh = new Map(boards.flatMap(board=>(board.events || []).map(e=>[String(e.id),e])));
    if(!evs.some(ev=>fresh.has(String(ev.id)))) throw new Error("Giornata non disponibile");
    const updatedRound = evs.map(e=>fresh.get(String(e.id)) || e)
      .sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));

    trackStandingFinals(new Map((rounds[roundNumber] || []).map(ev=>[String(ev.id),ev])),updatedRound);
    rounds[roundNumber] = updatedRound;

    const freshAll = new Map(allEvents.map(e=>[String(e.id),e]));
    for(const e of updatedRound){
      freshAll.set(String(e.id),e);
    }
    allEvents = [...freshAll.values()];
    if(fresh.size) {
      if(roundNumber === currentRound) roundFetchedAt = Date.now();
      scorersCache = null;
      setUpdated();
    }
  }

  async function manualRefresh(){
    if(refreshBtn.disabled) return;

    refreshBtn.disabled = true;
    refreshBtn.classList.add("refreshing");
    clearError();

    const wantedRound = selectedRound;
    const previousCurrent = currentRound;
    const wasFollowingCurrent =
      Number(wantedRound) === Number(previousCurrent);
    const roundsToRefresh = new Set([wantedRound,currentRound]);

    try{
      if(activeTab === "today"){
        await renderToday(true);
        if(matchPageSource === "today") await refreshOpenMatchPage();
        return;
      }

      // I tabellini e le statistiche devono essere riletti da ESPN.
      matchDetailsCache.clear();
      summaryCache.clear();
      cardPlaysCache.clear();
      invalidateStandings();
      scorersCache = null;
      leadersRenderToken++;

      if(competition.cup || !seasonLoaded) await requestSeasonLoad();
      else for(const roundNumber of roundsToRefresh){
        await refreshRoundFromEspn(roundNumber);
      }

      // Close only non-live details using the freshly updated ESPN status.
      // LIVE / halftime remain open and keep EVENTI/STATISTICHE/FORMAZIONI selection.
      resetMatchDetailsAfterRefresh();

      // Re-evaluate the matchday using today's Italian calendar date.
      syncCurrentRoundFromClock();

      // If the user was following the current matchday, move with it.
      // If they had manually browsed another round, preserve that choice.
      selectedRound = wasFollowingCurrent
        ? currentRound
        : (rounds[wantedRound] ? wantedRound : currentRound);

      await renderActive();
      if(matchPageOpenId) await refreshOpenMatchPage();
    }catch(e){
      showError("Aggiornamento non riuscito. Riprova tra poco.");
    }finally{
      refreshBtn.disabled = false;
      refreshBtn.classList.remove("refreshing");
    }
  }

  refreshBtn.addEventListener("click",manualRefresh);

  async function refreshCurrentRound(){
    if(document.hidden || navigator.onLine === false || roundRefreshInFlight || refreshBtn.disabled) return;
    roundRefreshInFlight = true;

    try{
      if(activeTab === "today"){
        await renderToday();
        if(matchPageSource === "today" && matchPageOpenId){
          const ev = findMatchEventById(String(matchPageOpenId),"today");
          if(ev && (stateOf(ev)==="live" || matchPageModel?.status !== stateOf(ev))){
            await refreshOpenMatchPage();
          }
        }
        return;
      }

      if(!seasonLoaded && ["matches","stats"].includes(activeTab)){
        await requestSeasonLoad();
        await renderActive();
        return;
      }
      const wasWatchingCurrentMatches =
        activeTab === "matches" && Number(selectedRound) === Number(currentRound);

      if(syncCurrentRoundFromClock() && wasWatchingCurrentMatches){
        await renderMatches();
      }

      const watchingMatches = activeTab === "matches" && selectedRound === currentRound;
      const watchingStandings = activeTab === "stats" && activeStatsTab === "standings";

      if(!watchingMatches && !watchingStandings) return;
      if(!rounds[currentRound]?.length) return;

      const hadLive = liveLeagueEvents().length > 0;
      if(!hadLive && !pendingStandingFinals.size && !roundIsNearKickoff(currentRound)){
        if(watchingStandings || Date.now()-roundFetchedAt < 15*60000) return;
      }

      const refreshedRound = currentRound;
      await refreshRoundFromEspn(refreshedRound);
      syncCurrentRoundFromClock();

      if(activeTab === "matches" && selectedRound === currentRound){
        for(const e of rounds[refreshedRound] || []){
          if(stateOf(e)!=="done"){
            matchDetailsCache.delete(e.id);
            summaryCache.delete(e.id);
            cardPlaysCache.delete(String(e.id));
          }
        }

        await renderMatches();

        if(matchPageOpenId){
          await refreshOpenMatchPage();
        }

        return;
      }

      if(activeTab === "stats" && activeStatsTab === "standings"){
        await renderStandings({skipRoundRefresh:true});
      }
    }catch{
      if(activeTab === "matches" || activeTab === "stats"){
        showError("Aggiornamento non disponibile. I dati potrebbero essere precedenti.");
      }
    }finally{
      roundRefreshInFlight = false;
    }
  }

  async function start(){
    try{
      setupRoundSwipe();
      setupThemeControl();
      setupCrests();
      setupMatchPage();
      setupTeamSheet();
      clearLegacyUiState();

      renderBrand();
      // Paint the last known round before awaiting ESPN. Deep links keep their own destination.
      if(!isMatchDeepLink && !requestedStats) showSavedResults(navigator.onLine!==false);
      await requestSeasonLoad();

      if(!isMatchDeepLink && activeTab==="matches" && ["standings","scorers"].includes(requestedStats)){
        activeStatsTab = requestedStats;
        document.querySelector('.tab[data-tab="stats"]').click();
      }else if(activeTab === "matches" || activeTab === "stats") await renderActive();

    }catch(e){
      showSeasonError();
    }
    try{
      const requestedMatch = new URL(window.location.href);
      const matchId = requestedMatch.searchParams.get("match");
      if(matchId && /^\d{1,20}$/.test(matchId)){
        if(!findMatchEventById(matchId)){
          const sm = await summaryFor({id:matchId});
          const header = sm.header;
          const c = header?.competitions?.[0];
          if(String(c?.id) !== matchId || !c?.competitors?.length) throw new Error();
          notificationFixture = {...header,id:matchId,date:c.date,status:c.status};
        }
        requestedMatch.searchParams.delete("match");
        window.history.replaceState(window.history.state,"",requestedMatch);
        await openMatchPage(matchId);
      }

    }catch(e){
      showError("La partita della notifica non è disponibile in questo momento.");
    }
    window.addEventListener("online",manualRefresh);
    window.addEventListener("offline",()=>showError("Offline · Risultati non aggiornati"));
    setInterval(refreshCurrentRound,REFRESH_MS);
    document.addEventListener("visibilitychange",()=>{
      if(!document.hidden) refreshCurrentRound();
    });
  }

  // Register even when push is unavailable. Reuse the same scope as push.js.
  if("serviceWorker" in navigator){
    (window.calcioRegistration ||= navigator.serviceWorker.register("./service-worker.js",{scope:"./"}))
      .then(registration=>{
        let checked = Date.now();
        document.addEventListener("visibilitychange",()=>{
          if(!document.hidden && navigator.onLine && Date.now()-checked >= 3600000){
            checked = Date.now();
            registration.update().catch(()=>{});
          }
        });
      }).catch(()=>{ /* Online mode remains available without persistent storage. */ });
  }
  start();
})();
