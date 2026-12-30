"use strict";

// A counter has one empty side. That is not an attempt.
// A buyback is: they bought it from us, then offer it back for more, even if we reject.
function reviewOffer(input) {
  if (input.emptySide) return { action: "counter", block: false };
  if (input.intent !== "buy") return { action: "ok", block: false };
  const theirRef = Number(input.theirRef) || 0;
  if (!(theirRef > 0) || !input.partner || !input.sku) return { action: "ok", block: false };
  const paid = (input.history || []).filter((row) =>
    row.accepted &&
    row.partner === input.partner &&
    row.sku === input.sku &&
    row.side === "sell" &&
    Number(row.ref) > 0
  );
  if (!paid.length) return { action: "ok", block: false };
  const cheapest = Math.min(...paid.map((row) => Number(row.ref)));
  if (theirRef > cheapest + 0.001) {
    return { action: "block", block: true, reason: "offered the item back for more than they paid" };
  }
  return { action: "ok", block: false };
}

module.exports = { reviewOffer };
