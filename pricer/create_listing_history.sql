USE tf2items;

CREATE TABLE IF NOT EXISTS listing_history (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  listing_id    VARCHAR(64) NULL,
  item_id       INT NOT NULL,
  sku           VARCHAR(64) NOT NULL,
  intent        ENUM('buy','sell') NOT NULL,
  price_ref     DECIMAL(10,2) NOT NULL,
  keys_part     INT NOT NULL DEFAULT 0,
  metal_part    DECIMAL(6,2) NOT NULL DEFAULT 0,
  steamid       VARCHAR(20) NULL,
  seen_at       DATETIME NOT NULL,
  first_seen    DATETIME NULL,
  last_seen     DATETIME NULL,
  seen_count    INT NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_listing (listing_id),
  KEY idx_item_time (item_id, seen_at),
  KEY idx_sku_time (sku, seen_at),
  KEY idx_sku_last_seen (sku, last_seen),
  KEY idx_intent (intent)
) ENGINE=InnoDB;
