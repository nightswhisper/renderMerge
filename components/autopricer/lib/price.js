"use strict";

const SCRAP_CENTS = [0, 11, 22, 33, 44, 55, 66, 77, 88];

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

function roundScrap(ref) {
  return fromScrap(toScrap(ref));
}

function onGrid(metal) {
  const n = Number(metal);
  if (!Number.isFinite(n) || n < 0) return false;
  const cents = Math.round(n * 100);
  if (Math.abs(n * 100 - cents) > 0.001) return false;
  return SCRAP_CENTS.includes(((cents % 100) + 100) % 100);
}

function addScrap(ref, n) {
  return fromScrap(toScrap(ref) + n);
}

// Exact split into whole keys + leftover metal. Nothing is rounded up to a key.
function splitCurrency(ref, keyRef) {
  const units = toScrap(ref);
  const keyScrap = toScrap(keyRef);
  if (!(units > 0) || !(keyScrap > 0)) return { keys: 0, metal: 0 };
  const keys = Math.floor(units / keyScrap);
  const rem = units - keys * keyScrap;
  return { keys, metal: rem === 0 ? 0 : fromScrap(rem) };
}

function fmt(part) {
  if (!part) return "0";
  const metal = Number(part.metal) || 0;
  const keys = Number(part.keys) || 0;
  const metalText = metal ? metal.toFixed(2) + " ref" : "";
  if (keys && metalText) return keys + "k " + metalText;
  if (keys) return keys + "k";
  if (metalText) return metalText;
  return "0";
}

function levelFor(score) {
  if (score >= 80) return "Sure";
  if (score >= 60) return "Okay";
  if (score >= 40) return "Unsure";
  return "Do not trust";
}

function positiveNums(list) {
  return (list || []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
}

function clusterTop(sortedDesc) {
  if (!sortedDesc.length) return { top: 0, thin: true, clear: false, count: 0, ignored: null };
  if (sortedDesc.length === 1) {
    return { top: sortedDesc[0], thin: true, clear: false, count: 1, ignored: null };
  }
  for (let i = 0; i < sortedDesc.length; i++) {
    const price = sortedDesc[i];
    const band = Math.max(1, price * 0.15);
    const close = sortedDesc.filter((p) => p <= price && price - p <= band + 1e-9);
    if (close.length >= 2) {
      return {
        top: price,
        thin: false,
        clear: true,
        count: close.length,
        ignored: i > 0 ? sortedDesc[0] : null,
      };
    }
  }
  return { top: sortedDesc[1], thin: true, clear: false, count: 1, ignored: sortedDesc[0] };
}

// ---- Bait protection ---------------------------------------------------------------------
// One person's listing must not be able to move the range. A listing only counts when enough
// DIFFERENT people stand near it, and the further it sits on the "too good to be true" side of
// PriceDB (a sell far under PriceDB sell, a buy far over PriceDB buy) the more people it needs.
const BAIT_BAND = 0.15; // "near" = within 15% (or 1 ref) of each other
// When recent, multi-trader BPTF history materially disagrees with PriceDB, do not
// let the external reference dictate the entire range. Keep 25% PriceDB influence
// and give 75% weight to the independent BPTF historical consensus.
const PRICEDB_HISTORY_DISAGREEMENT_PCT = 0.20;
const HISTORY_REFERENCE_WEIGHT = 0.75;

// How many different people have a listing at this price or a little further into the market.
function supportCount(sorted, i, side) {
  const base = sorted[i];
  const band = Math.max(1, base.ref * BAIT_BAND) + 1e-9;
  const people = new Set();
  for (const other of sorted) {
    const gap = side === "sell" ? other.ref - base.ref : base.ref - other.ref;
    if (gap < -1e-9 || gap > band) continue;
    // A listing without a SteamID cannot prove that it belongs to an independent trader.
    if (other.steamid) people.add(String(other.steamid));
  }
  return people.size;
}

// With no side-specific PriceDB anchor, that side needs two distinct SteamIDs supporting the price.
// With a reference, preserve the existing relative thresholds for that side.
function sellsNeed(ref, pricedbSell) {
  if (!(pricedbSell > 0)) return 2;
  const under = 1 - ref / pricedbSell;
  if (under <= 0.12) return 1;
  if (under <= 0.25) return 2;
  return 3;
}

function buysNeed(ref, pricedbBuy) {
  // A buy order must be compared with PriceDB's buy reference, never its sell reference.
  // If PriceDB has no buy-side reference, require two independent SteamIDs for this side.
  if (!(pricedbBuy > 0)) return 2;
  const over = ref / pricedbBuy - 1;
  if (over <= 0) return 0;
  return over <= 0.10 ? 3 : 4;
}

// listings: [{ ref, steamid }]. Returns the ones to believe, the ones thrown out, and whether the
// side is "thin" (nobody is confirmed and that side has no PriceDB reference to arbitrate).
function trustListings(listings, side, priceDbReference) {
  const sorted = (listings || []).filter((l) => l && l.ref > 0)
    .sort(side === "sell" ? (a, b) => a.ref - b.ref : (a, b) => b.ref - a.ref);
  if (!sorted.length) return { kept: [], dropped: [], thin: false };
  const need = side === "sell" ? sellsNeed : buysNeed;
  const ok = sorted.map((l, i) => supportCount(sorted, i, side) >= need(l.ref, priceDbReference));
  const first = ok.indexOf(true);
  if (first === -1) {
    // Do not silently trust the entire book when the external reference is missing.
    // The live engine can use the item's stored default quote when this leaves a side empty.
    return { kept: [], dropped: sorted, thin: priceDbReference <= 0 };
  }
  return { kept: sorted.slice(first), dropped: sorted.slice(0, first), thin: false };
}

// For the engine: the same filter, on the raw live book.
function trustBook(input) {
  const pricedbBuy = Number(input.pricedbBuy) > 0 ? roundScrap(input.pricedbBuy) : 0;
  const pricedbSell = Number(input.pricedbSell) > 0 ? roundScrap(input.pricedbSell) : 0;
  const sells = trustListings(input.sells, "sell", pricedbSell);
  const buys = trustListings(input.buys, "buy", pricedbBuy);
  return {
    buys: buys.kept,
    sells: sells.kept,
    droppedBuys: buys.dropped,
    droppedSells: sells.dropped,
    thinBuys: buys.thin,
    thinSells: sells.thin,
  };
}

function fractionOf(ref, fraction) {
  return fromScrap(Math.round(toScrap(ref) * fraction));
}

// Backpack.tf USD listings are not priced using the Steam Market key price.
// In this market convention, $1 is approximately half a TF2 key unless the trader
// explicitly writes a key quote such as "7k" in the listing description.
function parseExplicitKeyQuote(details) {
  if (details == null) return null;
  let text;
  if (Array.isArray(details)) text = details.map((v) => typeof v === "string" ? v : JSON.stringify(v)).join(" ");
  else if (typeof details === "object") text = JSON.stringify(details);
  else text = String(details);
  const matches = [...text.matchAll(/(?:^|[^\w.])(\d+(?:[.,]\d+)?)\s*k\b/gi)]
    .map((m) => Number(m[1].replace(",", ".")))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!matches.length) return null;
  // Multiple different key amounts are ambiguous; do not guess which one is the offer.
  const unique = [...new Set(matches.map((n) => Math.round(n * 1000) / 1000))];
  return unique.length === 1 ? unique[0] : null;
}

