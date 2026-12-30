USE tf2items;

-- Non-destructive listing_history migration.
-- Adds only schema elements that are missing. Existing history rows are preserved.

SET @schema_name = DATABASE();

SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = @schema_name AND TABLE_NAME = 'listing_history' AND COLUMN_NAME = 'listing_id') = 0,
  'ALTER TABLE listing_history ADD COLUMN listing_id VARCHAR(64) NULL AFTER id',
  'SELECT "listing_id already exists"'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = @schema_name AND TABLE_NAME = 'listing_history' AND COLUMN_NAME = 'first_seen') = 0,
  'ALTER TABLE listing_history ADD COLUMN first_seen DATETIME NULL AFTER seen_at',
  'SELECT "first_seen already exists"'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = @schema_name AND TABLE_NAME = 'listing_history' AND COLUMN_NAME = 'last_seen') = 0,
  'ALTER TABLE listing_history ADD COLUMN last_seen DATETIME NULL AFTER first_seen',
  'SELECT "last_seen already exists"'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = @schema_name AND TABLE_NAME = 'listing_history' AND COLUMN_NAME = 'seen_count') = 0,
  'ALTER TABLE listing_history ADD COLUMN seen_count INT NOT NULL DEFAULT 1 AFTER last_seen',
  'SELECT "seen_count already exists"'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

UPDATE listing_history
SET first_seen = COALESCE(first_seen, seen_at),
    last_seen = COALESCE(last_seen, seen_at),
    seen_count = GREATEST(COALESCE(seen_count, 1), 1)
WHERE first_seen IS NULL OR last_seen IS NULL OR seen_count IS NULL OR seen_count < 1;

SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA = @schema_name AND TABLE_NAME = 'listing_history' AND INDEX_NAME = 'uniq_listing') = 0,
  'ALTER TABLE listing_history ADD UNIQUE KEY uniq_listing (listing_id)',
  'SELECT "uniq_listing already exists"'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA = @schema_name AND TABLE_NAME = 'listing_history' AND INDEX_NAME = 'idx_sku_last_seen') = 0,
  'ALTER TABLE listing_history ADD KEY idx_sku_last_seen (sku, last_seen)',
  'SELECT "idx_sku_last_seen already exists"'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
