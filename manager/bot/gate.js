"use strict";

// Pricing gate. The backpack.tf buy listing is the highest combo.
// Payment is never that number unless the item in the offer is that combo.

const SHEEN = {
  "team shine": 1,
  ts: 1,
  "deadly daffodil": 2,
  dd: 2,
  manndarin: 3,
  mandarin: 3,
  man: 3,
  "mean green": 4,
  mg: 4,
  "agonizing emerald": 5,
  ae: 5,
  "villainous violet": 6,
  vv: 6,
  "hot rod": 7,
  hr: 7,
};

const EFFECT = {
  "fire horns": 2002,
  fh: 2002,
  "cerebral discharge": 2003,
  cd: 2003,
  tornado: 2004,
  tor: 2004,
  flames: 2005,
  fl: 2005,
  singularity: 2006,
  si: 2006,
  incinerator: 2007,
  in: 2007,
  "hypno-beam": 2008,
  "hypno beam": 2008,
  hb: 2008,
};

const PURE = {
  "5021;6": "keys",
  "5002;6": "refined",
  "5001;6": "reclaimed",
  "5000;6": "scrap",
};

function toScrap(ref) {
  const n = Number(ref);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 9);
}

function fromScrap(units) {
  const u = Math.trunc(Number(units) || 0);
  const sign = u < 0 ? -1 : 1;
  const abs = Math.abs(u);
  const refs = Math.floor(abs / 9);
  const scrap = abs % 9;
  return sign * (Math.round((refs + scrap * 0.11) * 100) / 100);
}

function normSheen(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value);
  const text = String(value).trim().toLowerCase();
  if (/^\d+$/.test(text)) return Number(text);
  return Object.prototype.hasOwnProperty.call(SHEEN, text) ? SHEEN[text] : null;
}

function normEffect(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value);
  const text = String(value).trim().toLowerCase();
  if (/^\d+$/.test(text)) return Number(text);
  return Object.prototype.hasOwnProperty.call(EFFECT, text) ? EFFECT[text] : null;
}

function readFloat(raw) {
  if (raw == null) return null;
  const data = raw.data || raw;
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (buf.length < 4) return null;
  const value = buf.readFloatLE(0);
  return Number.isFinite(value) ? value : null;
}

function parseAttributes(attrs) {
  let sheen = null;
  let effect = null;
  for (const attr of attrs || []) {
    const id = Number(attr.defindex != null ? attr.defindex : attr.def_index);
    let val = attr.float_value;
    if (val == null && typeof attr.value === "number") val = attr.value;
    if (val == null && attr.value_bytes) val = readFloat(attr.value_bytes);
    if (!Number.isFinite(Number(val))) continue;
    if (id === 2014) sheen = Math.round(Number(val));
    if (id === 2013) effect = Math.round(Number(val));
  }
  return { sheen, effect };
}

function parseComboText(lines) {
  let sheen = null;
  let effect = null;
  for (const line of lines || []) {
    const value = String(line || "");
    if (value.startsWith("Sheen: ")) sheen = normSheen(value.slice(7).trim());
    if (value.startsWith("Killstreaker: ")) effect = normEffect(value.slice(14).trim());
  }
  return { sheen, effect };
}

// Attributes win. Text is only the fallback. A missing pair is not guessed.
function readCombo(item) {
  const text = parseComboText(item && item.lines);
  const attr = parseAttributes(item && item.attributes);
  return {
    sheen: attr.sheen != null ? attr.sheen : text.sheen,
    effect: attr.effect != null ? attr.effect : text.effect,
  };
}

function samePair(row, sheen, effect) {
  return normSheen(row.sheen) === sheen && normEffect(row.effect) === effect;
}

function findListing(listings, sku) {
  return (listings || []).find((row) => row && row.sku === sku) || null;
}

