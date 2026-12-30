# Fleet manager

One service for the five bots. It decides listings, remembers trades, and tells a bot what to list every time that bot starts. Render can wipe the bot disk. The listings live here, in Postgres.

## What it does

- Scores are whatever the pricer posts. It does not invent a market price.
- Total slots = `SLOTS_PER_BOT` × connected bots. Default 70 each.
- A buy above 20% of all pure combined is not listed.
- Profitable items fill the slots. A slot stays empty only when nothing profitable is left.
- An item the bots already hold is always listed for sale. It is also bought (bank) only when it passes the two filters.
- One item, one bot. Bots are split by buy price so the poorer bot gets the cheaper buys.
- Pure moves only when a bot has less pure than its highest buy. If the fleet has spare pure, the target is 8% over that buy. The amount is the shortfall only.
- Stock moves only when a bot holds an item assigned to another bot.
- One outgoing trade per bot, never both directions, never while a trade is still pending, and not again for 12 hours. The assignment itself runs every 2 days.
- Someone who bought an item and then offers it back for more is blocked on every bot, even if the offer is rejected. An offer with an empty side is a counter, not a block.
- A buy cannot be sold under what was paid. That hold lasts 1 week, 3 weeks the next time that item is overpaid, then 5 weeks. After that the bot may sell at the market so the slot does not clog.

## Run

```bash
npm install
cp .env.example .env
npm test
npm start
```

Set `DATABASE_URL` to the Aiven Postgres URL and `MANAGER_TOKEN` to a long random string. The same token goes in each bot. Do not commit either.

Health check for the 10 minute ping: `GET /health`

Bots connect to `wss://YOUR-SERVICE.onrender.com/bot`.

The pricer posts prices:

```bash
curl -X POST https://YOUR-SERVICE.onrender.com/prices \
  -H "authorization: Bearer $MANAGER_TOKEN" \
  -H "content-type: application/json" \
  -d '{"keyRef":70,"items":[{"sku":"16310;15;w2;pk310","name":"Leopard Printed War Paint (Minimal Wear)","buyRef":12,"sellRef":18,"score":1.4}]}'
```

`score` should be the scorer's expected ref per day. `0` means not profitable.

Killstreak rows add `killstreak: true`, `baseBuyRef`, and `combos: [{effect, sheen, ref}]`. Owned specific kits go in `ownedCombos` on the item, or in the bot `stock` report under that combo sku. The buy listing uses the highest combo. Each owned combo gets its own sell listing. Notes stay inside 200 characters. The command is `!sell Name` or `!buy Name`.

## Render

New Web Service, Node, `npm install`, `npm start`, free instance. Add `DATABASE_URL`, `MANAGER_TOKEN`, `BOT_STEAMIDS`, `SLOTS_PER_BOT`. Point the ping site at `https://YOUR-SERVICE.onrender.com/health` every 10 minutes.

This service does not use the backpack.tf socket. The middleman and the scorer stay as they are. Do not drop `proxy_skus`, `proxy_listings`, or the `scorer_*` tables.

## Bot

`bot/managerLink.js` is the socket client. On `sync`, replace that bot's pricelist with `listings` and block every steamid in `blacklist`. On `moves`, send one trade to the other bot, then `moveDone`. Before accepting an offer, send `offer` and wait for `offer-result`. Report each finished trade with `trade`.

Part 2 is wiring that file into a stock tf2-autobot, including killstreak quote checks and disabling `!buy`. The manager is the part that can run before the bots are patched.
