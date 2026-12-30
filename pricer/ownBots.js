"use strict";

// Steam IDs of YOUR OWN bot accounts.
// Their listings are ignored everywhere: never priced against, never logged to listing_history,
// and never read back from it. Add every account your bots list from.
//
// Keep them as STRINGS. A SteamID64 is bigger than a JavaScript number can hold exactly, so a number
// (or a loose != against a number) also matches neighbouring accounts by accident.
const OWN_STEAMIDS = [
  "76561199793316805",
  "76561199784536114",
  "76561199245800416",
  "76561198781127521",
  "76561198781776522",
];

const own = new Set(OWN_STEAMIDS.map(String));

function isOwn(steamid) {
  return steamid !== null && steamid !== undefined && own.has(String(steamid));
}

module.exports = { OWN_STEAMIDS, isOwn };
