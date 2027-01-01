"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const gate = require("./gate");

const SKU = "6526;6;uncraftable;kt-3;td-18";

function listing() {
  return {
    sku: SKU,
    name: "Non-Craftable Professional Killstreak Rocket Launcher Kit",
    killstreak: true,
    max: 1,
    baseBuyRef: 4,
    buy: { ref: 20 },
    combos: [
      { effect: "Fire Horns", sheen: "Team Shine", ref: 20 },
      { effect: "Flames", sheen: "Hot Rod", ref: 6 },
    ],
    sells: [{ effect: "Fire Horns", sheen: "Team Shine", ref: 22 }],
  };
}

function offer(extra) {
  return Object.assign({
    partner: "76561198000000009",
    me: "76561198000000001",
    blacklist: [],
    ourBots: ["76561198000000001", "76561198000000002"],
    moves: [],
    keyRef: 60,
    listings: [listing()],
    ourGoods: [],
    theirGoods: [],
    ourPure: {},
    theirPure: {},
  }, extra);
}

function kit(sheen, effect) {
  return { sku: SKU, assetid: "1", sheen, effect };
}

test("a cheap combo is not bought at the headline price", () => {
  const result = gate.review(offer({
    theirGoods: [kit(7, 2005)],
    ourPure: { refined: 20 },
  }));
  assert.equal(result.action, "counter");
  assert.equal(result.ourPayScrap, gate.toScrap(6));
  assert.notEqual(result.action, "accept");
});

test("the same cheap combo is accepted at its own price", () => {
  const result = gate.review(offer({
    theirGoods: [kit(7, 2005)],
    ourPure: { refined: 6 },
  }));
  assert.equal(result.action, "accept");
  assert.equal(result.report[0].ref, 6);
});

test("an unlisted combo is bought at the base, never the headline", () => {
  const result = gate.review(offer({
    theirGoods: [kit(1, 2003)],
    ourPure: { refined: 20 },
  }));
  assert.equal(result.action, "counter");
  assert.equal(result.ourPayScrap, gate.toScrap(4));
  const fair = gate.review(offer({
    theirGoods: [kit(1, 2003)],
    ourPure: { refined: 4 },
  }));
  assert.equal(fair.action, "accept");
});

test("a base kit uses the base buy, not the headline", () => {
  const high = gate.review(offer({ theirGoods: [kit(null, null)], ourPure: { refined: 20 } }));
  const fair = gate.review(offer({ theirGoods: [kit(null, null)], ourPure: { refined: 4 } }));
  assert.equal(high.action, "counter");
  assert.equal(high.ourPayScrap, gate.toScrap(4));
  assert.equal(fair.action, "accept");
});

test("a god combo we own is not sold at the base price", () => {
  const result = gate.review(offer({
    ourGoods: [kit(1, 2002)],
    theirPure: { refined: 4 },
  }));
  assert.equal(result.action, "counter");
  assert.equal(result.theirPayScrap, gate.toScrap(22));
});

test("that god combo is accepted at its sell price and when they overpay", () => {
  assert.equal(gate.review(offer({ ourGoods: [kit(1, 2002)], theirPure: { refined: 22 } })).action, "accept");
  assert.equal(gate.review(offer({ ourGoods: [kit(1, 2002)], theirPure: { refined: 30 } })).action, "accept");
});

test("asking for our item with an empty side is a counter, not a block", () => {
  const result = gate.review(offer({ ourGoods: [kit(1, 2002)] }));
  assert.equal(result.action, "counter");
  assert.equal(result.checks.length, 0);
});

test("a buyback attempt reports the price they asked, which is the headline", () => {
  const result = gate.review(offer({
    theirGoods: [kit(7, 2005)],
    ourPure: { refined: 20 },
  }));
  assert.equal(result.checks[0].intent, "buy");
  assert.equal(result.checks[0].theirRef, 20);
  assert.equal(result.checks[0].partner, "76561198000000009");
  assert.equal(result.checks[0].emptySide, false);
});

test("a blacklisted partner is declined even at a fair price", () => {
  const result = gate.review(offer({
    blacklist: ["76561198000000009"],
    theirGoods: [kit(7, 2005)],
    ourPure: { refined: 6 },
  }));
  assert.equal(result.reason, "BLACKLIST");
});

