"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const price = require("../lib/price");

const NOW = Date.now();

test("Steam Community Market network calls are absent from the app", () => {
  const root = path.join(__dirname, "..");
  const checker = fs.readFileSync(path.join(root, "priceChecker.js"), "utf8");
  const engine = fs.readFileSync(path.join(root, "PricerEngine2.js"), "utf8");
  const pricing = fs.readFileSync(path.join(root, "lib", "price.js"), "utf8");

  for (const source of [checker, engine, pricing]) {
    assert.equal(source.includes("steamcommunity.com/market/priceoverview"), false);
    assert.equal(source.includes("getSteamMarketPricesForSku"), false);
  }
});

test("BPTF key quote parser accepts compact and spaced k formats", () => {
  assert.equal(price.parseExplicitKeyQuote("Buying for 7k"), 7);
  assert.equal(price.parseExplicitKeyQuote("offer: 5 k"), 5);
  assert.equal(price.parseExplicitKeyQuote("will pay 2.5K"), 2.5);
  assert.equal(price.parseExplicitKeyQuote("no key quote here"), null);
  assert.equal(price.parseExplicitKeyQuote("6k or 7k"), null);
});

test("BPTF USD conversion uses explicit k quote first, otherwise half a key per dollar", () => {
  const keyRef = 60;
  assert.equal(price.bptfUsdToRef(1, keyRef), 30);
  assert.equal(price.bptfUsdToRef(10, keyRef), 300);
  assert.equal(price.bptfUsdToRef(1, keyRef, "offering 7k"), 420);
  assert.equal(price.bptfUsdToRef(1, keyRef, "offer: 5 k"), 300);
});

test("Steam Market USD inputs are ignored and cannot influence BPTF pricing", () => {
  const base = {
    keyRef: 60,
    buys: [{ ref: 90, steamid: "buyer-A" }, { ref: 89, steamid: "buyer-B" }],
    sells: [{ ref: 120, steamid: "seller-A" }, { ref: 121, steamid: "seller-B" }],
    pricedbBuy: 0,
    pricedbSell: 0
  };
  const withoutSteam = price.priceOne(base);
  const withMisleadingSteam = price.priceOne({
    ...base,
    steamLowestUsd: 999,
    steamMedianUsd: 999,
    steamKeyLowestUsd: 1,
    steamKeyMedianUsd: 1
  });

  assert.deepEqual(withMisleadingSteam.maxBuy, withoutSteam.maxBuy);
  assert.deepEqual(withMisleadingSteam.minSell, withoutSteam.minSell);
  assert.deepEqual(withMisleadingSteam.defaultBuy, withoutSteam.defaultBuy);
  assert.deepEqual(withMisleadingSteam.defaultSell, withoutSteam.defaultSell);
  assert.equal(withMisleadingSteam.source, withoutSteam.source);
  assert.equal("steamMarketToRef" in price, false);
});

test("USD listings enter the pricing calculation once and keep explicit key quotes", () => {
  const result = price.priceOne({
    keyRef: 60,
    buys: [],
    sells: [],
    usdBuys: [
      { usd: 1, details: "Buying for 7k", steamid: "buyer-A" },
      { usd: 1, details: "Buying for 7k", steamid: "buyer-B" }
    ],
    usdSells: [
      { usd: 1, details: "Selling for 8k", steamid: "seller-A" },
      { usd: 1, details: "Selling for 8k", steamid: "seller-B" }
    ],
    pricedbBuy: 0,
    pricedbSell: 0
  });

  assert.deepEqual(result.buys, [420, 420]);
  assert.deepEqual(result.sells, [480, 480]);
  assert.equal(result.source, "backpack-usd");
});

test("without PriceDB, a listing needs support from two distinct SteamIDs", () => {
  const oneSeller = price.trustBook({
    sells: [{ ref: 100, steamid: "A" }],
    buys: [{ ref: 90, steamid: "B" }]
  });
  assert.equal(oneSeller.sells.length, 0);
  assert.equal(oneSeller.buys.length, 0);
  assert.equal(oneSeller.thinSells, true);
  assert.equal(oneSeller.thinBuys, true);

  const duplicateAccount = price.trustBook({
    sells: [{ ref: 100, steamid: "A" }, { ref: 101, steamid: "A" }],
    buys: [{ ref: 90, steamid: "B" }, { ref: 89, steamid: "B" }]
  });
  assert.equal(duplicateAccount.sells.length, 0);
  assert.equal(duplicateAccount.buys.length, 0);

  const independentAccounts = price.trustBook({
    sells: [{ ref: 100, steamid: "A" }, { ref: 101, steamid: "B" }],
    buys: [{ ref: 90, steamid: "C" }, { ref: 89, steamid: "D" }]
  });
  assert.equal(independentAccounts.sells.length, 2);
  assert.equal(independentAccounts.buys.length, 2);
});

