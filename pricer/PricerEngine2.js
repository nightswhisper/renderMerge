const pricerLib = require("./priceChecker");
const { priceOne, onGrid, trustBook, pricedbBuyCap, opportunityScore, dailyMarketSnapshot } = require("./lib/price");
const { isOwn } = require("./ownBots");
const { ensureKillstreakSchema, priceKillstreakItem, markKillstreakError, isKillstreakItem } = require("./lib/killstreakPath");
const Sql = require("./lib/pgpool");
const { createHash } = require("crypto");

const pool = Sql.createPool({
    connectionString: process.env.DATABASE_URL,
    timezone: "Z",
});

function refPair(row, keyRef) {
    return (Number(row && row.keys) || 0) * keyRef + (Number(row && row.metal) || 0);
}

function killstreakQuote(info, result) {
    const keyRef = pricerLib.getKeyRef();
    const sheet = (result && result.sheet) || [];
    const buys = sheet.filter((row) => row.side === "buy");
    const sells = sheet.filter((row) => row.side === "sell");
    const asRef = (row) => ({
        effect: row.effect,
        sheen: row.sheen,
        ref: refPair(row, keyRef),
        keys: row.keys,
        metal: row.metal,
    });
    const baseBuy = result && result.priced && result.priced.buy && result.priced.buy.base;
    const baseSell = result && result.priced && result.priced.sell && result.priced.sell.base;
    const baseBuyRef = baseBuy ? refPair(baseBuy, keyRef) : 0;
    const baseSellRef = baseSell ? refPair(baseSell, keyRef) : 0;
    const buyRef = buys.reduce((top, row) => Math.max(top, refPair(row, keyRef)), baseBuyRef);
    const score = baseBuyRef > 0 && baseSellRef > baseBuyRef ? (baseSellRef - baseBuyRef) / baseBuyRef : 0;
    return {
        sku: info.sku,
        name: info.HashName || info.itemName || info.sku,
        killstreak: true,
        keyRef,
        buyRef,
        sellRef: baseSellRef,
        baseBuyRef,
        baseSellRef,
        combos: buys.map(asRef),
        sellCombos: sells.map(asRef),
        score,
    };
}

async function tellManager(item) {
    const url = process.env.MANAGER_URL || "http://127.0.0.1:4102/price";
    const token = process.env.MANAGER_TOKEN || "";
    if (!token || !item || !item.sku) return;
    try {
        const response = await fetch(url, {
            method: "POST",
            headers: { authorization: "Bearer " + token, "content-type": "application/json" },
            body: JSON.stringify(item),
        });
        if (!response.ok) console.log("price emit failed:", response.status);
    } catch (err) {
        console.log("price emit failed:", err.message || err);
    }
}

const sleep = (time) => new Promise((resolve) => setTimeout(resolve, time));

// Anti-flip guard: the live buy is never above the cheapest sell on backpack.tf and the live sell is never
// under the highest buy there. true = look at every listing from other people (strict).
// false = only look at listings that passed the bait filter.
const ANTI_FLIP_USES_RAW_BOOK = true;

let dailyHistoryReady = false;
let dailyHistoryDisabled = false;

