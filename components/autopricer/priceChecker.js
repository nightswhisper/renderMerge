/// require
const axios = require('axios');
const dns = require('dns');
const https = require('https');

const ItemModule = require('tf2-item-parser'); // keep require
const { isOwn } = require('./ownBots');
const Item = ItemModule.default || ItemModule;  // in case default export exists
/// end of require

const sleep = (time) => {
    return new Promise((resolve) => setTimeout(resolve, time));
};

// Wrap Item.init() in an async function
async function initItemParser() {
    await Item.init("F763082A7730C329EDADDAE65E2B10CB");  // load the schema
}
initItemParser(); // start the initialization

/**
 * Custom DNS resolver only for pricedb.io requests
 */
const customResolver = new dns.Resolver();
customResolver.setServers([
    '178.22.122.101',
    '185.51.200.1'
]);

/**
 * Custom lookup function for Node HTTPS requests
 * This forces hostname resolution through the DNS servers above.
 */
function customLookup(hostname, options, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = {};
    }

    const family = options?.family || 0;
    const all = options?.all || false;

    // Resolve both IPv4 and IPv6 if family is not specified,
    // but usually IPv4 is enough and more stable here.
    if (family === 6) {
        customResolver.resolve6(hostname, (err, addresses) => {
            if (err) return callback(err);
            if (!addresses || addresses.length === 0) {
                return callback(new Error(`No IPv6 address found for ${hostname}`));
            }

            if (all) {
                return callback(null, addresses.map(addr => ({ address: addr, family: 6 })));
            }

            return callback(null, addresses[0], 6);
        });
    } else {
        customResolver.resolve4(hostname, (err, addresses) => {
            if (err) return callback(err);
            if (!addresses || addresses.length === 0) {
                return callback(new Error(`No IPv4 address found for ${hostname}`));
            }

            if (all) {
                return callback(null, addresses.map(addr => ({ address: addr, family: 4 })));
            }

            return callback(null, addresses[0], 4);
        });
    }
}

/**
 * HTTPS agent that uses custom DNS lookup
 */
const pricedbHttpsAgent = new https.Agent({
    lookup: customLookup
});

/**
 * Axios instance ONLY for pricedb.io
 */
const pricedbAxios = axios.create({
    httpsAgent: pricedbHttpsAgent,
    timeout: 20000
});

async function getKeyFromExternalAPI() {
    try {
        const url = `https://pricedb.io/api/item/5021;6`;
        const response = await pricedbAxios.get(url);
        return response.data;
    } catch (err) {
        if (axios.isAxiosError(err)) {
            console.error("Error response status:", err.response?.status);
            console.error("Error response body:", err.response?.data);
            console.error("Axios error message:", err.message);
        } else {
            console.error("Unexpected error:", err);
        }
    }
} /// end of getKeyFromExternalAPI func

let keyObject;

// The ONE key price the whole pricer uses. Listings are converted with it and the engine reads it back
// from priceObject(), so the range is split into keys + metal with the same number.
function getKeyRef() {
    return keyObject && keyObject.sell ? Number(keyObject.sell.metal) : 0;
}

async function PriceCheckerFileKeyPriceUpdater() {
    for (let i = 1; 2 > 1; i++) {
        console.log("fetching key price2");
        const fresh = await getKeyFromExternalAPI();
        if (fresh && fresh.sell && Number(fresh.sell.metal) > 20) {
            keyObject = fresh;
            console.log("keyPriceis");
            console.log(keyObject);
        } else {
            console.log("key price fetch failed, keeping the last one");
        }
        await sleep(120000);
    }
}

async function FetchSnapShots(sku) {
    const url = "https://backpackmiddleman.onrender.com/api/classifieds/listings/snapshot";
    let agent; // normal reused connection until one gets reset
    while (true) {
        try {
            const response = await axios.get(url, {
                params: {
                    sku: sku,
                    appid: 440
                },
                timeout: 60000,
                httpsAgent: agent
            });
            return response.data;
        } catch (err) {
            // anything else (rate limits included) keeps the 60 second wait
            if (err.code !== "ECONNRESET") throw err;
            console.log("connection reset, retrying in 2 seconds on a new connection");
            await sleep(2000);
            agent = new https.Agent({ keepAlive: false });
        }
    }
}

