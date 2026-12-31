AutoPricer V10 - BPTF-only pricing
===============================

This is an update of the supplied AutoPricer V3. It keeps the existing architecture,
MySQL database, polling-based snapshot requests, PriceDB key conversion, bot exclusions,
and raw-book anti-flip guard. No WebSocket code was added. Existing credentials were
left unchanged, as requested.

Start
-----

  npm install
  npm test
  node PricerEngine2.js

The pricer keeps the original 22.5-second delay between item snapshots and the original
5-second pause after each backpack.tf snapshot.

Pricing changes
---------------

1. Sell-side pricing

- minSellRef remains the cheapest credible sell listing above the maximum buy.
- defaultSellRef is now a separate decision. It uses a nearby sell cluster supported by
  distinct seller SteamIDs and the median price of that cluster.
- The third sell listing is no longer used as a default-price anchor.
- An expensive ask outside the cheapest cluster cannot inflate defaultSellRef.
- The cluster is checked against the effective sell-side reference (normally PriceDB sell;
  when strong history disagrees, a 75%-history/25%-PriceDB blend) and strong recent history
  (25% ceiling). When both references exist, the cluster is rejected only when it exceeds
  both ceilings. If rejected, the engine keeps the old stored range.
- The minimum credible ask is not skipped just because a distant expensive listing is
  the only one above the preferred profit floor. A thin spread makes the candidate range
  unclean, so it will not replace the stored range.

2. Default quotes

DefaultBuy and DefaultSell are intentional quotes used when the corresponding live side
has no in-range listing. They are not substituted into topBuyRef/topSellRef, liquidity,
or profitScore.

When a new range is supported by reliable live data, generated defaults are modest:
- DefaultBuy is approximately 10% below maxBuy, with at least one scrap of separation.
- DefaultSell is modestly above minSell (5% for cheaper items, 8% otherwise), and may
  reference the nearby supported sell-cluster median with a 3% markup.

When current data is missing, thin, suspicious, or otherwise not clean, the engine keeps
the previously stored defaults/range unchanged. Strong multi-day historical clusters may
support a new min/max range when a live side is empty; the defaults are then regenerated
from those min/max values using the modest lowball/highball formulas above. PriceDB-only
data still cannot replace the stored range.

3. Bait filtering and PriceDB references

Buy listings are compared with the BUY-side reference. Sell listings are compared with
the SELL-side reference. Buy and sell references are never crossed.

For range generation and daily-history snapshots, each side normally uses its own PriceDB
reference. When recent, strong BPTF history disagrees with that side's PriceDB reference by
at least 20%, the effective range reference becomes 75% historical BPTF consensus and 25%
PriceDB. This is evaluated independently for buy and sell. Strong daily history requires at
least three daily observations in the last 14 days, at least two days in the most recent
week, and a latest observation no older than 7 days; the legacy bridge requires at least
three independent traders across at least two dates. Weak history never overrides PriceDB.

The range-generation support thresholds use the effective side-specific reference:
- Buy listings at or below the effective buy reference need no extra support; prices up to
  10% above it need 3 distinct buyer SteamIDs; prices more than 10% above it need 4.
- Sell listings within 12% below the effective sell reference need 1 distinct seller
  SteamID; prices 12-25% below need 2; prices more than 25% below need 3.

If the corresponding PriceDB side is missing, history does not become a substitute bait
anchor: that live side still requires at least two distinct SteamIDs within the existing
15%/1-ref proximity band. Multiple listings from one SteamID count once. Listings without
a SteamID cannot prove independent support.

IMPORTANT: Normal live matching intentionally keeps the existing trustBook() behavior and
uses the raw side-specific PriceDB references plus the current account-support rules. No
historical spike filter is applied to the normal live book. If a listing passes that existing
live filter and falls inside the active profitable range, it remains eligible to match.
The bot's own buy ceiling also uses the effective sell-side reference so a stale PriceDB
sell value cannot silently veto a history-backed range. The live listing trust filter itself
still uses raw PriceDB values as described above.