function bptfUsdToRef(usd, keyRef, details) {
  const n = Number(usd);
  if (!(n > 0) || !(keyRef > 0)) return 0;
  const explicitKeys = parseExplicitKeyQuote(details);
  const keys = explicitKeys == null ? n * 0.5 : explicitKeys;
  return roundScrap(keys * keyRef);
}

function asUsdListing(value, keyRef) {
  const row = value && typeof value === "object" ? value : { usd: value };
  const ref = bptfUsdToRef(row.usd, keyRef, row.details);
  if (!(ref > 0)) return null;
  return {
    ref,
    steamid: row.steamid ? String(row.steamid) : null,
    listing_id: row.listing_id ? String(row.listing_id) : null,
    source: "backpack-usd",
    explicitKeyQuote: parseExplicitKeyQuote(row.details),
  };
}

function median(values) {
  const sorted = positiveNums(values).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// A price level is historically useful only when at least two independent traders
// supported a nearby cluster. Multiple listings from one account are not consensus.
function traderBestQuotes(listings, side) {
  // Each Steam account gets one vote, regardless of how many listings it posts.
  // For a buyer, its strongest bid is the useful quote; for a seller, its cheapest ask.
  const byTrader = new Map();
  for (const listing of listings || []) {
    const steamid = listing && listing.steamid != null ? String(listing.steamid) : "";
    const ref = Number(listing && listing.ref);
    if (!steamid || !(ref > 0) || !Number.isFinite(ref)) continue;
    const previous = byTrader.get(steamid);
    if (previous == null || (side === "buy" ? ref > previous : ref < previous)) {
      byTrader.set(steamid, ref);
    }
  }
  return byTrader;
}

function representativeSideCluster(listings, side) {
  const identified = (listings || []).filter((l) => l && l.steamid != null && String(l.steamid) && Number(l.ref) > 0);
  const sorted = identified.slice().sort(side === "buy" ? (a, b) => b.ref - a.ref : (a, b) => a.ref - b.ref);
  if (!sorted.length) return { ref: 0, bestRef: 0, listingCount: 0, traderCount: 0 };
  const anchor = Number(sorted[0].ref);
  const band = Math.max(1, anchor * BAIT_BAND);
  const cluster = sorted.filter((l) => side === "buy"
    ? anchor - Number(l.ref) <= band + 1e-9
    : Number(l.ref) - anchor <= band + 1e-9);
  const traderQuotes = traderBestQuotes(cluster, side);
  if (traderQuotes.size < 2) return { ref: 0, bestRef: roundScrap(anchor), listingCount: cluster.length, traderCount: traderQuotes.size };
  return {
    ref: roundScrap(median([...traderQuotes.values()])),
    bestRef: roundScrap(anchor),
    listingCount: cluster.length,
    traderCount: traderQuotes.size,
  };
}

function dateValue(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  const text = String(value || "");
  const parsed = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(text) ? text + "T00:00:00Z" : text);
  return Number.isFinite(parsed) ? parsed : 0;
}

// Daily trend uses one independent-trader cluster per day. A recent median is preferred;
// the previous week is used only for direction, never as an automatic current quote.
function summarizeDailyTrend(rows, side, now, priceDbReference = 0) {
  const suffix = side === "buy" ? "buy" : "sell";
  const valid = (rows || []).map((row) => {
    const date = dateValue(row.history_date || row.historyDate || row.day);
    const ref = Number(row[suffix + "_cluster_ref"] ?? row[suffix + "Ref"] ?? 0);
    const traders = Number(row[suffix + "_trader_count"] ?? row[suffix + "Traders"] ?? 0);
    const samples = Number(row[suffix + "_samples"] ?? row[suffix + "Samples"] ?? 1);
    return { date, ref, traders, samples };
  }).filter((row) => row.date > 0 && row.ref > 0 && row.traders >= 2 && row.samples >= 1
    && now - row.date <= 30 * 86400000 && now >= row.date - 86400000);
  valid.sort((a, b) => a.date - b.date);

  const recent = valid.filter((row) => now - row.date <= 7 * 86400000);
  const previous = valid.filter((row) => now - row.date > 7 * 86400000 && now - row.date <= 14 * 86400000);
  const last14 = valid.filter((row) => now - row.date <= 14 * 86400000);
  const distinctDays = (list) => new Set(list.map((row) => new Date(row.date).toISOString().slice(0, 10))).size;
  const recentDays = distinctDays(recent);
  const last14Days = distinctDays(last14);
  const referenceRows = recentDays >= 2 ? recent : last14;
  const referenceRef = distinctDays(referenceRows) >= 2
    ? roundScrap(median(referenceRows.map((row) => row.ref)))
    : 0;
  const previousRef = distinctDays(previous) >= 2 ? roundScrap(median(previous.map((row) => row.ref))) : 0;
  // Do not label a trend unless both the current and preceding week have multiple days.
  // When only one recent day exists, referenceRef can still support a cautious candidate,
  // but it is not enough to claim that the market is rising/falling.
  const recentRef = recentDays >= 2 ? roundScrap(median(recent.map((row) => row.ref))) : 0;
  const changePct = recentRef > 0 && previousRef > 0 ? (recentRef - previousRef) / previousRef : 0;
  const direction = recentRef > 0 && previousRef > 0
    ? (changePct >= 0.05 ? "rising" : changePct <= -0.05 ? "falling" : "stable")
    : "insufficient";
  const newest = valid.length ? valid[valid.length - 1] : null;
  const lastAgeDays = newest ? Math.max(0, (now - newest.date) / 86400000) : Infinity;
  // A daily row is strong only when its own cluster had enough independent traders
  // for this side's current PriceDB-relative threshold, with a floor of three.
  // Two traders repeated over several days are useful context, but not strong enough
  // to soften PriceDB or authorize a history-backed range by themselves.
  const strongTraderDays = referenceRows.filter((row) => {
    const required = Math.max(3, side === "buy"
      ? buysNeed(row.ref, Number(priceDbReference) || 0)
      : sellsNeed(row.ref, Number(priceDbReference) || 0));
    return row.traders >= required;
  }).length;
  const strong = last14Days >= 3 && recentDays >= 2 && lastAgeDays <= 7
    && strongTraderDays >= 2 && strongTraderDays === referenceRows.length;
  return {
    referenceRef,
    recentRef,
    previousRef,
    changePct,
    direction,
    observations: valid.length,
    recentDays,
    last14Days,
    traders: newest ? newest.traders : 0,
    lastAgeDays,
    strong,
  };
}