test("another of our bots can only complete the exact move", () => {
  const bad = gate.review(offer({
    partner: "76561198000000002",
    theirGoods: [kit(7, 2005)],
  }));
  assert.equal(bad.reason, "BOT_OFFER");
  const good = gate.review(offer({
    partner: "76561198000000002",
    theirGoods: [{ sku: "16310;15;w2;pk310", assetid: "9", sheen: null, effect: null }],
    moves: [{ id: 4, role: "receive", from: "76561198000000002", to: "76561198000000001", kind: "stock", sku: "16310;15;w2;pk310", count: 1, ref: 0 }],
  }));
  assert.equal(good.action, "accept");
  assert.equal(good.reason, "MOVE_STOCK");
  const extra = gate.review(offer({
    partner: "76561198000000002",
    theirPure: { refined: 5 },
    moves: [{ id: 5, role: "receive", from: "76561198000000002", to: "76561198000000001", kind: "pure", sku: "", count: 0, ref: 3 }],
  }));
  assert.equal(extra.action, "accept");
  assert.equal(extra.reason, "MOVE_PURE");
  const short = gate.review(offer({
    partner: "76561198000000002",
    theirPure: { refined: 1 },
    moves: [{ id: 6, role: "receive", from: "76561198000000002", to: "76561198000000001", kind: "pure", sku: "", count: 0, ref: 3 }],
  }));
  assert.equal(short.reason, "BOT_OFFER");
});

test("a stock move is accepted when only the sku flags differ", () => {
  const move = {
    id: 4,
    role: "receive",
    from: "76561198000000002",
    to: "76561198000000001",
    kind: "stock",
    sku: "16310;15;w2;pk310",
    count: 1,
    ref: 0,
  };
  const good = gate.review(offer({
    partner: "76561198000000002",
    theirGoods: [{ sku: "16310;15;w2;pk310;festive", assetid: "9", sheen: null, effect: null }],
    moves: [move],
  }));
  assert.equal(good.reason, "MOVE_STOCK");
  const wrong = gate.review(offer({
    partner: "76561198000000002",
    theirGoods: [{ sku: "6526;6", assetid: "9", sheen: null, effect: null }],
    moves: [move],
  }));
  assert.equal(wrong.reason, "BOT_OFFER");
  const unnamed = gate.review(offer({
    partner: "76561198000000007",
    ourBots: ["76561198000000001"],
    theirGoods: [{ sku: "16310;15;w2;pk310;ks-1", assetid: "9", sheen: null, effect: null }],
    moves: [{ id: 8, role: "receive", from: "76561198000000007", to: "76561198000000001", kind: "stock", sku: "16310;15;w2", count: 1, ref: 0 }],
  }));
  assert.equal(unnamed.reason, "MOVE_STOCK");
});

test("keys are worthless until we know the key price, and payment never rounds up", () => {
  const nokey = gate.review(offer({
    keyRef: 0,
    theirGoods: [kit(7, 2005)],
    ourPure: { keys: 1 },
  }));
  assert.equal(nokey.reason, "NO_KEY_PRICE");
  const split = gate.splitPayment(gate.toScrap(6.11), gate.toScrap(60));
  assert.equal(split.keys, 0);
  assert.ok(split.metalScrap <= gate.toScrap(6.11));
  const many = gate.splitPayment(gate.toScrap(125), gate.toScrap(60));
  assert.equal(many.keys, 2);
  assert.equal(many.metalScrap, gate.toScrap(5));
});

test("descriptions and attribute floats identify the combo", () => {
  const text = gate.readCombo({ lines: ["Sheen: Hot Rod", "Killstreaker: Flames"] });
  assert.deepEqual(text, { sheen: 7, effect: 2005 });
  const bytes = Buffer.alloc(4);
  bytes.writeFloatLE(6);
  const attr = gate.readCombo({
    lines: ["Sheen: Team Shine"],
    attributes: [{ def_index: 2014, value_bytes: { data: [...bytes] } }, { defindex: 2013, float_value: 2002 }],
  });
  assert.deepEqual(attr, { sheen: 6, effect: 2002 });
});

test("a normal item ignores sheen and uses its own buy and sell", () => {
  const paint = {
    sku: "16310;15;w2;pk310",
    killstreak: false,
    buy: { ref: 12 },
    sells: [{ ref: 18 }],
    combos: [],
    baseBuyRef: 0,
  };
  const bought = gate.review(offer({
    listings: [paint],
    theirGoods: [{ sku: paint.sku, assetid: "3", sheen: 1, effect: 2002 }],
    ourPure: { refined: 12 },
  }));
  assert.equal(bought.action, "accept");
  const sold = gate.review(offer({
    listings: [paint],
    ourGoods: [{ sku: paint.sku, assetid: "4", sheen: null, effect: null }],
    theirPure: { refined: 10 },
  }));
  assert.equal(sold.action, "counter");
  assert.equal(sold.theirPayScrap, gate.toScrap(18));
});

