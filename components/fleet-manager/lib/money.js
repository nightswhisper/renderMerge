"use strict";

function toScrap(ref) {
  const n = Number(ref);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 9);
}

function fromScrap(units) {
  const u = Math.trunc(Number(units) || 0);
  const sign = u < 0 ? -1 : 1;
  const abs = Math.abs(u);
  const refs = Math.floor(abs / 9);
  const scrap = abs % 9;
  return sign * (Math.round((refs + scrap * 0.11) * 100) / 100);
}

function roundScrap(ref) {
  return fromScrap(toScrap(ref));
}

module.exports = { toScrap, fromScrap, roundScrap };
