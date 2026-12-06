import { DurableObject } from "cloudflare:workers";
import webPush from "web-push";
import { fetchMatch, fetchScoreboard, matchAlerts, nextCheck } from "./matches.js";

const MINUTE = 60_000;
const DELIVERY_BATCH = 20;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const MATCH_PATTERN = /^\d{1,20}$/;
const PUSH_HOSTS = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com"]);
const PUBLIC_KEY_PATTERN = /^[\w-]{87}$/;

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
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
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
    } else {
      const match = path.match(/^\/matches\/(\d{1,20})$/);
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

  async subscribe(id, token, subscription) {
    if (!MATCH_PATTERN.test(id) || !TOKEN_PATTERN.test(token) || !validSubscription(subscription)) return false;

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

    this.sql.exec(`INSERT INTO watches (match_id, token, created, subscription) VALUES (?, ?, ?, ?)
      ON CONFLICT (match_id, token) DO UPDATE SET subscription = excluded.subscription`,
    id, token, Date.now(), JSON.stringify(subscription));
    await this.schedule();
    return true;
  }

  async unsubscribe(id, token) {
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM watches WHERE match_id = ? AND token = ?", id, token);
      this.sql.exec("DELETE FROM deliveries WHERE match_id = ? AND token = ?", id, token);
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
    const ids = this.sql.exec("SELECT id FROM matches WHERE id NOT IN (SELECT match_id FROM watches)").toArray();
    for (const { id } of ids) this.removeMatch(id);
  }

  async schedule() {
    const [{ due }] = this.sql.exec(`SELECT MIN(due) AS due
      FROM (SELECT MIN(due) AS due FROM matches UNION ALL SELECT MIN(due) FROM deliveries)`).toArray();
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
          const payload = JSON.stringify({
            title: alert.title, body: alert.body, matchId: id, tag: `serie-a-${id}-${alert.key}`
          });
          this.sql.exec(`INSERT INTO deliveries (match_id, token, subscription, payload, due)
            SELECT match_id, token, subscription, ?, ? FROM watches WHERE match_id = ? AND created <= ?`,
          payload, now, id, now);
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

  async scan(now) {
    const due = this.sql.exec("SELECT id, snapshot FROM matches WHERE due <= ? ORDER BY due", now).toArray();
    if (!due.length) return;
    const matches = due.map(row => JSON.parse(row.snapshot));
    let scoreboard;
    try {
      scoreboard = await fetchScoreboard(matches, now);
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

    if (status === 404 || status === 410) {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("DELETE FROM watches WHERE token = ? AND subscription = ?", row.token, row.subscription);
        this.sql.exec("DELETE FROM deliveries WHERE token = ? AND subscription = ?", row.token, row.subscription);
        this.removeUnwatched();
      });
    } else if ((status >= 200 && status < 300) || (status < 500 && status !== 429) || row.attempts >= 3) {
      this.sql.exec("DELETE FROM deliveries WHERE id = ?", row.id);
    } else {
      const retryAt = now + MINUTE * (row.attempts + 1);
      this.sql.exec("UPDATE deliveries SET due = ?, attempts = attempts + 1 WHERE id = ?", retryAt, row.id);
    }
  }

  async alarm() {
    const now = Date.now();
    await this.scan(now);
    await this.deliver(now);
    await this.schedule();
  }
}
