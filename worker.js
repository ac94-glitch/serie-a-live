import { DurableObject } from "cloudflare:workers";
import webPush from "web-push";
import { DEFAULT_TITLES, fetchCalendar, fetchMatch, fetchScoreboard, matchAlerts, nextCheck, notificationTitle } from "./matches.js";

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
        result = response({ key: await monitor.publicKey() });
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
            if (body.length > 1024) throw new RangeError();
            const data = JSON.parse(body);
            if (request.method === "PUT") {
              const goal = validTitle(data?.goal);
              const final = validTitle(data?.final);
              if (!goal || !final) throw new RangeError();
              result = await monitor.savePreferences(token, { goal, final })
                ? response({ goal, final })
                : response({ error: "Attiva prima gli avvisi della Serie A." }, 409);
            } else {
              const title = validTitle(data?.title);
              if (!title || !Object.hasOwn(DEFAULT_TITLES, data?.type)) throw new RangeError();
              const outcome = await monitor.queueTest(token, data.type, title);
              if (outcome === "queued") result = response({ queued: true }, 202);
              if (outcome === "inactive") result = response({ error: "Attiva prima gli avvisi della Serie A." }, 409);
              if (outcome === "limited") result = response({ error: "Aspetta un minuto prima di inviare un’altra prova." }, 429);
            }
          }
        } catch (error) {
          const invalid = error instanceof SyntaxError || error instanceof RangeError;
          result = response({ error: invalid ? "Usa un’intestazione da 1 a 40 caratteri." : "Servizio temporaneamente non disponibile." }, invalid ? 400 : 503);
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
            if (body.length > 4096) throw new RangeError();
            const data = JSON.parse(body);
            if (!validSubscription(data.subscription)) {
              result = response({ error: "Iscrizione push non valida." }, 400);
            } else {
              const subscribed = await monitor.subscribe(matchId, token, data.subscription);
              result = subscribed
                ? response({ subscribed: true })
                : response({ error: "Partita non disponibile per gli avvisi." }, 409);
            }
          } else if (request.method === "DELETE") {
            await monitor.unsubscribe(matchId, token);
            result = response({ subscribed: false });
          } else {
            result = response({ subscribed: await monitor.isSubscribed(matchId, token) });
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

  preferences(token) {
    const [saved] = this.sql.exec("SELECT goal, final FROM notification_titles WHERE token = ?", token).toArray();
    return saved || DEFAULT_TITLES;
  }

  savePreferences(token, { goal, final }) {
    if (!this.isSubscribed(ALL_MATCHES, token)) return false;
    this.sql.exec(`INSERT INTO notification_titles VALUES (?, ?, ?)
      ON CONFLICT (token) DO UPDATE SET goal = excluded.goal, final = excluded.final`, token, goal, final);
    return true;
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

  async queueTest(token, type, title) {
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
        title: notificationTitle(type, type === "goal" ? "Napoli 1–0 Lecce" : "Napoli 2–1 Lecce", { [type]: title }),
        body: type === "goal" ? "Matteo Politano · Notifica di prova" : "Risultato finale · Notifica di prova",
        tag: "serie-a-live-test"
      });
      this.sql.exec(`INSERT INTO deliveries (match_id, token, subscription, payload, due)
        VALUES (?, ?, ?, ?, ?)`, ALL_MATCHES, token, watch.subscription, payload, now + TEST_DELAY);
      return "queued";
    });
    if (outcome === "queued") await this.schedule();
    return outcome;
  }

  async subscribe(id, token, subscription) {
    if (id === ALL_MATCHES && TOKEN_PATTERN.test(token) && validSubscription(subscription)) {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("DELETE FROM watches WHERE token = ? AND match_id <> ?", token, ALL_MATCHES);
        this.saveWatch(id, token, subscription);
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
        UNION ALL SELECT MIN(due) FROM deliveries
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
        for (const alert of matchAlerts(previous, current)) {
          const result = this.sql.exec("INSERT OR IGNORE INTO sent_keys VALUES (?, ?)", id, alert.key);
          if (!result.rowsWritten) continue;
          const recipients = this.sql.exec(`
            SELECT watch.token, watch.subscription, titles.goal, titles.final FROM watches AS watch
            LEFT JOIN notification_titles AS titles ON titles.token = watch.token
            WHERE watch.match_id IN (?, ?) AND watch.created <= ?
              AND (watch.match_id = ? OR NOT EXISTS (
                SELECT 1 FROM watches AS global
                WHERE global.token = watch.token AND global.match_id = ? AND global.created <= ?
              ))`,
          id, ALL_MATCHES, now, ALL_MATCHES, ALL_MATCHES, now).toArray();
          for (const recipient of recipients) {
            const payload = JSON.stringify({
              title: notificationTitle(alert.type, alert.score, recipient),
              body: alert.body, matchId: id, tag: `serie-a-${id}-${alert.key}`
            });
            this.sql.exec(`INSERT INTO deliveries (match_id, token, subscription, payload, due)
              VALUES (?, ?, ?, ?, ?)`, id, recipient.token, recipient.subscription, payload, now);
          }
        }
      }

      const due = nextCheck(previous, current, now);
      if (due == null) {
        this.removeMatch(id);
      } else {
        this.sql.exec("UPDATE matches SET due = ?, snapshot = ? WHERE id = ?",
          due, JSON.stringify(current || previous), id);
      }
    });
  }

  async refreshCalendar(now) {
    if (!this.sql.exec("SELECT 1 FROM calendar_check WHERE due <= ?", now).toArray().length) return;

    let matches;
    try {
      matches = await fetchCalendar(now);
    } catch (error) {
      console.warn("Aggiornamento calendario non riuscito:", error.message);
      this.sql.exec("UPDATE calendar_check SET due = ?", now + 30 * MINUTE);
      return;
    }

    this.ctx.storage.transactionSync(() => {
      if (!this.sql.exec("SELECT 1 FROM calendar_check").toArray().length) return;
      for (const match of matches) {
        const [existing] = this.sql.exec("SELECT snapshot FROM matches WHERE id = ?", match.id).toArray();
        const previous = existing && JSON.parse(existing.snapshot);
        if (!previous) {
          this.sql.exec("INSERT INTO matches VALUES (?, ?, ?)", match.id, Math.max(match.kickoff, now), JSON.stringify(match));
        } else if (previous.state === "pre" && match.state === "pre" && match.kickoff !== previous.kickoff) {
          this.sql.exec("UPDATE matches SET due = ?, snapshot = ? WHERE id = ?",
            Math.max(match.kickoff, now), JSON.stringify(match), match.id);
        }
      }
      this.sql.exec("UPDATE calendar_check SET due = ?", now + DAY);
    });
  }

  async scan(now) {
    const due = this.sql.exec("SELECT id, snapshot FROM matches WHERE due <= ? ORDER BY due", now).toArray();
    if (!due.length) return;
    const matches = due.map(row => JSON.parse(row.snapshot));
    let scoreboard;
    try {
      scoreboard = await fetchScoreboard(matches);
    } catch (error) {
      console.warn("Controllo risultati non riuscito:", error.message);
      for (const match of matches) this.storeScan(match.id, match, null, now);
      return;
    }

    for (const match of matches) {
      let current = scoreboard.get(match.id);
      if (!current && match.state !== "live") {
        try {
          // A match rescheduled to a different date falls out of the scoreboard range.
          current = await fetchMatch(match.id);
        } catch { /* Retry only inside the kick-off window. */ }
      }
      this.storeScan(match.id, match, current, now);
    }
  }

  async deliver(now) {
    const deliveries = this.sql.exec("SELECT * FROM deliveries WHERE due <= ? ORDER BY id LIMIT ?", now, DELIVERY_BATCH).toArray();
    // Send to different devices concurrently, keeping goal/FT ordering for each device.
    const devices = Map.groupBy(deliveries, row => row.token);
    const groups = [...devices.values()];
    for (let offset = 0; offset < groups.length; offset += 5) {
      await Promise.all(groups.slice(offset, offset + 5).map(async group => {
        for (const row of group) await this.send(row, now);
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
        if (!this.isSubscribed(ALL_MATCHES, row.token)) this.sql.exec("DELETE FROM notification_titles WHERE token = ?", row.token);
        this.removeUnwatched();
      });
    } else if (terminal) {
      this.sql.exec("DELETE FROM deliveries WHERE id = ?", row.id);
    } else {
      const retryAt = now + MINUTE * (row.attempts + 1);
      this.sql.exec("UPDATE deliveries SET due = ?, attempts = attempts + 1 WHERE id = ?", retryAt, row.id);
    }
  }

  async alarm() {
    const now = Date.now();
    await this.refreshCalendar(now);
    await this.scan(now);
    await this.deliver(now);
    await this.schedule();
  }
}
