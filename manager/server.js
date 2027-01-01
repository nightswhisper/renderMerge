"use strict";

const http = require("http");
const { WebSocketServer } = require("ws");
const { plan, stampScore, slotCost } = require("./lib/plan");
const { chooseMoves } = require("./lib/moves");
const { reviewOffer } = require("./lib/antiloop");
const { onBuy, onSell } = require("./lib/cost");
const { decorate } = require("./lib/notes");
const { roundScrap } = require("./lib/money");
const { sameToken } = require("./lib/auth");
const { pgStore } = require("./lib/store");

const TWO_DAYS = 2 * 24 * 60 * 60 * 1000;

function listingsFor(saved, steamid) {
  if (!saved || !saved.body) return [];
  const bot = (saved.body.bots || []).find((row) => row.steamid === steamid);
  return bot ? bot.listings : [];
}

function createApp(store, opts) {
  const token = opts.token;
  const allowed = new Set((opts.steamids || []).filter(Boolean));
  const sockets = new Map();
  let arm = null;
  let scoreCache = { at: 0, map: null };

  async function scorerScoreMap() {
    if (scoreCache.map && Date.now() - scoreCache.at < 30000) return scoreCache.map;
    const url = opts.scorerUrl || process.env.SCORER_URL || "http://127.0.0.1:4103/top?n=100000";
    try {
      const response = await fetch(url);
      if (!response.ok) return scoreCache.map;
      const body = await response.json();
      const map = new Map();
      for (const row of body.items || []) map.set(String(row.name || "").trim().toLowerCase(), row);
      scoreCache = { at: Date.now(), map };
      return map;
    } catch (err) {
      console.error("scorer scores", err.message);
      return scoreCache.map;
    }
  }

  async function withScorerScore(item) {
    const map = await scorerScoreMap();
    if (!map) {
      const current = await store.prices();
      const prev = (current.items || []).find((row) => row.sku === item.sku);
      return Object.assign({}, item, { score: prev ? Number(prev.score) || 0 : 0 });
    }
    return stampScore(item, map.get(String(item.name || "").trim().toLowerCase()));
  }

  function send(ws, body) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(body));
  }

  async function pushSync(steamid) {
    const ws = sockets.get(steamid);
    if (!ws) return;
    const saved = await store.plan();
    const blocked = await store.blacklist();
    const pending = (await store.moves()).filter((row) =>
      row.status === "pending" && (row.from === steamid || row.to === steamid)
    );
    send(ws, {
      type: "sync",
      keyRef: saved && saved.body ? Number(saved.body.keyRef) || 0 : 0,
      buyCap: saved && saved.body ? Number(saved.body.buyCap) || 0 : 0,
      listings: listingsFor(saved, steamid),
      blacklist: blocked.map((row) => row.steamid),
      moves: pending.map((row) => ({
        id: row.id,
        kind: row.kind,
        from: row.from,
        to: row.to,
        sku: row.sku,
        count: row.count,
        ref: row.ref,
        role: row.from === steamid ? "send" : "receive",
      })),
    });
  }

  function broadcast(body) {
    for (const ws of sockets.values()) send(ws, body);
  }

  async function emitPrice(item) {
    const stamped = await withScorerScore(item);
    await store.upsertPrice(stamped);
    const saved = await store.plan();
    if (!saved || !saved.body) return { stored: true, pushed: false };
    if (item.killstreak) {
      let removed = false;
      for (const bot of saved.body.bots || []) {
        const next = [];
        for (const listing of bot.listings || []) {
          if (listing.sku === item.sku) {
            removed = true;
            continue;
          }
          next.push(listing);
        }
        if (next.length !== (bot.listings || []).length) {
          bot.listings = next;
          bot.slotsUsed = next.reduce((sum, listing) => sum + (Number(listing.slots) || slotCost(listing)), 0);
        }
      }
      if (removed) {
        await store.patchPlan(saved.body);
        for (const bot of saved.body.bots || []) await pushSync(bot.steamid);
      }
      return { stored: true, pushed: false, killstreak: "off" };
    }
    const keyRef = Number(item.keyRef) || Number(saved.body.keyRef) || 0;
    if (Number(item.keyRef) > 0) saved.body.keyRef = keyRef;
    let owner = "";
    let listing = null;
    for (const bot of saved.body.bots || []) {
      const found = (bot.listings || []).find((row) => row.sku === item.sku);
      if (!found) continue;
      owner = bot.steamid;
      listing = found;
      listing.killstreak = !!item.killstreak;
      if (listing.buy) listing.buy.ref = roundScrap(item.buyRef);
      if (listing.killstreak) {
        for (const sell of listing.sells || []) {
          const match = (item.sellCombos || []).find((row) => row.effect === sell.effect && row.sheen === sell.sheen);
          if (match) sell.ref = roundScrap(match.ref);
        }
      } else {
        for (const sell of listing.sells || []) sell.ref = roundScrap(item.sellRef);
      }
    }
    if (!owner) return { stored: true, pushed: false };
    decorate(saved.body, [item], await store.allCosts(), Date.now(), keyRef);
    await store.patchPlan(saved.body);
    const ws = sockets.get(owner);
    if (ws) send(ws, { type: "price", keyRef, buyCap: Number(saved.body.buyCap) || 0, listing });
    return { stored: true, pushed: !!ws, steamid: owner };
  }

  let assigning = null;

  async function reassign(reason) {
    if (assigning) return assigning;
    assigning = runReassign(reason).finally(() => {
      assigning = null;
    });
    return assigning;
  }

  async function runReassign(reason) {
    const bots = await store.allBots();
    const prices = await store.prices();
    if (!bots.length || !(prices.items || []).length) return { skipped: true, reason };
    const map = await scorerScoreMap();
    if (map) {
      for (const item of prices.items) {
        item.score = stampScore(item, map.get(String(item.name || "").trim().toLowerCase())).score;
      }
      await store.savePrices(prices);
    }
    const body = plan({
      bots,
      items: prices.items,
      slotsPerBot: opts.slotsPerBot || 70,
      maxBuyShare: opts.maxBuyShare || 0.2,
    });
    decorate(body, prices.items, await store.allCosts(), Date.now(), prices.keyRef);
    body.keyRef = Number(prices.keyRef) || 0;
    const moves = chooseMoves({
      bots: body.bots.map((bot) => {
        const live = bots.find((row) => row.steamid === bot.steamid) || {};
        return { steamid: bot.steamid, pureRef: live.pureRef || 0, stock: live.stock || {}, listings: bot.listings };
      }),
      history: await store.moves(),
      now: Date.now(),
    });
    await store.savePlan(body);
    for (const move of moves) await store.addMove(move);
    for (const bot of body.bots) await pushSync(bot.steamid);
    return { bots: body.bots.length, listings: body.bots.reduce((sum, bot) => sum + bot.slotsUsed, 0), moves: moves.length, reason };
  }

  function scheduleFirst() {
    if (arm) return;
    arm = setTimeout(() => {
      arm = null;
      reassign("startup").catch((err) => console.error("reassign", err.message));
    }, opts.startupDelayMs == null ? 20000 : opts.startupDelayMs);
  }

  async function onMessage(ws, steamid, msg) {
    if (msg.type === "state") {
      await store.upsertBot({
        steamid,
        name: msg.name || steamid,
        pureRef: Number(msg.pureRef) || 0,
        stock: msg.stock && typeof msg.stock === "object" ? msg.stock : {},
      });
      const saved = await store.plan();
      if (!saved) scheduleFirst();
      return;
    }
    if (msg.type === "offer") {
      const history = await store.tradesFor(String(msg.partner || ""), String(msg.sku || ""));
      const verdict = reviewOffer({
        emptySide: !!msg.emptySide,
        intent: msg.intent,
        theirRef: msg.theirRef,
        partner: String(msg.partner || ""),
        sku: String(msg.sku || ""),
        history,
      });
      if (verdict.block) {
        await store.blacklistAdd(String(msg.partner), verdict.reason);
        broadcast({ type: "blacklist", steamid: String(msg.partner) });
      }
      send(ws, { type: "offer-result", id: msg.id, action: verdict.action });
      return;
    }
    if (msg.type === "trade" && msg.accepted) {
      const partner = String(msg.partner || "");
      const sku = String(msg.sku || "");
      await store.addTrade({ bot: steamid, partner, sku, side: msg.side, ref: Number(msg.ref) || 0, accepted: true });
      const prev = await store.cost(sku);
      if (msg.side === "buy") {
        const prices = await store.prices();
        const item = (prices.items || []).find((row) => row.sku === sku);
        await store.saveCost(sku, onBuy(prev, { ref: Number(msg.ref) || 0, marketSell: item ? item.sellRef : 0, now: Date.now() }));
        const history = await store.tradesFor(partner, sku);
        const verdict = reviewOffer({ intent: "buy", theirRef: Number(msg.ref) || 0, partner, sku, history });
        if (verdict.block) {
          await store.blacklistAdd(partner, verdict.reason);
          broadcast({ type: "blacklist", steamid: partner });
        }
      } else if (msg.side === "sell") {
        await store.saveCost(sku, onSell(prev, { ref: Number(msg.ref) || 0 }));
      }
      return;
    }
    if (msg.type === "move-done") {
      await store.markMove(Number(msg.id), msg.ok === false ? "failed" : "done");
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/health") {
        const saved = await store.plan();
        const bots = await store.allBots();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, bots: bots.length, assignedAt: saved ? saved.at : 0 }));
        return;
      }
      const bearer = String(req.headers.authorization || "").replace(/^Bearer /, "");
      if (!sameToken(bearer, token)) {
        res.writeHead(401);
        res.end("unauthorized");
        return;
      }
      if (req.method === "POST" && url.pathname === "/prices") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
        await store.savePrices({ keyRef: Number(body.keyRef) || 0, items: Array.isArray(body.items) ? body.items : [] });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/price") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const item = JSON.parse(Buffer.concat(chunks).toString() || "{}");
        if (!item.sku) {
          res.writeHead(400);
          res.end("sku required");
          return;
        }
        const result = await emitPrice(item);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, pushed: result.pushed }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/reassign") {
        const result = await reassign("manual");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(result));
        return;
      }
      if (req.method === "GET" && url.pathname === "/plan") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify((await store.plan()) || {}));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    } catch (err) {
      const message = String(err && err.message || "error").replace(/\s+/g, " ").slice(0, 300);
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(message || "error");
    }
  });

  const wss = new WebSocketServer({ server, path: "/bot", maxPayload: 256 * 1024 });
  wss.on("connection", (ws) => {
    let steamid = "";
    const timer = setTimeout(() => {
      if (!steamid) ws.close(4001, "auth");
    }, 5000);
    ws.on("message", async (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch (err) { return; }
      if (!steamid) {
        const id = String(msg.steamid || "");
        const ok = msg.type === "hello" && sameToken(msg.token, token) && /^[0-9]{17}$/.test(id) && (!allowed.size || allowed.has(id));
        if (!ok) {
          ws.close(4001, "auth");
          return;
        }
        steamid = id;
        clearTimeout(timer);
        sockets.set(steamid, ws);
        await pushSync(steamid);
        return;
      }
      try {
        await onMessage(ws, steamid, msg);
      } catch (err) {
        send(ws, { type: "error", message: "failed" });
      }
    });
    ws.on("close", () => {
      clearTimeout(timer);
      if (steamid && sockets.get(steamid) === ws) sockets.delete(steamid);
    });
  });

  const clock = setInterval(() => {
    store.plan().then((saved) => {
      if (!saved || Date.now() - saved.at >= (opts.reassignMs || TWO_DAYS)) return reassign("timer");
      return null;
    }).catch((err) => console.error("timer", err.message));
  }, opts.tickMs || 60 * 60 * 1000);

  return {
    server,
    reassign,
    close() {
      clearInterval(clock);
      if (arm) clearTimeout(arm);
      wss.close();
      server.close();
    },
  };
}

