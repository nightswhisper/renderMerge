"use strict";

function memoryStore() {
  const bots = new Map();
  let prices = { keyRef: 0, items: [] };
  let plan = null;
  const moves = [];
  const trades = [];
  const blacklist = new Map();
  const costs = new Map();
  return {
    async upsertBot(bot) { bots.set(bot.steamid, Object.assign({}, bots.get(bot.steamid), bot, { seenAt: Date.now() })); },
    async allBots() { return [...bots.values()]; },
    async savePrices(next) { prices = next; },
    async upsertPrice(item) {
      const sku = String(item.sku);
      const items = (prices.items || []).filter((row) => row.sku !== sku);
      items.push(Object.assign({}, item, { sku }));
      prices = { keyRef: Number(item.keyRef) || prices.keyRef || 0, items };
    },
    async prices() { return prices; },
    async savePlan(body) { plan = { body, at: Date.now() }; },
    async patchPlan(body) {
      if (!plan) plan = { body, at: Date.now() };
      else plan.body = body;
    },
    async plan() { return plan; },
    async addMove(move) {
      const row = Object.assign({ id: moves.length + 1, status: "pending", at: Date.now() }, move);
      moves.push(row);
      return row;
    },
    async moves() { return moves.slice(); },
    async markMove(id, status) {
      const row = moves.find((item) => item.id === id);
      if (row) row.status = status;
    },
    async addTrade(trade) {
      trades.push(Object.assign({ at: Date.now(), accepted: false }, trade));
      const cutoff = Date.now() - 120 * 24 * 60 * 60 * 1000;
      while (trades.length && trades[0].at < cutoff) trades.shift();
    },
    async tradesFor(partner, sku) {
      return trades.filter((row) => row.partner === partner && row.sku === sku);
    },
    async blacklistAdd(steamid, reason) {
      blacklist.set(steamid, { steamid, reason, at: Date.now() });
    },
    async blacklist() { return [...blacklist.values()]; },
    async saveCost(sku, row) { costs.set(sku, row); },
    async cost(sku) { return costs.get(sku) || null; },
    async allCosts() { return costs; },
  };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS fleet_bots (
  steamid text PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  pure_ref real NOT NULL DEFAULT 0,
  stock jsonb NOT NULL DEFAULT '{}',
  seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fleet_prices (
  sku text PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  buy_ref real NOT NULL DEFAULT 0,
  sell_ref real NOT NULL DEFAULT 0,
  score real NOT NULL DEFAULT 0,
  killstreak boolean NOT NULL DEFAULT false,
  base_buy_ref real NOT NULL DEFAULT 0,
  combos jsonb NOT NULL DEFAULT '[]',
  owned_combos jsonb NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS fleet_meta (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fleet_moves (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  from_steamid text NOT NULL,
  to_steamid text NOT NULL,
  kind text NOT NULL,
  sku text NOT NULL DEFAULT '',
  count int NOT NULL DEFAULT 0,
  ref real NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending'
);
CREATE TABLE IF NOT EXISTS fleet_trades (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  bot_steamid text NOT NULL DEFAULT '',
  partner text NOT NULL,
  sku text NOT NULL,
  side text NOT NULL,
  ref real NOT NULL DEFAULT 0,
  accepted boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS fleet_trades_partner ON fleet_trades (partner, sku);
CREATE TABLE IF NOT EXISTS fleet_blacklist (
  steamid text PRIMARY KEY,
  reason text NOT NULL DEFAULT '',
  at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fleet_cost (
  sku text PRIMARY KEY,
  cost_ref real NOT NULL DEFAULT 0,
  strikes int NOT NULL DEFAULT 0,
  lock_until timestamptz,
  last_sell_ref real NOT NULL DEFAULT 0,
  last_buy_ref real NOT NULL DEFAULT 0
);
`;

function pgStore(pool) {
  return {
    async init() { await pool.query(SCHEMA); },
    async upsertBot(bot) {
      await pool.query(
        `INSERT INTO fleet_bots (steamid, name, pure_ref, stock, seen_at)
         VALUES ($1, $2, $3, $4::jsonb, now())
         ON CONFLICT (steamid) DO UPDATE
         SET name = EXCLUDED.name, pure_ref = EXCLUDED.pure_ref, stock = EXCLUDED.stock, seen_at = now()`,
        [bot.steamid, bot.name || "", Number(bot.pureRef) || 0, JSON.stringify(bot.stock || {})]
      );
    },
    async allBots() {
      const result = await pool.query("SELECT steamid, name, pure_ref, stock FROM fleet_bots");
      return result.rows.map((row) => ({
        steamid: row.steamid,
        name: row.name,
        pureRef: Number(row.pure_ref) || 0,
        stock: row.stock || {},
      }));
    },
    async savePrices(next) {
      const bySku = new Map();
      for (const item of next.items || []) {
        const sku = String(item && item.sku || "");
        if (sku) bySku.set(sku, item);
      }
      const items = [...bySku.values()].map((item) => ({
        sku: String(item.sku),
        name: item.name || "",
        buy_ref: Number(item.buyRef) || 0,
        sell_ref: Number(item.sellRef) || 0,
        score: Number(item.score) || 0,
        killstreak: !!item.killstreak,
        base_buy_ref: Number(item.baseBuyRef) || 0,
        combos: item.combos || [],
        owned_combos: item.ownedCombos || [],
      }));
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (let i = 0; i < items.length; i += 400) {
          const slice = items.slice(i, i + 400);
          await client.query(
            `INSERT INTO fleet_prices (sku, name, buy_ref, sell_ref, score, killstreak, base_buy_ref, combos, owned_combos)
             SELECT sku, name, buy_ref, sell_ref, score, killstreak, base_buy_ref,
                    COALESCE(combos, '[]'::jsonb), COALESCE(owned_combos, '[]'::jsonb)
             FROM jsonb_to_recordset($1::jsonb) AS t(
               sku text, name text, buy_ref real, sell_ref real, score real,
               killstreak boolean, base_buy_ref real, combos jsonb, owned_combos jsonb
             )
             ON CONFLICT (sku) DO UPDATE SET
               name = EXCLUDED.name,
               buy_ref = EXCLUDED.buy_ref,
               sell_ref = EXCLUDED.sell_ref,
               score = EXCLUDED.score,
               killstreak = EXCLUDED.killstreak,
               base_buy_ref = EXCLUDED.base_buy_ref,
               combos = EXCLUDED.combos,
               owned_combos = EXCLUDED.owned_combos`,
            [JSON.stringify(slice)]
          );
        }
        if (items.length) {
          await client.query("DELETE FROM fleet_prices WHERE NOT (sku = ANY($1::text[]))", [items.map((row) => row.sku)]);
        } else {
          await client.query("DELETE FROM fleet_prices");
        }
        await client.query(
          `INSERT INTO fleet_meta (key, value) VALUES ('key', $1::jsonb)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
          [JSON.stringify({ keyRef: Number(next.keyRef) || 0 })]
        );
        await client.query("COMMIT");
      } catch (err) {
        try { await client.query("ROLLBACK"); } catch (ignore) { /* the connection is already dead */ }
        throw err;
      } finally {
        client.release();
      }
    },
    async upsertPrice(item) {
      await pool.query(
        `INSERT INTO fleet_prices (sku, name, buy_ref, sell_ref, score, killstreak, base_buy_ref, combos, owned_combos)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)
         ON CONFLICT (sku) DO UPDATE SET
           name = EXCLUDED.name,
           buy_ref = EXCLUDED.buy_ref,
           sell_ref = EXCLUDED.sell_ref,
           score = EXCLUDED.score,
           killstreak = EXCLUDED.killstreak,
           base_buy_ref = EXCLUDED.base_buy_ref,
           combos = EXCLUDED.combos,
           owned_combos = CASE WHEN EXCLUDED.owned_combos = '[]'::jsonb THEN fleet_prices.owned_combos ELSE EXCLUDED.owned_combos END`,
        [
          String(item.sku), item.name || "", Number(item.buyRef) || 0, Number(item.sellRef) || 0,
          Number(item.score) || 0, !!item.killstreak, Number(item.baseBuyRef) || 0,
          JSON.stringify(item.combos || []), JSON.stringify(item.ownedCombos || []),
        ]
      );
      if (Number(item.keyRef) > 0) {
        await pool.query(
          `INSERT INTO fleet_meta (key, value) VALUES ('key', $1::jsonb)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
          [JSON.stringify({ keyRef: Number(item.keyRef) || 0 })]
        );
      }
    },
    async prices() {
      const meta = await pool.query("SELECT value FROM fleet_meta WHERE key = 'key'");
      const rows = await pool.query("SELECT * FROM fleet_prices");
      return {
        keyRef: meta.rows[0] ? Number(meta.rows[0].value.keyRef) || 0 : 0,
        items: rows.rows.map((row) => ({
          sku: row.sku,
          name: row.name,
          buyRef: Number(row.buy_ref) || 0,
          sellRef: Number(row.sell_ref) || 0,
          score: Number(row.score) || 0,
          killstreak: row.killstreak,
          baseBuyRef: Number(row.base_buy_ref) || 0,
          combos: row.combos || [],
          ownedCombos: row.owned_combos || [],
        })),
      };
    },
    async savePlan(body) {
      await pool.query(
        `INSERT INTO fleet_meta (key, value) VALUES ('plan', $1::jsonb)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [JSON.stringify({ at: Date.now(), body })]
      );
    },
    async patchPlan(body) {
      const current = await this.plan();
      const at = current ? current.at : Date.now();
      await pool.query(
        `INSERT INTO fleet_meta (key, value) VALUES ('plan', $1::jsonb)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [JSON.stringify({ at, body })]
      );
    },
    async plan() {
      const result = await pool.query("SELECT value FROM fleet_meta WHERE key = 'plan'");
      if (!result.rows[0]) return null;
      return { at: result.rows[0].value.at, body: result.rows[0].value.body };
    },
    async addMove(move) {
      const result = await pool.query(
        `INSERT INTO fleet_moves (from_steamid, to_steamid, kind, sku, count, ref, status)
         VALUES ($1,$2,$3,$4,$5,$6,'pending') RETURNING id, extract(epoch FROM at) * 1000 AS at`,
        [move.from, move.to, move.kind, move.sku || "", move.count || 0, move.ref || 0]
      );
      return {
        id: Number(result.rows[0].id),
        at: Number(result.rows[0].at),
        status: "pending",
        from: move.from,
        to: move.to,
        kind: move.kind,
        sku: move.sku || "",
        count: move.count || 0,
        ref: move.ref || 0,
      };
    },
    async moves() {
      const result = await pool.query(
        `SELECT id, extract(epoch FROM at) * 1000 AS at, from_steamid, to_steamid, kind, sku, count, ref, status
         FROM fleet_moves WHERE at > now() - interval '14 days' ORDER BY id`
      );
      return result.rows.map((row) => ({
        id: Number(row.id),
        at: Number(row.at),
        from: row.from_steamid,
        to: row.to_steamid,
        kind: row.kind,
        sku: row.sku,
        count: row.count,
        ref: Number(row.ref) || 0,
        status: row.status,
      }));
    },
    async markMove(id, status) {
      await pool.query("UPDATE fleet_moves SET status = $2 WHERE id = $1", [id, status]);
    },
    async addTrade(trade) {
      await pool.query(
        `INSERT INTO fleet_trades (bot_steamid, partner, sku, side, ref, accepted)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [trade.bot || "", trade.partner, trade.sku, trade.side, Number(trade.ref) || 0, !!trade.accepted]
      );
      await pool.query("DELETE FROM fleet_trades WHERE at < now() - interval '120 days'");
    },
    async tradesFor(partner, sku) {
      const result = await pool.query(
        `SELECT partner, sku, side, ref, accepted FROM fleet_trades WHERE partner = $1 AND sku = $2`,
        [partner, sku]
      );
      return result.rows.map((row) => ({
        partner: row.partner, sku: row.sku, side: row.side, ref: Number(row.ref) || 0, accepted: row.accepted,
      }));
    },
    async blacklistAdd(steamid, reason) {
      await pool.query(
        `INSERT INTO fleet_blacklist (steamid, reason) VALUES ($1, $2)
         ON CONFLICT (steamid) DO UPDATE SET reason = EXCLUDED.reason, at = now()`,
        [steamid, reason || ""]
      );
    },
    async blacklist() {
      const result = await pool.query("SELECT steamid, reason FROM fleet_blacklist");
      return result.rows;
    },
    async saveCost(sku, row) {
      await pool.query(
        `INSERT INTO fleet_cost (sku, cost_ref, strikes, lock_until, last_sell_ref, last_buy_ref)
         VALUES ($1,$2,$3,to_timestamp($4 / 1000.0),$5,$6)
         ON CONFLICT (sku) DO UPDATE SET
           cost_ref = EXCLUDED.cost_ref, strikes = EXCLUDED.strikes, lock_until = EXCLUDED.lock_until,
           last_sell_ref = EXCLUDED.last_sell_ref, last_buy_ref = EXCLUDED.last_buy_ref`,
        [sku, row.costRef || 0, row.strikes || 0, row.lockUntil || 0, row.lastSellRef || 0, row.lastBuyRef || 0]
      );
    },
    async cost(sku) {
      const result = await pool.query(
        `SELECT cost_ref, strikes, extract(epoch FROM lock_until) * 1000 AS lock_until, last_sell_ref, last_buy_ref
         FROM fleet_cost WHERE sku = $1`,
        [sku]
      );
      if (!result.rows[0]) return null;
      const row = result.rows[0];
      return {
        costRef: Number(row.cost_ref) || 0,
        strikes: row.strikes || 0,
        lockUntil: Number(row.lock_until) || 0,
        lastSellRef: Number(row.last_sell_ref) || 0,
        lastBuyRef: Number(row.last_buy_ref) || 0,
      };
    },
    async allCosts() {
      const result = await pool.query(
        `SELECT sku, cost_ref, strikes, extract(epoch FROM lock_until) * 1000 AS lock_until, last_sell_ref, last_buy_ref FROM fleet_cost`
      );
      const map = new Map();
      for (const row of result.rows) {
        map.set(row.sku, {
          costRef: Number(row.cost_ref) || 0,
          strikes: row.strikes || 0,
          lockUntil: Number(row.lock_until) || 0,
          lastSellRef: Number(row.last_sell_ref) || 0,
          lastBuyRef: Number(row.last_buy_ref) || 0,
        });
      }
      return map;
    },
  };
}

module.exports = { memoryStore, pgStore };
