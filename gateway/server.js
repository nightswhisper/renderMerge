"use strict";
const http = require("http");
const proxy = require("http-proxy");
const targets = {
  middleman: "http://127.0.0.1:4101",
  scorer: "http://127.0.0.1:4102",
  fleet: "http://127.0.0.1:4103"
};
const p = proxy.createProxyServer({ ws: true, changeOrigin: true, xfwd: true });
p.on("error", (err, req, res) => {
  if (res && !res.headersSent) { res.writeHead(502, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "upstream unavailable", detail: err.message })); }
  else if (res && res.destroy) res.destroy();
});
const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (req.method === "GET" && path === "/health") {
    const checks = await Promise.all(Object.entries(targets).map(async ([name, target]) => {
      try { const r = await fetch(target + "/health", { signal: AbortSignal.timeout(2500) }); return [name, { ok: r.ok, status: r.status }]; }
      catch (e) { return [name, { ok: false, error: e.message }]; }
    }));
    const services = Object.fromEntries(checks);
    const ok = Object.values(services).every((v) => v.ok);
    res.writeHead(ok ? 200 : 503, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok, services, pricer: "blocked-pending-postgres-port" }));
  }
  if (req.method === "GET" && path === "/health/middleman") { req.url = "/health"; return p.web(req, res, { target: targets.middleman }); }
  if (req.method === "GET" && path === "/health/scorer") { req.url = "/"; return p.web(req, res, { target: targets.scorer }); }
  if (req.method === "GET" && path === "/health/fleet") { req.url = "/health"; return p.web(req, res, { target: targets.fleet }); }
  if (path.startsWith("/api/classifieds/")) return p.web(req, res, { target: targets.middleman });
  if (path === "/score" || path === "/top" || path.startsWith("/score?") || path.startsWith("/top?")) return p.web(req, res, { target: targets.scorer });
  if (path === "/bot" || path === "/prices" || path === "/reassign" || path === "/plan" || path === "/health") return p.web(req, res, { target: targets.fleet });
  res.writeHead(404, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "not found" }));
});
server.on("upgrade", (req, socket, head) => {
  if (new URL(req.url, "http://localhost").pathname === "/bot") return p.ws(req, socket, head, { target: targets.fleet });
  socket.destroy();
});
server.listen(Number(process.env.PORT) || 10000, "0.0.0.0", () => console.log("public gateway listening on", process.env.PORT || 10000));