test("buy bait thresholds compare against PriceDB buy, not PriceDB sell", () => {
  const twoBuyers = [
    { ref: 105, steamid: "buyer-A" },
    { ref: 105, steamid: "buyer-B" }
  ];

  // 105 is 5% above the 100-ref PriceDB buy, so it needs 3 distinct buyers.
  // The much higher 200-ref sell reference must not make this order automatically trusted.
  const insufficientSupport = price.trustBook({
    buys: twoBuyers,
    sells: [],
    pricedbBuy: 100,
    pricedbSell: 200
  });
  assert.equal(insufficientSupport.buys.length, 0);
  assert.equal(insufficientSupport.droppedBuys.length, 2);

  const enoughSupport = price.trustBook({
    buys: [...twoBuyers, { ref: 105, steamid: "buyer-C" }],
    sells: [],
    pricedbBuy: 100,
    pricedbSell: 200
  });
  assert.equal(enoughSupport.buys.length, 3);
});

test("extreme buy-order outlier ceiling is anchored to PriceDB buy", () => {
  const result = price.priceOne({
    keyRef: 60,
    buys: [
      { ref: 250, steamid: "buyer-A" },
      { ref: 250, steamid: "buyer-B" },
      { ref: 250, steamid: "buyer-C" },
      { ref: 250, steamid: "buyer-D" }
    ],
    sells: [],
    pricedbBuy: 100,
    pricedbSell: 1000
  });
  assert.equal(result.buys.includes(250), false);
  assert.ok(result.warnings.some((warning) => warning.includes("effective buy-side reference")));
});

test("a missing PriceDB buy reference does not borrow the sell reference", () => {
  const result = price.trustBook({
    buys: [{ ref: 90, steamid: "buyer-A" }],
    sells: [],
    pricedbBuy: 0,
    pricedbSell: 200
  });
  assert.equal(result.buys.length, 0);
  assert.equal(result.thinBuys, true);
});

test("sell bait thresholds continue to compare against PriceDB sell", () => {
  const result = price.trustBook({
    buys: [],
    sells: [{ ref: 80, steamid: "seller-A" }],
    pricedbBuy: 50,
    pricedbSell: 100
  });
  // 80 is 20% below PriceDB sell and needs two independent sellers.
  assert.equal(result.sells.length, 0);
  assert.equal(result.droppedSells.length, 1);
});

test("daily market snapshots use the buy-side PriceDB reference for buyer validation", () => {
  const snapshot = price.dailyMarketSnapshot({
    keyRef: 60,
    buys: [
      { ref: 105, steamid: "buyer-A" },
      { ref: 105, steamid: "buyer-B" }
    ],
    sells: [],
    pricedbBuy: 100,
    pricedbSell: 200
  });
  assert.equal(snapshot.buy.ref, 0);
});

test("history uses persisted seen_count and first/last timestamps", () => {
  const first = NOW - 2 * 24 * 60 * 60 * 1000;
  const last = NOW - 1000;
  const folded = price.foldHistory([{
    listing_id: "listing-1",
    intent: "sell",
    ref: 100,
    steamid: "A",
    seenAt: last,
    firstSeen: first,
    lastSeen: last,
    seenCount: 9
  }], [], []);
  assert.equal(folded.past.length, 1);
  assert.equal(folded.past[0].count, 9);
  assert.equal(folded.past[0].first, first);
  assert.equal(folded.past[0].last, last);
  assert.equal(folded.past[0].days.size, 2);
});

test("representative sell cluster ignores a distant expensive ask", () => {
  const sellers = [
    { ref: 100, steamid: "A" },
    { ref: 101, steamid: "B" },
    { ref: 102, steamid: "C" },
    { ref: 500, steamid: "D" }
  ];
  const clustered = price.representativeSellCluster(sellers, 100, 100);
  assert.equal(clustered.ref, 101);
  assert.equal(clustered.count, 3);
  assert.equal(clustered.steamids, 3);
});

test("representative sell cluster is rejected when it exceeds both DB and history ceilings", () => {
  const sellers = [
    { ref: 160, steamid: "A" },
    { ref: 161, steamid: "B" },
    { ref: 162, steamid: "C" }
  ];
  const clustered = price.representativeSellCluster(sellers, 100, 100);
  assert.equal(clustered.ref, 0);
  assert.equal(clustered.rejected, true);
});


test("profit score uses independent traders near both best prices, not distant book depth", () => {
  const near = price.opportunityScore(
    [
      { ref: 100, steamid: "buyer-A" },
      { ref: 99, steamid: "buyer-B" },
      { ref: 98, steamid: "buyer-C" }
    ],
    [
      { ref: 130, steamid: "seller-A" },
      { ref: 131, steamid: "seller-B" },
      { ref: 132, steamid: "seller-C" }
    ],
    true
  );
  const distant = price.opportunityScore(
    [
      { ref: 100, steamid: "buyer-A" },
      { ref: 1, steamid: "buyer-B" },
      { ref: 0.11, steamid: "buyer-C" }
    ],
    [
      { ref: 130, steamid: "seller-A" },
      { ref: 1000, steamid: "seller-B" },
      { ref: 2000, steamid: "seller-C" }
    ],
    true
  );
  assert.ok(near > distant);
  assert.equal(price.opportunityScore([{ ref: 100, steamid: "A" }], [], true), 0);
});

