"use strict";

const WebSocket = require("ws");

// Drop-in link for a stock tf2-autobot process.
// The bot keeps nothing on disk. Every start asks the manager for its listings.
function connect(opts) {
  let ws = null;
  let stopped = false;
  let opened = false;

  function send(body) {
    if (ws && opened) ws.send(JSON.stringify(body));
  }

  function open() {
    if (stopped) return;
    opened = false;
    ws = new WebSocket(opts.url);
    ws.on("open", () => {
      opened = true;
      send({ type: "hello", token: opts.token, steamid: opts.steamid, name: opts.name || opts.steamid });
    });
    ws.on("message", (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch (err) { return; }
      if (msg.type === "sync" && opts.onSync) opts.onSync(msg);
      if (msg.type === "price" && opts.onPrice) opts.onPrice(msg);
      if ((msg.type === "blacklist" || msg.type === "block") && opts.onBlock) opts.onBlock(msg.steamid);
      if (msg.type === "offer-result" && opts.onOffer) opts.onOffer(msg);
    });
    ws.on("close", () => {
      opened = false;
      if (!stopped) setTimeout(open, 5000);
    });
  }

  open();
  return {
    state(pureRef, stock) { send({ type: "state", name: opts.name, pureRef, stock }); },
    offer(body) { send(Object.assign({ type: "offer" }, body)); },
    trade(body) { send(Object.assign({ type: "trade" }, body)); },
    moveDone(id, ok) { send({ type: "move-done", id, ok }); },
    close() { stopped = true; if (ws) ws.close(); },
  };
}

module.exports = { connect };
