"use strict";

const fs = require("fs");
const path = require("path");
const { Client } = require("pg");

const TABLES = {
  itemsinfo: [
    "id", "sku", "itemname", "urlitembptf", "buypriceref", "sellpriceref", "bptfpricebuy", "bptfpricesell",
    "autopricestatus", "hashname", "defaultbuykeyprice", "defaultbuymetalprice", "defaultsellkeyprice", "defaultsellmetalprice",
    "minsellkeyprice", "minsellmetalprice", "maxbuykeyprice", "maxbuymetalprice", "buypricewellbeing", "sellpricewellbeing",
    "lastbuypriceinrangetime", "lastsellpriceinrangetime", "profitscore", "bptflistingcount", "canmatchbest", "lastscoredat",
    "listingavailability", "topbuyref", "topsellref", "pricedbsellref", "kslastpricedat", "kslasterror",
  ],
  ks_daily: ["sku", "effect", "sheen", "side", "history_date", "keys_price", "ref_price", "samples", "scans"],
  ks_history: ["id", "sku", "effect", "sheen", "side", "is_base", "keys_price", "ref_price", "samples", "seen_at"],
  ks_prices: ["sku", "effect", "sheen", "side", "keys_price", "ref_price", "is_premium", "samples", "price_source", "updated_at"],
  listing_history: ["id", "listing_id", "item_id", "sku", "intent", "price_ref", "keys_part", "metal_part", "steamid", "seen_at", "first_seen", "last_seen", "seen_count"],
  market_history_daily: [
    "sku", "history_date", "buy_cluster_ref", "buy_best_ref", "buy_listing_count", "buy_trader_count", "buy_samples",
    "sell_cluster_ref", "sell_best_ref", "sell_listing_count", "sell_trader_count", "sell_samples", "updated_at",
  ],
};

