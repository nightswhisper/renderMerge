"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { WebSocket } = require("ws");
const { plan, listingScore, stampScore } = require("../lib/plan");
const { chooseMoves } = require("../lib/moves");
const { reviewOffer } = require("../lib/antiloop");
const { onBuy, sellFloor } = require("../lib/cost");
const { buyNote, sellNote, DETAIL_MAX } = require("../lib/ksnote");
const { decorate, plainBuy, plainSell } = require("../lib/notes");
const { createApp } = require("../server");
const { memoryStore } = require("../lib/store");

const DAY = 24 * 60 * 60 * 1000;

function bots(rows) {
  return rows.map((row) => ({ steamid: row[0], name: row[1], pureRef: row[2], stock: row[3] || {} }));
}

test("a real scorer margin with no completed trades still ranks, a thin one does not", () => {
  assert.equal(listingScore({ score: 4, marginRef: 2 }), 4);
  const quiet = listingScore({ score: 0, marginRef: 12.5 });
  assert.ok(quiet > 0 && quiet < 0.01);
  assert.equal(listingScore({ score: 0, marginRef: 0.4 }), 0);
  assert.equal(listingScore({ score: 0 }), 0);
  assert.equal(stampScore({ sku: "loss", buyRef: 10, sellRef: 8 }, { score: 0, marginRef: 5 }).score, 0);
  assert.ok(stampScore({ sku: "gain", buyRef: 10, sellRef: 20 }, { score: 0, marginRef: 5 }).score > 0);
  const result = plan({
    slotsPerBot: 70,
    bots: bots([["76561198000000001", "a", 400]]),
    items: [
      stampScore({ sku: "quiet", name: "Quiet", buyRef: 4, sellRef: 8 }, { score: 0, marginRef: 3 }),
      stampScore({ sku: "thin", name: "Thin", buyRef: 4, sellRef: 8 }, { score: 0, marginRef: 0.2 }),
      stampScore({ sku: "proven", name: "Proven", buyRef: 4, sellRef: 6 }, { score: 2, marginRef: 1 }),
    ],
  });
  const skus = result.bots.flatMap((bot) => bot.listings.map((row) => row.sku));
  assert.deepEqual(skus, ["proven", "quiet"]);
});

test("a buy over 20% of all pure is not listed", () => {
  const result = plan({
    slotsPerBot: 70,
    maxBuyShare: 0.2,
    bots: bots([["76561198000000001", "a", 10], ["76561198000000002", "b", 12]]),
    items: [{ sku: "big", name: "Big", buyRef: 20, sellRef: 30, score: 5 }],
  });
  assert.equal(result.buyCap, 4.44);
  assert.equal(result.bots.every((bot) => bot.listings.length === 0), true);
  assert.match(result.skipped[0].reason, /20%/);
});

test("a killstreak stays listed when only one combo is over 20% of all pure", () => {
  const item = {
    sku: "kit",
    name: "Professional Killstreak Rocket Launcher Kit",
    killstreak: true,
    buyRef: 40,
    sellRef: 50,
    baseBuyRef: 4,
    score: 3,
    combos: [
      { effect: "Fire Horns", sheen: "Team Shine", ref: 40 },
      { effect: "Flames", sheen: "Hot Rod", ref: 10 },
      { effect: "Tornado", sheen: "Mean Green", ref: 6 },
    ],
  };
  const result = plan({
    slotsPerBot: 70,
    maxBuyShare: 0.2,
    bots: bots([["76561198000000001", "a", 100]]),
    items: [item, {
      sku: "god",
      name: "Too Expensive Kit",
      killstreak: true,
      buyRef: 80,
      sellRef: 90,
      baseBuyRef: 30,
      score: 9,
      combos: [{ effect: "Fire Horns", sheen: "Hot Rod", ref: 80 }],
    }],
  });
  assert.equal(result.buyCap, 20);
  decorate(result, [item], new Map(), Date.now(), 70);
  const listing = result.bots[0].listings.find((row) => row.sku === "kit");
  assert.equal(listing.buy.ref, 10);
  assert.equal(listing.combos.find((row) => row.sheen === "Team Shine").overCap, true);
  assert.match(listing.buy.note, /purr~/);
  assert.match(listing.buy.note, /base /);
  assert.match(listing.buy.note, /FL\+HR/);
  assert.doesNotMatch(listing.buy.note, /FH\+TS/);
  assert.ok(listing.buy.note.length <= 200);
  assert.match(result.skipped.find((row) => row.sku === "god").reason, /20%/);
  const buy = plainBuy("Team Shine War Paint", 280, 70);
  const sell = plainSell("Team Shine War Paint", 350, 70);
  assert.match(buy, /purr~ ✅🐈 hello/);
  assert.match(buy, /I am buying for 4 keys/);
  assert.match(buy, /🔥💖instant buy 24\/7💖🔥 say: !sell Team Shine War Paint/);
  assert.match(sell, /I am selling for 5 keys/);
  assert.match(sell, /say: !buy Team Shine War Paint/);
  const long = plainBuy("Non-Craftable Professional Killstreak Crusader's Crossbow Kit", 3.33, 70);
  assert.ok(buy.length <= DETAIL_MAX && sell.length <= DETAIL_MAX && long.length <= DETAIL_MAX);
});


