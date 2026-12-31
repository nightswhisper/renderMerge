"use strict";

const DAY = 24 * 60 * 60 * 1000;

function lockDays(strikes) {
  if (strikes <= 1) return 7;
  if (strikes === 2) return 21;
  return 35;
}

function blank() {
  return { costRef: 0, strikes: 0, lockUntil: 0, lastSellRef: 0, lastBuyRef: 0 };
}

// Every buy holds the paid price for at least a week.
// Buying above the last sale, or above the current sell, is a repeat and extends the hold.
function onBuy(prev, input) {
  const row = Object.assign(blank(), prev || {});
  const now = Number(input.now) || Date.now();
  const ref = Number(input.ref) || 0;
  const marketSell = Number(input.marketSell) || 0;
  const over =
    (row.lastSellRef > 0 && ref > row.lastSellRef + 0.001) ||
    (marketSell > 0 && ref >= marketSell - 0.001);
  const strikes = over ? (row.strikes || 0) + 1 : (row.strikes || 0);
  const days = over ? lockDays(strikes) : 7;
  return {
    costRef: ref,
    strikes,
    lockUntil: now + days * DAY,
    lastSellRef: row.lastSellRef || 0,
    lastBuyRef: ref,
  };
}

function onSell(prev, input) {
  const row = Object.assign(blank(), prev || {});
  return Object.assign({}, row, { lastSellRef: Number(input.ref) || 0 });
}

function sellFloor(row, marketSell, now) {
  const market = Number(marketSell) || 0;
  if (!row || !(row.costRef > 0) || !(row.lockUntil > now)) {
    return { ref: market, locked: false };
  }
  return { ref: Math.max(market, row.costRef), locked: true, until: row.lockUntil };
}

module.exports = { onBuy, onSell, sellFloor, lockDays };