// Resolve one side's PriceDB reference for RANGE GENERATION ONLY. Normal live listing
// selection intentionally continues to use trustBook() with the raw side-specific PriceDB
// values and does not apply historical spike filtering.
function resolvePriceDbReference(priceDbRef, historyRef, historyStrong) {
  const dbRef = Number(priceDbRef) > 0 ? roundScrap(priceDbRef) : 0;
  const histRef = Number(historyRef) > 0 ? roundScrap(historyRef) : 0;
  if (!(dbRef > 0)) {
    // Do not turn history into a substitute PriceDB anchor for bait thresholds when
    // PriceDB is absent. The existing two-independent-account rule remains in force.
    return {
      priceDbRef: 0,
      historyRef: histRef,
      effectiveRef: 0,
      source: "none",
      overridden: false,
      disagreementPct: 0,
      historyStrong: !!historyStrong,
    };
  }
  if (!(histRef > 0) || !historyStrong) {
    return {
      priceDbRef: dbRef,
      historyRef: histRef,
      effectiveRef: dbRef,
      source: "pricedb",
      overridden: false,
      disagreementPct: histRef > 0 ? (histRef - dbRef) / dbRef : 0,
      historyStrong: !!historyStrong,
    };
  }

  const disagreementPct = (histRef - dbRef) / dbRef;
  if (Math.abs(disagreementPct) < PRICEDB_HISTORY_DISAGREEMENT_PCT) {
    return {
      priceDbRef: dbRef,
      historyRef: histRef,
      effectiveRef: dbRef,
      source: "pricedb",
      overridden: false,
      disagreementPct,
      historyStrong: true,
    };
  }

  const effectiveRef = roundScrap(
    dbRef * (1 - HISTORY_REFERENCE_WEIGHT) + histRef * HISTORY_REFERENCE_WEIGHT
  );
  return {
    priceDbRef: dbRef,
    historyRef: histRef,
    effectiveRef,
    source: "history-weighted",
    overridden: true,
    disagreementPct,
    historyStrong: true,
  };
}


function chooseHistoricalReference(dailyTrend, legacyCluster) {
  if (dailyTrend && dailyTrend.strong && Number(dailyTrend.referenceRef) > 0) {
    return { ref: roundScrap(dailyTrend.referenceRef), strong: true, source: "daily" };
  }
  if (legacyCluster && legacyCluster.strong && Number(legacyCluster.ref) > 0) {
    return { ref: roundScrap(legacyCluster.ref), strong: true, source: "legacy" };
  }
  if (dailyTrend && Number(dailyTrend.referenceRef) > 0) {
    return { ref: roundScrap(dailyTrend.referenceRef), strong: false, source: "daily-candidate" };
  }
  if (legacyCluster && Number(legacyCluster.ref) > 0) {
    return { ref: roundScrap(legacyCluster.ref), strong: false, source: "legacy-candidate" };
  }
  return { ref: 0, strong: false, source: "none" };
}

function resolveRangeReferences(pricedbBuy, pricedbSell, historyBuyRef, historySellRef, historyBuyStrong, historySellStrong) {
  return {
    buy: resolvePriceDbReference(pricedbBuy, historyBuyRef, historyBuyStrong),
    sell: resolvePriceDbReference(pricedbSell, historySellRef, historySellStrong),
  };
}

// Older V4 listing_history rows are useful during the migration to daily summaries.
// Require at least two distinct accounts in one nearby price cluster; repeated sightings
// of one trader alone are not enough to establish a historical market level.
function historicalListingCluster(groups, side, now = Date.now(), priceDbReference = 0) {
  // Do not let one account with many old listings outweigh independent traders.
  // For the legacy bridge, only first/last observation dates inside the same recent
  // 14-day window count toward multi-day strength. An old first_seen timestamp alone
  // must not make a listing look like fresh multi-day evidence.
  const identified = (groups || []).filter((g) => g && g.steamid != null && String(g.steamid) && Number(g.ref) > 0);
  const sorted = identified.slice().sort(side === "buy" ? (a, b) => b.ref - a.ref : (a, b) => a.ref - b.ref);
  if (!sorted.length) return { ref: 0, traderCount: 0, dayCount: 0, strong: false };
  const anchor = Number(sorted[0].ref);
  const band = Math.max(1, anchor * BAIT_BAND);
  const cluster = sorted.filter((g) => side === "buy"
    ? anchor - Number(g.ref) <= band + 1e-9
    : Number(g.ref) - anchor <= band + 1e-9);
  const traderQuotes = traderBestQuotes(cluster, side);
  const days = new Set();
  for (const group of cluster) {
    for (const day of (group.days || [])) {
      const timestamp = dateValue(day);
      if (timestamp > 0 && now - timestamp <= 14 * 86400000 && timestamp <= now + 86400000) {
        days.add(new Date(timestamp).toISOString().slice(0, 10));
      }
    }
  }
  if (traderQuotes.size < 2) return { ref: 0, traderCount: traderQuotes.size, dayCount: days.size, strong: false };
  const requiredBySide = side === "buy"
    ? buysNeed(anchor, Number(priceDbReference) || 0)
    : sellsNeed(anchor, Number(priceDbReference) || 0);
  // History must meet at least the same side-specific PriceDB support threshold as a
  // live listing cluster, and never fewer than three traders to become strong history.
  const strongTraderThreshold = Math.max(3, requiredBySide);
  return {
    ref: roundScrap(median([...traderQuotes.values()])),
    traderCount: traderQuotes.size,
    dayCount: days.size,
    strong: traderQuotes.size >= strongTraderThreshold && days.size >= 2,
    strongTraderThreshold,
  };
}