test("owned junk is sell-only and stays on the bot that holds it", () => {
  const result = plan({
    slotsPerBot: 70,
    bots: bots([
      ["76561198000000001", "a", 50, { junk: 1 }],
      ["76561198000000002", "b", 80],
    ]),
    items: [{ sku: "junk", name: "Junk", buyRef: 1, sellRef: 2, score: 0 }],
  });
  const owner = result.bots.find((bot) => bot.listings.length);
  assert.equal(owner.steamid, "76561198000000001");
  assert.equal(owner.listings[0].mode, "sell");
  assert.equal(owner.listings[0].buy, null);
});

test("owned profitable item is a bank and each sku has one owner", () => {
  const result = plan({
    slotsPerBot: 70,
    bots: bots([
      ["76561198000000001", "a", 40, { kit: 1 }],
      ["76561198000000002", "b", 40, { kit: 1 }],
    ]),
    items: [{ sku: "kit", name: "Kit", buyRef: 4, sellRef: 8, score: 2 }],
  });
  const owners = result.bots.filter((bot) => bot.listings.length);
  assert.equal(owners.length, 1);
  assert.equal(owners[0].listings[0].mode, "bank");
  assert.equal(owners[0].listings[0].buy.ref, 4);
  assert.equal(owners[0].listings[0].slots, 1);
});

test("cheap buys go to the bot with less pure", () => {
  const result = plan({
    slotsPerBot: 70,
    bots: bots([["76561198000000001", "poor", 10], ["76561198000000002", "rich", 100]]),
    items: [
      { sku: "cheap", name: "Cheap", buyRef: 2, sellRef: 4, score: 1 },
      { sku: "dear", name: "Dear", buyRef: 12, sellRef: 20, score: 1 },
    ],
  });
  const poor = result.bots.find((bot) => bot.name === "poor");
  const rich = result.bots.find((bot) => bot.name === "rich");
  assert.equal(poor.listings[0].sku, "cheap");
  assert.equal(rich.listings[0].sku, "dear");
});

test("listing slots are not left empty while profitable items remain, and stop when full", () => {
  const result = plan({
    slotsPerBot: 1,
    bots: bots([["76561198000000001", "a", 30], ["76561198000000002", "b", 30]]),
    items: [
      { sku: "a", name: "A", buyRef: 2, sellRef: 6, score: 3 },
      { sku: "b", name: "B", buyRef: 2, sellRef: 5, score: 2 },
      { sku: "c", name: "C", buyRef: 2, sellRef: 4, score: 1 },
    ],
  });
  const used = result.bots.reduce((sum, bot) => sum + bot.listings.length, 0);
  assert.equal(used, 2);
  const skus = result.bots.flatMap((bot) => bot.listings.map((row) => row.sku));
  assert.deepEqual(skus.sort(), ["a", "b"]);
});

test("pure moves only the shortfall and never both directions", () => {
  const moves = chooseMoves({
    now: Date.now(),
    history: [],
    bots: [
      { steamid: "76561198000000001", pureRef: 5, stock: {}, listings: [{ sku: "x", buy: { ref: 10 }, sells: [] }] },
      { steamid: "76561198000000002", pureRef: 40, stock: {}, listings: [{ sku: "y", buy: { ref: 2 }, sells: [] }] },
    ],
  });
  assert.equal(moves.length, 1);
  assert.equal(moves[0].kind, "pure");
  assert.equal(moves[0].from, "76561198000000002");
  assert.ok(moves[0].ref < 10);
  assert.ok(moves[0].ref > 5);
});

test("a bot that can already pay its highest buy is not topped up", () => {
  const moves = chooseMoves({
    now: Date.now(),
    history: [],
    bots: [
      { steamid: "76561198000000001", pureRef: 10, stock: {}, listings: [{ sku: "x", buy: { ref: 10 }, sells: [] }] },
      { steamid: "76561198000000002", pureRef: 40, stock: {}, listings: [{ sku: "y", buy: { ref: 40 }, sells: [] }] },
    ],
  });
  assert.equal(moves.length, 0);
});