async function ensureDailyHistoryTable() {
    if (dailyHistoryReady) return true;
    if (dailyHistoryDisabled) return false;
    try {
        await pool.query(`CREATE TABLE IF NOT EXISTS market_history_daily (
        sku VARCHAR(64) NOT NULL,
        history_date DATE NOT NULL,
        buy_cluster_ref DECIMAL(12,2) NOT NULL DEFAULT 0,
        buy_best_ref DECIMAL(12,2) NOT NULL DEFAULT 0,
        buy_listing_count INT NOT NULL DEFAULT 0,
        buy_trader_count INT NOT NULL DEFAULT 0,
        buy_samples INT NOT NULL DEFAULT 0,
        sell_cluster_ref DECIMAL(12,2) NOT NULL DEFAULT 0,
        sell_best_ref DECIMAL(12,2) NOT NULL DEFAULT 0,
        sell_listing_count INT NOT NULL DEFAULT 0,
        sell_trader_count INT NOT NULL DEFAULT 0,
        sell_samples INT NOT NULL DEFAULT 0,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (sku, history_date),
        KEY idx_market_history_date (history_date)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
        dailyHistoryReady = true;
        return true;
    } catch (err) {
        dailyHistoryDisabled = true;
        throw err;
    }
}

async function loadDailyHistory(sku) {
    try {
        if (!(await ensureDailyHistoryTable())) return [];
        const [rows] = await pool.query(
            `SELECT DATE_FORMAT(history_date, '%Y-%m-%d') AS history_date,
                    buy_cluster_ref, buy_best_ref, buy_listing_count, buy_trader_count, buy_samples,
                    sell_cluster_ref, sell_best_ref, sell_listing_count, sell_trader_count, sell_samples
             FROM market_history_daily
             WHERE sku = ? AND history_date >= DATE_SUB(UTC_DATE(), INTERVAL 30 DAY)
             ORDER BY history_date ASC`,
            [sku]
        );
        return rows;
    } catch (err) {
        console.log("daily market history unavailable:", err.message || err);
        return [];
    }
}

async function saveDailyHistory(sku, snapshot) {
    if (!snapshot || (!(snapshot.buy && snapshot.buy.ref > 0) && !(snapshot.sell && snapshot.sell.ref > 0))) return;
    try {
        if (!(await ensureDailyHistoryTable())) return;
        const buy = snapshot.buy || {};
        const sell = snapshot.sell || {};
        const day = new Date().toISOString().slice(0, 10);
        await pool.query(
            `INSERT INTO market_history_daily
                (sku, history_date,
                 buy_cluster_ref, buy_best_ref, buy_listing_count, buy_trader_count, buy_samples,
                 sell_cluster_ref, sell_best_ref, sell_listing_count, sell_trader_count, sell_samples)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                buy_cluster_ref = CASE WHEN VALUES(buy_cluster_ref) > 0
                    THEN CASE WHEN buy_samples > 0
                        THEN ((buy_cluster_ref * buy_samples) + VALUES(buy_cluster_ref)) / (buy_samples + 1)
                        ELSE VALUES(buy_cluster_ref) END
                    ELSE buy_cluster_ref END,
                buy_best_ref = IF(VALUES(buy_cluster_ref) > 0, GREATEST(buy_best_ref, VALUES(buy_best_ref)), buy_best_ref),
                buy_listing_count = IF(VALUES(buy_cluster_ref) > 0, GREATEST(buy_listing_count, VALUES(buy_listing_count)), buy_listing_count),
                buy_trader_count = IF(VALUES(buy_cluster_ref) > 0, GREATEST(buy_trader_count, VALUES(buy_trader_count)), buy_trader_count),
                buy_samples = buy_samples + IF(VALUES(buy_cluster_ref) > 0, 1, 0),
                sell_cluster_ref = CASE WHEN VALUES(sell_cluster_ref) > 0
                    THEN CASE WHEN sell_samples > 0
                        THEN ((sell_cluster_ref * sell_samples) + VALUES(sell_cluster_ref)) / (sell_samples + 1)
                        ELSE VALUES(sell_cluster_ref) END
                    ELSE sell_cluster_ref END,
                sell_best_ref = IF(VALUES(sell_cluster_ref) > 0,
                    CASE WHEN sell_best_ref = 0 THEN VALUES(sell_best_ref) ELSE LEAST(sell_best_ref, VALUES(sell_best_ref)) END,
                    sell_best_ref),
                sell_listing_count = IF(VALUES(sell_cluster_ref) > 0, GREATEST(sell_listing_count, VALUES(sell_listing_count)), sell_listing_count),
                sell_trader_count = IF(VALUES(sell_cluster_ref) > 0, GREATEST(sell_trader_count, VALUES(sell_trader_count)), sell_trader_count),
                sell_samples = sell_samples + IF(VALUES(sell_cluster_ref) > 0, 1, 0)`,
            [
                sku, day,
                Number(buy.ref) || 0, Number(buy.bestRef) || 0, Number(buy.listingCount) || 0,
                Number(buy.traderCount) || 0, buy.ref > 0 ? 1 : 0,
                Number(sell.ref) || 0, Number(sell.bestRef) || 0, Number(sell.listingCount) || 0,
                Number(sell.traderCount) || 0, sell.ref > 0 ? 1 : 0,
            ]
        );
    } catch (err) {
        console.log("daily market history write failed:", err.message || err);
    }
}

async function getNextItemAfter(lastId) {
    const [rows] = await pool.query(
        "SELECT * FROM itemsinfo WHERE id > ? ORDER BY id ASC LIMIT 1",
        [lastId]
    );
    return rows[0] || null;
}

async function loadHistory(sku) {
    try {
        const [rows] = await pool.query(
            `SELECT listing_id, intent, price_ref, steamid, seen_at,
                    first_seen, last_seen, seen_count
             FROM listing_history
             WHERE sku = ? AND (last_seen >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY)
                    OR (last_seen IS NULL AND seen_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY)))
             ORDER BY COALESCE(last_seen, seen_at) DESC
             LIMIT 2000`,
            [sku]
        );
        return rows.map((r) => ({
            listing_id: r.listing_id ? String(r.listing_id) : null,
            intent: r.intent,
            ref: Number(r.price_ref),
            steamid: r.steamid ? String(r.steamid) : null,
            seenAt: new Date(r.last_seen || r.seen_at).getTime(),
            firstSeen: new Date(r.first_seen || r.seen_at).getTime(),
            lastSeen: new Date(r.last_seen || r.seen_at).getTime(),
            seenCount: Number(r.seen_count) || 1,
        })).filter((r) => r.ref > 0 && Number.isFinite(r.seenAt) && !isOwn(r.steamid));
    } catch (err) {
        console.log("history skipped:", err.message || err);
        return [];
    }
}

async function logListings(itemId, sku, listings) {
    if (!listings || !listings.length) return;

    const seenAt = new Date();
    const rows = [];
    for (const row of listings) {
        const steamid = row.steamid ? String(row.steamid) : null;
        // Historical consensus requires an identifiable trader. Rows without a SteamID
        // cannot contribute to independent-account evidence and only create noisy records.
        if (!steamid || isOwn(steamid)) continue;
        const listingId = row.listing_id || ("syn:" + createHash("sha1")
            .update([sku, steamid, row.intent, Math.round(Number(row.price_ref) * 9)].join("|"))
            .digest("hex"));
        rows.push([
            listingId, itemId, sku, row.intent, row.price_ref,
            row.keys_part || 0, row.metal_part || 0, steamid,
            seenAt, seenAt, seenAt, 1,
        ]);
    }

    // Batch upserts instead of issuing one round trip per listing. A snapshot can contain
    // many orders; batching keeps history collection from slowing the pricing loop.
    const batchSize = 250;
    for (let offset = 0; offset < rows.length; offset += batchSize) {
        const batch = rows.slice(offset, offset + batchSize);
        await pool.query(
            `INSERT INTO listing_history
                (listing_id, item_id, sku, intent, price_ref, keys_part, metal_part, steamid, seen_at, first_seen, last_seen, seen_count)
             VALUES ?
             ON DUPLICATE KEY UPDATE
                item_id = VALUES(item_id),
                sku = VALUES(sku),
                intent = VALUES(intent),
                price_ref = VALUES(price_ref),
                keys_part = VALUES(keys_part),
                metal_part = VALUES(metal_part),
                steamid = VALUES(steamid),
                seen_at = VALUES(seen_at),
                first_seen = COALESCE(first_seen, VALUES(first_seen)),
                last_seen = VALUES(last_seen),
                seen_count = seen_count + 1`,
            [batch]
        );
    }
}

function hasTheTimePassed(lastPriceInRangeTime, daysPassed) {
    if (!lastPriceInRangeTime) return false;
    return Date.now() - new Date(lastPriceInRangeTime).getTime() >= daysPassed * 24 * 60 * 60 * 1000;
}

function bestBelowMax(arr, maxBuy) {
    const filtered = arr.filter((n) => n < maxBuy);
    return filtered.length ? Math.max(...filtered) : null;
}

function bestAboveMin(arr, minSell) {
    const filtered = arr.filter((n) => n > minSell);
    return filtered.length ? Math.min(...filtered) : null;
}

function sideRef(keys, metal, keyRef) {
    return (Number(keys) || 0) * keyRef + (Number(metal) || 0);
}

function existingRange(row) {
    return {
        DefaultBuyKeyPrice: Number(row.DefaultBuyKeyPrice) || 0,
        DefaultBuyMetalPrice: Number(row.DefaultBuyMetalPrice) || 0,
        DefaultSellKeyPrice: Number(row.DefaultSellKeyPrice) || 0,
        DefaultSellMetalPrice: Number(row.DefaultSellMetalPrice) || 0,
        maxBuyKeyPrice: Number(row.maxBuyKeyPrice) || 0,
        maxBuyMetalPrice: Number(row.maxBuyMetalPrice) || 0,
        minSellKeyPrice: Number(row.minSellKeyPrice) || 0,
        minSellMetalPrice: Number(row.minSellMetalPrice) || 0,
    };
}

function rangeFromPriced(priced) {
    return {
        DefaultBuyKeyPrice: priced.defaultBuy.keys,
        DefaultBuyMetalPrice: priced.defaultBuy.metal,
        DefaultSellKeyPrice: priced.defaultSell.keys,
        DefaultSellMetalPrice: priced.defaultSell.metal,
        maxBuyKeyPrice: priced.maxBuy.keys,
        maxBuyMetalPrice: priced.maxBuy.metal,
        minSellKeyPrice: priced.minSell.keys,
        minSellMetalPrice: priced.minSell.metal,
    };
}

function rangeIsSafe(range, keyRef) {
    const keys = ["DefaultBuyKeyPrice", "DefaultSellKeyPrice", "maxBuyKeyPrice", "minSellKeyPrice"];
    const metals = ["DefaultBuyMetalPrice", "DefaultSellMetalPrice", "maxBuyMetalPrice", "minSellMetalPrice"];
    for (const key of keys) {
        if (!Number.isInteger(Number(range[key])) || Number(range[key]) < 0) return false;
    }
    for (const key of metals) {
        if (!onGrid(range[key]) || Number(range[key]) < 0) return false;
    }
    const maxBuy = sideRef(range.maxBuyKeyPrice, range.maxBuyMetalPrice, keyRef);
    const minSell = sideRef(range.minSellKeyPrice, range.minSellMetalPrice, keyRef);
    const defBuy = sideRef(range.DefaultBuyKeyPrice, range.DefaultBuyMetalPrice, keyRef);
    const defSell = sideRef(range.DefaultSellKeyPrice, range.DefaultSellMetalPrice, keyRef);
    return maxBuy > 0
        && minSell > maxBuy
        && defBuy > 0
        && defBuy < maxBuy
        && defSell > minSell
        && defSell > defBuy;
}

function pricesAreSafe(SetBuyPrice, SetSellPrice, mymaxPrice, myminPrice, overPayBuyRef, underSellRef) {
    return SetBuyPrice > 0
        && SetSellPrice > 0
        && SetSellPrice > SetBuyPrice
        && SetBuyPrice <= mymaxPrice + overPayBuyRef
        && SetSellPrice >= myminPrice - underSellRef
        && myminPrice - underSellRef > mymaxPrice + overPayBuyRef
        && mymaxPrice > 0
        && myminPrice > mymaxPrice;
}

async function pricerEngine() {
    // One key price for everything: priceChecker.js refreshes it every 2 minutes and hands it back with every book.
    pricerLib.PriceCheckerFileKeyPriceUpdater();
    try {
        const ready = await ensureDailyHistoryTable();
        if (ready) console.log("daily market history table ready");
    } catch (err) {
        console.log("could not create daily market history table; run add_market_history_daily.sql:", err.message || err);
    }
    try {
        await ensureKillstreakSchema(pool);
        console.log("killstreak columns ready");
    } catch (err) {
        console.log("could not prepare killstreak columns; run add-killstreak-columns.sql:", err.message || err);
    }
    await sleep(10000);

    let lastProcessedId = 0;
    while (true) {
        let currentItemId = lastProcessedId;
        try {
            let infoObject = await getNextItemAfter(lastProcessedId);
            if (!infoObject) {
                lastProcessedId = 0;
                console.log("loop restart (reached last existing item id)");
                // Start the next cycle immediately; do not add an extra 22.5-second
                // wait just because the cursor reached the end of the table.
                infoObject = await getNextItemAfter(0);
                if (!infoObject) {
                    console.log("itemsinfo is empty; waiting for rows");
                    continue;
                }
            }
            lastProcessedId = Number(infoObject.id);
            currentItemId = lastProcessedId;
            console.log(infoObject.id, infoObject.sku);

            if (isKillstreakItem(infoObject)) {
                try {
                    const ks = await priceKillstreakItem(pool, infoObject, {
                        fetchSnapshot: pricerLib.fetchSnapshot,
                        keyRef: pricerLib.getKeyRef(),
                    });
                    await tellManager(killstreakQuote(infoObject, ks));
                } catch (ksErr) {
                    console.log("killstreak failed:", ksErr && ksErr.message ? ksErr.message : ksErr);
                    try {
                        await markKillstreakError(pool, infoObject.id, ksErr);
                    } catch (markErr) {
                        console.log("could not store killstreak error:", markErr && markErr.message ? markErr.message : markErr);
                    }
                }
                continue;
            }

            const pricesObject = await pricerLib.priceObject(infoObject.sku);
            if (pricesObject.ownIgnored) console.log("ignored", pricesObject.ownIgnored, "listing(s) from my own bots");
            try {
                await logListings(infoObject.id, infoObject.sku, pricesObject.listings || []);
            } catch (logErr) {
                console.log("listing log failed:", logErr && logErr.message ? logErr.message : logErr);
            }

            const keyRef = pricesObject.keyRef;
            if (!(keyRef > 20)) {
                console.log("key price missing, skipped");
                continue;
            }

            let range = existingRange(infoObject);
            let rangeUpdated = false;
            let pricedbSell = 0;
            let pricedbBuy = 0;
            const pdb = await pricerLib.getItemFromPriceDb(infoObject.sku);
            if (!pdb || !pdb.ok) {
                console.log("pricedb connection or rate limit, item skipped:", pdb && pdb.reason ? pdb.reason : "");
                continue;
            }
            // Keep the result available to the live-pricing section below. A const
            // declared inside this try block would not be visible after the block.
            let priced = null;
            try {
                const history = await loadHistory(infoObject.sku);
                const listings = pricesObject.listings || [];
                const raw = pdb.missing ? null : pdb.data;
                pricedbBuy = raw && raw.buy ? sideRef(raw.buy.keys, raw.buy.metal, keyRef) : 0;
                pricedbSell = raw && raw.sell ? sideRef(raw.sell.keys, raw.sell.metal, keyRef) : 0;
                if (pricedbBuy === 0 && pricedbSell === 0) {
                    console.log("pricedb has no price for this item, pricing without it");
                    pricedbSell = 0;
                }
                const rawBuyListings = listings.filter((l) => l.intent === "buy");
                const rawSellListings = listings.filter((l) => l.intent === "sell");
                const priceInput = {
                    keyRef,
                    buys: rawBuyListings.filter((l) => l.source !== "backpack-usd").map((l) => ({ ref: l.price_ref, steamid: l.steamid, listing_id: l.listing_id })),
                    sells: rawSellListings.filter((l) => l.source !== "backpack-usd").map((l) => ({ ref: l.price_ref, steamid: l.steamid, listing_id: l.listing_id })),
                    usdBuys: pricesObject.usdBuys || [],
                    usdSells: pricesObject.usdSells || [],
                    history,
                    pricedbBuy,
                    pricedbSell,
                };
                // Load prior summaries before capturing today's snapshot. Strong recent
                // BPTF consensus can soften a stale PriceDB reference when validating
                // the next daily cluster; today's observation cannot validate itself.
                priceInput.dailyHistory = await loadDailyHistory(infoObject.sku);
                const dailySnapshot = dailyMarketSnapshot(priceInput);
                // Price this scan only against history that existed before this scan.
                // Saving today's snapshot first is fine, but reloading it here would let
                // the current observation validate itself as historical evidence.
                await saveDailyHistory(infoObject.sku, dailySnapshot);
                priced = priceOne(priceInput);
                const sure = priced.clean && priced.score >= 80 && priced.level === "Sure";
                const buyTrend = priced.historyTrend && priced.historyTrend.buy;
                const sellTrend = priced.historyTrend && priced.historyTrend.sell;
                if (buyTrend || sellTrend) {
                    console.log("history trend",
                        "buy", buyTrend ? buyTrend.direction + " " + (buyTrend.changePct * 100).toFixed(1) + "%" : "n/a",
                        "sell", sellTrend ? sellTrend.direction + " " + (sellTrend.changePct * 100).toFixed(1) + "%" : "n/a",
                        "history used", JSON.stringify(priced.historyUsed || {}));
                }
                console.log("range", priced.score, priced.level, priced.warnings.join(" | "));
                if (sure) {
                    const next = rangeFromPriced(priced);
                    if (rangeIsSafe(next, keyRef)) {
                        // Use the same history-weighted references that produced this
                        // candidate range. This guard must not let a stale PriceDB quote
                        // silently veto a range backed by strong, recent BPTF consensus.
                        const rangeBuyReference = priced.rangeReferences && priced.rangeReferences.buy
                            ? (priced.rangeReferences.buy.effectiveRef || pricedbBuy)
                            : pricedbBuy;
                        const rangeSellReference = priced.rangeReferences && priced.rangeReferences.sell
                            ? (priced.rangeReferences.sell.effectiveRef || pricedbSell)
                            : pricedbSell;
                        const pdbGap = rangeSellReference - rangeBuyReference;
                        const tooClose = rangeSellReference > 0 && pdbGap > 0
                            ? rangeSellReference - pdbGap * 0.10
                            : 0;
                        const nextMaxBuy = sideRef(next.maxBuyKeyPrice, next.maxBuyMetalPrice, keyRef);
                        const nextDefBuy = sideRef(next.DefaultBuyKeyPrice, next.DefaultBuyMetalPrice, keyRef);
                        if (tooClose > 0 && (nextMaxBuy >= tooClose || nextDefBuy >= tooClose)) {
                            next.maxBuyKeyPrice = range.maxBuyKeyPrice;
                            next.maxBuyMetalPrice = range.maxBuyMetalPrice;
                            next.DefaultBuyKeyPrice = range.DefaultBuyKeyPrice;
                            next.DefaultBuyMetalPrice = range.DefaultBuyMetalPrice;
                            console.log("new max/default buy is near PriceDB sell, old buy range kept");
                        }
                        if (rangeIsSafe(next, keyRef)) {
                            range = next;
                            rangeUpdated = true;
                            console.log("sure range accepted");
                        } else {
                            console.log("sure range failed safety, old range kept");
                        }
                    } else {
                        console.log("sure range failed safety, old range kept");
                    }
                } else {
                    console.log("range not sure, old range kept");
                }
            } catch (err) {
                console.log("range skipped:", err.message || err);
            }

            // Normal live matching intentionally stays on the existing side-specific
            // PriceDB/account-support filter only. Do NOT apply historical spike filtering
            // here: if a listing survives this filter and is inside the active profitable
            // range, it remains eligible to match, as requested.
            const liveListings = pricesObject.listings || [];
            const trusted = trustBook({
                buys: liveListings.filter((l) => l.intent === "buy").map((l) => ({ ref: l.price_ref, steamid: l.steamid })),
                sells: liveListings.filter((l) => l.intent === "sell").map((l) => ({ ref: l.price_ref, steamid: l.steamid })),
                pricedbBuy,
                pricedbSell,
            });
            if (trusted.droppedSells.length) console.log("ignored bait sell(s):", trusted.droppedSells.map((l) => l.ref).join(", "));
            if (trusted.droppedBuys.length) console.log("ignored bait buy(s):", trusted.droppedBuys.map((l) => l.ref).join(", "));
            const priceBuyArray = trusted.buys.map((l) => l.ref);
            const priceSellArray = trusted.sells.map((l) => l.ref);
            const rawBuyRefs = liveListings.filter((l) => l.intent === "buy" && Number(l.price_ref) > 0).map((l) => Number(l.price_ref));
            const rawSellRefs = liveListings.filter((l) => l.intent === "sell" && Number(l.price_ref) > 0).map((l) => Number(l.price_ref));
            const topBuy = rawBuyRefs.length ? Math.max(...rawBuyRefs) : 0;
            const topSell = rawSellRefs.length ? Math.min(...rawSellRefs) : 0;
            const listingCount = rawBuyRefs.length + rawSellRefs.length;

            if (!rangeIsSafe(range, keyRef)) {
                await pool.query(
                    `UPDATE itemsinfo SET
                        topBuyRef = ?, topSellRef = ?, pricedbSellRef = ?,
                        profitScore = 0, bptfListingCount = ?, canMatchBest = 0, lastScoredAt = NOW()
                     WHERE id = ?`,
                    [topBuy, topSell, pricedbSell, listingCount, infoObject.id]
                );
                console.log("stored range is not safe, live price not written");
                continue;
            }

            const mymaxPrice = sideRef(range.maxBuyKeyPrice, range.maxBuyMetalPrice, keyRef);
            const myminPrice = sideRef(range.minSellKeyPrice, range.minSellMetalPrice, keyRef);
            const minMaxDifference = myminPrice - mymaxPrice;
            let lastBuyPriceInRangeTime = infoObject.lastBuyPriceInRangeTime;
            let lastSellPriceInRangeTime = infoObject.lastSellPriceInRangeTime;
            let overPayBuyRef = 0;
            let underSellRef = 0;

            if (hasTheTimePassed(lastSellPriceInRangeTime, 12)) underSellRef = (minMaxDifference * 30) / 100;
            else if (hasTheTimePassed(lastSellPriceInRangeTime, 8)) underSellRef = (minMaxDifference * 20) / 100;
            else if (hasTheTimePassed(lastSellPriceInRangeTime, 4)) underSellRef = (minMaxDifference * 10) / 100;

            if (hasTheTimePassed(lastBuyPriceInRangeTime, 12)) overPayBuyRef = (minMaxDifference * 30) / 100;
            else if (hasTheTimePassed(lastBuyPriceInRangeTime, 8)) overPayBuyRef = (minMaxDifference * 20) / 100;
            else if (hasTheTimePassed(lastBuyPriceInRangeTime, 4)) overPayBuyRef = (minMaxDifference * 10) / 100;

            // Never pay what PriceDB sells it for, whatever the stored range or the relaxation clock says.
            // Preserve the buy cap, but use the same history-weighted sell reference
            // that approved the active range. Historical evidence changes the reference,
            // not the live listing filter or anti-flip behavior.
            const liveSellReference = priced && priced.rangeReferences && priced.rangeReferences.sell
                ? (priced.rangeReferences.sell.effectiveRef || pricedbSell)
                : pricedbSell;
            const pricedbCap = pricedbBuyCap(liveSellReference);
            const buyCeiling = pricedbCap > 0 ? Math.min(mymaxPrice + overPayBuyRef, pricedbCap) : mymaxPrice + overPayBuyRef;
            const sellFloor = myminPrice - underSellRef;

            // canMatchBest is true only when BOTH raw best listings can actually be matched.
            // Each raw best must also survive the current trust filter and the active range limits.
            const rawTopBuyIsTrusted = topBuy > 0 && trusted.buys.some((l) => Math.abs(l.ref - topBuy) < 0.001);
            const rawTopSellIsTrusted = topSell > 0 && trusted.sells.some((l) => Math.abs(l.ref - topSell) < 0.001);
            const canMatchBest = rawTopBuyIsTrusted && rawTopSellIsTrusted
                && topBuy <= buyCeiling
                && topSell >= sellFloor
                && topSell > topBuy
                && pricesAreSafe(topBuy, topSell, mymaxPrice, myminPrice, overPayBuyRef, underSellRef) ? 1 : 0;

            // Opportunity score uses the spread and independent-account depth near each
            // best trusted price; distant orders and default quotes cannot inflate it.
            const profitScore = opportunityScore(trusted.buys, trusted.sells, canMatchBest === 1);

            await pool.query(
                `UPDATE itemsinfo SET
                    topBuyRef = ?, topSellRef = ?, pricedbSellRef = ?,
                    profitScore = ?, bptfListingCount = ?, canMatchBest = ?, lastScoredAt = NOW()
                 WHERE id = ?`,
                [topBuy, topSell, pricedbSell, profitScore, listingCount, canMatchBest, infoObject.id]
            );

            let SetBuyPrice;
            const buyInRange = priceBuyArray.filter((n) => n > 0 && n <= buyCeiling);
            if (buyInRange.length) {
                SetBuyPrice = Math.max.apply(null, buyInRange);
                if (SetBuyPrice !== Math.max.apply(null, priceBuyArray)) {
                    console.log("top buy is outside the range, using another buy in range");
                }
            } else {
                SetBuyPrice = sideRef(range.DefaultBuyKeyPrice, range.DefaultBuyMetalPrice, keyRef);
                console.log("no buy listing in range, using default buy");
            }

            let SetSellPrice;
            const sellInRange = priceSellArray.filter((n) => n >= sellFloor);
            if (sellInRange.length) {
                SetSellPrice = Math.min.apply(null, sellInRange);
                if (SetSellPrice !== Math.min.apply(null, priceSellArray)) {
                    console.log("top sell is outside the range, using another sell in range");
                }
            } else {
                SetSellPrice = sideRef(range.DefaultSellKeyPrice, range.DefaultSellMetalPrice, keyRef);
                console.log("no sell listing in range, using default sell");
            }

            if (pricedbCap > 0 && SetBuyPrice > pricedbCap) {
                console.log("buy lowered from", SetBuyPrice, "to", pricedbCap, "(stays under the PriceDB sell price)");
                SetBuyPrice = pricedbCap;
            }

            // Anti-flip: nobody should be able to buy from my bot and sell to another bot for profit, or the other way round.
            const flipBuys = ANTI_FLIP_USES_RAW_BOOK ? liveListings.filter((l) => l.intent === "buy").map((l) => l.price_ref) : priceBuyArray;
            const flipSells = ANTI_FLIP_USES_RAW_BOOK ? liveListings.filter((l) => l.intent === "sell").map((l) => l.price_ref) : priceSellArray;
            const highestBid = flipBuys.length ? Math.max(...flipBuys) : 0;
            const lowestAsk = flipSells.length ? Math.min(...flipSells) : 0;
            if (lowestAsk > 0 && SetBuyPrice > lowestAsk) {
                console.log("anti-flip: buy lowered from", SetBuyPrice, "to the cheapest sell on backpack.tf,", lowestAsk);
                SetBuyPrice = lowestAsk;
            }
            if (highestBid > 0 && SetSellPrice < highestBid) {
                console.log("anti-flip: sell raised from", SetSellPrice, "to the highest buy on backpack.tf,", highestBid);
                SetSellPrice = highestBid;
            }

            let autoPriceStatus = 2;
            if (SetBuyPrice === bestBelowMax(priceBuyArray, 1000000000) && SetSellPrice === bestAboveMin(priceSellArray, 0)) {
                autoPriceStatus = 1;
            } else if (bestBelowMax(priceBuyArray, 1000000000) == null || bestAboveMin(priceSellArray, 0) == null) {
                autoPriceStatus = 5;
            }
            if (autoPriceStatus === undefined) autoPriceStatus = 6;

            if (SetBuyPrice <= mymaxPrice) lastBuyPriceInRangeTime = new Date();
            else if (SetBuyPrice <= mymaxPrice + minMaxDifference * 10 / 100) lastBuyPriceInRangeTime = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000);
            else if (SetBuyPrice <= mymaxPrice + minMaxDifference * 20 / 100) lastBuyPriceInRangeTime = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
            else if (SetBuyPrice <= mymaxPrice + minMaxDifference * 30 / 100) lastBuyPriceInRangeTime = new Date(Date.now() - 12 * 24 * 60 * 60 * 1000);

            if (SetSellPrice >= myminPrice) lastSellPriceInRangeTime = new Date();
            else if (SetSellPrice >= myminPrice - minMaxDifference * 10 / 100) lastSellPriceInRangeTime = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000);
            else if (SetSellPrice >= myminPrice - minMaxDifference * 20 / 100) lastSellPriceInRangeTime = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
            else if (SetSellPrice >= myminPrice - minMaxDifference * 30 / 100) lastSellPriceInRangeTime = new Date(Date.now() - 12 * 24 * 60 * 60 * 1000);

            console.log("buy", SetBuyPrice, "sell", SetSellPrice, "max", mymaxPrice, "min", myminPrice);

            if (!pricesAreSafe(SetBuyPrice, SetSellPrice, mymaxPrice, myminPrice, overPayBuyRef, underSellRef)) {
                console.log("prices failed safety, live price not written");
                continue;
            }

            const sets = [
                "BuyPriceRef = ?",
                "sellPriceRef = ?",
                "bptfPriceBuy = ?",
                "bptfPriceSell = ?",
                "autoPriceStatus = ?",
                "lastBuyPriceInRangeTime = IFNULL(?, lastBuyPriceInRangeTime)",
                "lastSellPriceInRangeTime = IFNULL(?, lastSellPriceInRangeTime)",
            ];
            const params = [
                SetBuyPrice, SetSellPrice, SetBuyPrice, SetSellPrice, autoPriceStatus,
                lastBuyPriceInRangeTime, lastSellPriceInRangeTime,
            ];
            if (rangeUpdated) {
                sets.push(
                    "DefaultBuyKeyPrice = ?", "DefaultBuyMetalPrice = ?",
                    "DefaultSellKeyPrice = ?", "DefaultSellMetalPrice = ?",
                    "maxBuyKeyPrice = ?", "maxBuyMetalPrice = ?",
                    "minSellKeyPrice = ?", "minSellMetalPrice = ?"
                );
                params.push(
                    range.DefaultBuyKeyPrice, range.DefaultBuyMetalPrice,
                    range.DefaultSellKeyPrice, range.DefaultSellMetalPrice,
                    range.maxBuyKeyPrice, range.maxBuyMetalPrice,
                    range.minSellKeyPrice, range.minSellMetalPrice
                );
            }
            params.push(infoObject.id);
            await pool.query("UPDATE itemsinfo SET " + sets.join(", ") + " WHERE id = ?", params);
            console.log(rangeUpdated ? "wrote price and new range" : "wrote price, old range kept");
            await tellManager({
                sku: infoObject.sku,
                name: infoObject.HashName || infoObject.itemName || infoObject.sku,
                killstreak: false,
                keyRef,
                buyRef: SetBuyPrice,
                sellRef: SetSellPrice,
                score: SetSellPrice > SetBuyPrice && SetBuyPrice > 0 ? (SetSellPrice - SetBuyPrice) / SetBuyPrice : 0,
            });

        } catch (err) {
            const msg = err && err.message ? err.message : String(err);
            const isRateLimit = /429|RATE_LIMIT|Too Many Requests|rate limit/i.test(msg);
            console.log((isRateLimit ? "RATE_LIMIT" : "Error") + " on item id " + currentItemId + ":", msg);
            console.log("waiting 60 seconds then retrying the same item (not skipping)");
            await sleep(60000);
            lastProcessedId = currentItemId - 1; // force same item next loop
            continue;
        }

        // success: wait 2 seconds then go to the next item
        await sleep(2000);
    }
}

pricerEngine();