test("generated empty-book quotes are modest instead of extreme", () => {
  const result = price.priceOne({
    keyRef: 60,
    buys: [
      { ref: 80, steamid: "buyer-A" },
      { ref: 79, steamid: "buyer-B" }
    ],
    sells: [
      { ref: 100, steamid: "seller-A" },
      { ref: 101, steamid: "seller-B" },
      { ref: 102, steamid: "seller-C" },
      { ref: 500, steamid: "seller-D" }
    ],
    pricedbBuy: 0,
    pricedbSell: 0
  });

  assert.ok(result.defaultBuyRef < result.maxBuyRef);
  assert.ok(result.defaultBuyRef / result.maxBuyRef >= 0.85);
  assert.ok(result.defaultBuyRef / result.maxBuyRef <= 0.91);
  assert.equal(result.representativeSellRef, 101);
  assert.ok(result.defaultSellRef > result.minSellRef);
  assert.ok(result.defaultSellRef < result.representativeSellRef * 1.15);
});


test("daily trend compares recent and previous weeks and detects direction", () => {
  const now = Date.now();
  const rows = [
    { history_date: new Date(now - 13 * 86400000).toISOString().slice(0, 10), buy_cluster_ref: 80, buy_trader_count: 3 },
    { history_date: new Date(now - 11 * 86400000).toISOString().slice(0, 10), buy_cluster_ref: 82, buy_trader_count: 3 },
    { history_date: new Date(now - 6 * 86400000).toISOString().slice(0, 10), buy_cluster_ref: 100, buy_trader_count: 3 },
    { history_date: new Date(now - 4 * 86400000).toISOString().slice(0, 10), buy_cluster_ref: 102, buy_trader_count: 3 },
    { history_date: new Date(now - 2 * 86400000).toISOString().slice(0, 10), buy_cluster_ref: 101, buy_trader_count: 4 }
  ];
  const trend = price.summarizeDailyTrend(rows, "buy", now);
  assert.equal(trend.direction, "rising");
  assert.ok(trend.changePct > 0.20);
  assert.equal(trend.strong, true);
  assert.ok(trend.referenceRef >= 100);
});

test("daily trend refuses single-trader history", () => {
  const now = Date.now();
  const rows = [1, 2, 3, 4].map((daysAgo) => ({
    history_date: new Date(now - daysAgo * 86400000).toISOString().slice(0, 10),
    sell_cluster_ref: 150,
    sell_trader_count: 1
  }));
  const trend = price.summarizeDailyTrend(rows, "sell", now);
  assert.equal(trend.referenceRef, 0);
  assert.equal(trend.strong, false);
});

test("historical buy cluster fills an empty buy side while live sellers exist", () => {
  const now = Date.now();
  const dailyHistory = [1, 3, 5].map((daysAgo) => ({
    history_date: new Date(now - daysAgo * 86400000).toISOString().slice(0, 10),
    buy_cluster_ref: 100,
    buy_best_ref: 101,
    buy_listing_count: 3,
    buy_trader_count: 3,
    buy_samples: 2
  }));
  const result = price.priceOne({
    keyRef: 60,
    buys: [],
    sells: [
      { ref: 130, steamid: "seller-A" },
      { ref: 131, steamid: "seller-B" },
      { ref: 132, steamid: "seller-C" }
    ],
    dailyHistory,
    pricedbBuy: 0,
    pricedbSell: 0
  });
  assert.equal(result.historyUsed.buy, true);
  assert.equal(result.historyUsed.sell, false);
  assert.equal(result.historyTrend.buy.strong, true);
  assert.ok(result.maxBuyRef < 100);
  assert.ok(result.minSellRef > result.maxBuyRef);
  assert.ok(result.defaultBuyRef < result.maxBuyRef);
  assert.ok(result.defaultSellRef > result.minSellRef);
  assert.equal(result.clean, true);
});

test("historical sell cluster fills an empty sell side while live buyers exist", () => {
  const now = Date.now();
  const dailyHistory = [1, 3, 5].map((daysAgo) => ({
    history_date: new Date(now - daysAgo * 86400000).toISOString().slice(0, 10),
    sell_cluster_ref: 130,
    sell_best_ref: 129,
    sell_listing_count: 3,
    sell_trader_count: 3,
    sell_samples: 2
  }));
  const result = price.priceOne({
    keyRef: 60,
    buys: [
      { ref: 90, steamid: "buyer-A" },
      { ref: 89, steamid: "buyer-B" },
      { ref: 88, steamid: "buyer-C" }
    ],
    sells: [],
    dailyHistory,
    pricedbBuy: 0,
    pricedbSell: 0
  });
  assert.equal(result.historyUsed.buy, false);
  assert.equal(result.historyUsed.sell, true);
  assert.equal(result.historyTrend.sell.strong, true);
  assert.ok(result.maxBuyRef > 90);
  assert.ok(result.minSellRef < 130);
  assert.ok(result.minSellRef > result.maxBuyRef);
  assert.equal(result.clean, true);
});

test("daily history snapshot stores only independently supported clusters", () => {
  const sameTrader = price.dailyMarketSnapshot({
    keyRef: 60,
    buys: [],
    sells: [
      { ref: 100, steamid: "seller-A" },
      { ref: 101, steamid: "seller-A" }
    ],
    pricedbSell: 0
  });
  assert.equal(sameTrader.sell.ref, 0);

  const independent = price.dailyMarketSnapshot({
    keyRef: 60,
    buys: [],
    sells: [
      { ref: 100, steamid: "seller-A" },
      { ref: 101, steamid: "seller-B" }
    ],
    pricedbSell: 0
  });
  assert.equal(independent.sell.ref, 100.55);
  assert.equal(independent.sell.traderCount, 2);
});


