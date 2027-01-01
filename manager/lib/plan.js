"use strict";

const { roundScrap } = require("./money");

// One backpack.tf listing until the bot actually holds the item. A bank with
// stock posts the buy and the sell, so that is two slots.
function slotCost(listing) {
  const sells = listing.sells ? listing.sells.length : 0;
  const buy = listing.buy ? 1 : 0;
  if (listing.buy && sells > 0 && !(Number(listing.stock) > 0)) return 1;
  return buy + sells;
}

function scoreOf(item) {
  return Number(item.score) || 0;
}

function listingScore(row) {
  return Number(row && row.score) || 0;
}

// The scorer's score is expected ref profit per day once both sides have
// actually traded. A pricer edge with no trades yet is still a rank: three
// hours of history must not store a profitable item as 0. The paper rank is
// a quarter of 2% of the edge, so a measured score stays above a quiet gap
// unless that gap is enormous. Killstreaks and books that do not clear one
// scrap on each side stay 0 and do not take a slot.
function stampScore(item, row) {
  const buy = Number(item.buyRef) || 0;
  const sell = Number(item.sellRef) || 0;
  const margin = sell - buy - 0.22;
  if (item.killstreak || !(buy > 0) || !(sell > 0) || !(margin > 0)) {
    return Object.assign({}, item, { score: 0 });
  }
  const measured = listingScore(row);
  const buysPerDay = Number(row && row.buysPerDay) || 0;
  const sellsPerDay = Number(row && row.sellsPerDay) || 0;
  const rate = Math.min(buysPerDay, sellsPerDay);
  const speed = rate > 0 ? rate : 0.02;
  const fromBook = margin * speed * (rate > 0 ? 1 : 0.25);
  const score = Math.max(measured, fromBook);
  return Object.assign({}, item, { score: +Math.max(score, 0.0001).toFixed(4) });
}

function bandDistance(bot, buyRef) {
  if (buyRef >= bot.bandMin && buyRef <= bot.bandMax) return 0;
  if (buyRef < bot.bandMin) return bot.bandMin - buyRef;
  return buyRef - bot.bandMax;
}

function assignBands(bots, buyRefs) {
  const ordered = bots.slice().sort((a, b) => a.pureRef - b.pureRef || a.steamid.localeCompare(b.steamid));
  const sorted = buyRefs.slice().sort((a, b) => a - b);
  const n = Math.max(1, ordered.length);
  for (let i = 0; i < ordered.length; i += 1) {
    const start = Math.floor((i / n) * sorted.length);
    const end = Math.floor(((i + 1) / n) * sorted.length);
    const slice = sorted.slice(start, Math.max(end, start + 1));
    ordered[i].bandMin = slice.length ? slice[0] : 0;
    ordered[i].bandMax = slice.length ? slice[slice.length - 1] : Infinity;
  }
  return ordered;
}

function affordableBuy(item, buyCap) {
  const cap = buyCap + 0.001;
  if (!item.killstreak) {
    const buy = roundScrap(item.buyRef);
    return buy > 0 && buy <= cap ? buy : 0;
  }
  const choices = [];
  const base = roundScrap(item.baseBuyRef || 0);
  if (base > 0 && base <= cap) choices.push(base);
  for (const combo of item.combos || []) {
    const ref = roundScrap(combo.ref || 0);
    if (ref > 0 && ref <= cap) choices.push(ref);
  }
  if (choices.length) return Math.max.apply(null, choices);
  const hasSheet = base > 0 || (item.combos || []).some((row) => Number(row.ref) > 0);
  if (hasSheet) return 0;
  const buy = roundScrap(item.buyRef);
  return buy > 0 && buy <= cap ? buy : 0;
}

