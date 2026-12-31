"use strict";

const { roundScrap } = require("./money");

const DETAIL_MAX = 200;

const SHEEN = {
  "Team Shine": "TS",
  "Deadly Daffodil": "DD",
  Mandarin: "MAN",
  "Mean Green": "MG",
  "Agonizing Emerald": "AE",
  "Villainous Violet": "VV",
  "Hot Rod": "HR",
};
const EFFECT = {
  "Fire Horns": "FH",
  "Cerebral Discharge": "CD",
  Tornado: "TOR",
  Flames: "FL",
  Singularity: "SI",
  Incinerator: "IN",
  "Hypno Beam": "HB",
};

function shortName(map, name) {
  return map[name] || String(name || "").slice(0, 3);
}

function priceText(ref, keyRef) {
  const value = roundScrap(ref);
  const key = Number(keyRef) || 0;
  if (key > 20 && value >= key) {
    const keys = Math.floor((value + 0.001) / key);
    const metal = roundScrap(value - keys * key);
    if (metal <= 0) return keys + "k";
    return keys + "k " + metal + "r";
  }
  return String(value) + "r";
}

function fit(body, tail) {
  const end = tail ? " " + tail : "";
  const heads = ["purr~ ✅🐈 🔥💖 ", "purr~ ✅🐈 ", ""];
  for (const head of heads) {
    if ((head + body + end).length <= DETAIL_MAX) return head + body + end;
  }
  const room = DETAIL_MAX - end.length;
  if (room > 1 && body) return body.slice(0, room - 1).trimEnd() + end;
  return (tail || body).slice(0, DETAIL_MAX);
}

// Highest combos stay. The command and the base price are never cut.
function buyNote(input) {
  const keyRef = Number(input.keyRef) || 0;
  const command = "say: !sell " + (input.name || "this");
  const base = "base " + priceText(input.baseRef, keyRef);
  const groups = new Map();
  const combos = (input.combos || [])
    .filter((row) => Number(row.ref) > 0)
    .slice()
    .sort((a, b) => b.ref - a.ref);
  for (const row of combos) {
    const price = priceText(row.ref, keyRef);
    const label = shortName(EFFECT, row.effect) + "+" + shortName(SHEEN, row.sheen);
    if (!groups.has(price)) groups.set(price, []);
    groups.get(price).push(label);
  }
  const parts = [];
  for (const [price, labels] of groups) parts.push(labels.join("/") + " " + price);
  const bits = [];
  if (Number(input.baseRef) > 0) bits.push(base);
  let body = bits.concat(parts).join(" · ");
  let note = fit(body, command);
  while (note.length > DETAIL_MAX && parts.length) {
    parts.pop();
    body = bits.concat(parts).join(" · ");
    note = fit(body, command);
  }
  return note.slice(0, DETAIL_MAX);
}

function sellNote(input) {
  const keyRef = Number(input.keyRef) || 0;
  const command = "say: !buy " + (input.name || "this");
  const combo = shortName(EFFECT, input.effect) + "+" + shortName(SHEEN, input.sheen);
  const body = "🌸 " + combo + " " + priceText(input.ref, keyRef) + " 💖instant sell 24/7💖";
  return fit(body, command).slice(0, DETAIL_MAX);
}

module.exports = { buyNote, sellNote, DETAIL_MAX, priceText };
