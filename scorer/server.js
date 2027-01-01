// Watches the backpack.tf socket and scores each item in proxy_skus by expected ref profit per day.
const http = require("http");
const WebSocket = require("ws");
const { Pool } = require("pg");

const env = process.env;
const WS_URL = env.WS_URL || "wss://ws.backpack.tf/events";
const MIN = Number(env.MINUTE_MS) || 60000;          // lowered only for tests
const WAIT = 30 * MIN;                                // time a removed listing has to come back
const OWN = new Set((env.OWN_STEAMIDS || "76561199793316805,76561199784536114,76561199245800416,76561198781127521,76561198781776522").split(","));
const READY_DAYS = 7;

const url = String(env.DATABASE_URL || "").replace(/([?&])sslmode=[^&]*/g, "$1").replace(/[?&]$/, "");
const pool = new Pool({ connectionString: url, max: 2, ssl: url ? { rejectUnauthorized: false } : false });
pool.on("error", (e) => console.error("db", e.message));

let watched = new Set();
const live = new Map();     // listing id -> listing
const gone = new Map();     // listing id -> removed listing waiting to be judged
const bought = new Map();   // steamid|sku -> until when a new sell listing confirms a buy
const removals = new Map(); // steamid -> recent removal times
const appearances = new Map(); // steamid -> recent new-listing times
const offline = new Map();  // steamid -> ignore removals until
let fills = new Map();      // sku|side -> count not yet saved

const fill = (sku, side, n) => fills.set(sku + "\n" + side, (fills.get(sku + "\n" + side) || 0) + n);

// "I have 0 / 5", "Stock: 1/12", "I have 📦𝟏📦" -> how many the trader holds
function stockOf(details) {
  const m = String(details || "").normalize("NFKC").match(/(?:have|stock|📦)\D{0,6}(\d+)/i);
  return m ? Number(m[1]) : null;
}

function onUpdate(p) {
  const sku = p.item && p.item.name, steamid = String(p.steamid), ref = p.value && p.value.raw;
  if (!p.id || !watched.has(sku) || OWN.has(steamid)) return;
  const now = Date.now(), side = p.intent;
  const l = { id: p.id, sku, steamid, side, ref: Number(ref) || 0, item: String(p.item.id || ""), stock: stockOf(p.details), seen: now, counted: 0 };
  let old = live.get(p.id);
  // came back after being removed: same order (or same copy) is only a reprice
  for (const [id, g] of gone) {
    if (g.steamid !== steamid || g.sku !== sku || g.side !== side) continue;
    gone.delete(id);
    if (side === "sell" && g.item !== l.item) fill(sku, "sell", 1);
    else old = g;
    break;
  }
  if (old) {
    l.counted = old.counted;
    const moved = l.stock !== null && old.stock !== null && (side === "buy" ? l.stock > old.stock : l.stock < old.stock);
    if (moved) { fill(sku, side, 1); l.counted = now; }
  }
  const who = steamid + "|" + sku;
  if (side === "sell" && !old && bought.get(who) > now) { fill(sku, "buy", 0.5); bought.delete(who); }
  if (!old) {
    const posted = (appearances.get(steamid) || []).filter((t) => now - t < 2 * MIN);
    posted.push(now);
    appearances.set(steamid, posted);
    // One new listing is demand. A bot switching its whole book on is not.
    if (posted.length < 8) fill(sku, side, 0.15);
  }
  live.set(p.id, l);
}

function accountOffline(times, liveListings, now) {
  const at = Number(now) || Date.now();
  const wide = (times || []).filter((t) => at - t < 10 * MIN);
  const burstN = wide.filter((t) => at - t < 2 * MIN).length;
  if (burstN >= 5 || wide.length >= 8) return true;
  return liveListings >= 4 && wide.length >= Math.ceil(liveListings * 0.6);
}

function onDelete(p) {
  const steamid = String(p.steamid), now = Date.now();
  const times = (removals.get(steamid) || []).filter((t) => now - t < 10 * MIN);
  times.push(now);
  removals.set(steamid, times);
  const stillUp = [...live.values()].filter((l) => l.steamid === steamid).length;
  if (accountOffline(times, stillUp, now)) offline.set(steamid, now + WAIT);
  const l = live.get(p.id);
  if (!l) return;
  live.delete(p.id);
  gone.set(p.id, { ...l, at: now });
}

function judge() {
  const now = Date.now();
  for (const [id, g] of gone) {
    if (offline.get(g.steamid) > now) { gone.delete(id); continue; }
    if (now - g.at < WAIT) continue;
    gone.delete(id);
    if (now - g.counted < 2 * WAIT) continue; // already counted from its stock number
    fill(g.sku, g.side, 0.25);
    if (g.side === "buy") bought.set(g.steamid + "|" + g.sku, now + 360 * MIN);
  }
  for (const [id, l] of live) if (now - l.seen > 2880 * MIN) live.delete(id);
  for (const [k, t] of bought) if (t < now) bought.delete(k);
  for (const [k, t] of removals) if (now - t[t.length - 1] > 10 * MIN) removals.delete(k);
  for (const [k, t] of appearances) if (!t.length || now - t[t.length - 1] > 2 * MIN) appearances.delete(k);
}