// Snapshot data persisted into the compact daily history table. Only the trusted,
// multi-trader price cluster is saved; raw prices remain available in the live BPTF book.
function dailyMarketSnapshot(input) {
  const keyRef = Number(input.keyRef) || 0;
  const bptfUsdBuys = (input.usdBuys || []).map((row) => asUsdListing(row, keyRef)).filter(Boolean);
  const bptfUsdSells = (input.usdSells || []).map((row) => asUsdListing(row, keyRef)).filter(Boolean);
  const buys = (input.buys || []).map(asListing).filter((l) => l.ref > 0).concat(bptfUsdBuys);
  const sells = (input.sells || []).map(asListing).filter((l) => l.ref > 0).concat(bptfUsdSells);
  const now = Date.now();
  const buyTrend = summarizeDailyTrend(input.dailyHistory || [], "buy", now, input.pricedbBuy);
  const sellTrend = summarizeDailyTrend(input.dailyHistory || [], "sell", now, input.pricedbSell);
  const folded = foldHistory(input.history || [], buys, sells);
  const pastBuys = persistent(folded.past.filter((g) => g.intent === "buy"), now, 14 * 86400000);
  const pastSells = persistent(folded.past.filter((g) => g.intent === "sell"), now, 14 * 86400000);
  const legacyBuy = historicalListingCluster(pastBuys, "buy", now, input.pricedbBuy);
  const legacySell = historicalListingCluster(pastSells, "sell", now, input.pricedbSell);
  const selectedBuyHistory = chooseHistoricalReference(buyTrend, legacyBuy);
  const selectedSellHistory = chooseHistoricalReference(sellTrend, legacySell);
  const historyBuyRef = selectedBuyHistory.ref;
  const historySellRef = selectedSellHistory.ref;
  const historyBuyStrong = selectedBuyHistory.strong;
  const historySellStrong = selectedSellHistory.strong;
  const references = resolveRangeReferences(
    input.pricedbBuy,
    input.pricedbSell,
    historyBuyRef,
    historySellRef,
    historyBuyStrong,
    historySellStrong
  );
  const trusted = trustBook({
    buys,
    sells,
    // Daily trend summaries are built for range/history intelligence. They can soften
    // a stale PriceDB reference, but absence of PriceDB still requires two accounts.
    pricedbBuy: references.buy.effectiveRef,
    pricedbSell: references.sell.effectiveRef,
  });
  const buy = representativeSideCluster(trusted.buys, "buy");
  const sell = representativeSideCluster(trusted.sells, "sell");
  return { buy, sell, references };
}

function representativeSellCluster(listings, pricedbSell, historyRef) {
  const identified = (listings || []).filter((l) => l && l.steamid != null && String(l.steamid) && Number(l.ref) > 0);
  const sorted = identified.slice().sort((a, b) => a.ref - b.ref);
  if (sorted.length < 2) return { ref: 0, count: 0, steamids: 0, rejected: false };

  // Start at the cheapest supported ask and only use the nearby price cluster.
  const anchor = sorted[0].ref;
  const band = Math.max(1, anchor * BAIT_BAND);
  const cluster = sorted.filter((l) => l.ref - anchor <= band + 1e-9);
  const traderQuotes = traderBestQuotes(cluster, "sell");
  if (traderQuotes.size < 2) return { ref: 0, count: cluster.length, steamids: traderQuotes.size, rejected: false };

  // Median one best ask per account, not one vote per listing.
  const ref = roundScrap(median([...traderQuotes.values()]));
  const tooHighVsDb = pricedbSell > 0 && ref > pricedbSell * 1.35;
  const tooHighVsHistory = historyRef > 0 && ref > historyRef * 1.25;
  // If both independent references exist, reject only when the cluster exceeds both.
  // If only one exists, it can still provide a cautious ceiling by itself.
  const rejected = pricedbSell > 0 && historyRef > 0
    ? tooHighVsDb && tooHighVsHistory
    : tooHighVsDb || tooHighVsHistory;
  return { ref: rejected ? 0 : ref, count: cluster.length, steamids: traderQuotes.size, rejected };
}

// The bot must never pay what PriceDB sells the item for. Max buy (and the live buy price) stay at
// least this far under PriceDB's sell price: 5%, and never less than 2 scrap.
const PRICEDB_BUY_MARGIN = 0.05;

function pricedbBuyCap(sellRef) {
  if (!(sellRef > 0)) return 0; // 0 = no cap, there is no PriceDB price to compare with
  const margin = Math.max(sellRef * PRICEDB_BUY_MARGIN, 0.22);
  return fromScrap(Math.floor((sellRef - margin) * 9 + 1e-9));
}

function profitFloor(maxBuy, keyRef) {
  if (!(maxBuy > 0)) return 0;
  // Cheap items already trade on a small spread. Do not invent a multi-ref gap.
  if (maxBuy < 20) return roundScrap(maxBuy + Math.max(1.11, maxBuy * 0.2));
  // Low-mid, under a key: a modest gap is enough.
  if (maxBuy < keyRef) return roundScrap(maxBuy + Math.max(2.22, maxBuy * 0.18));
  return roundScrap(maxBuy + Math.max(keyRef * 0.45, maxBuy * 0.2));
}

