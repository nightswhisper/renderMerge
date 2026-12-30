// Killstreak path for the shared itemsinfo loop.
// Reads sku + the backpack name. Writes ks_prices / ks_history / ks_daily only.
// Never writes BuyPriceRef, sellPriceRef, or the default/min/max key columns.

const { listingsToObservations } = require("./ks/listings");
const { priceObservations } = require("./ks/price");
const { isOwn } = require("../ownBots");

const WARPAINT_COLUMNS = [
  "BuyPriceRef",
  "sellPriceRef",
  "DefaultBuyKeyPrice",
  "DefaultBuyMetalPrice",
  "DefaultSellKeyPrice",
  "DefaultSellMetalPrice",
  "maxBuyKeyPrice",
  "maxBuyMetalPrice",
  "minSellKeyPrice",
  "minSellMetalPrice",
];

async function ensureKillstreakSchema(pool) {
  try {
    await pool.query("ALTER TABLE itemsinfo DROP COLUMN isKillstreak");
  } catch (err) {
    if (err && Number(err.errno) !== 1091) throw err;
  }
  const adds = [
    "ADD COLUMN ksLastPricedAt DATETIME NULL",
    "ADD COLUMN ksLastError VARCHAR(255) NULL",
  ];
  for (const clause of adds) {
    try {
      await pool.query("ALTER TABLE itemsinfo " + clause);
    } catch (err) {
      if (err && Number(err.errno) !== 1060) throw err;
    }
  }
  await pool.query(`CREATE TABLE IF NOT EXISTS ks_prices (
    sku VARCHAR(160) NOT NULL,
    effect VARCHAR(40) NOT NULL,
    sheen VARCHAR(40) NOT NULL,
    side ENUM('buy','sell') NOT NULL,
    keys_price INT NOT NULL,
    ref_price DECIMAL(8,2) NOT NULL,
    is_premium TINYINT(1) NOT NULL DEFAULT 0,
    samples INT NOT NULL DEFAULT 0,
    price_source ENUM('live','history') NOT NULL DEFAULT 'live',
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (sku, effect, sheen, side)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await pool.query(`CREATE TABLE IF NOT EXISTS ks_history (
    id BIGINT NOT NULL AUTO_INCREMENT,
    sku VARCHAR(160) NOT NULL,
    effect VARCHAR(40) NOT NULL,
    sheen VARCHAR(40) NOT NULL,
    side ENUM('buy','sell') NOT NULL,
    is_base TINYINT(1) NOT NULL DEFAULT 0,
    keys_price INT NOT NULL,
    ref_price DECIMAL(8,2) NOT NULL,
    samples INT NOT NULL DEFAULT 0,
    seen_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_ks_hist (sku, effect, sheen, side, seen_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await pool.query(`CREATE TABLE IF NOT EXISTS ks_daily (
    sku VARCHAR(160) NOT NULL,
    effect VARCHAR(40) NOT NULL,
    sheen VARCHAR(40) NOT NULL,
    side ENUM('buy','sell') NOT NULL,
    history_date DATE NOT NULL,
    keys_price INT NOT NULL,
    ref_price DECIMAL(8,2) NOT NULL,
    samples INT NOT NULL DEFAULT 0,
    scans INT NOT NULL DEFAULT 1,
    PRIMARY KEY (sku, effect, sheen, side, history_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

function backpackName(row) {
  const name = String((row && (row.HashName || row.itemName)) || "").trim();
  return name;
}

async function loadDaily(pool, sku) {
  const [rows] = await pool.query(
    `SELECT effect, sheen, side, history_date, keys_price, ref_price, samples
     FROM ks_daily
     WHERE sku = ? AND history_date >= DATE_SUB(CURDATE(), INTERVAL 14 DAY)`,
    [sku]
  );
  return rows.map((row) => ({
    effect: row.effect,
    sheen: row.sheen,
    side: row.side,
    historyDate: row.history_date instanceof Date ? row.history_date.toISOString().slice(0, 10) : String(row.history_date).slice(0, 10),
    keys: Number(row.keys_price) || 0,
    metal: Number(row.ref_price) || 0,
    samples: Number(row.samples) || 0,
  }));
}

async function writePrices(pool, sku, sheet, points) {
  await pool.query("DELETE FROM ks_prices WHERE sku = ?", [sku]);
  if (sheet.length) {
    const values = sheet.map((row) => [
      sku, row.effect, row.sheen, row.side, row.keys, row.metal,
      row.isPremium ? 1 : 0, row.samples || 0, row.priceSource === "history" ? "history" : "live",
    ]);
    await pool.query(
      `INSERT INTO ks_prices
        (sku, effect, sheen, side, keys_price, ref_price, is_premium, samples, price_source)
       VALUES ?`,
      [values]
    );
  }
  if (!points.length) return;
  await pool.query(
    `INSERT INTO ks_history
      (sku, effect, sheen, side, is_base, keys_price, ref_price, samples)
     VALUES ?`,
    [points.map((row) => [sku, row.effect, row.sheen, row.side, row.isBase ? 1 : 0, row.keys, row.metal, row.samples || 0])]
  );
  const flat = [];
  const marks = points.map((row) => {
    flat.push(sku, row.effect, row.sheen, row.side, row.keys, row.metal, row.samples || 0);
    return "(?, ?, ?, ?, CURDATE(), ?, ?, ?, 1)";
  });
  await pool.query(
    `INSERT INTO ks_daily
      (sku, effect, sheen, side, history_date, keys_price, ref_price, samples, scans)
     VALUES ${marks.join(", ")}
     ON DUPLICATE KEY UPDATE
       keys_price = VALUES(keys_price),
       ref_price = VALUES(ref_price),
       samples = VALUES(samples),
       scans = scans + 1`,
    flat
  );
}

async function priceKillstreakItem(pool, info, deps) {
  const sku = info && info.sku;
  const name = backpackName(info);
  if (!sku) throw new Error("killstreak row has no sku");
  if (!name) throw new Error("killstreak row has no item name");
  const keyRef = Number(deps && deps.keyRef);
  if (!(keyRef > 20)) throw new Error("key price missing");
  const snapshot = await deps.fetchSnapshot(name);
  if (!snapshot || !Array.isArray(snapshot.listings)) throw new Error("snapshot failed for " + name);
  const listings = snapshot.listings.filter((row) => !isOwn(row && row.steamid));
  const observations = listingsToObservations({ listings }, { name, weapon: name, kind: "kit", keyRef });
  const daily = await loadDaily(pool, sku);
  const { sheet, points, priced } = priceObservations(observations, keyRef, daily);
  if (!sheet.length) throw new Error("no killstreak price for " + name);
  await writePrices(pool, sku, sheet, points);
  await pool.query("UPDATE itemsinfo SET ksLastPricedAt = NOW(), ksLastError = NULL WHERE id = ?", [info.id]);
  const premiums = sheet.filter((row) => row.isPremium).length;
  console.log(
    "killstreak", sku,
    "rows=" + sheet.length,
    "premiums=" + premiums,
    "buyBase=" + (priced.buy.base ? priced.buy.base.keys + "k " + priced.buy.base.metal + "r" : "none"),
    "sellBase=" + (priced.sell.base ? priced.sell.base.keys + "k " + priced.sell.base.metal + "r" : "none")
  );
  return { sheet, points, priced };
}

function isKillstreakItem(row) {
  const name = [row && row.itemName, row && row.HashName].filter(Boolean).join("\n");
  return /killstreak/i.test(name);
}

async function markKillstreakError(pool, id, error) {
  const message = String(error && error.message ? error.message : error).slice(0, 255);
  await pool.query("UPDATE itemsinfo SET ksLastError = ? WHERE id = ?", [message, id]);
}

module.exports = {
  ensureKillstreakSchema,
  priceKillstreakItem,
  markKillstreakError,
  backpackName,
  isKillstreakItem,
  WARPAINT_COLUMNS,
};