test("strong history can price an empty book without turning defaults into historical market prices", () => {
  const now = Date.now();
  const dailyHistory = [1, 3, 5].map((daysAgo) => ({
    history_date: new Date(now - daysAgo * 86400000).toISOString().slice(0, 10),
    buy_cluster_ref: 100,
    buy_best_ref: 101,
    buy_listing_count: 3,
    buy_trader_count: 3,
    buy_samples: 2,
    sell_cluster_ref: 140,
    sell_best_ref: 139,
    sell_listing_count: 3,
    sell_trader_count: 3,
    sell_samples: 2
  }));
  const result = price.priceOne({
    keyRef: 60,
    buys: [],
    sells: [],
    dailyHistory,
    pricedbBuy: 0,
    pricedbSell: 0
  });
  assert.equal(result.historyUsed.buy, true);
  assert.equal(result.historyUsed.sell, true);
  assert.equal(result.clean, true);
  assert.ok(result.defaultBuyRef < result.maxBuyRef);
  assert.ok(result.defaultBuyRef <= result.maxBuyRef * 0.91);
  assert.ok(result.defaultBuyRef >= result.maxBuyRef * 0.85);
  assert.ok(result.defaultSellRef > result.minSellRef);
  assert.ok(result.defaultSellRef < result.minSellRef * 1.10);
});

test("a single currently trusted listing can be paired with a strong historical opposite side", () => {
  const now = Date.now();
  const dailyHistory = [1, 3, 5].map((daysAgo) => ({
    history_date: new Date(now - daysAgo * 86400000).toISOString().slice(0, 10),
    sell_cluster_ref: 130,
    sell_best_ref: 129,
    sell_listing_count: 3,
    sell_trader_count: 3,
    sell_samples: 2
  }));
  const result = price.priceOne({
    keyRef: 60,
    buys: [{ ref: 90, steamid: "buyer-A" }],
    sells: [],
    dailyHistory,
    pricedbBuy: 95,
    pricedbSell: 100
  });
  assert.equal(result.historyUsed.sell, true);
  assert.equal(result.clean, true);
  assert.ok(result.maxBuyRef > 0);
  assert.ok(result.minSellRef > result.maxBuyRef);
});


test("daily trend does not claim rising/falling from only one current-week observation", () => {
  const now = Date.now();
  const rows = [
    { history_date: new Date(now - 12 * 86400000).toISOString().slice(0, 10), sell_cluster_ref: 80, sell_trader_count: 3 },
    { history_date: new Date(now - 10 * 86400000).toISOString().slice(0, 10), sell_cluster_ref: 82, sell_trader_count: 3 },
    { history_date: new Date(now - 2 * 86400000).toISOString().slice(0, 10), sell_cluster_ref: 110, sell_trader_count: 3 }
  ];
  const trend = price.summarizeDailyTrend(rows, "sell", now);
  assert.equal(trend.direction, "insufficient");
  assert.equal(trend.changePct, 0);
  assert.equal(trend.strong, false);
  assert.ok(trend.referenceRef > 0); // can still be used as a cautious price candidate
});


test("strong history gets 75 percent weight when it materially disagrees with PriceDB", () => {
  const highHistory = price.resolvePriceDbReference(100, 140, true);
  assert.equal(highHistory.overridden, true);
  assert.equal(highHistory.source, "history-weighted");
  assert.equal(highHistory.effectiveRef, 130);
  assert.ok(Math.abs(highHistory.disagreementPct - 0.4) < 0.0001);

  const lowHistory = price.resolvePriceDbReference(100, 70, true);
  assert.equal(lowHistory.overridden, true);
  assert.equal(lowHistory.effectiveRef, 77.55); // rounded to the TF2 scrap grid

  const weakHistory = price.resolvePriceDbReference(100, 140, false);
  assert.equal(weakHistory.overridden, false);
  assert.equal(weakHistory.effectiveRef, 100);

  const closeHistory = price.resolvePriceDbReference(100, 115, true);
  assert.equal(closeHistory.overridden, false);
  assert.equal(closeHistory.effectiveRef, 100);

  const missingPriceDb = price.resolvePriceDbReference(0, 140, true);
  assert.equal(missingPriceDb.effectiveRef, 0);
  assert.equal(missingPriceDb.source, "none");
});

test("strong historical buy consensus softens stale PriceDB buy bait thresholds for range history", () => {
  const now = Date.now();
  const dailyHistory = [1, 3, 5].map((daysAgo) => ({
    history_date: new Date(now - daysAgo * 86400000).toISOString().slice(0, 10),
    buy_cluster_ref: 120,
    buy_best_ref: 120,
    buy_listing_count: 4,
    buy_trader_count: 4,
    buy_samples: 2
  }));
  const snapshot = price.dailyMarketSnapshot({
    keyRef: 60,
    buys: [
      { ref: 120, steamid: "buyer-A" },
      { ref: 120, steamid: "buyer-B" },
      { ref: 120, steamid: "buyer-C" }
    ],
    sells: [],
    dailyHistory,
    pricedbBuy: 100,
    pricedbSell: 200
  });

  // At 120 ref, PriceDB buy 100 alone would require four buyers (>10% above).
  // The strong 120-ref history changes the effective reference to 115, so three
  // independent traders satisfy the usual support threshold.
  assert.equal(snapshot.references.buy.effectiveRef, 115);
  assert.equal(snapshot.references.buy.overridden, true);
  assert.equal(snapshot.buy.ref, 120);
});

