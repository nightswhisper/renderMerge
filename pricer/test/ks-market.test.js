"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseDescription } = require("../lib/ks/parseDescription");
const { listingsToObservations } = require("../lib/ks/listings");
const { priceObservations, allowedPremium } = require("../lib/ks/price");

function obs(side, effect, sheen, keys, metal, steamid) {
  return { side, effect, sheen, keys, metal, steamid };
}

test("FH + VV/HR is one price for Fire Horns with either sheen", () => {
  const rows = parseDescription("FH + VV/HR - 2 keys 17 ref");
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.effect), ["Fire Horns", "Fire Horns"]);
  assert.deepEqual(rows.map((row) => row.sheen).sort(), ["Hot Rod", "Villainous Violet"]);
  assert.ok(rows.every((row) => row.keys === 2 && row.metal === 17));
});

test("only premium tiers may be priced above the base", () => {
  assert.equal(allowedPremium("Hypno Beam", "Mandarin"), false);
  assert.equal(allowedPremium("Fire Horns", "Mean Green"), false);
  assert.equal(allowedPremium("Tornado", "Mean Green"), false);
  assert.equal(allowedPremium("Flames", "Agonizing Emerald"), false);
  assert.equal(allowedPremium("Incinerator", "Deadly Daffodil"), false);
  assert.equal(allowedPremium("Hypno Beam", "Team Shine"), true);
  assert.equal(allowedPremium("Fire Horns", "Hot Rod"), true);
  assert.equal(allowedPremium("Tornado", "Mandarin"), true);
  assert.equal(allowedPremium("Tornado", "Deadly Daffodil"), true);
});

test("hypno-beam mandarin and mean green stay at the base even when two sellers ask more", () => {
  const rows = [];
  for (const id of ["a", "b", "c"]) rows.push(obs("buy", "OTHER", "ANY", 3, 0, id));
  for (const id of ["d", "e"]) rows.push(obs("buy", "Fire Horns", "Team Shine", 8, 0, id));
  for (const id of ["f", "g"]) rows.push(obs("buy", "Hypno Beam", "Mandarin", 6, 42, id));
  for (const id of ["h", "i"]) rows.push(obs("buy", "Fire Horns", "Mean Green", 7, 0, id));
  for (const id of ["j", "k"]) rows.push(obs("buy", "Tornado", "Mandarin", 5, 0, id));
  for (const id of ["l", "m"]) rows.push(obs("buy", "Flames", "Agonizing Emerald", 6, 0, id));
  for (const id of ["n", "o"]) rows.push(obs("buy", "Hypno Beam", "Hot Rod", 7, 0, id));
  const priced = priceObservations(rows, 60, [], "2026-06-01").priced.buy;
  assert.equal(priced.base.keys, 3);
  assert.deepEqual(
    priced.premiums.map((row) => row.effect + " " + row.sheen).sort(),
    ["Fire Horns Team Shine", "Hypno Beam Hot Rod", "Tornado Mandarin"]
  );
  const sheet = priceObservations(rows, 60, [], "2026-06-01").sheet;
  const junk = sheet.find((row) => row.side === "buy" && row.effect === "Hypno Beam" && row.sheen === "Mandarin");
  assert.equal(junk.isPremium, 0);
  assert.equal(junk.keys, 3);
  const mean = sheet.find((row) => row.side === "buy" && row.effect === "Fire Horns" && row.sheen === "Mean Green");
  assert.equal(mean.isPremium, 0);
  assert.equal(mean.keys, 3);
  const shared = priced.premiums.filter((row) => row.effect === "Fire Horns" && row.sheen === "Team Shine");
  assert.equal(shared.length, 1);
  assert.equal(shared[0].keys, 8);
});

test("a grouped description does not copy the card price onto the kit in hand", () => {
  const rows = listingsToObservations({
    listings: [{
      steamid: "seller",
      intent: "sell",
      details: "FH + VV/HR - 2 keys 17 ref",
      currencies: { keys: 2, metal: 17 },
      item: {
        defindex: 6526,
        attributes: [
          { defindex: 2025, float_value: 3 },
          { defindex: 2013, float_value: 2008 },
          { defindex: 2014, float_value: 3 },
        ],
      },
    }],
  }, { name: "kit", weapon: "Bushwacka", kind: "kit", keyRef: 60 });
  assert.equal(rows.some((row) => row.effect === "Hypno Beam"), false);
  assert.equal(rows.filter((row) => row.effect === "Fire Horns").length, 2);
  assert.ok(rows.every((row) => row.keys === 2 && row.metal === 17));
});

test("a bare listing is only the kit it actually is", () => {
  const rows = listingsToObservations({
    listings: [{
      steamid: "s",
      intent: "sell",
      details: "",
      currencies: { keys: 4, metal: 0 },
      item: {
        attributes: [
          { defindex: 2025, float_value: 3 },
          { defindex: 2013, float_value: 2002 },
          { defindex: 2014, float_value: 1 },
        ],
      },
    }],
  }, { keyRef: 60 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].effect, "Fire Horns");
  assert.equal(rows[0].sheen, "Team Shine");
  assert.equal(rows[0].keys, 4);
});

test("history cannot revive a mean green premium", () => {
  const priced = priceObservations([
    obs("buy", "OTHER", "ANY", 3, 0, "a"),
    obs("buy", "OTHER", "ANY", 3, 0, "b"),
    obs("buy", "OTHER", "ANY", 3, 0, "c"),
  ], 60, [
    { effect: "Fire Horns", sheen: "Mean Green", side: "buy", historyDate: "2026-05-30", keys: 9, metal: 0, samples: 4 },
    { effect: "Fire Horns", sheen: "Mean Green", side: "buy", historyDate: "2026-05-31", keys: 9, metal: 0, samples: 4 },
  ], "2026-06-01");
  assert.equal(priced.priced.buy.premiums.length, 0);
});