test("stock is moved once, and a swap is not done in the same cycle", () => {
  const now = Date.now();
  const moves = chooseMoves({
    now,
    history: [],
    bots: [
      { steamid: "76561198000000001", pureRef: 20, stock: { b: 1 }, listings: [{ sku: "a", buy: null, sells: [{ ref: 3 }] }] },
      { steamid: "76561198000000002", pureRef: 20, stock: { a: 1 }, listings: [{ sku: "b", buy: null, sells: [{ ref: 3 }] }] },
    ],
  });
  assert.equal(moves.length, 1);
  const again = chooseMoves({
    now: now + 1000,
    history: [{ from: moves[0].from, to: moves[0].to, at: now, status: "pending" }],
    bots: [
      { steamid: "76561198000000001", pureRef: 20, stock: { b: 1 }, listings: [{ sku: "a", buy: null, sells: [{ ref: 3 }] }] },
      { steamid: "76561198000000002", pureRef: 20, stock: { a: 1 }, listings: [{ sku: "b", buy: null, sells: [{ ref: 3 }] }] },
    ],
  });
  assert.equal(again.length, 0);
});

test("an empty side is a counter, a higher buyback is a block even before it succeeds", () => {
  const history = [{ partner: "76561198000000009", sku: "kit", side: "sell", ref: 10, accepted: true }];
  assert.equal(reviewOffer({ emptySide: true, intent: "buy", theirRef: 99, partner: "76561198000000009", sku: "kit", history }).action, "counter");
  const attempt = reviewOffer({ emptySide: false, intent: "buy", theirRef: 12, partner: "76561198000000009", sku: "kit", history });
  assert.equal(attempt.block, true);
  assert.equal(reviewOffer({ intent: "buy", theirRef: 9, partner: "76561198000000009", sku: "kit", history }).block, false);
});

test("cost hold is a week, then 3, then 5, and it lets go after that", () => {
  const now = Date.now();
  const first = onBuy(null, { ref: 18, marketSell: 12, now });
  assert.equal(first.strikes, 1);
  assert.equal(first.lockUntil - now, 7 * DAY);
  assert.equal(sellFloor(first, 12, now + 1000).ref, 18);
  const second = onBuy(first, { ref: 18, marketSell: 12, now: first.lockUntil });
  assert.equal(second.strikes, 2);
  assert.equal(second.lockUntil - first.lockUntil, 21 * DAY);
  const third = onBuy(second, { ref: 18, marketSell: 12, now: second.lockUntil });
  assert.equal(third.strikes, 3);
  assert.equal(third.lockUntil - second.lockUntil, 35 * DAY);
  assert.equal(sellFloor(third, 12, third.lockUntil + 1).ref, 12);
  const fair = onBuy(null, { ref: 8, marketSell: 12, now });
  assert.equal(fair.strikes, 0);
  assert.equal(sellFloor(fair, 12, now + 1000).ref, 12);
  assert.equal(sellFloor(fair, 7, now + 1000).ref, 8);
});

test("killstreak buy note keeps the base, a combo, and the command inside 200", () => {
  const combos = [];
  const effects = ["Fire Horns", "Tornado", "Flames", "Incinerator"];
  const sheens = ["Team Shine", "Hot Rod", "Villainous Violet", "Mandarin"];
  let ref = 80;
  for (const effect of effects) {
    for (const sheen of sheens) combos.push({ effect, sheen, ref: ref-- });
  }
  const note = buyNote({
    name: "Non-Craftable Professional Killstreak Crusader's Crossbow Kit",
    baseRef: 3.33,
    combos,
    keyRef: 70,
  });
  assert.ok(note.length <= DETAIL_MAX);
  assert.match(note, /base /);
  assert.match(note, /FH\+TS/);
  assert.match(note, /say: !sell /);
  const sell = sellNote({
    name: "Professional Killstreak Flare Gun Kit",
    effect: "Fire Horns",
    sheen: "Agonizing Emerald",
    ref: 20,
    keyRef: 70,
  });
  assert.ok(sell.length <= DETAIL_MAX);
  assert.match(sell, /FH\+AE/);
  assert.match(sell, /say: !buy /);
});

