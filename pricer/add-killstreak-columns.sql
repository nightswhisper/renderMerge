-- Killstreak price tables. The path is chosen from the item name:
-- if itemName or HashName contains "killstreak", that row uses this path.
-- Warpaints do not use these tables. Killstreak rows do not use the warpaint price columns.

USE tf2items;

SET @schema_name = DATABASE();

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@schema_name AND TABLE_NAME='itemsinfo' AND COLUMN_NAME='isKillstreak')>0,
  'ALTER TABLE itemsinfo DROP COLUMN isKillstreak',
  'SELECT "isKillstreak already gone"');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@schema_name AND TABLE_NAME='itemsinfo' AND COLUMN_NAME='ksLastPricedAt')=0,
  'ALTER TABLE itemsinfo ADD COLUMN ksLastPricedAt DATETIME NULL',
  'SELECT "ksLastPricedAt already exists"');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@schema_name AND TABLE_NAME='itemsinfo' AND COLUMN_NAME='ksLastError')=0,
  'ALTER TABLE itemsinfo ADD COLUMN ksLastError VARCHAR(255) NULL',
  'SELECT "ksLastError already exists"');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Same price columns as the killstreak pricer. One row per combo, buy and sell.
-- keys_price and ref_price stay a pair. They are not written into BuyPriceRef.
CREATE TABLE IF NOT EXISTS ks_prices (
  sku          VARCHAR(160) NOT NULL,
  effect       VARCHAR(40)  NOT NULL,
  sheen        VARCHAR(40)  NOT NULL,
  side         ENUM('buy','sell') NOT NULL,
  keys_price   INT          NOT NULL,
  ref_price    DECIMAL(8,2) NOT NULL,
  is_premium   TINYINT(1)   NOT NULL DEFAULT 0,
  samples      INT          NOT NULL DEFAULT 0,
  price_source ENUM('live','history') NOT NULL DEFAULT 'live',
  updated_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (sku, effect, sheen, side)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Killstreak history only. Warpaints stay in listing_history and market_history_daily.
CREATE TABLE IF NOT EXISTS ks_history (
  id          BIGINT       NOT NULL AUTO_INCREMENT,
  sku         VARCHAR(160) NOT NULL,
  effect      VARCHAR(40)  NOT NULL,
  sheen       VARCHAR(40)  NOT NULL,
  side        ENUM('buy','sell') NOT NULL,
  is_base     TINYINT(1)   NOT NULL DEFAULT 0,
  keys_price  INT          NOT NULL,
  ref_price   DECIMAL(8,2) NOT NULL,
  samples     INT          NOT NULL DEFAULT 0,
  seen_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_ks_hist (sku, effect, sheen, side, seen_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ks_daily (
  sku          VARCHAR(160) NOT NULL,
  effect       VARCHAR(40)  NOT NULL,
  sheen        VARCHAR(40)  NOT NULL,
  side         ENUM('buy','sell') NOT NULL,
  history_date DATE         NOT NULL,
  keys_price   INT          NOT NULL,
  ref_price    DECIMAL(8,2) NOT NULL,
  samples      INT          NOT NULL DEFAULT 0,
  scans        INT          NOT NULL DEFAULT 1,
  PRIMARY KEY (sku, effect, sheen, side, history_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