test("strong history can lift the stale PriceDB sell cap for range generation", () => {
  const now = Date.now();
  const dailyHistory = [1, 3, 5].map((daysAgo) => ({
    history_date: new Date(now - daysAgo * 86400000).toISOString().slice(0, 10),
    buy_cluster_ref: 120,
    buy_best_ref: 120,
    buy_listing_count: 4,
    buy_trader_count: 4,
    buy_samples: 2,
    sell_cluster_ref: 180,
    sell_best_ref: 180,
    sell_listing_count: 3,
    sell_trader_count: 3,
    sell_samples: 2
  }));
  const result = price.priceOne({
    keyRef: 60,
    buys: [
      { ref: 120, steamid: "buyer-A" },
      { ref: 120, steamid: "buyer-B" },
      { ref: 120, steamid: "buyer-C" },
      { ref: 120, steamid: "buyer-D" }
    ],
    sells: [
      { ref: 180, steamid: "seller-A" },
      { ref: 180, steamid: "seller-B" },
      { ref: 180, steamid: "seller-C" }
    ],
    dailyHistory,
    pricedbBuy: 100,
    pricedbSell: 100
  });

  assert.equal(result.rangeReferences.buy.effectiveRef, 115);
  assert.equal(result.rangeReferences.sell.effectiveRef, 160);
  assert.equal(result.rangeReferences.buy.overridden, true);
  assert.equal(result.rangeReferences.sell.overridden, true);
  assert.ok(result.maxBuyRef > price.pricedbBuyCap(100));
  assert.equal(result.clean, true);
});

test("normal live trustBook does not apply history spike filtering", () => {
  const now = Date.now();
  const dailyHistory = [1, 3, 5].map((daysAgo) => ({
    history_date: new Date(now - daysAgo * 86400000).toISOString().slice(0, 10),
    buy_cluster_ref: 80,
    buy_trader_count: 3,
    sell_cluster_ref: 130,
    sell_trader_count: 3
  }));
  // trustBook is the normal live-match filter. It deliberately accepts only its
  // existing PriceDB/account-support inputs and does not receive historical data.
  const result = price.trustBook({
    buys: [
      { ref: 105, steamid: "buyer-A" },
      { ref: 105, steamid: "buyer-B" },
      { ref: 105, steamid: "buyer-C" }
    ],
    sells: [],
    pricedbBuy: 100,
    pricedbSell: 200,
    dailyHistory
  });
  // Despite history being far lower, three buyers still pass the existing +5%-vs-DB rule.
  // No historical spike filter has been added to normal live matching.
  assert.equal(result.buys.length, 3);
  assert.equal(result.droppedBuys.length, 0);
});


test("strong persistent listing history can soften PriceDB while daily summaries build", () => {
  const now = Date.now();
  const first = now - 5 * 86400000;
  const last = now - 1000;
  const history = ["buyer-A", "buyer-B", "buyer-C", "buyer-G"].map((steamid, index) => ({
    listing_id: "legacy-" + index,
    intent: "buy",
    ref: 120,
    steamid,
    seenAt: last,
    firstSeen: first,
    lastSeen: last,
    seenCount: 8
  }));
  const snapshot = price.dailyMarketSnapshot({
    keyRef: 60,
    buys: [
      { ref: 120, steamid: "buyer-D" },
      { ref: 120, steamid: "buyer-E" },
      { ref: 120, steamid: "buyer-F" }
    ],
    sells: [],
    history,
    pricedbBuy: 100,
    pricedbSell: 200
  });
  assert.equal(snapshot.references.buy.overridden, true);
  assert.equal(snapshot.references.buy.effectiveRef, 115);
  assert.equal(snapshot.buy.ref, 120);
});

test("one trader cannot dominate daily sell consensus by posting many listings", () => {
  const listings = [
    ...Array.from({ length: 20 }, () => ({ ref: 100, steamid: "seller-spam" })),
    { ref: 110, steamid: "seller-B" },
    { ref: 112, steamid: "seller-C" }
  ];
  const summary = price.representativeSideCluster(listings, "sell");
  assert.equal(summary.traderCount, 3);
  assert.equal(summary.listingCount, 22);
  assert.equal(summary.ref, 110);
});

test("one buyer cannot dominate daily buy consensus by posting many listings", () => {
  const listings = [
    ...Array.from({ length: 20 }, () => ({ ref: 100, steamid: "buyer-spam" })),
    { ref: 90, steamid: "buyer-B" },
    { ref: 89, steamid: "buyer-C" }
  ];
  const summary = price.representativeSideCluster(listings, "buy");
  assert.equal(summary.traderCount, 3);
  assert.equal(summary.listingCount, 22);
  assert.equal(summary.ref, 90);
});