function buyScrap(listing, sheen, effect) {
  if (!listing || !listing.buy) return null;
  if (!listing.killstreak) return toScrap(listing.buy.ref);
  if (sheen == null && effect == null) {
    return listing.baseBuyRef > 0 ? toScrap(listing.baseBuyRef) : null;
  }
  // Half a combo is not the base and not the headline.
  if (sheen == null || effect == null) return null;
  const combo = (listing.combos || []).find((row) => samePair(row, sheen, effect));
  if (combo) return toScrap(combo.ref);
  // Not a priced premium. Pay the any-combo base, never the headline.
  return listing.baseBuyRef > 0 ? toScrap(listing.baseBuyRef) : null;
}

function sellScrap(listing, sheen, effect) {
  const sells = listing && listing.sells ? listing.sells : [];
  if (!listing) return null;
  if (!listing.killstreak) {
    return sells[0] && sells[0].ref > 0 ? toScrap(sells[0].ref) : null;
  }
  if (sheen == null && effect == null) {
    const base = sells.find((row) => !row.effect && !row.sheen && row.ref > 0);
    return base ? toScrap(base.ref) : null;
  }
  const exact = sells.find((row) => samePair(row, sheen, effect) && row.ref > 0);
  return exact ? toScrap(exact.ref) : null;
}

function pureScrap(pure, keyScrap) {
  const row = pure || {};
  return (Number(row.keys) || 0) * keyScrap
    + (Number(row.refined) || 0) * 9
    + (Number(row.reclaimed) || 0) * 3
    + (Number(row.scrap) || 0);
}

function splitPayment(scrap, keyScrap) {
  const owed = Math.max(0, Math.trunc(scrap) || 0);
  if (!(keyScrap > 0) || owed < keyScrap) return { keys: 0, metalScrap: owed };
  const keys = Math.floor(owed / keyScrap);
  return { keys, metalScrap: owed - keys * keyScrap };
}

function metalCounts(scrap) {
  const left = Math.max(0, Math.trunc(scrap) || 0);
  return {
    refined: Math.floor(left / 9),
    reclaimed: Math.floor((left % 9) / 3),
    scrap: left % 9,
  };
}

function emptyPure(pure) {
  const row = pure || {};
  return !(row.keys || row.refined || row.reclaimed || row.scrap);
}

function decline(reason) {
  return { action: "decline", reason, checks: [], report: [], ourPayScrap: 0, theirPayScrap: 0 };
}

function goodsOk(goods) {
  const seen = new Set();
  for (const item of goods || []) {
    if (!item || !item.assetid || !item.sku) return false;
    if (seen.has(item.assetid)) return false;
    seen.add(item.assetid);
    if (PURE[item.sku]) return false;
  }
  return true;
}

function skuDef(sku) {
  const head = String(sku || "").split(";")[0];
  return /^\d+$/.test(head) ? head : "";
}

function sameStockItem(got, want) {
  const left = String(got || "");
  const right = String(want || "");
  if (!left || !right) return false;
  if (left === right) return true;
  const def = skuDef(left);
  return def !== "" && def === skuDef(right);
}

function reviewMove(input, ourBots) {
  const partners = new Set([...(ourBots || [])].map((id) => String(id)));
  for (const row of input.moves || []) {
    if (row && row.from) partners.add(String(row.from));
    if (row && row.to) partners.add(String(row.to));
  }
  if (!partners.has(String(input.partner || ""))) return null;
  const mine = (input.moves || []).filter((row) =>
    row && row.role === "receive" && String(row.to) === String(input.me) && String(row.from) === String(input.partner)
  );
  const goods = input.theirGoods || [];
  const noOurs = (input.ourGoods || []).length === 0 && emptyPure(input.ourPure);
  for (const move of mine) {
    if (move.kind === "stock") {
      const count = Number(move.count) || 0;
      // Inventory keys and offer SKUs drop different flags. Same defindex is the same item.
      const same = noOurs && emptyPure(input.theirPure) && goods.length === count && count > 0
        && goods.every((item) => sameStockItem(item.sku, move.sku));
      if (same) {
        return { action: "accept", reason: "MOVE_STOCK", checks: [], report: [], ourPayScrap: 0, theirPayScrap: 0, moveId: move.id };
      }
    }
    if (move.kind === "pure") {
      const owed = toScrap(move.ref);
      const paid = pureScrap(input.theirPure, toScrap(input.keyRef));
      // Extra pure still finishes the move. A short payment does not.
      if (noOurs && goods.length === 0 && owed > 0 && paid + 1 >= owed) {
        return { action: "accept", reason: "MOVE_PURE", checks: [], report: [], ourPayScrap: 0, theirPayScrap: paid, moveId: move.id };
      }
    }
  }
  return decline("BOT_OFFER");
}