function plan(input) {
  const slotsEach = Math.max(1, Number(input.slotsPerBot) || 70);
  const maxShare = Number(input.maxBuyShare) > 0 ? Number(input.maxBuyShare) : 0.2;
  const notes = [];
  const bots = (input.bots || []).map((bot) => ({
    name: bot.name || bot.steamid,
    steamid: String(bot.steamid || ""),
    pureRef: Math.max(0, Number(bot.pureRef) || 0),
    stock: bot.stock || {},
    listings: [],
    slotsUsed: 0,
    bandMin: 0,
    bandMax: Infinity,
  }));
  const totalPure = roundScrap(bots.reduce((sum, bot) => sum + bot.pureRef, 0));
  const buyCap = roundScrap(totalPure * maxShare);

  const items = (input.items || []).map((item) => {
    const buyRef = roundScrap(item.buyRef);
    const sellRef = roundScrap(item.sellRef);
    const stock = {};
    let owned = 0;
    for (const bot of bots) {
      const count = Number(bot.stock[item.sku]) || 0;
      if (count > 0) {
        stock[bot.steamid] = count;
        owned += count;
      }
    }
    return {
      sku: String(item.sku),
      name: item.name || String(item.sku),
      buyRef,
      payRef: 0,
      sellRef,
      score: scoreOf(item),
      killstreak: !!item.killstreak,
      baseBuyRef: roundScrap(item.baseBuyRef || 0),
      combos: Array.isArray(item.combos) ? item.combos : [],
      ownedCombos: item.ownedCombos || [],
      owned,
      stock,
    };
  });

  for (const item of items) item.payRef = affordableBuy(item, buyCap);

  const profitableBuys = items.filter((item) => !item.killstreak && item.payRef > 0 && item.score > 0);
  assignBands(bots, profitableBuys.map((item) => item.payRef));

  function placeOn(bot, listing) {
    const cost = slotCost(listing);
    if (bot.slotsUsed + cost > slotsEach) return false;
    listing.slots = cost;
    bot.listings.push(listing);
    bot.slotsUsed += cost;
    return true;
  }

  function place(item, listing) {
    const stocked = listing.mode === "sell" || (listing.mode === "bank" && item.owned > 0);
    if (stocked) {
      const holder = bots.slice().sort((a, b) =>
        (Number(b.stock[item.sku]) || 0) - (Number(a.stock[item.sku]) || 0)
      )[0];
      if (holder && (Number(holder.stock[item.sku]) || 0) > 0 && placeOn(holder, listing)) return holder;
      if (listing.mode === "sell") {
        notes.push(item.name + " had no free listing slot.");
        return null;
      }
    }
    const order = bots.slice().sort((a, b) => {
      const da = bandDistance(a, item.payRef || 0);
      const db = bandDistance(b, item.payRef || 0);
      if (da !== db) return da - db;
      return b.pureRef - a.pureRef;
    });
    for (const bot of order) {
      if (placeOn(bot, listing)) return bot;
    }
    notes.push(item.name + " had no free listing slot.");
    return null;
  }

  const placed = new Set();

  const ownedFirst = items
    .filter((item) => !item.killstreak && item.owned > 0 && item.sellRef > 0)
    .sort((a, b) => b.sellRef - a.sellRef);
  for (const item of ownedFirst) {
    const bank = item.payRef > 0 && item.score > 0;
    const sells = item.killstreak && Array.isArray(item.ownedCombos) && item.ownedCombos.length
      ? item.ownedCombos.map((combo) => ({
        ref: roundScrap(combo.sellRef || item.sellRef),
        count: Number(combo.count) || 1,
        effect: combo.effect || "",
        sheen: combo.sheen || "",
      }))
      : [{ ref: item.sellRef, count: item.owned }];
    const listing = {
      sku: item.sku,
      name: item.name,
      mode: bank ? "bank" : "sell",
      stock: item.owned,
      killstreak: item.killstreak,
      buy: bank ? { ref: item.payRef } : null,
      sells,
    };
    if (place(item, listing)) placed.add(item.sku);
  }

  const ranked = items
    .filter((item) => !item.killstreak && !placed.has(item.sku) && item.payRef > 0 && item.sellRef > item.payRef && item.score > 0)
    .sort((a, b) => b.score - a.score || a.payRef - b.payRef);
  for (const item of ranked) {
    const listing = {
      sku: item.sku,
      name: item.name,
      mode: "bank",
      stock: 0,
      killstreak: false,
      buy: { ref: item.payRef },
      sells: [{ ref: item.sellRef, count: 1 }],
    };
    if (place(item, listing)) placed.add(item.sku);
  }

  const skipped = items
    .filter((item) => !placed.has(item.sku))
    .map((item) => ({
      sku: item.sku,
      name: item.name,
      reason: item.killstreak
        ? "Killstreak listings are off."
        : item.owned > 0 && !(item.sellRef > 0)
          ? "Held, but no sell price."
          : item.buyRef > buyCap + 0.001
            ? "Buy is over 20% of all pure."
            : !(item.score > 0)
              ? "Not profitable."
              : "No free slot.",
    }));

  return {
    totalPure,
    buyCap,
    slotsEach,
    bots: bots.map((bot) => ({
      name: bot.name,
      steamid: bot.steamid,
      pureRef: roundScrap(bot.pureRef),
      bandMin: bot.bandMin,
      bandMax: bot.bandMax === Infinity ? null : bot.bandMax,
      slotsUsed: bot.slotsUsed,
      listings: bot.listings,
    })),
    skipped,
    notes,
  };
}

module.exports = { plan, slotCost, scoreOf, affordableBuy, listingScore, stampScore };