test("pickPure refuses to invent metal the bot does not have", () => {
  assert.equal(gate.pickPure({ "5002;6": ["a"] }, { refined: 2, keys: 0, reclaimed: 0, scrap: 0 }), null);
  const got = gate.pickPure({ "5002;6": ["a", "b"], "5021;6": [] }, { refined: 1, keys: 0, reclaimed: 0, scrap: 0 });
  assert.deepEqual(got.refined, ["a"]);
});

test("a counter pays the exact combo and never the headline", () => {
  const result = gate.review(offer({
    theirGoods: [kit(7, 2005)],
    ourPure: { refined: 20 },
  }));
  const paid = result.pay.our.keys * gate.toScrap(60)
    + result.pay.our.refined * 9
    + result.pay.our.reclaimed * 3
    + result.pay.our.scrap;
  assert.equal(paid, result.ourPayScrap);
  assert.equal(paid, gate.toScrap(6));
  assert.equal(gate.afterManager(result, "ok"), "counter");
  assert.equal(gate.afterManager(result, "error"), "decline");
  assert.equal(gate.afterManager(result, "block"), "decline");
  const fair = gate.review(offer({ theirGoods: [kit(7, 2005)], ourPure: { refined: 6 } }));
  assert.equal(gate.afterManager(fair, "error"), "decline");
  assert.equal(gate.afterManager(fair, "ok"), "accept");
  const sell = gate.review(offer({ ourGoods: [kit(1, 2002)] }));
  assert.equal(sell.checks.length, 0);
  assert.equal(gate.afterManager(sell, "error"), "counter");
});

test("attribute floats beat a description that names a more expensive combo", () => {
  const sheen = Buffer.alloc(4);
  const effect = Buffer.alloc(4);
  sheen.writeFloatLE(7);
  effect.writeFloatLE(2005);
  const combo = gate.readCombo({
    lines: ["Sheen: Team Shine", "Killstreaker: Fire Horns"],
    attributes: [
      { defindex: 2014, value_bytes: sheen },
      { defindex: 2013, value_bytes: effect },
    ],
  });
  assert.deepEqual(combo, { sheen: 7, effect: 2005 });
  const result = gate.review(offer({
    theirGoods: [{ sku: SKU, assetid: "8", sheen: combo.sheen, effect: combo.effect }],
    ourPure: { refined: 20 },
  }));
  assert.equal(result.action, "counter");
  assert.equal(result.ourPayScrap, gate.toScrap(6));
});

test("a sheen without its effect is declined, not bought as the base or the headline", () => {
  const result = gate.review(offer({
    theirGoods: [{ sku: SKU, assetid: "8", sheen: 7, effect: null }],
    ourPure: { refined: 4 },
  }));
  assert.equal(result.reason, "UNPRICED_BUY");
});

test("two priced combos are added, and a half-identified combo declines the offer", () => {
  const over = gate.review(offer({
    theirGoods: [
      { sku: SKU, assetid: "1", sheen: 7, effect: 2005 },
      { sku: SKU, assetid: "2", sheen: 1, effect: 2002 },
    ],
    ourPure: { refined: 30 },
  }));
  assert.equal(over.action, "counter");
  assert.equal(over.ourPayScrap, gate.toScrap(26));
  const exact = gate.review(offer({
    theirGoods: [
      { sku: SKU, assetid: "1", sheen: 7, effect: 2005 },
      { sku: SKU, assetid: "2", sheen: 1, effect: 2002 },
    ],
    ourPure: { refined: 26 },
  }));
  assert.equal(exact.action, "accept");
  const cheap = gate.review(offer({
    theirGoods: [
      { sku: SKU, assetid: "1", sheen: 7, effect: 2005 },
      { sku: SKU, assetid: "2", sheen: 1, effect: 2002 },
    ],
    ourPure: { refined: 20 },
  }));
  assert.equal(cheap.action, "accept");
  const unlisted = gate.review(offer({
    theirGoods: [
      { sku: SKU, assetid: "1", sheen: 7, effect: 2005 },
      { sku: SKU, assetid: "2", sheen: 1, effect: 2003 },
    ],
    ourPure: { refined: 30 },
  }));
  assert.equal(unlisted.action, "counter");
  assert.equal(unlisted.ourPayScrap, gate.toScrap(10));
  const bad = gate.review(offer({
    theirGoods: [
      { sku: SKU, assetid: "1", sheen: 7, effect: 2005 },
      { sku: SKU, assetid: "2", sheen: 1, effect: null },
    ],
    ourPure: { refined: 26 },
  }));
  assert.equal(bad.reason, "UNPRICED_BUY");
});

