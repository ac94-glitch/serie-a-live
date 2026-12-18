// Run from the repository root with Node and Playwright installed.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const { chromium } = require("playwright");

const mime = {js:"text/javascript", css:"text/css", html:"text/html", json:"application/json", png:"image/png"};
const server = http.createServer((req,res)=>{
  const path = new URL(req.url,"http://localhost").pathname;
  const file = path.slice("/serie-a-live/".length) || "index.html";
  if(!path.startsWith("/serie-a-live/") || !/^[\w.-]+\.\w+$/.test(file) || !fs.existsSync(file)){
    res.writeHead(404).end();
    return;
  }
  res.setHeader("Content-Type",mime[file.split(".").pop()] || "application/octet-stream");
  res.end(fs.readFileSync(file));
});

async function run(){
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM || undefined});
  try{
    const context = await browser.newContext({viewport:{width:390,height:844},hasTouch:true});
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror",error=>errors.push(error.message));
    const date = "2026-12-12T12:00:00Z";
    await page.clock.setFixedTime(new Date("2026-12-12T18:00:00Z"));
    const competitors = ["home","away"].map((homeAway,i)=>({
      id:String(i+1),homeAway,score:String(1-i),team:{displayName:i?"Ospiti":"Casa"}
    }));
    const match = {id:"42",date,status:{type:{state:"post",completed:true}},competitions:[{competitors}]};
    const league = {calendar:[date],season:{year:2026,startDate:"2026-08-01",endDate:"2027-06-01"}};
    let release;
    const slow = new Promise(resolve=>{release=resolve});
    await page.route("https://**/*",async route=>{
      const url = new URL(route.request().url());
      if(url.pathname.endsWith("/standings")){
        const entries = [{team:{id:"7",displayName:"Club prova"},stats:[{name:"points",value:27}]}];
        return route.fulfill({json:{standings:{entries}},headers:{"Access-Control-Allow-Origin":"*"}});
      }
      if(!url.pathname.endsWith("/scoreboard")) return route.abort();
      if(url.pathname.includes("fra.1")){
        await slow;
        return route.fulfill({status:404,headers:{"Access-Control-Allow-Origin":"*"}});
      }
      const day = url.searchParams.get("dates");
      const events = url.pathname.includes("ita.1") && (!day || day==="20261212") ? [match] : [];
      if(day==="202612" && url.pathname.includes("ger.1")){
        const details = Array.from({length:23},(_,i)=>({scoringPlay:true,team:{id:"1"},
          athletesInvolved:[{id:String(i+1),displayName:"Giocatore "+i}]}));
        events.push({...match,competitions:[{competitors,details}]});
      }
      if(day==="20261212" && url.pathname.includes("ger.1")){
        for(const hour of [21,18]) events.push({...match,id:String(hour),week:{number:14},
          date:`2026-12-12T${hour}:00:00Z`,status:{type:{state:"pre"}}});
      }
      await route.fulfill({json:{leagues:[league],events},headers:{"Access-Control-Allow-Origin":"*"}});
    });
    await page.addInitScript(()=>localStorage.setItem("calcio-ordine-competizioni",JSON.stringify(["ger.1","ita.1"])));
    await page.goto(origin+"/serie-a-live/");
    const score = page.locator(".match-card .score");
    assert.equal(await score.textContent(),"1–0");
    assert.match(await page.locator(".fixture-group h2").textContent(),/12 dicembre/);
    assert.equal(await page.locator(".fixture-group header small,.match-kickoff-date").count(),0);
    const headingSize = ()=>page.locator(".round-nav").evaluate(nav=>{
      const title = nav.querySelector(".page-title").getBoundingClientRect();
      const arrow = nav.querySelector(".round-btn").getBoundingClientRect();
      return [nav.offsetHeight,title.height,arrow.height,title.top-arrow.top];
    });
    const roundSize = await headingSize();
    assert.deepEqual(roundSize,[44,44,44,0]);
    await page.waitForFunction(()=>navigator.serviceWorker.controller);
    const checkClose = async (title,close)=>{
      assert.equal(await page.evaluate(()=>document.activeElement.id),title);
      assert.equal(await page.locator("#"+close+" .ph-x").count(),1);
      return page.locator("#"+close).evaluate(button=>{
        const style = getComputedStyle(button);
        return [style.width,style.height,style.backgroundColor,style.color,style.border,
          style.outlineStyle,getComputedStyle(button.firstElementChild).fontSize];
      });
    };
    // Sample the rendered position 100ms into each transition.
    const offsetAt100 = selector=>page.locator(selector).evaluate(el=>{
      const animation = el.getAnimations().find(a=>a.effect.getKeyframes().some(f=>f.transform));
      if(!animation) return null;
      animation.pause();
      animation.currentTime = 100;
      const matrix = new DOMMatrix(getComputedStyle(el).transform);
      animation.finish();
      return [matrix.m41,matrix.m42];
    });
    // Pause before crossing the browser boundary so a slow runner cannot miss the animation.
    const paused = await page.addStyleTag({content:".match-page-shell{animation-play-state:paused!important}"});
    await page.tap(".open-match");
    await page.waitForSelector("#matchPage[open]");
    const positions = await page.locator(".match-page-shell").evaluate(sheet=>{
      const dialog = sheet.closest("dialog");
      const animation = sheet.getAnimations()[0];
      animation.pause();
      const tops = [];
      for(const ms of [0,50,100,150,200,250,300,350,380]){
        animation.currentTime = ms;
        // Simulate the browser bringing the focused title into view.
        if(!ms) dialog.scrollTop = dialog.scrollHeight;
        tops.push(sheet.getBoundingClientRect().top);
      }
      animation.finish();
      tops.push(sheet.getBoundingClientRect().top);
      return tops;
    });
    await paused.evaluate(el=>el.remove());
    assert(positions[0]-positions.at(-1)>150);
    assert(positions.every((y,i)=>!i || y<=positions[i-1]+0.1),JSON.stringify(positions));
    assert.equal(await page.locator("#matchPage").evaluate(el=>el.scrollTop),0);
    const reference = await checkClose("matchPageTitle","matchPageClose");
    assert.equal(reference[5],"none");
    await page.tap("#matchPageClose");
    await page.waitForSelector("#matchPage",{state:"hidden"});
    // The basic report must be usable while the optional timeline is pending.
    let finishPlays;
    const slowPlays = new Promise(resolve=>{finishPlays=resolve});
    await page.route("**/plays?**",async route=>{
      await slowPlays;
      return route.fulfill({json:{items:[]},headers:{"Access-Control-Allow-Origin":"*"}});
    });
    let countSummary=0;
    await page.route("**/summary?**",route=>{
      countSummary++;
      return route.fulfill({json:{header:{competitions:[{competitors}]}},headers:{"Access-Control-Allow-Origin":"*"}});
    });
    await page.click(".open-match");
    await page.waitForSelector("#matchPage [data-detail-tab]");
    assert.equal(countSummary,1);
    finishPlays();
    await page.click("#matchPageClose");
    await page.waitForSelector("#matchPage",{state:"hidden"});
    await page.unroute("**/summary?**");
    await page.evaluate(()=>document.getElementById("appPushPanel").showModal());
    assert.deepEqual(await checkClose("appPushHeading","appPushClose"),reference);
    await page.tap("#appPushClose");
    await page.waitForSelector("#appPushPanel",{state:"hidden"});
    await page.locator("[data-team-open]").first().tap();
    await page.waitForSelector("#teamSheetClose");
    assert.deepEqual(await checkClose("teamSheetTitle","teamSheetClose"),reference);
    await page.tap("#teamSheetClose");
    await page.waitForSelector("#teamSheet",{state:"hidden"});
    await page.evaluate(()=>{
      const content = document.getElementById("content");
      content.animate = function(...args){
        delete this.animate;
        const animation = this.animate(...args);
        animation.pause();
        return animation;
      };
    });
    await page.click('[data-tab="today"]');
    await page.waitForSelector("#todayResults[aria-busy=true] .match-card");
    const pageOffset = await offsetAt100("#content");
    assert(pageOffset && pageOffset[0]<-25);
    console.log("Posizioni scheda",positions,"Spostamento pagina",pageOffset);
    release();
    await page.waitForSelector(".today-notice");
    assert.equal(await score.count(),1);
    assert.deepEqual(await page.locator(".fixture-group h2").allTextContents(),["Bundesliga","Serie A"]);
    assert.deepEqual(await page.locator(".fixture-group .match-card .ko").allTextContents(),["19:00","22:00"]);
    assert.equal(await page.locator(".fixture-group header small").first().textContent(),"14ª giornata");
    await page.setViewportSize({width:320,height:780});
    await page.tap("#themeBtn");
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert(await page.locator(".fixture-group header").first().evaluate(h=>
      h.lastElementChild.getBoundingClientRect().left-h.firstElementChild.getBoundingClientRect().right<16));
    await page.tap("#themeBtn");
    await page.setViewportSize({width:390,height:844});
    const nested = page.locator(".fixture-group").first().locator(".match-card");
    assert.equal(await nested.count(),2);
    assert(await nested.evaluateAll(cards=>cards.every(card=>{
      const css = getComputedStyle(card);
      return css.backgroundImage.includes("gradient") && parseFloat(css.borderRadius)>0 &&
        card.querySelectorAll(".team-crest").length===2 && card.querySelector(".scorebox .ko");
    })));
    assert.equal(await page.locator("#todayResults .match-competition").count(),0);
    const touch = await context.newCDPSession(page);
    async function swipe(x,y,dx,dy=0){
      const send = (type,t)=>touch.send("Input.dispatchTouchEvent",{type,
        touchPoints:type==="touchEnd" ? [] : [{x:x+t*dx,y:y+t*dy}]});
      await send("touchStart",0);
      for(let i=1;i<=5;i++) await send("touchMove",i/5);
      await send("touchEnd",1);
    }
    async function swipeFrom(selector,dx){
      const rect = await page.locator(selector).first().boundingBox();
      await swipe(rect.x+rect.width/2,rect.y+rect.height/2,dx);
    }
    const before = page.url();
    const standings = page.locator('[data-quick="standings"][data-league="ger.1"]');
    await standings.scrollIntoViewIfNeeded();
    const scroll = await page.evaluate(()=>scrollY);
    await standings.click();
    await page.waitForSelector("#quickStats[open] .stand-row");
    await swipe(260,220,-110);
    assert.equal(await page.locator(".today-heading time").textContent(),"Oggi - 12/12");
    assert.equal(await page.locator("#quickTitle").textContent(),"Classifica · Bundesliga");
    assert.equal(await page.locator("#quickBody .pts").textContent(),"27");
    assert.equal(await page.locator("#quickBody .stand-head > div").count(),8);
    assert.equal(await page.locator("#quickStats .ui-segments").count(),0);
    assert(await page.locator("#quickStats").evaluate(el=>el.offsetHeight===innerHeight));
    assert.deepEqual(await checkClose("quickTitle","quickClose"),reference);
    await page.keyboard.press("Tab");
    assert(await page.locator("#quickClose").evaluate(b=>b===document.activeElement && getComputedStyle(b).outlineStyle==="solid"));
    await page.click("#quickClose");
    await page.waitForSelector("#quickStats",{state:"hidden"});
    await page.click('[data-quick="scorers"][data-league="ger.1"]');
    await page.waitForSelector("#quickBody .leader-row");
    assert.equal(await page.locator("#quickBody .leader-row").count(),20);
    assert.equal(await page.locator("#quickBody .stand-row").count(),0);
    assert(await page.locator("#quickStats").evaluate(el=>el.offsetHeight===innerHeight));
    await page.click("#quickClose");
    await page.waitForSelector("#quickStats",{state:"hidden"});
    assert.equal(await page.evaluate(()=>scrollY),scroll);
    assert.equal(page.url(),before);
    assert.equal(await page.locator("#todayLeagueFilter").count(),0);
    assert(await page.locator("#todayLiveOnly").isHidden());
    await page.setViewportSize({width:320,height:780});
    for(const [step,title] of [[null,"Oggi - 12/12"],["next","Domani - 13/12"],["prev","Oggi - 12/12"],["prev","Ieri - 11/12"],["next","Oggi - 12/12"]]){
      if(step) await page.tap("#"+step+"Today");
      await page.waitForSelector("#todayResults:not([aria-busy])");
      assert.equal(await page.locator(".today-heading time").textContent(),title);
      assert.deepEqual(await headingSize(),roundSize);
      assert(await page.locator(".today-heading time").evaluate(el=>el.offsetWidth<=el.parentElement.clientWidth));
    }
    await page.setViewportSize({width:390,height:844});
    const checkDay = async label=>{
      await page.waitForSelector("#todayResults:not([aria-busy])");
      assert.equal(await page.locator(".today-heading time").textContent(),label);
      await page.evaluate(()=>Promise.all(document.querySelector("#content").getAnimations().map(a=>a.finished)));
      assert.equal(await page.locator("dialog[open]").count(),0);
    };
    await swipeFrom("#refreshBtn",-105);
    await checkDay("Domani - 13/12");
    await swipe(6,550,110);
    await checkDay("Oggi - 12/12");
    await swipeFrom(".open-match",95);
    await checkDay("Ieri - 11/12");
    await swipeFrom('[data-tab="stats"]',-110);
    await checkDay("Oggi - 12/12");
    await swipeFrom('[data-quick="standings"]',95);
    await checkDay("Ieri - 11/12");
    await swipeFrom("#nextToday",-95);
    await checkDay("Oggi - 12/12");
    await touch.detach();
    // Cold start with a slow scoreboard. The saved score must precede the response.
    let resume;
    const pending = new Promise(resolve=>{resume=resolve});
    const delayedBoard = async route=>{
      await pending;
      const updatedMatch = {...match,competitions:[{competitors:competitors.map((team,i)=>
        ({...team,score:i?"0":"2"}))}]};
      return route.fulfill({json:{leagues:[league],events:[updatedMatch]},headers:{"Access-Control-Allow-Origin":"*"}});
    };
    await page.route("**/ita.1/scoreboard?**",delayedBoard);
    await page.goto(origin+"/serie-a-live/");
    await page.locator("[data-saved-results]").waitFor();
    assert.equal(await score.textContent(),"1–0");
    assert(await page.locator(".open-match").isDisabled());
    resume();
    await page.waitForSelector(".open-match:enabled");
    assert.equal(await page.locator("[data-saved-results]").count(),0);
    assert.equal(await score.textContent(),"2–0");
    await page.unroute("**/ita.1/scoreboard?**",delayedBoard);
    await context.setOffline(true);
    await page.reload();
    await page.getByText(/Dati salvati il/).waitFor();
    assert.equal(await score.textContent(),"2–0");
    assert(await page.locator(".open-match").isDisabled());
    await context.setOffline(false);
    await page.waitForSelector(".open-match:enabled");
    // I comandi circolari condividono dimensioni e area di tocco.
    async function checkControls(){
      const sizes = await page.locator("button.ui-icon:visible").evaluateAll(items =>
        items.map(el=>[el.offsetWidth,el.offsetHeight,getComputedStyle(el).borderRadius]));
      assert(sizes.length>=2);
      for(const size of sizes) assert.deepEqual(size,[44,44,"50%"]);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    await checkControls();
    await page.tap('[data-tab="competitions"]');
    await page.tap("#editOrder");
    await page.locator("[data-move]").first().waitFor();
    await checkControls();
    await page.setViewportSize({width:320,height:780});
    await page.tap("#themeBtn");
    await checkControls();
    await page.tap("#editOrder");
    await page.tap('[data-tab="matches"]');
    await page.locator(".round-btn").first().waitFor();
    await checkControls();
    await page.tap('[data-tab="today"]');
    await page.locator('[data-quick="standings"]').first().click();
    await page.waitForSelector("#quickStats[open] .stand-row");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#quickStats",{state:"hidden"});
    assert(await page.locator('[data-tab="today"].active').count());
    // Il limite si applica dopo il conteggio: anche l'ultimo nome può essere primo.
    const details = Array.from({length:61},(_,i)=>{
      const id = i===60 ? 59 : i;
      return {scoringPlay:true,team:{id:"1"},athletesInvolved:[
        {id:"g"+id,displayName:"Gol "+id},{id:"a"+id,displayName:"Assist "+id}
      ]};
    });
    const reports = [];
    await page.route("**/ita.1/**",route=>{
      const url = new URL(route.request().url());
      const report = {competitors,details};
      if(url.pathname.endsWith("/summary")){
        reports.push(url.searchParams.get("event"));
        return route.fulfill({json:{header:{competitions:[report]}},headers:{"Access-Control-Allow-Origin":"*"}});
      }
      if(!url.pathname.endsWith("/scoreboard")) return route.fallback();
      const events = [{...match,competitions:[report]},
        {...match,id:"43",competitions:[{competitors:competitors.map(c=>({...c,score:"0"}))}]}];
      return route.fulfill({json:{leagues:[league],events},headers:{"Access-Control-Allow-Origin":"*"}});
    });
    await page.reload();
    await page.waitForSelector(".match-card");
    await page.click('[data-tab="stats"]');
    for(const tab of ["scorers","assists","scorers","assists"]){
      await page.click(`[data-stats-tab="${tab}"]`);
      await page.waitForSelector("#leaderProgress",{state:"detached"});
      const list = page.locator("#content .leader-row");
      await list.first().waitFor();
      assert.equal(await list.count(),50);
      assert.equal(await list.first().locator(".player-name").textContent(),tab==="scorers"?"Gol 59":"Assist 59");
    }
    assert.deepEqual(reports,["42"]);
    await page.route("**/ger.1/scoreboard?**",route=>route.fulfill({
      json:{leagues:[league],events:[{...match,id:"100",date:"2026-12-12T17:30:00Z",
        status:{displayClock:"30",type:{state:"in",name:"STATUS_IN_PROGRESS"}}}]},
      headers:{"Access-Control-Allow-Origin":"*"}
    }));
    await page.tap('[data-tab="today"]');
    await page.waitForSelector("#todayResults:not([aria-busy])");
    await page.tap("#todayLiveOnly");
    assert.equal(await page.locator("#todayResults .match-card").count(),1);
    assert.deepEqual(await headingSize(),roundSize);
    assert(await page.locator(".today-heading time").evaluate(el=>el.offsetWidth<=el.parentElement.clientWidth));
    await page.tap("#nextToday");
    await page.waitForSelector("#todayResults:not([aria-busy])");
    assert(await page.locator("#todayLiveOnly").isHidden());
    // Una partita finita non sposta un gruppo misto. L'ultima sposta tutto il gruppo.
    let finished = false;
    await page.route("**/ita.1/scoreboard?**",route=>route.fulfill({
      json:{leagues:[league],events:[{...match,id:"200",date:"2026-12-12T21:00:00Z",status:{type:{state:"pre"}}}]},
      headers:{"Access-Control-Allow-Origin":"*"}
    }));
    await page.route("**/ger.1/scoreboard?**",route=>route.fulfill({
      json:{leagues:[league],events:[match,{...match,id:"100",date:"2026-12-12T17:30:00Z",
        status:finished ? match.status : {displayClock:"30",type:{state:"in",name:"STATUS_IN_PROGRESS"}}}]},
      headers:{"Access-Control-Allow-Origin":"*"}
    }));
    await page.tap("#prevToday");
    await page.waitForSelector("#todayResults:not([aria-busy])");
    await page.tap("#refreshBtn");
    await page.waitForSelector('[data-match-id="200"]');
    const groups = page.locator("#todayResults .fixture-group");
    await page.evaluate(()=>{
      const animate = Element.prototype.animate;
      window.slides = [];
      Element.prototype.animate = function(frames,options){
        if(this.dataset.group) window.slides.push(this.dataset.group);
        return animate.call(this,frames,options);
      };
    });
    assert.deepEqual(await groups.locator("h2").allTextContents(),["Bundesliga","Serie A"]);
    assert.equal(await groups.first().locator(".match-card").count(),2);
    finished = true;
    await page.tap("#refreshBtn");
    await page.waitForSelector('.fixture-group[data-group="ger.1"][data-finished="true"]');
    assert.deepEqual(await groups.locator("h2").allTextContents(),["Serie A","Bundesliga"]);
    assert.equal(await groups.last().locator(".match-card.result-home").count(),2);
    assert(await page.evaluate(()=>window.slides.includes("ger.1")));
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.tap('[data-tab="competitions"]');
    assert.equal(await page.locator(".league-gear").count(),14);
    await page.locator(".competition-card img").evaluateAll(async images=>{
      if(images.length!==14) throw Error("Loghi competizioni mancanti");
      await Promise.all(images.map(image=>image.decode()));
    });
    const gear = page.locator('[data-push-league="ger.1"]');
    await gear.tap();
    assert(await page.isChecked("#showToday"));
    await page.uncheck("#showToday");
    await page.click("#appPushClose");
    await page.tap('[data-tab="today"]');
    await page.waitForSelector("#todayResults:not([aria-busy])");
    assert.equal(await page.locator('[data-quick][data-league="ger.1"]').count(),0);
    await page.tap('[data-tab="competitions"]');
    await gear.tap();
    assert(!await page.isChecked("#showToday"));
    await page.check("#showToday");
    await page.click("#appPushClose");
    assert.equal(await page.locator("#content").evaluate(el=>el.getAnimations().length),0);
    await page.tap('[data-tab="today"]');
    await page.locator("[data-quick]").first().tap();
    assert.equal(await page.locator("#quickStats").evaluate(el=>el.getAnimations().length),0);
    await page.evaluate(()=>document.getElementById("quickClose").click());
    assert(await page.locator("#quickStats").isHidden());
    await page.setViewportSize({width:320,height:780});
    await page.clock.setFixedTime(new Date("2026-12-17T09:00:00Z"));
    async function stepDate(step){
      await page.locator("#"+step+"Today").evaluate(b=>b.click());
      await page.waitForSelector("#todayResults:not([aria-busy])");
      const time = page.locator(".today-heading time");
      assert(await time.evaluate(el=>el.offsetWidth<=el.parentElement.clientWidth),await time.textContent());
      return time.textContent();
    }
    assert.equal(await stepDate("next"),"Domani - 18/12");
    assert.equal(await stepDate("return"),"Oggi - 17/12");
    assert.equal(await page.locator("#returnToday").count(),0);
    await stepDate("next");
    assert.equal(await stepDate("next"),"Sabato 19/12");
    for(let i=3;i<=7;i++) await stepDate("next");
    assert(await page.locator("#nextToday").isDisabled());
    assert.equal(await page.locator(".today-heading time").textContent(),"Giovedì 24/12");
    for(let i=0;i<14;i++) await stepDate("prev");
    assert(await page.locator("#prevToday").isDisabled());
    assert.equal(await page.locator(".today-heading time").textContent(),"Giovedì 10/12");
    await checkControls();
    assert.equal(await page.locator("#returnToday.round-current .ph-calendar-dot").count(),1);
    assert.equal(await stepDate("return"),"Oggi - 17/12");
    assert.equal(await page.locator("#returnToday").count(),0);
    const fa = await context.newPage();
    fa.on("pageerror",error=>errors.push(error.message));
    await fa.clock.setFixedTime(new Date("2026-12-12T18:00:00Z"));
    await fa.emulateMedia({reducedMotion:"reduce"});
    await fa.addInitScript(()=>{delete window.PushManager});
    let requests = 0;
    await fa.route("https://**/*",route=>{
      const url = new URL(route.request().url());
      if(!url.pathname.endsWith("/scoreboard")) return route.abort();
      const cup = url.pathname.includes("/eng.fa/");
      if(cup && url.searchParams.get("dates")?.length===8) requests++;
      const events = cup ? ["second-round","third-round"].map((slug,i)=>({
        ...match,id:String(80+i),season:{year:2026,slug},competitions:[{competitors:competitors.map((c,j)=>({...c,score:"1",shootoutScore:4-j}))}]
      })) : [];
      return route.fulfill({json:{leagues:[league],events},headers:{"Access-Control-Allow-Origin":"*"}});
    });
    await fa.goto(origin+"/serie-a-live/?league=eng.fa");
    await fa.waitForSelector('[data-match-id="81"]');
    assert.equal(await fa.textContent(".cup-note"),"Rig. 4–3");
    assert(await fa.isVisible(".match-card.result-home"));
    assert.equal(await fa.textContent(".round-center"),"Terzo turno");
    assert(await fa.isDisabled("#prevRound"));
    await fa.click('[data-tab="stats"]');
    assert(await fa.isVisible(".cup-stage[open] .mini-match"));
    assert.match(await fa.textContent(".cup-stage[open] .mini-match"),/Rig. 4–3/);
    assert.equal(await fa.locator(".cup-stage .mini-match").count(),1);
    await fa.click('[data-tab="today"]');
    await fa.waitForSelector("#todayResults:not([aria-busy])");
    assert.equal(await fa.locator("#todayResults .match-card").count(),1);
    await fa.click('[data-tab="competitions"]');
    await fa.click('[data-push-league="eng.fa"]');
    await fa.uncheck("#showToday");
    await fa.click("#appPushClose");
    await fa.reload();
    await fa.click('[data-tab="competitions"]');
    await fa.click('[data-push-league="eng.fa"]');
    assert(!await fa.isChecked("#showToday"));
    await fa.click("#appPushClose");
    requests = 0;
    await fa.click('[data-tab="today"]');
    await fa.waitForSelector("#todayResults:not([aria-busy])");
    assert.equal(requests,0);
    assert.equal(await fa.locator("#todayResults .match-card").count(),0);
    await fa.close();
    const settings = await context.newPage();
    await settings.addInitScript(()=>{
      const worker={pushManager:{getSubscription:async()=>null}};
      Object.defineProperty(navigator,"serviceWorker",{value:{register:async()=>worker,ready:Promise.resolve(worker)}});
      localStorage.removeItem("serie-a-live-push-token");
    });
    await settings.route("https://**/*",route=>{
      const path=new URL(route.request().url()).pathname;
      const json=path.endsWith("/standings") ? {standings:{entries:[
        {team:{id:"77",displayName:"Áquila"}},{team:{id:"78",displayName:"Bari"}}
      ]}} : path.endsWith("/vapid-key") ? {key:"AAAA"} : null;
      return json ? route.fulfill({json,headers:{"Access-Control-Allow-Origin":"*"}}) : route.abort();
    });
    await settings.goto(origin+"/serie-a-live/");
    await settings.click('[data-tab="competitions"]');
    await settings.click('[data-push-league="ger.1"]');
    await settings.click("#clubPicker summary");
    await settings.fill("#clubSearch","aquila");
    await settings.click("#clubList img");
    assert.equal(await settings.locator("#clubList button").count(),1);
    assert.equal(await settings.getAttribute('#clubList button[data-club="77"]',"aria-pressed"),"true");
    await settings.close();
    // Existing subscription, bundled status and a month's fixtures on first load.
    const returning=await context.newPage();
    await returning.clock.setFixedTime(new Date("2026-12-12T18:00:00Z"));
    await returning.addInitScript(()=>{
      const worker={pushManager:{getSubscription:async()=>({endpoint:"https://example.test/fixture"})}};
      Object.defineProperty(navigator,"serviceWorker",{value:{register:async()=>worker,ready:Promise.resolve(worker)}});
      Object.defineProperty(Notification,"permission",{value:"granted"});
      localStorage.setItem("serie-a-live-push-token","b".repeat(64));
    });
    const pushReads=[],calendarReads=[];
    await returning.route("https://**/*",route=>{
      const u=new URL(route.request().url());
      let json;
      if(u.hostname.endsWith(".workers.dev")){
        pushReads.push(u.pathname);
        json={subscribed:true,key:"AAAA",endpoint:"https://example.test/fixture",preferences:{leagues:["ita.1"],teams:[]}};
      }else if(u.pathname.endsWith("/scoreboard")){
        const day=u.searchParams.get("dates");
        calendarReads.push(day);
        const calendar=Array.from({length:8},(_,i)=>new Date(Date.UTC(2026,11,8+i,12)).toISOString());
        json={leagues:[{...league,calendar}],events:day ? calendar.map((date,i)=>({...match,date,id:String(i+1)})) : []};
      }else return route.abort();
      return route.fulfill({json,headers:{"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"X-Subscription-Token"}});
    });
    await returning.goto(origin+"/serie-a-live/?league=ita.1");
    await returning.waitForSelector("#appPushButton.is-active");
    await returning.waitForSelector(".match-card");
    assert.deepEqual(pushReads,["/matches/all"]);
    assert.deepEqual(calendarReads,[null,"202612"]);
    await returning.evaluate(()=>localStorage.removeItem("serie-a-live-push-token"));
    await returning.close();
    for(const cup of ["champions","europa","europa.conf"]){
      const weeks = cup==="europa.conf" ? 6 : 8;
      const uefa = await context.newPage();
      uefa.on("pageerror",error=>errors.push(error.message));
      await uefa.clock.setFixedTime(new Date("2026-12-17T09:00:00Z"));
      await uefa.emulateMedia({reducedMotion:"reduce"});
      const fixture = (id,date,slug,leg)=>({...match,id:String(id),date,season:{year:2026,slug},
        competitions:[{competitors,leg:leg && {value:leg}}]});
      let published = false;
      await uefa.route("https://**/*",route=>{
        const url = new URL(route.request().url());
        if(!url.pathname.endsWith("/scoreboard")) return route.abort();
        const events = Array.from({length:weeks},(_,i)=>fixture(i+1,
          new Date(Date.UTC(2026,8,1+i*7,18)).toISOString(),"league-phase"));
        if(published) events.push(fixture(9,"2027-02-16T18:00Z","knockout-round-playoffs",1),
          fixture(10,"2027-02-23T18:00Z","knockout-round-playoffs",2),
          fixture(17,"2027-05-29T18:00Z","final"));
        return route.fulfill({json:{leagues:[league],events},headers:{"Access-Control-Allow-Origin":"*"}});
      });
      await uefa.goto(origin+"/serie-a-live/?league=uefa."+cup);
      await uefa.waitForSelector("#nextRound");
      const title = uefa.locator(".round-center");
      assert.equal(await title.textContent(),"Giornata "+weeks);
      for(const label of ["Playoff","Ottavi","Quarti","Semifinali","Finale"]){
        for(const leg of label==="Finale" ? [""] : [" · Andata"," · Ritorno"]){
          await uefa.click("#nextRound");
          assert.equal(await title.textContent(),label+leg);
          assert.match(await uefa.locator("#content .message").textContent(),/attesa di sorteggio/);
        }
      }
      assert(await uefa.locator("#nextRound").isDisabled());
      await uefa.click("#todayBtn");
      assert.equal(await title.textContent(),"Giornata "+weeks);
      published = true;
      await uefa.reload();
      await uefa.waitForSelector("#nextRound");
      assert.equal(await title.textContent(),"Playoff · Andata");
      await uefa.waitForSelector('[data-match-id="9"]');
      await uefa.click("#nextRound");
      await uefa.waitForSelector('[data-match-id="10"]');
      assert.equal(await uefa.textContent(".cup-note"),"Tot. 2–0");
      assert.equal(await title.textContent(),"Playoff · Ritorno");
      await uefa.close();
    }
    assert.deepEqual(errors,[]);
    console.log("OK: risultati, caricamento progressivo, errore parziale, offline e riconnessione");
  }finally{ await browser.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>server.close());