async function priceObject(SKU) {
    return await new Promise(async function(resolve, reject) {
        try {
            let finalSellArray = [];
            let finalBuyArray = [];
            let listings = [];
            const usdBuys = [];
            const usdSells = [];
            const itemName = Item.fromSKU(SKU);
            let data = await FetchSnapShots(itemName.toString());
            // await sleep(5000); // removed; proxy rate-limits seeds

            // My own bots' listings are dropped here, before anything is priced or logged.
            const ownIgnored = data["listings"].filter(item => isOwn(item["steamid"])).length;

            const keyRef = getKeyRef();
            if (!(keyRef > 20)) throw new Error("key price is not loaded yet");

            const buyListingArray = data["listings"]
                .filter(item => item["intent"] === "buy" && !isOwn(item["steamid"]));

            const sellListingArray = data["listings"]
                .filter(item => item["intent"] === "sell" && !isOwn(item["steamid"]));

            function readListingPrice(item, intent) {
                const currencies = item.currencies || {};
                let priceRef = null;
                // Native TF2 key/metal quotes take precedence if the API supplies them.
                if (Number(currencies.keys) > 0 || Number(currencies.metal) > 0) {
                    priceRef = (Number(currencies.keys) || 0) * keyRef + (Number(currencies.metal) || 0);
                } else if (Number(currencies.usd) > 0) {
                    // USD listings are parsed by priceOne so its description can override the $1=0.5k rule.
                    const usdListing = {
                        listing_id: item.id ? String(item.id) : null,
                        intent,
                        usd: Number(currencies.usd),
                        details: item.details || item.description || "",
                        steamid: item.steamid ? String(item.steamid) : null,
                    };
                    (intent === "sell" ? usdSells : usdBuys).push(usdListing);
                    return;
                }
                if (!(priceRef > 0)) return;
                (intent === "sell" ? finalSellArray : finalBuyArray).push(priceRef);
                listings.push({
                    listing_id: item.id ? String(item.id) : null,
                    intent,
                    price_ref: priceRef,
                    keys_part: Number(currencies.keys) || 0,
                    metal_part: Number(currencies.metal) || 0,
                    steamid: item.steamid ? String(item.steamid) : null,
                });
            }

            sellListingArray.forEach((item) => readListingPrice(item, "sell"));
            buyListingArray.forEach((item) => readListingPrice(item, "buy"));

            // USD listings are also part of the raw BPTF book and listing history.
            // Their ref valuation is identical to priceOne's conversion, including a "7k" details quote.
            const { bptfUsdToRef } = require("./lib/price");
            for (const row of usdSells) {
                const priceRef = bptfUsdToRef(row.usd, keyRef, row.details);
                if (!(priceRef > 0)) continue;
                finalSellArray.push(priceRef);
                listings.push({ listing_id: row.listing_id, intent: "sell", price_ref: priceRef, keys_part: 0, metal_part: 0, steamid: row.steamid, source: "backpack-usd" });
            }
            for (const row of usdBuys) {
                const priceRef = bptfUsdToRef(row.usd, keyRef, row.details);
                if (!(priceRef > 0)) continue;
                finalBuyArray.push(priceRef);
                listings.push({ listing_id: row.listing_id, intent: "buy", price_ref: priceRef, keys_part: 0, metal_part: 0, steamid: row.steamid, source: "backpack-usd" });
            }

            resolve({
                sell: finalSellArray,
                buy: finalBuyArray,
                listings,
                usdBuys,
                usdSells,
                ownIgnored,
                keyRef
            });
        } catch (err) {
            console.log(err);
            reject(err);
        }
    });
}

async function getItemFromPriceDb(sku) {
    try {
        const response = await pricedbAxios.get("https://pricedb.io/api/item/" + encodeURIComponent(sku));
        return { ok: true, missing: false, data: response.data || null };
    } catch (err) {
        const status = err.response && err.response.status;
        if (status === 404 || status === 400) {
            return { ok: true, missing: true, data: null };
        }
        return { ok: false, missing: false, data: null, reason: err.message || "pricedb error" };
    }
}

exports.priceObject = priceObject;
exports.getKeyFromExternalAPI = getKeyFromExternalAPI;
exports.getKeyRef = getKeyRef;
exports.PriceCheckerFileKeyPriceUpdater = PriceCheckerFileKeyPriceUpdater;
exports.getItemFromPriceDb = getItemFromPriceDb;
exports.fetchSnapshot = FetchSnapShots;
