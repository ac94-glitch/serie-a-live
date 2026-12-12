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
    page.setDefaultTimeout(8000);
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
      if(!url.pathname.endsWith("/scoreboard")) return route.abort();
      if(url.pathname.includes("fra.1")){
        await slow;
        return route.fulfill({status:404,headers:{"Access-Control-Allow-Origin":"*"}});
      }
      const day = url.searchParams.get("dates");
      const events = url.pathname.includes("ita.1") && (!day || day==="20261212") ? [match] : [];
      await route.fulfill({json:{leagues:[league],events},headers:{"Access-Control-Allow-Origin":"*"}});
    });
    await page.goto(origin+"/serie-a-live/");
    const score = page.locator(".match-card .score");
    assert.equal(await score.textContent(),"1–0");
    await page.waitForFunction(()=>navigator.serviceWorker.controller);
    await page.click('[data-tab="today"]');
    await page.waitForSelector("#todayResults[aria-busy=true] .match-card");
    release();
    await page.waitForSelector(".today-notice");
    assert.equal(await score.count(),1);
    await context.setOffline(true);
    await page.reload();
    await page.getByText(/Dati salvati il/).waitFor();
    assert.equal(await score.textContent(),"1–0");
    assert(await page.locator(".open-match").isDisabled());
    await context.setOffline(false);
    await page.waitForSelector(".open-match:enabled");
    assert.deepEqual(errors,[]);
    console.log("OK: risultati, caricamento progressivo, errore parziale, offline e riconnessione");
  }finally{ await browser.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>server.close());
