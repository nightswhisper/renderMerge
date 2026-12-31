# Fleet bot

This is tf2autobot 5.18.1 with the fleet gate. Stock pricing never accepts an offer. The manager at `wss://rendermerge.onrender.com/bot` is the only pricelist. Prices, the 20% cap, and incoming moves live in Postgres, so a wiped bot disk just asks for them again.

Deploy the updated fleet-manager first. The live one does not send combo prices or incoming moves until that deploy.

Each bot is its own service.

- Build: `npm install && npm run build`
- Start: `npm start`
- Env: copy `template.env` to `.env` and fill Steam, backpack.tf, `MANAGER_TOKEN` (the same token as the manager), and keep `MANAGER_URL` and `BOT_STEAMIDS`.
- Do not run `!updaterepo` or `git pull` from TF2Autobot. That would delete this gate.
- Ping the service. Render disk is wiped on restart, so the bot reloads prices from the manager every time it connects.