const SCHEMA = `
DROP TABLE IF EXISTS pricer_ks_daily, pricer_ks_prices, pricer_price_log, pricer_pricedb, pricer_prices, pricer_seen, pricer_traders;
DROP TABLE IF EXISTS listing_history, market_history_daily, ks_daily, ks_history, ks_prices, itemsinfo;

CREATE TABLE itemsinfo (
  id integer PRIMARY KEY,
  sku text,
  itemname text,
  urlitembptf text,
  buypriceref double precision,
  sellpriceref double precision,
  bptfpricebuy double precision,
  bptfpricesell double precision,
  autopricestatus integer,
  hashname text,
  defaultbuykeyprice double precision,
  defaultbuymetalprice double precision,
  defaultsellkeyprice double precision,
  defaultsellmetalprice double precision,
  minsellkeyprice double precision,
  minsellmetalprice double precision,
  maxbuykeyprice double precision,
  maxbuymetalprice double precision,
  buypricewellbeing integer,
  sellpricewellbeing integer,
  lastbuypriceinrangetime timestamp,
  lastsellpriceinrangetime timestamp,
  profitscore numeric(12,4),
  bptflistingcount integer,
  canmatchbest smallint,
  lastscoredat timestamp,
  listingavailability smallint NOT NULL DEFAULT 1,
  topbuyref numeric(12,2),
  topsellref numeric(12,2),
  pricedbsellref numeric(12,2),
  kslastpricedat timestamp,
  kslasterror varchar(255)
);

CREATE TABLE ks_daily (
  sku varchar(160) NOT NULL,
  effect varchar(40) NOT NULL,
  sheen varchar(40) NOT NULL,
  side varchar(8) NOT NULL,
  history_date date NOT NULL,
  keys_price integer NOT NULL,
  ref_price numeric(8,2) NOT NULL,
  samples integer NOT NULL DEFAULT 0,
  scans integer NOT NULL DEFAULT 1,
  PRIMARY KEY (sku, effect, sheen, side, history_date)
);

CREATE TABLE ks_history (
  id bigint PRIMARY KEY,
  sku varchar(160) NOT NULL,
  effect varchar(40) NOT NULL,
  sheen varchar(40) NOT NULL,
  side varchar(8) NOT NULL,
  is_base smallint NOT NULL DEFAULT 0,
  keys_price integer NOT NULL,
  ref_price numeric(8,2) NOT NULL,
  samples integer NOT NULL DEFAULT 0,
  seen_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_ks_hist ON ks_history (sku, effect, sheen, side, seen_at);

CREATE TABLE ks_prices (
  sku varchar(160) NOT NULL,
  effect varchar(40) NOT NULL,
  sheen varchar(40) NOT NULL,
  side varchar(8) NOT NULL,
  keys_price integer NOT NULL,
  ref_price numeric(8,2) NOT NULL,
  is_premium smallint NOT NULL DEFAULT 0,
  samples integer NOT NULL DEFAULT 0,
  price_source varchar(16) NOT NULL DEFAULT 'live',
  updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (sku, effect, sheen, side)
);

CREATE TABLE listing_history (
  id bigint PRIMARY KEY,
  listing_id varchar(64) UNIQUE,
  item_id integer NOT NULL,
  sku varchar(64) NOT NULL,
  intent varchar(8) NOT NULL,
  price_ref numeric(10,2) NOT NULL,
  keys_part integer NOT NULL DEFAULT 0,
  metal_part numeric(6,2) NOT NULL DEFAULT 0,
  steamid varchar(20),
  seen_at timestamp NOT NULL,
  first_seen timestamp,
  last_seen timestamp,
  seen_count integer NOT NULL DEFAULT 1
);
CREATE INDEX idx_listing_sku_time ON listing_history (sku, last_seen);

CREATE TABLE market_history_daily (
  sku varchar(64) NOT NULL,
  history_date date NOT NULL,
  buy_cluster_ref numeric(12,2) NOT NULL DEFAULT 0,
  buy_best_ref numeric(12,2) NOT NULL DEFAULT 0,
  buy_listing_count integer NOT NULL DEFAULT 0,
  buy_trader_count integer NOT NULL DEFAULT 0,
  buy_samples integer NOT NULL DEFAULT 0,
  sell_cluster_ref numeric(12,2) NOT NULL DEFAULT 0,
  sell_best_ref numeric(12,2) NOT NULL DEFAULT 0,
  sell_listing_count integer NOT NULL DEFAULT 0,
  sell_trader_count integer NOT NULL DEFAULT 0,
  sell_samples integer NOT NULL DEFAULT 0,
  updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (sku, history_date)
);

CREATE SEQUENCE IF NOT EXISTS listing_history_id_seq;
CREATE SEQUENCE IF NOT EXISTS ks_history_id_seq;
`;

function parseRows(sql) {
  const rows = [];
  let search = 0;
  while (search < sql.length) {
    const insertAt = sql.indexOf("INSERT INTO", search);
    if (insertAt < 0) break;
    let i = sql.indexOf("VALUES", insertAt);
    if (i < 0) break;
    i = sql.indexOf("(", i);
    while (i >= 0 && i < sql.length) {
      if (sql[i] !== "(") {
        if (sql[i] === ";") break;
        i += 1;
        continue;
      }
      i += 1;
      const row = [];
      while (i < sql.length) {
        while (sql[i] === " " || sql[i] === "\n" || sql[i] === "\r" || sql[i] === "\t") i += 1;
        if (sql[i] === ")") { i += 1; break; }
        if (sql.startsWith("NULL", i) && !/[A-Za-z0-9_]/.test(sql[i + 4] || "")) {
          row.push(null);
          i += 4;
        } else if (sql[i] === "'") {
          i += 1;
          let value = "";
          while (i < sql.length) {
            if (sql[i] === "\\") {
              const next = sql[i + 1];
              if (next === "n") value += "\n";
              else if (next === "r") value += "\r";
              else if (next === "t") value += "\t";
              else if (next === "0") value += "\0";
              else value += next;
              i += 2;
            } else if (sql[i] === "'") {
              if (sql[i + 1] === "'") { value += "'"; i += 2; }
              else { i += 1; break; }
            } else {
              value += sql[i];
              i += 1;
            }
          }
          row.push(value);
        } else {
          let j = i;
          while (j < sql.length && sql[j] !== "," && sql[j] !== ")") j += 1;
          const token = sql.slice(i, j).trim();
          row.push(token === "" ? null : token);
          i = j;
        }
        while (sql[i] === " " || sql[i] === "\n" || sql[i] === "\r") i += 1;
        if (sql[i] === ",") i += 1;
      }
      rows.push(row);
      while (i < sql.length && sql[i] !== "(" && sql[i] !== ";") i += 1;
      if (sql[i] !== "(") break;
    }
    search = Math.max(i, insertAt + 1);
  }
  return rows;
}