test("the socket rejects a bad token and sends listings after hello", async () => {
  const store = memoryStore();
  const app = createApp(store, {
    token: "secret-token",
    steamids: ["76561198000000001"],
    startupDelayMs: 40,
    tickMs: 60 * 60 * 1000,
  });
  await new Promise((resolve) => app.server.listen(0, resolve));
  const port = app.server.address().port;
  const base = "http://127.0.0.1:" + port;

  const health = await fetch(base + "/health");
  assert.equal(health.status, 200);
  const denied = await fetch(base + "/prices", { method: "POST", body: "{}" });
  assert.equal(denied.status, 401);
  const priced = await fetch(base + "/prices", {
    method: "POST",
    headers: { authorization: "Bearer secret-token", "content-type": "application/json" },
    body: JSON.stringify({ keyRef: 70, items: [{ sku: "paint", name: "Paint", buyRef: 4, sellRef: 8, score: 2 }] }),
  });
  assert.equal(priced.status, 200);

  await new Promise((resolve, reject) => {
    const bad = new WebSocket("ws://127.0.0.1:" + port + "/bot");
    bad.on("open", () => bad.send(JSON.stringify({ type: "hello", token: "nope", steamid: "76561198000000001" })));
    bad.on("close", (code) => {
      assert.equal(code, 4001);
      resolve();
    });
    bad.on("error", () => {});
    setTimeout(() => reject(new Error("bad socket stayed open")), 2000);
  });

  const sync = await new Promise((resolve, reject) => {
    const good = new WebSocket("ws://127.0.0.1:" + port + "/bot");
    good.on("open", () => {
      good.send(JSON.stringify({ type: "hello", token: "secret-token", steamid: "76561198000000001", name: "a" }));
      setTimeout(() => good.send(JSON.stringify({ type: "state", pureRef: 30, stock: {} })), 30);
    });
    good.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "sync" && msg.listings.length) {
        good.close();
        resolve(msg);
      }
    });
    good.on("error", reject);
    setTimeout(() => reject(new Error("no listings")), 2000);
  });

  assert.equal(sync.listings[0].sku, "paint");
  assert.equal(sync.listings[0].mode, "buy");
  assert.equal(sync.keyRef, 70);
  assert.equal(sync.listings[0].buy.ref, 4);
  assert.ok(Array.isArray(sync.moves));
  app.close();
  await new Promise((resolve) => setTimeout(resolve, 50));
});

test("a live price updates the owning bot, including killstreak combos, and does not move it", async () => {
  const store = memoryStore();
  const app = createApp(store, {
    token: "secret-token",
    steamids: ["76561198000000001"],
    startupDelayMs: 40,
    tickMs: 60 * 60 * 1000,
  });
  await new Promise((resolve) => app.server.listen(0, resolve));
  const port = app.server.address().port;
  const base = "http://127.0.0.1:" + port;
  await fetch(base + "/prices", {
    method: "POST",
    headers: { authorization: "Bearer secret-token", "content-type": "application/json" },
    body: JSON.stringify({
      keyRef: 70,
      items: [{
        sku: "kit",
        name: "Professional Killstreak Rocket Launcher Kit",
        buyRef: 50,
        sellRef: 20,
        baseBuyRef: 20,
        score: 0.5,
        killstreak: true,
        combos: [
          { effect: "Fire Horns", sheen: "Team Shine", ref: 50 },
          { effect: "Fire Horns", sheen: "Hot Rod", ref: 20 },
        ],
        ownedCombos: [
          { effect: "Fire Horns", sheen: "Team Shine", sellRef: 70, count: 1 },
        ],
      }, {
        sku: "paint",
        name: "Leopard Printed War Paint",
        buyRef: 10,
        sellRef: 18,
        score: 0.8,
      }],
    }),
  });

  const ws = new WebSocket("ws://127.0.0.1:" + port + "/bot");
  const price = await new Promise((resolve, reject) => {
    ws.on("open", () => {
      ws.send(JSON.stringify({ type: "hello", token: "secret-token", steamid: "76561198000000001", name: "a" }));
      setTimeout(() => ws.send(JSON.stringify({ type: "state", pureRef: 400, stock: { kit: 1 } })), 30);
    });
    ws.on("message", async (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type !== "sync" || !msg.listings.length) return;
      const response = await fetch(base + "/price", {
        method: "POST",
        headers: { authorization: "Bearer secret-token", "content-type": "application/json" },
        body: JSON.stringify({
          sku: "kit",
          name: "Professional Killstreak Rocket Launcher Kit",
          killstreak: true,
          keyRef: 72,
          buyRef: 60,
          sellRef: 22,
          baseBuyRef: 22,
          baseSellRef: 30,
          score: 0.4,
          combos: [
            { effect: "Fire Horns", sheen: "Team Shine", ref: 60 },
            { effect: "Fire Horns", sheen: "Hot Rod", ref: 22 },
          ],
          sellCombos: [
            { effect: "Fire Horns", sheen: "Team Shine", ref: 80 },
          ],
        }),
      });
      assert.equal(response.status, 200);
    });
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "price") resolve(msg);
    });
    ws.on("error", reject);
    setTimeout(() => reject(new Error("no live price")), 2000);
  });

  assert.equal(price.listing.sku, "kit");
  assert.equal(price.listing.buy.ref, 60);
  assert.equal(price.listing.baseBuyRef, 22);
  assert.equal(price.listing.combos.find((row) => row.sheen === "Team Shine").ref, 60);
  assert.equal(price.listing.sells.find((row) => row.sheen === "Team Shine").ref, 80);
  assert.equal(price.keyRef, 72);
  const saved = await store.plan();
  assert.equal(saved.body.bots[0].steamid, "76561198000000001");
  const kit = saved.body.bots[0].listings.find((row) => row.sku === "kit");
  const paint = saved.body.bots[0].listings.find((row) => row.sku === "paint");
  assert.equal(kit.buy.ref, 60);
  assert.equal(paint.buy.ref, 10);
  assert.ok(paint.combos.length === 0);
  ws.close();
  app.close();
  await new Promise((resolve) => setTimeout(resolve, 50));
});

