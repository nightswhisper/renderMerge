"use strict";
const { spawn, spawnSync } = require("node:child_process");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const npmNode = process.execPath;

// Import the supplied MySQL dump exactly once before any services start.
// The migration is transactional and records its completion in Aiven.
const migration = spawnSync(process.env.PYTHON || "python3", [path.join(root, "migration", "migrate.py")], { cwd: root, env: process.env, stdio: "inherit" });
if (migration.status !== 0) {
  console.error("Database migration failed; no application processes were started.");
  process.exit(migration.status || 1);
}
const jobs = [
  { name: "middleman", dir: "middleman", file: "server.js", env: { PORT: "4101" } },
  { name: "scorer", dir: "scorer", file: "server.js", env: { PORT: "4102" } },
  { name: "fleet-manager", dir: "fleet-manager", file: "server.js", env: { PORT: "4103" } },
  { name: "autopricer", dir: "autopricer", file: "PricerEngine2.js", env: {} }
];
const children = [];
for (const job of jobs) {
  const child = spawn(npmNode, [path.join(root, "components", job.dir, job.file)], {
    cwd: path.join(root, "components", job.dir),
    env: { ...process.env, ...job.env },
    stdio: "inherit"
  });
  children.push({ name: job.name, child });
  child.on("exit", (code, signal) => {
    console.error(`[${job.name}] exited`, { code, signal });
    if (!shuttingDown) shutdown(code || 1);
  });
}
const gateway = spawn(npmNode, [path.join(root, "gateway", "server.js")], { cwd: root, env: process.env, stdio: "inherit" });
children.push({ name: "gateway", child: gateway });
let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { child } of children) if (!child.killed) child.kill("SIGTERM");
  setTimeout(() => process.exit(code), 8000).unref();
}
process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));
