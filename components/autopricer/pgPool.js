"use strict";
const { Pool } = require("pg");

// PostgreSQL pool and query adapter for the existing V10 engine.
// The legacy [rows] result shape is retained so the pricing algorithm stays unchanged.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required for AutoPricer PostgreSQL");
const pool = new Pool({
  connectionString,
  ssl: /sslmode=(require|verify-ca|verify-full)/i.test(connectionString) ? { rejectUnauthorized: false } : undefined,
  options: "-c timezone=UTC",
  max: Number(process.env.PRICER_DB_POOL_SIZE || 5),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000,
});

function expandBatch(sql, params) {
  if (!/\bVALUES\s*\?\s*(?:ON\s+(?:DUPLICATE|CONFLICT)|$)/i.test(sql) || !Array.isArray(params) || !Array.isArray(params[0])) return { sql, params };
  const rows = params[0];
  if (!rows.length) return { sql: sql.replace(/\bVALUES\s*\?/i, "VALUES (NULL)"), params: [] };
  const width = rows[0].length;
  const marks = [];
  let n = 1;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== width) throw new Error("Invalid batch insert row shape");
    marks.push(`(${row.map(() => `$${n++}`).join(", ")})`);
  }
  return { sql: sql.replace(/\bVALUES\s*\?/i, `VALUES ${marks.join(", ")}`), params: rows.flat() };
}

const MIXED_CASE_COLUMNS = [
  "itemName", "UrlItembptf", "BuyPriceRef", "sellPriceRef", "bptfPriceBuy", "bptfPriceSell",
  "autoPriceStatus", "HashName", "DefaultBuyKeyPrice", "DefaultBuyMetalPrice", "DefaultSellKeyPrice",
  "DefaultSellMetalPrice", "minSellKeyPrice", "minSellMetalPrice", "maxBuyKeyPrice", "maxBuyMetalPrice",
  "buyPriceWellBeing", "sellPriceWellBeing", "lastBuyPriceInRangeTime", "lastSellPriceInRangeTime",
  "profitScore", "bptfListingCount", "canMatchBest", "lastScoredAt", "listingAvailability",
  "topBuyRef", "topSellRef", "pricedbSellRef", "ksLastPricedAt", "ksLastError"
];

function convert(sql, params) {
  let q = String(sql);
  q = q.replace(/\bDATE_SUB\(UTC_DATE\(\),\s*INTERVAL\s+(\d+)\s+DAY\)/gi, "(CURRENT_DATE - INTERVAL '$1 days')::date");
  q = q.replace(/\bDATE_SUB\(CURDATE\(\),\s*INTERVAL\s+(\d+)\s+DAY\)/gi, "(CURRENT_DATE - INTERVAL '$1 days')::date");
  q = q.replace(/\bDATE_SUB\(UTC_TIMESTAMP\(\),\s*INTERVAL\s+(\d+)\s+DAY\)/gi, "(CURRENT_TIMESTAMP - INTERVAL '$1 days')");
  q = q.replace(/\bUTC_TIMESTAMP\(\)/gi, "CURRENT_TIMESTAMP");
  q = q.replace(/\bCURDATE\(\)/gi, "CURRENT_DATE");
  q = q.replace(/\bNOW\(\)/gi, "CURRENT_TIMESTAMP");
  q = q.replace(/\bIFNULL\s*\(/gi, "COALESCE(");
  q = q.replace(/DATE_FORMAT\(\s*history_date\s*,\s*'%Y-%m-%d'\s*\)/gi, "TO_CHAR(history_date, 'YYYY-MM-DD')");
  // MySQL identifiers are case-insensitive; quoted PostgreSQL identifiers are not.
  for (const column of MIXED_CASE_COLUMNS) {
    q = q.replace(new RegExp(`(?<![A-Za-z0-9_\"])${column}(?![A-Za-z0-9_\"])`, "g"), `"${column}"`);
  }
  const batch = expandBatch(q, params || []);
  q = batch.sql;
  let index = 0;
  q = q.replace(/\?/g, () => `$${++index}`);
  return { sql: q, params: batch.params };
}

async function query(sql, params = []) {
  const c = convert(sql, params);
  const result = await pool.query(c.sql, c.params);
  return [result.rows, result];
}

module.exports = { query, end: () => pool.end(), raw: pool, _convert: convert, _expandBatch: expandBatch };
