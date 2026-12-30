"use strict";
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const components = [
  { name: "middleman", url: "https://github.com/nightswhisper/backpackMiddleMan.git", commit: "cfbc2aa471bec9e9d207a3141559c1dffa4864d7" },
  { name: "scorer", url: "https://github.com/nightswhisper/profitscorer.git", commit: "1ecd000e524b649c2db3b1f3489213c8ed8bcbe2" }
];
for (const c of components) {
  const dir = path.join(root, "components", c.name);
  if (fs.existsSync(path.join(dir, "server.js"))) continue;
  const clone = spawnSync("git", ["clone", "--no-checkout", "--depth", "1", c.url, dir], { stdio: "inherit" });
  if (clone.status !== 0) process.exit(clone.status || 1);
  const checkout = spawnSync("git", ["-C", dir, "fetch", "--depth", "1", "origin", c.commit], { stdio: "inherit" });
  if (checkout.status !== 0) process.exit(checkout.status || 1);
  const reset = spawnSync("git", ["-C", dir, "checkout", "--detach", c.commit], { stdio: "inherit" });
  if (reset.status !== 0) process.exit(reset.status || 1);
}