async function main() {
  const token = process.env.MANAGER_TOKEN;
  const database = process.env.DATABASE_URL;
  if (!token || !database) {
    console.error("MANAGER_TOKEN and DATABASE_URL are required");
    process.exit(1);
  }
  const { Pool } = require("pg");
  // Newer pg treats sslmode=require as verify-full. Aiven's CA is not in Node's trust store,
  // so strip sslmode and disable verification here instead.
  const cleaned = database.replace(/([?&])sslmode=[^&]*/g, "$1").replace(/[?&]$/, "");
  const pool = new Pool({
    connectionString: cleaned,
    ssl: cleaned.includes("localhost") ? false : { rejectUnauthorized: false },
  });
  const store = pgStore(pool);
  await store.init();
  const steamids = String(process.env.BOT_STEAMIDS || "").split(",").map((id) => id.trim()).filter(Boolean);
  const app = createApp(store, {
    token,
    steamids,
    slotsPerBot: Number(process.env.SLOTS_PER_BOT) || 70,
    maxBuyShare: Number(process.env.MAX_BUY_SHARE) || 0.2,
  });
  const port = Number(process.env.PORT) || 3000;
  app.server.listen(port, "127.0.0.1", () => console.log("fleet manager listening on " + port));
}

if (require.main === module) main().catch((err) => { console.error(err.message); process.exit(1); });

module.exports = { createApp };
