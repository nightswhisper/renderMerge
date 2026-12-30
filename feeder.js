"use strict";

// One backpack.tf events socket. Middleman and scorer connect here instead of
// to backpack.tf, because backpack.tf allows one events socket per IP and
// closes the other with client-limit-exceeded.

const http = require("http");
const WebSocket = require("ws");

const upstream = process.env.BPTF_WS || "wss://ws.backpack.tf/events";
const port = Number(process.env.FEEDER_PORT) || 4100;

const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true, clients: wss.clients.size, upstream: state }));
});
const wss = new WebSocket.Server({ server, maxPayload: 64 * 1024 * 1024 });
let state = "connecting";

wss.on("connection", (ws) => {
  ws.on("error", () => {});
});

let delay = 1000;
function connect() {
  const remote = new WebSocket(upstream, { maxPayload: 64 * 1024 * 1024 });
  remote.on("open", () => {
    state = "open";
    delay = 1000;
    console.log("feeder backpack open, clients", wss.clients.size);
  });
  remote.on("message", (data) => {
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(data);
    }
  });
  remote.on("close", (code, reason) => {
    state = "closed";
    console.log("feeder backpack closed", code, String(reason || ""));
    setTimeout(connect, delay);
    delay = Math.min(delay * 2, 30000);
  });
  remote.on("error", (err) => console.error("feeder", err.message));
}

connect();
server.listen(port, "127.0.0.1", () => console.log("feeder listening on 127.0.0.1:" + port));