async function insertBatches(client, table, cols, rows) {
  const width = cols.length;
  const batchSize = Math.max(1, Math.floor(5000 / width));
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = rows.slice(offset, offset + batchSize);
    const values = [];
    const tuples = batch.map((row) => {
      const holes = row.map((cell) => {
        values.push(cell);
        return "$" + values.length;
      });
      return "(" + holes.join(", ") + ")";
    });
    await client.query(
      "INSERT INTO " + table + " (" + cols.join(", ") + ") VALUES " + tuples.join(", "),
      values
    );
    if (offset === 0 || offset + batchSize >= rows.length || offset % (batchSize * 20) === 0) {
      console.log(table, "inserted", Math.min(offset + batch.length, rows.length), "/", rows.length);
    }
  }
}

function readRow(sql, i) {
  if (sql[i] !== "(") return null;
  i += 1;
  const row = [];
  while (i < sql.length) {
    while (sql[i] === " " || sql[i] === "\n" || sql[i] === "\r" || sql[i] === "\t") i += 1;
    if (sql[i] === ")") return { row, next: i + 1 };
    if (sql.startsWith("NULL", i) && !/[A-Za-z0-9_]/.test(sql[i + 4] || "")) {
      row.push(null);
      i += 4;
    } else if (sql[i] === "'") {
      i += 1;
      let value = "";
      while (i < sql.length) {
        if (sql[i] === "\\") {
          const next = sql[i + 1];
          if (next === "n") value += "\n";
          else if (next === "r") value += "\r";
          else if (next === "t") value += "\t";
          else if (next === "0") value += "\0";
          else value += next;
          i += 2;
        } else if (sql[i] === "'") {
          if (sql[i + 1] === "'") { value += "'"; i += 2; }
          else { i += 1; break; }
        } else {
          value += sql[i];
          i += 1;
        }
      }
      row.push(value);
    } else {
      let j = i;
      while (j < sql.length && sql[j] !== "," && sql[j] !== ")") j += 1;
      const token = sql.slice(i, j).trim();
      row.push(token === "" ? null : token);
      i = j;
    }
    while (sql[i] === " " || sql[i] === "\n" || sql[i] === "\r") i += 1;
    if (sql[i] === ",") i += 1;
  }
  return { row, next: i };
}

