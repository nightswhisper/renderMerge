"use strict";

const { buyNote, sellNote, DETAIL_MAX } = require("./ksnote");
const { sellFloor } = require("./cost");
const { roundScrap } = require("./money");

const BUY = "purr~ ✅🐈 hello ฅ⁠^⁠•⁠ﻌ⁠•⁠^⁠ฅ 🐈✅ I am buying for %price%. 🔥💖instant buy 24/7💖🔥 say: !sell %name%";
const SELL = "purr~ ✅🐈 hello ฅ⁠^⁠•⁠ﻌ⁠•⁠^⁠ฅ 🐈✅ I am selling for %price%. 🔥💖instant sell 24/7💖🔥 say: !buy %name%";

function clip(text) {
  const value = String(text || "");
  return value.length <= DETAIL_MAX ? value : value.slice(0, DETAIL_MAX);
}

function spoken(ref, keyRef) {
  const value = roundScrap(ref);
  const key = Number(keyRef) || 0;
  if (key > 20 && value >= key) {
    const keys = Math.floor((value + 0.001) / key);
    const metal = roundScrap(value - keys * key);
    const word = keys === 1 ? "key" : "keys";
    if (metal <= 0) return keys + " " + word;
    return keys + " " + word + ", " + metal + " ref";
  }
  return value + " ref";
}

function plain(template, name, ref, keyRef) {
  const full = template.replace("%price%", spoken(ref, keyRef)).replace("%name%", name || "this");
  if (full.length <= DETAIL_MAX) return full;
  const shorter = full.replace(" hello ฅ⁠^⁠•⁠ﻌ⁠•⁠^⁠ฅ ", " ");
  return clip(shorter);
}

function plainBuy(name, ref, keyRef) {
  return plain(BUY, name, ref, keyRef);
}

function plainSell(name, ref, keyRef) {
  return plain(SELL, name, ref, keyRef);
}

function decorate(plan, prices, costs, now, keyRef) {
  const bySku = new Map((prices || []).map((row) => [String(row.sku), row]));
  for (const bot of plan.bots || []) {
    for (const listing of bot.listings || []) {
      const price = bySku.get(listing.sku);
      if (!price) continue;
      const cost = costs.get(listing.sku);
      const cap = Number(plan.buyCap) || 0;
      listing.max = Number(price.max) > 0 ? Number(price.max) : 1;
      listing.baseBuyRef = roundScrap(price.baseBuyRef || 0);
      listing.combos = (Array.isArray(price.combos) ? price.combos : []).map((row) => {
        const ref = roundScrap(row.ref || 0);
        return {
          effect: row.effect || "",
          sheen: row.sheen || "",
          ref,
          overCap: cap > 0 && ref > cap + 0.001,
        };
      }).filter((row) => row.ref > 0);
      listing.keyRef = Number(keyRef) || 0;
      if (listing.killstreak && listing.buy) {
        const affordable = listing.combos.filter((row) => !row.overCap).map((row) => row.ref);
        const baseOk = listing.baseBuyRef > 0 && !(cap > 0 && listing.baseBuyRef > cap + 0.001);
        if (baseOk) affordable.push(listing.baseBuyRef);
        const top = affordable.length ? roundScrap(Math.max.apply(null, affordable)) : 0;
        if (top > 0) listing.buy.ref = top;
        else listing.buy = null;
      }
      if (listing.buy) {
        const shown = listing.combos.filter((row) => !row.overCap);
        const baseOk = listing.baseBuyRef > 0 && !(cap > 0 && listing.baseBuyRef > cap + 0.001);
        listing.buy.note = listing.killstreak
          ? buyNote({
            name: listing.name,
            baseRef: baseOk ? listing.baseBuyRef : 0,
            combos: shown,
            keyRef,
          })
          : plainBuy(listing.name, listing.buy.ref, keyRef);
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
          : plainSell(listing.name, sell.ref, keyRef);
      }
    }
  }
  return plan;
}

module.exports = { decorate, plainBuy, plainSell };