test("legacy historical clusters give each SteamID one vote", () => {
  const days = ["2026-11-25", "2026-11-30"];
  const groups = [
    ...Array.from({ length: 20 }, (_, i) => ({ ref: 100, steamid: "seller-spam", days, listing_id: "spam-" + i })),
    { ref: 110, steamid: "seller-B", days, listing_id: "b" },
    { ref: 112, steamid: "seller-C", days, listing_id: "c" }
  ];
  const result = price.historicalListingCluster(groups, "sell");
  assert.equal(result.traderCount, 3);
  assert.equal(result.dayCount, 2);
  assert.equal(result.strong, true);
  assert.equal(result.ref, 110);
});

test("listing ID identifies an edited live listing even if its price changed", () => {
  const now = Date.now();
  const history = [{
    listing_id: "bptf-123",
    intent: "sell",
    ref: 100,
    steamid: "seller-A",
    seenAt: now - 1000,
    firstSeen: now - 3 * 86400000,
    lastSeen: now - 1000,
    seenCount: 8
  }];
  const editedSameListing = price.foldHistory(history, [], [
    { listing_id: "bptf-123", ref: 120, steamid: "seller-A" }
  ]);
  assert.equal(editedSameListing.active.length, 1);
  assert.equal(editedSameListing.past.length, 0);

  const differentListingSamePrice = price.foldHistory(history, [], [
    { listing_id: "bptf-456", ref: 100, steamid: "seller-A" }
  ]);
  assert.equal(differentListingSamePrice.active.length, 0);
  assert.equal(differentListingSamePrice.past.length, 1);
});

test("daily trend ignores zero-sample and stale summary rows", () => {
  const now = Date.now();
  const rows = [
    { history_date: new Date(now - 1 * 86400000).toISOString().slice(0, 10), sell_cluster_ref: 100, sell_trader_count: 3, sell_samples: 0 },
    { history_date: new Date(now - 40 * 86400000).toISOString().slice(0, 10), sell_cluster_ref: 110, sell_trader_count: 3, sell_samples: 4 }
  ];
  const trend = price.summarizeDailyTrend(rows, "sell", now);
  assert.equal(trend.referenceRef, 0);
  assert.equal(trend.strong, false);
  assert.equal(trend.observations, 0);
});

test("daily history persistence keeps best prices and maximum observed depth", () => {
  const root = path.join(__dirname, "..");
  const engine = fs.readFileSync(path.join(root, "PricerEngine2.js"), "utf8");
  assert.match(engine, /buy_best_ref\s*=\s*CASE WHEN EXCLUDED\.buy_cluster_ref\s*>\s*0 THEN GREATEST\(market_history_daily\.buy_best_ref, EXCLUDED\.buy_best_ref\)/);
  assert.match(engine, /sell_best_ref\s*=\s*CASE WHEN EXCLUDED\.sell_cluster_ref\s*>\s*0 THEN CASE WHEN market_history_daily\.sell_best_ref\s*=\s*0 THEN EXCLUDED\.sell_best_ref ELSE LEAST\(market_history_daily\.sell_best_ref, EXCLUDED\.sell_best_ref\)/);
  assert.match(engine, /buy_listing_count\s*=\s*CASE WHEN EXCLUDED\.buy_cluster_ref\s*>\s*0 THEN GREATEST\(market_history_daily\.buy_listing_count, EXCLUDED\.buy_listing_count\)/);
  assert.match(engine, /sell_listing_count\s*=\s*CASE WHEN EXCLUDED\.sell_cluster_ref\s*>\s*0 THEN GREATEST\(market_history_daily\.sell_listing_count, EXCLUDED\.sell_listing_count\)/);
  assert.match(engine, /buy_samples\s*=\s*market_history_daily\.buy_samples\s*\+\s*CASE WHEN EXCLUDED\.buy_cluster_ref\s*>\s*0 THEN 1 ELSE 0 END/);
  assert.match(engine, /sell_samples\s*=\s*market_history_daily\.sell_samples\s*\+\s*CASE WHEN EXCLUDED\.sell_cluster_ref\s*>\s*0 THEN 1 ELSE 0 END/);
});

test("history query uses UTC recency and schema has a last_seen index", () => {
  const root = path.join(__dirname, "..");
  const engine = fs.readFileSync(path.join(root, "PricerEngine2.js"), "utf8");
  const createSql = fs.readFileSync(path.join(root, "create_listing_history.sql"), "utf8");
  const alterSql = fs.readFileSync(path.join(root, "alter_listing_history.sql"), "utf8");
  const pg = fs.readFileSync(path.join(root, "pgPool.js"), "utf8");
  assert.match(pg, /options:\s*"-c timezone=UTC"/);
  assert.match(pg, /CURRENT_TIMESTAMP/);
  assert.match(pg, /DATE_SUB/);
  assert.match(createSql, /idx_sku_last_seen\s*\(sku,\s*last_seen\)/);
  assert.match(alterSql, /idx_sku_last_seen/);
});

test("default sell representative also gives one vote per seller", () => {
  const listings = [
    ...Array.from({ length: 20 }, () => ({ ref: 100, steamid: "seller-spam" })),
    { ref: 110, steamid: "seller-B" },
    { ref: 112, steamid: "seller-C" }
  ];
  const cluster = price.representativeSellCluster(listings, 0, 0);
  assert.equal(cluster.steamids, 3);
  assert.equal(cluster.count, 22);
  assert.equal(cluster.ref, 110);
});

