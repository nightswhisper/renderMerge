# TF2 trading stack — Render integration build

This bundle uses the **uploaded `autopricer.zip`** as its AutoPricer source. It does **not** use `renderpricer` or any code from that repository. Fleet Manager is from the supplied Fleet Manager upload. Middleman and Profit Scorer are pinned GitHub sources in `scripts/prepare-components.js`.

## Important: deployment status

The one-time Aiven migration is integrated and runs before the services start. It:

1. Checks `tf2_stack_migrations` for `mysql_dump_2026_12_29_v1`.
2. If present, skips all migration work on later restarts.
3. Otherwise drops only existing tables in `public` whose names start with `pricer_` (using `RESTRICT`, never `CASCADE`).
4. Creates the six tables from the supplied dump's schema conversion and imports all six SQL dump files.
5. Verifies the exact expected row counts and writes the completion marker in the same transaction. Any failure rolls the transaction back.

Expected import counts: `itemsinfo` 684, `ks_daily` 6,130, `ks_history` 50,931, `ks_prices` 9,114, `listing_history` 203,277, `market_history_daily` 10,816 (280,952 total).

**AutoPricer V10 is now enabled and uses PostgreSQL.** The original pricing engine and pricing modules are retained. The former MySQL connection has been replaced with the `pg` driver in `components/autopricer/pgPool.js`. That adapter translates the existing query call interface to PostgreSQL positional parameters, batch inserts, `ON CONFLICT` upserts, date/time expressions, `COALESCE`, and quoted mixed-case `itemsinfo` column names. Killstreak table creation and updates are PostgreSQL DDL/DML. No `mysql2` dependency or MySQL server is used at runtime. The one-time migration creates the exact six table names and column names from the supplied dump before any process starts.

The SQL conversion is source-level and statically tested, but this workspace has no connection to your Aiven database, so a live PostgreSQL smoke test could not be run here. The AutoPricer test suite currently has the same two failing pricing assertions as the untouched uploaded source (52/54 pass on both the original and ported source); those failures were not hidden or “fixed” by changing pricing behavior. Verify the first Render deploy logs before connecting live trading bots.

The price-to-fleet workflow is also not invented; its exact payload and trigger still need your specification. `PRICER_API_URL` / Middleman base URL can be added after the Render URL exists, as you requested.

## Render configuration

- Runtime: Node
- Build command: `npm install && npm run prepare:components && npm run install:components && python -m pip install -r migration/requirements.txt`
- Start command: `npm start`
- Health check: `/health`

Set `DATABASE_URL` in Render to the Aiven PostgreSQL URI, including `sslmode=require`. Add the other service secrets from `.env.example`. Do not commit credentials.

The startup migration runs before Node services. If it fails, no services start. It is safe on restarts because the successful migration marker prevents a second import/drop.

## Public routes

- `GET /health`
- `GET /health/middleman`, `/health/scorer`, `/health/fleet`
- Middleman: `/api/classifieds/...`
- Scorer: `/score`, `/top`
- Fleet Manager: `/prices`, `/reassign`, `/plan`, `/bot` WebSocket

## Remaining work before a complete four-process deployment

1. Run the first Render deployment and confirm the migration row counts and AutoPricer PostgreSQL connection in logs.
2. Configure the AutoPricer snapshot URL to use the Middleman service endpoint after the public Render URL exists.
3. Implement the price-to-fleet flow after you provide its exact behavior/payload.
4. Stage-test all four processes against Aiven before connecting live bot accounts.
