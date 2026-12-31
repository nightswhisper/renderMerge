# Cloud pricer

One Render service. Four programs, unchanged except the pricer now uses Aiven Postgres and `SNAPSHOT_URL`.

| Path | Program |
|---|---|
| `/health` | Keep-alive (`loading: true` while the dump is going in) |
| `/api/classifieds/listings/snapshot` | Middleman |
| `/score`, `/top` | Scorer |
| `/prices`, `/reassign`, `/plan` | Fleet manager |
| `wss://…/bot` | Fleet manager socket |

The pricer calls the middleman on localhost. Override with `SNAPSHOT_URL` if you need to.

## Env

`DATABASE_URL`, `BPTF_TOKEN`, `MANAGER_TOKEN`, `BOT_STEAMIDS`. Optional: `SLOTS_PER_BOT`, `MAX_BUY_SHARE`, `SNAPSHOT_URL`.

Build `npm install`. Start `npm start`. Ping `/health` every 10 minutes.

Stop the old middleman, scorer, and the live fleet manager at `https://fleet-manager-yauu.onrender.com`. This service replaces all of them. Two managers on the same database will both assign bots.

Load the December 29 MySQL dump once, from a machine that can reach Aiven (this creates the pricer tables and copies your history; it does not touch `fleet_*`, `proxy_*`, or `scorer_*`):

```
DATABASE_URL="postgres://..." node scripts/load-dump.js /path/to/Dump20261229dec29
```

After each priced item, including killstreak, the pricer posts that one price to the manager. The manager stores it and pushes `{type:"price"}` only to the bot that already owns that sku. It does not move bots. Reassignment stays on the 2-day timer. Buy ranking uses the scorer's score for that item name, never the pricer's old profit score.

The pricer asks the middleman in this same service (`http://127.0.0.1:4101/...`). PriceDB calls go straight to pricedb.io.

One feeder holds the only backpack.tf events socket and feeds the middleman and the scorer. backpack.tf allows one socket per IP.

On first boot, if `itemsinfo` is missing or empty, the service loads the bundled December 29 dump, then starts the four programs. A later boot skips the load. `/health` answers the whole time.
