const test = require("node:test");
const assert = require("node:assert/strict");
const { priceKillstreakItem, isKillstreakItem, WARPAINT_COLUMNS } = require("../lib/killstreakPath");

function fakePool() {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push(String(sql));
      if (String(sql).includes("FROM ks_daily")) return [[]];
      return [{ affectedRows: 1 }];
    },
  };
}

const snapshot = {
  listings: [
    {
      steamid: "76561198000000001",
      intent: "buy",
      details: "FIRE HORNS + TS - LISTED PRICE FIRE HORNS + VV - 57 keys TORNADO + MAN - 33 keys 30 ref",
      currencies: { keys: 60, metal: 0 },
      item: {
        id: 55,
        defindex: 6526,
        attributes: [
          { defindex: 2025, float_value: 3 },
          { defindex: 2013, float_value: 2002 },
          { defindex: 2014, float_value: 1 },
        ],
      },
    },
    {
      steamid: "76561198000000002",
      intent: "sell",
      details: "",
      currencies: { keys: 40, metal: 11 },
      item: {
        id: 56,
        defindex: 6526,
        attributes: [
          { defindex: 2025, float_value: 3 },
          { defindex: 2013, float_value: 2008 },
          { defindex: 2014, float_value: 4 },
        ],
      },
    },
  ],
};

test("the item name picks the path, not a flag", () => {
  assert.equal(isKillstreakItem({ itemName: "Non-Craftable Professional Killstreak Rocket Launcher Kit" }), true);
  assert.equal(isKillstreakItem({ HashName: "Strange Professional Killstreak Medi Gun" }), true);
  assert.equal(isKillstreakItem({ itemName: "Cool", HashName: "Killstreak Kit" }), true);
  assert.equal(isKillstreakItem({ itemName: "An Airborne Agent", HashName: "An Airborne Agent" }), false);
  assert.equal(isKillstreakItem({ isKillstreak: 1, itemName: "An Airborne Agent" }), false);
});

test("a killstreak row writes keys and refs and does not touch warpaint columns", async () => {
  const pool = fakePool();
  const result = await priceKillstreakItem(pool, {
    id: 9,
    sku: "6526;6;uncraftable;kt-3;td-205",
    HashName: "Non-Craftable Professional Killstreak Rocket Launcher Kit",
    itemName: "Non-Craftable Professional Killstreak Rocket Launcher Kit",
  }, {
    keyRef: 78.44,
    fetchSnapshot: async (name) => {
      assert.equal(name, "Non-Craftable Professional Killstreak Rocket Launcher Kit");
      return snapshot;
    },
  });
  const horns = result.sheet.find((row) => row.side === "buy" && row.effect === "Fire Horns" && row.sheen === "Team Shine");
  assert.equal(horns.isPremium, 0);
  const mean = result.sheet.find((row) => row.side === "sell" && row.effect === "Hypno Beam" && row.sheen === "Mean Green");
  assert.equal(mean.isPremium, 0);
  const sql = pool.calls.join("\n");
  assert.match(sql, /INSERT INTO ks_prices/);
  assert.match(sql, /INSERT INTO ks_history/);
  assert.match(sql, /INSERT INTO ks_daily/);
  assert.match(sql, /ksLastPricedAt/);
  for (const column of WARPAINT_COLUMNS) assert.equal(sql.includes(column), false);
  assert.equal(sql.includes("listing_history"), false);
  assert.equal(sql.includes("market_history_daily"), false);
});

test("own bot listings are ignored on the killstreak path", async () => {
  const pool = fakePool();
  const onlyOwn = {
    listings: [{
      steamid: "76561199793316805",
      intent: "buy",
      details: "",
      currencies: { keys: 10, metal: 0 },
      item: {
        id: 1,
        defindex: 6526,
        attributes: [
          { defindex: 2025, float_value: 3 },
          { defindex: 2013, float_value: 2002 },
          { defindex: 2014, float_value: 1 },
        ],
      },
    }],
  };
  await assert.rejects(() => priceKillstreakItem(pool, {
    id: 9,
    sku: "6526;6;uncraftable;kt-3;td-205",
    itemName: "Non-Craftable Professional Killstreak Rocket Launcher Kit",
  }, { keyRef: 78.44, fetchSnapshot: async () => onlyOwn }), /no killstreak price/);
  assert.equal(pool.calls.some((sql) => sql.includes("INSERT INTO ks_prices")), false);
});
