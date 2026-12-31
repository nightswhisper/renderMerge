"use strict";

const { Pool, types } = require("pg");

const CANON = {
  itemname: "itemName",
  urlitembptf: "UrlItembptf",
  buypriceref: "BuyPriceRef",
  sellpriceref: "sellPriceRef",
  bptfpricebuy: "bptfPriceBuy",
  bptfpricesell: "bptfPriceSell",
  autopricestatus: "autoPriceStatus",
  hashname: "HashName",
  defaultbuykeyprice: "DefaultBuyKeyPrice",
  defaultbuymetalprice: "DefaultBuyMetalPrice",
  defaultsellkeyprice: "DefaultSellKeyPrice",
  defaultsellmetalprice: "DefaultSellMetalPrice",
  minsellkeyprice: "minSellKeyPrice",
  minsellmetalprice: "minSellMetalPrice",
  maxbuykeyprice: "maxBuyKeyPrice",
  maxbuymetalprice: "maxBuyMetalPrice",
  buypricewellbeing: "buyPriceWellBeing",
  sellpricewellbeing: "sellPriceWellBeing",
  lastbuypriceinrangetime: "lastBuyPriceInRangeTime",
  lastsellpriceinrangetime: "lastSellPriceInRangeTime",
  profitscore: "profitScore",
  bptflistingcount: "bptfListingCount",
  canmatchbest: "canMatchBest",
  lastscoredat: "lastScoredAt",
  listingavailability: "listingAvailability",
  topbuyref: "topBuyRef",
  topsellref: "topSellRef",
  pricedbsellref: "pricedbSellRef",
  kslastpricedat: "ksLastPricedAt",
  kslasterror: "ksLastError",
};

const COLUMNS = {
  market_history_daily: [
    "buy_cluster_ref", "buy_best_ref", "buy_listing_count", "buy_trader_count", "buy_samples",
    "sell_cluster_ref", "sell_best_ref", "sell_listing_count", "sell_trader_count", "sell_samples",
    "updated_at", "history_date", "sku",
  ],
  listing_history: [
    "listing_id", "item_id", "price_ref", "keys_part", "metal_part", "steamid",
    "seen_at", "first_seen", "last_seen", "seen_count", "intent", "sku",
  ],
  ks_daily: ["keys_price", "ref_price", "history_date", "samples", "scans", "effect", "sheen", "side", "sku"],
};

