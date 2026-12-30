"use strict";

const http = require("http");
const { spawn } = require("child_process");
const httpProxy = require("http-proxy");

const port = Number(process.env.PORT) || 3000;
const internal = {
  middleman: 4101,
  manager: 4102,
  scorer: 4103,
};

function supervise(name, file, childPort) {
  const env = Object.assign({}, process.env, { PORT: String(childPort) });
  if (name === "pricer") {
    env.SNAPSHOT_URL = process.env.SNAPSHOT_URL || ("http://127.0.0.1:" + internal.middleman + "/api/classifieds/listings/snapshot");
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

supervise("middleman", "middleman/server.js", internal.middleman);
supervise("manager", "manager/server.js", internal.manager);
supervise("scorer", "scorer/server.js", internal.scorer);
supervise("pricer", "pricer/PricerEngine2.js", 0);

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
    res.end(JSON.stringify({ ok: true }));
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