test("offer to buy the item back higher is stored as a block", async () => {
  const store = memoryStore();
  await store.addTrade({ partner: "76561198000000009", sku: "kit", side: "sell", ref: 10, accepted: true });
  const app = createApp(store, { token: "secret-token", steamids: ["76561198000000001"], tickMs: 60 * 60 * 1000, startupDelayMs: 60000 });
  await new Promise((resolve) => app.server.listen(0, resolve));
  const port = app.server.address().port;
  const result = await new Promise((resolve, reject) => {
    const ws = new WebSocket("ws://127.0.0.1:" + port + "/bot");
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello", token: "secret-token", steamid: "76561198000000001" })));
    let ready = false;
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "sync" && !ready) {
        ready = true;
        ws.send(JSON.stringify({ type: "offer", id: 1, partner: "76561198000000009", sku: "kit", intent: "buy", theirRef: 14, emptySide: false }));
      } else if (msg.type === "offer-result") {
        ws.close();
        resolve(msg);
      }
    });
    setTimeout(() => reject(new Error("no offer result")), 2000);
  });
  assert.equal(result.action, "block");
  const blocked = await store.blacklist();
  assert.equal(blocked[0].steamid, "76561198000000009");
  app.close();
});

test("reassign buys the scorer's item, not the one with the bigger pricer margin", async () => {
  const http = require("http");
  const scorer = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      items: [
        { name: "Paint", score: 4 },
        { name: "Dull", score: 0 },
      ],
    }));
  });
  await new Promise((resolve) => scorer.listen(0, "127.0.0.1", resolve));
  const store = memoryStore();
  const app = createApp(store, {
    token: "secret-token",
    steamids: ["76561198000000001"],
    startupDelayMs: 40,
    tickMs: 60 * 60 * 1000,
    slotsPerBot: 5,
    scorerUrl: "http://127.0.0.1:" + scorer.address().port + "/top?n=100000",
  });
  await new Promise((resolve) => app.server.listen(0, resolve));
  const port = app.server.address().port;
  await fetch("http://127.0.0.1:" + port + "/prices", {
    method: "POST",
    headers: { authorization: "Bearer secret-token", "content-type": "application/json" },
    body: JSON.stringify({
      keyRef: 70,
      items: [
        { sku: "dull", name: "Dull", buyRef: 2, sellRef: 20, score: 99 },
        { sku: "paint", name: "Paint", buyRef: 2, sellRef: 3, score: 0.01 },
      ],
    }),
  });
  const sync = await new Promise((resolve, reject) => {
    const ws = new WebSocket("ws://127.0.0.1:" + port + "/bot");
    ws.on("open", () => {
      ws.send(JSON.stringify({ type: "hello", token: "secret-token", steamid: "76561198000000001", name: "a" }));
      setTimeout(() => ws.send(JSON.stringify({ type: "state", pureRef: 400, stock: {} })), 30);
    });
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "sync" && msg.listings.length) {
        ws.close();
        resolve(msg);
      }
    });
    ws.on("error", reject);
    setTimeout(() => reject(new Error("no assignment")), 2000);
  });
  assert.deepEqual(sync.listings.map((row) => row.sku), ["paint"]);
  const saved = await store.prices();
  assert.equal(saved.items.find((row) => row.sku === "paint").score, 4);
  assert.equal(saved.items.find((row) => row.sku === "dull").score, 0);
  app.close();
  scorer.close();
});
