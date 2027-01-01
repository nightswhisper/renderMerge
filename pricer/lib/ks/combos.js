// The 49 professional killstreak combos. Almost all of them share one base
// price. A combo is stored above that base only when the tier is actually
// premium (see price.js) and the market pays more than a key above base.
const EFFECTS = [
  "Fire Horns",
  "Tornado",
  "Flames",
  "Cerebral Discharge",
  "Incinerator",
  "Singularity",
  "Hypno Beam",
];

const SHEENS = [
  "Team Shine",
  "Deadly Daffodil",
  "Mandarin",
  "Mean Green",
  "Agonizing Emerald",
  "Villainous Violet",
  "Hot Rod",
];

function allCombos() {
  const out = [];
  for (const effect of EFFECTS) {
    for (const sheen of SHEENS) out.push({ effect, sheen });
  }
  return out;
}

module.exports = { EFFECTS, SHEENS, allCombos };
