"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { bookPrice, scoreItem, accountOffline } = require("./server");

const sell = (x, y) => x - y;
const buy = (x, y) => y - x;

test("a far sell quote is ignored instead of pulling the price up", () => {
  const sellers = bookPrice(
    [{ steamid: "a", ref: 10 }, { steamid: "b", ref: 1000 }],
    sell
  );
  assert.equal(sellers.price, 10);
  assert.equal(sellers.traders, 1);
});

test("two close sells are averaged", () => {
  const sellers = bookPrice(
    [{ steamid: "a", ref: 10 }, { steamid: "b", ref: 12 }],
    sell
  );
  assert.equal(sellers.price, 11);
  assert.equal(sellers.traders, 2);
});

test("a bait buy under the real bids is ignored", () => {
  const buyers = bookPrice(
    [{ steamid: "a", ref: 50 }, { steamid: "b", ref: 1 }],
    buy
  );
  assert.equal(buyers.price, 50);
  assert.equal(buyers.traders, 1);
});

test("three traders use the middle of the real cluster, and one bait quote is ignored", () => {
  const sellers = bookPrice(
    [
      { steamid: "a", ref: 10 },
      { steamid: "b", ref: 12 },
      { steamid: "c", ref: 1000 },
    ],
    sell
  );
  assert.equal(sellers.price, 11);
  assert.equal(sellers.traders, 2);
});

test("a busy thin market outranks a fat spread nobody trades", () => {
  // 0.55 ref gap, about 4 round trips a day, 4 traders. Real daily profit.
  const busy = scoreItem({ buy: 40, sell: 40.55, buys: 30, sells: 28, traders: 4 }, 7);
  // 12 ref of room and zero completed trades.
  const paper = scoreItem({ buy: 10, sell: 22, buys: 0, sells: 0, traders: 3 }, 7);
  // 0.72 ref gap, well under 1 ref, a few trades a week. The old 1-ref gate zeroed this.
  const steady = scoreItem({ buy: 20, sell: 20.72, buys: 8, sells: 7, traders: 3 }, 10);
  assert.ok(busy.score > 1);
  assert.equal(paper.score, 0);
  assert.ok(steady.score > 0.2);
  assert.ok(busy.score > steady.score);
});

test("one scrap of room is not profit, and one trader cannot set a full score", () => {
  const tight = scoreItem({ buy: 10, sell: 10.22, buys: 40, sells: 40, traders: 5 }, 7);
  assert.equal(tight.score, 0);
  const lonely = scoreItem({ buy: 10, sell: 14, buys: 14, sells: 14, traders: 1 }, 7);
  const crowded = scoreItem({ buy: 10, sell: 14, buys: 14, sells: 14, traders: 4 }, 7);
  assert.ok(lonely.score > 0);
  assert.ok(crowded.score > lonely.score * 3);
});

test("market traction ranks a liquid book before a round trip is measured", () => {
  const quiet = scoreItem({ buy: 10, sell: 12, buys: 0.15, sells: 0, traders: 2 }, 7);
  const dead = scoreItem({ buy: 10, sell: 22, buys: 0, sells: 0, traders: 3 }, 7);
  const proven = scoreItem({ buy: 10, sell: 12, buys: 14, sells: 14, traders: 3 }, 7);
  assert.ok(quiet.score > 0);
  assert.equal(dead.score, 0);
  assert.ok(proven.score > quiet.score);
});

test("a bot turning its whole book off is not a pile of sales", () => {
  const now = 1e12;
  const burst = [0, 1, 2, 3, 4].map((n) => now - n * 1000);
  assert.equal(accountOffline(burst, 20, now), true);
  assert.equal(accountOffline([now], 20, now), false);
  const half = Array.from({ length: 6 }, (_, i) => now - i * 60000);
  assert.equal(accountOffline(half, 10, now), true);
  assert.equal(accountOffline(half, 40, now), false);
});