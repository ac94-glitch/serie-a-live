// Pure ESPN adapters shared by the match view and its fixture tests.
const MatchComparison = (() => {
  const score = raw => {
    const value = raw?.value ?? raw?.displayValue ?? raw;
    return /^\d+$/.test(String(value)) ? Number(value) : null;
  };

  function result(event){
    const teams = event.competitors || event.competitions?.[0]?.competitors || [];
    const home = teams.find(c=>c.homeAway==="home");
    const away = teams.find(c=>c.homeAway==="away");
    const status = event.statusType || event.status?.type || {};
    const h = score(home?.score), a = score(away?.score);
    if(!(status.completed || status.state==="post" || event.status==="post") ||
        /CANCEL|POSTPON|ABANDON/.test(status.name) || h===null || a===null) return null;
    return {date:event.date, home:String(home.team?.id ?? home.id),away:String(away.team?.id ?? away.id),h,a};
  }

  function history(summary,match,ids){
    const kickoff = Date.parse(match.date);
    const prior = e=>String(e.id)!==String(match.id) && Date.parse(e.date || e.gameDate)<kickoff;
    const latest = rows=>rows.sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)).slice(0,5);
    const meetings = new Map();
    for(const series of summary.seasonseries || []){
      for(const event of series.events || []){
        if(!prior(event)) continue;
        const game = result(event);
        if(game && ids.includes(game.home) && ids.includes(game.away) && game.home!==game.away)
          meetings.set(event.id || event.date,game);
      }
    }
    const form = ids.map(id=>{
      const games = new Map();
      const team = summary.lastFiveGames?.find(t=>String(t.team?.id)===id);
      for(const event of team?.events || []){
        if(!prior(event)) continue;
        const home = String(event.homeTeamId)===id;
        if(!home && String(event.awayTeamId)!==id) continue;
        const h = score(event.homeTeamScore), a = score(event.awayTeamScore);
        if(h===null || a===null) continue;
        const outcome = {W:"V",D:"N",L:"P"}[event.gameResult] ||
          (h===a ? "N" : (h>a)===home ? "V" : "P");
        games.set(event.id || event.gameDate,{date:event.gameDate || event.date,outcome,h,a,home,
          opponent:event.opponent?.shortDisplayName || event.opponent?.displayName || "—"});
      }
      return latest([...games.values()]);
    });
    return {meetings:latest([...meetings.values()]),form};
  }

  function currentRanks(summary,ids){
    for(const group of summary.standings?.groups || []){
      const entries = group.standings?.entries || [];
      const ranks = ids.map(id=>{
        const entry = entries.find(e=>String(e.team?.id ?? e.id)===id);
        return Number(entry?.stats?.find(s=>s.name==="rank")?.value);
      });
      if(ranks.every(n=>Number.isInteger(n) && n>0)) return ranks;
    }
    return null;
  }

  // Only league results already decided before kick-off. No alphabetic tie breaks.
  function priorRanks(events,match,ids,cup){
    const cutoff = Date.parse(match.date);
    const rows = new Map(), seen = new Set();
    for(const event of events){
      if(cup && event.season?.slug!=="league-phase") continue;
      if(String(event.id)===String(match.id) || seen.has(event.id) ||
         !(Date.parse(event.date)+90*60000<cutoff)) continue;
      const game = result(event);
      if(!game) continue;
      seen.add(event.id);
      for(const [id,gf,ga] of [[game.home,game.h,game.a],[game.away,game.a,game.h]]){
        const row = rows.get(id) || {pts:0,diff:0,gf:0};
        row.pts += gf>ga ? 3 : gf===ga ? 1 : 0;
        row.diff += gf-ga;
        row.gf += gf;
        rows.set(id,row);
      }
    }
    if(!ids.every(id=>rows.has(id))) return null;
    const compare = (a,b)=>b.pts-a.pts || b.diff-a.diff || b.gf-a.gf;
    const table = [...rows.values()].sort(compare);
    return ids.map(id=>1+table.findIndex(row=>compare(row,rows.get(id))===0));
  }
  return {history,currentRanks,priorRanks};
})();