function median(sorted) {
  const n = sorted.length;
  if (!n) return 0;
  const mid = (n - 1) / 2;
  return (sorted[Math.floor(mid)] + sorted[Math.ceil(mid)]) / 2;
}

// Median of the traders actually competing. A quote far from the best price
// is not the market: averaging a 10 ref sell with a 1000 ref sell invents a
// price nobody trades at.
function bookPrice(list, best) {
  const per = new Map();
  for (const l of list) if (!per.has(l.steamid) || best(l.ref, per.get(l.steamid)) < 0) per.set(l.steamid, l.ref);
  const ranked = [...per.values()].sort(best);
  if (!ranked.length) return { price: 0, traders: 0 };
  const top = ranked[0];
  const lowerBetter = best(top, top + 1) < 0;
  const band = Math.max(0.44, Math.abs(top) * 0.25);
  const cluster = ranked.filter((price) => lowerBetter ? price <= top + band + 1e-9 : price >= top - band - 1e-9).slice(0, 3);
  return { price: median(cluster), traders: cluster.length };
}

// Expected ref profit per day. Margin is the gap left after beating the live
// book by one scrap on each side. Rate is the slower of the two sides, because
// a round trip needs both. One trader is a quote, not a market.
function scoreItem(x, days) {
  const d = Math.max(Number(days) || 0, 1);
  const buy = Number(x.buy) || 0;
  const sell = Number(x.sell) || 0;
  const buys = Number(x.buys) || 0;
  const sells = Number(x.sells) || 0;
  const buysPerDay = buys / d;
  const sellsPerDay = sells / d;
  const rate = Math.min(buysPerDay, sellsPerDay);
  const traders = Number(x.traders) || 0;
  const margin = sell - buy - 0.22;
  const depth = traders >= 3 ? 1 : traders >= 2 ? 0.6 : traders >= 1 ? 0.25 : 0;
  let raw = margin > 0 && rate > 0 ? margin * rate * depth : 0;
  // Both prices exist and the market is actually moving (a listing went up,
  // a stock number changed, one side filled) but a full round trip is not
  // measured yet. Rank it under a proven item. A fat spread with no traction
  // stays 0: that is not trade volume.
  const touch = buys + sells;
  if (margin > 0 && traders >= 2 && touch > 0 && rate === 0) {
    const activity = Math.min(touch / d, 1);
    const prior = margin * 0.25 * depth * Math.max(activity, 0.2);
    if (prior > raw) raw = prior;
  }
  return {
    score: raw >= 0.01 ? +raw.toFixed(4) : 0,
    marginRef: +margin.toFixed(2),
    buyRef: +buy.toFixed(2),
    sellRef: +sell.toFixed(2),
    buysPerDay: +buysPerDay.toFixed(2),
    sellsPerDay: +sellsPerDay.toFixed(2),
  };
}

// Each side is sampled on its own, so an empty side keeps its recent average price.
async function samplePrices() {
  const books = new Map();
  for (const l of live.values()) {
    if (!(l.ref > 0) || (l.side !== "buy" && l.side !== "sell")) continue;
    const k = l.sku + "\n" + l.side;
    if (!books.has(k)) books.set(k, []);
    books.get(k).push(l);
  }
  const rows = [...books].map(([k, list]) => {
    const [sku, side] = k.split("\n");
    const b = bookPrice(list, side === "buy" ? (x, y) => y - x : (x, y) => x - y);
    return { sku, side, price: b.price, traders: b.traders };
  });
  await pool.query(
    `INSERT INTO scorer_prices SELECT sku, current_date, side, price, traders, 1
     FROM jsonb_to_recordset($1::jsonb) AS t(sku text, side text, price real, traders real)
     ON CONFLICT (sku, day, side) DO UPDATE SET price = scorer_prices.price + EXCLUDED.price,
       traders = scorer_prices.traders + EXCLUDED.traders, samples = scorer_prices.samples + 1`,
    [JSON.stringify(rows)]);
}

let scores = new Map(), days = 0;

async function save() {
  const batch = fills; fills = new Map();
  const rows = [...batch].map(([k, n]) => { const [sku, side] = k.split("\n"); return { sku, side, n }; });
  try {
    if (rows.length) await pool.query(
      `INSERT INTO scorer_fills SELECT sku, current_date, side, n
       FROM jsonb_to_recordset($1::jsonb) AS t(sku text, side text, n real)
       ON CONFLICT (sku, day, side) DO UPDATE SET n = scorer_fills.n + EXCLUDED.n`, [JSON.stringify(rows)]);
  } catch (e) {
    for (const [k, n] of batch) fills.set(k, (fills.get(k) || 0) + n);
    throw e;
  }
}

