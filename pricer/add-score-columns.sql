USE tf2items;

-- Idempotent migration: add only missing pricing-score columns.
SET @schema_name = DATABASE();

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@schema_name AND TABLE_NAME='itemsinfo' AND COLUMN_NAME='profitScore')=0,
  'ALTER TABLE itemsinfo ADD COLUMN profitScore DOUBLE NULL', 'SELECT "profitScore already exists"');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@schema_name AND TABLE_NAME='itemsinfo' AND COLUMN_NAME='bptfListingCount')=0,
  'ALTER TABLE itemsinfo ADD COLUMN bptfListingCount INT NULL', 'SELECT "bptfListingCount already exists"');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@schema_name AND TABLE_NAME='itemsinfo' AND COLUMN_NAME='canMatchBest')=0,
  'ALTER TABLE itemsinfo ADD COLUMN canMatchBest TINYINT NULL', 'SELECT "canMatchBest already exists"');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@schema_name AND TABLE_NAME='itemsinfo' AND COLUMN_NAME='topBuyRef')=0,
  'ALTER TABLE itemsinfo ADD COLUMN topBuyRef DECIMAL(12,2) NULL', 'SELECT "topBuyRef already exists"');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@schema_name AND TABLE_NAME='itemsinfo' AND COLUMN_NAME='topSellRef')=0,
  'ALTER TABLE itemsinfo ADD COLUMN topSellRef DECIMAL(12,2) NULL', 'SELECT "topSellRef already exists"');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@schema_name AND TABLE_NAME='itemsinfo' AND COLUMN_NAME='pricedbSellRef')=0,
  'ALTER TABLE itemsinfo ADD COLUMN pricedbSellRef DECIMAL(12,2) NULL', 'SELECT "pricedbSellRef already exists"');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@schema_name AND TABLE_NAME='itemsinfo' AND COLUMN_NAME='lastScoredAt')=0,
  'ALTER TABLE itemsinfo ADD COLUMN lastScoredAt DATETIME NULL', 'SELECT "lastScoredAt already exists"');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