The raw-book anti-flip guard is unchanged:
  ANTI_FLIP_USES_RAW_BOOK = true

4. Backpack.tf USD listings

USD listings are now included in the raw book and listing history.

- If the listing description contains one unambiguous number followed by k (examples:
  1k, 2k, 5 k, 7k, 2.5K), that number is treated as the explicit TF2 key quote.
- If no unambiguous key quote is present, the USD amount is valued using the requested
  market convention: $1 = approximately 0.5 TF2 keys.
- If a description contains multiple different key quotes, it is treated as ambiguous and
  the USD-to-half-key conversion is used instead of guessing.
- Native key/metal currency fields take precedence when present.

This BPTF conversion is based only on backpack.tf USD classifieds; it does not use Steam Market prices.

5. Steam Community Market

Steam Community Market requests are disabled and removed from the active pricer. The SCM
USD price was not considered a sufficiently reliable proxy for backpack.tf trading value,
and it could trigger repeated HTTP 429 rate limits. No Steam Market item or key price is
requested, cached, converted, or passed into the pricing engine. It cannot affect min/max,
default prices, trust decisions, opportunity scores, or historical BPTF summaries.

This does not disable Backpack.tf USD classifieds. Those remain part of the BPTF raw book
and listing history, using an explicit key quote in the listing description (for example
7k) or the configured $1 = approximately 0.5 TF2 keys convention.

6. History and market trends

The loader reads seen_count, first_seen, and last_seen from listing_history. Repeated
observations of the same unique listing_id therefore count toward persistence. Existing
listing_history rows are preserved.

A second, compact market_history_daily table stores one daily summary per SKU. Each valid
scan first builds a cluster around the best buy or cheapest sell. Each SteamID gets one vote:
for buyers, the trader's best bid is used; for sellers, the trader's cheapest ask is used.
The daily cluster reference is the median of those per-trader quotes, so one account posting
many listings cannot dominate the summary. Only clusters supported by at least two distinct
SteamIDs are saved.

For each day, buy_cluster_ref and sell_cluster_ref are running averages of valid scan-level
cluster medians. buy_best_ref keeps the highest observed bid of the day; sell_best_ref keeps
the lowest observed ask. Listing and trader counts keep the maximum simultaneous depth seen
in any one scan that day. buy_samples and sell_samples count scans that supplied a valid
cluster for that side. No raw snapshot archive or WebSocket feed is created.

The pricer compares recent daily medians with the preceding week and reports rising,
falling, or stable trends when enough daily observations exist. Strong historical consensus
can soften a materially disagreeing PriceDB reference using a 75% history / 25% PriceDB blend.
The prior daily summaries (and qualifying legacy persistent listings during migration) are
loaded before today's snapshot is validated, so today's current listings cannot validate
themselves. A historical side reference
can fill an empty live side independently: historical buyers can inform maxBuy while live
sellers exist, and historical sellers can inform minSell while live buyers exist. The
reference prefers the last 7 days, falling back to the last 14 days when necessary.

Strong daily history requires at least three distinct daily observations in the last 14 days,
including at least two days in the most recent week, with at least two independent traders
represented in each contributing daily summary and a latest observation no older than 7 days.
Older listing_history records can bridge the migration when at least three distinct traders
support a persistent cluster across at least two dates that are themselves within the recent
14-day window. For a history reference to be strong, it must also satisfy the same side-specific
PriceDB support threshold as a live cluster (with at least three traders regardless). An old
first_seen date alone can no longer make current legacy history look multi-day. If daily data
is not strong yet, strong legacy consensus is still allowed to bridge the transition; strong
daily history takes precedence when available. Weaker history can be shown as a candidate,
but it cannot overwrite the stored range.

Historical medians and clusters now give each SteamID one vote. A trader's best bid is used
for buy history and that trader's cheapest ask is used for sell history. This prevents one
account with many listings from outweighing independent traders. When a current listing ID
matches a stored listing ID, it is treated as the same listing even if its price changed; a
different listing ID from the same account is not accidentally treated as that listing. The
history query uses UTC timestamps and has a (sku, last_seen) index for the 30-day lookup.