async function loadFile(client, file, table) {
  const sql = fs.readFileSync(file, "utf8");
  const cols = TABLES[table];
  let parsed = 0;
  let stored = 0;
  await client.query("BEGIN");
  let search = 0;
  while (search < sql.length) {
    const insertAt = sql.indexOf("INSERT INTO", search);
    if (insertAt < 0) break;
    let i = sql.indexOf("VALUES", insertAt);
    if (i < 0) break;
    i = sql.indexOf("(", i);
    const batch = [];
    while (i >= 0 && i < sql.length) {
      if (sql[i] !== "(") {
        if (sql[i] === ";") break;
        i += 1;
        continue;
      }
      const got = readRow(sql, i);
      if (!got) break;
      if (got.row.length !== cols.length) {
        throw new Error(table + " width " + got.row.length + " expected " + cols.length);
      }
      batch.push(got.row);
      parsed += 1;
      i = got.next;
      while (i < sql.length && sql[i] !== "(" && sql[i] !== ";") i += 1;
      if (batch.length >= 400) {
        await insertBatches(client, table, cols, batch.splice(0));
        stored += 400;
        if (stored % 20000 === 0) console.log(table, "inserted", stored);
      }
      if (sql[i] !== "(") break;
    }
    if (batch.length) {
      await insertBatches(client, table, cols, batch);
      stored += batch.length;
    }
    search = Math.max(i, insertAt + 1);
  }
  await client.query("COMMIT");
  console.log(table, "parsed", parsed, "stored", stored);
}

async function main() {
  const dir = process.argv[2];
  if (!dir) throw new Error("dump directory required");
  const raw = process.env.DATABASE_URL || "";
  const client = new Client({
    connectionString: raw.replace(/([?&])sslmode=[^&]*/g, "$1").replace(/[?&]$/, ""),
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();
  const before = await client.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
  console.log("tables before:", before.rows.map((row) => row.tablename).join(", ") || "(none)");
  const exists = await client.query("SELECT to_regclass('public.itemsinfo') AS t");
  if (exists.rows[0].t) {
    const count = await client.query("SELECT COUNT(*)::int AS n FROM itemsinfo");
    if (count.rows[0].n > 0) {
      console.log("itemsinfo already has " + count.rows[0].n + " rows, dump skipped");
      await client.end();
      return;
    }
  }
  await client.query(SCHEMA);
  const files = {
    itemsinfo: "tf2items_itemsinfo.sql",
    ks_daily: "tf2items_ks_daily.sql",
    ks_history: "tf2items_ks_history.sql",
    ks_prices: "tf2items_ks_prices.sql",
    listing_history: "tf2items_listing_history.sql",
    market_history_daily: "tf2items_market_history_daily.sql",
  };
  for (const [table, file] of Object.entries(files)) {
    await loadFile(client, path.join(dir, file), table);
  }
  await client.query("SELECT setval('listing_history_id_seq', GREATEST((SELECT COALESCE(MAX(id), 1) FROM listing_history), 1))");
  await client.query("SELECT setval('ks_history_id_seq', GREATEST((SELECT COALESCE(MAX(id), 1) FROM ks_history), 1))");
  await client.query("ALTER TABLE listing_history ALTER COLUMN id SET DEFAULT nextval('listing_history_id_seq')");
  await client.query("ALTER TABLE ks_history ALTER COLUMN id SET DEFAULT nextval('ks_history_id_seq')");
  await client.query("DELETE FROM listing_history WHERE COALESCE(last_seen, seen_at) < NOW() - INTERVAL '30 days'");
  const left = await client.query(`
    SELECT 'itemsinfo' AS t, COUNT(*)::int AS n FROM itemsinfo
    UNION ALL SELECT 'listing_history', COUNT(*)::int FROM listing_history
    UNION ALL SELECT 'market_history_daily', COUNT(*)::int FROM market_history_daily
    UNION ALL SELECT 'ks_prices', COUNT(*)::int FROM ks_prices
    UNION ALL SELECT 'ks_history', COUNT(*)::int FROM ks_history
    UNION ALL SELECT 'ks_daily', COUNT(*)::int FROM ks_daily
  `);
  console.log(left.rows.map((row) => row.t + "=" + row.n).join(" "));
  const kept = await client.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND (tablename LIKE 'fleet_%' OR tablename LIKE 'proxy_%' OR tablename LIKE 'scorer_%') ORDER BY 1");
  console.log("kept:", kept.rows.map((row) => row.tablename).join(", ") || "(none)");
  await client.end();
  console.log("dump loaded");
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { parseRows };