function sideOk(part) {
  return !!part && ((Number(part.keys) || 0) > 0 || (Number(part.metal) || 0) > 0);
}

function asListing(item) {
  if (item && typeof item === "object") {
    return {
      ref: roundScrap(item.ref),
      steamid: item.steamid ? String(item.steamid) : null,
      listing_id: item.listing_id != null ? String(item.listing_id) : (item.id != null ? String(item.id) : null),
    };
  }
  return { ref: roundScrap(item), steamid: null, listing_id: null };
}

function sameOrder(a, b) {
  if (!(a.ref > 0) || !(b.ref > 0)) return false;
  // If both snapshots know the BPTF listing ID, identity is authoritative even when
  // the trader edits its price by more than one scrap between scans.
  if (a.listing_id && b.listing_id) return String(a.listing_id) === String(b.listing_id);
  if (a.steamid && b.steamid && String(a.steamid) !== String(b.steamid)) return false;
  return Math.abs(toScrap(a.ref) - toScrap(b.ref)) <= 1;
}

function foldHistory(rows, liveBuys, liveSells) {
  const groups = new Map();
  for (const row of rows || []) {
    const ref = roundScrap(row.ref);
    const seenAt = Number(row.seenAt);
    const firstSeen = Number(row.firstSeen || row.first_seen || seenAt);
    const lastSeen = Number(row.lastSeen || row.last_seen || seenAt);
    if (!(ref > 0) || !Number.isFinite(seenAt) || !Number.isFinite(firstSeen) || !Number.isFinite(lastSeen)) continue;
    const key = (row.listing_id || ((row.steamid || "?") + "|" + row.intent + "|" + toScrap(ref)));
    let group = groups.get(key);
    if (!group) {
      group = {
        intent: row.intent,
        ref,
        steamid: row.steamid || null,
        listing_id: row.listing_id != null ? String(row.listing_id) : null,
        count: 0,
        first: firstSeen,
        last: lastSeen,
        days: new Set(),
      };
      groups.set(key, group);
    }
    group.count += Math.max(1, Number(row.seenCount || row.seen_count) || 1);
    group.first = Math.min(group.first, firstSeen);
    group.last = Math.max(group.last, lastSeen);
    group.days.add(new Date(firstSeen).toISOString().slice(0, 10));
    group.days.add(new Date(lastSeen).toISOString().slice(0, 10));
  }
  const active = [];
  const past = [];
  for (const group of groups.values()) {
    const side = group.intent === "buy" ? liveBuys : liveSells;
    group.stillLive = side.some((live) => sameOrder(live, group));
    if (group.stillLive) active.push(group);
    else past.push(group);
  }
  return { active, past };
}

// 3 sightings only count if the listing stayed up this long, so a faster loop
// cannot make a short-lived listing look persistent.
const MIN_SIGHTING_SPAN_MS = 11 * 60 * 60 * 1000;

function persistent(list, now, maxAgeMs) {
  return list.filter((group) => (now - group.last) <= maxAgeMs
    && ((group.count >= 3 && group.last - group.first >= MIN_SIGHTING_SPAN_MS) || group.days.size >= 2));
}


function opportunityScore(buys, sells, canMatchBest) {
  const buyBook = (buys || []).filter((l) => l && Number(l.ref) > 0);
  const sellBook = (sells || []).filter((l) => l && Number(l.ref) > 0);
  if (!buyBook.length || !sellBook.length) return 0;

  const bestBuy = Math.max(...buyBook.map((l) => Number(l.ref)));
  const bestSell = Math.min(...sellBook.map((l) => Number(l.ref)));
  if (!(bestBuy > 0) || !(bestSell > bestBuy)) return 0;

  const buyBand = Math.max(1, bestBuy * BAIT_BAND);
  const sellBand = Math.max(1, bestSell * BAIT_BAND);
  const buyers = new Set(buyBook
    .filter((l) => bestBuy - Number(l.ref) <= buyBand + 1e-9)
    .map((l) => l.steamid).filter(Boolean).map(String));
  const sellers = new Set(sellBook
    .filter((l) => Number(l.ref) - bestSell <= sellBand + 1e-9)
    .map((l) => l.steamid).filter(Boolean).map(String));
  const twoSidedDepth = Math.min(1, Math.min(buyers.size, sellers.size) / 3);
  const grossSpread = (bestSell - bestBuy) / bestBuy;
  const spreadScore = 100 * (1 - Math.exp(-grossSpread / 0.25));
  const matchFactor = canMatchBest ? 1 : 0.35;
  return Math.round(spreadScore * twoSidedDepth * matchFactor * 100) / 100;
}