When history supplies maxBuy/minSell, the bot remains conservative: maxBuy is set one scrap
below the historical buy-cluster median, and minSell one scrap below the historical sell-
cluster median (then the existing safety/profit checks apply). DefaultBuy/DefaultSell remain
intentional modest lowball/highball quotes derived from the accepted range; they are not
market averages and do not count as live listings or liquidity.

The engine creates market_history_daily automatically on startup. The supplied
add_market_history_daily.sql can also be run manually in the tf2items database. The table
is additive and does not alter or delete listing_history. Existing listing_history rows are
not converted into fake daily snapshots: daily trend data begins accumulating after V5
starts. Until enough daily dates exist, the persistent-listing cluster is the migration
bridge. Expect the daily trend confidence to build over the first several days.

7. Database item iteration

The item loop now selects the next existing row with id > lastProcessedId, ordered by id.
It no longer assumes IDs start at 1 or have no gaps. Deleted IDs do not cause later items
to be skipped.

8. topBuyRef, topSellRef, canMatchBest, and profitScore

- topBuyRef = highest raw BPTF buy listing after currency normalization; 0 if no raw buy.
- topSellRef = lowest raw BPTF sell listing after currency normalization; 0 if no raw sell.
- Defaults are never inserted into these two raw-book fields.
- canMatchBest = 1 only if BOTH raw best listings are accepted by the existing trust filter,
  fit the active buy/sell limits (including existing age relaxation and PriceDB buy cap),
  and can be matched together without crossing the safe range. Otherwise it is 0.
- bptfListingCount counts actual raw buy/sell listings, including valued USD listings.
- profitScore is a 0-100 gross-opportunity score based on the spread between the best
  trusted buy and sell, multiplied by the number of distinct buyers/sellers near those
  prices. Distant listings do not inflate the depth factor. It is 0 when one trusted side
  is empty and is reduced when both raw best listings cannot actually be matched. Default
  quotes never create artificial liquidity or profit opportunities. It is a ranking proxy,
  not a guarantee of realized profit or completed trades.

Database notes
--------------

The supplied create_listing_history.sql includes listing_id, first_seen, last_seen,
seen_count, and the (sku, last_seen) lookup index. No history table rebuild is required.
The updated alter_listing_history.sql is non-destructive, adds the last_seen index if missing,
and never truncates listing_history.

The existing table must have these columns:
  listing_id, first_seen, last_seen, seen_count

Run alter_listing_history.sql only if you need to add missing history columns/indexes.
It checks for missing schema elements and does not delete existing history. Synthetic
history IDs are now namespaced by SKU, so the same trader/price on a different item cannot
collide with this table's unique listing_id index.

Run add-score-columns.sql if one or more score columns are missing from itemsinfo. It is
also idempotent: existing columns are left alone.

Tests
-----

Run:
  npm test

The built-in Node test suite covers key-quote parsing, both BPTF USD conversion methods,
side-specific PriceDB bait references, persisted observation counts, listing-ID matching,
per-SteamID historical weighting, daily trend detection (rising/falling/stable/stale),
75% history / 25% PriceDB reference resolution when strong evidence disagrees, independent
historical buy/sell side filling, single-trader and stale-history rejection, daily best-price
and depth aggregation, weak-daily/strong-legacy handoff, side-specific historical support
thresholds (including three-trader minimum and four-trader elevated buy evidence), prevention of
same-scan history self-validation, batched listing-history upserts, the 80-point engine acceptance
threshold, unchanged normal live trustBook behavior, sell-cluster outlier handling, and modest
default quotes. 50 tests currently pass.

Limitations
-----------

- Steam Community Market is intentionally not queried by this build.
- No WebSocket/live socket connection is used.
- Automated tests exercise the pricing/history logic and assert the intended SQL update
  semantics, but the package has not been connected to the user's live MySQL server. Run
  npm test and validate the migrations against a database backup before production use.
