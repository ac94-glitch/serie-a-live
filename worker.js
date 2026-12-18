import { DurableObject } from "cloudflare:workers";
import webPush from "web-push";
import { DEFAULT_SCOPE, EVENT_DEFAULTS, selectedFixtures, scopeLeagues, enabled, wants, calendarDue, DEFAULT_TITLES, LEAGUES, follows, fetchCalendar, fetchMatch, fetchScoreboard, matchAlerts, nextCheck } from "./matches.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const ALL_MATCHES = "all";
const TEST_DELAY = 8_000;
const DELIVERY_BATCH = 20;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const MATCH_PATTERN = /^\d{1,20}$/;
const PUSH_HOSTS = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com"]);
const PUBLIC_KEY_PATTERN = /^[\w-]{87}$/;

function validTitle(title) {
  if (typeof title !== "string") return null;
  const clean = title.trim();
  return clean.length && clean.length <= 40 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(clean) ? clean : null;
}

// Keep subscriptions created by earlier releases on Serie A until their owner opts in.
function singleFixture(id,league,date){
  if(typeof id !== "string" || !MATCH_PATTERN.test(id) || !LEAGUES.includes(league)) throw new RangeError();
  const now = Date.now();
  const kickoff = Date.parse(date);
  const until = Math.max(now,Number.isFinite(kickoff) ? kickoff : now+365*DAY)+2*DAY;
  return {id,league,until:Math.min(until,now+400*DAY)};
}

function validateScope(input) {
  if (!input || typeof input !== "object") throw new RangeError();
  const { leagues, teams } = input;
  if (!Array.isArray(leagues) || leagues.length > LEAGUES.length ||
      !Array.isArray(teams) || teams.length > 250 ||
      leagues.some(id => !LEAGUES.includes(id))) throw new RangeError();
  const unique = new Map();
  for (const team of teams) {
    if (!LEAGUES.includes(team?.league) || typeof team.id !== "string" || !MATCH_PATTERN.test(team.id)) throw new RangeError();
    unique.set(team.league + ":" + team.id, {league:team.league, id:team.id});
  }
  const events = input.events ?? {goal:true,final:true};
  if(typeof events.goal !== "boolean" || typeof events.final !== "boolean") throw new RangeError();
  const normalized = {};
  for(const key of Object.keys(EVENT_DEFAULTS)){
    if(key in events && typeof events[key] !== "boolean") throw new RangeError();
    normalized[key] = enabled({events},key);
  }
  const scope = {leagues:[...new Set(leagues)].sort(), teams:[...unique.values()], events:normalized};
  if(input.fixture){
    const {id,league,date} = input.fixture;
    scope.fixture = singleFixture(id,league,date);
  }
  return scope;
}