function review(input) {
  const blacklist = new Set(input.blacklist || []);
  const ourBots = new Set(input.ourBots || []);
  if (!input || !input.partner) return decline("NO_PARTNER");
  const moved = reviewMove(input, ourBots);
  if (moved) return moved;
  if (blacklist.has(input.partner)) return decline("BLACKLIST");
  if (!goodsOk(input.ourGoods) || !goodsOk(input.theirGoods)) return decline("BAD_ITEMS");

  const keyScrap = toScrap(input.keyRef);
  const ourKeys = Number(input.ourPure && input.ourPure.keys) || 0;
  const theirKeys = Number(input.theirPure && input.theirPure.keys) || 0;
  if ((ourKeys > 0 || theirKeys > 0) && !(keyScrap > 0)) return decline("NO_KEY_PRICE");

  const ourGoods = input.ourGoods || [];
  const theirGoods = input.theirGoods || [];
  if (ourGoods.length === 0 && theirGoods.length === 0 && emptyPure(input.ourPure) && emptyPure(input.theirPure)) {
    return decline("EMPTY");
  }

  let give = 0;
  let take = 0;
  const report = [];
  const checks = [];
  for (const item of theirGoods) {
    const listing = findListing(input.listings, item.sku);
    const scrap = buyScrap(listing, item.sheen, item.effect);
    if (scrap == null) return decline("UNPRICED_BUY");
    take += scrap;
    report.push({ sku: item.sku, side: "buy", ref: fromScrap(scrap), assetid: item.assetid });
  }
  for (const item of ourGoods) {
    const listing = findListing(input.listings, item.sku);
    const scrap = sellScrap(listing, item.sheen, item.effect);
    if (scrap == null) return decline("UNPRICED_SELL");
    give += scrap;
    report.push({ sku: item.sku, side: "sell", ref: fromScrap(scrap), assetid: item.assetid });
  }

  const fair = give - take;
  const actual = pureScrap(input.theirPure, keyScrap) - pureScrap(input.ourPure, keyScrap);
  const netPay = -actual;
  const capScrap = input.buyCap == null ? null : toScrap(input.buyCap);
  const emptySide = (ourGoods.length === 0 && emptyPure(input.ourPure)) || (theirGoods.length === 0 && emptyPure(input.theirPure));
  const theirAsk = pureScrap(input.theirPure, keyScrap) === 0 && pureScrap(input.ourPure, keyScrap) > 0
    ? fromScrap(pureScrap(input.ourPure, keyScrap) / Math.max(1, theirGoods.length))
    : fromScrap(Math.max(0, -actual) / Math.max(1, theirGoods.length));
  for (const item of theirGoods) {
    checks.push({
      partner: String(input.partner || ""),
      sku: item.sku,
      intent: "buy",
      theirRef: theirGoods.length === 1 ? fromScrap(Math.max(0, -actual)) : theirAsk,
      emptySide,
    });
  }

  if (actual >= fair) {
    if (capScrap != null && netPay > capScrap) return decline("OVER_CAP");
    return {
      action: "accept",
      reason: "PRICE_OK",
      checks,
      report,
      ourPayScrap: fair < 0 ? -fair : 0,
      theirPayScrap: fair > 0 ? fair : 0,
      fair,
      actual,
    };
  }
  // They asked for more than the item is worth. Never counter a combo up to a price the bank cannot spend.
  if (fair < 0 && capScrap != null && -fair > capScrap) return decline("OVER_CAP");
  const result = {
    action: actual >= fair ? "accept" : "counter",
    reason: actual >= fair ? "PRICE_OK" : "PRICE_COUNTER",
    checks,
    report,
    ourPayScrap: fair < 0 ? -fair : 0,
    theirPayScrap: fair > 0 ? fair : 0,
    fair,
    actual,
  };
  if (result.action === "counter") {
    const askedUs = pureScrap(input.ourPure, keyScrap);
    const offeredThem = pureScrap(input.theirPure, keyScrap);
    // A counter that pays more than they asked, or that asks them to pay less
    // than they already offered, is a worse deal. Take the one they sent.
    if ((result.ourPayScrap > 0 && askedUs > 0 && result.ourPayScrap > askedUs)
      || (result.theirPayScrap > 0 && offeredThem > result.theirPayScrap)) {
      return {
        action: "accept",
        reason: "PRICE_OK",
        checks,
        report,
        ourPayScrap: result.ourPayScrap,
        theirPayScrap: result.theirPayScrap,
        fair,
        actual,
      };
    }
    const pay = splitPayment(result.ourPayScrap, keyScrap);
    result.pay = {
      our: Object.assign({ keys: result.ourPayScrap ? pay.keys : 0 }, metalCounts(result.ourPayScrap ? pay.metalScrap : 0)),
      their: Object.assign({ keys: 0 }, metalCounts(0)),
    };
    if (result.theirPayScrap > 0) {
      const asked = splitPayment(result.theirPayScrap, keyScrap);
      result.pay.their = Object.assign({ keys: asked.keys }, metalCounts(asked.metalScrap));
      result.pay.our = { keys: 0, refined: 0, reclaimed: 0, scrap: 0 };
    }
  }
  return result;
}

