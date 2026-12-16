const assert = require("node:assert/strict");
const { chromium } = require("playwright");

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM || undefined});
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <article class="match match-card match-tint"><div class="match-main"><div class="team"><span class="team-crest"><img></span></div>
        <div class="scorebox"><div class="score">2–1</div><span class="status">90′</span></div></div></article>
      <div class="match-page-summary match-tint"><div class="match-page-team"><img></div><div class="match-page-scorebox">
        <div class="match-page-score">2–1</div><span class="match-page-status">90′</span></div></div>
      <button class="mini-match match-tint"><span class="mini-crest"><img class="ready"></span><span class="mini-center"><strong>2–1</strong></span></button>
      <div class="team-form"><span class="team-form-pill win">V</span></div>
      <div class="comparison"><details class="form-details"><summary><span>Borussia Mönchengladbach</span>
        <span class="recent-results">${'<span class="team-form-pill win">V</span>'.repeat(5)}</span><i>⌄</i>
      </summary></details></div>`);
    await page.addStyleTag({path:"style.css"});
    for(const width of [320,360,390,430,768]){
      await page.setViewportSize({width,height:844});
      for(const theme of ["theme-light","theme-dark"]){
        await page.evaluate(t=>document.documentElement.className=t,theme);
        const compare = async (selector,props)=>{
          const rows = await page.locator(selector).evaluateAll((els,keys)=>els.map(el=>
            keys.map(key=>getComputedStyle(el)[key])),props);
          assert(rows.length>1);
          for(const row of rows.slice(1)) assert.deepEqual(row,rows[0]);
        };
        const type = ["fontFamily","fontSize","fontWeight","lineHeight","letterSpacing"];
        await compare(".team-crest img,.match-page-team img,.mini-crest img",["width","height","objectFit"]);
        await compare(".score,.match-page-score,.mini-center strong",type);
        await compare(".team-form-pill",[...type,"width","height","borderRadius","backgroundColor"]);
        for(const state of ["is-live","result-home","result-away","result-neutral","is-scheduled"]){
          await page.evaluate(state=>{
            document.querySelectorAll(".match-tint").forEach(el=>{
              el.classList.remove("is-live","result-home","result-away","result-neutral","is-scheduled");
              el.classList.add(state);
            });
          },state);
          await compare(".match-tint",["backgroundImage","borderRadius","boxShadow"]);
        }
        for(const state of ["live","done"]){
          await page.evaluate(state=>document.querySelectorAll(".status,.match-page-status").forEach(el=>{
            el.classList.remove("live","done");
            el.classList.add(state);
          }),state);
          await compare(".status,.match-page-status",[...type,"padding","color","backgroundColor","height","borderRadius"]);
        }
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      }
    }
    console.log("OK: 5 larghezze, 2 temi");
  } finally { await browser.close(); }
})();