function response(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function validSubscription(value) {
  const { endpoint, keys } = value || {};
  if (typeof endpoint !== "string" || endpoint.length > 2048) return false;
  try {
    const url = new URL(endpoint);
    const allowed = PUSH_HOSTS.has(url.hostname) || url.hostname.endsWith(".push.apple.com");
    return allowed && url.protocol === "https:" && !url.port && !url.username &&
      !url.password && !url.hash && url.pathname.length > 1 &&
      PUBLIC_KEY_PATTERN.test(keys?.p256dh) && /^[\w-]{22}$/.test(keys?.auth);
  } catch {
    return false;
  }
}

export default {
  async fetch(request, env) {
    const origin = new URL(env.APP_URL).origin;
    if (request.headers.get("Origin") !== origin) return response({ error: "Origine non autorizzata." }, 403);

    const cors = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Subscription-Token",
      "Vary": "Origin"
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const path = new URL(request.url).pathname;
    const monitor = env.MATCH_MONITOR.getByName("serie-a");
    let result;
    if (path === "/vapid-key" && request.method === "GET") {
      try {
        result = response({ key: await monitor.publicKey(), alertsVersion:4 });
      } catch {
        result = response({ error: "Servizio temporaneamente non disponibile." }, 503);
      }
    } else if (path === "/notifications/test/receipt" && request.method === "POST") {
      try {
        const { receipt } = await request.json();
        if (typeof receipt !== "string" || !/^[\da-f-]{36}$/.test(receipt)) throw new RangeError();
        await monitor.confirmTest(receipt);
        result = response({ ok: true });
      } catch {
        result = response({ error: "Conferma non valida." }, 400);
      }
    } else if (
      (path === "/notifications/test" && ["GET", "POST"].includes(request.method)) ||
      (path === "/notifications/preferences" && ["GET", "PUT"].includes(request.method))
    ) {
      const token = request.headers.get("X-Subscription-Token");
      if (!TOKEN_PATTERN.test(token || "")) {
        result = response({ error: "Iscrizione non valida." }, 400);
      } else {
        try {
          if (request.method === "GET") {
            const data = path === "/notifications/test"
              ? await monitor.testStatus(token)
              : await monitor.preferences(token);
            result = response(data);
          } else {
            const body = await request.text();
            if (body.length > 32768) throw new RangeError();
            const data = JSON.parse(body);
            if(request.method === "PUT" && data?.matchId !== undefined){
              if(typeof data.matchId !== "string" || !MATCH_PATTERN.test(data.matchId) || typeof data.muted !== "boolean") throw new RangeError();
              const fixture = data.single ? singleFixture(data.matchId,data.league,data.date) : null;
              const saved = await monitor.muteMatch(token,data.matchId,data.muted,fixture);
              result = saved ? response(saved) : response({error:"Avvisi non attivi."},409);
            } else if (request.method === "PUT") {
              const goal = validTitle(data?.goal);
              const final = validTitle(data?.final);
              if (!goal || !final) throw new RangeError();
              const scope = data.leagues === undefined && data.teams === undefined ? null : validateScope(data);
              const saved = await monitor.savePreferences(token, {goal, final}, scope);
              result = saved
                ? response(saved)
                : response({ error: "Attiva prima gli avvisi della Serie A." }, 409);
            } else {
              const title = validTitle(data?.title);
              if (!title || !Object.hasOwn(DEFAULT_TITLES, data?.type)) throw new RangeError();
              const outcome = await monitor.queueTest(token, data.type);
              if (outcome === "queued") result = response({ queued: true }, 202);
              if (outcome === "inactive") result = response({ error: "Attiva prima gli avvisi della Serie A." }, 409);
              if (outcome === "limited") result = response({ error: "Aspetta un minuto prima di inviare un’altra prova." }, 429);
            }
          }
        } catch (error) {
          const invalid = error instanceof SyntaxError || error instanceof RangeError;
          result = response({ error: invalid ? "Intestazione o preferenze non valide." : "Servizio temporaneamente non disponibile." }, invalid ? 400 : 503);
        }
      }
    } else {
      const match = path.match(/^\/matches\/(all|\d{1,20})$/);
      const token = request.headers.get("X-Subscription-Token");
      if (!match || !["GET", "POST", "DELETE"].includes(request.method)) {
        result = response({ error: "Risorsa non trovata." }, 404);
      } else if (!TOKEN_PATTERN.test(token || "")) {
        result = response({ error: "Iscrizione non valida." }, 400);
      } else {
        const matchId = match[1];
        try {
          if (request.method === "POST") {
            const body = await request.text();
            if (body.length > 32768) throw new RangeError();
            const data = JSON.parse(body);
            if (!validSubscription(data.subscription)) {
              result = response({ error: "Iscrizione push non valida." }, 400);
            } else {
              const scope = data.preferences === undefined ? null : validateScope(data.preferences);
              const subscribed = await monitor.subscribe(matchId, token, data.subscription, scope, data.preferences?.goal && data.preferences?.final ? {goal:validTitle(data.preferences.goal),final:validTitle(data.preferences.final)} : null);
              result = subscribed
                ? response({ subscribed: true })
                : response({ error: "Partita non disponibile per gli avvisi." }, 409);
            }
          } else if (request.method === "DELETE") {
            await monitor.unsubscribe(matchId, token);
            result = response({ subscribed: false });
          } else {
            result = response(await monitor.subscriptionStatus(matchId, token));
          }
        } catch (error) {
          const invalid = error instanceof SyntaxError || error instanceof RangeError;
          result = response({ error: invalid ? "Richiesta non valida." : "Servizio temporaneamente non disponibile." }, invalid ? 400 : 503);
        }
      }
    }

    return new Response(result.body, { status: result.status, headers: { ...Object.fromEntries(result.headers), ...cors } });
  }
};

export class MatchMonitor extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY, due INTEGER NOT NULL, snapshot TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS watches (
        match_id TEXT NOT NULL, token TEXT NOT NULL, created INTEGER NOT NULL,
        subscription TEXT NOT NULL, PRIMARY KEY (match_id, token)
      );
      CREATE TABLE IF NOT EXISTS calendar_check (
        id INTEGER PRIMARY KEY CHECK (id = 1), due INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS test_requests (
        token TEXT PRIMARY KEY, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notification_scopes (token TEXT PRIMARY KEY, scope TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notification_titles (
        token TEXT PRIMARY KEY, goal TEXT NOT NULL, final TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS test_results (
        token TEXT PRIMARY KEY, receipt TEXT UNIQUE NOT NULL, created INTEGER NOT NULL,
        state TEXT NOT NULL, code INTEGER
      );
      CREATE TABLE IF NOT EXISTS sent_keys (
        match_id TEXT NOT NULL, alert_key TEXT NOT NULL, PRIMARY KEY (match_id, alert_key)
      );
      CREATE TABLE IF NOT EXISTS vapid_keys (
        id INTEGER PRIMARY KEY CHECK (id = 1), public_key TEXT NOT NULL, private_key TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deliveries (
        id INTEGER PRIMARY KEY, match_id TEXT NOT NULL, token TEXT NOT NULL,
        subscription TEXT NOT NULL, payload TEXT NOT NULL, due INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS deliveries_order ON deliveries(token, match_id, id);
      CREATE INDEX IF NOT EXISTS matches_due ON matches(due);
      CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries(due);
    `);
  }

  #vapidKeys() {
    return this.ctx.storage.transactionSync(() => {
      const [saved] = this.sql.exec("SELECT public_key, private_key FROM vapid_keys WHERE id = 1").toArray();
      if (saved) return { publicKey: saved.public_key, privateKey: saved.private_key };

      const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY } = this.env;
      const keys = PUBLIC_KEY_PATTERN.test(VAPID_PUBLIC_KEY) && /^[\w-]{43}$/.test(VAPID_PRIVATE_KEY)
        ? { publicKey: VAPID_PUBLIC_KEY, privateKey: VAPID_PRIVATE_KEY }
        : webPush.generateVAPIDKeys();
      this.sql.exec("INSERT INTO vapid_keys VALUES (1, ?, ?)", keys.publicKey, keys.privateKey);
      return keys;
    });
  }

  publicKey() {
    return this.#vapidKeys().publicKey;
  }

  isSubscribed(id, token) {
    return this.sql.exec("SELECT 1 FROM watches WHERE match_id = ? AND token = ?", id, token).toArray().length > 0;
  }

  subscriptionStatus(id, token) {
    const [row] = this.sql.exec("SELECT subscription FROM watches WHERE match_id = ? AND token = ?", id, token).toArray();
    return {subscribed: !!row, endpoint: row ? JSON.parse(row.subscription).endpoint : null,
      key:this.publicKey(),preferences:row && id===ALL_MATCHES ? this.preferences(token) : undefined};
  }

  preferences(token) {
    const [saved] = this.sql.exec("SELECT goal, final FROM notification_titles WHERE token = ?", token).toArray();
    const [scope] = this.sql.exec("SELECT scope FROM notification_scopes WHERE token = ?", token).toArray();
    return {...(saved || DEFAULT_TITLES), ...(scope ? JSON.parse(scope.scope) : DEFAULT_SCOPE)};
  }

  async muteMatch(token,id,muted,fixture=null){
    if(!this.isSubscribed(ALL_MATCHES,token)) return null;
    const saved = this.ctx.storage.transactionSync(()=>{
      const previous = this.preferences(token);
      const {leagues,teams,events,muted:prior=[]} = previous;
      const ids = prior.filter(other=>other!==id);
      if(muted) ids.push(id);
      const scope = {leagues,teams,events,muted:ids.slice(-250)};
      if(!muted && fixture) scope.fixture = fixture;
      this.setScope(token,scope,muted ? id : null);
      return {muted:scope.muted,fixtures:scope.fixtures};
    });
    await this.schedule();
    return saved;
  }

  setScope(token, scope, removeId=null){
    const previous = this.preferences(token);
    scope.muted ??= previous.muted || [];
    const fixture = scope.fixture;
    delete scope.fixture;
    scope.fixtures = selectedFixtures(previous).filter(f=>f.id!==removeId && f.id!==fixture?.id);
    if(fixture){
      if(scope.fixtures.length >= 250) throw new RangeError();
      scope.fixtures.push(fixture);
      scope.muted = scope.muted.filter(id=>id!==fixture.id);
    }
    this.sql.exec(`INSERT INTO notification_scopes VALUES (?, ?) ON CONFLICT(token) DO UPDATE SET scope=excluded.scope`,
      token, JSON.stringify(scope));
    // Reconcile pending sports alerts against the new choices, even after FT has removed the match.
    for (const row of this.sql.exec("SELECT id, payload FROM deliveries WHERE token=? AND match_id<>?", token, ALL_MATCHES).toArray()) {
      const payload = JSON.parse(row.payload);
      if (!wants(scope,payload,payload.type)) this.sql.exec("DELETE FROM deliveries WHERE id=?", row.id);
    }
    this.sql.exec("INSERT INTO calendar_check VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET due=excluded.due", Date.now());
  }

  async savePreferences(token, {goal, final}, scope) {
    if (!this.isSubscribed(ALL_MATCHES, token)) return null;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(`INSERT INTO notification_titles VALUES (?, ?, ?)
        ON CONFLICT (token) DO UPDATE SET goal=excluded.goal, final=excluded.final`, token, goal, final);
      if (scope) this.setScope(token, scope);
    });
    if (scope) await this.schedule();
    return this.preferences(token);
  }

  testStatus(token) {
    const [test] = this.sql.exec("SELECT state, code FROM test_results WHERE token = ? AND created > ?",
      token, Date.now() - DAY).toArray();
    return test || { state: "none", code: null };
  }

  confirmTest(receipt) {
    this.sql.exec("UPDATE test_results SET state = 'shown', code = NULL WHERE receipt = ? AND created > ?",
      receipt, Date.now() - DAY);
  }

  async queueTest(token, type) {
    const now = Date.now();
    const outcome = this.ctx.storage.transactionSync(() => {
      const [watch] = this.sql.exec("SELECT subscription FROM watches WHERE match_id = ? AND token = ?", ALL_MATCHES, token).toArray();
      if (!watch) return "inactive";
      this.sql.exec("DELETE FROM test_requests WHERE expires <= ?", now);
      const rate = this.sql.exec("INSERT OR IGNORE INTO test_requests VALUES (?, ?)", token, now + MINUTE);
      if (!rate.rowsWritten) return "limited";
      const receipt = crypto.randomUUID();
      this.sql.exec("DELETE FROM test_results WHERE created <= ?", now - DAY);
      this.sql.exec(`INSERT INTO test_results VALUES (?, ?, ?, 'queued', NULL)
        ON CONFLICT (token) DO UPDATE SET receipt = excluded.receipt, created = excluded.created,
        state = excluded.state, code = NULL`, token, receipt, now);
      const payload = JSON.stringify({
        type: "test",
        receipt,
        title: type === "goal" ? "Milan [2] - 0 Inter" : "Milan 3 - 1 Inter",
        body: type === "goal" ? "10’ - A. Rabiot" : "Risultato Finale",
        tag: "serie-a-live-test"
      });
      this.sql.exec(`INSERT INTO deliveries (match_id, token, subscription, payload, due)
        VALUES (?, ?, ?, ?, ?)`, ALL_MATCHES, token, watch.subscription, payload, now + TEST_DELAY);
      return "queued";
    });
    if (outcome === "queued") await this.schedule();
    return outcome;
  }

  async subscribe(id, token, subscription, scope = null, titles = null) {
    if (id === ALL_MATCHES && TOKEN_PATTERN.test(token) && validSubscription(subscription)) {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("DELETE FROM watches WHERE token = ? AND match_id <> ?", token, ALL_MATCHES);
        this.saveWatch(id, token, subscription);
        if(titles){
          if(!titles.goal || !titles.final) throw new RangeError();
          this.sql.exec("INSERT OR REPLACE INTO notification_titles VALUES (?,?,?)",token,titles.goal,titles.final);
        }
        if (scope) this.setScope(token, scope);
        this.sql.exec("DELETE FROM test_results WHERE token = ? AND state = 'expired'", token);
        this.sql.exec("INSERT OR IGNORE INTO calendar_check VALUES (1, ?)", Date.now());
      });
      await this.schedule();
      return true;
    }

    if (!MATCH_PATTERN.test(id) || !TOKEN_PATTERN.test(token) || !validSubscription(subscription)) return false;
    if (this.isSubscribed(ALL_MATCHES, token)) return true;

    const existing = this.sql.exec("SELECT 1 FROM matches WHERE id = ?", id).toArray().length;
    if (!existing) {
      const snapshot = await fetchMatch(id);
      const now = Date.now();
      if (!snapshot || snapshot.state === "done") return false;
      const due = snapshot.state === "live" ? now :
        snapshot.kickoff > now ? snapshot.kickoff : nextCheck(snapshot, snapshot, now);
      if (due == null) return false;
      this.sql.exec("INSERT OR IGNORE INTO matches VALUES (?, ?, ?)", id, due, JSON.stringify(snapshot));
    }

    this.saveWatch(id, token, subscription);
    await this.schedule();
    return true;
  }

  saveWatch(id, token, subscription) {
    this.sql.exec(`INSERT INTO watches (match_id, token, created, subscription) VALUES (?, ?, ?, ?)
      ON CONFLICT (match_id, token) DO UPDATE SET subscription = excluded.subscription`,
    id, token, Date.now(), JSON.stringify(subscription));
  }

  async unsubscribe(id, token) {
    this.ctx.storage.transactionSync(() => {
      if (id === ALL_MATCHES) {
        this.sql.exec("DELETE FROM watches WHERE token = ?", token);
        this.sql.exec("DELETE FROM deliveries WHERE token = ?", token);
        this.sql.exec("DELETE FROM notification_titles WHERE token = ?", token);
        this.sql.exec("DELETE FROM notification_scopes WHERE token = ?", token);
        this.sql.exec("DELETE FROM test_results WHERE token = ?", token);
      } else {
        this.sql.exec("DELETE FROM watches WHERE match_id = ? AND token = ?", id, token);
        this.sql.exec("DELETE FROM deliveries WHERE match_id = ? AND token = ?", id, token);
      }
      this.removeUnwatched();
    });
    await this.schedule();
  }

  removeMatch(id) {
    this.sql.exec("DELETE FROM matches WHERE id = ?", id);
    this.sql.exec("DELETE FROM watches WHERE match_id = ?", id);
    this.sql.exec("DELETE FROM sent_keys WHERE match_id = ?", id);
  }

  removeUnwatched() {
    if (this.sql.exec("SELECT 1 FROM watches WHERE match_id = ? LIMIT 1", ALL_MATCHES).toArray().length) return;
    this.sql.exec("DELETE FROM calendar_check");
    const ids = this.sql.exec("SELECT id FROM matches WHERE id NOT IN (SELECT match_id FROM watches)").toArray();
    for (const { id } of ids) this.removeMatch(id);
  }

  async schedule() {
    const [{ due }] = this.sql.exec(`SELECT MIN(due) AS due
      FROM (SELECT MIN(due) AS due FROM matches
        UNION ALL SELECT MIN(d.due) FROM deliveries d WHERE NOT EXISTS (
          SELECT 1 FROM deliveries p WHERE p.token=d.token AND p.match_id=d.match_id AND p.id<d.id
        )
        UNION ALL SELECT MIN(due) FROM calendar_check)`).toArray();
    if (due == null) {
      await this.ctx.storage.deleteAlarm();
    } else {
      await this.ctx.storage.setAlarm(Math.max(Date.now() + 100, due));
    }
  }

  storeScan(id, previous, current, now) {
    this.ctx.storage.transactionSync(() => {
      if (!this.sql.exec("SELECT 1 FROM matches WHERE id = ?", id).toArray().length) return;
      if (current) {
        // A score correction starts a new sequence (e.g. 1–0, VAR to 0–0, then a different 1–0).
        // Keep the last confirmed tally when the provider temporarily drops one side's score.
        current.scoreHome ??= previous.scoreHome;
        current.scoreAway ??= previous.scoreAway;
        const corrected = current.scoreHome < previous.scoreHome || current.scoreAway < previous.scoreAway;
        current.revision = (previous.revision || 0) + Number(corrected);
        const alerts = matchAlerts(previous,current,now);
        // Keep the baseline through transient omissions in the scoreboard.
        current.cards = [...new Map([...(previous.cards || []),...(current.cards || [])].map(c=>[c.key,c])).values()];
        for (const alert of alerts) {
          if (current.revision && alert.type === "goal") alert.key += "-r" + current.revision;
          const result = this.sql.exec("INSERT OR IGNORE INTO sent_keys VALUES (?, ?)", id, alert.key);
          if (!result.rowsWritten) continue;
          const recipients = this.sql.exec(`
            SELECT watch.token, watch.match_id, watch.subscription, scopes.scope FROM watches AS watch
            LEFT JOIN notification_scopes AS scopes ON scopes.token = watch.token
            WHERE watch.match_id IN (?, ?) AND watch.created <= ?
              AND (watch.match_id = ? OR NOT EXISTS (
                SELECT 1 FROM watches AS global
                WHERE global.token = watch.token AND global.match_id = ? AND global.created <= ?
              ))`,
          id, ALL_MATCHES, now, ALL_MATCHES, ALL_MATCHES, now).toArray();
          for (const recipient of recipients) {
            const scope = recipient.scope ? JSON.parse(recipient.scope) : DEFAULT_SCOPE;
            if(recipient.match_id === ALL_MATCHES ? !wants(scope,current,alert.type)
              : !["goal","final"].includes(alert.type)) continue;
            const payload = JSON.stringify({
              title: alert.title,
              body: alert.body, type: alert.type, matchId: id, league: current.league || "ita.1", homeId: current.homeId, awayId: current.awayId, tag: `serie-a-${id}-${alert.key}`
            });
            this.sql.exec(`INSERT INTO deliveries (match_id, token, subscription, payload, due)
              VALUES (?, ?, ?, ?, ?)`, id, recipient.token, recipient.subscription, payload, now);
          }
        }
      }

      const due = current?.state === "pre" && current.kickoff > now + 15*MINUTE
        ? calendarDue(current,this.activeScopes(),now) : nextCheck(previous, current, now);
      if (due == null) {
        this.removeMatch(id);
      } else {
        this.sql.exec("UPDATE matches SET due = ?, snapshot = ? WHERE id = ?",
          due, JSON.stringify(current || previous), id);
      }
    });
  }

  activeScopes() {
    return this.sql.exec(`SELECT DISTINCT s.scope FROM watches w LEFT JOIN notification_scopes s ON s.token=w.token
      WHERE w.match_id=?`, ALL_MATCHES).toArray().map(row => row.scope ? JSON.parse(row.scope) : DEFAULT_SCOPE).filter(scope=>Object.keys(EVENT_DEFAULTS).some(key=>enabled(scope,key)));
  }

  async refreshCalendar(now) {
    if (!this.sql.exec("SELECT 1 FROM calendar_check WHERE due <= ?", now).toArray().length) return;
    const scopes = this.activeScopes();
    const leagues = new Set(scopes.flatMap(scope => scopeLeagues(scope,now)));
    const matches = [];
    let failed = false;
    const pending=[...leagues];
    const readLeague=async()=>{
      while(pending.length){
        const league=pending.shift();
        try {
          matches.push(...await fetchCalendar(now,league));
        } catch(error){
          console.warn("Calendario non disponibile:",league,error.message);
          failed=true;
        }
      }
    };
    await Promise.all(Array.from({length:Math.min(3,pending.length)},readLeague));

    this.ctx.storage.transactionSync(() => {
      if (!this.sql.exec("SELECT 1 FROM calendar_check").toArray().length) return;
      const currentScopes = this.activeScopes();
      for (const row of this.sql.exec("SELECT id,snapshot FROM matches WHERE id NOT IN (SELECT match_id FROM watches)").toArray()) {
        const previous = JSON.parse(row.snapshot);
        if (!currentScopes.some(scope => follows(scope, previous))) this.removeMatch(row.id);
      }
      for (const match of matches) {
        if (!currentScopes.some(scope => follows(scope, match))) continue;
        const [existing] = this.sql.exec("SELECT snapshot,due FROM matches WHERE id = ?", match.id).toArray();
        const previous = existing && JSON.parse(existing.snapshot);
        const due = calendarDue(match,currentScopes,now);
        if (!previous) {
          this.sql.exec("INSERT INTO matches VALUES (?, ?, ?)", match.id, due, JSON.stringify(match));
        } else if (previous.state === "pre" && match.state === "pre" && match.kickoff > now) {
          const pending = existing.due <= now && previous.kickoff === match.kickoff;
          this.sql.exec("UPDATE matches SET due = ?, snapshot = ? WHERE id = ?",
            pending ? existing.due : due, JSON.stringify(match), match.id);
        }
      }
      const changed = currentScopes.some(scope => scopeLeagues(scope,now).some(id => !leagues.has(id)));
      if (!currentScopes.some(scope => scopeLeagues(scope,now).length)) this.sql.exec("DELETE FROM calendar_check");
      else this.sql.exec("UPDATE calendar_check SET due = ?", changed ? Date.now() : now + (failed ? 30 * MINUTE : DAY));
    });
  }

  async scan(now) {
    const due = this.sql.exec("SELECT id, snapshot FROM matches WHERE due <= ? ORDER BY due", now).toArray();
    if (!due.length) return;
    const matches = due.map(row => JSON.parse(row.snapshot));
    for (const [league, group] of Map.groupBy(matches, match => match.league || "ita.1")) {
      let scoreboard;
      try {
        scoreboard = await fetchScoreboard(group);
      } catch (error) {
        console.warn("Controllo risultati non riuscito:", league, error.message);
      }
      for (const match of group) {
        let current = scoreboard?.get(match.id);
        if (scoreboard && !current) {
          try {
            current = await fetchMatch(match.id, league);
          } catch { /* Retry within the match's polling window. */ }
        }
        this.storeScan(match.id, match, current, now);
      }
    }
  }

  async deliver(now) {
    const deliveries = this.sql.exec(`SELECT d.* FROM deliveries d WHERE d.due <= ? AND NOT EXISTS (
      SELECT 1 FROM deliveries p WHERE p.token=d.token AND p.match_id=d.match_id AND p.id<d.id AND p.due>?
    ) ORDER BY d.id LIMIT ?`, now, now, DELIVERY_BATCH).toArray();
    // Send to different devices concurrently, keeping goal/FT ordering for each device.
    const devices = Map.groupBy(deliveries, row => row.token);
    const groups = [...devices.values()];
    for (let offset = 0; offset < groups.length; offset += 5) {
      await Promise.all(groups.slice(offset, offset + 5).map(async group => {
        const delayed = new Set();
        for (const row of group) {
          if (!delayed.has(row.match_id) && await this.send(row, now) === false) delayed.add(row.match_id);
        }
      }));
    }
  }

  async send(row, now) {
    if (!this.sql.exec("SELECT 1 FROM deliveries WHERE id = ?", row.id).toArray().length) return;
    const subscription = JSON.parse(row.subscription);
    let status;
    try {
      const message = webPush.generateRequestDetails(subscription, row.payload, {
        TTL: 300,
        vapidDetails: {
          subject: new URL(this.env.APP_URL).origin,
          ...this.#vapidKeys()
        }
      });
      const result = await fetch(message.endpoint, {
        method: "POST", headers: message.headers, body: message.body,
        redirect: "manual", signal: AbortSignal.timeout(8_000)
      });
      status = result.status;
      await result.body?.cancel();
    } catch {
      status = 503;
    }

    const expired = status === 404 || status === 410;
    const accepted = status >= 200 && status < 300;
    const terminal = expired || accepted || (status < 500 && status !== 429) || row.attempts >= 3;
    if (row.match_id === ALL_MATCHES && terminal) {
      const { receipt } = JSON.parse(row.payload);
      this.sql.exec("UPDATE test_results SET state = ?, code = ? WHERE receipt = ? AND state <> 'shown'",
        expired ? "expired" : accepted ? "accepted" : "failed", status, receipt);
    }

    if (expired) {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("DELETE FROM watches WHERE token = ? AND subscription = ?", row.token, row.subscription);
        this.sql.exec("DELETE FROM deliveries WHERE token = ? AND subscription = ?", row.token, row.subscription);
        if (!this.isSubscribed(ALL_MATCHES, row.token)) {
          this.sql.exec("DELETE FROM notification_titles WHERE token = ?", row.token);
          this.sql.exec("DELETE FROM notification_scopes WHERE token = ?", row.token);
        }
        this.removeUnwatched();
      });
    } else if (terminal) {
      this.sql.exec("DELETE FROM deliveries WHERE id = ?", row.id);
    } else {
      const retryAt = now + MINUTE * (row.attempts + 1);
      this.sql.exec("UPDATE deliveries SET due = ?, attempts = attempts + 1 WHERE id = ?", retryAt, row.id);
      return false;
    }
  }

  async alarm() {
    const now = Date.now();
    // Already queued alerts must not wait behind calendar downloads.
    await this.deliver(now);
    await this.refreshCalendar(now);
    await this.scan(Date.now());
    await this.deliver(Date.now());
    await this.schedule();
  }
}
