"use strict";

const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const httpProxy = require("http-proxy");

const port = Number(process.env.PORT) || 3000;
const internal = {
  feeder: 4100,
  middleman: 4101,
  manager: 4102,
  scorer: 4103,
};
const feederUrl = "ws://127.0.0.1:" + internal.feeder;
let loading = false;

function supervise(name, file, childPort) {
  const env = Object.assign({}, process.env, { PORT: String(childPort) });
  if (name === "middleman" || name === "scorer") env.WS_URL = feederUrl;
  if (name === "manager") {
    env.SCORER_URL = process.env.SCORER_URL || ("http://127.0.0.1:" + internal.scorer + "/top?n=100000");
  }
  if (name === "pricer") {
    env.SNAPSHOT_URL = process.env.SNAPSHOT_URL || ("http://127.0.0.1:" + internal.middleman + "/api/classifieds/listings/snapshot");
    env.MANAGER_URL = process.env.MANAGER_URL || ("http://127.0.0.1:" + internal.manager + "/price");
    env.PORT = String(port);
  }
  function start() {
    const child = spawn(process.execPath, [file], { env, stdio: "inherit" });
    child.on("exit", (code) => {
      console.error(name + " exited " + code + ", restarting in 5s");
      setTimeout(start, 5000);
    });
  }
  start();
}

function loadDump() {
  return new Promise((resolve, reject) => {
    const dir = path.join(__dirname, "dump");
    const child = spawn(process.execPath, ["scripts/load-dump.js", dir], { env: process.env, stdio: "inherit" });
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("dump load exited " + code))));
  });
}

const proxy = httpProxy.createProxyServer({ xfwd: false });
proxy.on("error", (err, req, res) => {
  if (res && res.writeHead) {
    res.writeHead(502, { "content-type": "text/plain" });
    res.end("upstream down");
  }
  console.error("proxy", err.message);
});

function targetFor(url) {
  if (url.startsWith("/api/")) return "http://127.0.0.1:" + internal.middleman;
  if (url === "/score" || url.startsWith("/score?") || url === "/top" || url.startsWith("/top?")) {
    return "http://127.0.0.1:" + internal.scorer;
  }
  if (url === "/prices" || url.startsWith("/prices?") || url === "/reassign" || url.startsWith("/reassign?") || url === "/plan" || url.startsWith("/plan?") || url.startsWith("/bot")) {
    return "http://127.0.0.1:" + internal.manager;
  }
  return "";
}

const server = http.createServer((req, res) => {
  const url = req.url || "/";
  if (url === "/health" || url.startsWith("/health?")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, loading }));
    return;
  }
  const target = targetFor(url);
  if (!target) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  proxy.web(req, res, { target });
});

server.on("upgrade", (req, socket, head) => {
  if ((req.url || "").startsWith("/bot")) {
    proxy.ws(req, socket, head, { target: "http://127.0.0.1:" + internal.manager });
    return;
  }
  socket.destroy();
});

server.listen(port, () => console.log("cloud pricer listening on " + port));
supervise("feeder", "feeder.js", internal.feeder);

loading = true;
loadDump()
  .catch((err) => console.error("dump load failed:", err.message))
  .finally(() => {
    loading = false;
    supervise("middleman", "middleman/server.js", internal.middleman);
    supervise("manager", "manager/server.js", internal.manager);
    supervise("scorer", "scorer/server.js", internal.scorer);
    supervise("pricer", "pricer/PricerEngine2.js", 0);
  });
