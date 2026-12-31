"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { bookPrice } = require("./server");

const sell = (x, y) => x - y;
const buy = (x, y) => y - x;

test("two traders are averaged, so the worse quote cannot invent a spread", () => {
  const sellers = bookPrice(
    [{ steamid: "a", ref: 10 }, { steamid: "b", ref: 1000 }],
    sell
  );
  const buyers = bookPrice(
    [{ steamid: "a", ref: 50 }, { steamid: "b", ref: 1 }],
    buy
  );
  assert.equal(sellers.price, 505);
  assert.equal(buyers.price, 25.5);
  assert.equal(sellers.traders, 2);
});

test("three traders use the middle quote, and one bait quote is ignored", () => {
  const sellers = bookPrice(
    [
      { steamid: "a", ref: 10 },
      { steamid: "b", ref: 12 },
      { steamid: "c", ref: 1000 },
    ],
    sell
  );
  assert.equal(sellers.price, 12);
  assert.equal(sellers.traders, 3);
});
