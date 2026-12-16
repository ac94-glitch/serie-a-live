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
    return {date:event.date || event.gameDate, home:String(home.team?.id ?? home.id),away:String(away.team?.id ?? away.id),h,a};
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
          meetings.set(event.id || game.date,game);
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
          opponentId:event.opponent?.id,code:event.opponent?.abbreviation,
          logo:event.opponent?.logo || event.opponent?.logos?.[0]?.href,
          opponent:event.opponent?.shortDisplayName || event.opponent?.displayName || "—"});
      }
      return latest([...games.values()]);
    });
    return {meetings:latest([...meetings.values()]),form};
  }

  return {history};
})();
