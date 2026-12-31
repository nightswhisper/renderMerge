"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..", "..");

function src(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

test("stock autobot cannot price an offer or rewrite a fleet listing", () => {
  const handler = src("src/classes/MyHandler/MyHandler.ts");
  const listings = src("src/classes/Listings.ts");
  const bot = src("src/classes/Bot.ts");
  const fleet = src("src/fleet/Fleet.ts");
  const pkg = src("package.json");
  assert.match(handler, /import Fleet from '\.\.\/\.\.\/fleet\/Fleet'/);
  assert.match(handler, /this\.fleet = new Fleet\(bot\)/);
  assert.match(handler, /this\.fleet\.start\(\)/);
  assert.match(handler, /if \(this\.fleet\.onMessage\(steamID, message\)\)/);
  assert.match(handler, /offer\.data\('dict', \{ our: \{\}, their: \{\} \}\)/);
  assert.match(handler, /await this\.fleet\.onOffer\(offer\)/);
  assert.match(handler, /reason: 'FLEET_ERROR'/);
  assert.match(handler, /this\.fleet\.onAccepted\(offer\)/);
  assert.equal(handler.match(/async onNewTradeOffer\(/g).length, 1);
  assert.match(listings, /this\.bot\.fleetControlsListings/);
  assert.equal(listings.match(/fleetControlsListings/g).length, 3);
  assert.match(bot, /fleetControlsListings = false/);
  assert.match(bot, /if \(this\.fleetControlsListings\)/);
  assert.match(fleet, /msg.type === 'price'/);
  assert.match(fleet, /buyCap: this.buyCap/);
  assert.match(fleet, /gate\.afterManager/);
  assert.match(fleet, /gate\.floorBuy/);
  assert.match(fleet, /trades\.sendOffer/);
  assert.match(fleet, /getOffers\(1/);
  assert.match(fleet, /fleetMove/);
  assert.match(pkg, /"start": "node dist\/app\.js"/);
  assert.match(pkg, /cpSync\('src\/fleet\/gate\.js'/);
  assert.match(pkg, /"ws":/);
  assert.match(pkg, /"updaterepo": false/);
});
