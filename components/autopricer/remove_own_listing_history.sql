USE tf2items;

-- Run once. Removes anything your own bots' listings left in listing_history.
-- Keep this list identical to OWN_STEAMIDS in ownBots.js.
DELETE FROM listing_history
WHERE steamid IN (
  '76561199793316805',
  '76561199784536114',
  '76561199245800416',
  '76561198781127521',
  '76561198781776522'
);