test("the stock fallback cannot pay the headline or undersell a god combo", () => {
  const row = listing();
  assert.equal(gate.floorBuy(row), 4);
  assert.equal(gate.ceilSell(row), 22);
  assert.ok(gate.floorBuy(row) < row.buy.ref);
});

test("the same asset twice is declined", () => {
  const result = gate.review(offer({
    theirGoods: [kit(7, 2005), { sku: SKU, assetid: "1", sheen: 1, effect: 2002 }],
    ourPure: { refined: 26 },
  }));
  assert.equal(result.reason, "BAD_ITEMS");
});

test("a combo over the bank cap is declined at that price, and a smaller ask is accepted", () => {
  const key = 60;
  const row = {
    sku: SKU,
    name: "Professional Killstreak Rocket Launcher Kit",
    killstreak: true,
    baseBuyRef: 4 * key,
    buy: { ref: 4 * key },
    combos: [
      { effect: "Fire Horns", sheen: "Team Shine", ref: 6 * key, overCap: true },
      { effect: "Flames", sheen: "Hot Rod", ref: 2 * key },
    ],
    sells: [{ effect: "Fire Horns", sheen: "Team Shine", ref: 8 * key }],
  };
  const common = { listings: [row], keyRef: key, buyCap: 5 * key };
  const bargain = gate.review(offer(Object.assign({
    theirGoods: [kit(1, 2002)],
    ourPure: { keys: 2 },
  }, common)));
  assert.equal(bargain.action, "accept");
  assert.equal(bargain.pay, undefined);
  const asked = gate.review(offer(Object.assign({
    theirGoods: [kit(1, 2002)],
    ourPure: { keys: 6 },
  }, common)));
  assert.equal(asked.reason, "OVER_CAP");
  const stillInside = gate.review(offer(Object.assign({
    theirGoods: [kit(1, 2002)],
    ourPure: { keys: 4 },
  }, common)));
  assert.equal(stillInside.action, "accept");
});

test("paying less than a buy, or more than a sell, is accepted and never countered", () => {
  const key = 60;
  const paint = {
    sku: "16310;15;w2;pk310",
    killstreak: false,
    buy: { ref: 4 * key },
    sells: [{ ref: 5 * key }],
  };
  const common = { listings: [paint], keyRef: key, buyCap: 5 * key };
  const item = { sku: paint.sku, assetid: "3", sheen: null, effect: null };
  assert.equal(gate.review(offer(Object.assign({ theirGoods: [item], ourPure: { keys: 1 } }, common))).action, "accept");
  const greedy = gate.review(offer(Object.assign({ theirGoods: [item], ourPure: { keys: 8 } }, common)));
  assert.equal(greedy.action, "counter");
  assert.equal(greedy.pay.our.keys, 4);
  assert.equal(gate.review(offer(Object.assign({ ourGoods: [item], theirPure: { keys: 10 } }, common))).action, "accept");
  const lowball = gate.review(offer(Object.assign({ ourGoods: [item], theirPure: { keys: 2 } }, common)));
  assert.equal(lowball.action, "counter");
  assert.equal(lowball.pay.their.keys, 5);
});

test("hypno-beam mandarin asked at 3 keys 38 ref is accepted, not countered up to 3 keys 42", () => {
  const key = 62;
  const sheet = 3 * key + 42;
  const row = {
    sku: SKU,
    name: "Professional Killstreak Bushwacka Kit",
    killstreak: true,
    baseBuyRef: 2 * key,
    buy: { ref: sheet },
    combos: [{ effect: "Hypno Beam", sheen: "Mandarin", ref: sheet }],
    sells: [],
  };
  const bargain = gate.review(offer({
    listings: [row],
    keyRef: key,
    buyCap: 10 * key,
    theirGoods: [{ sku: SKU, assetid: "1", sheen: 3, effect: 2008 }],
    ourPure: { keys: 3, refined: 38 },
  }));
  assert.equal(bargain.action, "accept");
  assert.equal(bargain.pay, undefined);
  const greedy = gate.review(offer({
    listings: [row],
    keyRef: key,
    buyCap: 10 * key,
    theirGoods: [{ sku: SKU, assetid: "1", sheen: 3, effect: 2008 }],
    ourPure: { keys: 3, refined: 50 },
  }));
  assert.equal(greedy.action, "counter");
  assert.equal(greedy.pay.our.keys, 3);
  assert.ok(greedy.pay.our.refined <= 42);
});
