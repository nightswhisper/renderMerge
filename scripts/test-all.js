"use strict";
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
for (const [dir, args] of [["fleet-manager", ["test"]], ["autopricer", ["test"]]]) {
  const r = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", args, { cwd: path.join(root, "components", dir), stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status || 1);
}
console.log("Middleman/scorer currently have no test scripts in their source repositories.");