async function recompute() {
  watched = new Set((await pool.query("SELECT sku FROM proxy_skus")).rows.map((r) => r.sku));
  const up = await pool.query("SELECT coalesce(sum(minutes),0) m FROM scorer_uptime WHERE day > current_date - 14");
  days = Number(up.rows[0].m) / 1440;
  const r = await pool.query(`
    SELECT s.sku, s.buy, s.sell, s.traders, coalesce(f.buys,0) buys, coalesce(f.sells,0) sells FROM
    (SELECT sku,
       sum(price * w) FILTER (WHERE side='buy') / nullif(sum(samples * w) FILTER (WHERE side='buy'), 0) buy,
       sum(price * w) FILTER (WHERE side='sell') / nullif(sum(samples * w) FILTER (WHERE side='sell'), 0) sell,
       least(sum(traders * w) FILTER (WHERE side='buy') / nullif(sum(samples * w) FILTER (WHERE side='buy'), 0),
             sum(traders * w) FILTER (WHERE side='sell') / nullif(sum(samples * w) FILTER (WHERE side='sell'), 0)) traders
     FROM (
       SELECT sku, side, price, traders, samples,
              exp(-ln(2) * (current_date - day) / 4.0) AS w
       FROM scorer_prices WHERE day > current_date - 14
     ) weighted
     GROUP BY sku
     HAVING count(DISTINCT side) = 2) s
    LEFT JOIN (SELECT sku, sum(n) FILTER (WHERE side='buy') buys, sum(n) FILTER (WHERE side='sell') sells
       FROM scorer_fills WHERE day > current_date - 14 GROUP BY sku) f USING (sku)`);
  const next = new Map();
  for (const x of r.rows) next.set(x.sku, scoreItem(x, days));
  scores = next;
}

function connect() {
  const ws = new WebSocket(WS_URL, { maxPayload: 64 * 1024 * 1024 });
  let alive = true;
  const ping = setInterval(() => { if (!alive) return ws.terminate(); alive = false; ws.ping(); }, 30000);
  ws.on("open", () => console.log("websocket open"));
  ws.on("pong", () => { alive = true; });
  ws.on("message", (raw) => {
    alive = true;
    try {
      for (const e of [].concat(JSON.parse(raw))) {
        if (e.event === "listing-update") onUpdate(e.payload);
        else if (e.event === "listing-delete") onDelete(e.payload);
      }
    } catch (err) { console.error("bad message", err.message); }
  });
  ws.on("error", (e) => console.error("ws", e.message));
  ws.on("close", () => { clearInterval(ping); gone.clear(); setTimeout(connect, 5000); });
}

const safe = (fn) => () => fn().catch((e) => console.error("db", e.message));
let ticks = 0;
async function tick() { // every 10 minutes
  await pool.query(`INSERT INTO scorer_uptime VALUES (current_date, 10)
    ON CONFLICT (day) DO UPDATE SET minutes = scorer_uptime.minutes + 10`);
  if (++ticks % 6 === 0) await samplePrices();
  await save();
  await recompute();
  console.log("watching", watched.size, "items,", live.size, "live listings,", days.toFixed(1), "days of data");
}

async function main() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS scorer_fills (sku text, day date, side text, n real, PRIMARY KEY (sku, day, side));
    CREATE TABLE IF NOT EXISTS scorer_prices (sku text, day date, side text, price real, traders real, samples int, PRIMARY KEY (sku, day, side));
    CREATE TABLE IF NOT EXISTS scorer_uptime (day date PRIMARY KEY, minutes int);`);
  await recompute();
  connect();
  setInterval(judge, MIN);
  setInterval(safe(tick), 10 * MIN);
  http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const send = (body) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(body)); };
    const ready = days >= READY_DAYS;
    if (u.pathname === "/score") {
      const s = scores.get(u.searchParams.get("name"));
      return send({ ready, days: +days.toFixed(1), ...(s || { score: 0 }) });
    }
    if (u.pathname === "/top") {
      return send({ ready, days: +days.toFixed(1), items: [...scores].sort((a, b) => b[1].score - a[1].score)
        .slice(0, Number(u.searchParams.get("n")) || 140).map(([name, s]) => ({ name, ...s })) });
    }
    send({ ok: true, watched: watched.size, live: live.size, days: +days.toFixed(1) });
  }).listen(env.PORT || 3000, "127.0.0.1");
}
if (require.main === module) {
  process.once("SIGTERM", () => save().finally(() => process.exit(0)));
  main().catch((e) => { console.error("startup failed:", e.message); process.exit(1); });
}

module.exports = { bookPrice, scoreItem, accountOffline };