test("legacy listings first seen long ago do not fake multi-day recent evidence", () => {
  const now = Date.now();
  const oldDay = new Date(now - 60 * 86400000).toISOString().slice(0, 10);
  const recentDay = new Date(now - 1 * 86400000).toISOString().slice(0, 10);
  const groups = ["A", "B", "C"].map((steamid, i) => ({
    ref: 120 + i,
    steamid,
    days: [oldDay, recentDay],
    count: 20,
    listing_id: "old-" + steamid
  }));
  const result = price.historicalListingCluster(groups, "sell", now);
  assert.equal(result.traderCount, 3);
  assert.equal(result.dayCount, 1);
  assert.equal(result.strong, false);
  assert.ok(result.ref > 0); // may guide a cautious candidate, but cannot claim strong history
});

test("daily price trend correctly detects falling and stable markets", () => {
  const now = Date.now();
  const makeRows = (previous, recent) => [
    ...[-13, -11].map((daysAgo, i) => ({
      history_date: new Date(now + daysAgo * 86400000).toISOString().slice(0, 10),
      sell_cluster_ref: previous[i], sell_trader_count: 3, sell_samples: 2
    })),
    ...[-6, -4, -2].map((daysAgo, i) => ({
      history_date: new Date(now + daysAgo * 86400000).toISOString().slice(0, 10),
      sell_cluster_ref: recent[i], sell_trader_count: 3, sell_samples: 2
    }))
  ];
  const falling = price.summarizeDailyTrend(makeRows([140, 138], [120, 118, 119]), "sell", now);
  assert.equal(falling.direction, "falling");
  assert.equal(falling.strong, true);

  const stable = price.summarizeDailyTrend(makeRows([120, 121], [121, 120, 120]), "sell", now);
  assert.equal(stable.direction, "stable");
  assert.equal(stable.strong, true);
});

test("two traders across only two recent days are a candidate, not strong history", () => {
  const now = Date.now();
  const rows = [1, 3].map((daysAgo) => ({
    history_date: new Date(now - daysAgo * 86400000).toISOString().slice(0, 10),
    buy_cluster_ref: 100,
    buy_trader_count: 2,
    buy_samples: 1
  }));
  const trend = price.summarizeDailyTrend(rows, "buy", now);
  assert.ok(trend.referenceRef > 0);
  assert.equal(trend.strong, false);
});

test("PriceDB-only fallback cannot overwrite the stored range as clean market evidence", () => {
  const result = price.priceOne({
    keyRef: 60,
    buys: [],
    sells: [],
    history: [],
    dailyHistory: [],
    pricedbBuy: 80,
    pricedbSell: 120
  });
  assert.equal(result.source, "pricedb");
  assert.equal(result.clean, false);
});


test("legacy history must meet the same elevated buy support threshold as live orders", () => {
  const now = Date.now();
  const days = [
    new Date(now - 5 * 86400000).toISOString().slice(0, 10),
    new Date(now - 1 * 86400000).toISOString().slice(0, 10)
  ];
  const makeGroups = (ids) => ids.map((steamid) => ({
    ref: 120,
    steamid,
    days,
    count: 8
  }));
  const three = price.historicalListingCluster(makeGroups(["A", "B", "C"]), "buy", now, 100);
  const four = price.historicalListingCluster(makeGroups(["A", "B", "C", "D"]), "buy", now, 100);
  assert.equal(three.ref, 120); // candidate only
  assert.equal(three.strong, false); // 20% above PriceDB buy requires four
  assert.equal(three.strongTraderThreshold, 4);
  assert.equal(four.strong, true);
});

test("strong legacy consensus is not suppressed by a weaker two-day daily candidate", () => {
  const now = Date.now();
  const dailyHistory = [1, 3].map((daysAgo) => ({
    history_date: new Date(now - daysAgo * 86400000).toISOString().slice(0, 10),
    buy_cluster_ref: 80,
    buy_trader_count: 2,
    buy_samples: 1
  }));
  const first = now - 5 * 86400000;
  const last = now - 1000;
  const legacy = ["A", "B", "C", "D"].map((steamid, index) => ({
    listing_id: "bridge-" + index,
    intent: "buy",
    ref: 120,
    steamid,
    seenAt: last,
    firstSeen: first,
    lastSeen: last,
    seenCount: 8
  }));
  const snapshot = price.dailyMarketSnapshot({
    keyRef: 60,
    buys: [],
    sells: [],
    history: legacy,
    dailyHistory,
    pricedbBuy: 100,
    pricedbSell: 200
  });
  assert.equal(snapshot.references.buy.overridden, true);
  assert.equal(snapshot.references.buy.historyRef, 120);
  assert.equal(snapshot.references.buy.effectiveRef, 115);
});

test("strong daily consensus takes precedence over legacy bridge history", () => {
  const daily = { referenceRef: 110, strong: true };
  const legacy = { ref: 140, strong: true };
  assert.deepEqual(price.chooseHistoricalReference(daily, legacy), {
    ref: 110,
    strong: true,
    source: "daily"
  });
});