function priceOne(input) {
  const keyRef = Number(input.keyRef) || 0;
  if (!(keyRef > 20)) throw new Error("Key price is missing, so nothing was priced.");
  const warnings = [];
  let score = 100;
  let forceUnclean = false;
  let source = "backpack";

  const bptfUsdBuys = (input.usdBuys || []).map((row) => asUsdListing(row, keyRef)).filter(Boolean);
  const bptfUsdSells = (input.usdSells || []).map((row) => asUsdListing(row, keyRef)).filter(Boolean);
  const liveBuys = (input.buys || []).map(asListing).filter((l) => l.ref > 0).concat(bptfUsdBuys);
  const liveSells = (input.sells || []).map(asListing).filter((l) => l.ref > 0).concat(bptfUsdSells);
  const pricedbBuy = Number(input.pricedbBuy) > 0 ? roundScrap(input.pricedbBuy) : 0;
  const pricedbSell = Number(input.pricedbSell) > 0 ? roundScrap(input.pricedbSell) : 0;
  const history = foldHistory(input.history || [], liveBuys, liveSells);
  const now = Date.now();
  const pastBuys = persistent(history.past.filter((g) => g.intent === "buy"), now, 14 * 24 * 60 * 60 * 1000);
  const pastSells = persistent(history.past.filter((g) => g.intent === "sell"), now, 14 * 24 * 60 * 60 * 1000);
  const dailyBuyTrend = summarizeDailyTrend(input.dailyHistory || [], "buy", now, pricedbBuy);
  const dailySellTrend = summarizeDailyTrend(input.dailyHistory || [], "sell", now, pricedbSell);
  const legacyBuyCluster = historicalListingCluster(pastBuys, "buy", now, pricedbBuy);
  const legacySellCluster = historicalListingCluster(pastSells, "sell", now, pricedbSell);
  const selectedBuyHistory = chooseHistoricalReference(dailyBuyTrend, legacyBuyCluster);
  const selectedSellHistory = chooseHistoricalReference(dailySellTrend, legacySellCluster);
  const historyBuyRef = selectedBuyHistory.ref;
  const historySellRef = selectedSellHistory.ref;
  const historyBuyStrong = selectedBuyHistory.strong;
  const historySellStrong = selectedSellHistory.strong;

  const rangeReferences = resolveRangeReferences(
    pricedbBuy,
    pricedbSell,
    historyBuyRef,
    historySellRef,
    historyBuyStrong,
    historySellStrong
  );
  const rangeBuyReference = rangeReferences.buy.effectiveRef;
  const rangeSellReference = rangeReferences.sell.effectiveRef;

  if (bptfUsdBuys.length || bptfUsdSells.length) {
    const hasNativeBackpackListings = (input.buys || []).length > 0 || (input.sells || []).length > 0;
    source = hasNativeBackpackListings ? "backpack+usd" : "backpack-usd";
    warnings.push("Backpack.tf USD listings were converted using explicit key quotes (for example 7k) when present; otherwise $1 = 0.5 TF2 keys.");
    score -= 6;
  }
  if (history.active.length) {
    warnings.push(history.active.length + " logged listing(s) are still live. Those were not counted again.");
  }

  // Range generation can use a history-weighted side reference when strong history
  // materially disagrees with PriceDB. This does NOT change the live matching trustBook.
  const sellTrust = trustListings(liveSells, "sell", rangeSellReference);
  const buyTrust = trustListings(liveBuys, "buy", rangeBuyReference);
  if (sellTrust.dropped.length) {
    warnings.push(rangeSellReference > 0
      ? sellTrust.dropped.length + " sell listing(s) did not meet the sell-side reference support rule and were ignored."
      : sellTrust.dropped.length + " sell listing(s) lacked support from two distinct SteamIDs and were ignored because PriceDB has no sell-side reference.");
  }
  if (buyTrust.dropped.length) {
    warnings.push(rangeBuyReference > 0
      ? buyTrust.dropped.length + " buy order(s) did not meet the buy-side reference support rule and were ignored."
      : buyTrust.dropped.length + " buy order(s) lacked support from two distinct SteamIDs and were ignored because PriceDB has no buy-side reference.");
  }

  // Keep the current trusted book separate from historical references. Historical values
  // may fill an empty side for range calculation, but never become raw live listings.
  let liveTrustedBuys = buyTrust.kept.map((l) => l.ref).sort((a, b) => b - a);
  let liveTrustedSells = sellTrust.kept.map((l) => l.ref).sort((a, b) => a - b);
  const liveCount = liveTrustedBuys.length + liveTrustedSells.length;
  let buys = liveTrustedBuys.slice();
  let sells = liveTrustedSells.slice();
  let usedHistoryBuy = false;
  let usedHistorySell = false;
  let usedFallback = false;

  // Steam Community Market is intentionally excluded from every pricing decision.
  // PriceDB remains a useful anchor, but strong recent BPTF history receives 75% weight
  // when it differs from the relevant PriceDB side by at least 20%.
  const fairRef = rangeSellReference;
  if (pricedbSell > 0) {
    warnings.push("PriceDB is a reference, not an absolute authority; live BPTF listings and strong BPTF history can move the range.");
  }
  for (const side of ["buy", "sell"]) {
    const reference = rangeReferences[side];
    if (reference.overridden) {
      warnings.push("Strong BPTF " + side + " history differs from PriceDB by "
        + (reference.disagreementPct >= 0 ? "+" : "") + (reference.disagreementPct * 100).toFixed(1)
        + "%; range calculations use 75% history and 25% PriceDB (effective reference "
        + reference.effectiveRef.toFixed(2) + " ref).");
    }
  }
  if (rangeBuyReference > 0 && buys.length) {
    const before = buys.length;
    buys = buys.filter((n) => n <= rangeBuyReference * 2.2 + 0.001);
    const bait = before - buys.length;
    if (bait) warnings.push(bait + " buy order(s) are far above the effective buy-side reference. Those were ignored.");
  }

  // Compare the live top bid with a multi-trader historical reference. This is a price
  // sanity check, not a change to the raw-book/anti-flip behavior in the live engine.
  if (historyBuyStrong && historyBuyRef > 0 && buys.length) {
    const liveTop = buys[0];
    if (liveTop > historyBuyRef * 1.2 + 0.001 && (buys.length === 1 || liveTop > buys[1] * 1.15)) {
      buys = buys.filter((n) => n <= historyBuyRef * 1.05 + 0.001);
      score -= 6;
      warnings.push("The live top buy is a new spike above the independent-trader historical level.");
    }
  }

  // History fills each missing side independently. This is the important low-liquidity
  // behavior: an empty buy side can use historical buyers even when live sellers exist,
  // and an empty sell side can use historical sellers even when live buyers exist.
  if (!buys.length && historyBuyRef > 0) {
    buys = [historyBuyRef];
    usedHistoryBuy = true;
    warnings.push("No supported live buyers. A recent multi-trader historical buy level is used to calculate max buy.");
    score -= historyBuyStrong ? 7 : 13;
  }
  if (!sells.length && historySellRef > 0) {
    sells = [historySellRef];
    usedHistorySell = true;
    warnings.push("No supported live sellers. A recent multi-trader historical sell level is used to calculate min sell.");
    score -= historySellStrong ? 7 : 13;
  }
  if (usedHistoryBuy || usedHistorySell) {
    source = liveCount > 0 ? "backpack+history" : "history";
    if ((usedHistoryBuy && !historyBuyStrong) || (usedHistorySell && !historySellStrong)) {
      forceUnclean = true;
    }
  }

  if (!buys.length && !sells.length) {
    usedFallback = true;
    source = "pricedb";
    if (pricedbBuy) buys = [pricedbBuy];
    if (pricedbSell) sells = [pricedbSell];
    if (!buys.length && !sells.length) {
      throw new Error("No backpack listings, no BPTF USD listings, no usable history, and no PriceDB price. Nothing was priced.");
    }
    score -= 32;
    forceUnclean = true;
    warnings.push("Nobody is listing this and there is no reliable history. PriceDB is only a rough reference; the stored range will be kept.");
  }

  const cluster = usedHistoryBuy
    ? { top: buys[0] || 0, thin: false, clear: false, count: 0, ignored: null }
    : clusterTop(buys);
  if (!buys.length) {
    score -= 22;
    warnings.push("No buy orders or usable historical buy level. Max buy is set well under the sell side.");
  } else if (usedHistoryBuy) {
    // The historical cluster already requires multiple independent accounts.
  } else if (buys.length === 1 || cluster.thin) {
    // A strong historical sell cluster gives context to a single currently trusted bid.
    score -= usedHistorySell && historySellStrong ? 8 : (usedFallback ? 8 : 22);
    warnings.push(buys.length === 1
      ? "Only 1 supported buy order is currently visible."
      : "The top buy is a lone spike. The next listing was used.");
  }
  if (cluster.ignored) {
    score -= 8;
    warnings.push("The top buy (" + cluster.ignored.toFixed(2) + " ref) was a lone spike and was ignored.");
  }
  const thinSells = sellTrust.thin && sellTrust.dropped.length > 0;
  const thinBuys = buyTrust.thin && buyTrust.dropped.length > 0;
  if (thinSells) {
    score -= usedHistorySell && historySellStrong ? 4 : 10;
    warnings.push("There is no supported live sell cluster: at least two distinct seller SteamIDs are required when PriceDB has no price.");
  }
  if (thinBuys) {
    score -= usedHistoryBuy && historyBuyStrong ? 4 : 10;
    warnings.push("There is no supported live buy cluster: at least two distinct buyer SteamIDs are required when PriceDB has no price.");
  }

  let maxBuyRef = 0;
  if (cluster.top > 0) {
    // A historical buy cluster is a conservative reference: set max buy one scrap
    // below its recent median. A live cluster keeps V4's existing one-scrap behavior.
    maxBuyRef = usedHistoryBuy
      ? addScrap(cluster.top, -1)
      : addScrap(cluster.top, usedFallback ? 0 : 1);
    if (usedFallback) maxBuyRef = fractionOf(maxBuyRef, 0.85);
  } else if (sells.length) {
    maxBuyRef = fractionOf(sells[0], 0.55);
  }
  const buyCeiling = pricedbBuyCap(fairRef);
  if (buyCeiling > 0 && maxBuyRef > buyCeiling) {
    maxBuyRef = buyCeiling;
    warnings.push("Max buy was pulled down to " + buyCeiling.toFixed(2) + " ref so it stays "
      + Math.round(PRICEDB_BUY_MARGIN * 100) + "% under the effective sell-side reference.");
  }
  if (sells.length && maxBuyRef >= sells[0]) {
    maxBuyRef = addScrap(sells[0], -2);
  }
  maxBuyRef = roundScrap(Math.max(0, maxBuyRef));

  const floor = profitFloor(maxBuyRef, keyRef);
  // Daily multi-trader trend takes precedence; the legacy persistent-listing cluster is
  // the bridge until enough daily summaries have accumulated.
  const historySell = historySellRef;
  const historySellReference = historySellRef;
  let minSellRef = 0;
  if (sells.length && usedHistorySell) {
    minSellRef = addScrap(sells[0], -1);
    warnings.push("No live sells. Min sell is anchored to the recent multi-trader historical sell cluster.");
    // The history-use confidence penalty was already applied when this side was filled.
    // Do not deduct it a second time here; strong two-sided history must be able to clear
    // the engine's 80-point acceptance threshold when all other checks are healthy.
  } else if (sells.length) {
    // minSellRef tracks the cheapest credible ask above our buy ceiling. Do not skip a
    // realistic cheaper ask merely because a distant expensive listing clears profitFloor.
    const market = sells.find((n) => n > maxBuyRef);
    if (market) {
      minSellRef = addScrap(market, -1);
      if (market < floor) {
        score -= 8;
        warnings.push("The cheapest supported sell is below the preferred profit floor; the real market ask is kept and the range will remain conservative.");
      } else {
        warnings.push("Min sell matches the cheapest supported real sell listing.");
      }
    } else {
      minSellRef = floor;
      warnings.push("All supported sell listings are at or below max buy; min sell uses the minimum safe profit floor.");
    }
  } else if (historySell > maxBuyRef) {
    minSellRef = addScrap(historySell, -1);
    warnings.push("No live sells. Min sell matches the usual history sell.");
    score -= 8;
  } else if (rangeSellReference > maxBuyRef) {
    minSellRef = addScrap(rangeSellReference, -1);
    warnings.push(rangeReferences.sell.overridden
      ? "No live sells. Min sell follows the strong-history-weighted sell reference."
      : "No live sells. Min sell follows PriceDB.");
    score -= 10;
    forceUnclean = true;
  } else if (maxBuyRef > 0) {
    minSellRef = floor;
    warnings.push("No sell listings. Min sell is a small gap above the max buy.");
    score -= 16;
    forceUnclean = true;
  }

  if (historySell > maxBuyRef && historySell >= floor && minSellRef > historySell * 1.15) {
    minSellRef = addScrap(historySell, -1);
    warnings.push("History sell has sat lower and is still profitable. Min sell matches that usual price.");
  }
  const strongHistoryConfirmsHigherSell = historySellStrong && pricedbSell > 0
    && historySell > pricedbSell * 1.15;
  if (rangeSellReference > maxBuyRef && minSellRef > rangeSellReference * 1.45
      && !strongHistoryConfirmsHigherSell
      && !(sells.length && sells[0] > rangeSellReference * 1.2)) {
    minSellRef = addScrap(rangeSellReference, 1);
    warnings.push(rangeReferences.sell.overridden
      ? "Min sell was far above the blended sell reference and current market. Pulled toward the effective reference."
      : "Min sell was far above PriceDB and the market. Pulled toward PriceDB.");
  }

  if (minSellRef > 0 && maxBuyRef > 0 && toScrap(minSellRef) <= toScrap(maxBuyRef)) {
    minSellRef = addScrap(maxBuyRef, Math.max(1, toScrap(floor) - toScrap(maxBuyRef)));
  }

  if (rangeBuyReference > 0 && minSellRef > 0 && minSellRef < rangeBuyReference) {
    score -= 10;
    forceUnclean = true;
    warnings.push("Min sell (" + minSellRef.toFixed(2) + " ref) is under the effective buy-side reference (" + rangeBuyReference.toFixed(2) + " ref). Check it by hand.");
  }

  // Defaults are intentional empty-book quotes: modestly below the observed buy ceiling
  // and modestly above the sell floor. They are not substituted into raw-book metrics.
  let defaultBuyRef = maxBuyRef > 0
    ? roundScrap(Math.min(fractionOf(maxBuyRef, 0.90), addScrap(maxBuyRef, -1)))
    : 0;
  if (!(defaultBuyRef > 0) && maxBuyRef > 0) defaultBuyRef = addScrap(maxBuyRef, -1);

  const sellCluster = representativeSellCluster(
    sellTrust.kept,
    rangeSellReference,
    historySellStrong ? historySellReference : 0
  );
  if (sellCluster.rejected) {
    forceUnclean = true;
    score -= 12;
    warnings.push("The supported sell cluster is too far above both PriceDB and recent persistent history. Existing defaults will be kept.");
  } else if (sellCluster.ref > 0) {
    warnings.push("Default sell uses the median of a nearby cluster supported by " + sellCluster.steamids + " independent sellers.");
  } else if (sells.length) {
    warnings.push("No multi-seller price cluster was available for the default sell; only a modest markup over min sell was used.");
  }

  const sellBump = maxBuyRef < 20 ? 1.05 : 1.08;
  const representativeSellTarget = sellCluster.ref > 0
    ? fractionOf(sellCluster.ref, 1.03)
    : 0;
  let defaultSellRef = minSellRef > 0
    ? roundScrap(Math.max(fractionOf(minSellRef, sellBump), representativeSellTarget, addScrap(minSellRef, 1)))
    : 0;
  if (defaultSellRef > 0 && minSellRef > 0 && toScrap(defaultSellRef) <= toScrap(minSellRef)) {
    defaultSellRef = addScrap(minSellRef, 1);
  }

  if (!(maxBuyRef > 0) || !(minSellRef > maxBuyRef) || !(defaultBuyRef > 0) || !(defaultBuyRef < maxBuyRef) || !(defaultSellRef > minSellRef)) {
    throw new Error("No safe buy and sell pair. Nothing was priced, so this cannot be inserted for free.");
  }

  const defaultSell = splitCurrency(defaultSellRef, keyRef);
  const defaultBuy = splitCurrency(defaultBuyRef, keyRef);
  const maxBuy = splitCurrency(maxBuyRef, keyRef);
  const minSell = splitCurrency(minSellRef, keyRef);
  if (!sideOk(defaultSell) || !sideOk(minSell) || !sideOk(maxBuy) || !sideOk(defaultBuy)) {
    throw new Error("A price rounded to zero. Nothing was priced, so this cannot be inserted for free.");
  }

  const profitPct = Math.round(((minSellRef - maxBuyRef) / maxBuyRef) * 1000) / 10;
  if (profitPct < 25) {
    score -= 12;
    warnings.push("Profit vs max buy is only " + profitPct + "%. The gap is thinner than usual.");
  }
  if (!warnings.length) warnings.push("Buy cluster, sell side, and profit gap all look normal.");

  score = Math.max(0, Math.min(100, score));
  const buyEvidence = usedHistoryBuy ? historyBuyStrong : (liveTrustedBuys.length > 0);
  const sellEvidence = usedHistorySell ? historySellStrong : (liveTrustedSells.length > 0);
  const historyBackedRange = (usedHistoryBuy || usedHistorySell) && buyEvidence && sellEvidence;
  const liveBackedRange = liveCount >= 3 && cluster.clear && !thinSells && liveTrustedSells.length > 0;
  // A range may be refreshed from history only when every missing side has a recent,
  // multi-day, multi-trader reference. Weak/legacy-only history can guide a candidate,
  // but it cannot overwrite the user's stored range.
  const clean = !forceUnclean && !usedFallback && score >= 70
    && (liveBackedRange || historyBackedRange) && sells.length > 0 && profitPct >= 25;

  const historySnapshot = dailyMarketSnapshot({
    keyRef,
    buys: (input.buys || []).map(asListing),
    sells: (input.sells || []).map(asListing),
    usdBuys: input.usdBuys || [],
    usdSells: input.usdSells || [],
    history: input.history || [],
    dailyHistory: input.dailyHistory || [],
    pricedbBuy,
    pricedbSell,
  });

  return {
    maxBuy,
    minSell,
    defaultBuy,
    defaultSell,
    maxBuyRef,
    minSellRef,
    defaultBuyRef,
    defaultSellRef,
    representativeSellRef: sellCluster.ref,
    sellClusterCount: sellCluster.count,
    historyTrend: { buy: dailyBuyTrend, sell: dailySellTrend },
    historyUsed: { buy: usedHistoryBuy, sell: usedHistorySell },
    rangeReferences,
    historySnapshot,
    profitPct,
    score,
    level: levelFor(score),
    clean,
    source,
    warnings,
    buys: buys.slice(0, 8),
    sells: sells.slice(0, 6),
    ignoredBuys: buyTrust.dropped.map((l) => l.ref),
    ignoredSells: sellTrust.dropped.map((l) => l.ref),
  };
}

module.exports = {
  toScrap,
  fromScrap,
  roundScrap,
  onGrid,
  addScrap,
  splitCurrency,
  fmt,
  parseExplicitKeyQuote,
  bptfUsdToRef,
  representativeSellCluster,
  representativeSideCluster,
  summarizeDailyTrend,
  chooseHistoricalReference,
  resolvePriceDbReference,
  resolveRangeReferences,
  historicalListingCluster,
  dailyMarketSnapshot,
  foldHistory,
  sameOrder,
  priceOne,
  trustBook,
  opportunityScore,
  pricedbBuyCap,
  PRICEDB_BUY_MARGIN,
  PRICEDB_HISTORY_DISAGREEMENT_PCT,
  HISTORY_REFERENCE_WEIGHT,
};
