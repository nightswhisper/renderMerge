"use strict";
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
for (const name of ["middleman", "scorer", "fleet-manager", "autopricer"]) {
  const dir = path.join(root, "components", name);
  const args = ["install", "--omit=dev", "--no-audit", "--no-fund"];
  const r = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", args, { cwd: dir, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status || 1);
}
