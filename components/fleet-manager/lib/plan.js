"use strict";

const { roundScrap } = require("./money");

// One backpack.tf listing each. A bank with nothing in stock shows a buy and a sell.
function slotCost(listing) {
  const sells = listing.sells ? listing.sells.length : 0;
  const buy = listing.buy ? 1 : 0;
  if (listing.buy && sells > 0 && listing.stock > 0 && sells === 1 && !listing.killstreak) {
    return 1;
  }
  return buy + sells;
}

function scoreOf(item) {
  if (item.score !== undefined && item.score !== null && item.score !== "") return Number(item.score) || 0;
  const buy = Number(item.buyRef) || 0;
  const sell = Number(item.sellRef) || 0;
  if (!(buy > 0) || !(sell > buy)) return 0;
  return (sell - buy) / buy;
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

function passesFilters(item, buyCap) {
  return item.score > 0 && item.buyRef > 0 && item.buyRef <= buyCap + 0.001;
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
      sellRef,
      score: scoreOf(item),
      killstreak: !!item.killstreak,
      ownedCombos: item.ownedCombos || [],
      owned,
      stock,
    };
  });

  const profitableBuys = items.filter((item) => item.buyRef > 0 && item.score > 0);
  assignBands(bots, profitableBuys.map((item) => item.buyRef));

  function placeOn(bot, listing) {
    const cost = slotCost(listing);
    if (bot.slotsUsed + cost > slotsEach) return false;
    listing.slots = cost;
    bot.listings.push(listing);
    bot.slotsUsed += cost;
    return true;
  }

  function place(item, listing) {
    if (listing.mode === "sell") {
      const holder = bots.slice().sort((a, b) =>
        (Number(b.stock[item.sku]) || 0) - (Number(a.stock[item.sku]) || 0)
      )[0];
      if (holder && placeOn(holder, listing)) return holder;
    }
    const order = bots.slice().sort((a, b) => {
      const da = bandDistance(a, item.buyRef || 0);
      const db = bandDistance(b, item.buyRef || 0);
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
    .filter((item) => item.owned > 0 && item.sellRef > 0)
    .sort((a, b) => b.sellRef - a.sellRef);
  for (const item of ownedFirst) {
    const bank = passesFilters(item, buyCap);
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
      buy: bank ? { ref: item.buyRef } : null,
      sells,
    };
    if (place(item, listing)) placed.add(item.sku);
  }

  const ranked = items
    .filter((item) => !placed.has(item.sku) && passesFilters(item, buyCap))
    .sort((a, b) => b.score - a.score || a.buyRef - b.buyRef);
  for (const item of ranked) {
    const listing = {
      sku: item.sku,
      name: item.name,
      mode: "buy",
      stock: 0,
      killstreak: item.killstreak,
      buy: { ref: item.buyRef },
      sells: [],
    };
    if (place(item, listing)) placed.add(item.sku);
  }

  const skipped = items
    .filter((item) => !placed.has(item.sku))
    .map((item) => ({
      sku: item.sku,
      name: item.name,
      reason: item.owned > 0 && !(item.sellRef > 0)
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

module.exports = { plan, slotCost, scoreOf };