test("strong two-sided historical-only range clears the engine's 80-point acceptance threshold", () => {
  const now = Date.now();
  const dailyHistory = [1, 3, 5].map((daysAgo) => ({
    history_date: new Date(now - daysAgo * 86400000).toISOString().slice(0, 10),
    buy_cluster_ref: 100,
    buy_best_ref: 101,
    buy_listing_count: 3,
    buy_trader_count: 3,
    buy_samples: 2,
    sell_cluster_ref: 140,
    sell_best_ref: 139,
    sell_listing_count: 3,
    sell_trader_count: 3,
    sell_samples: 2
  }));
  const result = price.priceOne({
    keyRef: 60,
    buys: [],
    sells: [],
    dailyHistory,
    pricedbBuy: 100,
    pricedbSell: 160
  });
  assert.equal(result.clean, true);
  assert.ok(result.score >= 80);
  assert.equal(result.level, "Sure");
});

test("listing history writer preserves first_seen and increments seen_count on repeat sightings", () => {
  const root = path.join(__dirname, "..");
  const engine = fs.readFileSync(path.join(root, "PricerEngine2.js"), "utf8");
  const checker = fs.readFileSync(path.join(root, "priceChecker.js"), "utf8");
  assert.match(engine, /first_seen\s*=\s*COALESCE\(listing_history\.first_seen, EXCLUDED\.first_seen\)/);
  assert.match(engine, /last_seen\s*=\s*EXCLUDED\.last_seen/);
  assert.match(engine, /seen_count\s*=\s*listing_history\.seen_count\s*\+\s*1/);
  assert.match(engine, /if \(!steamid \|\| isOwn\(steamid\)\) continue/);
  assert.match(checker, /listing_id:\s*item\.id\s*\?/);
  assert.match(engine, /listing_id:\s*l\.listing_id/);
  assert.match(engine, /VALUES \?\s+ON CONFLICT \(listing_id\) DO UPDATE/);
  assert.match(engine, /const batchSize = 250/);
});

test("strong legacy buy and sell history can produce an accepted range during daily-history migration", () => {
  const now = Date.now();
  const first = now - 5 * 86400000;
  const last = now - 1000;
  const history = [
    ...["buyer-A", "buyer-B", "buyer-C", "buyer-D"].map((steamid, index) => ({
      listing_id: "legacy-buy-" + index,
      intent: "buy", ref: 120, steamid,
      seenAt: last, firstSeen: first, lastSeen: last, seenCount: 6
    })),
    ...["seller-A", "seller-B", "seller-C"].map((steamid, index) => ({
      listing_id: "legacy-sell-" + index,
      intent: "sell", ref: 150, steamid,
      seenAt: last, firstSeen: first, lastSeen: last, seenCount: 6
    }))
  ];
  const result = price.priceOne({
    keyRef: 60,
    buys: [],
    sells: [],
    history,
    dailyHistory: [],
    pricedbBuy: 100,
    pricedbSell: 200
  });
  assert.equal(result.historyUsed.buy, true);
  assert.equal(result.historyUsed.sell, true);
  assert.equal(result.rangeReferences.buy.effectiveRef, 115);
  assert.equal(result.rangeReferences.sell.overridden, true);
  assert.equal(result.clean, true);
  assert.ok(result.score >= 80);
  assert.equal(result.level, "Sure");
});

test("daily history with only two traders per day is never strong", () => {
  const now = Date.now();
  const rows = [1, 2, 3].map((daysAgo) => ({
    history_date: new Date(now - daysAgo * 86400000).toISOString().slice(0, 10),
    sell_cluster_ref: 120,
    sell_trader_count: 2,
    sell_samples: 3,
  }));
  const trend = price.summarizeDailyTrend(rows, "sell", now, 100);
  assert.equal(trend.referenceRef > 0, true);
  assert.equal(trend.strong, false);
});

test("daily buy history above PriceDB buy needs four traders per day to become strong", () => {
  const now = Date.now();
  const makeRows = (traders) => [1, 2, 3].map((daysAgo) => ({
    history_date: new Date(now - daysAgo * 86400000).toISOString().slice(0, 10),
    buy_cluster_ref: 120,
    buy_trader_count: traders,
    buy_samples: 3,
  }));
  assert.equal(price.summarizeDailyTrend(makeRows(3), "buy", now, 100).strong, false);
  assert.equal(price.summarizeDailyTrend(makeRows(4), "buy", now, 100).strong, true);
});

test("engine prices against pre-existing daily history and does not reload today's saved scan", () => {
  const root = path.join(__dirname, "..");
  const engine = fs.readFileSync(path.join(root, "PricerEngine2.js"), "utf8");
  const loadAt = engine.indexOf("priceInput.dailyHistory = await loadDailyHistory(infoObject.sku)");
  const saveAt = engine.indexOf("await saveDailyHistory(infoObject.sku, dailySnapshot)");
  const priceAt = engine.indexOf("priced = priceOne(priceInput)");
  assert.ok(loadAt >= 0 && saveAt > loadAt && priceAt > saveAt);
  assert.equal(engine.slice(saveAt, priceAt).includes("loadDailyHistory"), false);
});


test("engine keeps priced result in scope for live sell reference", () => {
  const root = path.join(__dirname, "..");
  const engine = fs.readFileSync(path.join(root, "PricerEngine2.js"), "utf8");
  assert.match(engine, /let priced = null;[\s\S]*?priced = priceOne\(priceInput\)/);
  assert.match(engine, /const liveSellReference = priced && priced\.rangeReferences/);
  assert.doesNotMatch(engine, /const priced = priceOne\(priceInput\)/);
});