function splitAssignments(body) {
  const parts = [];
  let depth = 0;
  let cur = "";
  let quote = null;
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; cur += c; continue; }
    if (c === "(") { depth += 1; cur += c; continue; }
    if (c === ")") { depth -= 1; cur += c; continue; }
    if (c === "," && depth === 0) { parts.push(cur); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function qualifyUpdate(sql, table) {
  const marker = "DO UPDATE SET";
  const at = sql.toUpperCase().indexOf(marker);
  const cols = COLUMNS[table];
  if (at < 0 || !cols) return sql;
  const assignments = splitAssignments(sql.slice(at + marker.length)).map((part) => {
    const eq = part.indexOf("=");
    if (eq < 0) return part;
    let rhs = part.slice(eq + 1);
    for (const col of cols) {
      rhs = rhs.replace(new RegExp("(?<![.\\w])" + col + "\\b", "gi"), table + "." + col);
    }
    return part.slice(0, eq) + "=" + rhs;
  });
  return sql.slice(0, at + marker.length) + assignments.join(",");
}

const CONFLICT = {
  market_history_daily: "(sku, history_date)",
  listing_history: "(listing_id)",
  ks_daily: "(sku, effect, sheen, side, history_date)",
  ks_prices: "(sku, effect, sheen, side)",
};

function utcTimestamp(value) {
  if (value == null) return null;
  return new Date(String(value).replace(" ", "T") + "Z");
}

types.setTypeParser(1114, utcTimestamp);
types.setTypeParser(1082, (value) => (value == null ? null : new Date(value + "T00:00:00Z")));
types.setTypeParser(1700, (value) => (value == null ? null : Number(value)));

function connectionString(raw) {
  return String(raw || "").replace(/([?&])sslmode=[^&]*/g, "$1").replace(/[?&]$/, "");
}

function splitArgs(sql, start) {
  const args = [];
  let i = start;
  let depth = 0;
  let cur = "";
  let quote = null;
  while (i < sql.length) {
    const c = sql[i];
    if (quote) {
      cur += c;
      if (c === "\\" ) { cur += sql[i + 1] || ""; i += 2; continue; }
      if (c === quote) {
        if (sql[i + 1] === quote) { cur += sql[i + 1]; i += 2; continue; }
        quote = null;
      }
      i += 1;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; cur += c; i += 1; continue; }
    if (c === "(") { depth += 1; cur += c; i += 1; continue; }
    if (c === ")") {
      if (depth === 0) {
        args.push(cur.trim());
        return { args, end: i + 1 };
      }
      depth -= 1;
      cur += c;
      i += 1;
      continue;
    }
    if (c === "," && depth === 0) {
      args.push(cur.trim());
      cur = "";
      i += 1;
      continue;
    }
    cur += c;
    i += 1;
  }
  return null;
}

function replaceMysqlIf(sql) {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const m = /\bIF\s*\(/i.exec(sql.slice(i));
    if (!m) { out += sql.slice(i); break; }
    const found = splitArgs(sql, i + m.index + m[0].length);
    if (!found || found.args.length !== 3) {
      out += sql.slice(i, i + m.index + m[0].length);
      i += m.index + m[0].length;
      continue;
    }
    out += sql.slice(i, i + m.index);
    out += "CASE WHEN " + replaceMysqlIf(found.args[0]) + " THEN " + replaceMysqlIf(found.args[1]) + " ELSE " + replaceMysqlIf(found.args[2]) + " END";
    i = found.end;
  }
  return out;
}

function translate(sql) {
  let text = sql.replace(/`/g, "");
  text = text
    .replace(/DATE_FORMAT\(\s*history_date\s*,\s*'%Y-%m-%d'\s*\)/gi, "to_char(history_date, 'YYYY-MM-DD')")
    .replace(/DATE_SUB\(\s*UTC_TIMESTAMP\(\)\s*,\s*INTERVAL\s+(\d+)\s+DAY\s*\)/gi, "(NOW() - INTERVAL '$1 days')")
    .replace(/DATE_SUB\(\s*UTC_DATE\(\)\s*,\s*INTERVAL\s+(\d+)\s+DAY\s*\)/gi, "(CURRENT_DATE - INTERVAL '$1 days')")
    .replace(/DATE_SUB\(\s*CURDATE\(\)\s*,\s*INTERVAL\s+(\d+)\s+DAY\s*\)/gi, "(CURRENT_DATE - INTERVAL '$1 days')")
    .replace(/\bUTC_TIMESTAMP\(\)/gi, "NOW()")
    .replace(/\bUTC_DATE\(\)/gi, "CURRENT_DATE")
    .replace(/\bCURDATE\(\)/gi, "CURRENT_DATE")
    .replace(/\bIFNULL\s*\(/gi, "COALESCE(");
  text = replaceMysqlIf(text);
  text = text.replace(/VALUES\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)/g, "EXCLUDED.$1");
  const table = ((text.match(/INSERT\s+INTO\s+([A-Za-z_][A-Za-z0-9_]*)/i) || [])[1] || "").toLowerCase();
  const key = CONFLICT[table];
  if (key && /ON\s+DUPLICATE\s+KEY\s+UPDATE/i.test(text)) {
    text = text.replace(/ON\s+DUPLICATE\s+KEY\s+UPDATE/i, "ON CONFLICT " + key + " DO UPDATE SET");
    if (table === "market_history_daily" && !/updated_at\s*=/i.test(text)) text += ", updated_at = NOW()";
    text = qualifyUpdate(text, table);
  }
  text = text.replace(/\s+ON\s+UPDATE\s+CURRENT_TIMESTAMP/gi, "");
  text = text.replace(/\s*ENGINE\s*=\s*\w+(?:\s+DEFAULT\s+CHARSET\s*=\s*\w+)?(?:\s+COLLATE\s*=\s*\w+)?/gi, "");
  text = text.replace(/,?\s*KEY\s+[A-Za-z0-9_]+\s*\([^)]*\)/gi, "");
  text = text.replace(/ENUM\s*\((?:'[^']*'\s*,\s*)*'[^']*'\)/gi, (m) => (/live/i.test(m) ? "VARCHAR(16)" : "VARCHAR(8)"));
  text = text.replace(/\bTINYINT(?:\s*\(\s*\d+\s*\))?/gi, "SMALLINT");
  text = text.replace(/\bAUTO_INCREMENT\b/gi, "GENERATED BY DEFAULT AS IDENTITY");
  text = text.replace(/\bDATETIME\b/gi, "TIMESTAMP");
  text = text.replace(/\bDROP\s+COLUMN\s+(?!IF\s+EXISTS\b)/gi, "DROP COLUMN IF EXISTS ");
  text = text.replace(/\bADD\s+COLUMN\s+(?!IF\s+NOT\s+EXISTS\b)/gi, "ADD COLUMN IF NOT EXISTS ");
  return text;
}

function remap(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) out[CANON[key] || key] = value;
  return out;
}

function createPool(databaseUrl) {
  const opts = typeof databaseUrl === "string" ? { connectionString: databaseUrl } : (databaseUrl || {});
  const raw = connectionString(opts.connectionString || process.env.DATABASE_URL || "");
  const pool = new Pool({
    connectionString: raw,
    max: 4,
    ssl: raw ? { rejectUnauthorized: false } : false,
    options: "-c timezone=UTC",
  });
  pool.on("error", (err) => console.error("pricer db", err.message));

  async function query(sql, params) {
    const list = params || [];
    let text = translate(sql);
    const values = [];
    if (list.length === 1 && Array.isArray(list[0]) && Array.isArray(list[0][0]) && /VALUES \?/i.test(text)) {
      const tuples = [];
      let n = 1;
      for (const row of list[0]) {
        const holes = [];
        for (const cell of row) {
          holes.push("$" + n);
          n += 1;
          values.push(cell);
        }
        tuples.push("(" + holes.join(", ") + ")");
      }
      text = text.replace(/VALUES \?/i, "VALUES " + tuples.join(", "));
    } else {
      let n = 1;
      text = text.replace(/\?/g, () => "$" + (n++));
      for (const cell of list) values.push(cell);
    }
    const result = await pool.query(text, values);
    return [result.rows.map(remap)];
  }

  return { query, pool };
}

module.exports = { createPool, translate, connectionString };
