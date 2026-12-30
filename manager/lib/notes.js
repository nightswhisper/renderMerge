"use strict";

const { buyNote, sellNote, DETAIL_MAX } = require("./ksnote");
const { sellFloor } = require("./cost");
const { roundScrap } = require("./money");

function clip(text) {
  const value = String(text || "");
  return value.length <= DETAIL_MAX ? value : value.slice(0, DETAIL_MAX);
}

function plainBuy(name) {
  return clip("💖✨ buying ✨ say: !sell " + name);
}

function plainSell(name) {
  return clip("🌸 selling 🌸 say: !buy " + name);
}

function decorate(plan, prices, costs, now, keyRef) {
  const bySku = new Map((prices || []).map((row) => [String(row.sku), row]));
  for (const bot of plan.bots || []) {
    for (const listing of bot.listings || []) {
      const price = bySku.get(listing.sku);
      if (!price) continue;
      const cost = costs.get(listing.sku);
      listing.max = Number(price.max) > 0 ? Number(price.max) : 1;
      listing.baseBuyRef = roundScrap(price.baseBuyRef || 0);
      listing.combos = (Array.isArray(price.combos) ? price.combos : []).map((row) => ({
        effect: row.effect || "",
        sheen: row.sheen || "",
        ref: roundScrap(row.ref || 0),
      })).filter((row) => row.ref > 0);
      listing.keyRef = Number(keyRef) || 0;
      if (listing.buy) {
        listing.buy.note = listing.killstreak
          ? buyNote({
            name: listing.name,
            baseRef: price.baseBuyRef || price.buyRef || listing.buy.ref,
            combos: price.combos || [],
            keyRef,
          })
          : plainBuy(listing.name);
      }
      for (const sell of listing.sells || []) {
        const floor = sellFloor(cost, sell.ref, now);
        if (floor.locked) sell.ref = floor.ref;
        sell.locked = floor.locked;
        sell.note = listing.killstreak
          ? sellNote({
            name: listing.name,
            effect: sell.effect,
            sheen: sell.sheen,
            ref: sell.ref,
            keyRef,
          })
          : plainSell(listing.name);
      }
    }
  }
  return plan;
}

module.exports = { decorate, plainBuy, plainSell };