function afterManager(decision, verdict) {
  if (!decision || decision.action === "decline") return "decline";
  if (verdict === "block") return "decline";
  // A buy we could not confirm with the manager is a decline, even if we would only counter.
  if (verdict === "error" && decision.checks && decision.checks.length > 0) return "decline";
  if (decision.action === "accept" || decision.action === "counter") return decision.action;
  return "decline";
}

function pickPure(have, need) {
  const want = need || {};
  const pools = {
    keys: (have && have["5021;6"]) || [],
    refined: (have && have["5002;6"]) || [],
    reclaimed: (have && have["5001;6"]) || [],
    scrap: (have && have["5000;6"]) || [],
  };
  const out = {};
  for (const kind of Object.keys(pools)) {
    const count = Number(want[kind]) || 0;
    if (pools[kind].length < count) return null;
    out[kind] = pools[kind].slice(0, count);
  }
  return out;
}

function floorBuy(row) {
  if (!row || !row.buy) return 0;
  if (!row.killstreak) return Number(row.buy.ref) || 0;
  const values = [];
  if (Number(row.baseBuyRef) > 0) values.push(Number(row.baseBuyRef));
  for (const combo of row.combos || []) if (Number(combo.ref) > 0) values.push(Number(combo.ref));
  if (!values.length) return Number(row.buy.ref) || 0;
  return Math.min.apply(null, values);
}

function ceilSell(row) {
  const values = (row && row.sells ? row.sells : []).map((sell) => Number(sell.ref) || 0).filter((n) => n > 0);
  if (!values.length) return 0;
  return Math.max.apply(null, values);
}

module.exports = {
  SHEEN,
  EFFECT,
  PURE,
  toScrap,
  fromScrap,
  normSheen,
  normEffect,
  readCombo,
  buyScrap,
  sellScrap,
  pureScrap,
  review,
  afterManager,
  floorBuy,
  ceilSell,
  splitPayment,
  metalCounts,
  pickPure,
};
