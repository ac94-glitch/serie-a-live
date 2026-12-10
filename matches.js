const ESPN = "https://site.api.espn.com/apis/site/v2/sports/soccer";
export const LEAGUES = ["ita.1","eng.1","esp.1","ger.1","fra.1","uefa.champions","uefa.europa"];
export const DEFAULT_SCOPE = {leagues:["ita.1"], teams:[]};

export function follows(scope, match) {
  const league = match.league || "ita.1";
  return scope.leagues.includes(league) || scope.teams.some(team =>
    team.league === league && (team.id === match.homeId || team.id === match.awayId));
}

const MINUTE = 60_000;
const WAIT_AT_KICKOFF = 5 * MINUTE;
const KICKOFF_WINDOW = 45 * MINUTE;
const MAX_LIVE_WINDOW = 6 * 60 * MINUTE;

async function readFeed(league, path) {
  const response = await fetch(ESPN + "/" + league + path, { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error(`ESPN HTTP ${response.status}`);
  return response.json();
}

function scoreOf(competitor) {
  const value = competitor?.score?.value ?? competitor?.score;
  return value == null || value === "" || !/^\d+$/.test(String(value)) ? null : Number(value);
}

export function matchSnapshot(event, competition = event?.competitions?.[0], league = "ita.1") {
  const kickoff = Date.parse(competition?.date || event?.date);
  const home = competition?.competitors?.find(team => team.homeAway === "home");
  const away = competition?.competitors?.find(team => team.homeAway === "away");
  const status = (competition?.status || event?.status)?.type;
  if (!competition?.id || !home || !away || !status || !Number.isFinite(kickoff)) return null;

  const name = String(status.name);
  const stopped = /POSTPONED|CANCELED|CANCELLED|SUSPENDED|ABANDONED/.test(name);
  const finished = !stopped && (status.completed === true || status.state === "post");
  const state = stopped ? "stopped" : finished ? "done" : status.state === "in" && !name.includes("DELAYED") ? "live" : "pre";
  const goals = (competition.details || []).filter(event => event.scoringPlay && !event.shootout).map(event => {
    const athlete = (event.athletesInvolved || event.participants || [])[0];
    const player = athlete?.athlete || athlete;
    return {
      side: String(event.team?.id) === String(home.id ?? home.team?.id) ? "home" :
        String(event.team?.id) === String(away.id ?? away.team?.id) ? "away" : "",
      player: player?.shortName || player?.displayName || player?.fullName || "",
      minute: Number(event.clock?.value) || 0,
      clock: event.clock?.displayValue || ""
    };
  });

  return {
    id: String(competition.id), league, kickoff, state,
    homeId: String(home.id ?? home.team?.id ?? ""), awayId: String(away.id ?? away.team?.id ?? ""),
    home: home.team?.shortDisplayName || home.team?.displayName || "Casa",
    away: away.team?.shortDisplayName || away.team?.displayName || "Ospiti",
    scoreHome: scoreOf(home), scoreAway: scoreOf(away), goals
  };
}

export async function fetchMatch(id, league = "ita.1") {
  const data = await readFeed(league, `/summary?event=${encodeURIComponent(id)}`);
  if (data.header?.league?.slug && data.header.league.slug !== league) return null;
  const snapshot = matchSnapshot(data.header, data.header?.competitions?.[0], league);
  return snapshot?.id === id ? snapshot : null;
}

function scoreboardDate(time) {
  return new Date(time).toISOString().slice(0, 10).replaceAll("-", "");
}

async function scoreboardFor(league, dates) {
  const feeds = await Promise.all(dates.map(date => readFeed(league, `/scoreboard?dates=${date}&limit=200`)));
  const matches = new Map();
  for (const feed of feeds) {
    for (const event of feed.events || []) {
      const match = matchSnapshot(event, event?.competitions?.[0], league);
      if (match) matches.set(match.id, match);
    }
  }
  return matches;
}

export function fetchScoreboard(matches) {
  const dates = [...new Set(matches.map(match => scoreboardDate(match.kickoff)))];
  return scoreboardFor(matches[0].league || "ita.1", dates);
}

export async function fetchCalendar(now, league = "ita.1") {
  const deadline = now + 8 * 24 * 60 * MINUTE;
  const months = [...new Set([
    scoreboardDate(now - 12 * 60 * MINUTE).slice(0, 6),
    scoreboardDate(deadline).slice(0, 6)
  ])];
  // ESPN accepts a single month or day, but rejects ranges for this feed.
  const matches = await scoreboardFor(league, months);
  return [...matches.values()].filter(match =>
    (match.state === "live" && match.kickoff > now - MAX_LIVE_WINDOW) ||
    (match.state === "pre" && match.kickoff > now - KICKOFF_WINDOW && match.kickoff <= deadline));
}

export function nextCheck(match, snapshot, now) {
  if (snapshot?.state === "done") return null;
  if (snapshot?.kickoff > now) return snapshot.kickoff;
  if (snapshot?.state === "stopped") return null;

  const kickoff = snapshot?.kickoff ?? match.kickoff;
  if (snapshot?.state === "live" || match.state === "live") {
    return now < kickoff + MAX_LIVE_WINDOW ? now + MINUTE : null;
  }
  // Check a few times around kick-off when the feed has yet to confirm live play.
  return now < kickoff + KICKOFF_WINDOW ? now + WAIT_AT_KICKOFF : null;
}

function scoreText(home, away, scoringSide) {
  if (home == null || away == null) return "";
  const homeText = scoringSide === "home" ? `[${home}]` : String(home);
  const awayText = scoringSide === "away" ? `[${away}]` : String(away);
  return `${homeText} - ${awayText}`;
}

export const DEFAULT_TITLES = { goal: "⚽ Gol", final: "🏁 Finale" };

function goalBody(goal) {
  const clock = String(goal.clock || "").replace(/[’′'\s]/g, "");
  const minute = /^\d{1,3}(?:\+\d{1,2})?$/.test(clock) ? `${clock}’` : "";
  return [minute, goal.player].filter(Boolean).join(" - ") || "Punteggio aggiornato";
}

export function matchAlerts(previous, current) {
  const notifications = [];
  if (!["live", "done"].includes(current.state)) return notifications;

  const title = (home, away, side) =>
    `${current.home} ${scoreText(home, away, side) || "–"} ${current.away}`;
  const goals = current.goals.filter(goal => goal.side).sort((a, b) => a.minute - b.minute);
  const progress = {home: 0, away: 0};
  const knownHistory = goals.filter(goal => goal.side === "home").length === current.scoreHome &&
    goals.filter(goal => goal.side === "away").length === current.scoreAway;
  const overtake = {
    home: previous.scoreHome ?? 0,
    away: previous.scoreAway ?? 0
  };

  if (knownHistory) {
    for (const goal of goals) {
      progress[goal.side]++;
      if (progress[goal.side] <= overtake[goal.side]) continue;
      notifications.push({
        key: `goal-${goal.side}-${progress[goal.side]}`,
        type: "goal",
        title: title(progress.home, progress.away, goal.side),
        body: goalBody(goal)
      });
    }
  } else if (current.scoreHome > overtake.home || current.scoreAway > overtake.away) {
    // Mark the scoring side only when the score change identifies one team.
    const homeScored = current.scoreHome > overtake.home;
    const awayScored = current.scoreAway > overtake.away;
    const side = homeScored === awayScored ? undefined : homeScored ? "home" : "away";
    notifications.push({
      key: `score-${current.scoreHome}-${current.scoreAway}`,
      type: "goal",
      title: title(current.scoreHome, current.scoreAway, side),
      body: "Punteggio aggiornato"
    });
  }

  if (current.state === "done") {
    notifications.push({ key: "ft", type: "final", title: title(current.scoreHome, current.scoreAway), body: "Risultato Finale" });
  }
  return notifications;
}
