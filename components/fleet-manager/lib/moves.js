"use strict";

const { roundScrap } = require("./money");

const PAIR_COOLDOWN_MS = 12 * 60 * 60 * 1000;

function highestBuy(bot) {
  let top = 0;
  for (const listing of bot.listings || []) {
    if (listing.buy && listing.buy.ref > top) top = listing.buy.ref;
  }
  return top;
}

// A small percent over the highest buy only when the fleet can spare it.
function pureNeed(highest, totalPure, reserved) {
  if (!(highest > 0)) return 0;
  const spare = totalPure - reserved;
  const rich = spare >= totalPure * 0.2 && spare >= highest;
  return roundScrap(highest * (rich ? 1.08 : 1));
}

function pairKey(a, b) {
  return [a, b].sort().join("|");
}

function recentlyTraded(history, a, b, now) {
  return (history || []).some((row) => {
    if (row.status === "failed") return false;
    if (now - row.at < PAIR_COOLDOWN_MS && pairKey(row.from, row.to) === pairKey(a, b)) return true;
    if (row.status === "pending" && (row.from === a || row.from === b || row.to === a || row.to === b)) return true;
    return false;
  });
}

function botBusy(history, steamid, now) {
  return (history || []).some((row) => {
    if (row.status === "failed") return false;
    if (row.from !== steamid && row.to !== steamid) return false;
    if (row.status === "pending") return true;
    return now - Number(row.at) < PAIR_COOLDOWN_MS;
  });
}

// One outgoing trade per bot. Never both directions. Never while a trade is still pending.
function chooseMoves(input) {
  const now = Number(input.now) || Date.now();
  const bots = input.bots || [];
  const history = input.history || [];
  const byId = new Map(bots.map((bot) => [bot.steamid, bot]));
  const outgoing = new Set();
  const usedPairs = new Set();
  const moves = [];

  function blocked(from, to) {
    if (!from || !to || from === to) return true;
    if (outgoing.has(from)) return true;
    if (botBusy(history, from, now) || botBusy(history, to, now)) return true;
    if (recentlyTraded(history, from, to, now)) return true;
    const key = pairKey(from, to);
    if (usedPairs.has(key)) return true;
    return false;
  }

  function take(move) {
    if (blocked(move.from, move.to)) return false;
    outgoing.add(move.from);
    usedPairs.add(pairKey(move.from, move.to));
    moves.push(move);
    return true;
  }

  const owners = new Map();
  for (const bot of bots) {
    for (const listing of bot.listings || []) {
      if (!owners.has(listing.sku)) owners.set(listing.sku, bot.steamid);
    }
  }

  const stock = [];
  for (const bot of bots) {
    for (const [sku, count] of Object.entries(bot.stock || {})) {
      const n = Number(count) || 0;
      if (!(n > 0)) continue;
      const owner = owners.get(sku);
      if (!owner || owner === bot.steamid) continue;
      stock.push({ from: bot.steamid, to: owner, sku, count: n });
    }
  }
  stock.sort((a, b) => b.count - a.count);
  for (const row of stock) {
    take({ kind: "stock", from: row.from, to: row.to, sku: row.sku, count: row.count, ref: 0 });
  }

  const reserved = bots.reduce((sum, bot) => sum + highestBuy(bot), 0);
  const totalPure = bots.reduce((sum, bot) => sum + (Number(bot.pureRef) || 0), 0);
  const needs = bots.map((bot) => {
    const high = highestBuy(bot);
    const need = pureNeed(high, totalPure, reserved);
    return { bot, high, need, short: roundScrap(need - bot.pureRef) };
  }).filter((row) => row.short > 0.05);

  for (const row of needs.sort((a, b) => b.short - a.short)) {
    const target = row.bot;
    let donor = null;
    let bestExcess = 0;
    for (const other of bots) {
      if (other.steamid === target.steamid) continue;
      const otherNeed = pureNeed(highestBuy(other), totalPure, reserved);
      const excess = other.pureRef - otherNeed - row.short;
      if (excess < -0.001) continue;
      if (!donor || excess > bestExcess) {
        donor = other;
        bestExcess = excess;
      }
    }
    if (!donor) continue;
    const amount = roundScrap(row.short);
    if (!(amount > 0)) continue;
    take({
      kind: "pure",
      from: donor.steamid,
      to: target.steamid,
      sku: "",
      count: 0,
      ref: amount,
    });
  }

  return moves;
}

module.exports = { highestBuy, pureNeed, chooseMoves, PAIR_COOLDOWN_MS };
